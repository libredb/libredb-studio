/**
 * The install switch's reader (src/lib/provider-install/install-mode.ts): the spellings of LIBREDB_PROVIDER_INSTALL
 * and the raw values of the three variables read with it in store mode.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  dataPersistenceSetting,
  providerInstallSetting,
  providerInstallVariables,
} from "@/lib/provider-install/install-mode";

const KEYS = [
  "LIBREDB_PROVIDER_INSTALL",
  "LIBREDB_PROVIDER_INSTALL_DIR",
  "LIBREDB_PROVIDER_GRANTS_FILE",
  "LIBREDB_PROVIDER_INSTALLER",
  "LIBREDB_DATA_PERSISTENCE",
] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("LIBREDB_PROVIDER_INSTALL", () => {
  test("unset, empty, blank, off, false and 0 are off, in any letter case and with spaces around", () => {
    expect(providerInstallSetting()).toEqual({ mode: "off" });
    for (const value of ["", "   ", "off", "OFF", " false ", "False", "0"]) {
      process.env.LIBREDB_PROVIDER_INSTALL = value;
      expect(providerInstallSetting()).toEqual({ mode: "off" });
    }
  });

  test("store is store, in any letter case and with spaces around", () => {
    for (const value of ["store", " Store ", "STORE"]) {
      process.env.LIBREDB_PROVIDER_INSTALL = value;
      expect(providerInstallSetting()).toEqual({ mode: "store" });
    }
  });

  test("any other value, true and on included, is invalid and keeps the raw value", () => {
    for (const value of ["true", "on", "1", "values", "stores", " store x"]) {
      process.env.LIBREDB_PROVIDER_INSTALL = value;
      expect(providerInstallSetting()).toEqual({ invalid: value });
    }
  });
});

describe("the variables read with it", () => {
  test("are answered as set, undefined when unset", () => {
    expect(providerInstallVariables()).toEqual({ directory: undefined, grantsFile: undefined, installer: undefined });
    process.env.LIBREDB_PROVIDER_INSTALL_DIR = "/var/lib/providers";
    process.env.LIBREDB_PROVIDER_GRANTS_FILE = "/etc/grants.json";
    process.env.LIBREDB_PROVIDER_INSTALLER = "/usr/local/lib/libredb-studio/providers-install.mjs";
    expect(providerInstallVariables()).toEqual({
      directory: "/var/lib/providers",
      grantsFile: "/etc/grants.json",
      installer: "/usr/local/lib/libredb-studio/providers-install.mjs",
    });
  });
});

describe("LIBREDB_DATA_PERSISTENCE", () => {
  test("persistent and ephemeral, trimmed and in any letter case; unset, empty or blank is undeclared, never guessed", () => {
    expect(dataPersistenceSetting()).toEqual({ value: "undeclared" });
    for (const [raw, value] of [
      ["", "undeclared"],
      ["  ", "undeclared"],
      ["persistent", "persistent"],
      [" Persistent ", "persistent"],
      ["EPHEMERAL", "ephemeral"],
    ] as const) {
      process.env.LIBREDB_DATA_PERSISTENCE = raw;
      expect(dataPersistenceSetting()).toEqual({ value });
    }
  });

  test("any other value is invalid and keeps the raw value", () => {
    for (const raw of ["true", "pvc", "undeclared"]) {
      process.env.LIBREDB_DATA_PERSISTENCE = raw;
      expect(dataPersistenceSetting()).toEqual({ invalid: raw });
    }
  });
});
