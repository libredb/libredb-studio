#!/usr/bin/env bun
/**
 * The switch classifier (#2778): the first number of the five-number measure of an engine's switch into its provider
 * package, the core files the switch's pull request edited by hand. One committed definition, so every switch's number
 * is read the same way.
 *
 * Run: bun scripts/switch-files.ts [--json] <commit sha>
 * It reads `git show --format= --name-status -M <sha>` of a squash merge (a commit with exactly one parent; any other
 * is refused) and prints the number on its first line, then each counted class as `<class> <count>` followed by its
 * paths, each indented by two spaces, then the line `set apart` and each set-apart class the same way. `--json` prints
 * one object, `{ commit, number, counted: { <class>: [paths] }, setApart: { <class>: [paths] } }`, for the switch
 * record.
 * A usage it does not read exits 2; a refusal exits 1 with its message.
 *
 * The classification is a pure function over the name-status text (`classifySwitch`). Each line is `<status>\t<path>`
 * with a status of A, M or D, or `R<score>\t<old path>\t<new path>`; any other status or shape, and a path git quoted
 * (core.quotePath quotes unusual paths), is refused by name rather than guessed. A line is classified by its path, a
 * rename's by its new path, and the first rule that matches wins:
 * 1. set apart, `deleted`: status D;
 * 2. set apart, `renamed into an engine package` (status R) or `engine package` (A or M): under
 *    `packages/provider-<id>/` for a directory that is not a `NON_ENGINE_PACKAGES` entry;
 * 3. set apart, `generated module`: a base name holding `.generated.`;
 * 4. set apart, `lockfile`: a base name `bun.lock` or `package-lock.json`;
 * 5. set apart, `generated test output`: a `GENERATED_TEST_OUTPUTS` entry matches it, each a test output a command
 *    writes (the ratchet baseline, the golden files `UPDATE_GOLDEN=1` writes, and the JSON goldens a `bun <module>.ts
 *    [arguments] > <file>.json` line regenerates); `tests/unit/scripts/switch-files.test.ts` holds both directions
 *    against the tracked files, every written golden listed and every entry matching a tracked file
 *    (`staleGeneratedTestOutputs`);
 * 6. counted, `floor`: the per-package floor, `FLOOR_FILES`;
 * 7. counted, `tests`: under `tests/`, `e2e/`, `vscode-extension/test/` or a package's `tests/`;
 * 8. counted, `documents`: a `.md` file;
 * 9. counted, `source`: a file of the ratchet's code extensions (`CODE_FILE`);
 * 10. counted, `other`: anything else, such as a workflow, a shell script, a JSON or a CSS file.
 * The number is the count of the counted classes.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { BASELINE_FILE, CODE_FILE, NON_ENGINE_PACKAGES } from "./isolation-ratchet";

const USAGE = "Usage: bun scripts/switch-files.ts [--json] <commit sha>";
const SHA = /^[0-9a-f]{7,40}$/;
const REPO_ROOT = path.resolve(import.meta.dir, "..");

/** The classes a switch's files are set apart in, in the order the rules try them. */
export const SET_APART_CLASSES = [
  "deleted",
  "renamed into an engine package",
  "engine package",
  "generated module",
  "lockfile",
  "generated test output",
] as const;

/** The classes a switch's hand-edited files are counted in, in the order the rules try them. */
export const COUNTED_CLASSES = ["floor", "tests", "documents", "source", "other"] as const;

type SetApartClass = (typeof SET_APART_CLASSES)[number];
type CountedClass = (typeof COUNTED_CLASSES)[number];

/**
 * A test output a command writes, never edited by hand: `path` is an exact file, or `<directory>/*<ext>` for every file
 * directly in that directory ending in `<ext>`; `writer` is the command that writes it.
 */
interface GeneratedTestOutput {
  readonly path: string;
  readonly writer: string;
}

/** Every committed test output a command writes. */
export const GENERATED_TEST_OUTPUTS: readonly GeneratedTestOutput[] = [
  { path: BASELINE_FILE, writer: "bun run isolation:baseline" },
  ...[
    "connection-form/golden.test.tsx",
    "connection-string/golden.test.ts",
    "execution-ui/golden.test.tsx",
    "migration-ddl/golden.test.ts",
    "sql-grammar/golden.test.ts",
    "sql-writing/golden.test.ts",
  ].map((test) => ({
    path: `tests/unit/db/${path.posix.dirname(test)}/golden/*.txt`,
    writer: `UPDATE_GOLDEN=1 bun tests/run-tests.ts tests/unit/db/${test}`,
  })),
  ...[
    "tests/fixtures/agent/posture/golden-posture",
    "tests/fixtures/dialect-registry/golden-dialect-outputs",
    "tests/fixtures/agent/language-surface/golden-language-agent-surface",
    "tests/fixtures/query-generators/generator-corpus",
    "tests/fixtures/agent/no-family-surface/golden-no-family-agent-surface",
    "tests/fixtures/agent/sql-surface/golden-sql-agent-surface",
    "tests/fixtures/agent/engine-dialect/golden-engine-dialect",
  ].map((module) => ({ path: `${module}.json`, writer: `bun ${module}.ts > ${module}.json` })),
  {
    path: "tests/unit/db/libsql/golden-agent-dialect.json",
    writer:
      "bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts libsql > tests/unit/db/libsql/golden-agent-dialect.json",
  },
];

/** The per-package floor: the files every package switch edits to ship one more bundled provider. */
const FLOOR_FILES: ReadonlySet<string> = new Set([
  "Dockerfile",
  "Dockerfile.alpine",
  "Dockerfile.alpine-slim",
  "distribution/bundled-providers.json",
  "package.json",
]);

const LOCKFILES: ReadonlySet<string> = new Set(["bun.lock", "package-lock.json"]);
const TEST_ROOTS = ["tests/", "e2e/", "vscode-extension/test/"];
const PACKAGE_TESTS = /^packages\/[^/]+\/tests\//;
const ENGINE_PACKAGE = /^packages\/(provider-[^/]+)\//;
const STATUS = /^(?:[AMD]|R\d+)$/;

/** A switch's files: the number, and every path by class, each class in list order. */
interface SwitchFiles {
  readonly number: number;
  readonly counted: Readonly<Record<CountedClass, readonly string[]>>;
  readonly setApart: Readonly<Record<SetApartClass, readonly string[]>>;
}

function baseName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}

/** Whether the `GENERATED_TEST_OUTPUTS` entry path `pattern` matches `file`. */
function matchesOutput(pattern: string, file: string): boolean {
  const star = pattern.indexOf("/*");
  if (star === -1) return file === pattern;
  const directory = pattern.slice(0, star + 1);
  const ending = pattern.slice(star + 2);
  const rest = file.slice(directory.length);
  return file.startsWith(directory) && !rest.includes("/") && rest.endsWith(ending);
}

/** Whether a `GENERATED_TEST_OUTPUTS` entry matches `file`. */
function isGeneratedTestOutput(file: string): boolean {
  return GENERATED_TEST_OUTPUTS.some(({ path: pattern }) => matchesOutput(pattern, file));
}

/**
 * Each `GENERATED_TEST_OUTPUTS` entry that matches none of `files` (the tracked files), named: a stale entry would set
 * apart a later hand-written file at its path instead of counting it.
 */
export function staleGeneratedTestOutputs(files: readonly string[]): string[] {
  return GENERATED_TEST_OUTPUTS.filter(({ path: pattern }) => !files.some((file) => matchesOutput(pattern, file))).map(
    ({ path: pattern }) => `GENERATED_TEST_OUTPUTS: ${pattern} matches no tracked file`,
  );
}

/** The class of one line's path, by the first rule that matches. */
function classify(status: string, file: string): SetApartClass | CountedClass {
  if (status === "D") return "deleted";
  const engineDirectory = ENGINE_PACKAGE.exec(file)?.[1];
  if (engineDirectory !== undefined && !NON_ENGINE_PACKAGES.some(({ directory }) => directory === engineDirectory)) {
    return status.startsWith("R") ? "renamed into an engine package" : "engine package";
  }
  const base = baseName(file);
  if (base.includes(".generated.")) return "generated module";
  if (LOCKFILES.has(base)) return "lockfile";
  if (isGeneratedTestOutput(file)) return "generated test output";
  if (FLOOR_FILES.has(file)) return "floor";
  if (TEST_ROOTS.some((root) => file.startsWith(root)) || PACKAGE_TESTS.test(file)) return "tests";
  if (file.endsWith(".md")) return "documents";
  if (CODE_FILE.test(file)) return "source";
  return "other";
}

/** Classifies a `git show --format= --name-status -M` list, refusing by name a line it does not read. */
export function classifySwitch(nameStatus: string): SwitchFiles {
  if (nameStatus === "") throw new Error("switch-files: the name-status list is empty");
  const lines = nameStatus.endsWith("\n") ? nameStatus.slice(0, -1).split("\n") : nameStatus.split("\n");
  const counted = Object.fromEntries(COUNTED_CLASSES.map((name) => [name, [] as string[]])) as Record<
    CountedClass,
    string[]
  >;
  const setApart = Object.fromEntries(SET_APART_CLASSES.map((name) => [name, [] as string[]])) as Record<
    SetApartClass,
    string[]
  >;
  lines.forEach((line, index) => {
    const refuse = (problem: string): never => {
      throw new Error(`switch-files: line ${index + 1} "${line}" ${problem}`);
    };
    const shape = () => refuse("is not <status>\\t<path>, nor R<score>\\t<old path>\\t<new path>");
    const parts = line.split("\t");
    const status = parts[0] as string;
    if (parts.length < 2) shape();
    if (!STATUS.test(status)) refuse(`has the status ${status}, which is none of A, M, D or R<score>`);
    if (parts.length !== (status.startsWith("R") ? 3 : 2) || parts.some((part) => part === "")) shape();
    if (parts.slice(1).some((part) => part.startsWith('"'))) {
      refuse("holds a path git quoted, which the classifier does not read");
    }
    const file = parts.at(-1) as string;
    const found = classify(status, file);
    if ((COUNTED_CLASSES as readonly string[]).includes(found)) counted[found as CountedClass].push(file);
    else setApart[found as SetApartClass].push(file);
  });
  const number = COUNTED_CLASSES.reduce((sum, name) => sum + counted[name].length, 0);
  return { number, counted, setApart };
}

/** What the command line touches, so a test drives it in process. */
export interface Io {
  /** `git rev-list --parents -n 1 <sha>`: the commit followed by its parents. */
  readonly parents: (sha: string) => string;
  /** `git show --format= --name-status -M <sha>`. */
  readonly nameStatus: (sha: string) => string;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** The repository at `root`, read through git, never through a shell. */
function realIo(root: string): Io {
  const git = (args: readonly string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    parents: (sha) => git(["rev-list", "--parents", "-n", "1", sha]),
    nameStatus: (sha) => git(["show", "--format=", "--name-status", "-M", sha]),
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  };
}

/** The command line; returns the exit code. */
export function main(argv: readonly string[], io: Io): number {
  const json = argv.length === 2 && argv[0] === "--json";
  const sha = json ? argv[1] : argv.length === 1 ? argv[0] : undefined;
  if (sha === undefined || !SHA.test(sha)) {
    io.error(USAGE);
    return 2;
  }
  const parents = io.parents(sha).trim().split(/\s+/).length - 1;
  if (parents !== 1) {
    io.error(`switch-files: ${sha} has ${parents} parents; the classifier reads a squash merge, which has one`);
    return 1;
  }
  let classified: SwitchFiles;
  try {
    classified = classifySwitch(io.nameStatus(sha));
  } catch (error) {
    io.error((error as Error).message);
    return 1;
  }
  if (json) {
    io.log(
      JSON.stringify({
        commit: sha,
        number: classified.number,
        counted: classified.counted,
        setApart: classified.setApart,
      }),
    );
    return 0;
  }
  io.log(String(classified.number));
  const print = (name: string, files: readonly string[]) => {
    io.log(`${name} ${files.length}`);
    for (const file of files) io.log(`  ${file}`);
  };
  for (const name of COUNTED_CLASSES) print(name, classified.counted[name]);
  io.log("set apart");
  for (const name of SET_APART_CLASSES) print(name, classified.setApart[name]);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), realIo(REPO_ROOT));
}
