/**
 * A start over Studio's bundled providers directory and the operator's, with packages of the bundled set as npm serves
 * them: an engine id of a LibreDB package that is not there, taken by another package with and without the operator's
 * row, and a name of a bundled package that an added one states too. The operator's lock is written by the lock command
 * where it writes one.
 *
 * Each case leaves out or keeps another engine, since the loader's registry keeps every package a process admitted.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetServerCatalog, serverEngine } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { providerPackageStates } from "@/lib/provider-host/package-states";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import { main as lock } from "../../scripts/providers-lock";
import { type SessionPackage, sessionPackageFiles } from "../helpers/package-session-fixture";
import { lockEntryOf, removeScratch, scratchDirectory, writeLock } from "../helpers/provider-artifacts";

const ROOT = path.resolve(import.meta.dir, "..", "..");
const VARIABLES = ["LIBREDB_BUNDLED_PROVIDERS_DIR", "LIBREDB_PROVIDERS_DIR"] as const;
const original = VARIABLES.map((name) => [name, process.env[name]] as const);
const scratch = scratchDirectory("libredb-reserved-engines-");
let counter = 0;

beforeEach(() => {
  forgetServerCatalog();
  forgetProvidersDirectory();
});

afterAll(() => {
  forgetServerCatalog();
  forgetProvidersDirectory();
  for (const [name, value] of original) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  removeScratch(scratch);
});

function fresh(label: string): string {
  counter += 1;
  const directory = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(directory);
  return directory;
}

/** Runs the lock command in this process: its exit code and the lines of its refusal. */
function runLock(...argv: string[]): { code: number; refused: string[] } {
  const refused: string[] = [];
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation((line: string) => void refused.push(line));
  try {
    return { code: lock(argv), refused };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

/** The installed bundled package that serves the engine `id`, with its manifest. */
function bundledServing(id: string) {
  for (const pkg of bundledPackages(ROOT)) {
    const manifest = JSON.parse(fs.readFileSync(pkg.manifestFile, "utf8")) as ProviderManifest;
    if (manifest.engines.some((engine) => engine.id === id)) return { ...pkg, manifest };
  }
  throw new Error(`no bundled package serves ${id}`);
}

/** A bundled providers directory that holds the installed package of the engine `id` alone, locked by the command. */
function bundledDirectory(id: string): string {
  const providers = fresh("bundled");
  const pkg = bundledServing(id);
  fs.cpSync(pkg.directory, path.join(providers, ...pkg.name.split("/"), pkg.version), { recursive: true });
  expect(runLock("--dir", providers)).toEqual({ code: 0, refused: [] });
  return providers;
}

/** An operator's providers directory that holds `pkg` at 1.0.0, not locked yet. */
function operatorDirectory(pkg: SessionPackage): string {
  const providers = fresh("operator");
  const files = {
    "package.json": `${JSON.stringify({ name: pkg.name, version: "1.0.0", type: "module" })}\n`,
    ...sessionPackageFiles(pkg),
  };
  for (const [file, text] of Object.entries(files)) {
    const into = path.join(providers, ...pkg.name.split("/"), "1.0.0", ...file.split("/"));
    fs.mkdirSync(path.dirname(into), { recursive: true });
    fs.writeFileSync(into, text);
  }
  return providers;
}

/** Starts over both directories; answers the messages and fields of every warning. */
async function start(bundled: string, operator: string): Promise<unknown[][]> {
  process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
  process.env.LIBREDB_PROVIDERS_DIR = operator;
  const info = spyOn(logger, "info").mockImplementation(() => {});
  const warn = spyOn(logger, "warn").mockImplementation(() => {});
  try {
    expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    return warn.mock.calls.map((call) => [...call]);
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
}

/** The package that serves the engine `id`, or the kind of answer the server gives for it. */
function servedBy(id: string): string {
  const answer = serverEngine(id);
  return answer.kind === "served" ? answer.engine.source.name : answer.kind;
}

describe("a start with an engine id reserved for a package that is not there", () => {
  test("the lock command refuses another package for it, and a lock that already names one goes on serving with a warning", async () => {
    const pkg = { name: "@acme/provider-pg", engine: "postgres" };
    const operator = operatorDirectory(pkg);
    const { code, refused } = runLock("--dir", operator);
    expect(code).toBe(1);
    expect(refused[0]).toStartWith(
      "providers:lock: @acme/provider-pg 1.0.0: the engine id postgres is reserved for @libredb/provider-postgres. ",
    );
    expect(refused[0]).toContain('add the row {"package":"@acme/provider-pg","engine":"postgres"} to the JSON list');
    expect(fs.existsSync(path.join(operator, LOCK_FILE_NAME))).toBe(false);

    // The lock an earlier release wrote: the same entry, which holds no such row.
    writeLock(operator, [lockEntryOf(operator, { name: pkg.name, version: "1.0.0", engines: [pkg.engine] })]);
    const warnings = await start(bundledDirectory("sqlite"), operator);
    expect(warnings.map(([, fields]) => fields)).toEqual([
      {
        route: "provider-boot",
        package: "@acme/provider-pg 1.0.0",
        engine: "postgres",
        reservedFor: ["@libredb/provider-postgres"],
        row: '{"package":"@acme/provider-pg","engine":"postgres"}',
      },
    ]);
    expect([servedBy("postgres"), servedBy("sqlite")]).toEqual([pkg.name, "@libredb/provider-sqlite"]);
  });

  test("with the operator's row the lock is written, and the package serves with no warning", async () => {
    const pkg = { name: "@acme/provider-my", engine: "mysql" };
    const operator = operatorDirectory(pkg);
    const rows = path.join(fresh("rows"), "reserved-engines.json");
    fs.writeFileSync(rows, JSON.stringify([{ package: pkg.name, engine: pkg.engine }]));
    expect(runLock("--dir", operator, "--reserved-engines", rows)).toEqual({ code: 0, refused: [] });
    expect(await start(bundledDirectory("mongodb"), operator)).toEqual([]);
    expect([servedBy("mysql"), servedBy("mongodb")]).toEqual([pkg.name, "@libredb/provider-mongodb"]);
    expect(providerPackageStates().flatMap((state) => state.reservedWithoutLine)).toEqual([]);
  });
});

describe("a start with an added package that states a name of a bundled one", () => {
  test("only the added package is refused, and the bundled engine is served", async () => {
    const alias = bundledServing("redis").manifest.engines[0]?.editor.fenceAliases?.[0];
    if (alias === undefined) throw new Error("the bundled package states no fence alias");
    const operator = operatorDirectory({
      name: "@acme/provider-alias",
      engine: "acmealias",
      edit: (engine) => {
        engine.editor.fenceAliases = [alias];
      },
    });
    expect(runLock("--dir", operator)).toEqual({ code: 0, refused: [] });
    const warnings = await start(bundledDirectory("redis"), operator);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.[0]).toStartWith("PROVIDER_CATALOG_CONFLICT: @acme/provider-alias 1.0.0: ");
    expect([servedBy("redis"), servedBy("acmealias")]).toEqual(["@libredb/provider-redis", "unavailable"]);
  });
});
