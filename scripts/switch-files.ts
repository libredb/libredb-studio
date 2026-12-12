#!/usr/bin/env bun
/**
 * The switch classifier (#2778): the first number of the five-number measure of an engine's switch into its provider
 * package, the core files the switch's pull request edited by hand. One committed definition, so every switch's number
 * is read the same way.
 *
 * Run: bun scripts/switch-files.ts [--json] <commit sha>
 * It reads `git show --format= --name-status -M <sha>` of a squash merge (a commit with exactly one parent; any other
 * is refused), and for each modified or renamed line whose paths are both script files (`SCRIPT_KINDS`) the line's old
 * text, `git show <sha>^:<old path>`, and new text, `git show <sha>:<path>`, refusing by name a text it cannot read. It
 * prints the number on its first line, then each counted class as `<class> <count>` followed by its
 * paths, each indented by two spaces, then the line `set apart` and each set-apart class the same way. `--json` prints
 * one object, `{ commit, number, counted: { <class>: [paths] }, setApart: { <class>: [paths] } }`, for the switch
 * record.
 * A usage it does not read exits 2; a refusal exits 1 with its message.
 *
 * Whether a line changed only comments is a pure function over its two paths and two texts (`isCommentOnlyChange`): it
 * did when both paths are script files, the texts differ, and they give the same token sequence. The sequence is every
 * token of the file the TypeScript parser reads, each by its kind and text, with comments (JSDoc included) and
 * whitespace skipped and a leading shebang line kept. A string, template or regular expression literal is one token, so
 * a comment marker inside one is its text; JSX text is one token compared verbatim, its layout included, since it is
 * rendered. An added or deleted file, a file of any other extension and an unchanged text are never comment-only.
 *
 * The classification is a pure function over the name-status text and the set of comment-only paths (`classifySwitch`);
 * a comment-only path on an A or D line, or on no line, is refused. Each line is `<status>\t<path>`
 * with a status of A, M or D, or `R<score>\t<old path>\t<new path>`; any other status or shape, and a path git quoted
 * (core.quotePath quotes unusual paths), is refused by name rather than guessed. A line is classified by its path, a
 * rename's by its new path, and the first rule that matches wins:
 * 1. set apart, `deleted`: status D;
 * 2. set apart, `renamed into an engine package` (status R) or `engine package` (A or M): under
 *    `packages/provider-<id>/` for a directory other than the provider SDK's, `provider-sdk` (`SDK_DIRECTORY`);
 * 3. set apart, `generated module`: a base name holding `.generated.`;
 * 4. set apart, `lockfile`: a base name `bun.lock` or `package-lock.json`;
 * 5. set apart, `generated test output`: a `GENERATED_TEST_OUTPUTS` entry matches it, each a test output a command
 *    writes (the ratchet baseline, the golden files `UPDATE_GOLDEN=1` writes, and the JSON goldens a `bun <module>.ts
 *    [arguments] > <file>.json` line regenerates); `tests/unit/scripts/switch-files.test.ts` holds both directions
 *    against the tracked files, every written golden listed and every entry matching a tracked file
 *    (`staleGeneratedTestOutputs`);
 * 6. counted, `comments`: a comment-only path, a file in which no token changed, only comments or layout;
 * 7. counted, `floor`: the per-package floor, `FLOOR_FILES`;
 * 8. counted, `tests`: under `tests/`, `e2e/`, `vscode-extension/test/` or a package's `tests/`;
 * 9. counted, `documents`: a `.md` file;
 * 10. counted, `source`: a file of the ratchet's code extensions (`CODE_FILE`);
 * 11. counted, `other`: anything else, such as a workflow, a shell script, a JSON or a CSS file.
 * The number is the count of the counted classes. `documents` and `comments` hold the files a switch changed in prose
 * only, so the code and test edits are the sum of `floor`, `tests`, `source` and `other`.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";
import { BASELINE_FILE, CODE_FILE } from "./isolation-ratchet";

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

/**
 * The classes a switch's hand-edited files are counted in, in the order the record lists them: the rules try them in
 * this order, except `comments`, which they try first.
 */
export const COUNTED_CLASSES = ["floor", "tests", "documents", "comments", "source", "other"] as const;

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
    "tests/fixtures/query-generators/generator-corpus",
    "tests/fixtures/agent/sql-surface/golden-sql-agent-surface",
    "tests/fixtures/agent/engine-dialect/golden-engine-dialect",
  ].map((module) => ({ path: `${module}.json`, writer: `bun ${module}.ts > ${module}.json` })),
];

/**
 * The per-package floor: the files every package switch edits to ship one more bundled provider. The list moved from
 * `distribution/bundled-providers.json` to `distribution/bundled/package.json` (#3454), so a switch before the move and
 * one after it each count their list.
 */
const FLOOR_FILES: ReadonlySet<string> = new Set([
  "Dockerfile",
  "Dockerfile.alpine",
  "Dockerfile.alpine-slim",
  "distribution/bundled-providers.json",
  "distribution/bundled/package.json",
  "package.json",
]);

const LOCKFILES: ReadonlySet<string> = new Set(["bun.lock", "package-lock.json"]);
const TEST_ROOTS = ["tests/", "e2e/", "vscode-extension/test/"];
const PACKAGE_TESTS = /^packages\/[^/]+\/tests\//;
const ENGINE_PACKAGE = /^packages\/(provider-[^/]+)\//;

/** The provider SDK's directory under `packages/`, which serves no engine. */
const SDK_DIRECTORY = "provider-sdk";
const STATUS = /^(?:[AMD]|R\d+)$/;

/** The script files a comment-only change is read in, each extension with the kind the parser reads it as. */
const SCRIPT_KINDS: ReadonlyMap<string, ts.ScriptKind> = new Map([
  [".ts", ts.ScriptKind.TS],
  [".tsx", ts.ScriptKind.TSX],
  [".mts", ts.ScriptKind.TS],
  [".cts", ts.ScriptKind.TS],
  [".js", ts.ScriptKind.JS],
  [".jsx", ts.ScriptKind.JSX],
  [".mjs", ts.ScriptKind.JS],
  [".cjs", ts.ScriptKind.JS],
]);

/** One read name-status line: its status, a rename's old path (the path itself otherwise) and its path. */
interface Line {
  readonly text: string;
  readonly status: string;
  readonly oldFile: string;
  readonly file: string;
}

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

function scriptKind(file: string): ts.ScriptKind | undefined {
  return SCRIPT_KINDS.get(path.posix.extname(file));
}

/** Every token of `text` read as `kind`, each as its kind and text, without comments and whitespace. */
function tokens(file: string, text: string, kind: ts.ScriptKind): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const shebang = /^#![^\r\n]*/.exec(text)?.[0];
  const found = shebang === undefined ? [] : [`shebang ${shebang}`];
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(source);
    if (children.length === 0) found.push(`${node.kind} ${node.getText(source)}`);
    else children.forEach(visit);
  };
  visit(source);
  return found;
}

/**
 * Whether a file read as `oldText` at `oldFile` and `newText` at `newFile` changed only comments or layout: both paths
 * are script files, the texts differ, and their token sequences are the same.
 */
export function isCommentOnlyChange(oldFile: string, newFile: string, oldText: string, newText: string): boolean {
  const oldKind = scriptKind(oldFile);
  const newKind = scriptKind(newFile);
  if (oldKind === undefined || newKind === undefined || oldText === newText) return false;
  const before = tokens(oldFile, oldText, oldKind);
  const after = tokens(newFile, newText, newKind);
  return before.length === after.length && before.every((token, index) => token === after[index]);
}

/** The class of one line's path, by the first rule that matches. */
function classify(status: string, file: string, commentOnly: boolean): SetApartClass | CountedClass {
  if (status === "D") return "deleted";
  const engineDirectory = ENGINE_PACKAGE.exec(file)?.[1];
  if (engineDirectory !== undefined && engineDirectory !== SDK_DIRECTORY) {
    return status.startsWith("R") ? "renamed into an engine package" : "engine package";
  }
  const base = baseName(file);
  if (base.includes(".generated.")) return "generated module";
  if (LOCKFILES.has(base)) return "lockfile";
  if (isGeneratedTestOutput(file)) return "generated test output";
  if (commentOnly) return "comments";
  if (FLOOR_FILES.has(file)) return "floor";
  if (TEST_ROOTS.some((root) => file.startsWith(root)) || PACKAGE_TESTS.test(file)) return "tests";
  if (file.endsWith(".md")) return "documents";
  if (CODE_FILE.test(file)) return "source";
  return "other";
}

/** Reads a `git show --format= --name-status -M` list, refusing by name a line it does not read. */
function readLines(nameStatus: string): Line[] {
  if (nameStatus === "") throw new Error("switch-files: the name-status list is empty");
  const lines = nameStatus.endsWith("\n") ? nameStatus.slice(0, -1).split("\n") : nameStatus.split("\n");
  return lines.map((line, index) => {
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
    return { text: line, status, oldFile: parts[1] as string, file: parts.at(-1) as string };
  });
}

/**
 * Classifies a `git show --format= --name-status -M` list, where `commentOnly` holds the path (a rename's new path) of
 * each line that changed only comments, refusing by name a line it does not read and a comment-only path that is on no
 * modified or renamed line.
 */
export function classifySwitch(nameStatus: string, commentOnly: ReadonlySet<string>): SwitchFiles {
  const lines = readLines(nameStatus);
  const counted = Object.fromEntries(COUNTED_CLASSES.map((name) => [name, [] as string[]])) as Record<
    CountedClass,
    string[]
  >;
  const setApart = Object.fromEntries(SET_APART_CLASSES.map((name) => [name, [] as string[]])) as Record<
    SetApartClass,
    string[]
  >;
  lines.forEach(({ text, status, file }, index) => {
    const isCommentOnly = commentOnly.has(file);
    if (isCommentOnly && status !== "M" && !status.startsWith("R")) {
      throw new Error(
        `switch-files: line ${index + 1} "${text}" is a comment-only path, which only an M or R line can be`,
      );
    }
    const found = classify(status, file, isCommentOnly);
    if ((COUNTED_CLASSES as readonly string[]).includes(found)) counted[found as CountedClass].push(file);
    else setApart[found as SetApartClass].push(file);
  });
  const onNoLine = [...commentOnly].filter((file) => !lines.some((line) => line.file === file));
  if (onNoLine.length > 0) {
    throw new Error(`switch-files: the comment-only paths ${onNoLine.join(", ")} are on no line of the list`);
  }
  const number = COUNTED_CLASSES.reduce((sum, name) => sum + counted[name].length, 0);
  return { number, counted, setApart };
}

/** What the command line touches, so a test drives it in process. */
export interface Io {
  /** `git rev-list --parents -n 1 <sha>`: the commit followed by its parents. */
  readonly parents: (sha: string) => string;
  /** `git show --format= --name-status -M <sha>`. */
  readonly nameStatus: (sha: string) => string;
  /** `git show <revision>:<file>`: the file's text at that revision; throws with git's message when it cannot. */
  readonly text: (revision: string, file: string) => string;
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
    text: (revision, file) => {
      try {
        return execFileSync("git", ["show", `${revision}:${file}`], {
          cwd: root,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
        throw new Error(stderr === "" ? (error as Error).message : stderr, { cause: error });
      }
    },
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
    const nameStatus = io.nameStatus(sha);
    const commentOnly = new Set<string>();
    for (const { status, oldFile, file } of readLines(nameStatus)) {
      if (status === "D" || status === "A" || scriptKind(oldFile) === undefined || scriptKind(file) === undefined) {
        continue;
      }
      const read = (revision: string, at: string) => {
        try {
          return io.text(revision, at);
        } catch (error) {
          throw new Error(`switch-files: cannot read ${revision}:${at}: ${(error as Error).message}`, {
            cause: error,
          });
        }
      };
      if (isCommentOnlyChange(oldFile, file, read(`${sha}^`, oldFile), read(sha, file))) commentOnly.add(file);
    }
    classified = classifySwitch(nameStatus, commentOnly);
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
