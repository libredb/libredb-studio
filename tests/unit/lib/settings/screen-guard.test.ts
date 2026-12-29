/**
 * Whether this server keeps settings of its own (src/lib/settings/screen-guard.ts), which decides both whether the boot
 * starts the service and whether the page may save: governance first, then a server without a store, then the switch.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { settingsReadOnly } from "@/lib/settings/screen-guard";
import { SETTINGS_READ_ONLY_SENTENCES } from "@/lib/settings/screen-sentences";
import { storedSettingsSwitch } from "@/lib/settings/switch";
import { SERVER_STORE_PROVIDERS } from "@/lib/storage/provider-type";

const KEYS = ["GOVERNANCE_SOURCE", "STORAGE_PROVIDER", "LIBREDB_STORED_SETTINGS"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("settingsReadOnly", () => {
  test("names governance first, then local storage, then the switch", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.LIBREDB_STORED_SETTINGS = "false";
    expect(settingsReadOnly()).toBe("settings-governance");
    delete process.env.GOVERNANCE_SOURCE;
    expect(settingsReadOnly()).toBe("settings-local-storage");
    process.env.STORAGE_PROVIDER = "sqlite";
    expect(settingsReadOnly()).toBe("settings-switched-off");
    delete process.env.LIBREDB_STORED_SETTINGS;
    expect(settingsReadOnly()).toBeNull();
  });

  test.each(SERVER_STORE_PROVIDERS)("a server with a %s store keeps settings unless told otherwise", (provider) => {
    process.env.STORAGE_PROVIDER = provider;
    expect(settingsReadOnly()).toBeNull();
  });

  test("a switch nobody can read keeps no settings", () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.LIBREDB_STORED_SETTINGS = "maybe";
    expect(settingsReadOnly()).toBe("settings-switched-off");
  });

  test("each reason has its sentence", () => {
    expect(SETTINGS_READ_ONLY_SENTENCES).toEqual({
      "settings-governance": "Settings are read-only here while governance is on: GOVERNANCE_SOURCE is set.",
      "settings-local-storage":
        "Settings are read-only here because Studio keeps no data on the server. To edit settings on this page, set STORAGE_PROVIDER to sqlite or libredb, or to postgres with STORAGE_POSTGRES_URL, keep the data directory on a persistent volume, and restart Studio.",
      "settings-switched-off": "Settings are read-only here because LIBREDB_STORED_SETTINGS is false.",
    });
  });
});

describe("LIBREDB_STORED_SETTINGS", () => {
  test.each([undefined, "", "  ", "true", "1", "ON", "'yes'"])("is on for %p", (value) => {
    if (value !== undefined) process.env.LIBREDB_STORED_SETTINGS = value;
    expect(storedSettingsSwitch()).toEqual({ on: true });
  });

  test.each(["false", "0", "Off", '"no"'])("is off for %p", (value) => {
    process.env.LIBREDB_STORED_SETTINGS = value;
    expect(storedSettingsSwitch()).toEqual({ on: false });
  });

  test("any other value is told apart, as it was written", () => {
    process.env.LIBREDB_STORED_SETTINGS = " Maybe ";
    expect(storedSettingsSwitch()).toEqual({ invalid: " Maybe " });
  });
});
