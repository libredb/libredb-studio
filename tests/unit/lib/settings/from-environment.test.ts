/**
 * What of the environment can be copied into the store and which variables can go afterwards
 * (src/lib/settings/from-environment.ts).
 *
 * Both are held by what the readers do and not by the rules: a copy has to ask the same server the same way as the
 * variable it came from, and deleting every variable named as removable has to leave everything in force as it was, over
 * all combinations of key, provider, address and private network guard.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { agentModelTurnTimeoutMs, isAgentSwitchedOff, isThreadContextEnabled } from "@/lib/agent/config";
import { createAgentModel } from "@/lib/agent/model-adapter";
import { downloadMaxBytes } from "@/lib/api/object-download";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import { limitFor, type RateLimitBucket } from "@/lib/api/rate-limit";
import { aiOnUserConnectionsEnabled } from "@/lib/config/user-connections-ai";
import { createLLMProvider } from "@/lib/llm/factory";
import { resolveConfig, validContextWindow } from "@/lib/llm/utils/config";
import { acceptedText } from "@/lib/settings/accepted";
import type { EnvironmentCopy } from "@/lib/settings/answer";
import { EDITABLE_SETTINGS, type EditableSettingName, SETTINGS } from "@/lib/settings/definitions";
import { type CopiedText, copyOf, environmentCopies } from "@/lib/settings/from-environment";
import { sealModelKey } from "@/lib/settings/model-key";
import { createStoredSettings, installStoredSettings, type StoredSettingsService } from "@/lib/settings/stored";
import { problemsOf } from "@/lib/settings/validate";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { captureConsole } from "../../../helpers/console-lines";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { FakeSettingsStore } from "../../../helpers/fake-settings-store";
import { MCP_READERS } from "../../../helpers/mcp-setting-texts";
import { changedOutsideStudio, settingsRecord } from "../../../helpers/settings-record";

const K = "LLM_API_KEY";
const P = "LLM_PROVIDER";
const U = "LLM_API_URL";
const M = "LLM_MODEL";
const E = "LLM_MODEL_EFFORT";
const W = "LLM_CONTEXT_WINDOW";
const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const AGENT = "LIBREDB_AGENT_ENABLED";
const CONTEXT = "LIBREDB_AGENT_THREAD_CONTEXT";
const OWN = "LIBREDB_AI_ON_USER_CONNECTIONS";
const TIMEOUT = "AGENT_MODEL_TURN_TIMEOUT_MS";
const ADDRESS = "LIBREDB_MCP_URL";
const LABEL = "LIBREDB_MCP_TOKEN_LABEL";

type Texts = Readonly<Partial<Record<EditableSettingName, string>>>;

const environment = { ...process.env };
let store: FakeSettingsStore;
let lines: ReturnType<typeof captureConsole>;

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  resetStorageEncryptionKey();
  store = new FakeSettingsStore();
  lines = captureConsole();
});

afterEach(() => {
  lines.restore();
  installStoredSettings(null);
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
  resetStorageEncryptionKey();
});

/** A Studio that starts over the store, as after a restart. */
async function start(): Promise<StoredSettingsService> {
  const service = createStoredSettings({ open: async () => store });
  installStoredSettings(service);
  await service.upToDate();
  return service;
}

/** Puts one record in force that holds `texts`, its key sealed for the values beside it. */
function hold({ [K]: key, ...values }: Texts): void {
  const sealed = key === undefined ? null : sealModelKey(key, values);
  store.rows = [settingsRecord(1, { values, secrets: sealed === null ? {} : { [K]: sealed.digest } })];
  store.sealed = sealed === null ? {} : { [K]: sealed.sealed };
}

/** What can be copied, as GET asks it. */
async function copies(): Promise<ReadonlyMap<string, EnvironmentCopy>> {
  const state = (await start()).snapshot();
  return environmentCopies(state, problemsOf(state.held?.values ?? {}));
}

const copied = (name: EditableSettingName): CopiedText | null => copyOf(name, problemsOf({}));

/** Every request the chat and the agent send for one question, with what it is sent with, or why none is. */
async function asked(): Promise<unknown[]> {
  const requests: unknown[] = [];
  const answer = async (input: unknown, init?: RequestInit) => {
    const sent = new Request(input as string, init);
    const headers = [sent.headers.get("authorization"), sent.headers.get("x-goog-api-key")];
    const { model, reasoning_effort, reasoning } = (await sent.json()) as Record<string, unknown>;
    requests.push([sent.url, headers, model, reasoning_effort, reasoning]);
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  const fetched = spyOn(globalThis, "fetch").mockImplementation(answer as unknown as typeof fetch);
  const told = (error: unknown) => requests.push(String(error));
  try {
    await (await createLLMProvider()).stream({ messages: [{ role: "user", content: "a" }] }).catch(told);
    const { model } = await createAgentModel({ fetch: answer as never });
    await model
      .doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "a" }] }] })
      .then(() => undefined, told);
  } catch (error) {
    told(error);
  } finally {
    fetched.mockRestore();
  }
  return requests;
}

const most = (bucket: RateLimitBucket) => () => limitFor(bucket).max;
const windowOf = (bucket: RateLimitBucket) => () => limitFor(bucket).windowSeconds;

/** What the readers of a setting make of it. */
const READ_AS: Readonly<Record<EditableSettingName, () => unknown>> = {
  [P]: asked,
  [K]: asked,
  [M]: asked,
  [U]: asked,
  [E]: asked,
  [W]: () => validContextWindow(resolveConfig()),
  [DOWNLOAD]: () => downloadMaxBytes(),
  [UPLOAD]: () => uploadMaxBytes(),
  [AGENT]: () => isAgentSwitchedOff(),
  [CONTEXT]: () => isThreadContextEnabled(),
  [OWN]: () => aiOnUserConnectionsEnabled(),
  [TIMEOUT]: () => agentModelTurnTimeoutMs(),
  RATE_LIMIT_LOGIN_MAX: most("login_client"),
  RATE_LIMIT_LOGIN_WINDOW_SEC: windowOf("login_client"),
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: most("login_account"),
  RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC: windowOf("login_account"),
  RATE_LIMIT_PASSKEY_MAX: most("passkey_client"),
  RATE_LIMIT_PASSKEY_WINDOW_SEC: windowOf("passkey_client"),
  RATE_LIMIT_AI_MAX: most("ai"),
  RATE_LIMIT_AI_WINDOW_SEC: windowOf("ai"),
  RATE_LIMIT_QUERY_MAX: most("query"),
  RATE_LIMIT_QUERY_WINDOW_SEC: windowOf("query"),
  RATE_LIMIT_UPLOAD_MAX: most("upload"),
  RATE_LIMIT_UPLOAD_WINDOW_SEC: windowOf("upload"),
  RATE_LIMIT_IMPORT_MAX: most("import"),
  RATE_LIMIT_IMPORT_WINDOW_SEC: windowOf("import"),
  RATE_LIMIT_PASTE_MAX: most("paste"),
  RATE_LIMIT_PASTE_WINDOW_SEC: windowOf("paste"),
  ...MCP_READERS,
};

describe("copyOf", () => {
  test("a variable that is not set or blank has no copy", () => {
    process.env[M] = "  ";
    expect([...EDITABLE_SETTINGS.keys()].filter((name) => copied(name) !== null)).toEqual([]);
  });

  const SWITCH = [
    ["true", "true"],
    [" On\n", "true"],
    ["1", "true"],
    ["FALSE", "false"],
    ["off", "false"],
    ["0", "false"],
  ] as const;
  // The largest numbers are the ones the readers cut a larger one down to.
  const MOST = [
    ["0", "0"],
    [" 050\n", "50"],
    ["1000000", "1000000"],
  ] as const;
  const SIGN_IN_WINDOW = [
    ["0200", "200"],
    ["900", "900"],
  ] as const;
  const WINDOW = [...SIGN_IN_WINDOW, ["1", "1"], ["86400", "86400"]] as const;

  /** For each setting, texts that are copied with the text that is stored, and beside them the rest of the setup. */
  const COPIED: Readonly<Record<EditableSettingName, readonly (readonly [string, string, Texts?])[]>> = {
    [P]: [
      ["gemini", "gemini"],
      ["OpenAI", "openai"],
      ["OLLAMA", "ollama"],
      ["custom", "custom", { [U]: "https://h.test/v1" }],
    ],
    [K]: [
      ["sk-Ab.9_/+=", "sk-Ab.9_/+="],
      // A header is sent without it.
      ["sk-1 \r\n", "sk-1"],
    ],
    [M]: [
      ["GPT-4o", "GPT-4o"],
      ["accounts/a/models/m-d1", "accounts/a/models/m-d1"],
      ["a name", "a name"],
    ],
    [U]: [
      ["https://H.test:443/v1/", "https://h.test/v1"],
      ["http://h.test", "http://h.test"],
      ["https://h.test/a b", "https://h.test/a%20b"],
      ["https://h.test/v1beta", "https://h.test/v1beta"],
      ["https://api.openai.com/v1", "https://api.openai.com/v1"],
    ],
    [E]: [
      ["low", "low", { [P]: "openai", [M]: "gpt-5" }],
      [" High\n", "high", { [P]: "OpenAI", [M]: "gpt-5" }],
    ],
    [W]: [
      ["32768", "32768"],
      [" 5 ", "5"],
    ],
    [DOWNLOAD]: [
      ["0", "0"],
      [" 005 ", "5"],
    ],
    [UPLOAD]: [
      ["0", "0"],
      ["\t7\n", "7"],
    ],
    [AGENT]: SWITCH,
    [CONTEXT]: SWITCH,
    [OWN]: SWITCH,
    [TIMEOUT]: [
      ["1", "1"],
      [" 0120000 ", "120000"],
      ["179999", "179999"],
    ],
    RATE_LIMIT_LOGIN_MAX: MOST,
    RATE_LIMIT_LOGIN_WINDOW_SEC: SIGN_IN_WINDOW,
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: MOST,
    RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC: SIGN_IN_WINDOW,
    RATE_LIMIT_PASSKEY_MAX: MOST,
    RATE_LIMIT_PASSKEY_WINDOW_SEC: SIGN_IN_WINDOW,
    RATE_LIMIT_AI_MAX: MOST,
    RATE_LIMIT_AI_WINDOW_SEC: WINDOW,
    RATE_LIMIT_QUERY_MAX: MOST,
    RATE_LIMIT_QUERY_WINDOW_SEC: WINDOW,
    RATE_LIMIT_UPLOAD_MAX: MOST,
    RATE_LIMIT_UPLOAD_WINDOW_SEC: WINDOW,
    RATE_LIMIT_IMPORT_MAX: MOST,
    RATE_LIMIT_IMPORT_WINDOW_SEC: WINDOW,
    RATE_LIMIT_PASTE_MAX: MOST,
    RATE_LIMIT_PASTE_WINDOW_SEC: WINDOW,
    LIBREDB_MCP_ENABLED: SWITCH,
    [ADDRESS]: [
      ["https://studio.test/api/mcp", "https://studio.test/api/mcp"],
      [" HTTPS://Studio.TEST:443/x/../api/mcp\n", "https://studio.test/api/mcp"],
      // The reader leaves the space out, where the one of the model puts its path behind it.
      ["https://studio.test/api/mcp ", "https://studio.test/api/mcp"],
      ["https://studio.test/a b/api/mcp", "https://studio.test/a%20b/api/mcp"],
    ],
    [LABEL]: [
      ["Team a, 2026", "Team a, 2026"],
      // Its reader leaves the space out, so the tokens are bound to the same label.
      [" team-a \n", "team-a"],
    ],
    LIBREDB_MCP_TOKEN_TTL_DAYS: [
      ["1", "1"],
      [" 007\n", "7"],
      ["365", "365"],
    ],
  };

  const cases = Object.entries(COPIED).flatMap(([name, texts]) =>
    texts.map(([written, text, beside = {}]) => [name as EditableSettingName, written, text, beside] as const),
  );

  test.each(cases)(
    "%s=%j is stored as %j and read the same once the variable is gone",
    async (name, written, text, beside) => {
      for (const provider of name === U ? ["gemini", "openai", "ollama", "custom"] : ["openai"]) {
        if (name !== P) process.env[P] = provider;
        if (name !== K) process.env[K] = `sk-${randomUUID()}`;
        Object.assign(process.env, beside);
        process.env[name] = written;
        expect(copied(name)).toEqual({ text });
        const before = await READ_AS[name]();
        // Both really asked, so the comparison is one of requests.
        if (READ_AS[name] === asked) expect((before as unknown[]).filter(Array.isArray)).toHaveLength(2);
        hold({ ...(name === K ? {} : { [K]: process.env[K] as string }), [name]: text });
        // The key locks the provider and the address, so it goes with them.
        if (name === P || name === U) delete process.env[K];
        delete process.env[name];
        await start();
        expect(await READ_AS[name]()).toEqual(before);
        store = new FakeSettingsStore();
        installStoredSettings(null);
      }
    },
  );

  const OTHERWISE = "Studio uses the space around this value too. Write it without the space in the environment first.";
  const ELSEWHERE =
    "Once stored, this address would lead to another place than it does now. Write it in the environment first with nothing but one slash behind its path.";
  const HIDDEN = "Studio does not show this value, because it may hold a password or a key, so it is not copied.";
  const TYPE_BYTES = "Type a whole number of bytes, or 0: uploads are off.";

  test.each<[EditableSettingName, string, string]>([
    // The reader trims none of these, so today each means something else than its text without the space.
    [P, " openai ", OTHERWISE],
    [K, " sk-1", OTHERWISE],
    [M, " gpt-4o", OTHERWISE],
    [P, "opnai", "Choose one of: gemini, openai, ollama, custom."],
    [K, "two words", "A key has no spaces and no special letters. Paste only the key itself, without the word Bearer."],
    [
      K,
      "your_api_key_here",
      "This is the example text of .env.example and no key. Delete the line LLM_API_KEY from the environment of the server to type the key here.",
    ],
    [M, "https://h.test/m", "Type the name of a model, not an address."],
    [M, "gpt\u200B", "This text holds a character that cannot be seen. Type it instead of pasting it."],
    // The chat puts its path behind the text as it stands.
    [U, "https://h.test/v1 ", ELSEWHERE],
    [U, "https://h.test/v1?", HIDDEN],
    [U, "https://h.test/v1#", HIDDEN],
    [U, "https://h.test/v1//", ELSEWHERE],
    [U, "https://h.test/v1beta/.", ELSEWHERE],
    [U, "https://h.test/v1?key=a", HIDDEN],
    [U, "https://ada:b@h.test/v1", HIDDEN],
    // A save would take each of these.
    [U, "https://h.test/v1/k:b@x", HIDDEN],
    [U, "https://h.test/@b:8/x", HIDDEN],
    [M, "ada:b@h.test/m", HIDDEN],
    [M, "h.test/m?key=b", HIDDEN],
    [M, "accounts/a/models/m#d1", HIDDEN],
    [U, "localhost:11434/v1", "Type an address that begins with http:// or https://."],
    [U, "http://169.254.169.254/v1", "Studio does not send questions to a link-local address."],
    [E, "low", "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the gemini provider."],
    [W, "0032768", 'LLM_CONTEXT_WINDOW is "0032768". It must be a whole number of tokens above zero, such as 32768.'],
    [W, "0", "Type a whole number of tokens, 1 or more."],
    [UPLOAD, "1e5", TYPE_BYTES],
    [UPLOAD, "2 GiB", TYPE_BYTES],
    [UPLOAD, "-1", TYPE_BYTES],
    // The reader cuts the first down to its largest, takes the 12 of the second and counts the third as 1.
    ["RATE_LIMIT_QUERY_MAX", "5000000", "Type a whole number of requests from 1 to 1000000, or 0: no limit."],
    ["RATE_LIMIT_QUERY_MAX", "12 a minute", "Type a whole number of requests from 1 to 1000000, or 0: no limit."],
    ["RATE_LIMIT_QUERY_WINDOW_SEC", "0", "Type a whole number of seconds from 1 to 86400."],
    [
      "RATE_LIMIT_LOGIN_MAX",
      "2",
      "Type a whole number of attempts from 3 to 1000000, or 0: no limit. A lower limit could keep you out of Studio after one or two failed sign-ins.",
    ],
    [
      "RATE_LIMIT_LOGIN_WINDOW_SEC",
      "3600",
      "Type a whole number of seconds from 1 to 900. A longer window could keep you out of Studio for more than 15 minutes.",
    ],
    [TIMEOUT, "180000", "Type a whole number of milliseconds from 1 to 179999."],
    [TIMEOUT, "5e3", "Type a whole number of milliseconds from 1 to 179999."],
    // Only one of the three switches knows these two.
    [OWN, "yes", "Choose true or false."],
    [OWN, '"true"', "Choose true or false."],
    [AGENT, "no", "Choose true or false."],
    [AGENT, "maybe", "Studio uses the default in its place. Choose true or false."],
    [OWN, "maybe", "Studio uses the default in its place. Choose true or false."],
    ["LIBREDB_MCP_ENABLED", "yes", "Choose true or false."],
    [ADDRESS, "https://studio.test/api/mcp/", "Type an address that ends in /api/mcp, with nothing behind it."],
    [ADDRESS, "studio.test/api/mcp", "Type an address that begins with http:// or https://."],
    [ADDRESS, "https://studio.test/api/mcp?x=a", HIDDEN],
    [ADDRESS, "https://ada:b@studio.test/api/mcp", HIDDEN],
    [LABEL, "team\u200B", "This text holds a character that cannot be seen. Type it instead of pasting it."],
    [LABEL, "ada:b@team/a", HIDDEN],
    ["LIBREDB_MCP_TOKEN_TTL_DAYS", "366", "Type a whole number of days from 1 to 365."],
  ])("%s=%j is not copied", (name, written, problem) => {
    process.env[name] = written;
    expect(copied(name)).toEqual({ problem });
  });

  test.each<[EditableSettingName, string]>([
    [P, " openai "],
    [K, " sk-1"],
    [M, " gpt-4o"],
    [U, "https://h.test/v1 "],
    [U, "https://h.test/v1?"],
    [U, "https://h.test/v1#"],
    [U, "https://h.test/v1//"],
    [U, "https://h.test/v1beta/."],
  ])("%s=%j really asks something else than the text a save would store", async (name, written) => {
    const accepted = acceptedText(name, written);
    if ("problem" in accepted) throw new Error(accepted.problem);
    const differs: string[] = [];
    for (const provider of name === P ? [""] : ["gemini", "openai", "custom"]) {
      if (name !== P) process.env[P] = provider;
      if (name !== K) process.env[K] = "sk-1";
      process.env[name] = written;
      // oxlint-disable-next-line no-await-in-loop -- one configuration after the other.
      const before = await asked();
      process.env[name] = accepted.text;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      if (!Bun.deepEquals(await asked(), before)) differs.push(provider);
    }
    expect(differs).not.toEqual([]);
  });

  test("no problem repeats a text that can hold a secret", () => {
    const marker = randomUUID();
    for (const text of [marker, ` ${marker}`, `https://ada:${marker}@h.test/`, `https://h.test/?a=${marker}`]) {
      for (const name of EDITABLE_SETTINGS.keys()) {
        process.env[name] = `${text}\u200B`;
        expect(JSON.stringify(copied(name)), name).not.toContain(marker);
        if (name === M || name === K || name === LABEL) continue;
        process.env[name] = text;
        expect(copied(name), name).toHaveProperty("problem");
        expect(JSON.stringify(copied(name)), name).not.toContain(marker);
      }
    }
  });

  test("a reader's sentence that quotes the hidden value of another setting is not handed on", () => {
    const model = `m#${randomUUID()}`;
    Object.assign(process.env, { [M]: model, [E]: "low" });
    expect(copyOf(E, { [E]: `The effort "low" was refused for the model "${model}".` })).toEqual({
      problem:
        "Studio cannot use the value of LLM_MODEL, and does not show it, because it may hold a password or a key.",
    });
  });

  test("a key has no value that is shown, so the shape of a credential does not stop it", () => {
    process.env[K] = "ada:b@h.test/m#1";
    expect(copied(K)).toEqual({ text: "ada:b@h.test/m#1" });
  });

  test("with the private network guard on the address stays, and so does a provider that needs one", () => {
    setEgressFlag("true");
    const stays = { problem: "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so this provider stays in the environment." };
    for (const provider of ["Ollama", "custom"]) {
      process.env[P] = provider;
      expect(copied(P)).toEqual(stays);
      process.env[U] = "https://h.test/v1";
      expect(copied(P)).toEqual({ text: provider.toLowerCase() });
      expect(copied(U)).toEqual({
        problem: "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address stays in the environment.",
      });
      delete process.env[U];
    }
    process.env[P] = "openai";
    expect(copied(P)).toEqual({ text: "openai" });
  });
});

describe("environmentCopies", () => {
  /** What is in force, as every reader of the model has it: the address by where a call goes. */
  function inForce(): unknown {
    try {
      const { apiUrl, ...config } = resolveConfig();
      return { ...config, asked: apiUrl === undefined ? null : new URL(apiUrl).href.replace(/\/$/, "") };
    } catch (error) {
      return (error as Error).message;
    }
  }

  const KEY = `sk-${randomUUID()}`;
  const ADDRESS = "https://Proxy.test/v1/";
  const HELD_ADDRESS = "https://proxy.test/v1";
  const choices = <Value>(...values: readonly Value[]) => values;
  const combinations = choices(undefined, KEY).flatMap((key) =>
    choices(undefined, "OpenAI", "ollama", "custom", "gemini", "opnai").flatMap((provider) =>
      choices(undefined, ADDRESS).flatMap((address) =>
        choices(undefined, "true").map((guard) => ({
          title: [key && "key", provider, address && "address", guard && "guard"].filter(Boolean).join(", ") || "none",
          key,
          provider,
          address,
          guard,
        })),
      ),
    ),
  );
  /** Each stored key, provider and address: none, the one of the environment, another. */
  const records: Texts[] = choices(undefined, KEY, `sk-${randomUUID()}`).flatMap((key) =>
    choices(undefined, "openai", "ollama", "custom", "gemini").flatMap((provider) =>
      choices(undefined, HELD_ADDRESS, "https://other.test/v1").map((address) => ({
        ...(key && { [K]: key }),
        ...(provider && { [P]: provider }),
        ...(address && { [U]: address }),
      })),
    ),
  );

  test.each(combinations)(
    "deleting every removable variable changes nothing in force: $title",
    async ({ key, provider, address, guard }) => {
      const set: Texts = {
        ...(key && { [K]: key }),
        ...(provider && { [P]: provider }),
        ...(address && { [U]: address }),
      };
      setEgressFlag(guard);
      const wrong: unknown[] = [];
      for (const record of records) {
        Object.assign(process.env, set, { [M]: "model-a", [E]: "low" });
        hold({ ...record, [M]: "model-a", [E]: "low" });
        // oxlint-disable-next-line no-await-in-loop -- one Studio after the other.
        const offered = await copies();
        const before = inForce();
        const removable = [...offered].filter(([, copy]) => copy.removable).map(([name]) => name);
        for (const name of removable) delete process.env[name];
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await start();
        const after = inForce();
        if (!Bun.deepEquals(before, after)) wrong.push({ record, removable, before, after });
        if (!removable.includes(M)) wrong.push({ record, removable, missing: M });
        for (const name of Object.keys(set)) delete process.env[name];
      }
      expect(wrong).toEqual([]);
    },
  );

  const copyRow = (stored: EnvironmentCopy["stored"], removable = false, problem: string | null = null) => ({
    stored,
    problem,
    removable,
  });
  const offered = async () => Object.fromEntries(await copies());

  test("a copied variable can go, and a setting without a variable has no copy", async () => {
    Object.assign(process.env, { [K]: KEY, [P]: "OpenAI", [U]: ADDRESS, [M]: "model-a", [E]: "low" });
    expect(await offered()).toEqual({
      [P]: copyRow("none"),
      [K]: copyRow("none"),
      [M]: copyRow("none"),
      [U]: copyRow("none"),
      [E]: copyRow("none"),
    });
    hold({ [K]: KEY, [P]: "openai", [U]: HELD_ADDRESS, [M]: "model-a", [E]: "high", [W]: "5" });
    expect(await offered()).toEqual({
      [P]: copyRow("same", true),
      [K]: copyRow("same", true),
      [M]: copyRow("same", true),
      [U]: copyRow("same", true),
      [E]: copyRow("other"),
    });
  });

  test("the provider and the address stay while the key does", async () => {
    Object.assign(process.env, { [K]: KEY, [P]: "openai", [U]: ADDRESS });
    hold({ [P]: "openai", [U]: HELD_ADDRESS });
    expect(await offered()).toEqual({ [P]: copyRow("same"), [K]: copyRow("none"), [U]: copyRow("same") });
    delete process.env[K];
    expect(await offered()).toEqual({ [P]: copyRow("same", true), [U]: copyRow("same", true) });
  });

  test("the key can go before a provider that is not copied", async () => {
    Object.assign(process.env, { [K]: KEY, [P]: "ollama" });
    const { sealed, digest } = sealModelKey(KEY, {});
    store.rows = [settingsRecord(1, { secrets: { [K]: digest } })];
    store.sealed = { [K]: sealed };
    expect(await offered()).toEqual({ [P]: copyRow("none"), [K]: copyRow("same", true) });
  });

  test("a stored key that does not open, or would open for another place, is another one", async () => {
    process.env[K] = KEY;
    hold({ [K]: KEY });
    expect(await offered()).toEqual({ [K]: copyRow("same", true) });
    // The provider in the store comes into force once the key is gone.
    hold({ [K]: KEY, [P]: "openai" });
    expect(await offered()).toEqual({ [K]: copyRow("other") });
    const { sealed } = store;
    hold({ [K]: KEY });
    store.sealed = sealed;
    expect(await offered()).toEqual({ [K]: copyRow("other") });
    hold({ [K]: KEY });
    process.env[P] = "openai";
    expect(await offered()).toEqual({ [P]: copyRow("none"), [K]: copyRow("other") });
  });

  test("a key the store holds already can go beside a provider that cannot be copied", async () => {
    Object.assign(process.env, { [K]: KEY, [P]: "opnai" });
    // An unknown name is the default provider, for which this one is sealed.
    hold({ [K]: KEY });
    expect((await offered())[K]).toEqual(copyRow("same", true));
  });

  test("the key says which of the two beside it cannot be copied, unless the guard keeps the address", async () => {
    Object.assign(process.env, { [K]: KEY, [P]: "opnai", [U]: `${ADDRESS}?` });
    const beside = (name: string) => `The key is copied together with ${name}, which cannot be copied.`;
    expect((await offered())[K]).toEqual(copyRow("none", false, beside(P)));
    process.env[P] = "openai";
    expect((await offered())[K]).toEqual(copyRow("none", false, beside(U)));
    setEgressFlag("true");
    expect((await offered())[K]).toEqual(copyRow("none"));
    process.env[K] = "two words";
    expect((await offered())[K].problem).toStartWith("A key has no spaces");
  });

  test("nothing is offered while nobody can say what is stored", async () => {
    process.env[UPLOAD] = "5";
    store.rows = [changedOutsideStudio(settingsRecord(1, { values: { [UPLOAD]: "5" } }), '"5"', '"6"')];
    expect(await offered()).toEqual({});
    store.failWith(new Error("connection refused"));
    expect(await offered()).toEqual({});
    store.failWith(null);
    hold({ [UPLOAD]: "5" });
    const service = await start();
    store.failWith(new Error("connection refused"));
    await service.readNow();
    expect(environmentCopies(service.snapshot(), {}).size).toBe(0);
    store.failWith(null);
    await service.readNow();
    expect(environmentCopies(service.snapshot(), {}).size).toBe(1);
    // It still holds the values, and would not after a restart.
    store.rows = [changedOutsideStudio(store.rows[0], '"5"', '"6"')];
    await service.readNow();
    expect(environmentCopies(service.snapshot(), {}).size).toBe(0);
  });
});
