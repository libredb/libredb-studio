/**
 * The build output check (scripts/check-build-output.ts): no file under a standalone build's `.next` or traced
 * `node_modules` equals a file of a provider package's source or of a driver it declares, or holds the package's name;
 * an empty file, an empty ES module or an empty CommonJS module is never compared;
 * a driver a core module still imports is excepted only by a closed list naming its importer; and no file under its
 * `.next/static`, the browser's chunks, holds a server-only marker: an engine's grant row, either
 * admission schema's `$id`, or a sentence of a member of an engine's agent part only the server reads. A grant row is
 * found by the longest run of its strings that holds no character a writer may escape, so it is found inside the
 * single-quoted `JSON.parse('...')` text Turbopack writes a JSON module as in a client chunk, its apostrophes escaped.
 *
 * The planted package states one engine, `alpha`, with a grant and an agent part whose sentences are neutral; the
 * markers of the repository's own packages are read only by the test that holds them to the committed data.
 *
 * A planted repository holds its provider package where the bundled install puts one, under
 * `distribution/bundled/node_modules/`, named by a planted bundled list (tests/helpers/planted-bundled-list.ts). Every
 * planted root and standalone lives under the system's temporary directory, never under the repository. Every
 * planted link is a directory junction, which Windows creates without a privilege and POSIX treats as a symbolic link,
 * so each link case runs on all three platforms (a dangling one is planted by removing its target after the link is
 * made); no file mode is asserted, and a child's lines are split on `\r?\n`, since a Windows child ends them with CRLF.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import grantRegisterSchema from "@/lib/grant-register/register.schema.json";
import manifestSchema from "@libredb/provider-sdk/manifest.schema.json";
import { parse as parseYaml } from "yaml";
import * as check from "../../../scripts/check-build-output";
import { BUNDLED_LOCKFILE, bundledPackages } from "../../../scripts/bundled-set.mjs";
import { installedDirectory, plantedBundledList } from "../../helpers/planted-bundled-list";
import { testIf } from "../../helpers/posix-tools";
import { assertOwnExit } from "../../helpers/spawn-outcome";

const ROOT = path.resolve(import.meta.dir, "../../..");
const SCRIPT = path.join(ROOT, "scripts", "check-build-output.ts");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "out-of-tree-provider");
const PACKAGE_NAME = "@libredb/provider-alpha";
/** The planted package's directory in a planted repository: where the bundled install puts it. */
const PACKAGE_DIRECTORY = installedDirectory(PACKAGE_NAME);
const SOURCE_TEXT = 'export const source = "the alpha package\'s own source";\n';
const DRIVER_TEXT = 'exports.driver = "the alpha driver";\n';
const BETA_TEXT = 'exports.driver = "the beta driver";\n';
const CLIENT_TEXT = "self.app = 1;\n";

/** The planted engine's grant, in a manifest's row form; its reason holds an apostrophe, as most committed ones do. */
const ALPHA_GRANTS = {
  grants: { writeReach: "guarded", statementRead: true, maskingExemptColumns: null },
  reasons: { writeReach: "the alpha store's writes go only through its own guarded call" },
};

/**
 * One sentence of each server-only member of the planted engine's agent part. The advice holds an apostrophe and the
 * text it is written in holds double quotes, so a chunk carries each escaped: the marker is the longest run between
 * such characters.
 */
const SENTENCES = {
  request: "The alpha request form refuses a command longer than the store allows.",
  mcp: "Run one read of the alpha store through its own MCP tool, one line at a time.",
  advice: "Advise a read of the alpha store's buckets that names the bucket it reads first.",
  grounding: "Ground every alpha plan in the buckets the store listed before it ran.",
  writtenIn: 'the alpha command this editor runs, one "read" per line and never a write',
};

/** Words of the planted engine's agent part the browser holds: its posture, its card and its confirmation. */
const BROWSER_WORDS = {
  posture: "Agent mode reads the alpha store, through its own read only call",
  caveat: "Not applied: nothing here changes the alpha store.",
};
const ALPHA_CONFIRMATION = { operations: ["put", "del"], reader: "package-function", function: "alphaConfirmation" };

/** The planted engine, `alpha`: its grant, and an agent part with server-only and browser members. */
const ALPHA_ENGINE = {
  id: "alpha",
  grants: ALPHA_GRANTS,
  statementLanguageData: {
    name: "alphaql",
    confirmation: ALPHA_CONFIRMATION,
    agent: {
      request: { kind: "text", refusals: { empty: { code: "empty", sentence: SENTENCES.request } } },
      mcp: { tool: "run_alpha_read", text: { description: [SENTENCES.mcp] } },
      text: {
        advice: SENTENCES.advice,
        grounding: { lines: [SENTENCES.grounding] },
        writtenIn: SENTENCES.writtenIn,
        posture: { title: BROWSER_WORDS.posture },
      },
      card: { timeline: { caveat: BROWSER_WORDS.caveat } },
    },
  },
};

/** A provider manifest stating `engines`. */
const manifestText = (engines: readonly unknown[]): string =>
  `${JSON.stringify({ runtime: { entry: "dist/index.mjs" }, engines })}\n`;
const EMPTY_MANIFEST = manifestText([]);

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), "libredb-check-build-output-")));
let counter = 0;

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** Writes `files` (relative path to text) under a new directory of the scratch root, and answers that directory. */
function planted(label: string, files: Readonly<Record<string, string>>): string {
  counter += 1;
  const directory = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(directory, ...relative.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return directory;
}

/** Writes `text` at `relative` under `directory`, creating its parents. */
function writeFile(directory: string, relative: string, text: string): void {
  const file = path.join(directory, ...relative.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * Plants a directory junction at `relative` under `directory` to `target`, kept as written (relative to the link's own
 * directory on POSIX, made absolute by Windows), and answers the link's path.
 */
function plantLink(directory: string, relative: string, target: string): string {
  const link = path.join(directory, ...relative.split("/"));
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, "junction");
  return link;
}

/**
 * A repository root whose bundled list names @libredb/provider-alpha, installed at `PACKAGE_DIRECTORY` (its package.json
 * declaring alpha-driver, and beta-driver too when asked; its manifest; its source; an empty file; a file in its own
 * node_modules), and alpha-driver and beta-driver in the root's node_modules, alpha-driver with a nested node_modules of
 * its own; plus `extra` files.
 */
function repository(
  options: { beta?: boolean; engines?: readonly unknown[]; extra?: Readonly<Record<string, string>> } = {},
): string {
  const dependencies: Record<string, string> = { "alpha-driver": "1.0.0" };
  if (options.beta === true) dependencies["beta-driver"] = "1.0.0";
  return planted("repository", {
    "package.json": `${JSON.stringify({ name: "planted-studio", private: true })}\n`,
    ...plantedBundledList([PACKAGE_NAME]),
    [`${PACKAGE_DIRECTORY}/package.json`]: `${JSON.stringify({ name: PACKAGE_NAME, version: "1.0.0", dependencies })}\n`,
    [`${PACKAGE_DIRECTORY}/libredb-provider.json`]: manifestText(options.engines ?? []),
    [`${PACKAGE_DIRECTORY}/src/index.ts`]: SOURCE_TEXT,
    [`${PACKAGE_DIRECTORY}/src/empty.ts`]: "",
    [`${PACKAGE_DIRECTORY}/node_modules/local-tool/index.js`]: "the package's own install\n",
    "node_modules/alpha-driver/package.json": `${JSON.stringify({ name: "alpha-driver", version: "1.0.0" })}\n`,
    "node_modules/alpha-driver/index.js": DRIVER_TEXT,
    "node_modules/alpha-driver/node_modules/nested-dep/index.js": "the driver's own dependency\n",
    "node_modules/beta-driver/package.json": `${JSON.stringify({ name: "beta-driver", version: "1.0.0" })}\n`,
    "node_modules/beta-driver/index.js": BETA_TEXT,
    ...options.extra,
  });
}

/** A standalone holding `.next`, `.next/static` and `node_modules` with a clean file each, plus `files`. */
function standalone(files: Readonly<Record<string, string>> = {}): string {
  return planted("standalone", {
    ".next/server/chunks/core.js": "export const core = 1;\n",
    ".next/static/chunks/app.js": CLIENT_TEXT,
    "node_modules/clean-dep/index.js": "module.exports = {};\n",
    ...files,
  });
}

/**
 * The pass line of the client chunk rule over `payload`: `files` files read, the 2 schema `$id`s, `grants` grant rows
 * and `sentences` agent sentences.
 */
const clientLine = (payload: string, files: number, grants: number, sentences: number): string =>
  `client chunks: none of ${files} files under ${path.join(payload, ".next", "static")} holds one of ${grants + 2 + sentences} server-only markers (${grants} grant rows, 2 schema $ids, ${sentences} agent sentences)`;

/** The failure line of the client chunk rule for `file` under `payload` holding the marker `label` names. */
const leakLine = (payload: string, file: string, label: string): string =>
  `${path.join(payload, ...file.split("/"))} is a client chunk and holds ${label}, which only the server reads`;

/** Runs the check over `repositoryRoot` and `standaloneDirectory`. */
function run(
  repositoryRoot: string,
  standaloneDirectory: string,
  options: {
    packageDirectories?: string[];
    exceptions?: readonly check.CoreImportedDriver[];
    chunkSize?: number;
    host?: check.Host;
  } = {},
): Promise<check.CheckResult> {
  return check.checkBuildOutput({
    repositoryRoot,
    standalone: standaloneDirectory,
    packageDirectories: options.packageDirectories ?? [],
    exceptions: options.exceptions ?? [],
    chunkSize: options.chunkSize,
    host: options.host ?? HOST,
  });
}

/** The host every case's check runs as, whatever machine runs the test. */
const HOST: check.Host = { os: "linux", cpu: "x64", libc: "glibc" };

/** A bun.lock text whose packages are `entries`, each `[<name>@1.0.0, "", <targets>, <integrity>]`, under its key. */
function lockText(entries: Readonly<Record<string, Readonly<Record<string, unknown>>>>): string {
  const packages = Object.fromEntries(
    Object.entries(entries).map(([key, targets]) => [
      key,
      [`${key.split("/").at(-1)}@1.0.0`, "", targets, "sha512-planted"],
    ]),
  );
  return `${JSON.stringify({ lockfileVersion: 2, workspaces: {}, packages }, null, 2)}\n`;
}

/** The version of `driver` that the package.json in `directory` pins under one of its driver fields, or null. */
const pinned = (directory: string, driver: string): string | null => {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8")) as Record<
    string,
    Readonly<Record<string, string>> | undefined
  >;
  for (const field of check.DRIVER_FIELDS) {
    const version = manifest[field]?.[driver];
    if (version !== undefined) return version;
  }
  return null;
};

describe("the build output check", () => {
  test("a payload holding a file of a provider package or its driver fails by file", async () => {
    const root = repository();
    const clean = await run(root, standalone());
    expect(clean.problems).toEqual([]);

    const copied = standalone({ ".next/server/app/page.js": SOURCE_TEXT });
    expect((await run(root, copied)).problems).toEqual([
      `${path.join(copied, ".next", "server", "app", "page.js")} equals ${PACKAGE_NAME}'s src/index.ts`,
    ]);

    const traced = standalone({ "node_modules/alpha-driver/index.js": DRIVER_TEXT });
    expect((await run(root, traced)).problems).toEqual([
      `${path.join(traced, "node_modules", "alpha-driver", "index.js")} equals alpha-driver index.js, a driver ${PACKAGE_NAME} declares`,
    ]);

    // An empty file equals every empty file and identifies nothing; a file of the package's own node_modules or of the
    // driver's nested node_modules is no part of what the package declares.
    const unrelated = standalone({
      ".next/empty.js": "",
      "node_modules/local-tool/index.js": "the package's own install\n",
      "node_modules/nested-dep/index.js": "the driver's own dependency\n",
    });
    expect((await run(root, unrelated)).problems).toEqual([]);
  });

  test("a file that is an empty ES module, as tsc emits for a module of types only, identifies nothing and is not compared, like an empty file", async () => {
    const root = repository({
      extra: {
        [`${PACKAGE_DIRECTORY}/src/types.js`]: "export {};\n",
        "node_modules/alpha-driver/types.d.ts": "export {};\r\n",
      },
    });
    const payload = standalone({
      "node_modules/other-package/lib/types.d.ts": "export {};\n",
      ".next/server/types.js": "export {};",
    });
    expect((await run(root, payload)).problems).toEqual([]);

    // A module that holds anything besides is compared.
    const typed = repository({
      extra: { [`${PACKAGE_DIRECTORY}/src/types.js`]: "export {};\nexport const typed = 1;\n" },
    });
    const copied = standalone({ ".next/server/typed.js": "export {};\nexport const typed = 1;\n" });
    expect((await run(typed, copied)).problems).toEqual([
      `${path.join(copied, ".next", "server", "typed.js")} equals ${PACKAGE_NAME}'s src/types.js`,
    ]);
  });

  test("a file that is an empty CommonJS module, as tsc emits for a module of types only, identifies nothing and is not compared, like an empty ES module", async () => {
    const empty = '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\n';
    const root = repository({
      extra: {
        [`${PACKAGE_DIRECTORY}/src/types.js`]: empty,
        "node_modules/alpha-driver/built/types.js": empty.replaceAll("\n", "\r\n"),
      },
    });
    const payload = standalone({
      "node_modules/other-package/lib/types.js": empty,
      ".next/server/types.js": empty.trimEnd(),
    });
    expect((await run(root, payload)).problems).toEqual([]);

    // A module that holds anything besides is compared.
    const exported = `${empty}exports.typed = 1;\n`;
    const typed = repository({ extra: { [`${PACKAGE_DIRECTORY}/src/types.js`]: exported } });
    const copied = standalone({ ".next/server/typed.js": exported });
    expect((await run(typed, copied)).problems).toEqual([
      `${path.join(copied, ".next", "server", "typed.js")} equals ${PACKAGE_NAME}'s src/types.js`,
    ]);
  });

  test("a driver a core module still imports is excepted only by its listed importer", async () => {
    const importer = "src/lib/uses-alpha.ts";
    const root = repository({
      beta: true,
      extra: {
        [importer]: 'import { driver } from "alpha-driver/sub";\nexport default driver;\n',
        "src/lib/other.ts": 'import { other } from "gamma";\nexport default other;\n',
        "tests/uses-alpha.ts": 'import { driver } from "alpha-driver";\nexport default driver;\n',
      },
    });
    const payload = standalone({ "node_modules/alpha-driver/index.js": DRIVER_TEXT });
    const copy = `${path.join(payload, "node_modules", "alpha-driver", "index.js")} equals alpha-driver index.js, a driver ${PACKAGE_NAME} declares`;

    expect((await run(root, payload)).problems).toEqual([copy]);
    const excepted = await run(root, payload, { exceptions: [{ driver: "alpha-driver", importer }] });
    expect(excepted.problems).toEqual([]);
    expect(excepted.lines).toContain(`${PACKAGE_NAME}: alpha-driver not compared, since ${importer} imports it`);

    // A stale or misplaced entry is refused naming it, and nothing is compared.
    for (const [entry, why] of [
      [{ driver: "alpha-driver", importer: "src/lib/other.ts" }, "imports no module of alpha-driver"],
      [{ driver: "alpha-driver", importer: "src/lib/missing.ts" }, "does not exist"],
      [
        { driver: "alpha-driver", importer: "tests/uses-alpha.ts" },
        "is not under src/, bin/, scripts/ or vscode-extension/src/",
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each entry's check starts its own compiler process, one at a time
      expect((await run(root, payload, { exceptions: [entry] })).problems).toEqual([
        `check-build-output: the exception for ${entry.driver} imported by ${entry.importer}: the importer ${why}`,
      ]);
    }

    // An entry whose driver no checked package declares excepts nothing, and is refused naming it.
    const unused = repository({
      extra: { "src/lib/uses-beta.ts": 'import { driver } from "beta-driver";\nexport default driver;\n' },
    });
    expect(
      (await run(unused, standalone(), { exceptions: [{ driver: "beta-driver", importer: "src/lib/uses-beta.ts" }] }))
        .problems,
    ).toEqual([
      "check-build-output: the exception for beta-driver imported by src/lib/uses-beta.ts: no checked package declares beta-driver",
    ]);

    // An entry for alpha-driver excepts no file of beta-driver.
    const both = standalone({
      "node_modules/alpha-driver/index.js": DRIVER_TEXT,
      "node_modules/beta-driver/index.js": BETA_TEXT,
    });
    expect((await run(root, both, { exceptions: [{ driver: "alpha-driver", importer }] })).problems).toEqual([
      `${path.join(both, "node_modules", "beta-driver", "index.js")} equals beta-driver index.js, a driver ${PACKAGE_NAME} declares`,
    ]);
  });

  // A file link needs a privilege on Windows, and a directory junction cannot stand for a file.
  testIf(
    process.platform === "win32" ? "a file link needs a privilege on Windows" : null,
    "an importer that is a symbolic link is refused as not existing, its target never read",
    async () => {
      const importer = "src/lib/uses-alpha.ts";
      const root = repository({
        extra: { [importer]: 'import { driver } from "alpha-driver";\nexport default driver;\n' },
      });
      fs.symlinkSync(path.join(root, ...importer.split("/")), path.join(root, "src", "lib", "linked.ts"));
      const entry = { driver: "alpha-driver", importer: "src/lib/linked.ts" };
      expect((await run(root, standalone(), { exceptions: [entry] })).problems).toEqual([
        "check-build-output: the exception for alpha-driver imported by src/lib/linked.ts: the importer does not exist",
      ]);
    },
  );

  test("a payload file holding a provider package's name fails by file, across a chunk boundary, and a clean payload passes naming each package and its counts", async () => {
    const root = repository();
    const across = standalone({ ".next/server/chunks/named.js": `${"a".repeat(6)}${PACKAGE_NAME}${"b".repeat(9)}` });
    expect((await run(root, across, { chunkSize: 4 })).problems).toEqual([
      `${path.join(across, ".next", "server", "chunks", "named.js")} holds ${PACKAGE_NAME}`,
    ]);

    const clean = standalone();
    const passed = await run(root, clean, { chunkSize: 4 });
    expect(passed.problems).toEqual([]);
    // Three payload files, one of them a client chunk; the package's source holds three files that are not empty
    // (package.json, the manifest and src/index.ts); alpha-driver holds two outside its nested node_modules. The planted
    // package states no engine, so the client chunk rule compares the two schema $ids only.
    expect(passed.lines).toEqual([
      `${PACKAGE_NAME}: none of 3 files under ${path.join(clean, ".next")} and node_modules equals one of its 3 source files or 2 files of its drivers (alpha-driver), or holds its name`,
      clientLine(clean, 1, 0, 0),
    ]);

    // The scan itself: a file is named by the label of the file it equals and by each needle it holds, every regular
    // file under a directory is read, and a scan of no file fails, since it would assert nothing.
    const files = check.regularFiles(across);
    expect(files.map((file) => path.relative(across, file).split(path.sep).join("/"))).toEqual([
      ".next/server/chunks/core.js",
      ".next/server/chunks/named.js",
      ".next/static/chunks/app.js",
      "node_modules/clean-dep/index.js",
    ]);
    const labelled = new Map([
      [new Bun.CryptoHasher("sha256").update("module.exports = {};\n").digest("hex"), "a label"],
    ]);
    expect(check.scanProblems(files, ["'quoted'", "core ="], labelled, 4)).toEqual([
      `${files[0]} holds core =`,
      `${files[3]} equals a label`,
    ]);
    expect(check.scanProblems([], [PACKAGE_NAME], new Map(), 4)).toEqual(["the build scan found no file to read"]);
  });

  test("a payload file naming a provider package is refused wherever it names it", async () => {
    // A grant row naming the package by its key is no exception: the payload names the package there too.
    const root = repository();
    const key = { name: PACKAGE_NAME, version: "1.0.0", digest: `sha256:${"a".repeat(64)}` };
    const registered = standalone({
      ".next/server/chunks/register.js": `JSON.parse('[{"package":${JSON.stringify(key)},"engine":"alpha"}]')`,
    });
    expect((await run(root, registered, { chunkSize: 4 })).problems).toEqual([
      `${path.join(registered, ".next", "server", "chunks", "register.js")} holds ${PACKAGE_NAME}`,
    ]);
  });

  test("the packages are every bundled package of the repository and each one named, each once, and none at all is refused", async () => {
    const root = repository();
    const named = planted("named", {
      "package.json": `${JSON.stringify({ name: "named-provider", version: "1.0.0" })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
      "src/index.ts": "export const named = 1;\n",
    });
    const payload = standalone();
    const result = await run(root, payload, {
      packageDirectories: [named, path.join(root, ...PACKAGE_DIRECTORY.split("/")), named],
    });
    expect(result.problems).toEqual([]);
    expect(result.lines.map((line) => line.split(":")[0])).toEqual([PACKAGE_NAME, "named-provider", "client chunks"]);
    expect(result.lines[1]).toContain("one of its 3 source files or 0 files of its drivers (none)");

    const empty = planted("empty-repository", { "package.json": "{}\n", ...plantedBundledList([]) });
    expect((await run(empty, payload)).problems).toEqual([
      "check-build-output: no provider package to compare: the bundled list names none and none was named",
    ]);
    // A bundled list naming a package the install does not hold is refused by the bundled set's sentence.
    const uninstalled = planted("uninstalled-repository", {
      "package.json": "{}\n",
      ...plantedBundledList([PACKAGE_NAME]),
    });
    expect((await run(uninstalled, payload, { packageDirectories: [named] })).problems).toEqual([
      `bundled-providers: ${path.join(uninstalled, ...PACKAGE_DIRECTORY.split("/"), "package.json")}: the installed package.json is missing, so the bundled install does not hold the listed package "${PACKAGE_NAME}"; run bun run bundled:install`,
    ]);
    expect((await run(empty, payload, { packageDirectories: [path.join(scratch, "absent")] })).problems).toEqual([
      `check-build-output: ${path.join(scratch, "absent")}: the package directory does not exist`,
    ]);
    const file = path.join(planted("not-a-directory", { "package.json": "{}\n" }), "package.json");
    expect((await run(empty, payload, { packageDirectories: [file] })).problems).toEqual([
      `check-build-output: ${file} is not a directory`,
    ]);
  });

  // Nine children run the check (six usage refusals, one pass over the repository's provider packages, two
  // refusals), about 0.1 s each: 0.85 s idle, 1.0 to 1.9 s beside an 8-job unit run, 5,031 ms in a local gate at load 28
  // and past 5,000 ms on CI (run 46327584015), so 60 s is about twelve times the slowest recorded run. Past it bun ends
  // the test and kills the running child, so the nine 30 s spawn limits never add up.
  test("the command line takes --standalone with absolute directories, and a standalone without .next or node_modules, a link in a package, an undeclared name or a driver not installed is refused by name", async () => {
    const spawn = (args: readonly string[]) => {
      const child = Bun.spawnSync([process.execPath, SCRIPT, ...args], {
        cwd: ROOT,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      });
      assertOwnExit(child, "check-build-output.ts");
      const split = (text: string) => text.split(/\r?\n/).filter((line) => line !== "");
      return { exitCode: child.exitCode, out: split(child.stdout.toString()), err: split(child.stderr.toString()) };
    };
    const usage =
      "Usage: bun scripts/check-build-output.ts --standalone <absolute directory> [<absolute package directory> ...]";
    const payload = standalone();
    const named = planted("cli-package", {
      "package.json": `${JSON.stringify({ name: "cli-provider", version: "1.0.0" })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
      "src/index.ts": "export const cli = 1;\n",
    });

    for (const args of [
      [],
      ["--standalone"],
      ["--standalone", "relative/standalone"],
      ["--standalone", payload, "relative/package"],
      ["--standalone", payload, "--bogus"],
      ["--other", payload],
    ]) {
      expect([args, spawn(args)]).toEqual([args, { exitCode: 2, out: [], err: [usage] }]);
    }
    const passed = spawn(["--standalone", payload, named]);
    expect(passed.exitCode).toBe(0);
    expect(passed.err).toEqual([]);
    // One line for each of the repository's bundled packages, which the command always checks, by name, then the
    // planted one; one line for each exception used, naming the package that declares the driver and the importer; and
    // the client chunk rule's line last, over the one client chunk and the markers of every checked package.
    const repositoryPackages = bundledPackages(ROOT).map(({ name, directory }) => ({ name, directory }));
    const clientLines = passed.out.filter((line) => line.startsWith("client chunks: "));
    expect(clientLines).toEqual([passed.out.at(-1) as string]);
    expect(clientLines[0]).toStartWith(
      `client chunks: none of 1 files under ${path.join(payload, ".next", "static")} holds one of `,
    );
    const exceptionLines = passed.out.filter((line) => line.includes(" not compared, since "));
    const counted = passed.out.filter((line) => !line.includes(" not compared, since ") && !clientLines.includes(line));
    expect(counted.map((line) => line.slice(0, line.indexOf(": ")))).toEqual([
      ...repositoryPackages.map((pkg) => pkg.name),
      "cli-provider",
    ]);
    expect(exceptionLines).toEqual(
      repositoryPackages.flatMap((pkg) =>
        check.CORE_IMPORTED_DRIVERS.filter((entry) => pinned(pkg.directory, entry.driver) !== null).map(
          (entry) => `${pkg.name}: ${entry.driver} not compared, since ${entry.importer} imports it`,
        ),
      ),
    );
    for (const line of counted.slice(0, -1)) {
      expect(line).toContain(
        `: none of 3 files under ${path.join(payload, ".next")} and node_modules equals one of its`,
      );
    }
    expect(counted.at(-1)).toBe(
      `cli-provider: none of 3 files under ${path.join(payload, ".next")} and node_modules equals one of its 3 source files or 0 files of its drivers (none), or holds its name`,
    );
    const copied = standalone({ ".next/copy.js": "export const cli = 1;\n" });
    expect(spawn(["--standalone", copied, named])).toEqual({
      exitCode: 1,
      out: [],
      err: [`${path.join(copied, ".next", "copy.js")} equals cli-provider's src/index.ts`],
    });

    const noNext = planted("no-next", { "node_modules/clean-dep/index.js": "module.exports = {};\n" });
    expect(spawn(["--standalone", noNext, named]).err).toEqual([
      `check-build-output: ${noNext} holds no .next directory`,
    ]);
    const noModules = planted("no-modules", { ".next/BUILD_ID": "x\n", ".next/static/chunks/app.js": CLIENT_TEXT });
    expect((await run(repository(), noModules)).problems).toEqual([
      `check-build-output: ${noModules} holds no node_modules directory`,
    ]);

    const linked = planted("linked", {
      "package.json": `${JSON.stringify({ name: "linked-provider", version: "1.0.0" })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
    });
    fs.symlinkSync(path.join(named, "src"), path.join(linked, "src"), "junction");
    expect((await run(repository(), payload, { packageDirectories: [linked] })).problems).toEqual([
      `check-build-output: ${path.join(linked, "src")} is a symbolic link or junction inside linked-provider's directory, so the check would not compare its target`,
    ]);

    const unnamed = planted("unnamed", { "package.json": `${JSON.stringify({ version: "1.0.0" })}\n` });
    expect((await run(repository(), payload, { packageDirectories: [unnamed] })).problems).toEqual([
      `check-build-output: ${path.join(unnamed, "package.json")} is not a JSON object with a package name`,
    ]);

    const missingDriver = planted("missing-driver", {
      "package.json": `${JSON.stringify({ name: "missing-driver-provider", dependencies: { "absent-driver": "1.0.0" } })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
    });
    expect((await run(repository(), payload, { packageDirectories: [missingDriver] })).problems).toEqual([
      `check-build-output: absent-driver, a driver missing-driver-provider declares, is not installed in any node_modules above ${missingDriver}`,
    ]);
    // An optional driver the install did not place because the bundled lock locks it for another platform, as another
    // target's binary, is on no disk a build here could trace: it is named as not installed, never compared. One the
    // lock locks for this host, or does not lock, is a failed install and is refused, and so is a driver both
    // optional and required.
    const locked = repository({
      extra: {
        [BUNDLED_LOCKFILE]: lockText({
          "absent-driver": { os: "darwin", cpu: "arm64" },
          "@libredb/provider-oracle/other-absent": { os: "linux", cpu: "x64", libc: "musl" },
          "not-windows": { os: "!linux" },
          "for-this-host": { os: ["darwin", "linux"], cpu: "x64" },
          everywhere: {},
        }),
      },
    });
    const optionalDriver = planted("optional-driver", {
      "package.json": `${JSON.stringify({ name: "optional-driver-provider", optionalDependencies: { "absent-driver": "1.0.0", "other-absent": "1.0.0", "not-windows": "1.0.0" } })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
    });
    const optional = await run(locked, payload, { packageDirectories: [optionalDriver] });
    expect(optional.problems).toEqual([]);
    expect(optional.lines).toContain(
      `optional-driver-provider: none of 3 files under ${path.join(payload, ".next")} and node_modules equals one of its 2 source files or 0 files of its drivers (none), or holds its name; its optional drivers absent-driver, not-windows, other-absent are locked for another os, cpu or libc and not installed, so not compared`,
    );
    const failedInstall = planted("failed-install", {
      "package.json": `${JSON.stringify({ name: "failed-install-provider", optionalDependencies: { "for-this-host": "1.0.0", everywhere: "1.0.0", unlocked: "1.0.0" } })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
    });
    const notLockedAway = (driver: string) =>
      `check-build-output: ${driver}, an optional driver failed-install-provider declares, is not installed in any node_modules above ${failedInstall}, and ${BUNDLED_LOCKFILE} does not lock it only for another os, cpu or libc than this host's (linux, x64, glibc)`;
    expect((await run(locked, payload, { packageDirectories: [failedInstall] })).problems).toEqual([
      notLockedAway("everywhere"),
      notLockedAway("for-this-host"),
      notLockedAway("unlocked"),
    ]);
    expect((await run(repository(), payload, { packageDirectories: [failedInstall] })).problems).toEqual([
      `check-build-output: ${BUNDLED_LOCKFILE} is not a JSONC object with a packages object, so no optional driver that is not installed can be read as locked for another host`,
    ]);
    const both = planted("both-driver", {
      "package.json": `${JSON.stringify({ name: "both-driver-provider", optionalDependencies: { "absent-driver": "1.0.0" }, peerDependencies: { "absent-driver": "1.0.0" } })}\n`,
      "libredb-provider.json": EMPTY_MANIFEST,
    });
    expect((await run(repository(), payload, { packageDirectories: [both] })).problems).toEqual([
      `check-build-output: absent-driver, a driver both-driver-provider declares, is not installed in any node_modules above ${both}`,
    ]);
  }, 60_000);

  test("a link in the payload whose target lies inside its .next and node_modules is accepted, its target still read where it lives", async () => {
    // The shapes mirror Turbopack's external aliases measured on Studio's payload: two unscoped, one scoped.
    const payload = standalone({
      "node_modules/gamma-driver/package.json": `${JSON.stringify({ name: "gamma-driver" })}\n`,
      "node_modules/gamma-driver/lib/client.js": "module.exports = 'gamma-driver';\n",
      "node_modules/delta-driver/lib/index.js": "module.exports = 'delta-driver';\n",
      "node_modules/@acme/epsilon-driver/lib/index.js": "module.exports = 'epsilon-driver';\n",
    });
    const aliases = [
      [".next/node_modules/gamma-driver-3a7c19e0b5d2f468", "../../node_modules/gamma-driver"],
      [".next/node_modules/delta-driver-9e41b07d2c5a8f13", "../../node_modules/delta-driver"],
      [".next/node_modules/@acme/epsilon-driver-c6d2e8a0f47b1359", "../../../node_modules/@acme/epsilon-driver"],
    ] as const;
    for (const [alias, target] of aliases) plantLink(payload, alias, target);

    const root = repository();
    const passed = await run(root, payload);
    expect(passed.problems).toEqual([]);
    // The three clean files and the four under the aliases' targets, each read once where it lives.
    expect(passed.lines[0]).toContain(`none of 7 files under ${path.join(payload, ".next")} and node_modules`);

    // An accepted link is no hole: a provider package's file under its target fails by the target's path.
    writeFile(payload, "node_modules/gamma-driver/lib/copied.js", SOURCE_TEXT);
    expect((await run(root, payload)).problems).toEqual([
      `${path.join(payload, "node_modules", "gamma-driver", "lib", "copied.js")} equals ${PACKAGE_NAME}'s src/index.ts`,
    ]);
  });

  test("a link in the payload whose target lies outside its .next and node_modules, or does not exist, is a problem naming the link and its target", async () => {
    const outside = planted("link-target", { "index.js": SOURCE_TEXT });
    const payload = standalone({ "public/logo.txt": "a public file\n", "node_modules/gone/index.js": "gone\n" });
    const away = plantLink(payload, ".next/node_modules/outside-0123456789abcdef", outside);
    const beside = plantLink(payload, ".next/public-link", "../public");
    const dangling = plantLink(payload, ".next/node_modules/gone-fedcba9876543210", "../../node_modules/gone");
    fs.rmSync(path.join(payload, "node_modules", "gone"), { recursive: true });
    const elsewhere = plantLink(payload, "node_modules/outside", outside);
    // A target reached through another link is judged by where it really is.
    const chained = plantLink(payload, ".next/chain", "../node_modules/outside");

    const leaves = (link: string, target: string) =>
      `check-build-output: ${link} is a symbolic link or junction in the standalone to ${target}, which lies outside its .next and node_modules, so the check would not read it`;
    expect((await run(repository(), payload)).problems).toEqual([
      leaves(chained, path.join(payload, "node_modules", "outside")),
      `check-build-output: ${dangling} is a symbolic link or junction in the standalone to ${path.join(payload, "node_modules", "gone")}, which does not exist`,
      leaves(away, outside),
      leaves(beside, path.join(payload, "public")),
      leaves(elsewhere, outside),
    ]);
  });

  test("a link in a declared driver's directory is accepted inside it, and is a problem naming the link and its target outside it, in its nested node_modules or dangling", async () => {
    const root = repository({ extra: { "node_modules/alpha-driver/lib/inner.js": "exports.inner = 1;\n" } });
    const driver = path.join(root, "node_modules", "alpha-driver");
    plantLink(driver, "alias", "./lib");
    const accepted = await run(root, standalone());
    expect(accepted.problems).toEqual([]);
    // package.json, index.js and lib/inner.js, read once where they live.
    expect(accepted.lines[0]).toContain("3 files of its drivers (alpha-driver)");

    const outside = planted("link-target", { "index.js": "exports.outside = 1;\n" });
    const away = plantLink(driver, "away", outside);
    const nested = plantLink(driver, "nested", "./node_modules/nested-dep");
    fs.mkdirSync(path.join(driver, "gone"));
    const dangling = plantLink(driver, "dangling", "./gone");
    fs.rmSync(path.join(driver, "gone"), { recursive: true });
    const prefix = (link: string) =>
      `check-build-output: ${link} is a symbolic link or junction inside alpha-driver's directory, a driver ${PACKAGE_NAME} declares, to`;
    const leaves = "which lies outside that directory or in its nested node_modules, so the check would not compare it";
    expect((await run(root, standalone())).problems).toEqual([
      `${prefix(away)} ${outside}, ${leaves}`,
      `${prefix(dangling)} ${path.join(driver, "gone")}, which does not exist`,
      `${prefix(nested)} ${path.join(driver, "node_modules", "nested-dep")}, ${leaves}`,
    ]);
  });

  test("regularFiles reads a link whose target lies inside the walked trees where it lives, and raises an error naming a link that leaves them or dangles", () => {
    const tree = planted("walked", { "a/one.js": "1\n", "b/two.js": "2\n" });
    plantLink(tree, "a/alias", "../b");
    const relative = (files: string[]) => files.map((file) => path.relative(tree, file).split(path.sep).join("/"));
    expect(relative(check.regularFiles(tree))).toEqual(["a/one.js", "b/two.js"]);
    // The trees a walk accepts are its own directory unless it names them: a link from a/ to b/ leaves a/ alone.
    const a = path.join(tree, "a");
    const b = path.join(tree, "b");
    expect(relative(check.regularFiles(a, { within: [a, b] }))).toEqual(["a/one.js"]);
    expect(() => check.regularFiles(a)).toThrow(
      `${path.join(a, "alias")} is a symbolic link or junction to ${b}, which lies outside ${a}, so the scan would not read it`,
    );
    fs.mkdirSync(path.join(tree, "gone"));
    plantLink(tree, "dangling", "./gone");
    fs.rmSync(path.join(tree, "gone"), { recursive: true });
    expect(() => check.regularFiles(tree)).toThrow(
      `${path.join(tree, "dangling")} is a symbolic link or junction to ${path.join(tree, "gone")}, which does not exist`,
    );
  });

  test("a package's drivers are its dependencies, optionalDependencies and peerDependencies, never its devDependencies", async () => {
    const declaringRoot = planted("declaring", {
      "node_modules/alpha-driver/package.json": `${JSON.stringify({ name: "alpha-driver", version: "1.0.0" })}\n`,
      "node_modules/alpha-driver/index.js": DRIVER_TEXT,
      "node_modules/beta-driver/package.json": `${JSON.stringify({ name: "beta-driver", version: "1.0.0" })}\n`,
      "node_modules/beta-driver/index.js": BETA_TEXT,
      "provider/package.json": `${JSON.stringify({
        name: "declaring-provider",
        peerDependencies: { "alpha-driver": "1.0.0" },
        devDependencies: { "beta-driver": "1.0.0" },
      })}\n`,
      "provider/libredb-provider.json": EMPTY_MANIFEST,
    });
    const payload = standalone({
      "node_modules/alpha-driver/index.js": DRIVER_TEXT,
      "node_modules/beta-driver/index.js": BETA_TEXT,
    });
    // The drivers are found from the named package's directory, in the node_modules above it.
    const result = await run(
      planted("bare-repository", { "package.json": "{}\n", ...plantedBundledList([]) }),
      payload,
      {
        packageDirectories: [path.join(declaringRoot, "provider")],
      },
    );
    expect(result.problems).toEqual([
      `${path.join(payload, "node_modules", "alpha-driver", "index.js")} equals alpha-driver index.js, a driver declaring-provider declares`,
    ]);
  });

  test("with no core importer of a declared driver the exception list is empty, and an entry is refused as stale", async () => {
    // The repository bundles provider packages, and core imports none of their drivers, so no importer is listed.
    expect(bundledPackages(ROOT).length).toBeGreaterThan(0);
    expect(check.CORE_IMPORTED_DRIVERS).toEqual([]);
    // A driver a bundled package declares, named for a core module that imports none of it, excepts nothing: the
    // check every run makes refuses it naming it.
    const declaring = bundledPackages(ROOT).filter(({ directory }) => pinned(directory, "oracledb") !== null);
    expect(declaring.length).toBeGreaterThan(0);
    expect(await check.exceptionProblem({ driver: "oracledb", importer: "src/lib/types.ts" }, ROOT)).toBe(
      "check-build-output: the exception for oracledb imported by src/lib/types.ts: the importer imports no module of oracledb",
    );
  });
});

describe("the client chunk rule", () => {
  const grantsLabel = `the grants ${PACKAGE_NAME} states for its engine alpha`;
  const sentenceLabel = (run: string, member: string) =>
    `the text "${run}" of ${PACKAGE_NAME}'s engine alpha, from statementLanguageData.agent.${member}`;

  test("a client chunk holding a register row fails by chunk and marker", async () => {
    const root = repository({ engines: [ALPHA_ENGINE] });
    // The row as each writer puts it in a chunk: its JSON text, and the single-quoted JSON.parse text a client chunk
    // of Turbopack holds, where every backslash and apostrophe of the JSON text is escaped.
    const json = JSON.stringify(ALPHA_GRANTS);
    const quoted = json.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    const payload = standalone({
      ".next/static/chunks/leak.js": `self.grants = ${json};\n`,
      ".next/static/chunks/parsed.js": `self.grants = JSON.parse('${quoted}');\n`,
    });
    expect((await run(root, payload, { chunkSize: 16 })).problems).toEqual([
      leakLine(payload, ".next/static/chunks/leak.js", grantsLabel),
      leakLine(payload, ".next/static/chunks/parsed.js", grantsLabel),
    ]);
  });

  test("a client chunk holding a server-only sentence fails", async () => {
    const root = repository({ engines: [ALPHA_ENGINE] });
    // Each sentence as a bundler writes it: JSON text, or a JavaScript string whose quotes are escaped.
    const payload = standalone({
      ".next/static/chunks/request.js": `self.r = ${JSON.stringify({ sentence: SENTENCES.request })};\n`,
      ".next/static/chunks/mcp.js": `self.m = "${SENTENCES.mcp}";\n`,
      ".next/static/chunks/advice.js": `self.a = '${SENTENCES.advice.replaceAll("'", "\\'")}';\n`,
      ".next/static/chunks/grounding.js": `self.g = [${JSON.stringify(SENTENCES.grounding)}];\n`,
      ".next/static/chunks/writtenIn.js": `self.w = JSON.parse(${JSON.stringify(JSON.stringify(SENTENCES.writtenIn))});\n`,
    });
    expect((await run(root, payload, { chunkSize: 16 })).problems).toEqual([
      leakLine(
        payload,
        ".next/static/chunks/advice.js",
        sentenceLabel("s buckets that names the bucket it reads first.", "text.advice"),
      ),
      leakLine(payload, ".next/static/chunks/grounding.js", sentenceLabel(SENTENCES.grounding, "text.grounding")),
      leakLine(payload, ".next/static/chunks/mcp.js", sentenceLabel(SENTENCES.mcp, "mcp")),
      leakLine(payload, ".next/static/chunks/request.js", sentenceLabel(SENTENCES.request, "request")),
      leakLine(
        payload,
        ".next/static/chunks/writtenIn.js",
        sentenceLabel("the alpha command this editor runs, one ", "text.writtenIn"),
      ),
    ]);
  });

  test("a client chunk holding the grant register schema's or the provider manifest schema's $id fails", async () => {
    const root = repository();
    const payload = standalone({
      ".next/static/chunks/register.js": `self.s = ${JSON.stringify({ $id: grantRegisterSchema.$id })};\n`,
      ".next/static/chunks/manifest.js": `self.s = ${JSON.stringify({ $id: manifestSchema.$id })};\n`,
    });
    expect((await run(root, payload)).problems).toEqual([
      leakLine(
        payload,
        ".next/static/chunks/manifest.js",
        `the $id of the provider manifest schema, ${manifestSchema.$id}`,
      ),
      leakLine(
        payload,
        ".next/static/chunks/register.js",
        `the $id of the grant register schema, ${grantRegisterSchema.$id}`,
      ),
    ]);
  });

  test("a chunk holding only browser-safe data passes", async () => {
    const root = repository({ engines: [ALPHA_ENGINE] });
    // The browser holds the confirmation, the posture and the card; a register's key names and short codes are its
    // vocabulary too. A server chunk holding the grants is not this rule's: the server reads them.
    const payload = standalone({
      ".next/static/chunks/safe.js": [
        `self.c = ${JSON.stringify(ALPHA_CONFIRMATION)};`,
        `self.p = ${JSON.stringify(BROWSER_WORDS.posture)};`,
        `self.k = ${JSON.stringify(BROWSER_WORDS.caveat)};`,
        'self.n = ["maskingExemptColumns", "connectionFieldClasses", "writeReach", "empty", "run_alpha_read"];',
        "",
      ].join("\n"),
      ".next/server/chunks/x.js": `export const grants = ${JSON.stringify(ALPHA_GRANTS)};\n`,
    });
    const passed = await run(root, payload);
    expect(passed.problems).toEqual([]);
    // One grant row; five sentences, one per server-only member of the planted agent part.
    expect(passed.lines.at(-1)).toBe(clientLine(payload, 2, 1, 5));
  });

  test("a standalone without .next/static, or a package whose manifest has no engines list, is refused by name", async () => {
    const root = repository();
    const bare = planted("no-static", {
      ".next/server/chunks/core.js": "export const core = 1;\n",
      "node_modules/clean-dep/index.js": "module.exports = {};\n",
    });
    expect((await run(root, bare)).problems).toEqual([`check-build-output: ${bare} holds no .next/static directory`]);

    const payload = standalone();
    const refusedManifest = async (manifest: string | null) => {
      const directory = planted("manifest", {
        "package.json": `${JSON.stringify({ name: "manifest-provider", version: "1.0.0" })}\n`,
        ...(manifest === null ? {} : { "libredb-provider.json": manifest }),
      });
      return {
        file: path.join(directory, "libredb-provider.json"),
        problems: (await run(root, payload, { packageDirectories: [directory] })).problems,
      };
    };
    const manifests = [null, "not json\n", '{ "runtime": {} }\n', '{ "engines": [{ "displayName": "x" }] }\n'];
    const refusals = await Promise.all(manifests.map(refusedManifest));
    for (const [at, { file, problems }] of refusals.entries()) {
      const manifest = manifests[at];
      expect([manifest, problems]).toEqual([
        manifest,
        [`check-build-output: ${file} is not a JSON object whose engines are objects each with a string id`],
      ]);
    }
    const grants = await refusedManifest(manifestText([{ id: "alpha", grants: "all" }]));
    expect(grants.problems).toEqual([
      `check-build-output: ${grants.file}: its engine alpha states a grants member that is not an object`,
    ]);
    // A grant row holding no string run long enough to be a marker could leak unseen, so it is refused.
    const short = await refusedManifest(manifestText([{ id: "alpha", grants: { grants: { statementRead: true } } }]));
    expect(short.problems).toEqual([
      `check-build-output: ${short.file}: its engine alpha states grants holding no string with a run of 32 bytes free of escapable characters, so no client chunk could be searched for them`,
    ]);
    const SHAPE =
      "states a statementLanguageData member that is not an object, or a statementLanguageData.agent member that is neither an object nor null";
    const agent = await refusedManifest(manifestText([{ id: "alpha", statementLanguageData: { agent: "none" } }]));
    expect(agent.problems).toEqual([`check-build-output: ${agent.file}: its engine alpha ${SHAPE}`]);
    // A statement language stated as null is no object: an engine with none leaves the member out (#3253).
    const nullLanguage = await refusedManifest(manifestText([{ id: "alpha", statementLanguageData: null }]));
    expect(nullLanguage.problems).toEqual([`check-build-output: ${nullLanguage.file}: its engine alpha ${SHAPE}`]);
    // A statement language left out, or a null agent part, states no sentence: the manifest schema allows both.
    const none = planted("manifest", {
      "package.json": `${JSON.stringify({ name: "manifest-provider", version: "1.0.0" })}\n`,
      "libredb-provider.json": manifestText([{ id: "alpha" }, { id: "beta", statementLanguageData: { agent: null } }]),
    });
    expect((await run(root, payload, { packageDirectories: [none] })).problems).toEqual([]);
  });

  test("the markers are read from the repository's committed data", () => {
    // Every server-only member yields a marker from the repository's own manifests, so a renamed member of the SDK
    // cannot leave the rule comparing nothing for it; and the $ids are the schemas' own.
    const markers = bundledPackages(ROOT).flatMap(({ name, directory }) => {
      const read = check.packageMarkers(directory, name);
      if (!("grants" in read)) throw new Error(read.join("\n"));
      return [...read.grants, ...read.sentences];
    });
    // One grant marker for each bundled engine that states grants.
    const granted = bundledPackages(ROOT).flatMap(({ manifestFile }) => {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { engines: { grants?: unknown }[] };
      return manifest.engines.filter((engine) => engine.grants !== undefined);
    });
    expect(granted.length).toBeGreaterThan(0);
    expect(markers.filter((marker) => marker.label.startsWith("the grants ")).length).toBe(granted.length);
    for (const member of check.SERVER_ONLY_AGENT_MEMBERS) {
      expect([
        member.path,
        markers.some((marker) => marker.label.endsWith(`, from statementLanguageData.agent.${member.path}`)),
      ]).toEqual([member.path, true]);
    }
    expect(check.SERVER_ONLY_AGENT_MEMBERS.map((member) => member.path)).toEqual([
      "request",
      "mcp",
      "text.advice",
      "text.grounding",
      "text.writtenIn",
    ]);
    expect(check.SCHEMA_ID_MARKERS.map((marker) => marker.text)).toEqual([grantRegisterSchema.$id, manifestSchema.$id]);
    for (const marker of markers) expect(Buffer.byteLength(marker.text, "utf8")).toBeGreaterThanOrEqual(32);
  });
});

describe("the Engine Smoke - Build Payload job", () => {
  test("the Engine Smoke - Build Payload job checks the extracted payload right after the payload build, naming the out-of-tree fixture", () => {
    const workflow = parseYaml(fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<
        string,
        { name?: string; "runs-on"?: string; "timeout-minutes"?: number; steps: { name?: string; run?: string }[] }
      >;
    };
    const job = workflow.jobs["engine-payload"];
    expect(job?.name).toBe("Engine Smoke - Build Payload");
    expect(job?.["runs-on"]).toBe("ubuntu-latest");
    expect(job?.["timeout-minutes"]).toBe(20);
    const names = (job?.steps ?? []).map((step) => step.name);
    const build = names.indexOf("Build standalone payload");
    expect(names.slice(build, build + 4)).toEqual([
      "Build standalone payload",
      "Extract the payload for the build output check",
      "Check that the payload holds no provider package's files",
      "Upload payload artifact",
    ]);
    const steps = job?.steps ?? [];
    expect(steps[build + 1]?.run?.trim().split("\n")).toEqual([
      'mkdir -p "$RUNNER_TEMP/standalone"',
      'tar -xzf dist-payload/libredb-studio-standalone-*.tar.gz -C "$RUNNER_TEMP/standalone" --strip-components=1',
    ]);
    expect(steps[build + 2]?.run?.trim()).toBe(
      'bun scripts/check-build-output.ts --standalone "$RUNNER_TEMP/standalone" "$GITHUB_WORKSPACE/tests/fixtures/out-of-tree-provider"',
    );
    expect(fs.existsSync(path.join(FIXTURE, "package.json"))).toBe(true);
  });
});
