/** What the page takes as a setting's new value (src/lib/settings/accepted.ts), and that each default is among it. */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AGENT_MODEL_TURN_TIMEOUT_MS } from "@/lib/agent/execution-policy";
import { OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-download";
import { OBJECT_UPLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-upload-limits";
import { BUCKETS } from "@/lib/api/rate-limit";
import { DEFAULT_MODELS, DEFAULT_PROVIDER, ownAddress } from "@/lib/llm/model-defaults";
import { MCP_TOKEN_TTL_DAYS_DEFAULT } from "@/lib/mcp/config";
import { acceptedText, SETTING_TEXT_MAX } from "@/lib/settings/accepted";
import { EDITABLE_SETTINGS, type EditableSettingName, isEditableSetting } from "@/lib/settings/definitions";
import { MCP_ACCEPTED, MCP_READERS, MCP_REFUSED } from "../../../helpers/mcp-setting-texts";
import type { ModelSettingName } from "../../../helpers/stored-settings";

/** The default of each editable setting, null for one without; a new editable setting does not compile until it is here. */
const READER_DEFAULTS: Record<EditableSettingName, string | null> = {
  LLM_PROVIDER: DEFAULT_PROVIDER,
  LLM_API_KEY: null,
  LLM_MODEL: DEFAULT_MODELS[DEFAULT_PROVIDER],
  LLM_API_URL: ownAddress(DEFAULT_PROVIDER),
  LLM_MODEL_EFFORT: null,
  LLM_CONTEXT_WINDOW: null,
  LIBREDB_AGENT_ENABLED: "true",
  LIBREDB_AGENT_THREAD_CONTEXT: "true",
  AGENT_MODEL_TURN_TIMEOUT_MS: String(AGENT_MODEL_TURN_TIMEOUT_MS),
  LIBREDB_AI_ON_USER_CONNECTIONS: "false",
  LIBREDB_MCP_ENABLED: "false",
  LIBREDB_MCP_URL: null,
  LIBREDB_MCP_TOKEN_LABEL: null,
  LIBREDB_MCP_TOKEN_TTL_DAYS: String(MCP_TOKEN_TTL_DAYS_DEFAULT),
  RATE_LIMIT_LOGIN_MAX: String(BUCKETS.login_client.maxDefault),
  RATE_LIMIT_LOGIN_WINDOW_SEC: String(BUCKETS.login_client.windowDefault),
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: String(BUCKETS.login_account.maxDefault),
  RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC: String(BUCKETS.login_account.windowDefault),
  RATE_LIMIT_PASSKEY_MAX: String(BUCKETS.passkey_client.maxDefault),
  RATE_LIMIT_PASSKEY_WINDOW_SEC: String(BUCKETS.passkey_client.windowDefault),
  RATE_LIMIT_AI_MAX: String(BUCKETS.ai.maxDefault),
  RATE_LIMIT_AI_WINDOW_SEC: String(BUCKETS.ai.windowDefault),
  RATE_LIMIT_QUERY_MAX: String(BUCKETS.query.maxDefault),
  RATE_LIMIT_QUERY_WINDOW_SEC: String(BUCKETS.query.windowDefault),
  RATE_LIMIT_UPLOAD_MAX: String(BUCKETS.upload.maxDefault),
  RATE_LIMIT_UPLOAD_WINDOW_SEC: String(BUCKETS.upload.windowDefault),
  RATE_LIMIT_IMPORT_MAX: String(BUCKETS.import.maxDefault),
  RATE_LIMIT_IMPORT_WINDOW_SEC: String(BUCKETS.import.windowDefault),
  RATE_LIMIT_PASTE_MAX: String(BUCKETS.paste.maxDefault),
  RATE_LIMIT_PASTE_WINDOW_SEC: String(BUCKETS.paste.windowDefault),
  OBJECT_DOWNLOAD_MAX_BYTES: String(OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES),
  OBJECT_UPLOAD_MAX_BYTES: String(OBJECT_UPLOAD_DEFAULT_MAX_BYTES),
};

const EMPTY = "Type a value, or use the default.";
const TOO_LONG = "A value is at most 4096 characters long.";
const UNSEEN = "This text holds a character that cannot be seen. Type it instead of pasting it.";

describe.each([
  ["OBJECT_DOWNLOAD_MAX_BYTES", "Type a whole number of bytes, or 0: downloads are off."],
  ["OBJECT_UPLOAD_MAX_BYTES", "Type a whole number of bytes, or 0: uploads are off."],
] as const)("%s", (name, notANumber) => {
  test.each([
    ["0", "0"],
    ["1", "1"],
    [" 1048576\n", "1048576"],
    ["9007199254740991", "9007199254740991"],
  ])("takes %j as %j", (typed, text) => {
    expect(acceptedText(name, typed)).toEqual({ text });
  });

  test.each([
    ["", EMPTY],
    [" \n ", EMPTY],
    ["-1", notANumber],
    ["1.5", notANumber],
    ["1e9", notANumber],
    ["2 GiB", notANumber],
    ["9007199254740992", notANumber],
    ["9007199254740993", notANumber],
    ["1\n2", UNSEEN],
    ["1\u00002", UNSEEN],
    ["1\u20282", UNSEEN],
  ])("refuses %j", (typed, problem) => {
    expect(acceptedText(name, typed)).toEqual({ problem });
  });

  test("refuses a text longer than a setting holds, spaces around it not counted", () => {
    expect(acceptedText(name, "9".repeat(SETTING_TEXT_MAX + 1))).toEqual({ problem: TOO_LONG });
    expect(acceptedText(name, `1${" ".repeat(SETTING_TEXT_MAX)}`)).toEqual({ text: "1" });
  });
});

const TIMEOUT = "Type a whole number of milliseconds from 1 to 179999.";

describe("AGENT_MODEL_TURN_TIMEOUT_MS", () => {
  test.each(["1", "90000", "179999"])("takes %j", (text) => {
    expect(acceptedText("AGENT_MODEL_TURN_TIMEOUT_MS", text)).toEqual({ text });
  });

  test.each(["0", "180000", "-1", "1.5", "90s"])("refuses %j and says the range", (typed) => {
    expect(acceptedText("AGENT_MODEL_TURN_TIMEOUT_MS", typed)).toEqual({ problem: TIMEOUT });
  });
});

describe.each([
  "LIBREDB_AGENT_ENABLED",
  "LIBREDB_AGENT_THREAD_CONTEXT",
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "LIBREDB_MCP_ENABLED",
] as const)("the switch %s", (name) => {
  test("is stored as true or false", () => {
    expect(acceptedText(name, "true")).toEqual({ text: "true" });
    expect(acceptedText(name, " false\n")).toEqual({ text: "false" });
  });

  test.each(["on", "off", "1", "0", "yes", "TRUE", "maybe"])("takes no other spelling, such as %j", (typed) => {
    expect(acceptedText(name, typed)).toEqual({ problem: "Choose true or false." });
  });
});

describe("the settings of MCP", () => {
  test.each(MCP_ACCEPTED)("%s takes %j as %j, and its reader makes the same of both", (name, typed, text) => {
    expect(acceptedText(name, typed)).toEqual({ text });
    expect(acceptedText(name, text)).toEqual({ text });
    const read = (given: string) => MCP_READERS[name](() => ({ from: "store", text: given }));
    expect(read(text)).toEqual(read(typed));
    // The stored text is in the reader's own spelling.
    expect(read(text)).toMatchObject(name === "LIBREDB_MCP_ENABLED" ? {} : { ok: true });
    const reading = read(text);
    if ("value" in reading) expect(String(reading.value)).toBe(text);
  });

  test.each(MCP_REFUSED)("%s refuses %j", (name, typed, problem) => {
    expect(acceptedText(name, typed)).toEqual({ problem });
  });

  test("an address the reader refuses is refused, and one that is too long written out as well", () => {
    for (const [name, typed] of MCP_REFUSED) {
      if (name !== "LIBREDB_MCP_URL" || typed.trim() === "" || typed.includes("\u200b")) continue;
      expect(
        MCP_READERS[name](() => ({ from: "store", text: typed })),
        typed,
      ).toMatchObject({ ok: false });
    }
    const long = `https://studio.test/${"\u00e9".repeat(1000)}/api/mcp`;
    expect(acceptedText("LIBREDB_MCP_URL", long)).toEqual({ problem: ADDRESS_TOO_LONG });
  });
});

const SIGN_IN_LIMIT = "Type a whole number of attempts from 3 to 1000000, or 0: no limit.";
const SIGN_IN_WINDOW = "Type a whole number of seconds from 1 to 900.";
const LIMIT = "Type a whole number of requests from 1 to 1000000, or 0: no limit.";
const WINDOW = "Type a whole number of seconds from 1 to 86400.";

describe.each([
  ["LOGIN", SIGN_IN_LIMIT, ["0", "3", "1000000"], ["1000001"], SIGN_IN_WINDOW, "900", []],
  ["LOGIN_ACCOUNT", SIGN_IN_LIMIT, ["0", "3", "1000000"], ["1000001"], SIGN_IN_WINDOW, "900", []],
  ["PASSKEY", SIGN_IN_LIMIT, ["0", "3", "1000000"], ["1000001"], SIGN_IN_WINDOW, "900", []],
  ["AI", LIMIT, ["0", "1", "1000000"], ["1000001"], WINDOW, "86400", ["86401"]],
  ["QUERY", LIMIT, ["0", "1", "1000000"], ["1000001"], WINDOW, "86400", ["86401"]],
  ["UPLOAD", LIMIT, ["0", "1", "1000000"], ["1000001"], WINDOW, "86400", ["86401"]],
  ["IMPORT", LIMIT, ["0", "1", "1000000"], ["1000001"], WINDOW, "86400", ["86401"]],
  ["PASTE", LIMIT, ["0", "1", "1000000"], ["1000001"], WINDOW, "86400", ["86401"]],
] as const)("the limit RATE_LIMIT_%s", (scope, limit, limits, notLimits, window, longest, notWindows) => {
  test("takes a number in its range, or 0 for no limit, and says the range otherwise", () => {
    const name = `RATE_LIMIT_${scope}_MAX` as const;
    for (const text of limits) expect(acceptedText(name, text)).toEqual({ text });
    for (const typed of [...notLimits, "-1", "2.5", "many"]) {
      expect(acceptedText(name, typed), typed).toEqual({ problem: limit });
    }
  });

  test("takes a window of a second or more up to its longest, and never 0", () => {
    const name = `RATE_LIMIT_${scope}_WINDOW_SEC` as const;
    for (const text of ["1", longest]) expect(acceptedText(name, text)).toEqual({ text });
    for (const typed of ["0", ...notWindows, "-1", "1.5"]) {
      expect(acceptedText(name, typed), typed).toEqual({ problem: window });
    }
  });
});

test.each(["LOGIN", "LOGIN_ACCOUNT", "PASSKEY"] as const)(
  "the limit RATE_LIMIT_%s gives the reason only behind a number it explains",
  (scope) => {
    const tooFew = "A lower limit could keep you out of Studio after one or two failed sign-ins.";
    const tooLong = "A longer window could keep you out of Studio for more than 15 minutes.";
    for (const typed of ["1", "2"]) {
      expect(acceptedText(`RATE_LIMIT_${scope}_MAX`, typed), typed).toEqual({ problem: `${SIGN_IN_LIMIT} ${tooFew}` });
    }
    for (const typed of ["901", "3600"]) {
      expect(acceptedText(`RATE_LIMIT_${scope}_WINDOW_SEC`, typed), typed).toEqual({
        problem: `${SIGN_IN_WINDOW} ${tooLong}`,
      });
    }
  },
);

test("every editable setting has a control and every control an accepted default", () => {
  expect(Object.keys(READER_DEFAULTS).sort()).toEqual([...EDITABLE_SETTINGS.keys()].sort());
  for (const name of EDITABLE_SETTINGS.keys()) {
    const text = READER_DEFAULTS[name];
    if (text !== null) expect(acceptedText(name, text), name).toEqual({ text });
  }
});

test("a name is editable only where it has a control of its own", () => {
  expect(
    ["OBJECT_UPLOAD_MAX_BYTES", "RATE_LIMIT_ANON_MAX", "JWT_SECRET", "toString", ""].filter(isEditableSetting),
  ).toEqual(["OBJECT_UPLOAD_MAX_BYTES"]);
});

const CHOOSE_PROVIDER = "Choose one of: gemini, openai, ollama, custom.";
const CHOOSE_EFFORT = "Choose one of: none, minimal, low, medium, high, xhigh, max.";
const NO_KEY = "A key has no spaces and no special letters. Paste only the key itself, without the word Bearer.";
const NO_TOKENS = "Type a whole number of tokens, 1 or more.";
const NO_MODEL = "Type the name of a model, not an address.";
const NO_ADDRESS = "Type an address that begins with http:// or https://.";
const UNREADABLE = "Studio cannot read this address. Check the host and the port.";
const ADDRESS_TOO_LONG = "This address is longer than 4096 characters once it is written out in full.";
const DOTS = "A model's name has no part that is only dots.";
const WITH_USER = "An address cannot hold a user name or a password. A key goes into the key field.";
const WITH_QUERY = "An address cannot hold a query or a fragment.";
const LINK_LOCAL = "Studio does not send questions to a link-local address.";

/** What is typed for a setting of the model, and the text it is stored as. */
const TAKEN: readonly (readonly [ModelSettingName, string, string])[] = [
  ["LLM_PROVIDER", "gemini", "gemini"],
  ["LLM_PROVIDER", " OpenAI ", "openai"],
  ["LLM_PROVIDER", "ollama", "ollama"],
  ["LLM_PROVIDER", "CUSTOM", "custom"],
  ["LLM_MODEL_EFFORT", "none", "none"],
  ["LLM_MODEL_EFFORT", " XHigh", "xhigh"],
  ["LLM_API_KEY", " !~aB9 ", "!~aB9"],
  ["LLM_MODEL", " Org/Model 7:latest ", "Org/Model 7:latest"],
  ["LLM_MODEL", "models/gemini-2.5-flash", "models/gemini-2.5-flash"],
  ["LLM_MODEL", "meta-llama/Llama-3.1-8B-Instruct", "meta-llama/Llama-3.1-8B-Instruct"],
  ["LLM_MODEL", "hf.co/x/y-GGUF:Q4_K_M", "hf.co/x/y-GGUF:Q4_K_M"],
  ["LLM_MODEL", "@cf/meta/llama-3-8b", "@cf/meta/llama-3-8b"],
  [
    "LLM_MODEL",
    "accounts/acme/models/m#accounts/acme/deployments/d1",
    "accounts/acme/models/m#accounts/acme/deployments/d1",
  ],
  ["LLM_MODEL", "qwen3@sha256:4abc", "qwen3@sha256:4abc"],
  ["LLM_CONTEXT_WINDOW", "1", "1"],
  ["LLM_CONTEXT_WINDOW", " 0032768 ", "32768"],
  ["LLM_API_URL", "https://proxy.test/v1", "https://proxy.test/v1"],
  ["LLM_API_URL", "HTTP://Host.test:80/v1/", "http://host.test/v1"],
  ["LLM_API_URL", "http:\\\\host.test\\v1", "http://host.test/v1"],
  ["LLM_API_URL", "http://host.test/", "http://host.test"],
  ["LLM_API_URL", "http://host.test/v1/?", "http://host.test/v1"],
  ["LLM_API_URL", "http://host.test/v1/#", "http://host.test/v1"],
  ["LLM_API_URL", "http://0x7f000001:11434/v1", "http://127.0.0.1:11434/v1"],
  ["LLM_API_URL", "http://b\u00fccher.test/v1", "http://xn--bcher-kva.test/v1"],
  // Names are not looked up.
  ["LLM_API_URL", "http://metadata.test/v1", "http://metadata.test/v1"],
];

const REFUSED: readonly (readonly [ModelSettingName, string, string])[] = [
  ["LLM_PROVIDER", "opnai", CHOOSE_PROVIDER],
  ["LLM_PROVIDER", "constructor", CHOOSE_PROVIDER],
  ["LLM_MODEL_EFFORT", "extreme", CHOOSE_EFFORT],
  ["LLM_API_KEY", "two words", NO_KEY],
  ["LLM_API_KEY", "caf\u00e9", NO_KEY],
  ["LLM_API_KEY", "Bearer abc", NO_KEY],
  ["LLM_API_KEY", "abc\ndef", NO_KEY],
  ["LLM_API_KEY", "abc\u200b", NO_KEY],
  ["LLM_MODEL", "../../../other/models/x", DOTS],
  ["LLM_MODEL", "%2e%2E/x", DOTS],
  ["LLM_MODEL", "models\\..\\x", DOTS],
  ["LLM_MODEL", "models/.%2e", DOTS],
  ["LLM_MODEL", "models/./x", DOTS],
  ["LLM_MODEL", "models/..?x", DOTS],
  ["LLM_MODEL", "models/..#x", DOTS],
  ["LLM_MODEL", "https://proxy.test/v1", NO_MODEL],
  ["LLM_MODEL", "x://y", NO_MODEL],
  ["LLM_CONTEXT_WINDOW", "0", NO_TOKENS],
  ["LLM_CONTEXT_WINDOW", "00", NO_TOKENS],
  ["LLM_CONTEXT_WINDOW", "32k", NO_TOKENS],
  ["LLM_CONTEXT_WINDOW", "9007199254740992", NO_TOKENS],
  ["LLM_API_URL", "localhost:11434/v1", NO_ADDRESS],
  ["LLM_API_URL", "ftp://x", NO_ADDRESS],
  ["LLM_API_URL", "proxy.test/v1", NO_ADDRESS],
  ["LLM_API_URL", "http://", UNREADABLE],
  ["LLM_API_URL", "HTTPS://h:99999/v1", UNREADABLE],
  ["LLM_API_URL", "http://h:abc/v1", UNREADABLE],
  ["LLM_API_URL", "http://ho st/v1", UNREADABLE],
  ["LLM_API_URL", "http://::1/v1", UNREADABLE],
  ["LLM_API_URL", "http://u:p@h/v1", WITH_USER],
  ["LLM_API_URL", "http://u@h/v1", WITH_USER],
  ["LLM_API_URL", "http://:p@h/v1", WITH_USER],
  ["LLM_API_URL", "http://h/v1?a=1", WITH_QUERY],
  ["LLM_API_URL", "http://h/v1#a", WITH_QUERY],
  ["LLM_API_URL", "http://169.254.169.254/v1", LINK_LOCAL],
  ["LLM_API_URL", "http://169.254.169.254./v1", LINK_LOCAL],
  ["LLM_API_URL", "http://0xA9FEA9FE/v1", LINK_LOCAL],
  ["LLM_API_URL", "http://[fe80::1]/v1", LINK_LOCAL],
  ["LLM_API_URL", "http://[::ffff:169.254.169.254]/v1", LINK_LOCAL],
];

describe("the settings of the model", () => {
  test.each(TAKEN)("%s takes %j as %j", (name, typed, text) => {
    expect(acceptedText(name, typed)).toEqual({ text });
    // What is stored is read by the same rule, so an accepted text is accepted unchanged.
    expect(acceptedText(name, text)).toEqual({ text });
  });

  test.each(REFUSED)("%s refuses %j", (name, typed, problem) => {
    expect(acceptedText(name, typed)).toEqual({ problem });
  });

  test.each([
    ["a control character", "\u0007"],
    ["a line separator", "\u2028"],
    ["a mark that turns the direction", "\u202e"],
    ["a zero-width space", "\u200b"],
    ["a filler that looks like a space", "\u3164"],
    ["an annotation mark", "\ufff9"],
    ["half a character", "\ud800"],
  ])("a name and an address that hold %s are refused", (_which, character) => {
    expect(acceptedText("LLM_MODEL", `gpt${character}-4o`)).toEqual({ problem: UNSEEN });
    expect(acceptedText("LLM_API_URL", `https://proxy${character}.test/v1`)).toEqual({ problem: UNSEEN });
  });

  test("the longest texts are taken, and one character more is not", () => {
    const model = "m".repeat(256);
    const address = "http://h/".padEnd(SETTING_TEXT_MAX, "a");
    expect(acceptedText("LLM_MODEL", model)).toEqual({ text: model });
    expect(acceptedText("LLM_API_URL", address)).toEqual({ text: address });
    expect(acceptedText("LLM_MODEL", `${model}m`)).toEqual({ problem: "This name is longer than 256 characters." });
    expect(acceptedText("LLM_API_URL", `${address}a`)).toEqual({ problem: TOO_LONG });
  });

  test("an address that is too long once it is written out is refused", () => {
    const typed = `http://h/${"\u00e9".repeat(SETTING_TEXT_MAX - 100)}`;
    expect(acceptedText("LLM_API_URL", typed)).toEqual({ problem: ADDRESS_TOO_LONG });
  });

  test("no sentence repeats what was typed", () => {
    const marker = randomUUID();
    for (const [name, typed] of [
      ["LLM_PROVIDER", marker],
      ["LLM_MODEL_EFFORT", marker],
      ["LLM_CONTEXT_WINDOW", marker],
      ["LLM_API_KEY", `${marker} ${marker}`],
      ["LLM_MODEL", `${marker}\n${marker}`],
      ["LLM_MODEL", `https://ada:${marker}@h.test/v1`],
      ["LLM_API_URL", marker],
      ["LLM_API_URL", `http://${marker}:${marker}/v1`],
      ["LLM_API_URL", `http://${marker}:${marker}@h/v1`],
      ["LLM_API_URL", `http://h/v1?key=${marker}`],
      ["LLM_API_URL", `http://169.254.1.1/${marker}`],
    ] as const) {
      const answer = acceptedText(name, typed);
      expect(answer, name).toEqual({ problem: expect.any(String) });
      expect(JSON.stringify(answer), name).not.toContain(marker);
    }
  });
});
