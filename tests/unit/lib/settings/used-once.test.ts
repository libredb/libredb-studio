/**
 * What the page says of a value saved behind a lock, "It is used once ...", does what it says: over every set of the
 * variables that can keep a saved value out of force, for every setting the page edits, following the sentence puts the
 * saved value in force and leaving out a part of it does not. The readers decide, over the real service, and not the
 * module that writes the sentence (src/lib/settings/locks.ts).
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { availabilityWithoutIO } from "@/lib/agent/config";
import { logger } from "@/lib/logger";
import { readMcpSwitch } from "@/lib/mcp/config";
import { ownConnectionsAvailability } from "@/lib/own-connections/availability";
import type { SettingControl } from "@/lib/settings/answer";
import { EDITABLE_SETTINGS, type EditableSettingName, SETTINGS } from "@/lib/settings/definitions";
import { usedOnce } from "@/lib/settings/locks";
import { sealModelKey } from "@/lib/settings/model-key";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { readSetting, settingsUpToDate } from "@/lib/settings/values";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { settingsRecord } from "../../../helpers/settings-record";

const GUARD = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const SIGN_IN = "NEXT_PUBLIC_AUTH_PROVIDER";
const KEY = "LLM_API_KEY";

/** Every variable that can keep a saved value out of force beside the setting's own, with a text that does. */
const OTHERS: Readonly<Record<string, string>> = {
  [KEY]: "a value",
  [GUARD]: "true",
  GOVERNANCE_SOURCE: "postgres",
  KUBERNETES_ACCESS_REVIEW: "on",
  [SIGN_IN]: "openshift",
};

/** One step of a sentence: the variable, and what it is set to, undefined for one that is taken away. */
type Step = readonly [variable: string, text: string | undefined];

const environment = { ...process.env };
let quiet: { mockRestore(): void };

beforeEach(async () => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  quiet = spyOn(logger, "info").mockImplementation(() => undefined);
  const store = new FakeSettingsStore();
  const values = Object.fromEntries(
    [...EDITABLE_SETTINGS].filter(([name]) => name !== KEY).map(([name, control]) => [name, savedText(name, control)]),
  );
  const { sealed, digest } = sealModelKey(randomUUID(), values);
  store.rows = [settingsRecord(1, { values, secrets: { [KEY]: digest } })];
  store.sealed = { [KEY]: sealed };
  installStoredSettings(createStoredSettings({ open: async () => store, waitMs: 2000 }));
  await settingsUpToDate();
});

afterEach(() => {
  quiet.mockRestore();
  installStoredSettings(null);
  process.env = { ...environment };
  setEgressFlag(process.env[GUARD]);
  resetStorageEncryptionKey();
});

function savedText(name: EditableSettingName, control: SettingControl): string {
  switch (control.kind) {
    case "number":
      return String(control.min);
    case "switch":
      // The agent runs unless it is switched off, and the other switches are off unless they are switched on.
      return String(name !== "LIBREDB_AGENT_ENABLED");
    case "choice":
      return control.values.at(-1)!;
    case "address":
      return name === "LIBREDB_MCP_URL" ? "https://studio.test/api/mcp" : "https://model.test/v1";
    default:
      return "saved-text";
  }
}

/** Whether the saved value of `name` is the one Studio works with. */
function isInForce(name: EditableSettingName): boolean {
  if (readSetting(name).from !== "store") return false;
  if (name === "LIBREDB_MCP_ENABLED") return readMcpSwitch().state === "on";
  if (name === "LIBREDB_AI_ON_USER_CONNECTIONS") {
    return !ownConnectionsAvailability().unmet.some((code) => code.endsWith("_HOLD") || code === "SWITCH_OFF");
  }
  if (name !== "LIBREDB_AGENT_ENABLED") return true;
  const agent = availabilityWithoutIO();
  return !agent.available && agent.reason === "OPERATOR_DISABLED";
}

function setTo(variables: Iterable<Step>): void {
  for (const [variable, text] of variables) {
    if (text === undefined) delete process.env[variable];
    else process.env[variable] = text;
  }
  setEgressFlag(process.env[GUARD]);
}

/** What a person does who follows the sentence. A part that is not understood here is an error. */
function stepsOf(sentence: string): Step[] {
  return sentence.split(/, | and (?=\S+ is )/).flatMap((part): Step[] => {
    const gone = /^(\S+)(?: and (\S+))? (?:is|are) gone from the environment$/.exec(part);
    if (gone) return gone.slice(1).flatMap((name): Step[] => (name === undefined ? [] : [[name, undefined]]));
    const off = /^(\S+) is off$/.exec(part);
    if (off) return [[off[1]!, "off"]];
    if (part === `${SIGN_IN} is local or oidc`) return [[SIGN_IN, "oidc"]];
    throw new Error(`Not a step: ${part}`);
  });
}

test.each([...EDITABLE_SETTINGS.keys()])(
  "a saved %s is used once the sentence was followed, and not before",
  (name) => {
    const variables = Object.entries({ ...OTHERS, [name]: "a value" });
    for (let chosen = 0; chosen < 2 ** variables.length; chosen += 1) {
      const locks = variables.filter((_variable, index) => chosen & (2 ** index));
      const clear = () => setTo(variables.map(([variable]) => [variable, undefined]));
      const isUsedAfter = (steps: readonly Step[]) => {
        clear();
        setTo(locks);
        setTo(steps);
        return isInForce(name);
      };
      const wasUsed = isUsedAfter([]);
      const sentence = usedOnce(name);
      const where = `${locks.map(([variable]) => variable).join(", ")}: ${sentence}`;
      expect(sentence === null, where).toBe(wasUsed);
      if (sentence === null) continue;
      const steps = stepsOf(sentence);
      expect(isUsedAfter(steps), where).toBe(true);
      // One step fewer is enough to ask: each lock holds alone.
      for (const left of steps) {
        expect(isUsedAfter(steps.filter((step) => step !== left)), `${where}, without ${left[0]}`).toBe(false);
      }
    }
  },
);

test.each<[EditableSettingName, string[], string | null]>([
  ["OBJECT_UPLOAD_MAX_BYTES", Object.keys(OTHERS), null],
  ["LLM_PROVIDER", [KEY], "LLM_API_KEY is gone from the environment"],
  // The key's variable stands first, because the other two say where the key is used.
  ["LLM_PROVIDER", [KEY, "LLM_PROVIDER"], "LLM_API_KEY and LLM_PROVIDER are gone from the environment"],
  ["LLM_API_URL", ["LLM_API_URL", GUARD], `LLM_API_URL is gone from the environment and ${GUARD} is off`],
  [
    "LLM_API_URL",
    [KEY, "LLM_API_URL", GUARD],
    `LLM_API_KEY and LLM_API_URL are gone from the environment and ${GUARD} is off`,
  ],
  ["LIBREDB_MCP_ENABLED", ["KUBERNETES_ACCESS_REVIEW"], "KUBERNETES_ACCESS_REVIEW is off"],
  ["LIBREDB_AGENT_ENABLED", [SIGN_IN], `${SIGN_IN} is local or oidc`],
  [
    "LIBREDB_AGENT_ENABLED",
    ["LIBREDB_AGENT_ENABLED", "GOVERNANCE_SOURCE", "KUBERNETES_ACCESS_REVIEW", SIGN_IN],
    `LIBREDB_AGENT_ENABLED and GOVERNANCE_SOURCE are gone from the environment, KUBERNETES_ACCESS_REVIEW is off and ${SIGN_IN} is local or oidc`,
  ],
])("the words for %s behind %j", (name, variables, words) => {
  setTo(variables.map((variable) => [variable, OTHERS[variable] ?? "a value"]));
  expect(usedOnce(name)).toBe(words);
});
