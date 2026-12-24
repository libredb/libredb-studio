/** What is wrong with a set of stored values as this server would read them (src/lib/settings/validate.ts). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { agentModelTurnTimeoutMs, isAgentSwitchedOff, isThreadContextEnabled } from "@/lib/agent/config";
import { aiOnUserConnectionsEnabled } from "@/lib/config/user-connections-ai";
import { LLM_MODEL_EFFORTS } from "@/lib/llm/types";
import { MCP_ENABLED_INVALID_MESSAGE } from "@/lib/mcp/config";
import { EDITABLE_SETTINGS, type EditableSettingName } from "@/lib/settings/definitions";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { problemsOf } from "@/lib/settings/validate";
import { MCP_DEFAULT_URL_ENV, type SettingSource } from "@/lib/settings/values";
import { captureConsole } from "../../../helpers/console-lines";
import { setEgressFlag } from "../../../helpers/egress-flag";

const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const NOT_SHOWN = "Studio cannot use the stored value, and does not show it.";
const environment = { ...process.env };

beforeEach(() => {
  for (const name of EDITABLE_SETTINGS.keys()) delete process.env[name];
  delete process.env[MCP_DEFAULT_URL_ENV];
  setEgressFlag(undefined);
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  delete process.env.LIBREDB_STORED_SETTINGS;
  delete process.env.GOVERNANCE_SOURCE;
});
afterEach(() => {
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
});

describe("problemsOf", () => {
  test("nothing stored and accepted texts have no problem, and a name this version does not edit is left out", () => {
    expect(problemsOf({})).toEqual({});
    expect(problemsOf({ [DOWNLOAD]: "0", [UPLOAD]: "5", LATER_SETTING: "not looked at" })).toEqual({});
  });

  test("a text the page would not take has the sentence of the page, and the other setting none", () => {
    expect(problemsOf({ [DOWNLOAD]: "2 GiB", [UPLOAD]: "5" })).toEqual({
      [DOWNLOAD]: `${NOT_SHOWN} Type a whole number of bytes, or 0: downloads are off.`,
    });
  });

  test("a spelling a save would not have stored is a problem, and no reader is given it", () => {
    expect(problemsOf({ [DOWNLOAD]: "05", [UPLOAD]: "5" })).toEqual({
      [DOWNLOAD]: unknownSettingSentence(DOWNLOAD, "invalid"),
    });
  });

  test.each([DOWNLOAD, UPLOAD])("a variable nobody can read has the reader's own sentence: %s", (name) => {
    process.env[name] = "2 GiB";
    // The variable is what the reader is given, so a stored value beside it changes nothing.
    for (const stored of [{}, { [name]: "5" }]) {
      const problems = problemsOf(stored);
      expect(Object.keys(problems)).toEqual([name]);
      expect(problems[name]).toStartWith(`${name} must be a whole number of bytes`);
      expect(problems[name]).toEndWith('got "2 GiB".');
    }
  });

  test("a stored text behind a variable has none, because nothing reads it", () => {
    process.env[DOWNLOAD] = "7";
    expect(problemsOf({ [DOWNLOAD]: "2 GiB" })).toEqual({});
  });

  test("a stored text is never repeated", () => {
    const text = randomUUID();
    expect(JSON.stringify(problemsOf({ [DOWNLOAD]: text, [UPLOAD]: `${text}\n1` }))).not.toContain(text);
  });
});

/** The readers that refuse no text and fall back instead, so `problemsOf` asks none of them. */
describe("a reader that refuses nothing takes each accepted text for what it says", () => {
  test.each([
    ["LIBREDB_AGENT_ENABLED", isAgentSwitchedOff, { true: false, false: true }],
    ["LIBREDB_AGENT_THREAD_CONTEXT", isThreadContextEnabled, { true: true, false: false }],
    ["LIBREDB_AI_ON_USER_CONNECTIONS", aiOnUserConnectionsEnabled, { true: true, false: false }],
    ["AGENT_MODEL_TURN_TIMEOUT_MS", agentModelTurnTimeoutMs, { 1: 1, 90001: 90001, 179999: 179999 }],
  ] as [EditableSettingName, (source: SettingSource) => unknown, Record<string, unknown>][])(
    "%s",
    (name, read, texts) => {
      for (const [text, value] of Object.entries(texts)) {
        expect(problemsOf({ [name]: text })).toEqual({});
        expect(read((asked) => (asked === name ? { from: "store", text } : { from: "default" }))).toBe(value);
      }
    },
  );
});

describe("problemsOf the settings of MCP", () => {
  test("what is missing is no problem, and neither is a value of the launcher", () => {
    expect(problemsOf({ LIBREDB_MCP_ENABLED: "true" })).toEqual({});
    process.env[MCP_DEFAULT_URL_ENV] = "http://127.0.0.1:3000/api/mcp";
    expect(problemsOf({ LIBREDB_MCP_ENABLED: "true", LIBREDB_MCP_TOKEN_LABEL: "team-a" })).toEqual({});
  });

  test("a variable its reader refuses has the reader's sentence, whatever is stored beside it", () => {
    process.env.LIBREDB_MCP_ENABLED = "maybe";
    process.env.LIBREDB_MCP_URL = "https://studio.test/api/mcp/";
    process.env.LIBREDB_MCP_TOKEN_TTL_DAYS = "366";
    const problems = {
      LIBREDB_MCP_ENABLED: `${MCP_ENABLED_INVALID_MESSAGE}.`,
      LIBREDB_MCP_URL: "LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash.",
      LIBREDB_MCP_TOKEN_TTL_DAYS: "LIBREDB_MCP_TOKEN_TTL_DAYS must be a whole number of days from 1 to 365.",
    };
    expect(problemsOf({})).toEqual(problems);
    expect(problemsOf({ LIBREDB_MCP_URL: "https://studio.test/api/mcp" })).toEqual(problems);
  });
});

describe("problemsOf the settings of the model", () => {
  const P = "LLM_PROVIDER";
  const E = "LLM_MODEL_EFFORT";
  const W = "LLM_CONTEXT_WINDOW";
  const notWith = (provider: string) =>
    `LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only; unset it for the ${provider} provider.`;

  test("a setup that only lacks a part has none", () => {
    for (const provider of ["gemini", "openai", "custom"]) expect(problemsOf({ [P]: provider })).toEqual({});
    expect(problemsOf({ [P]: "openai", [E]: "low", [W]: "32768" })).toEqual({});
  });

  test("an effort is judged with the provider in force, whichever side each of them is on", () => {
    expect(problemsOf({ [E]: "low" })).toEqual({ [E]: notWith("gemini") });
    expect(problemsOf({ [E]: "low", [P]: "ollama" })).toEqual({ [E]: notWith("ollama") });
    process.env[P] = "openai";
    expect(problemsOf({ [E]: "low", [P]: "ollama" })).toEqual({});
    process.env[P] = "gemini";
    process.env[E] = "low";
    expect(problemsOf({ [P]: "openai" })).toEqual({ [E]: notWith("gemini") });
  });

  test("a wrong effort or context window in the environment has the reader's sentence", () => {
    process.env[E] = "extreme";
    process.env[W] = "32k";
    expect(problemsOf({ [P]: "openai" })).toEqual({
      [E]: `Unknown LLM_MODEL_EFFORT "extreme". Allowed values: ${LLM_MODEL_EFFORTS.join(", ")}.`,
      [W]: 'LLM_CONTEXT_WINDOW is "32k". It must be a whole number of tokens above zero, such as 32768.',
    });
  });

  test("a stored provider this version does not know has the problem alone", () => {
    expect(problemsOf({ [P]: "a-newer-one", [E]: "low" })).toEqual({
      [P]: `${NOT_SHOWN} Choose one of: gemini, openai, ollama, custom.`,
    });
  });

  test.each(["opnai", " openai "])("a provider in the environment nobody knows says what is used: %j", (name) => {
    const log = captureConsole();
    process.env[P] = name;
    const problems = problemsOf({});
    log.restore();
    expect(problems).toEqual({
      [P]: `Studio does not know the provider "${name}", so it uses gemini. It knows gemini, openai, ollama and custom.`,
    });
    process.env[P] = "OpenAI";
    expect(problemsOf({})).toEqual({});
  });

  test("the example text of .env.example is no key", () => {
    process.env.LLM_API_KEY = "your_api_key_here";
    expect(problemsOf({})).toEqual({
      LLM_API_KEY:
        "This is the example text of .env.example and no key. Delete the line LLM_API_KEY from the environment of the server to type the key here.",
    });
    process.env.LLM_API_KEY = randomUUID();
    expect(problemsOf({})).toEqual({});
  });

  test("and where nothing can be typed on the page, the sentence does not say so", () => {
    process.env.LLM_API_KEY = "your_api_key_here";
    process.env.LIBREDB_STORED_SETTINGS = "false";
    expect(problemsOf({})).toEqual({
      LLM_API_KEY:
        "This is the example text of .env.example and no key. Set LLM_API_KEY to your key in the environment of the server.",
    });
  });

  test("an address in the environment that no call can use has one sentence, which does not quote it", () => {
    const secret = randomUUID();
    for (const address of [
      "localhost:11434/v1",
      "ftp://x/v1",
      "http://",
      `https://ada:${secret}@h.test/v1`,
      "http://u@h",
    ]) {
      process.env.LLM_API_URL = address;
      expect(problemsOf({}), address).toEqual({
        LLM_API_URL:
          "LLM_API_URL has to be an address that begins with http:// or https:// and holds no user name and no password.",
      });
    }
    for (const address of ["http://localhost:11434/v1", " HTTPS://proxy.test/v1?a=1 "]) {
      process.env.LLM_API_URL = address;
      expect(problemsOf({}), address).toEqual({});
    }
  });

  test("a check is left out while a text it needs was refused", () => {
    expect(problemsOf({ [E]: "low" }, [P])).toEqual({});
    expect(problemsOf({ [E]: "low" }, [W])).toEqual({ [E]: notWith("gemini") });
  });

  test("asking writes no line about a provider nobody knows", () => {
    const log = captureConsole();
    process.env[P] = "opnai";
    problemsOf({});
    log.restore();
    expect(log.text()).not.toContain("[LLM]");
  });

  test("a text in another spelling than a save stores is not used, and says so", () => {
    expect(problemsOf({ [P]: "OpenAI", [UPLOAD]: "05" })).toEqual({
      [P]: unknownSettingSentence(P, "invalid"),
      [UPLOAD]: unknownSettingSentence(UPLOAD, "invalid"),
    });
  });

  test("an address the private network guard holds is not judged, and is no problem of another setting", () => {
    setEgressFlag("true");
    expect(problemsOf({ [P]: "openai", LLM_API_URL: "no address", [E]: "low" })).toEqual({});
  });
});
