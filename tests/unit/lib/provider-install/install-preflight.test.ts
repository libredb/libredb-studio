/**
 * The boot preflight of the provider install switch (src/lib/provider-install/install-preflight.ts): off checks nothing;
 * an unknown value refuses by name; store refuses local storage, governance, an operator providers directory, an
 * install directory that is unset, relative, missing or not writable, a grants file or installer module that is not an
 * absolute file, and no bundled providers directory, every line at once; otherwise it hands back what it checked.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { installerProblem } from "@/lib/provider-install/installer-files";
import { verifyProviderInstallEnvAtBoot } from "@/lib/provider-install/install-preflight";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const KEYS = [
  "LIBREDB_PROVIDER_INSTALL",
  "LIBREDB_PROVIDER_INSTALL_DIR",
  "LIBREDB_PROVIDER_GRANTS_FILE",
  "LIBREDB_PROVIDER_INSTALLER",
  "LIBREDB_PROVIDERS_DIR",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "STORAGE_PROVIDER",
  "GOVERNANCE_SOURCE",
  "LIBREDB_DATA_PERSISTENCE",
] as const;
const scratch = scratchDirectory("libredb-install-preflight-");
const installDir = path.join(scratch, "install");
const installer = path.join(scratch, "providers-install.mjs");
const admit = path.join(scratch, "providers-admit.mjs");
const grants = path.join(scratch, "grants.json");
const bundled = path.join(scratch, "bundled");
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  fs.mkdirSync(installDir, { recursive: true });
  fs.mkdirSync(bundled, { recursive: true });
  fs.writeFileSync(installer, "");
  fs.writeFileSync(admit, "");
  fs.writeFileSync(grants, "{}");
  forgetProvidersDirectory();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  forgetProvidersDirectory();
});

afterAll(() => {
  removeScratch(scratch);
});

/** A store-mode environment every check passes. */
function validStore(): void {
  process.env.LIBREDB_PROVIDER_INSTALL = "store";
  process.env.STORAGE_PROVIDER = "postgres";
  process.env.LIBREDB_PROVIDER_INSTALL_DIR = installDir;
  process.env.LIBREDB_PROVIDER_INSTALLER = installer;
  process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
}

/** Runs the preflight with process.exit and console.error stubbed. */
function run() {
  const originalExit = process.exit;
  const exits: (number | undefined)[] = [];
  process.exit = ((code?: number) => {
    exits.push(code);
  }) as unknown as typeof process.exit;
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const result = verifyProviderInstallEnvAtBoot();
    return { result, exits, lines: (errorSpy.mock.calls.flat().join("\n") as string).split("\n") };
  } finally {
    process.exit = originalExit;
    errorSpy.mockRestore();
  }
}

const HEADLINE = " LibreDB Studio cannot start: LIBREDB_PROVIDER_INSTALL=store cannot be used here";

describe("off", () => {
  test("checks nothing and answers null, whatever else is set", () => {
    process.env.STORAGE_PROVIDER = "local";
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.LIBREDB_PROVIDER_INSTALL = "off";
    expect(run()).toEqual({ result: null, exits: [], lines: [""] });
  });
});

describe("an unknown value", () => {
  test("refuses the boot by name, the value quoted", () => {
    process.env.LIBREDB_PROVIDER_INSTALL = 'true"\n ready';
    const { result, exits, lines } = run();
    expect([result, exits]).toEqual([false, [1]]);
    expect(lines).toContain(" LibreDB Studio cannot start: LIBREDB_PROVIDER_INSTALL is invalid");
    expect(lines).toContain(` Got ${JSON.stringify('true"\n ready')}; it must be store, or off, false, 0 or unset.`);
  });
});

describe("store", () => {
  test("hands back what it checked", () => {
    validStore();
    expect(run()).toEqual({
      result: { directory: installDir, grantsFile: null, installer, bundledDirectory: bundled },
      exits: [],
      lines: [""],
    });
    process.env.LIBREDB_PROVIDER_GRANTS_FILE = grants;
    expect(run().result).toEqual({ directory: installDir, grantsFile: grants, installer, bundledDirectory: bundled });
    expect(fs.readdirSync(installDir)).toEqual([]);
  });

  test("refuses every contradiction at once, each with its sentence", () => {
    process.env.LIBREDB_PROVIDER_INSTALL = " Store ";
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env.LIBREDB_PROVIDERS_DIR = "/srv/providers";
    process.env.LIBREDB_PROVIDER_GRANTS_FILE = "grants.json";
    const { result, exits, lines } = run();
    expect([result, exits]).toEqual([false, [1]]);
    expect(lines.slice(2, -2)).toEqual([
      HEADLINE,
      " STORAGE_PROVIDER is local, which keeps no server store: the provider set is kept in the server store, so set STORAGE_PROVIDER to a server store (docs/STORAGE.md), or unset LIBREDB_PROVIDER_INSTALL.",
      " GOVERNANCE_SOURCE is set: under governance the provider set comes from values, never from the admin screen, so unset LIBREDB_PROVIDER_INSTALL.",
      " LIBREDB_PROVIDERS_DIR is set: the operator providers directory comes from values (the chart's providers.install, a derived image or a mounted directory) or from the admin screen, never both, so unset one of them.",
      " LIBREDB_PROVIDER_INSTALL_DIR is unset: name the directory each boot installs the provider set into, an absolute path this process may write.",
      ' LIBREDB_PROVIDER_GRANTS_FILE is not an absolute path to a file: got "grants.json".',
      " LIBREDB_PROVIDER_INSTALLER is unset: this distribution ships no provider installer (Studio's image and npm package do), so unset LIBREDB_PROVIDER_INSTALL.",
      " LIBREDB_BUNDLED_PROVIDERS_DIR is unset: the installer checks each set against Studio's bundled providers directory, which Studio's launcher names.",
    ]);
  });

  test("a LIBREDB_DATA_PERSISTENCE outside its spellings is refused, the value quoted; a spelling passes", () => {
    validStore();
    process.env.LIBREDB_DATA_PERSISTENCE = "pvc";
    expect(run().lines.slice(3, -2)).toEqual([
      ' LIBREDB_DATA_PERSISTENCE is invalid: got "pvc"; it must be persistent, ephemeral or unset, which the restart cost reads as undeclared.',
    ]);
    process.env.LIBREDB_DATA_PERSISTENCE = "persistent";
    expect(run().exits).toEqual([]);
  });

  test("an install directory that is relative, missing or a file, and an installer that is no file, are named", () => {
    validStore();
    const cases: [string, string][] = [
      ["providers", ' LIBREDB_PROVIDER_INSTALL_DIR is not an absolute path: got "providers".'],
      [
        path.join(scratch, "missing"),
        ` LIBREDB_PROVIDER_INSTALL_DIR ${JSON.stringify(path.join(scratch, "missing"))} does not exist or is not a directory.`,
      ],
      [installer, ` LIBREDB_PROVIDER_INSTALL_DIR ${JSON.stringify(installer)} does not exist or is not a directory.`],
    ];
    for (const [value, line] of cases) {
      process.env.LIBREDB_PROVIDER_INSTALL_DIR = value;
      const { result, lines } = run();
      expect([value, result, lines.slice(3, -2)]).toEqual([value, false, [line]]);
    }
    process.env.LIBREDB_PROVIDER_INSTALL_DIR = installDir;
    process.env.LIBREDB_PROVIDER_INSTALLER = scratch;
    expect(run().lines.slice(3, -2)).toEqual([
      ` LIBREDB_PROVIDER_INSTALLER is not an absolute path to a file: got ${JSON.stringify(scratch)}.`,
    ]);
  });

  test("an installer without the admission module beside it, which its trials and installs run, is refused by name", () => {
    validStore();
    fs.rmSync(admit);
    const { result, lines } = run();
    expect([result, lines.slice(3, -2)]).toEqual([
      false,
      [
        ` LIBREDB_PROVIDER_INSTALLER ${JSON.stringify(installer)} has no providers-admit.mjs beside it, the module its child admission runs: install Studio's installer with both modules (in a checkout, node scripts/build-admit-module.mjs writes it).`,
      ],
    ]);
  });

  test("the installer's problem: none, not an absolute file, or no admission module beside it", () => {
    expect(installerProblem(installer)).toBeNull();
    expect(installerProblem("providers-install.mjs")).toBe("not-a-file");
    expect(installerProblem(scratch)).toBe("not-a-file");
    fs.rmSync(admit);
    expect(installerProblem(installer)).toBe("admission-missing");
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an install directory this process may not write is named with its code, and nothing is left in it",
    () => {
      validStore();
      const locked = path.join(scratch, "locked");
      fs.mkdirSync(locked, { recursive: true });
      fs.chmodSync(locked, 0o555);
      try {
        process.env.LIBREDB_PROVIDER_INSTALL_DIR = locked;
        expect(run().lines.slice(3, -2)).toEqual([
          ` LIBREDB_PROVIDER_INSTALL_DIR ${JSON.stringify(locked)} is not writable by this process (EACCES).`,
        ]);
      } finally {
        fs.chmodSync(locked, 0o755);
      }
      expect(fs.readdirSync(locked)).toEqual([]);
    },
  );
});
