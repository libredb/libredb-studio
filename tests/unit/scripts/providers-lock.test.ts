/**
 * The lock command (scripts/providers-lock.ts, `bun run providers:lock -- --dir <directory>`): it writes the lock of
 * every `<name>/<version>/` artifact in a providers directory with the functions Studio's own read uses, so the lock it
 * writes is read unchanged and a later edit is refused; it refuses a directory it cannot lock and writes nothing then.
 *
 * Each case spawns the command from the repository root, as an operator runs it, under a timeout, with `--silent` so
 * that `bun run` adds no line of its own to what the command prints, except the cases that plant a file system failure
 * by a spy on node:fs, which run `main` in this process (see the describe "an unwritable providers directory"), and the
 * many refusals of a reserved engines file, which do too.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { LEGACY_KEY, registerRefusals } from "@/lib/grant-register/parse";
import * as lockFormat from "@/lib/provider-host/providers-lock-format";
import {
  LOCK_BYTE_CAP,
  LOCK_ENGINE_CAP,
  LOCK_ENTRY_CAP,
  LOCK_FILE_NAME,
  LOCK_IMPORT_CAP,
} from "@/lib/provider-host/providers-lock-format";
import { readProvidersLock } from "@/lib/provider-host/providers-lock";
import { boundedChild } from "../../helpers/bounded-node-child";
import {
  artifactDirectoryOf,
  type FixturePackage,
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
} from "../../helpers/provider-artifacts";
import { packageRow } from "../../helpers/package-catalog";
import { describeIf } from "../../helpers/posix-tools";
import { RESERVED_PACKAGES } from "../../helpers/reserved-packages";
import { main, moduleImports, parsedModule, writeLockWithSources } from "../../../scripts/providers-lock";
import { assertOwnExit } from "../../helpers/spawn-outcome";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const USAGE = [
  "Usage: libredb-studio providers lock --dir <absolute directory> [--grants <absolute file>] [--reserved-engines <absolute file>]",
  "       libredb-studio providers install --set <absolute file> --out <absolute directory> [--grants <absolute file>] [--previous <absolute directory>] [--sigstore-trusted-root <absolute file>] [--owned-out] [--trial] [--report <absolute file>] [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>]",
  "       libredb-studio providers catalog --report <absolute file> [--sigstore-trusted-root <absolute file>] [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>]",
  "       (in a checkout of Studio: bun run providers:lock -- with the lock's arguments, bun run providers:install -- with the install's, or bun run providers:catalog -- with the catalog's)",
].join("\n");
const scratch = scratchDirectory("libredb-providers-lock-command-");
let counter = 0;

/** What the command did in the Node child: its exit code and the lines it printed to stdout and stderr. */
interface NodeRun {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

/**
 * The command's `main` run under Node in a bounded child, over the providers directory its case names: the lines it
 * prints are collected from `console.log` and `console.error`, which are restored after the run.
 *
 * The two children's budgets are measured 2026-12-22 on linux-x64 (node 24.24.0, bun 1.5.0), from just before the case
 * runs to just after it answers. Alone on one core (`taskset -c 0`), three runs of this file: a command case took at
 * most 370 ms and the rule's case at most 810 ms. Four copies of this file at once under coverage on that one core,
 * three times: at most 2.3 s and 4.2 s. The budgets, 15 s and 30 s, are about seven times that, since these cases are
 * not measured on Windows, where a loaded runner has been far slower.
 */
const nodeCommand = boundedChild({
  label: "providers-lock-node",
  imports: [{ from: path.join(REPOSITORY_ROOT, "scripts", "providers-lock.ts"), names: ["main"] }],
  runCase: (deps: { main: (argv: readonly string[]) => number }, directory: string): NodeRun => {
    const out: string[] = [];
    const err: string[] = [];
    const { log, error } = console;
    console.log = (line: string) => out.push(line);
    console.error = (line: string) => err.push(line);
    try {
      return { code: deps.main(["--dir", directory]), out, err };
    } finally {
      console.log = log;
      console.error = error;
    }
  },
  heapLimitMiB: 512,
  caseBudgetMs: 15_000,
});

/**
 * The lock's runtime-load rule run in a bounded child over a module of `count` lines `require;`, each one load: the
 * count of loads it finds and the line of the last. A rule whose line count grows with the square of the module's
 * length runs far past the spawn's timeout here, so it fails within that timeout and never in the test process.
 */
const ruleChild = boundedChild({
  label: "providers-lock-rule",
  imports: [
    { from: path.join(REPOSITORY_ROOT, "scripts", "providers-lock.ts"), names: ["parsedModule", "runtimeLoads"] },
  ],
  runCase: (
    deps: {
      parsedModule: (bytes: Buffer) => { text: string; programs: unknown[] } | null;
      runtimeLoads: (text: string, programs: readonly unknown[]) => { line: number }[];
    },
    count: string,
  ): { count: number; last: number | null } => {
    const parsed = deps.parsedModule(Buffer.from("require;\n".repeat(Number(count))));
    if (parsed === null) throw new Error("the module of loads does not parse");
    const loads = deps.runtimeLoads(parsed.text, parsed.programs);
    return { count: loads.length, last: loads.at(-1)?.line ?? null };
  },
  heapLimitMiB: 512,
  caseBudgetMs: 30_000,
});

/** Many tests of this file run the lock command, a bun process that may run for 30 s, so its bound is above that. */
setDefaultTimeout(60_000);

beforeAll(async () => {
  await Promise.all([nodeCommand.build(), ruleChild.build()]);
});

afterAll(() => {
  nodeCommand.remove();
  ruleChild.remove();
  removeScratch(scratch);
});

/** A new empty providers directory under the scratch root. */
function freshProviders(): string {
  counter += 1;
  const directory = path.join(scratch, `providers-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/** Runs the command with `args` from the repository root, and answers how it ended. */
function runCommand(...args: string[]): { exitCode: number | null; stdout: string; stderr: string } {
  const run = Bun.spawnSync([process.execPath, "run", "--silent", "providers:lock", "--", ...args], {
    cwd: REPOSITORY_ROOT,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  assertOwnExit(run, "bun run providers:lock");
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

/** Writes `text` as a new grants file under the scratch root, outside every providers directory; answers its path. */
function grantsText(text: string | Uint8Array): string {
  counter += 1;
  const file = path.join(scratch, `grants-${counter}.json`);
  fs.writeFileSync(file, text);
  return file;
}

/** Writes `rows` as a new grants file, the register's format; answers its path. */
function grantsFile(rows: readonly unknown[]): string {
  return grantsText(`${JSON.stringify(rows, null, 2)}\n`);
}

/** Runs `command` in this process, with the lines it printed. */
function captured(command: () => number): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
  const error = spyOn(console, "error").mockImplementation((line: string) => void err.push(line));
  try {
    return { code: command(), out, err };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

const FOO: FixturePackage = { name: "acme-foo", version: "1.0.0", engines: ["acmefoob", "acmefooa"] };
const BAR: FixturePackage = { name: "@acme/bar", version: "2.3.4-rc.1", engines: ["acmebar"], entry: "lib/bar.js" };

/** The minimal package numbered `index`, one of many in a providers directory. */
function numbered(index: number): FixturePackage {
  const number = String(index).padStart(3, "0");
  return { name: `acme-p${number}`, version: "1.0.0", engines: [`acmep${number}`] };
}

/**
 * A package of every import form the command records and of forms it does not: only a JavaScript module file, .js, .mjs
 * or .cjs in any letter case, is scanned. A TypeScript file, a declaration file among them, is listed but not scanned:
 * admission refuses a package holding one by the listing alone.
 */
const FORMS: FixturePackage = {
  name: "acme-scanned",
  version: "1.0.0",
  engines: ["acmescanned"],
  files: {
    "dist/index.mjs": [
      'import { a } from "./a.mjs";',
      'import "node:fs";',
      'export * from "./b.mjs";',
      'export { c } from "./c.cjs";',
      'const later = () => import("./late.mjs");',
      "const tagged = () => import(`./template.mjs`);",
      'import { a as again } from "./a.mjs";',
      'const required = () => require("./a.mjs");',
      'export * as ns from "./ns.mjs";',
      'import data from "./data.json" with { type: "json" };',
      'const opted = () => import("./opt.mjs", { with: { type: "json" } });',
      "export default { a, later, tagged, again, required };",
      "",
    ].join("\n"),
    "dist/c.cjs":
      'const fs = require("fs");\nif (false) require("./dead.cjs");\nrequire("./two.cjs", 0);\nrequire?.("./optional.cjs");\nrequire(`./template.cjs`);\n',
    // A script's sloppy forms: `await` as a name and a `with` statement.
    "dist/sloppy.cjs": 'var await = 1;\nwith (Math) { require("./sloppy-dep.cjs"); }\n',
    // `await` read both ways: as an operator, as in an ES module, and as an identifier, as in a CommonJS file. Here the
    // first reading holds a regular expression and the second a division around a require call, so the record holds the
    // imports of both readings that parse.
    "dist/both.cjs": 'globalThis.g = 1;\nawait / 1; require("both-dep"); 0 /g;\n',
    // Only the reading with `await` as an operator parses here.
    "dist/top.mjs": 'await import("./top-dep.mjs");\n',
    "dist/types.ts": 'import type { T } from "./t";\nimport { v } from "./v";\nexport const w: T = v;\n',
    "dist/view.TSX": 'import "./never.mjs";\nexport const v = <div />;\n',
    "dist/types.d.ts": 'export * from "acme-typings";\nimport type { T } from "./t";\n',
    "dist/esm.D.MTS": 'export * from "acme-typings";\n',
    "dist/cjs.d.cts": 'import x = require("acme-typings");\nexport = x;\n',
    "dist/UPPER.MJS": 'import "./upper.mjs";\n',
    "bin/run.js": '#!/usr/bin/env node\nimport "./main.js";\n',
    // A leading #! line ends at any line terminator, as in Node.js: here a carriage return alone.
    "bin/cr.js": '#!/usr/bin/env node\rimport "./cr-main.js";\n',
    "dist/notes.txt": 'import "./never.mjs";\n',
    "dist/data.json": '{"import": "./never.mjs"}\n',
  },
};

/**
 * A package whose modules name `createRequire`: as an imported and a called identifier, and as a computed
 * member whose key is a string or a template without substitution. A line that only calls the loader it made is not
 * a load of its own.
 */
const CREATE: FixturePackage = {
  name: "acme-create",
  version: "1.0.0",
  engines: ["acmecreate"],
  files: {
    "dist/index.mjs": [
      'import { createRequire } from "node:module";',
      "const load = createRequire(import.meta.url);",
      'export default load("./x.cjs");',
      "",
    ].join("\n"),
    "dist/named.mjs": [
      'import * as m from "node:module";',
      'export const a = m["createRequire"];',
      "export const b = m[`createRequire`];",
      "",
    ].join("\n"),
  },
};

/** The sentences the lock command refuses `CREATE` with. */
const CREATE_REFUSALS = [
  "providers:lock: acme-create 1.0.0: dist/index.mjs line 1 names createRequire",
  "providers:lock: acme-create 1.0.0: dist/index.mjs line 2 names createRequire",
  "providers:lock: acme-create 1.0.0: dist/named.mjs line 2 names createRequire",
  "providers:lock: acme-create 1.0.0: dist/named.mjs line 3 names createRequire",
];

/** The import record of `FORMS`. */
const FORMS_RECORD = [
  { from: "bin/cr.js", specifier: "./cr-main.js", kind: "import" },
  { from: "bin/run.js", specifier: "./main.js", kind: "import" },
  { from: "dist/UPPER.MJS", specifier: "./upper.mjs", kind: "import" },
  { from: "dist/both.cjs", specifier: "both-dep", kind: "require" },
  { from: "dist/c.cjs", specifier: "./dead.cjs", kind: "require" },
  { from: "dist/c.cjs", specifier: "./optional.cjs", kind: "require" },
  { from: "dist/c.cjs", specifier: "./template.cjs", kind: "require" },
  { from: "dist/c.cjs", specifier: "./two.cjs", kind: "require" },
  { from: "dist/c.cjs", specifier: "fs", kind: "require" },
  { from: "dist/index.mjs", specifier: "./a.mjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "./a.mjs", kind: "require" },
  { from: "dist/index.mjs", specifier: "./b.mjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "./c.cjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "./data.json", kind: "import" },
  { from: "dist/index.mjs", specifier: "./late.mjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "./ns.mjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "./opt.mjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "./template.mjs", kind: "import" },
  { from: "dist/index.mjs", specifier: "node:fs", kind: "import" },
  { from: "dist/sloppy.cjs", specifier: "./sloppy-dep.cjs", kind: "require" },
  { from: "dist/top.mjs", specifier: "./top-dep.mjs", kind: "import" },
];

describe("the lock command", () => {
  test("the lock the command writes is admitted unchanged, and a later edit to the artifact is refused", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    writeArtifact(providers, BAR);

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stderr]).toEqual([0, ""]);
    const lock = path.join(providers, LOCK_FILE_NAME);
    expect(run.stdout).toBe(
      [
        `Wrote ${lock}`,
        `@acme/bar 2.3.4-rc.1 ${lockEntryOf(providers, BAR).digest}`,
        `acme-foo 1.0.0 ${lockEntryOf(providers, FOO).digest}`,
        "",
      ].join("\n"),
    );
    const read = readProvidersLock(providers, []);
    expect(read.read && read.packages.map((pkg) => [pkg.name, pkg.verified])).toEqual([
      ["@acme/bar", true],
      ["acme-foo", true],
    ]);

    fs.appendFileSync(path.join(artifactDirectoryOf(providers, FOO), "dist", "index.mjs"), "// edited\n");
    const edited = readProvidersLock(providers, []);
    expect(
      edited.read &&
        edited.packages.map((pkg) => [pkg.name, pkg.verified ? "verified" : `${pkg.refusal.code} ${pkg.refusal.rule}`]),
    ).toEqual([
      ["@acme/bar", "verified"],
      ["acme-foo", "PROVIDER_DIGEST_MISMATCH digest-differs"],
    ]);
  });

  test("the command writes the same bytes for the same directory, entries by name and engines in order", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    writeArtifact(providers, BAR);
    expect(runCommand("--dir", providers).exitCode).toBe(0);
    const lock = path.join(providers, LOCK_FILE_NAME);
    const first = fs.readFileSync(lock, "utf8");
    expect(runCommand(`--dir=${providers}`).exitCode).toBe(0);
    expect(fs.readFileSync(lock, "utf8")).toBe(first);

    const expected = {
      lockVersion: 2,
      entries: [
        { ...lockEntryOf(providers, BAR) },
        { ...lockEntryOf(providers, FOO), engines: ["acmefooa", "acmefoob"] },
      ],
    };
    expect(first).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    expect(fs.readdirSync(providers).sort()).toEqual(["@acme", "acme-foo", LOCK_FILE_NAME]);

    const empty = freshProviders();
    expect(runCommand("--dir", empty).exitCode).toBe(0);
    expect(fs.readFileSync(path.join(empty, LOCK_FILE_NAME), "utf8")).toBe(
      '{\n  "lockVersion": 2,\n  "entries": []\n}\n',
    );
  });

  test("the command refuses a relative or missing --dir and any other argument with its usage and exit 2", () => {
    const providers = freshProviders();
    const grants = path.join(providers, "grants.json");
    for (const args of [
      ["--dir", providers, "--grants", "relative/grants.json"],
      [`--dir=${providers}`, "--grants=relative.json"],
      ["--dir", providers, "--grants"],
      ["--dir", providers, "--grants", grants, "--grants", grants],
      ["--grants", grants],
      ["--dir", providers, "--reserved-engines", "relative/reserved.json"],
      ["--dir", providers, "--reserved-engines"],
      ["--dir", providers, "--reserved-engines", grants, `--reserved-engines=${grants}`],
      ["--dir", providers, "--dir", providers],
      [],
      ["--dir"],
      ["--dir", "relative/providers"],
      ["--dir=relative"],
      ["--dir", providers, "--extra"],
      ["--other"],
      ["--dir="],
    ]) {
      const run = runCommand(...args);
      expect([args, run.exitCode, run.stdout, run.stderr]).toEqual([args, 2, "", `${USAGE}\n`]);
    }
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
    // Sixteen spawns; thirteen took 2.3 s alone; 7.7 s with four copies on one core (taskset -c 0) in a built checkout, where the
    // default 5 s timed out the full gate (measured 2026-12-14).
  }, 60_000);

  test("the command writes nothing and exits 1 when an artifact is refused, printing every refusal", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    const linked = { name: "acme-linked", version: "1.0.0", engines: ["acmelinked"] };
    writeArtifact(providers, linked);
    fs.symlinkSync(providers, path.join(artifactDirectoryOf(providers, linked), "loop"), "junction");
    const renamed = { name: "acme-renamed", version: "1.0.0", engines: ["acmerenamed"] };
    fs.writeFileSync(
      path.join(writeArtifact(providers, renamed), "package.json"),
      JSON.stringify({ name: "acme-other", version: "1.0.0" }),
    );
    const noEntry = { name: "acme-no-entry", version: "1.0.0", engines: ["acmenoentry"] };
    fs.rmSync(path.join(writeArtifact(providers, noEntry), "dist", "index.mjs"));

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout]).toEqual([1, ""]);
    expect(run.stderr).toBe(
      [
        "PROVIDER_PATH_OUTSIDE: acme-linked 1.0.0: its directory holds a symbolic link or junction, which is never followed",
        "PROVIDER_PATH_OUTSIDE: acme-no-entry 1.0.0: the entry its manifest names is not a regular file of its directory",
        "PROVIDER_IDENTITY_MISMATCH: acme-renamed 1.0.0: its package.json names another package name",
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    );
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);

    const absent = path.join(providers, "absent");
    const missing = runCommand("--dir", absent);
    expect([missing.exitCode, missing.stdout, missing.stderr]).toEqual([
      1,
      "",
      `providers:lock: ${absent}: the providers directory does not exist\nproviders:lock wrote nothing\n`,
    ]);
  });

  test("the command refuses an entry of the directory that is neither a package nor the lock, and two versions of one package", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    writeArtifact(providers, { ...FOO, version: "1.1.0" });
    writeArtifact(providers, BAR);
    fs.writeFileSync(path.join(providers, "notes.txt"), "not a package\n");
    fs.mkdirSync(path.join(providers, "Upper", "1.0.0"), { recursive: true });
    fs.mkdirSync(path.join(providers, "acme-versionless", "latest"), { recursive: true });
    fs.writeFileSync(path.join(providers, "@acme", "loose.txt"), "");

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout]).toEqual([1, ""]);
    expect(run.stderr).toBe(
      [
        `providers:lock: ${path.join("@acme", "loose.txt")}: neither a package nor the lock`,
        "providers:lock: Upper: neither a package nor the lock",
        "providers:lock: acme-foo: two versions of one package",
        `providers:lock: ${path.join("acme-versionless", "latest")}: not a version directory of the package`,
        "providers:lock: notes.txt: neither a package nor the lock",
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    );
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  });

  test("a --dir that names a regular file is refused by name, exit 1, writing nothing", () => {
    // A regular file reads alike on Linux, macOS and Windows; no FIFO case, since Windows has none.
    const parent = freshProviders();
    const file = path.join(parent, "providers.txt");
    fs.writeFileSync(file, "not a directory\n");
    const run = runCommand("--dir", file);
    expect([run.exitCode, run.stdout, run.stderr]).toEqual([
      1,
      "",
      `providers:lock: ${file}: the providers directory is not a directory\nproviders:lock wrote nothing\n`,
    ]);
    expect(fs.readFileSync(file, "utf8")).toBe("not a directory\n");
    expect(fs.readdirSync(parent)).toEqual(["providers.txt"]);
  });

  test("an empty scope directory is refused by name, exit 1, writing nothing", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    fs.mkdirSync(path.join(providers, "@empty"));
    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout, run.stderr]).toEqual([
      1,
      "",
      "providers:lock: @empty: a scope directory holding no package\nproviders:lock wrote nothing\n",
    ]);
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  });

  test("an entry of a package directory that is not a version directory is refused by name, not as two versions", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    fs.writeFileSync(path.join(providers, "acme-foo", ".DS_Store"), "");
    writeArtifact(providers, BAR);
    fs.mkdirSync(path.join(providers, "@acme", "bar", "latest"));
    writeArtifact(providers, { name: "acme-two", version: "1.0.0", engines: ["acmetwoa"] });
    writeArtifact(providers, { name: "acme-two", version: "1.1.0", engines: ["acmetwob"] });
    fs.writeFileSync(path.join(providers, "acme-two", "notes.txt"), "");
    fs.writeFileSync(path.join(providers, "notes.txt"), "");

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout]).toEqual([1, ""]);
    expect(run.stderr).toBe(
      [
        `providers:lock: ${path.join("@acme", "bar", "latest")}: not a version directory of the package`,
        `providers:lock: ${path.join("acme-foo", ".DS_Store")}: not a version directory of the package`,
        `providers:lock: ${path.join("acme-two", "notes.txt")}: not a version directory of the package`,
        "providers:lock: acme-two: two versions of one package",
        "providers:lock: notes.txt: neither a package nor the lock",
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    );
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  });

  test("a link whose target does not exist is refused by name as an entry of the directory, of a scope and of a package directory", () => {
    // A junction is a link Windows creates without privileges; Linux and macOS create a symbolic link. Each link's target
    // is created, linked to and then removed, so the link dangles on all three platforms alike.
    const providers = freshProviders();
    const gone = path.join(scratch, `gone-${counter}`);
    fs.mkdirSync(gone);
    writeArtifact(providers, FOO);
    writeArtifact(providers, BAR);
    fs.symlinkSync(gone, path.join(providers, "acme-dangling"), "junction");
    fs.symlinkSync(gone, path.join(providers, "@acme", "dangling"), "junction");
    fs.symlinkSync(gone, path.join(providers, "acme-foo", "2.0.0"), "junction");
    fs.rmdirSync(gone);

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout]).toEqual([1, ""]);
    expect(run.stderr).toBe(
      [
        `providers:lock: ${path.join("@acme", "dangling")}: neither a package nor the lock`,
        "providers:lock: acme-dangling: neither a package nor the lock",
        `providers:lock: ${path.join("acme-foo", "2.0.0")}: not a version directory of the package`,
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    );
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  });

  test("a directory of more packages than the lock reader admits is refused by name before any lock is written", () => {
    const providers = freshProviders();
    for (let index = 0; index <= LOCK_ENTRY_CAP; index += 1) writeArtifact(providers, numbered(index));
    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout, run.stderr]).toEqual([
      1,
      "",
      `providers:lock: the lock would hold ${LOCK_ENTRY_CAP + 1} entries, more than the 256 Studio reads\nproviders:lock wrote nothing\n`,
    ]);
    // Neither the lock nor a temporary file of it is left.
    expect(fs.readdirSync(providers).filter((name) => name.includes(LOCK_FILE_NAME))).toEqual([]);
  });

  test("the entry cap counts every package directory whatever its layout refusal, so both refusals print in one run", () => {
    const providers = freshProviders();
    for (let index = 0; index <= LOCK_ENTRY_CAP; index += 1) writeArtifact(providers, numbered(index));
    writeArtifact(providers, { ...numbered(0), version: "1.1.0" });
    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout, run.stderr]).toEqual([
      1,
      "",
      [
        "providers:lock: acme-p000: two versions of one package",
        `providers:lock: the lock would hold ${LOCK_ENTRY_CAP + 1} entries, more than the 256 Studio reads`,
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    ]);
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  });

  test("every lock the command writes is admitted by the reader, at each cap", () => {
    // Each cap the format module exports has its case here; a new cap fails this until it gets one.
    expect(
      Object.keys(lockFormat)
        .filter((name) => name.endsWith("_CAP"))
        .sort(),
    ).toEqual(["LOCK_BYTE_CAP", "LOCK_ENGINE_CAP", "LOCK_ENTRY_CAP", "LOCK_IMPORT_CAP"]);
    /** Locks `providers` and answers the stderr and whether every package of the written lock is verified. */
    const lockAndRead = (providers: string): { stderr: string; verified: number | null } => {
      const run = runCommand("--dir", providers);
      if (run.exitCode !== 0) return { stderr: run.stderr, verified: null };
      const read = readProvidersLock(providers, []);
      return { stderr: run.stderr, verified: read.read ? read.packages.filter((pkg) => pkg.verified).length : -1 };
    };
    const refusedWith = (sentence: string) => ({
      stderr: `${sentence}\nproviders:lock wrote nothing\n`,
      verified: null,
    });

    // Entries.
    const entries = freshProviders();
    for (let index = 0; index < LOCK_ENTRY_CAP; index += 1) writeArtifact(entries, numbered(index));
    expect(lockAndRead(entries)).toEqual({ stderr: "", verified: LOCK_ENTRY_CAP });
    fs.rmSync(path.join(entries, LOCK_FILE_NAME));
    writeArtifact(entries, numbered(LOCK_ENTRY_CAP));
    expect(lockAndRead(entries)).toEqual(
      refusedWith(`providers:lock: the lock would hold ${LOCK_ENTRY_CAP + 1} entries, more than the 256 Studio reads`),
    );

    // Engine ids of one entry.
    const engines = (count: number): FixturePackage => ({
      name: "acme-engines",
      version: "1.0.0",
      engines: Array.from({ length: count }, (_, index) => `acmeengine${index}`),
    });
    const atEngineCap = freshProviders();
    writeArtifact(atEngineCap, engines(LOCK_ENGINE_CAP));
    expect(lockAndRead(atEngineCap)).toEqual({ stderr: "", verified: 1 });
    const overEngineCap = freshProviders();
    writeArtifact(overEngineCap, engines(LOCK_ENGINE_CAP + 1));
    expect(lockAndRead(overEngineCap)).toEqual(
      refusedWith(
        "PROVIDER_IDENTITY_MISMATCH: acme-engines 1.0.0: its libredb-provider.json is missing, over its byte limit, not a JSON object, or its engines or runtime.entry are not in their form",
      ),
    );

    // Imports of one entry.
    const importing = (specifiers: readonly string[]): FixturePackage => ({
      name: "acme-imports",
      version: "1.0.0",
      engines: ["acmeimports"],
      files: { "dist/index.mjs": specifiers.map((specifier) => `import "${specifier}";\n`).join("") },
    });
    const short = (count: number) => Array.from({ length: count }, (_, index) => `./${index}.mjs`);
    const atImportCap = freshProviders();
    writeArtifact(atImportCap, importing(short(LOCK_IMPORT_CAP)));
    expect(lockAndRead(atImportCap)).toEqual({ stderr: "", verified: 1 });
    const overImportCap = freshProviders();
    writeArtifact(overImportCap, importing(short(LOCK_IMPORT_CAP + 1)));
    expect(lockAndRead(overImportCap)).toEqual(
      refusedWith(`providers:lock: acme-imports 1.0.0: its module files hold more than ${LOCK_IMPORT_CAP} imports`),
    );

    // Bytes: the most imports of 1,000-character specifiers whose lock is within the byte cap, then one more.
    const long = (count: number) =>
      Array.from({ length: count }, (_, index) => `./${"a".repeat(990)}${String(index).padStart(4, "0")}.mjs`);
    const bytesOf = (count: number) =>
      Buffer.byteLength(
        lockFormat.serializeProvidersLock([
          {
            name: "acme-imports",
            version: "1.0.0",
            engines: ["acmeimports"],
            entry: "dist/index.mjs",
            digest: `sha256:${"0".repeat(64)}`,
            source: "local",
            imports: long(count).map((specifier) => ({ from: "dist/index.mjs", specifier, kind: "import" })),
          },
        ]),
      );
    let most = 0;
    while (bytesOf(most + 1) <= LOCK_BYTE_CAP) most += 1;
    expect(most).toBeLessThan(LOCK_IMPORT_CAP);
    const atByteCap = freshProviders();
    writeArtifact(atByteCap, importing(long(most)));
    expect(lockAndRead(atByteCap)).toEqual({ stderr: "", verified: 1 });
    expect(fs.statSync(path.join(atByteCap, LOCK_FILE_NAME)).size).toBe(bytesOf(most));
    const overByteCap = freshProviders();
    writeArtifact(overByteCap, importing(long(most + 1)));
    expect(lockAndRead(overByteCap)).toEqual(
      refusedWith(`providers:lock: the lock would be over its byte limit of ${LOCK_BYTE_CAP} bytes`),
    );
  }, 120_000);

  test("the command records every static import of each module file, sorted and once each, and Studio's read admits the lock", () => {
    const providers = freshProviders();
    writeArtifact(providers, FORMS);

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stderr]).toEqual([0, ""]);
    const lock = JSON.parse(fs.readFileSync(path.join(providers, LOCK_FILE_NAME), "utf8"));
    expect(lock.entries[0].imports).toEqual(FORMS_RECORD);
    expect(lock.entries[0]).toEqual({ ...lockEntryOf(providers, FORMS), engines: ["acmescanned"] });
    const read = readProvidersLock(providers, []);
    expect(read.read && read.packages.map((verified) => [verified.name, verified.verified])).toEqual([
      ["acme-scanned", true],
    ]);
  });

  test("the command refuses a module file its parser cannot read, a specifier outside its form, too many imports and a lock over its byte limit, writing nothing", () => {
    const providers = freshProviders();
    const refused: [FixturePackage, string][] = [
      [
        { name: "acme-broken", version: "1.0.0", engines: ["acmebroken"], files: { "dist/index.mjs": "import {\n" } },
        "providers:lock: acme-broken 1.0.0: dist/index.mjs: its parser cannot read it, or it is not UTF-8",
      ],
      [
        {
          name: "acme-form",
          version: "1.0.0",
          engines: ["acmeform"],
          files: { "dist/index.mjs": 'import "./a b.mjs";\n' },
        },
        "providers:lock: acme-form 1.0.0: dist/index.mjs: it imports a specifier outside printable ASCII without spaces, or longer than 1024 characters",
      ],
      [
        // An HTML-like comment is read differently by a script and a module, so the file is refused.
        {
          name: "acme-html",
          version: "1.0.0",
          engines: ["acmehtml"],
          files: { "dist/index.mjs": '<!-- a comment in a script\nimport "./a.mjs";\n' },
        },
        "providers:lock: acme-html 1.0.0: dist/index.mjs: its parser cannot read it, or it is not UTF-8",
      ],
      [
        // Nesting past the parser's stack is refused by name, never raised.
        {
          name: "acme-deep",
          version: "1.0.0",
          engines: ["acmedeep"],
          files: { "dist/index.mjs": `export default ${"(".repeat(100_000)}1${")".repeat(100_000)};\n` },
        },
        "providers:lock: acme-deep 1.0.0: dist/index.mjs: its parser cannot read it, or it is not UTF-8",
      ],
      [
        // A syntax the pinned parser does not read yet is refused, never skipped.
        {
          name: "acme-defer",
          version: "1.0.0",
          engines: ["acmedefer"],
          files: { "dist/index.mjs": 'import defer * as later from "./later.mjs";\n' },
        },
        "providers:lock: acme-defer 1.0.0: dist/index.mjs: its parser cannot read it, or it is not UTF-8",
      ],
      [
        {
          name: "acme-empty",
          version: "1.0.0",
          engines: ["acmeempty"],
          files: { "dist/index.mjs": 'export const later = () => import("");\n' },
        },
        "providers:lock: acme-empty 1.0.0: dist/index.mjs: it imports a specifier outside printable ASCII without spaces, or longer than 1024 characters",
      ],
      [
        {
          name: "acme-many",
          version: "1.0.0",
          engines: ["acmemany"],
          files: {
            "dist/index.mjs": Array.from({ length: 4097 }, (_, index) => `import "./${index}.mjs";`).join("\n"),
          },
        },
        "providers:lock: acme-many 1.0.0: its module files hold more than 4096 imports",
      ],
      [
        // The other half of an HTML-like comment, `-->` at a line's start, is refused as well.
        {
          name: "acme-close",
          version: "1.0.0",
          engines: ["acmeclose"],
          files: { "dist/index.mjs": 'import "./a.mjs";\n--> a comment in a script\n' },
        },
        "providers:lock: acme-close 1.0.0: dist/index.mjs: its parser cannot read it, or it is not UTF-8",
      ],
      [
        // `new.target` outside a function runs in a CommonJS file, which Node.js wraps in a function, but the pinned
        // parser has no option to read it there, so the file is refused, never skipped.
        {
          name: "acme-target",
          version: "1.0.0",
          engines: ["acmetarget"],
          files: { "dist/target.cjs": 'module.exports = new.target;\nrequire("./a.cjs");\n' },
        },
        "providers:lock: acme-target 1.0.0: dist/target.cjs: its parser cannot read it, or it is not UTF-8",
      ],
    ];
    for (const [pkg] of refused) writeArtifact(providers, pkg);
    const latin1 = { name: "acme-latin", version: "1.0.0", engines: ["acmelatin"] };
    fs.writeFileSync(
      path.join(writeArtifact(providers, latin1), "dist", "index.mjs"),
      Buffer.from([0x2f, 0x2f, 0xe9, 0x0a]),
    );

    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout]).toEqual([1, ""]);
    expect(run.stderr).toBe(
      [
        refused[0]?.[1],
        refused[7]?.[1],
        refused[3]?.[1],
        refused[4]?.[1],
        refused[5]?.[1],
        refused[1]?.[1],
        refused[2]?.[1],
        "providers:lock: acme-latin 1.0.0: dist/index.mjs: its parser cannot read it, or it is not UTF-8",
        refused[6]?.[1],
        refused[8]?.[1],
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    );
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);

    // One package of 4,096 imports, each of a 250-character specifier, is a lock over 1 MiB.
    const large = freshProviders();
    const longName = "a".repeat(240);
    writeArtifact(large, {
      name: "acme-large",
      version: "1.0.0",
      engines: ["acmelarge"],
      files: {
        "dist/index.mjs": Array.from({ length: 4096 }, (_, index) => `import "./${longName}${index}.mjs";`).join("\n"),
      },
    });
    const over = runCommand("--dir", large);
    expect([over.exitCode, over.stdout, over.stderr]).toEqual([
      1,
      "",
      "providers:lock: the lock would be over its byte limit of 1048576 bytes\nproviders:lock wrote nothing\n",
    ]);
    expect(fs.existsSync(path.join(large, LOCK_FILE_NAME))).toBe(false);

    // A module path over 1,024 characters is refused before the file is read. macOS refuses an absolute path that long,
    // so the listing is handed to the scanner as it stands, never written to disk.
    const longPath = `${"a/".repeat(511)}abc.mjs`;
    expect(moduleImports(large, [{ path: longPath, sha256: "0".repeat(64) }])).toBe(
      "a module path is longer than 1024 characters",
    );
  });

  test("the scanner records the same imports under Node and under Bun", async () => {
    // Node's child prints lines through console; a Windows child would end them with CRLF on a pipe, so the Bun
    // command's output is split on CRLF or LF and the lock is compared as bytes, which the command writes with LF.
    const lines = (text: string) => text.split(/\r?\n/);
    const acorn = path.join(REPOSITORY_ROOT, "node_modules", "acorn", "dist");
    const providers = freshProviders();
    writeArtifact(providers, FORMS);
    writeArtifact(providers, {
      name: "acme-corpus",
      version: "1.0.0",
      engines: ["acmecorpus"],
      files: Object.fromEntries(
        ["acorn.mjs", "acorn.js", "bin.js"].map((name) => [
          `dist/corpus/${name}`,
          fs.readFileSync(path.join(acorn, name), "utf8"),
        ]),
      ),
    });
    const lock = path.join(providers, LOCK_FILE_NAME);
    const bun = runCommand("--dir", providers);
    expect([bun.exitCode, bun.stderr]).toEqual([0, ""]);
    const bunLock = fs.readFileSync(lock);
    expect(JSON.parse(bunLock.toString("utf8")).entries[1].imports).toEqual(FORMS_RECORD);
    fs.rmSync(lock);
    const node = await nodeCommand.run<NodeRun>(providers);
    expect([node.code, node.err]).toEqual([0, []]);
    expect([...node.out, ""]).toEqual(lines(bun.stdout));
    expect(fs.readFileSync(lock).equals(bunLock)).toBe(true);

    const refused = freshProviders();
    const broken: [string, string][] = [
      ["acme-broken", "import {\n"],
      ["acme-html", '<!-- a comment in a script\nimport "./a.mjs";\n'],
      ["acme-deep", `export default ${"(".repeat(100_000)}1${")".repeat(100_000)};\n`],
    ];
    for (const [name, text] of broken) {
      writeArtifact(refused, {
        name,
        version: "1.0.0",
        engines: [name.replace("-", "")],
        files: { "dist/index.mjs": text },
      });
    }
    const latin1 = { name: "acme-latin", version: "1.0.0", engines: ["acmelatin"] };
    fs.writeFileSync(
      path.join(writeArtifact(refused, latin1), "dist", "index.mjs"),
      Buffer.from([0x2f, 0x2f, 0xe9, 0x0a]),
    );
    writeArtifact(refused, FOO);
    fs.writeFileSync(path.join(refused, "acme-foo", ".DS_Store"), "");
    fs.mkdirSync(path.join(refused, "@empty"));
    const bunRefused = runCommand("--dir", refused);
    const nodeRefused = await nodeCommand.run<NodeRun>(refused);
    expect([bunRefused.exitCode, bunRefused.stdout]).toEqual([1, ""]);
    expect([nodeRefused.code, nodeRefused.out]).toEqual([1, []]);
    expect([...nodeRefused.err, ""]).toEqual(lines(bunRefused.stderr));
    expect(fs.existsSync(path.join(refused, LOCK_FILE_NAME))).toBe(false);
  }, 120_000);

  test("a package whose module names createRequire is refused by module, line and form, writing nothing", () => {
    const providers = freshProviders();
    writeArtifact(providers, CREATE);
    const run = runCommand("--dir", providers);
    expect([run.exitCode, run.stdout, run.stderr]).toEqual([
      1,
      "",
      [...CREATE_REFUSALS, "providers:lock wrote nothing", ""].join("\n"),
    ]);
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  });

  test("a module calling a member named require or a computed import() is refused the same way", async () => {
    // Node's child prints lines through console; a Windows child would end them with CRLF on a pipe, so the Bun
    // command's output is split on CRLF or LF. Each sentence names the module by its artifact path, the same on every
    // platform.
    const lines = (text: string) => text.split(/\r?\n/);
    const providers = freshProviders();
    const planted: [string, string, string][] = [
      ["acme-member", "dist/member.cjs", 'module.require("x");\nmodule["require"]("y");\n'],
      ["acme-dynamic", "dist/index.mjs", 'const name = "./x.mjs";\nexport default await import(name);\n'],
      ["acme-computed", "dist/computed.cjs", 'const name = "x";\nrequire(name);\n'],
      ["acme-resolve", "dist/resolve.cjs", 'require.resolve("./r.cjs");\n'],
    ];
    for (const [name, file, text] of planted) {
      writeArtifact(providers, {
        name,
        version: "1.0.0",
        engines: [name.replace("-", "")],
        files: { [file]: text },
      });
    }
    const bun = runCommand("--dir", providers);
    expect([bun.exitCode, bun.stdout]).toEqual([1, ""]);
    expect(bun.stderr).toBe(
      [
        "providers:lock: acme-computed 1.0.0: dist/computed.cjs line 2 calls require() with something other than a string",
        "providers:lock: acme-dynamic 1.0.0: dist/index.mjs line 2 calls import() with something other than a string",
        "providers:lock: acme-member 1.0.0: dist/member.cjs line 1 calls a member named require",
        "providers:lock: acme-member 1.0.0: dist/member.cjs line 2 calls a member named require",
        "providers:lock: acme-resolve 1.0.0: dist/resolve.cjs line 1 reads require other than to call it with a string",
        "providers:lock wrote nothing",
        "",
      ].join("\n"),
    );
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);

    const node = await nodeCommand.run<NodeRun>(providers);
    expect([node.code, node.out]).toEqual([1, []]);
    expect([...node.err, ""]).toEqual(lines(bun.stderr));
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);
  }, 120_000);

  test("one refused package leaves the whole lock unwritten", () => {
    const providers = freshProviders();
    const clean: FixturePackage = { name: "acme-clean", version: "1.0.0", engines: ["acmeclean"] };
    writeArtifact(providers, clean);
    writeArtifact(providers, CREATE);
    const refused = runCommand("--dir", providers);
    expect([refused.exitCode, refused.stdout, refused.stderr]).toEqual([
      1,
      "",
      [...CREATE_REFUSALS, "providers:lock wrote nothing", ""].join("\n"),
    ]);
    expect(fs.existsSync(path.join(providers, LOCK_FILE_NAME))).toBe(false);

    fs.rmSync(path.join(providers, CREATE.name), { recursive: true });
    const locked = runCommand("--dir", providers);
    const lock = path.join(providers, LOCK_FILE_NAME);
    expect([locked.exitCode, locked.stdout, locked.stderr]).toEqual([
      0,
      `Wrote ${lock}\nacme-clean 1.0.0 ${lockEntryOf(providers, clean).digest}\n`,
      "",
    ]);
    const read = readProvidersLock(providers, []);
    expect(read.read && read.packages.map((pkg) => [pkg.name, pkg.verified])).toEqual([["acme-clean", true]]);
  });

  test("the lock's rule judges a module of 200,000 runtime loads within its time", async () => {
    // Each line is found once, so the work grows with the module's length; the case's 30 s budget is over 35 times
    // what the rule took alone over this 1.8 MB module (see nodeCommand), and a line count that walks the text from its
    // start for every load needs minutes.
    expect(await ruleChild.run<{ count: number; last: number | null }>("200000")).toEqual({
      count: 200_000,
      last: 200_000,
    });
  }, 60_000);

  test("the lock command writes an operator's grants for a package of the directory, and refuses one for any other", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    writeArtifact(providers, BAR);
    const foo = lockEntryOf(providers, FOO);
    const bar = lockEntryOf(providers, BAR);
    const exposed = packageRow(foo, "acmefoob", { exposable: true });
    const executed = { ...packageRow(foo, "acmefooa", { agentExecution: true }), reasons: { agentExecution: "read" } };
    const file = grantsFile([exposed, executed]);
    const lock = path.join(providers, LOCK_FILE_NAME);

    const run = runCommand("--grants", file, "--dir", providers);
    expect([run.exitCode, run.stderr]).toEqual([0, ""]);
    const read = readProvidersLock(providers, []);
    if (!read.read) throw new Error(read.refusal.sentence);
    expect(read.packages.map((pkg) => [pkg.name, pkg.verified, pkg.verified && pkg.grants])).toEqual([
      ["@acme/bar", true, []],
      [
        "acme-foo",
        true,
        [
          { engine: "acmefooa", grants: executed.grants, reasons: executed.reasons },
          { engine: "acmefoob", grants: exposed.grants },
        ],
      ],
    ]);
    const written = JSON.parse(fs.readFileSync(lock, "utf8"));
    expect([written.lockVersion, written.entries.map((entry: object) => Object.hasOwn(entry, "grants"))]).toEqual([
      2,
      [false, true],
    ]);
    // Either order and the `=` forms write the same bytes.
    const bytes = fs.readFileSync(lock, "utf8");
    expect(runCommand(`--dir=${providers}`, `--grants=${file}`).exitCode).toBe(0);
    expect(fs.readFileSync(lock, "utf8")).toBe(bytes);
    // The command never reads the lock it replaces: a lock run without --grants writes no grant.
    expect(runCommand("--dir", providers).exitCode).toBe(0);
    expect(fs.readFileSync(lock, "utf8")).not.toContain('"grants"');
    fs.rmSync(lock);

    const refusals: readonly [unknown, string][] = [
      [
        packageRow({ name: "acme-absent", version: "1.0.0", digest: foo.digest }, "acmeabsent"),
        "row 0 grants acmeabsent of acme-absent 1.0.0, a package the directory does not hold",
      ],
      [
        packageRow({ ...foo, version: "1.0.1" }, "acmefooa"),
        "row 0 grants acmefooa of acme-foo 1.0.1, and the directory holds acme-foo at version 1.0.0",
      ],
      [
        packageRow({ ...foo, digest: bar.digest }, "acmefooa"),
        `row 0 grants acmefooa of acme-foo 1.0.0 under the digest ${bar.digest}, and the directory's acme-foo 1.0.0 has the digest ${foo.digest}`,
      ],
      [packageRow(foo, "acmebar"), "row 0 grants acmebar of acme-foo 1.0.0, an engine the package does not serve"],
    ];
    for (const [row, sentence] of refusals) {
      const refusedFile = grantsFile([row]);
      const refused = runCommand("--dir", providers, "--grants", refusedFile);
      expect([refused.exitCode, refused.stdout, refused.stderr]).toEqual([
        1,
        "",
        `providers:lock: ${refusedFile}: ${sentence}\nproviders:lock wrote nothing\n`,
      ]);
      expect(fs.readdirSync(providers).sort()).toEqual(["@acme", "acme-foo"]);
    }
  });

  test("writeLockWithSources leaves out a grants row of a package granted elsewhere, and the command itself still refuses it", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    const foo = lockEntryOf(providers, FOO);
    const elsewhere = { name: "acme-elsewhere", version: "2.0.0", digest: foo.digest };
    const grants = grantsFile([packageRow(elsewhere, "acmeelsewhere"), packageRow(foo, "acmefoob")]);
    const refusal = `providers:lock: ${grants}: row 0 grants acmeelsewhere of acme-elsewhere 2.0.0, a package the directory does not hold`;
    const refused: string[] = [];
    const write = (names: ReadonlySet<string> | undefined) =>
      writeLockWithSources(providers, grants, [], (lines) => refused.push(...lines), names);
    const log = spyOn(console, "log").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect([write(undefined), refused]).toEqual([1, [refusal]]);
      expect(main(["--dir", providers, "--grants", grants])).toBe(1);
      expect(error.mock.calls[0]).toEqual([refusal]);
      expect(write(new Set(["acme-elsewhere"]))).toBe(0);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
    const written = JSON.parse(fs.readFileSync(path.join(providers, LOCK_FILE_NAME), "utf8"));
    expect(written.entries.map((entry: Record<string, unknown>) => entry.name)).toEqual(["acme-foo"]);
    expect(written.entries[0].grants.map((grant: Record<string, unknown>) => grant.engine)).toEqual(["acmefoob"]);
  });

  test("writeLockWithSources writes a registry source with its integrity for each package it names, and refuses a source naming no package of the directory", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    writeArtifact(providers, BAR);
    const foo = lockEntryOf(providers, FOO);
    const integrity = `sha512-${Buffer.alloc(64, 0x5a).toString("base64")}`;
    const lock = path.join(providers, LOCK_FILE_NAME);
    const grants = grantsFile([packageRow(foo, "acmefoob", { exposable: true })]);
    const run = (sources: Parameters<typeof writeLockWithSources>[2], grantsPath: string | null = null) => {
      const out: string[] = [];
      const err: string[] = [];
      const log = spyOn(console, "log").mockImplementation((line: string) => {
        out.push(line);
      });
      const error = spyOn(console, "error").mockImplementation((line: string) => {
        err.push(line);
      });
      try {
        return { code: writeLockWithSources(providers, grantsPath, sources), out, err };
      } finally {
        log.mockRestore();
        error.mockRestore();
      }
    };

    // The package a source names is a registry entry with its integrity; the other stays local, and the grants file
    // is read as the command reads it.
    expect(run([{ name: FOO.name, version: FOO.version, integrity }], grants)).toEqual({
      code: 0,
      out: [
        `Wrote ${lock}`,
        `@acme/bar ${BAR.version} ${lockEntryOf(providers, BAR).digest}`,
        `acme-foo 1.0.0 ${foo.digest}`,
      ],
      err: [],
    });
    const read = readProvidersLock(providers, []);
    if (!read.read) throw new Error(read.refusal.sentence);
    expect(read.packages.map((pkg) => [pkg.name, pkg.verified, pkg.source])).toEqual([
      ["@acme/bar", true, "local"],
      ["acme-foo", true, "registry"],
    ]);
    const written = JSON.parse(fs.readFileSync(lock, "utf8"));
    expect(
      written.entries.map((entry: Record<string, unknown>) => [entry.integrity, Object.hasOwn(entry, "grants")]),
    ).toEqual([
      [undefined, false],
      [integrity, true],
    ]);
    // With no source it writes what the command writes.
    const bytes = fs.readFileSync(lock, "utf8");
    expect(run([], grants).code).toBe(0);
    expect(fs.readFileSync(lock, "utf8")).toBe(
      bytes.replace(`"source": "registry",\n      "integrity": "${integrity}",`, '"source": "local",'),
    );
    fs.rmSync(lock);

    const refusals: readonly [Parameters<typeof writeLockWithSources>[2], string][] = [
      [
        [{ name: "acme-absent", version: "1.0.0", integrity }],
        "source 0 names acme-absent 1.0.0, a package the directory does not hold",
      ],
      [
        [{ name: FOO.name, version: "1.0.1", integrity }],
        "source 0 names acme-foo 1.0.1, and the directory holds acme-foo at version 1.0.0",
      ],
      [
        [
          { name: FOO.name, version: FOO.version, integrity },
          { name: FOO.name, version: FOO.version, integrity },
        ],
        "source 1 names acme-foo 1.0.0 a second time",
      ],
      [
        [{ name: FOO.name, version: FOO.version, integrity: `sha256-${integrity.slice("sha512-".length)}` }],
        "source 0 of acme-foo 1.0.0 has an integrity that is not sha512- and the base64 of 64 bytes",
      ],
    ];
    for (const [sources, sentence] of refusals) {
      expect(run(sources)).toEqual({
        code: 1,
        out: [],
        err: [`providers:lock: ${sentence}`, "providers:lock wrote nothing"],
      });
      expect(fs.existsSync(lock)).toBe(false);
    }
  });

  test("a grants file the register's reader refuses writes nothing", () => {
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    const foo = lockEntryOf(providers, FOO);
    const row = packageRow(foo, "acmefooa");
    const unknownMember = { ...row, grants: { ...row.grants, acmeextra: true } };
    const commandRedaction = packageRow(foo, "acmefooa", { redaction: { kind: "command" } as never });
    const readerLine = (value: unknown): string => {
      const [refusal] = registerRefusals(value, []);
      if (refusal === undefined) throw new Error("the register's reader admits the planted value");
      return `${refusal.rule} at ${refusal.pointer}: ${refusal.sentence}`;
    };
    const missing = path.join(providers, "..", `absent-${counter}.json`);
    const cases: readonly [string, (file: string) => string][] = [
      [
        grantsFile([row, { legacy: LEGACY_KEY, engine: "acmefooa", grants: row.grants }]),
        () => "row 1 is a legacy row, and a grants file holds package rows alone",
      ],
      [grantsFile([unknownMember]), () => readerLine([unknownMember])],
      [grantsFile([commandRedaction]), () => readerLine([commandRedaction])],
      [grantsFile([row, row]), () => readerLine([row, row])],
      [grantsText("{ not json"), () => "the grants file is not JSON"],
      [grantsText(Buffer.from([0x5b, 0xff, 0x5d])), () => "the grants file is not UTF-8"],
      [
        grantsText(" ".repeat(LOCK_BYTE_CAP + 1)),
        () => `the grants file is over its byte limit of ${LOCK_BYTE_CAP} bytes`,
      ],
      [missing, () => "the grants file does not exist"],
      [scratch, () => "the grants file cannot be read (EISDIR)"],
    ];
    for (const [file, sentence] of cases) {
      const refused = runCommand("--dir", providers, "--grants", file);
      expect([refused.exitCode, refused.stdout, refused.stderr]).toEqual([
        1,
        "",
        `providers:lock: ${file}: ${sentence(file)}\nproviders:lock wrote nothing\n`,
      ]);
      expect(fs.readdirSync(providers)).toEqual(["acme-foo"]);
    }
  });

  describe("an engine id reserved for a LibreDB package", () => {
    // Two packages of ours and an engine of each, from the generated file.
    const [ours, other] = RESERVED_PACKAGES.map(({ name, engines }) => ({ name, engine: engines[0] as string }));
    if (ours === undefined || other === undefined) throw new Error("the file lists fewer than two packages");
    const DB: FixturePackage = { name: "@acme/provider-db", version: "1.0.0", engines: [ours.engine, "acmedb"] };
    const rowOf = (engine: string, name = DB.name) => ({ package: name, engine });
    const reserved = (pkg: FixturePackage, engine: string, owner: string) =>
      `providers:lock: ${pkg.name} ${pkg.version}: the engine id ${engine} is reserved for ${owner}. Where that package is there, shipped with Studio or in this directory, a row does not make this one serve: take it out of the directory. Where it is not, hand the id to one package of the directory only: add the row {"package":"${pkg.name}","engine":"${engine}"} to the JSON list of a file and name that file with --reserved-engines <absolute file>`;

    test("is refused for a package of another name, naming the row, and the earlier lock stays", () => {
      const providers = freshProviders();
      writeArtifact(providers, DB);
      const lock = path.join(providers, LOCK_FILE_NAME);
      fs.writeFileSync(lock, "an earlier lock\n");
      const refused = runCommand("--dir", providers);
      expect([refused.exitCode, refused.stdout, refused.stderr]).toEqual([
        1,
        "",
        `${reserved(DB, ours.engine, ours.name)}\nproviders:lock wrote nothing\n`,
      ]);
      expect(fs.readFileSync(lock, "utf8")).toBe("an earlier lock\n");
      expect(fs.readdirSync(providers).sort()).toEqual(["@acme", LOCK_FILE_NAME]);
    });

    test("is named for each package and id in order, and only when nothing else is refused", () => {
      const providers = freshProviders();
      const both: FixturePackage = { ...DB, engines: [other.engine, ours.engine] };
      const second: FixturePackage = { name: other.name, version: "9.9.9", engines: [ours.engine, other.engine] };
      writeArtifact(providers, both);
      writeArtifact(providers, second);
      const ids = [ours, other].sort((a, b) => (a.engine < b.engine ? -1 : 1));
      expect(captured(() => main(["--dir", providers]))).toEqual({
        code: 1,
        out: [],
        err: [
          ...ids.map(({ engine, name }) => reserved(both, engine, name)),
          // A package of ours has its own ids alone.
          reserved(second, ours.engine, ours.name),
          "providers:lock wrote nothing",
        ],
      });

      fs.writeFileSync(path.join(providers, "stray.txt"), "");
      expect(captured(() => main(["--dir", providers])).err).toEqual([
        "providers:lock: stray.txt: neither a package nor the lock",
        "providers:lock wrote nothing",
      ]);
    });

    test("is matched with the file's rows only in a directory read whole", () => {
      const providers = freshProviders();
      writeArtifact(providers, CREATE);
      // The row names a package the directory holds, which is refused for a runtime load: that alone is printed.
      const file = grantsFile([rowOf("acmecreate", CREATE.name)]);
      expect(captured(() => main(["--dir", providers, "--reserved-engines", file]))).toEqual({
        code: 1,
        out: [],
        err: [...CREATE_REFUSALS, "providers:lock wrote nothing"],
      });
    });

    test("is refused beside our own package in one directory too, by the sentence that says to take the other one out", () => {
      const providers = freshProviders();
      writeArtifact(providers, DB);
      writeArtifact(providers, { name: ours.name, version: "1.0.0", engines: [ours.engine] });
      const before = fs.readdirSync(providers).sort();
      expect(captured(() => main(["--dir", providers]))).toEqual({
        code: 1,
        out: [],
        err: [reserved(DB, ours.engine, ours.name), "providers:lock wrote nothing"],
      });
      expect(fs.readdirSync(providers).sort()).toEqual(before);
    });

    test("is written with the operator's row, beside grants and in any order of the flags, and without one the lock is as before", () => {
      const providers = freshProviders();
      writeArtifact(providers, DB);
      writeArtifact(providers, FOO);
      const db = lockEntryOf(providers, DB);
      const foo = lockEntryOf(providers, FOO);
      const lock = path.join(providers, LOCK_FILE_NAME);
      // An id nobody reserved is accepted too, so a file written before a later release reserves it goes on working.
      const file = grantsFile([rowOf("acmedb"), rowOf(ours.engine)]);
      const grants = grantsFile([packageRow(db, "acmedb", { exposable: true })]);

      const run = runCommand("--reserved-engines", file, "--dir", providers, `--grants=${grants}`);
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      const read = readProvidersLock(providers, []);
      if (!read.read) throw new Error(read.refusal.sentence);
      expect(
        read.packages.map((pkg) => [pkg.name, pkg.verified && pkg.reservedEngines, pkg.verified && pkg.grants.length]),
      ).toEqual([
        [DB.name, ["acmedb", ours.engine].sort(), 1],
        [FOO.name, [], 0],
      ]);
      const bytes = fs.readFileSync(lock, "utf8");
      const again = captured(() => main([`--grants=${grants}`, `--reserved-engines=${file}`, `--dir=${providers}`]));
      expect(again.code).toBe(0);
      expect(fs.readFileSync(lock, "utf8")).toBe(bytes);

      // The command never reads the lock it replaces, so a run without the file is refused and that lock stays.
      expect(captured(() => main(["--dir", providers])).code).toBe(1);
      expect(fs.readFileSync(lock, "utf8")).toBe(bytes);

      // Without a reserved id nothing changes: no file, and a file of no row, write the lock of the entries alone.
      fs.rmSync(path.join(providers, "@acme"), { recursive: true });
      for (const args of [[], ["--reserved-engines", grantsText("[]")]]) {
        expect(captured(() => main(["--dir", providers, ...args])).code).toBe(0);
        expect(fs.readFileSync(lock, "utf8")).toBe(lockFormat.serializeProvidersLock([foo]));
      }
    });

    test("is free for our own package at any version, and for a package the installer fetched", () => {
      const providers = freshProviders();
      writeArtifact(providers, { name: ours.name, version: "99.0.0", engines: [ours.engine] });
      expect(captured(() => main(["--dir", providers])).code).toBe(0);

      const fetched = freshProviders();
      writeArtifact(fetched, DB);
      const integrity = `sha512-${Buffer.alloc(64, 0x5a).toString("base64")}`;
      const source = { name: DB.name, version: DB.version, integrity };
      expect(captured(() => writeLockWithSources(fetched, null, [source])).code).toBe(0);
    });

    test("is handed over by a file of rows alone, and any other file writes nothing", () => {
      const providers = freshProviders();
      writeArtifact(providers, DB);
      const shape = (index: number) =>
        `row ${index} is not an object of exactly package, an npm package name, and engine, an engine id`;
      const row = rowOf(ours.engine);
      const cases: readonly [string, readonly string[]][] = [
        [path.join(scratch, "absent-reserved.json"), ["the reserved engines file does not exist"]],
        [scratch, ["the reserved engines file cannot be read (EISDIR)"]],
        [
          grantsText(" ".repeat(LOCK_BYTE_CAP + 1)),
          ["the reserved engines file is over its byte limit of 1048576 bytes"],
        ],
        [grantsText(Buffer.from([0x5b, 0xff, 0x5d])), ["the reserved engines file is not UTF-8"]],
        [grantsText("{ not json"), ["the reserved engines file is not JSON"]],
        [grantsText(""), ["the reserved engines file is not JSON"]],
        [grantsText(" \n"), ["the reserved engines file is not JSON"]],
        [grantsText(JSON.stringify(row)), ["the reserved engines file is not a list"]],
        [
          grantsFile([
            null,
            [DB.name, ours.engine],
            { package: DB.name },
            { engine: ours.engine },
            { ...row, reason: "a planted member" },
            { ...row, package: "" },
            { ...row, package: "Not A Name" },
            { ...row, engine: " " },
            { ...row, engine: 7 },
            row,
          ]),
          [0, 1, 2, 3, 4, 5, 6, 7, 8].map(shape),
        ],
        [grantsFile([row, rowOf("acmedb"), row]), ["row 2 repeats row 0"]],
        [
          grantsFile([rowOf(ours.engine, "@acme/absent"), rowOf(other.engine)]),
          [
            `row 0 hands ${ours.engine} to @acme/absent, a package the directory does not hold`,
            `row 1 hands ${other.engine} to ${DB.name}, an engine the package does not serve`,
          ],
        ],
      ];
      for (const [file, sentences] of cases) {
        expect(captured(() => main(["--dir", providers, "--reserved-engines", file]))).toEqual({
          code: 1,
          out: [],
          err: [...sentences.map((sentence) => `providers:lock: ${file}: ${sentence}`), "providers:lock wrote nothing"],
        });
        expect(fs.readdirSync(providers)).toEqual(["@acme"]);
      }
    });
  });

  // Windows holds a file's read permission in an ACL, which chmod does not set, and root reads a file whatever its mode.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a grants file or a reserved engines file this user may not read is refused by name, writing nothing",
    () => {
      const providers = freshProviders();
      writeArtifact(providers, FOO);
      const file = grantsText("[]");
      fs.chmodSync(file, 0o000);
      for (const [flag, what] of [
        ["--grants", "the grants file"],
        ["--reserved-engines", "the reserved engines file"],
      ] as const) {
        expect(captured(() => main(["--dir", providers, flag, file]))).toEqual({
          code: 1,
          out: [],
          err: [`providers:lock: ${file}: ${what} cannot be read (EACCES)`, "providers:lock wrote nothing"],
        });
        expect(fs.readdirSync(providers)).toEqual(["acme-foo"]);
      }
    },
  );

  test("package.json runs the command as providers:lock", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"));
    expect(manifest.scripts["providers:lock"]).toBe("bun scripts/providers-lock.ts");
    expect(fs.existsSync(path.join(REPOSITORY_ROOT, "scripts", "providers-lock.ts"))).toBe(true);
  });
});

/**
 * Why the real unwritable directory is not planted here: a directory's write permission on Windows is an ACL, which
 * chmod does not set (it toggles the read-only attribute, which Windows ignores for creating a file in a directory),
 * and root writes a directory whatever its mode bits. Null on Linux and macOS as another user than root.
 */
const NO_UNWRITABLE_DIRECTORY: string | null =
  process.platform === "win32"
    ? "a directory's write permission on Windows is an ACL, which chmod does not set"
    : process.getuid?.() === 0
      ? "root writes a directory whatever its mode bits"
      : null;

/** The two lines of an unwritable providers directory, as the command prints them on stderr. */
function unwritable(directory: string, code: string): string[] {
  return [
    `providers:lock: ${directory}: the providers directory is not writable by this user (${code}), so no lock was written; run the command as a user who may write it.`,
    "providers:lock wrote nothing",
  ];
}

/** An error as Node.js raises one for a failed system call. */
function systemError(code: string, syscall: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: planted by the test, ${syscall}`), { code, syscall });
}

/** True when `file` is the temporary file the command opens in a providers directory. */
function isTemporary(file: fs.PathLike | number): boolean {
  return typeof file === "string" && path.basename(file) === `.${LOCK_FILE_NAME}.${process.pid}.tmp`;
}

/** Runs `main` in this process over `directory`, answering its exit code and the lines it printed on stderr. */
function mainInProcess(directory: string): { code: number; err: string[] } {
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const code = main(["--dir", directory]);
    return { code, err: error.mock.calls.map((call) => String(call[0])) };
  } finally {
    error.mockRestore();
  }
}

/*
  The cases below that plant a failure do it with a spy on the node:fs function the command calls: Bun's spyOn
  replaces the namespace's function for every importer, the command's `import * as fs` included, on all three
  platforms. Each spy hands every call it does not plant to the function captured before the spy, never to the
  namespace, which would reach the spy itself.
*/
describe("a module file is read a second time only where a top-level await can change its tree (#3536)", () => {
  /** The count of readings `parsedModule` keeps of `text`, and whether two kept readings differ. */
  function readings(text: string): { count: number; differ: boolean } {
    const parsed = parsedModule(Buffer.from(text));
    if (parsed === null) throw new Error(`${text} does not parse`);
    const [first, second] = parsed.programs.map((program) => JSON.stringify(program));
    return { count: parsed.programs.length, differ: second !== undefined && first !== second };
  }

  test.each([
    "import a from 'a'; async function f() { await a(); }",
    "const f = async () => await g();",
    "function f() { return await; }",
    "var await = 1;",
    "class A { x = await; }",
    "aw\\u0061it (x);",
    "({ await: 1 }); x.await(1);",
  ])("%p has no await outside a function, so one reading serves for both", (text) => {
    expect(readings(text)).toEqual({ count: 1, differ: false });
  });

  test.each(["await (load);", "if (a) await (b);", "label: { await (x) }"])(
    "%p reads as an await and as a call of a function named await, so both readings are kept",
    (text) => {
      expect(readings(text)).toEqual({ count: 2, differ: true });
    },
  );

  test.each(["await load();", "for await (const a of b) {}", "var await = 1; await;"])(
    "%p parses one way only, and that one reading is kept",
    (text) => {
      expect(readings(text)).toEqual({ count: 1, differ: false });
    },
  );
});

describe("an unwritable providers directory", () => {
  describeIf(NO_UNWRITABLE_DIRECTORY, "a directory of mode 0o555", () => {
    test("an unwritable providers directory is named by one sentence, writing nothing, exit 1", async () => {
      // POSIX: creating an entry needs write permission on the directory, on Linux and macOS alike. Mode 0o555 keeps
      // read and search, so the directory resolves and lists, and the failure is the temporary file's open.
      const providers = freshProviders();
      fs.chmodSync(providers, 0o555);
      try {
        const run = runCommand("--dir", providers);
        expect([run.exitCode, run.stdout, run.stderr]).toEqual([
          1,
          "",
          [...unwritable(providers, "EACCES"), ""].join("\n"),
        ]);
        expect(await nodeCommand.run<NodeRun>(providers)).toEqual({
          code: 1,
          out: [],
          err: unwritable(providers, "EACCES"),
        });
        expect(fs.readdirSync(providers)).toEqual([]);
      } finally {
        fs.chmodSync(providers, 0o755);
      }
    }, 120_000);
  });

  test("a rename the platform refuses is named the same way, and the temporary file is removed", () => {
    const providers = freshProviders();
    const rename = spyOn(fs, "renameSync").mockImplementation(() => {
      throw systemError("EPERM", "rename");
    });
    let run: { code: number; err: string[] };
    try {
      run = mainInProcess(providers);
    } finally {
      rename.mockRestore();
    }
    expect(run).toEqual({ code: 1, err: unwritable(providers, "EPERM") });
    expect(fs.readdirSync(providers)).toEqual([]);
  });

  test("a read-only file system on the temporary file's open is named the same way", () => {
    const providers = freshProviders();
    const open = fs.openSync;
    const spy = spyOn(fs, "openSync").mockImplementation(((file, flags, mode) => {
      if (isTemporary(file)) throw systemError("EROFS", "open");
      return open(file, flags, mode);
    }) as typeof fs.openSync);
    let run: { code: number; err: string[] };
    try {
      run = mainInProcess(providers);
    } finally {
      spy.mockRestore();
    }
    expect(run).toEqual({ code: 1, err: unwritable(providers, "EROFS") });
    expect(fs.readdirSync(providers)).toEqual([]);
  });

  test("a temporary file an earlier lock run left is refused by name as an entry of the directory, and kept", () => {
    // A run killed after its open leaves its temporary file; the next run in a new container often has the same pid.
    // The directory's read comes before the open, so the file is named there and the open is never reached.
    const providers = freshProviders();
    const leftover = `.${LOCK_FILE_NAME}.${process.pid}.tmp`;
    const content = `half a lock ${crypto.randomUUID()}`;
    fs.writeFileSync(path.join(providers, leftover), content);
    expect(mainInProcess(providers)).toEqual({
      code: 1,
      err: [`providers:lock: ${leftover}: neither a package nor the lock`, "providers:lock wrote nothing"],
    });
    expect(fs.readdirSync(providers)).toEqual([leftover]);
    expect(fs.readFileSync(path.join(providers, leftover), "utf8")).toBe(content);
  });

  test("a temporary file that appears after the directory's read is named by one sentence, and kept", () => {
    // Another lock run of the same pid writing the same directory creates the file between this run's read of the
    // directory and its open, so the exclusive open fails with EEXIST: planted here by creating the file just before
    // the real open runs, on every platform alike.
    const providers = freshProviders();
    const temporary = path.join(providers, `.${LOCK_FILE_NAME}.${process.pid}.tmp`);
    const content = `half a lock ${crypto.randomUUID()}`;
    const open = fs.openSync;
    const write = fs.writeFileSync;
    const spy = spyOn(fs, "openSync").mockImplementation(((file, flags, mode) => {
      if (isTemporary(file)) write(temporary, content);
      return open(file, flags, mode);
    }) as typeof fs.openSync);
    let run: { code: number; err: string[] };
    try {
      run = mainInProcess(providers);
    } finally {
      spy.mockRestore();
    }
    expect(run).toEqual({
      code: 1,
      err: [
        `providers:lock: ${temporary}: the lock's temporary file already exists (EEXIST), so another lock run in this directory has not finished and no lock was written; once no lock run is writing the directory, remove the file and run the command again.`,
        "providers:lock wrote nothing",
      ],
    });
    expect(fs.readFileSync(temporary, "utf8")).toBe(content);
  });

  test("any other error writing the lock is raised, and the temporary file is removed first", () => {
    // Not an operator's input: a full disk at the open, at the write and at the rename. Each is raised as it came,
    // with no sentence, and no failure after the open leaves the temporary file in the directory.
    const providers = freshProviders();
    writeArtifact(providers, FOO);
    const before = fs.readdirSync(providers).sort();
    const open = fs.openSync;
    const write = fs.writeFileSync;
    const planted: [string, () => { mockRestore(): void }][] = [
      [
        "open",
        () =>
          spyOn(fs, "openSync").mockImplementation(((file, flags, mode) => {
            if (isTemporary(file)) throw systemError("ENOSPC", "open");
            return open(file, flags, mode);
          }) as typeof fs.openSync),
      ],
      [
        "write",
        () =>
          spyOn(fs, "writeFileSync").mockImplementation(((file, data, options) => {
            if (typeof file === "number") throw systemError("ENOSPC", "write");
            return write(file, data, options);
          }) as typeof fs.writeFileSync),
      ],
      [
        "rename",
        () =>
          spyOn(fs, "renameSync").mockImplementation(() => {
            throw systemError("ENOSPC", "rename");
          }),
      ],
    ];
    for (const [syscall, plant] of planted) {
      const spy = plant();
      const error = spyOn(console, "error").mockImplementation(() => {});
      let raised: unknown = null;
      let printed: unknown[][] = [];
      try {
        main(["--dir", providers]);
      } catch (caught) {
        raised = caught;
      } finally {
        // Copied before the restore: Bun's mockRestore clears the recorded calls.
        printed = [...error.mock.calls];
        spy.mockRestore();
        error.mockRestore();
      }
      expect([syscall, (raised as NodeJS.ErrnoException | null)?.code, printed]).toEqual([syscall, "ENOSPC", []]);
      expect([syscall, fs.readdirSync(providers).sort()]).toEqual([syscall, before]);
    }
  });
});
