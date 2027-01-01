/**
 * Whether the AI model, the agent and MCP work, as Admin, Settings says it (`states` in src/lib/settings/screen.ts): held to
 * what GET /api/agent/config tells an administrator and to what a call to the model is refused with.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as agentConfiguration from "@/lib/agent/config";
import * as realAuth from "@/lib/auth";
import { LLMConfigError } from "@/lib/llm/types";
import * as modelReaders from "@/lib/llm/utils/config";
import { ACCESS_REVIEW_HOLD_SENTENCE } from "@/lib/own-connections/sentences";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import { settingsAnswer } from "@/lib/settings/screen";
import { shownSentence } from "@/lib/settings/shown";
import { createStoredSettings, installedStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as factory from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { captureConsole } from "../../../helpers/console-lines";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { changedOutsideStudio, settingsRecord } from "../../../helpers/settings-record";

const SESSION: realAuth.UserPayload = { role: "admin", username: "admin" };
mock.module("@/lib/auth", () => ({ ...realAuth, getSession: async () => SESSION }));
const { GET: agentConfig } = await import("@/app/api/agent/config/route");

const environment = { ...process.env };
const READY = { on: true, sentence: null };
const HIDDEN = (name: string) =>
  `Studio cannot use the value of ${name}, and does not show it, because it may hold a password or a key.`;
let store: FakeSettingsStore;
let ledger: string;
let log: ReturnType<typeof captureConsole>;
let provider: { mockRestore(): void };

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  ledger = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-states-"));
  process.env.WORKFLOW_LOCAL_DATA_DIR = ledger;
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  log = captureConsole();
  store = new FakeSettingsStore();
  provider = spyOn(factory, "getStorageProvider").mockImplementation(
    async () => store as unknown as SealedStorageProvider,
  );
  installStoredSettings(createStoredSettings({ open: async () => store }));
});

afterEach(() => {
  provider.mockRestore();
  log.restore();
  installStoredSettings(null);
  fs.rmSync(ledger, { recursive: true, force: true });
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

/** The states, held to the agent's own answer and to the refusal of a call. */
async function states(): Promise<Omit<SettingsAnswer["states"], "mcp">> {
  const { mcp: _mcp, ...answer } = (await settingsAnswer(SESSION)).states;
  const agent = (await (await agentConfig()).json()) as { enabled: boolean; reason?: string; detail?: string };
  // The page has the switch itself, so the answer leaves the words for it to the page.
  const sentence = agent.reason === "OPERATOR_DISABLED" ? null : (agent.detail ?? null);
  expect(answer.agent).toEqual({ on: agent.enabled, sentence });
  let refusal: string | null = null;
  try {
    modelReaders.validateConfig(modelReaders.resolveConfig());
  } catch (error) {
    // The page that can set a missing part is told what is missing, and not where that page is.
    refusal = (error as LLMConfigError).missing ?? (error as Error).message;
  }
  expect(answer.ai).toEqual({ on: refusal === null, sentence: refusal });
  return answer;
}

const both = (sentence: string, how = "") => ({
  ai: { on: false, sentence },
  agent: { on: false, sentence: `${sentence}${how}` },
});
const orThere = (name: string) =>
  ` An administrator sets it on Admin, Settings, or as ${name} in the environment of the server.`;

describe("the states of the AI model and the agent", () => {
  test("ready, from the environment and from the store", async () => {
    process.env.LLM_API_KEY = randomUUID();
    expect(await states()).toEqual({ ai: READY, agent: READY });
    delete process.env.LLM_API_KEY;
    store.rows = [settingsRecord(1, { values: { LLM_PROVIDER: "ollama" } })];
    expect(await states()).toEqual({ ai: READY, agent: READY });
  });

  test("no model, and a setup that lacks a part or does not fit together", async () => {
    // The page shows the default provider, and is told what that one lacks. The agent's panel does not show it.
    const { ai, agent } = await states();
    expect(ai).toEqual({ on: false, sentence: "Gemini API key is required." });
    expect(agent.sentence).toStartWith("No AI provider is chosen. An administrator chooses one on Admin, Settings,");
    process.env.LLM_PROVIDER = "gemini";
    expect(await states()).toEqual(both("Gemini API key is required.", orThere("LLM_API_KEY")));
    process.env.LLM_PROVIDER = "custom";
    expect(await states()).toEqual(both("Custom provider requires an API address.", orThere("LLM_API_URL")));
    process.env.LLM_PROVIDER = "ollama";
    process.env.LLM_MODEL_EFFORT = "low";
    expect((await states()).ai.sentence).toStartWith("LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only");
  });

  test("an address the private network guard keeps off the page is asked for in the environment", async () => {
    process.env.LLM_PROVIDER = "custom";
    setEgressFlag("true");
    expect(await states()).toEqual(
      both(
        "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address of the model has to be in the environment of the server, as LLM_API_URL.",
      ),
    );
  });

  test("a wrong context window stops the agent alone", async () => {
    process.env.LLM_PROVIDER = "ollama";
    process.env.LLM_CONTEXT_WINDOW = "32k";
    const { ai, agent } = await states();
    expect(ai).toEqual(READY);
    expect(agent.sentence).toStartWith('LLM_CONTEXT_WINDOW is "32k".');
  });

  test("stored settings that are not in force", async () => {
    store.rows = [changedOutsideStudio(settingsRecord(1, { values: { LLM_PROVIDER: "openai" } }), "openai", "custom")];
    const unknown = (name: "LLM_PROVIDER" | "LIBREDB_AGENT_ENABLED") => ({
      on: false,
      sentence: unknownSettingSentence(name, "refused"),
    });
    // The decision stands on the page that says this.
    const ai = { on: false, sentence: "The stored settings are not in force, so Studio does not know LLM_PROVIDER." };
    expect(await states()).toEqual({ ai, agent: unknown("LIBREDB_AGENT_ENABLED") });
    process.env.LIBREDB_AGENT_ENABLED = "true";
    expect(await states()).toEqual({ ai, agent: unknown("LLM_PROVIDER") });
  });

  test("the agent's switch alone keeps it off without a sentence, saved or in the environment", async () => {
    const off = { ai: READY, agent: { on: false, sentence: null } };
    store.rows = [settingsRecord(1, { values: { LLM_PROVIDER: "ollama", LIBREDB_AGENT_ENABLED: "false" } })];
    expect(await states()).toEqual(off);
    store.rows = [settingsRecord(2, { values: { LLM_PROVIDER: "ollama" } })];
    process.env.LIBREDB_AGENT_ENABLED = "off";
    expect(await states()).toEqual(off);
  });

  test("a hold says its reason, also over a switch that is off", async () => {
    process.env.LLM_PROVIDER = "ollama";
    process.env.LIBREDB_AGENT_ENABLED = "false";
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    expect(await states()).toEqual({ ai: READY, agent: { on: false, sentence: ACCESS_REVIEW_HOLD_SENTENCE } });
  });

  test("a read-only page says it too", async () => {
    process.env.STORAGE_PROVIDER = "local";
    installStoredSettings(null);
    expect((await states()).ai.on).toBe(false);
    process.env.LLM_PROVIDER = "ollama";
    expect(await states()).toEqual({ ai: READY, agent: READY });
  });

  test.each([
    ["the model is taken away", { LLM_PROVIDER: "ollama" }, { LLM_PROVIDER: "custom" }, false],
    ["the model is set up", { LLM_PROVIDER: "custom" }, { LLM_PROVIDER: "ollama" }, true],
  ])(
    "one answer is about one version, also where another replica saves meanwhile: %s",
    async (_case, before, after, on) => {
      store.rows = [settingsRecord(1, { values: before })];
      const { resolveAgentAvailability } = agentConfiguration;
      const asked = spyOn(agentConfiguration, "resolveAgentAvailability").mockImplementationOnce(async () => {
        const availability = await resolveAgentAvailability();
        store.rows.push(settingsRecord(2, { values: after }));
        await installedStoredSettings()?.readNow();
        return availability;
      });
      const answer = await settingsAnswer(SESSION);
      asked.mockRestore();
      expect(answer.record.version).toBe(2);
      expect(answer.settings.find(({ name }) => name === "LLM_PROVIDER")?.value).toBe(after.LLM_PROVIDER);
      expect([answer.states.ai.on, answer.states.agent.on]).toEqual([on, on]);
    },
  );

  describe("while the directory of the ledger does not answer", () => {
    let silence: PromiseWithResolvers<void>;
    let directory: { mockRestore(): void };

    beforeEach(() => {
      process.env.LLM_PROVIDER = "ollama";
      silence = Promise.withResolvers();
      directory = spyOn(fsPromises, "writeFile").mockImplementation(() => silence.promise);
    });
    afterEach(() => {
      directory.mockRestore();
      silence.resolve();
    });

    test("the page is answered after 2 seconds and says so, and a later answer counts the next time", async () => {
      const late = `the agent's durable ledger at "${ledger}" did not answer within 2 seconds; check that the directory WORKFLOW_LOCAL_DATA_DIR names, and the volume it lies on, can be reached`;
      expect((await settingsAnswer(SESSION)).states).toMatchObject({ ai: READY, agent: { on: false, sentence: late } });
      silence.resolve();
      expect(await states()).toEqual({ ai: READY, agent: READY });
    });

    test("so is one that can only be read", async () => {
      process.env.STORAGE_PROVIDER = "local";
      installStoredSettings(null);
      const { agent } = (await settingsAnswer(SESSION)).states;
      expect(agent.sentence).toContain("did not answer within 2 seconds");
    });

    test("a save that switched the agent off meanwhile is what the answer says, without a second wait", async () => {
      const asked = spyOn(agentConfiguration, "resolveAgentAvailability");
      const answer = settingsAnswer(SESSION);
      await Bun.sleep(1000);
      store.rows.push(settingsRecord(1, { values: { LIBREDB_AGENT_ENABLED: "false" } }));
      await installedStoredSettings()?.readNow();
      const { record, states: said } = await answer;
      const questions = asked.mock.calls.length;
      asked.mockRestore();
      expect(questions).toBe(1);
      expect(record.version).toBe(1);
      // Off by its switch alone, so nothing of the directory is said.
      expect(said.agent).toEqual({ on: false, sentence: null });
    });
  });

  test("a quick answer leaves no timer behind", async () => {
    process.env.LLM_PROVIDER = "ollama";
    const set = spyOn(globalThis, "setTimeout");
    const cleared = spyOn(globalThis, "clearTimeout");
    try {
      await settingsAnswer(SESSION);
      const waits = set.mock.results
        .filter((_, at) => set.mock.calls[at][1] === 2000)
        .map(({ value }) => value as ReturnType<typeof setTimeout>);
      expect(waits.length).toBeGreaterThan(0);
      const ended = cleared.mock.calls.map(([timer]) => timer);
      expect(waits.filter((timer) => !ended.includes(timer))).toEqual([]);
    } finally {
      set.mockRestore();
      cleared.mockRestore();
    }
  });

  test("a directory whose name may hold a password is not shown, whatever is wrong with its ledger", async () => {
    const secret = randomUUID();
    const directory = path.join(ledger, `ada-${secret}@host`);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "version.txt"), "another");
    process.env.LLM_PROVIDER = "ollama";
    // Another spelling of the path than the one the sentence quotes.
    process.env.WORKFLOW_LOCAL_DATA_DIR = `${ledger}//ada-${secret}@host`;
    const answer = await settingsAnswer(SESSION);
    expect(answer.states.agent).toEqual({ on: false, sentence: HIDDEN("WORKFLOW_LOCAL_DATA_DIR") });
    expect(JSON.stringify(answer)).not.toContain(secret);
  });

  test("a value that is not shown on its row is not shown here", async () => {
    const secret = randomUUID();
    process.env.LLM_PROVIDER = "ollama";
    process.env.LLM_CONTEXT_WINDOW = `https://ada:${secret}@h.test/v1`;
    const hidden = await settingsAnswer(SESSION);
    expect(hidden.states).toMatchObject({ ai: READY, agent: { on: false, sentence: HIDDEN("LLM_CONTEXT_WINDOW") } });
    process.env.LLM_MODEL_EFFORT = `https://ada:${secret}@h.test/v1`;
    const effort = await settingsAnswer(SESSION);
    expect(effort.states).toMatchObject(both(HIDDEN("LLM_MODEL_EFFORT")));
    expect(JSON.stringify([hidden, effort])).not.toContain(secret);
  });

  test("a sentence about one setting that quotes the hidden value of another is not shown, in no place", async () => {
    const secret = randomUUID();
    const model = ` https://ada:${secret}@h.test/x`;
    Object.assign(process.env, { LLM_PROVIDER: "openai", LLM_API_KEY: randomUUID(), LLM_MODEL_EFFORT: "low" });
    process.env.LLM_MODEL = model;
    // As src/lib/agent/model-adapter.ts words it.
    const refuse = () => {
      throw new LLMConfigError(`LLM_MODEL_EFFORT "low" was refused for the model "${model.trim()}" (openai).`);
    };
    const readers = [
      spyOn(modelReaders, "validateConfig").mockImplementation(refuse),
      spyOn(modelReaders, "validModelEffort").mockImplementation(refuse),
    ];
    const answer = await settingsAnswer(SESSION);
    for (const reader of readers) reader.mockRestore();
    expect(answer.states).toMatchObject(both(HIDDEN("LLM_MODEL")));
    expect(answer.settings.find(({ name }) => name === "LLM_MODEL_EFFORT")?.problem).toBe(HIDDEN("LLM_MODEL"));
    expect(JSON.stringify(answer)).not.toContain(secret);
  });

  test("a hidden value is found in a sentence that names no setting, in another case and without its spaces", () => {
    process.env.LLM_MODEL = " https://Ada:pw@h.test/x ";
    expect(shownSentence('No model "https://ada:pw@h.test/x".')).toBe(HIDDEN("LLM_MODEL"));
    process.env.LLM_MODEL = "gpt-4o";
    expect(shownSentence('No model "gpt-4o".')).toBe('No model "gpt-4o".');
  });

  test("a hidden value is not blamed for a setting whose name begins like its own", async () => {
    Object.assign(process.env, { LLM_PROVIDER: "ollama", LLM_MODEL: "qwen@sha256:4abc", LLM_MODEL_EFFORT: "low" });
    expect((await states()).ai.sentence).toStartWith("LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only");
  });

  test("an address in the environment that no call can use stops both", async () => {
    process.env.LLM_PROVIDER = "custom";
    for (const address of ["localhost:11434/v1", "ftp://x/v1"]) {
      process.env.LLM_API_URL = address;
      // oxlint-disable-next-line no-await-in-loop -- one environment after the other.
      expect((await settingsAnswer(SESSION)).states).toMatchObject(
        both(
          "LLM_API_URL has to be an address that begins with http:// or https:// and holds no user name and no password.",
        ),
      );
    }
    const secret = randomUUID();
    process.env.LLM_API_URL = `https://ada:${secret}@h.test/v1`;
    const hidden = await settingsAnswer(SESSION);
    expect(hidden.states).toMatchObject(both(HIDDEN("LLM_API_URL")));
    expect(JSON.stringify(hidden)).not.toContain(secret);
  });

  test("the example text is no key where the provider needs one", async () => {
    process.env.LLM_API_KEY = "your_api_key_here";
    const { states: missing, settings } = await settingsAnswer(SESSION);
    const row = settings.find(({ name }) => name === "LLM_API_KEY");
    expect(missing).toMatchObject(both(row?.problem as string));
    process.env.LLM_PROVIDER = "ollama";
    expect(await states()).toEqual({ ai: READY, agent: READY });
  });

  test("a context window the agent does not start with is saved, and stops the agent alone", async () => {
    store.rows = [settingsRecord(1, { values: { LLM_PROVIDER: "ollama", LLM_CONTEXT_WINDOW: "16383" } })];
    const { states: small, settings } = await settingsAnswer(SESSION);
    expect(small.ai).toEqual(READY);
    expect(small.agent.on).toBe(false);
    expect(small.agent.sentence).toStartWith("LLM_CONTEXT_WINDOW is set to 16,383 tokens. The agent starts at 16,384");
    expect(settings.find(({ name }) => name === "LLM_CONTEXT_WINDOW")?.problem).toBeNull();
    store.rows = [settingsRecord(2, { values: { LLM_PROVIDER: "ollama", LLM_CONTEXT_WINDOW: "16384" } })];
    expect(await states()).toEqual({ ai: READY, agent: READY });
  });

  test("an answer adds no line of its own about a provider nobody knows to the one of the agent", async () => {
    process.env.LLM_PROVIDER = "opnai";
    process.env.LLM_API_KEY = randomUUID();
    await settingsAnswer(SESSION);
    expect(log.text().split("LLM_PROVIDER names no provider")).toHaveLength(2);
  });
});

describe("the state of MCP", () => {
  const ADDRESS = "LIBREDB_MCP_URL";
  const READY_VALUES = {
    LIBREDB_MCP_ENABLED: "true",
    [ADDRESS]: "https://studio.test/api/mcp",
    LIBREDB_MCP_TOKEN_LABEL: "team-a",
  };
  const mcp = async (values: Readonly<Record<string, string>>) => {
    store.rows = [settingsRecord((store.rows.at(-1)?.version ?? 0) + 1, { values })];
    return (await settingsAnswer(SESSION)).states.mcp;
  };

  test("on, and off by its switch alone", async () => {
    expect(await mcp(READY_VALUES)).toEqual(READY);
    expect(await mcp({ ...READY_VALUES, LIBREDB_MCP_ENABLED: "false" })).toEqual({ on: false, sentence: null });
  });

  test("off with a part missing says both, and on with a part missing says that one", async () => {
    const { [ADDRESS]: _address, ...without } = READY_VALUES;
    const missing =
      "LIBREDB_MCP_URL is not set: set it to the address clients use, such as https://studio.example.com/api/mcp.";
    expect(await mcp(without)).toEqual({ on: false, sentence: missing });
    expect(await mcp({ ...without, LIBREDB_MCP_ENABLED: "false" })).toEqual({
      on: false,
      sentence: `LIBREDB_MCP_ENABLED is off: set it to true, on or 1 to enable MCP; ${missing}`,
    });
  });

  test("a hold says its reason alone", async () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    const { sentence } = await mcp({});
    expect(sentence).toStartWith("KUBERNETES_ACCESS_REVIEW is on");
    expect(sentence).toEndWith("whatever LIBREDB_MCP_ENABLED says.");
  });

  test("an address of the environment that cannot be used, and one that may hold a password", async () => {
    process.env[ADDRESS] = "https://studio.test/api/mcp/";
    expect((await mcp(READY_VALUES)).sentence).toBe("LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash.");
    process.env[ADDRESS] = `https://ada:${randomUUID()}@studio.test/api/mcp`;
    expect((await mcp(READY_VALUES)).sentence).toBe(HIDDEN(ADDRESS));
  });

  test("settings that are not known are named in one sentence", async () => {
    store.rows = [changedOutsideStudio(settingsRecord(1, { values: READY_VALUES }), "team-a", "team-b")];
    expect((await settingsAnswer(SESSION)).states.mcp).toEqual({
      on: false,
      sentence: unknownSettingSentence(
        ["LIBREDB_MCP_ENABLED", ADDRESS, "LIBREDB_MCP_TOKEN_LABEL", "LIBREDB_MCP_TOKEN_TTL_DAYS"],
        "refused",
      ),
    });
  });
});
