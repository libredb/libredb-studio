/**
 * Where a setting's value comes from (src/lib/settings/values.ts): the environment, then the stored settings, then the
 * reader's default. Each case runs over every setting the store may hold: those the page edits, so a new one joins by
 * itself, those of the model and those of MCP.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  EDITABLE_SETTINGS,
  type McpSettingName,
  type ModelSettingName,
  type StoredSettingName,
} from "@/lib/settings/definitions";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import {
  environmentText,
  launcherMcpUrl,
  lockedBy,
  MCP_DEFAULT_URL_ENV,
  readSetting,
  type SettingReading,
  settingSource,
  settingsUpToDate,
  type UnknownReason,
} from "@/lib/settings/values";
import { settingsChecks, useStoredSettings } from "../../../helpers/stored-settings";

/** Every reason with its sentence. A new one does not compile until it stands here. */
const SENTENCES: Readonly<Record<UnknownReason, (name: string) => string>> = {
  unread: (name) => `Studio could not read its stored settings, so it does not know ${name}. Try again in a moment.`,
  refused: (name) =>
    `The stored settings are not in force, so Studio does not know ${name}. An administrator decides about them on Admin, Settings.`,
  invalid: (name) => `The stored value of ${name} cannot be used. An administrator can change it on Admin, Settings.`,
  "key-elsewhere": () =>
    "The saved key was typed for another provider or address, so Studio does not send it. An administrator can type it again or remove it on Admin, Settings.",
  "key-gone": () =>
    "The saved key is not the one that was saved with these settings, so Studio does not send it. An administrator can type it again or remove it on Admin, Settings.",
  "address-held": () =>
    "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address of the model has to be in the environment of the server, as LLM_API_URL.",
};
const REASONS = Object.keys(SENTENCES) as UnknownReason[];

const MODEL: readonly ModelSettingName[] = [
  "LLM_PROVIDER",
  "LLM_API_KEY",
  "LLM_MODEL",
  "LLM_API_URL",
  "LLM_MODEL_EFFORT",
  "LLM_CONTEXT_WINDOW",
];
const MCP: readonly McpSettingName[] = [
  "LIBREDB_MCP_ENABLED",
  "LIBREDB_MCP_URL",
  "LIBREDB_MCP_TOKEN_LABEL",
  "LIBREDB_MCP_TOKEN_TTL_DAYS",
];
const STORED: readonly StoredSettingName[] = [...new Set([...EDITABLE_SETTINGS.keys(), ...MODEL, ...MCP])];
const VARIABLES: readonly string[] = [...STORED, MCP_DEFAULT_URL_ENV];

const before = new Map(VARIABLES.map((name) => [name, process.env[name]]));
let remove = () => {};
// All of them, because the variable of one setting can lock another, and bun loads the `.env` of a checkout.
beforeEach(() => {
  for (const name of VARIABLES) delete process.env[name];
});
afterEach(() => {
  remove();
  remove = () => {};
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe.each([...STORED])("%s", (name) => {
  test("the environment wins over the store, unchanged", () => {
    remove = useStoredSettings({ [name]: "7" });
    process.env[name] = " 5 ";
    expect(readSetting(name)).toEqual({ from: "environment", text: " 5 " });
    expect(environmentText(name)).toBe(" 5 ");
    expect(lockedBy(name)).toBe(name);
  });

  test("a blank variable counts as not set", () => {
    remove = useStoredSettings({ [name]: "7" });
    for (const blank of ["", "   ", "\n"]) {
      process.env[name] = blank;
      expect(readSetting(name)).toEqual({ from: "store", text: "7" });
      expect(environmentText(name)).toBeUndefined();
      expect(lockedBy(name)).toBeNull();
    }
  });

  test("the default applies where nothing is stored, and without a service", () => {
    expect(readSetting(name)).toEqual({ from: "default" });
    remove = useStoredSettings({ [name]: null });
    expect(readSetting(name)).toEqual({ from: "default" });
  });

  test("unknown stays unknown, and a variable settles it", () => {
    for (const reason of REASONS) {
      delete process.env[name];
      remove = useStoredSettings(reason);
      expect(readSetting(name)).toEqual({ from: "unknown", reason });
      process.env[name] = "5";
      expect(readSetting(name)).toEqual({ from: "environment", text: "5" });
      remove();
    }
  });

  test("a source of its own is asked in place of the service, after the environment", () => {
    remove = useStoredSettings({ [name]: "7" });
    const draft = settingSource((): SettingReading => ({ from: "store", text: "9" }));
    expect(draft(name)).toEqual({ from: "store", text: "9" });
    expect(settingSource(undefined)(name)).toEqual({ from: "default" });
    process.env[name] = "5";
    expect(draft(name)).toEqual({ from: "environment", text: "5" });
  });

  test("an unknown value has a sentence for each reason", () => {
    for (const reason of REASONS) expect(unknownSettingSentence(name, reason)).toBe(SENTENCES[reason](name));
  });
});

describe("the model's key, provider and address", () => {
  const KEY = "LLM_API_KEY";
  const PROVIDER = "LLM_PROVIDER";
  const ADDRESS = "LLM_API_URL";

  test("a key in the environment decides the provider and the address", () => {
    // The stand-in throws for a name it was not given, so neither of the two is asked for.
    remove = useStoredSettings({ LLM_MODEL: "stored-model" });
    process.env[KEY] = randomUUID();
    expect(readSetting(PROVIDER)).toEqual({ from: "default" });
    expect(readSetting(ADDRESS)).toEqual({ from: "default" });
    expect(readSetting("LLM_MODEL")).toEqual({ from: "store", text: "stored-model" });
  });

  test("an unknown provider or address does not matter behind a key in the environment", () => {
    remove = useStoredSettings("refused");
    process.env[KEY] = randomUUID();
    expect(readSetting(PROVIDER)).toEqual({ from: "default" });
    expect(readSetting(ADDRESS)).toEqual({ from: "default" });
    expect(readSetting("LLM_MODEL")).toEqual({ from: "unknown", reason: "refused" });
  });

  test("a provider or an address in the environment locks only itself", () => {
    const stored = { [KEY]: randomUUID(), [PROVIDER]: "openai", [ADDRESS]: "https://stored.test/v1" };
    remove = useStoredSettings(stored);
    process.env[PROVIDER] = "custom";
    expect(readSetting(KEY)).toEqual({ from: "store", text: stored[KEY] });
    expect(readSetting(ADDRESS)).toEqual({ from: "store", text: stored[ADDRESS] });
    delete process.env[PROVIDER];
    process.env[ADDRESS] = "https://environment.test/v1";
    expect(readSetting(KEY)).toEqual({ from: "store", text: stored[KEY] });
    expect(readSetting(PROVIDER)).toEqual({ from: "store", text: "openai" });
  });

  // Which of the three variables is set, and what locks the key, the provider and the address then.
  test.each([
    [[], [null, null, null]],
    [[ADDRESS], [null, null, ADDRESS]],
    [[PROVIDER], [null, PROVIDER, null]],
    [
      [PROVIDER, ADDRESS],
      [null, PROVIDER, ADDRESS],
    ],
    [[KEY], [KEY, KEY, KEY]],
    [
      [KEY, ADDRESS],
      [KEY, KEY, ADDRESS],
    ],
    [
      [KEY, PROVIDER],
      [KEY, PROVIDER, KEY],
    ],
    [
      [KEY, PROVIDER, ADDRESS],
      [KEY, PROVIDER, ADDRESS],
    ],
  ])("with %j in the environment the locks are %j", (set, locks) => {
    for (const name of set) process.env[name] = "a value";
    expect([lockedBy(KEY), lockedBy(PROVIDER), lockedBy(ADDRESS)]).toEqual(locks);
    for (const name of ["LLM_MODEL", "LLM_MODEL_EFFORT", "LLM_CONTEXT_WINDOW"] as const) {
      expect(lockedBy(name)).toBeNull();
    }
  });

  test("a blank variable locks nothing", () => {
    process.env[KEY] = "  ";
    for (const name of MODEL) expect(lockedBy(name)).toBeNull();
  });
});

describe("the MCP address of the launcher", () => {
  const ADDRESS = "LIBREDB_MCP_URL";
  const GIVEN = "http://127.0.0.1:3000/api/mcp";
  const STORED_ADDRESS = "https://stored.test/api/mcp";

  test("applies where neither the environment nor the store has one, with a service and without", () => {
    process.env[MCP_DEFAULT_URL_ENV] = ` ${GIVEN} `;
    expect(launcherMcpUrl()).toBe(GIVEN);
    expect(readSetting(ADDRESS)).toEqual({ from: "launcher", text: GIVEN });
    remove = useStoredSettings({ [ADDRESS]: null });
    expect(readSetting(ADDRESS)).toEqual({ from: "launcher", text: GIVEN });
  });

  test("comes after the environment and after the store", () => {
    process.env[MCP_DEFAULT_URL_ENV] = GIVEN;
    remove = useStoredSettings({ [ADDRESS]: STORED_ADDRESS });
    expect(readSetting(ADDRESS)).toEqual({ from: "store", text: STORED_ADDRESS });
    process.env[ADDRESS] = "https://environment.test/api/mcp";
    expect(readSetting(ADDRESS)).toEqual({ from: "environment", text: "https://environment.test/api/mcp" });
  });

  test("does not stand in for a stored address that is not known", () => {
    process.env[MCP_DEFAULT_URL_ENV] = GIVEN;
    for (const reason of REASONS) {
      remove = useStoredSettings(reason);
      expect(readSetting(ADDRESS)).toEqual({ from: "unknown", reason });
      remove();
    }
  });

  test("is no value of any other setting, and a blank one is none", () => {
    process.env[MCP_DEFAULT_URL_ENV] = GIVEN;
    for (const name of STORED.filter((other) => other !== ADDRESS)) expect(readSetting(name).from).toBe("default");
    process.env[MCP_DEFAULT_URL_ENV] = "   ";
    expect(readSetting(ADDRESS)).toEqual({ from: "default" });
  });
});

describe("settingsUpToDate", () => {
  test("resolves without a service", async () => {
    expect(await settingsUpToDate()).toBeUndefined();
  });

  test("waits for the check of the installed service", async () => {
    const order: string[] = [];
    const takeOff = useStoredSettings({}, () => order.push("checked"));
    try {
      await settingsUpToDate();
      order.push("went on");
      expect(order).toEqual(["checked", "went on"]);
      expect(settingsChecks()).toBe(1);
    } finally {
      takeOff();
    }
    await settingsUpToDate();
    expect(settingsChecks()).toBe(1);
  });
});
