import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { runSessions } from "@/lib/agent/run-sessions";
import { AgentSwitchedOffError } from "@/lib/agent/switches";
import type { AgentEngineSessions } from "@/lib/agent/tools";
import { isStudioFailure } from "@/lib/api/package-errors";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { NOTHING_FOR_THE_AGENT, settingsChecks, useStoredSettings } from "../../../helpers/stored-settings";

/**
 * A run opens no session once an administrator has switched the agent, or AI on the run's connection, off. The engine
 * and the connection are empty stand-ins, so a session that were opened would fail with another error.
 */
const OPENERS: readonly (keyof AgentEngineSessions)[] = [
  "metadataTree",
  "monitoring",
  "readOnlyStatements",
  "composedStatements",
];
const NAMES = ["LIBREDB_AGENT_ENABLED", "LIBREDB_AI_ON_USER_CONNECTIONS"] as const;
const saved = NAMES.map((name) => [name, process.env[name]] as const);
let remove = () => {};

beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
});
afterEach(() => {
  remove();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function opening(id: string, opener: keyof AgentEngineSessions): Promise<unknown> {
  const sessions = runSessions("user", { id } as EngineConnection, {} as EngineRecord);
  return sessions[opener]().then(
    () => null,
    (error: unknown) => error,
  );
}

test.each(OPENERS)("%s opens nothing for a switch that is off", async (opener) => {
  const own = `own:${randomUUID()}`;
  remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AI_ON_USER_CONNECTIONS: "false" });
  const refused = await opening(own, opener);
  expect(refused).toMatchObject({ stopReason: "own-connections-switched-off", outcome: "not-sent" });
  expect(isStudioFailure(refused)).toBe(true);
  expect(settingsChecks()).toBe(1);
  expect(await opening("seed:orders", opener)).not.toBeInstanceOf(AgentSwitchedOffError);

  remove();
  remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LIBREDB_AGENT_ENABLED: "off" });
  expect(await opening("seed:orders", opener)).toMatchObject({ stopReason: "agent-switched-off" });
});
