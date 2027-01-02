#!/usr/bin/env bun
/**
 * Writes the lock of a providers directory, `providers.lock.json`:
 * one entry for every package the directory holds as `<name>/<version>/` or `@<scope>/<name>/<version>/`, each with
 * its name and version (from its path, checked against its package.json), its engine ids and entry (from its manifest,
 * libredb-provider.json), the digest of its files and its import record, its source, `local`, and the import record.
 * The provider installer writes the same lock through `writeLockWithSources`, which records a package it fetched from
 * the npm registry as the source `registry` with the integrity it verified; the command itself writes `local` alone.
 *
 * The import record holds every static import of every module file of the package: each regular file
 * whose name ends in `.js`, `.mjs` or `.cjs` in any letter case, reached by the entry or not. A file of any other
 * extension is listed and digested but not scanned; a TypeScript file among them is not scanned either, since
 * admission refuses a package holding one by its listing, whatever its imports. Each module file is read as strict
 * UTF-8 and parsed by acorn (pinned to one version in package.json, since its version is the record's grammar), with
 * the latest syntax it reads, as a script that may also hold import and export declarations and top-level `return`,
 * twice: once with top-level `await` an operator, as in an ES module, and once with it an identifier, as in a CommonJS
 * file. The record holds the imports of every reading that parses, and a file neither reading parses is refused. The
 * only lexical difference between a script and a module, an HTML-like comment (`<!--`, or `-->` at a line's start), is
 * refused. A leading `#!` line ends at any line terminator, as in Node.js. `new.target` outside a function runs in a
 * CommonJS file, which Node.js wraps in a function, but the pinned parser has no option to read it there, so such a
 * file is refused as one the parser cannot read. The tree is walked with an explicit stack, so only the parser's own
 * depth bounds a file; that depth depends on the runtime's stack, and a file nested past it is refused by name under
 * Node.js and Bun alike, never raised.
 * Recorded, in dead branches too: import declarations, side-effect imports, re-exports with a source, `import()` of a
 * string or a template without substitution, and a call of the identifier `require` (an optional call included) whose
 * first argument is a string or a template without substitution, whatever follows it. Not recorded: a computed
 * `import()` or `require()`, `require.resolve` or `import.meta.resolve`, which load nothing, and a `require` reached
 * through a member or another name. Each import is recorded with its kind: `require` for a `require()` call, `import`
 * for the rest. Of the forms not recorded, a module that loads at run time what the record cannot hold is refused by
 * the runtime load rule (`runtimeLoads`): one that names `createRequire`, reads `require` other than to call it with a string
 * (`require.resolve` and `require` through another name included), calls `import()` or `require()` with anything but a
 * string, or calls a member named `require`. Neither recorded nor refused: `import.meta.resolve`, a member named
 * `require` read without a call, `process.getBuiltinModule` and code built at run time by `new Function` or `eval`. The
 * command records and judges that rule; Studio's admission judges the record (src/lib/provider-host/admission.ts and
 * src/lib/provider-host/provider-closure.ts) and does not repeat the rule, since the lock's digest pins every file the
 * command judged. The command runs the same under Node.js and Bun: it imports acorn, Node.js built-ins and the grant
 * register's reader and schema (`@/lib/grant-register/parse`), itself and through the lock's format, and `main` is
 * exported for a caller that runs it under Node.js.
 *
 * The digest and the identity are computed by the artifact functions Studio's own lock read uses
 * (src/lib/provider-host/provider-artifact.ts), so a lock this command writes is read unchanged, and a later edit to a
 * package is refused at the next read. The sequence over one artifact directory, `artifactEntry`, is also the key
 * command's (scripts/providers-key.ts), so the digest it prints for a register row is the one this command writes. The
 * command never imports the lock reader, and never imports or runs a package's code. It does not judge engine id
 * collisions of two packages: Studio's read does, and the command records what the directory holds. It does judge one id
 * against a package that need not be there, the engine ids reserved for LibreDB's own packages.
 *
 * A `--dir` that names anything but a directory is refused alone. Otherwise it refuses, writing nothing and exiting 1
 * with every refusal on stderr, each naming its entry: an entry of the directory that is neither a package nor the
 * lock, a scope directory holding no package, an entry of a package directory that is not a version directory (at each
 * of the three levels, a link whose target does not exist is such an entry), a package directory holding no entry or
 * two version directories or more, more package directories than the lock reader admits entries (`LOCK_ENTRY_CAP`),
 * each counted whatever its layout refusal, and every refusal an artifact draws (a link, a special file, a name outside
 * the portable set, the limits, a package.json or manifest it cannot read, more engine ids than an entry holds among
 * them, a package.json naming another package, an entry that is not a file of the package), a module file the parser
 * cannot read or that is not UTF-8, a specifier or module path outside the lock's forms, more than 4,096 imports in a
 * package, every runtime load the rule refuses, each named by its module, line and form, and a lock over the reader's byte
 * cap. None is passed over, so an operator removes a stray entry once, and the command never writes a lock the reader
 * refuses for a cap. The directory's refusals come first, in walk order, then the entry cap, then each package's, by
 * name: every package is read even past the entry cap, so one run prints every refusal. Otherwise it writes the lock
 * through a temporary file in the same directory and a rename, entries by name and engine ids in order, so the same
 * directory always gives the same bytes, and prints the lock's path and one line per package; exit 0. A directory this
 * user may not write, an `EACCES`, `EPERM` or `EROFS` from the temporary file's open or from the rename, is refused by
 * one sentence and `providers:lock wrote nothing`, exit 1, with no stack. The temporary file is
 * `.providers.lock.json.<pid>.tmp`, opened exclusively: one an earlier run left (killed after its open) is an entry of
 * the directory, refused by name before the open; one that appears after the directory's read, another run of the
 * same pid writing the same directory, fails the open with `EEXIST`, named by one sentence that says to remove it once
 * no lock run is writing the directory, then `providers:lock wrote nothing`, exit 1, with no stack. Either way the file
 * is kept, since this run did not create it. Any other error from the open, the write, the close or the rename is
 * raised, since it is not the operator's input. Every failure after the open removes the temporary file before it is
 * named or raised, so a failed lock leaves no file of its own in the directory, and a failed removal is raised. On
 * Windows a read-only or in-use `providers.lock.json` fails the rename with `EPERM`, named the same way.
 *
 * `--grants <file>` writes the operator's grants into the lock: the file is a JSON list of grant register
 * package rows, the register's own format, each keyed by a package's name, version and digest and an engine, and each
 * row becomes a grant of its package's entry. The file is read up to one byte past the lock's byte cap, as strict
 * UTF-8 JSON; a legacy row is refused by its index, and every other row is read by the register's own reader
 * (`registerRefusals` and `parseGrantRegister` of `@/lib/grant-register/parse`), its refusals named by rule and
 * pointer. A row whose package the directory does not hold, at another version or digest than the directory's, or for
 * an engine its entry does not serve, is refused by its index, package, version and engine, and which of them differs.
 * Each of these is a refusal like the directory's, printed after them, so nothing is written. The command never reads
 * the lock it replaces, so a lock run without `--grants` writes no grant.
 *
 * An engine id reserved for a LibreDB package (src/lib/provider-host/reserved-engines.ts) is refused in a package of any
 * other name, each by one sentence naming the id, the package it is reserved for and the row that hands it over, and only
 * when nothing else is refused. A package the installer fetched is not judged. `--reserved-engines <file>` hands ids
 * over: the file is a JSON list of `{ "package", "engine" }` rows, read under the same limits as the grants file, and
 * each row is written into its package's entry as `reservedEngines`. A row that is not exactly such an object, one that
 * repeats another, and one for a package the directory does not hold or an engine it does not serve are refused by their
 * index. A row for an id nobody reserved is written too, so one file serves before and after a release that reserves it.
 * A lock without a row holds no such member and is the one the command wrote before it knew reserved ids. The server
 * never refuses a package for a reservation: it admits what the lock names and logs an id served without a row
 * (src/lib/provider-host/boot.ts), so a package already locked goes on serving.
 *
 * The directory and the two files must be absolute on every channel: `bun run` runs the script from the repository
 * root and an image runs it in a container whose working directory is not the operator's, so a relative path would not
 * be the one typed. Each flag is given once, in any order, as `--flag <value>` or `--flag=<value>`. Any other
 * argument prints the usage; exit 2.
 *
 * The command ships on three channels, one source: the npm package's launcher (bin/studio.js) and each image's
 * `libredb-studio` wrapper (docker/libredb-studio.mjs) import the Node.js module `build:lib` and the images' builder
 * stage build from this file (scripts/build-lock-module.mjs) and run it through its exported `main`, never as a program
 * of its own under Node.js; a checkout of Studio runs this file under Bun.
 *
 * Run: libredb-studio providers lock --dir <absolute directory> [--grants <absolute file>] [--reserved-engines
 * <absolute file>] (npx @libredb/studio providers lock ... from npm, the `libredb-studio` command in an image), or bun
 * run providers:lock -- with the same arguments in a checkout
 */
import * as fs from "node:fs";
import path from "node:path";
import { parseGrantRegister, type RegisterPackageRow, registerRefusals } from "@/lib/grant-register/parse";
import { type AnyNode, type Comment, parse } from "acorn";
import {
  type ArtifactFile,
  artifactDigest,
  checkEntryFile,
  compareIdentity,
  readArtifactIdentity,
  resolveArtifactDirectory,
  walkArtifact,
} from "../src/lib/provider-host/provider-artifact";
import { packageRefusal } from "../src/lib/provider-host/lock-refusals";
import type { ArtifactFault, PackageName } from "../src/lib/provider-host/provider-refusals";
import { reservedWithoutLine } from "../src/lib/provider-host/reserved-engines";
import {
  ENGINE_ID_FORM,
  IMPORT_FROM_FORM,
  IMPORT_SPECIFIER_FORM,
  INTEGRITY_FORM,
  LOCAL_SOURCE,
  LOCK_BYTE_CAP,
  LOCK_ENTRY_CAP,
  LOCK_FILE_NAME,
  LOCK_IMPORT_CAP,
  type ImportKind,
  type LockEntry,
  type LockGrant,
  type ModuleImport,
  PACKAGE_NAME_FORM,
  PACKAGE_VERSION_FORM,
  REGISTRY_SOURCE,
  serializeProvidersLock,
  sortImports,
  type StringForm,
} from "../src/lib/provider-host/providers-lock-format";

/**
 * The usage every channel prints, for the three `providers` subcommands, the lock, the installer and its catalog
 * command (scripts/providers-install.ts, which prints the same text): the commands an operator runs, and the form a
 * checkout of Studio runs.
 */
export const USAGE = [
  "Usage: libredb-studio providers lock --dir <absolute directory> [--grants <absolute file>] [--reserved-engines <absolute file>]",
  "       libredb-studio providers install --set <absolute file> --out <absolute directory> [--grants <absolute file>] [--previous <absolute directory>] [--sigstore-trusted-root <absolute file>] [--owned-out] [--trial] [--report <absolute file>] [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>]",
  "       libredb-studio providers catalog --report <absolute file> [--sigstore-trusted-root <absolute file>] [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>]",
  "       (in a checkout of Studio: bun run providers:lock -- with the lock's arguments, bun run providers:install -- with the install's, or bun run providers:catalog -- with the catalog's)",
].join("\n");
const PREFIX = "providers:lock";

/** The directory the arguments name, or null when they are not exactly one absolute `--dir`. */
export function directoryArgument(argv: readonly string[]): string | null {
  const value =
    argv.length === 2 && argv[0] === "--dir"
      ? argv[1]
      : argv.length === 1 && argv[0]?.startsWith("--dir=")
        ? argv[0].slice("--dir=".length)
        : undefined;
  return value !== undefined && path.isAbsolute(value) ? value : null;
}

/** What the lock command's arguments name: the providers directory, and the operator's two files, each or null. */
export interface LockArguments {
  readonly directory: string;
  readonly grants: string | null;
  readonly reservedEngines: string | null;
}

/**
 * The directory and the files the arguments name, or null when they are not one absolute `--dir` and at most one
 * absolute `--grants` and `--reserved-engines`, in any order, each as `--flag <value>` or `--flag=<value>`.
 */
export function lockArguments(argv: readonly string[]): LockArguments | null {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string;
    const flag = ["--dir", "--grants", "--reserved-engines"].find(
      (name) => argument === name || argument.startsWith(`${name}=`),
    );
    if (flag === undefined || values.has(flag)) return null;
    let value: string | undefined;
    if (argument === flag) {
      index += 1;
      value = argv[index];
    } else {
      value = argument.slice(flag.length + 1);
    }
    if (value === undefined || !path.isAbsolute(value)) return null;
    values.set(flag, value);
  }
  const directory = values.get("--dir");
  if (directory === undefined) return null;
  return {
    directory,
    grants: values.get("--grants") ?? null,
    reservedEngines: values.get("--reserved-engines") ?? null,
  };
}

/** Whether `value` is a string of `form`. */
function inForm(value: string, form: StringForm): boolean {
  return value.length <= form.maxLength && form.pattern.test(value);
}

/**
 * Whether `file` is a directory, following links: a link whose target does not exist is not one, so it is refused by
 * name as the entry it stands for. Any other failure to read it is raised.
 */
function isDirectory(file: string): boolean {
  try {
    return fs.statSync(file).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

/** Code-unit order. */
function sorted(names: readonly string[]): string[] {
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** A JavaScript module file by its extension, in any letter case: the only files the command scans. */
const MODULE_FILE = /\.[mc]?js$/i;

/** Whether the artifact path `file` is a module file: `.js`, `.mjs` or `.cjs` in any letter case. */
export function isModuleFile(file: string): boolean {
  return MODULE_FILE.test(file);
}

/** UTF-8 that refuses an invalid byte. */
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** The string a node holds when it is a string literal or a template literal without substitution; else null. */
function staticString(node: AnyNode | null | undefined): string | null {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? null;
  return null;
}

/** The import `node` makes, if it is one the lock records. */
function recordedImport(node: AnyNode): { specifier: string; kind: ImportKind } | null {
  switch (node.type) {
    case "ImportDeclaration":
    case "ExportAllDeclaration":
      return { specifier: node.source.value as string, kind: "import" };
    case "ExportNamedDeclaration":
      return node.source ? { specifier: node.source.value as string, kind: "import" } : null;
    case "ImportExpression": {
      const specifier = staticString(node.source);
      return specifier === null ? null : { specifier, kind: "import" };
    }
    case "CallExpression": {
      if (node.callee.type !== "Identifier" || node.callee.name !== "require") return null;
      const specifier = staticString(node.arguments[0]);
      return specifier === null ? null : { specifier, kind: "require" };
    }
    default:
      return null;
  }
}

/** Whether `value` is a node of the tree: an object whose `type` is a string. */
function isNode(value: unknown): value is AnyNode {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

/**
 * One reading of `text`: its tree and its comments, with top-level `await` an operator when `awaitOperator` holds and
 * an identifier otherwise; or null when the parser cannot read it that way.
 */
function reading(text: string, awaitOperator: boolean): { program: AnyNode; comments: Comment[] } | null {
  const comments: Comment[] = [];
  try {
    const program = parse(text, {
      ecmaVersion: "latest",
      sourceType: "script",
      allowImportExportEverywhere: true,
      allowAwaitOutsideFunction: awaitOperator,
      allowReturnOutsideFunction: true,
      allowHashBang: true,
      onComment: comments,
    });
    return { program, comments };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

/** The node types whose body is a function's own scope, where top-level `await` reads the same under both readings. */
const FUNCTION_NODE_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

/**
 * Whether `program`, read with top-level `await` an operator, holds an `await` outside every function: an await
 * expression, a `for await` loop or an `await using` declaration. Only there do the two readings differ: acorn consults
 * `allowAwaitOutsideFunction` only where no function encloses the `await` (its `canAwait`), and a class field's
 * initializer or static block reads `await` the same way under both. So a program without one is also the tree of the
 * other reading, or that reading does not parse.
 */
function awaitsOutsideFunctions(program: AnyNode): boolean {
  const pending: AnyNode[] = [program];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node.type === "AwaitExpression") return true;
    if (node.type === "ForOfStatement" && node.await === true) return true;
    if (node.type === "VariableDeclaration" && node.kind === "await using") return true;
    if (FUNCTION_NODE_TYPES.has(node.type)) continue;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) pending.push(item);
      } else if (isNode(value)) {
        pending.push(value);
      }
    }
  }
  return false;
}

/**
 * The text of the module file `bytes` and the tree of every distinct reading of it that parses, or null when they
 * are not UTF-8 or the parser reads them neither way: a syntax error, an HTML-like comment, `new.target` outside a
 * function, or nesting past the runtime's stack, which acorn reports as a syntax error. The reading with top-level
 * `await` an identifier is parsed only when the other does not parse or awaits outside a function
 * (`awaitsOutsideFunctions`), since otherwise it is the same tree: one parse of most module files instead of two,
 * which halves the lock's scan time and its peak memory (#3536). The lock's one parse of a module file: the import
 * record reads it here, and so does the runtime-load rule (`runtimeLoads`).
 */
export function parsedModule(bytes: Buffer): { text: string; programs: AnyNode[] } | null {
  let text: string;
  try {
    text = STRICT_UTF8.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return null;
  }
  const operator = reading(text, true);
  const readings = (
    operator === null || awaitsOutsideFunctions(operator.program) ? [operator, reading(text, false)] : [operator]
  ).filter((read) => read !== null);
  if (readings.length === 0) return null;
  if (
    readings.some((read) =>
      read.comments.some(
        (comment) =>
          comment.type === "Line" && (text.startsWith("<!--", comment.start) || text.startsWith("-->", comment.start)),
      ),
    )
  ) {
    return null;
  }
  return { text, programs: readings.map((read) => read.program) };
}

/** A runtime load the rule refuses, by the words its sentence says of the module. */
const RUNTIME_LOAD_FORMS = [
  "names createRequire",
  "reads require other than to call it with a string",
  "calls require() with something other than a string",
  "calls import() with something other than a string",
  "calls a member named require",
] as const;

export type RuntimeLoadForm = (typeof RUNTIME_LOAD_FORMS)[number];

/** A node to visit, and how its parent holds it. */
interface Visit {
  readonly node: AnyNode;
  /** It is a name the parent gives, not a reference: a member, a key, a label, an imported or exported name. */
  readonly name: boolean;
  /** It is the callee of a call of `require`, judged at the call. */
  readonly requireCallee: boolean;
  /** It is a specifier of a re-export with a source, whose local name is the other module's. */
  readonly reExport: boolean;
}

/** Whether the child `key` of `parent` is a name rather than a reference. */
function isNamePosition(parent: AnyNode, key: string, reExport: boolean): boolean {
  switch (parent.type) {
    case "MemberExpression":
      return key === "property" && !parent.computed;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return key === "key" && !parent.computed;
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return key === "label";
    case "ImportSpecifier":
      return key === "imported";
    case "ExportSpecifier":
      return key === "exported" || reExport;
    case "ExportAllDeclaration":
      return key === "exported";
    case "ImportAttribute":
      return key === "key";
    case "MetaProperty":
      return true;
    default:
      return false;
  }
}

/** Whether `node` is the identifier `name`. */
function isIdentifier(node: AnyNode, name: string): boolean {
  return node.type === "Identifier" && node.name === name;
}

/** The runtime-load form `visit` makes, if any. */
export function runtimeLoadForm({ node, name, requireCallee }: Visit): RuntimeLoadForm | null {
  switch (node.type) {
    case "Identifier":
      if (node.name === "createRequire") return "names createRequire";
      return node.name === "require" && !name && !requireCallee
        ? "reads require other than to call it with a string"
        : null;
    case "Literal":
    case "TemplateLiteral":
      return staticString(node) === "createRequire" ? "names createRequire" : null;
    case "CallExpression": {
      const { callee } = node;
      if (isIdentifier(callee, "require")) {
        return staticString(node.arguments[0]) === null ? "calls require() with something other than a string" : null;
      }
      if (callee.type !== "MemberExpression") return null;
      const named = callee.computed
        ? staticString(callee.property) === "require"
        : isIdentifier(callee.property, "require");
      return named ? "calls a member named require" : null;
    }
    case "ImportExpression":
      return staticString(node.source) === null ? "calls import() with something other than a string" : null;
    default:
      return null;
  }
}

/** The offset of every line feed of `text`, in order. */
function lineFeeds(text: string): number[] {
  const offsets: number[] = [];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) offsets.push(at);
  return offsets;
}

/** 1 plus the count of `feeds`, line feed offsets in order, that lie before `offset`: a binary search. */
function lineAt(feeds: readonly number[], offset: number): number {
  let low = 0;
  let high = feeds.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((feeds[middle] as number) < offset) low = middle + 1;
    else high = middle;
  }
  return low + 1;
}

/**
 * Every runtime load of the module file whose text is `text` and whose readings are `programs`, each by its line and
 * form, once, in order of line then form: one walk with an explicit stack over every reading, so only the parser's own
 * depth bounds a file. The line is 1 plus the count of line feeds before the node, read from the offsets of the text's
 * line feeds, listed once per call, so the work grows with the text and its loads, never with their product.
 */
export function runtimeLoads(text: string, programs: readonly AnyNode[]): { line: number; form: RuntimeLoadForm }[] {
  const feeds = lineFeeds(text);
  const found = new Map<string, { line: number; form: RuntimeLoadForm }>();
  const pending: Visit[] = programs.map((node) => ({ node, name: false, requireCallee: false, reExport: false }));
  for (let visit = pending.pop(); visit !== undefined; visit = pending.pop()) {
    const { node } = visit;
    const form = runtimeLoadForm(visit);
    if (form !== null) {
      const line = lineAt(feeds, node.start);
      found.set(`${line} ${form}`, { line, form });
    }
    const reExport = node.type === "ExportNamedDeclaration" && node.source !== null && node.source !== undefined;
    const callsRequire = node.type === "CallExpression" && isIdentifier(node.callee, "require");
    for (const [key, value] of Object.entries(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (!isNode(child)) continue;
        pending.push({
          node: child,
          name: isNamePosition(node, key, visit.reExport),
          requireCallee: callsRequire && key === "callee",
          reExport: reExport && key === "specifiers",
        });
      }
    }
  }
  return [...found.values()].sort(
    (a, b) => a.line - b.line || RUNTIME_LOAD_FORMS.indexOf(a.form) - RUNTIME_LOAD_FORMS.indexOf(b.form),
  );
}

/** A runtime load the rule refuses, found in the module file `from`, a path of the artifact. */
export interface RuntimeLoad {
  readonly from: string;
  readonly line: number;
  readonly form: RuntimeLoadForm;
}

/**
 * The imports `bytes` makes statically in every reading that parses, and its runtime loads (`runtimeLoads`), both from
 * one parse; or null when `parsedModule` answers null.
 */
function scanned(bytes: Buffer): {
  imports: { specifier: string; kind: ImportKind }[];
  loads: { line: number; form: RuntimeLoadForm }[];
} | null {
  const parsed = parsedModule(bytes);
  if (parsed === null) return null;
  const found: { specifier: string; kind: ImportKind }[] = [];
  const pending: AnyNode[] = [...parsed.programs];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const recorded = recordedImport(node);
    if (recorded !== null) found.push(recorded);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) pending.push(item);
      } else if (isNode(value)) {
        pending.push(value);
      }
    }
  }
  return { imports: found, loads: runtimeLoads(parsed.text, parsed.programs) };
}

/**
 * The import record of the module files among `files`, the listing of the artifact at `directory`, sorted and each
 * import once, and their runtime loads, in the listing's order of files, then by line and form; or why the package
 * cannot be locked, one sentence. Each module file is read and parsed once for both.
 */
export function moduleImports(
  directory: string,
  files: readonly ArtifactFile[],
): { imports: ModuleImport[]; runtimeLoads: RuntimeLoad[] } | string {
  const pairs = new Map<string, ModuleImport>();
  const loads: RuntimeLoad[] = [];
  for (const file of files) {
    if (!isModuleFile(file.path)) continue;
    if (!inForm(file.path, IMPORT_FROM_FORM)) return "a module path is longer than 1024 characters";
    const found = scanned(fs.readFileSync(path.join(directory, ...file.path.split("/"))));
    if (found === null) return `${file.path}: its parser cannot read it, or it is not UTF-8`;
    for (const { line, form } of found.loads) loads.push({ from: file.path, line, form });
    for (const { specifier, kind } of found.imports) {
      if (!inForm(specifier, IMPORT_SPECIFIER_FORM)) {
        return `${file.path}: it imports a specifier outside printable ASCII without spaces, or longer than 1024 characters`;
      }
      pairs.set(`${file.path} ${specifier} ${kind}`, { from: file.path, specifier, kind });
    }
    if (pairs.size > LOCK_IMPORT_CAP) return `its module files hold more than ${LOCK_IMPORT_CAP} imports`;
  }
  return { imports: sortImports([...pairs.values()]), runtimeLoads: loads };
}

/** A package the directory holds: its name and version, from its path. */
interface FoundPackage {
  readonly name: string;
  readonly version: string;
}

/**
 * The packages under `root`, a sentence for each entry that is not one, and the count of package directories, each
 * counted whatever its layout refusal, so the entry cap is judged in the same run as those refusals.
 */
function enumerate(root: string): { packages: FoundPackage[]; refusals: string[]; packageDirectories: number } {
  const packages: FoundPackage[] = [];
  const refusals: string[] = [];
  let packageDirectories = 0;
  const notAPackage = (relative: string) => refusals.push(`${PREFIX}: ${relative}: neither a package nor the lock`);
  const packageAt = (relative: string, name: string): void => {
    packageDirectories += 1;
    const entries = sorted(fs.readdirSync(path.join(root, relative)));
    if (entries.length === 0) {
      refusals.push(`${PREFIX}: ${relative}: no version of the package`);
      return;
    }
    const versions: string[] = [];
    for (const entry of entries) {
      if (inForm(entry, PACKAGE_VERSION_FORM) && isDirectory(path.join(root, relative, entry))) versions.push(entry);
      else refusals.push(`${PREFIX}: ${path.join(relative, entry)}: not a version directory of the package`);
    }
    if (versions.length > 1) refusals.push(`${PREFIX}: ${relative}: two versions of one package`);
    if (versions.length === 1) packages.push({ name, version: versions[0] as string });
  };
  for (const entry of sorted(fs.readdirSync(root))) {
    if (entry === LOCK_FILE_NAME) continue;
    if (!isDirectory(path.join(root, entry))) {
      notAPackage(entry);
      continue;
    }
    if (!entry.startsWith("@")) {
      if (inForm(entry, PACKAGE_NAME_FORM)) packageAt(entry, entry);
      else notAPackage(entry);
      continue;
    }
    const scope = sorted(fs.readdirSync(path.join(root, entry)));
    if (scope.length === 0) refusals.push(`${PREFIX}: ${entry}: a scope directory holding no package`);
    for (const scoped of scope) {
      const relative = path.join(entry, scoped);
      const name = `${entry}/${scoped}`;
      if (inForm(name, PACKAGE_NAME_FORM) && isDirectory(path.join(root, relative))) packageAt(relative, name);
      else notAPackage(relative);
    }
  }
  return { packages, refusals, packageDirectories };
}

/**
 * The lock entry of the artifact at `directory`, a real path, as package `pkg`, and the runtime loads its module files
 * make: its walk, its identity checked against `pkg` and its entry file, its import record and its digest; or the
 * sentence of its refusal, an artifact refusal in `packageRefusal`'s words, or an import record's refusal after
 * `command`, the name of the command that prints it. It does not judge the loads: `artifactEntry` refuses them, and the
 * pack step (scripts/providers-pack.ts) lists them after admission's findings.
 */
export function artifactRecord(
  directory: string,
  pkg: PackageName,
  command: string,
): { entry: LockEntry; runtimeLoads: readonly RuntimeLoad[] } | string {
  const refuse = (fault: ArtifactFault): string => packageRefusal(pkg, fault).sentence;
  const walked = walkArtifact(directory);
  if (!walked.ok) return refuse(walked.fault);
  const read = readArtifactIdentity(directory);
  if (!read.ok) return refuse(read.fault);
  const { identity } = read;
  const mismatch =
    compareIdentity(identity, { ...pkg, engines: identity.engines, entry: identity.entry }) ??
    checkEntryFile(walked.files, identity.entry);
  if (mismatch !== null) return refuse(mismatch);
  const scan = moduleImports(directory, walked.files);
  if (typeof scan === "string") return `${command}: ${pkg.name} ${pkg.version}: ${scan}`;
  const { imports } = scan;
  return {
    entry: {
      name: pkg.name,
      version: pkg.version,
      engines: identity.engines,
      entry: identity.entry,
      digest: artifactDigest(walked.files, imports),
      source: LOCAL_SOURCE,
      imports,
    },
    runtimeLoads: scan.runtimeLoads,
  };
}

/** One sentence for each of `loads`, made by package `pkg`, after `command`: its module, line and form. */
export function runtimeLoadRefusals(command: string, pkg: PackageName, loads: readonly RuntimeLoad[]): string[] {
  return loads.map(({ from, line, form }) => `${command}: ${pkg.name} ${pkg.version}: ${from} line ${line} ${form}`);
}

/**
 * The lock entry of the artifact at `directory`, as `artifactRecord` reads it, when its module files make no runtime
 * load; or the sentences of its refusal: `artifactRecord`'s one sentence, or one for each runtime load
 * (`runtimeLoadRefusals`). The lock command's own sequence over one artifact directory.
 */
export function artifactEntry(directory: string, pkg: PackageName, command: string): LockEntry | string[] {
  const record = artifactRecord(directory, pkg, command);
  if (typeof record === "string") return [record];
  if (record.runtimeLoads.length > 0) return runtimeLoadRefusals(command, pkg, record.runtimeLoads);
  return record.entry;
}

/** The lock entry of one package, or the sentences of its refusal. */
function lockEntryOf(root: string, pkg: FoundPackage): LockEntry | string[] {
  const resolved = resolveArtifactDirectory(root, pkg.name, pkg.version);
  if (!resolved.ok) return [packageRefusal(pkg, resolved.fault).sentence];
  return artifactEntry(resolved.directory, pkg, PREFIX);
}

/** The codes of a providers directory this user may not write: the open of the temporary file, or its rename. */
const UNWRITABLE_CODES: ReadonlySet<string | undefined> = new Set(["EACCES", "EPERM", "EROFS"]);

/**
 * The line naming a providers directory this user may not write, when `error` carries one of `UNWRITABLE_CODES`;
 * raises `error` otherwise, since any other failure is not the operator's input.
 */
function unwritableLine(directory: string, error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (!UNWRITABLE_CODES.has(code)) throw error;
  return `${PREFIX}: ${directory}: the providers directory is not writable by this user (${code}), so no lock was written; run the command as a user who may write it.`;
}

/**
 * The line naming the temporary file `temporary` that another lock run created after this run read the directory. The
 * file is not this run's, so it is neither removed nor overwritten.
 */
function temporaryExistsLine(temporary: string): string {
  return `${PREFIX}: ${temporary}: the lock's temporary file already exists (EEXIST), so another lock run in this directory has not finished and no lock was written; once no lock run is writing the directory, remove the file and run the command again.`;
}

/** What the lock command does with the lines of a refused lock: prints each, then that it wrote nothing. */
function printRefusal(lines: readonly string[]): void {
  for (const line of lines) console.error(line);
  console.error(`${PREFIX} wrote nothing`);
}

/** Whether `value` is a JSON object, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The JSON value of the operator's file `file`, or the sentence of its refusal, which names it as `what`: one that does
 * not exist, that cannot be read, with the system's code, that is over the lock's byte cap, is not UTF-8 or is not JSON.
 * It is read up to one byte past the cap, never whole.
 */
function readJsonFile(file: string, what: string): { readonly value: unknown } | { readonly sentence: string } {
  const buffer = Buffer.alloc(LOCK_BYTE_CAP + 1);
  let length = 0;
  try {
    const descriptor = fs.openSync(file, "r");
    try {
      while (length < buffer.length) {
        const read = fs.readSync(descriptor, buffer, length, buffer.length - length, null);
        if (read === 0) break;
        length += read;
      }
    } finally {
      fs.closeSync(descriptor);
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return { sentence: code === "ENOENT" ? `${what} does not exist` : `${what} cannot be read (${code})` };
  }
  if (length > LOCK_BYTE_CAP) return { sentence: `${what} is over its byte limit of ${LOCK_BYTE_CAP} bytes` };
  let text: string;
  try {
    text = STRICT_UTF8.decode(buffer.subarray(0, length));
  } catch {
    return { sentence: `${what} is not UTF-8` };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { sentence: `${what} is not JSON` };
  }
}

/**
 * The package rows of the operator's grants file `file`, or the sentences of its refusal, which the caller names the
 * file in: one `readJsonFile` refuses; a legacy row, each by its index, before the register's reader runs, so the
 * sentence is about the file rather than about Studio's legacy adapter; then every refusal of the register's reader
 * (`registerRefusals`, with no legacy engine served), by rule and pointer. The provider installer reads the file with it
 * too, before it fetches anything; the lock reads it again when it is written, where its rows are matched against the
 * directory.
 */
export function readGrantsFile(
  file: string,
): { readonly rows: readonly RegisterPackageRow[] } | { readonly sentences: readonly string[] } {
  const refuse = (sentences: readonly string[]) => ({ sentences });
  const read = readJsonFile(file, "the grants file");
  if ("sentence" in read) return refuse([read.sentence]);
  const { value } = read;
  if (Array.isArray(value)) {
    const legacy = value.flatMap((row: unknown, index) =>
      isObject(row) && Object.hasOwn(row, "legacy")
        ? [`row ${index} is a legacy row, and a grants file holds package rows alone`]
        : [],
    );
    if (legacy.length > 0) return refuse(legacy);
  }
  const refusals = registerRefusals(value, []);
  if (refusals.length > 0) {
    return refuse(
      refusals.map(
        ({ rule, pointer, sentence }) => `${rule} at ${pointer === "" ? "the top level" : pointer}: ${sentence}`,
      ),
    );
  }
  return { rows: parseGrantRegister(value, []).packageRows() };
}

/**
 * `entries` with the grants of `rows`, read from the grants file `file`, each in the entry of its package; or a sentence
 * for each row that names no package of the directory, another version or digest of one, or an engine its entry does
 * not serve, by its index, package, version and engine. A row of a package `grantedElsewhere` names is left out.
 */
function grantedEntries(
  file: string,
  entries: readonly LockEntry[],
  rows: readonly RegisterPackageRow[],
  grantedElsewhere: ReadonlySet<string>,
): { readonly entries: LockEntry[] } | { readonly refusals: string[] } {
  const refusals: string[] = [];
  const grants = new Map<string, LockGrant[]>();
  rows.forEach((row, index) => {
    const { name, version, digest } = row.package;
    if (grantedElsewhere.has(name)) return;
    const grant = `row ${index} grants ${row.engine} of ${name} ${version}`;
    const entry = entries.find((candidate) => candidate.name === name);
    const refusal =
      entry === undefined
        ? `${grant}, a package the directory does not hold`
        : entry.version !== version
          ? `${grant}, and the directory holds ${name} at version ${entry.version}`
          : entry.digest !== digest
            ? `${grant} under the digest ${digest}, and the directory's ${name} ${version} has the digest ${entry.digest}`
            : entry.engines.includes(row.engine)
              ? null
              : `${grant}, an engine the package does not serve`;
    if (refusal !== null) {
      refusals.push(`${PREFIX}: ${file}: ${refusal}`);
      return;
    }
    const reasons = row.reasons === undefined ? {} : { reasons: row.reasons };
    grants.set(name, [...(grants.get(name) ?? []), { engine: row.engine, grants: row.grants, ...reasons }]);
  });
  if (refusals.length > 0) return { refusals };
  return {
    entries: entries.map((entry) => {
      const granted = grants.get(entry.name);
      return granted === undefined ? entry : { ...entry, grants: granted };
    }),
  };
}

/** One row of the reserved engines file: the package the operator hands the engine id to. */
interface ReservedEngineRow {
  readonly package: string;
  readonly engine: string;
}

/** Whether `value` is an object of exactly an npm package name and an engine id. */
function isReservedEngineRow(value: unknown): value is ReservedEngineRow {
  return (
    isObject(value) &&
    Object.keys(value).length === 2 &&
    typeof value.package === "string" &&
    inForm(value.package, PACKAGE_NAME_FORM) &&
    typeof value.engine === "string" &&
    inForm(value.engine, ENGINE_ID_FORM)
  );
}

/**
 * The rows of the operator's reserved engines file `file`, or the sentences of its refusal, which the caller names the
 * file in: one `readJsonFile` refuses or that is not a list; then each row that is not one, by its index; then each row
 * an earlier one states already.
 */
function readReservedEnginesFile(
  file: string,
): { readonly rows: readonly ReservedEngineRow[] } | { readonly sentences: readonly string[] } {
  const read = readJsonFile(file, "the reserved engines file");
  if ("sentence" in read) return { sentences: [read.sentence] };
  if (!Array.isArray(read.value)) return { sentences: ["the reserved engines file is not a list"] };
  const rows: ReservedEngineRow[] = [];
  const sentences: string[] = [];
  read.value.forEach((row: unknown, index) => {
    if (isReservedEngineRow(row)) rows.push(row);
    else
      sentences.push(`row ${index} is not an object of exactly package, an npm package name, and engine, an engine id`);
  });
  if (sentences.length > 0) return { sentences };
  rows.forEach((row, index) => {
    const first = rows.findIndex((earlier) => earlier.package === row.package && earlier.engine === row.engine);
    if (first !== index) sentences.push(`row ${index} repeats row ${first}`);
  });
  return sentences.length > 0 ? { sentences } : { rows };
}

/**
 * `entries` with the engine ids `rows`, read from the reserved engines file `file`, hand to each one's package; or a
 * sentence for each row that names no package of the directory or an engine its entry does not serve, by its index.
 */
function handedEntries(
  file: string,
  entries: readonly LockEntry[],
  rows: readonly ReservedEngineRow[],
): { readonly entries: LockEntry[] } | { readonly refusals: string[] } {
  const refusals = rows.flatMap((row, index) => {
    const hands = `${PREFIX}: ${file}: row ${index} hands ${row.engine} to ${row.package}`;
    const entry = entries.find((candidate) => candidate.name === row.package);
    if (entry === undefined) return [`${hands}, a package the directory does not hold`];
    return entry.engines.includes(row.engine) ? [] : [`${hands}, an engine the package does not serve`];
  });
  if (refusals.length > 0) return { refusals };
  return {
    entries: entries.map((entry) => {
      const reservedEngines = rows.filter((row) => row.package === entry.name).map((row) => row.engine);
      return reservedEngines.length === 0 ? entry : { ...entry, reservedEngines };
    }),
  };
}

/** The sentence of each engine id `entry` serves that is reserved for another package and not handed to it. */
function reservationRefusals(entry: LockEntry): string[] {
  return reservedWithoutLine(entry).map(
    ({ engine, reservedFor }) =>
      `${PREFIX}: ${entry.name} ${entry.version}: the engine id ${engine} is reserved for ${reservedFor.join(" and ")}. Where that package is there, shipped with Studio or in this directory, a row does not make this one serve: take it out of the directory. Where it is not, hand the id to one package of the directory only: add the row ${JSON.stringify({ package: entry.name, engine })} to the JSON list of a file and name that file with --reserved-engines <absolute file>`,
  );
}

/** A package of the directory the provider installer fetched from the npm registry, and the integrity it verified. */
export interface RegistrySource {
  readonly name: string;
  readonly version: string;
  /** The npm `sha512-` integrity of the tarball it verified (`INTEGRITY_FORM`). */
  readonly integrity: string;
}

/**
 * `entries` with the source of each package `sources` names, `registry` with its integrity; or a sentence for each
 * source that names no package of the directory, another version of one, a package an earlier source named, or an
 * integrity outside `INTEGRITY_FORM`, by its index.
 */
function sourcedEntries(
  entries: readonly LockEntry[],
  sources: readonly RegistrySource[],
): { readonly entries: LockEntry[] } | { readonly refusals: string[] } {
  const refusals: string[] = [];
  const integrities = new Map<string, string>();
  sources.forEach(({ name, version, integrity }, index) => {
    const source = `source ${index}`;
    const entry = entries.find((candidate) => candidate.name === name);
    const refusal =
      entry === undefined
        ? `${source} names ${name} ${version}, a package the directory does not hold`
        : entry.version !== version
          ? `${source} names ${name} ${version}, and the directory holds ${name} at version ${entry.version}`
          : integrities.has(name)
            ? `${source} names ${name} ${version} a second time`
            : inForm(integrity, INTEGRITY_FORM)
              ? null
              : `${source} of ${name} ${version} has an integrity that is not sha512- and the base64 of 64 bytes`;
    if (refusal !== null) {
      refusals.push(`${PREFIX}: ${refusal}`);
      return;
    }
    integrities.set(name, integrity);
  });
  if (refusals.length > 0) return { refusals };
  return {
    entries: entries.map((entry) => {
      const integrity = integrities.get(entry.name);
      return integrity === undefined ? entry : { ...entry, source: REGISTRY_SOURCE, integrity };
    }),
  };
}

/**
 * Writes the lock of `directory` as the command does, with the grants of the grants file `grantsFile` when it is not
 * null, and each package `sources` names as a `registry` entry with its integrity, every other package `local`; the
 * exit code. The provider installer calls it over the directory it extracted; the command passes no source, so it
 * writes `local` entries alone. A source is matched only against a directory read whole, after the grants file, and
 * any source refused writes nothing. The lines of a refusal go to `refused`, which prints them by default; the
 * installer takes them into its own refusals instead. `grantedElsewhere` names the packages whose grants file rows are
 * left out: for the installer the ones the bundled lock holds, which take their grants from their own manifests; the
 * command names none, so it refuses a row of any package the directory does not hold. `reservedEnginesFile` is the
 * command's reserved engines file, when it is not null; the installer passes none, and its `registry` entries are not
 * judged for a reserved engine id.
 */
export function writeLockWithSources(
  directory: string,
  grantsFile: string | null,
  sources: readonly RegistrySource[],
  refused: (lines: readonly string[]) => void = printRefusal,
  grantedElsewhere: ReadonlySet<string> = new Set(),
  reservedEnginesFile: string | null = null,
): number {
  const refuse = (lines: readonly string[]) => {
    refused(lines);
    return 1;
  };
  let root: string;
  try {
    root = fs.realpathSync.native(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return refuse([`${PREFIX}: ${directory}: the providers directory does not exist`]);
  }
  if (!isDirectory(root)) {
    return refuse([`${PREFIX}: ${directory}: the providers directory is not a directory`]);
  }
  const { packages, refusals, packageDirectories } = enumerate(root);
  if (packageDirectories > LOCK_ENTRY_CAP) {
    refusals.push(
      `${PREFIX}: the lock would hold ${packageDirectories} entries, more than the ${LOCK_ENTRY_CAP} Studio reads`,
    );
  }
  let entries: LockEntry[] = [];
  for (const pkg of packages) {
    const entry = lockEntryOf(root, pkg);
    if (Array.isArray(entry)) refusals.push(...entry);
    else entries.push(entry);
  }
  if (grantsFile !== null) {
    // The grants file's refusals follow the directory's; its rows are matched only against a directory read whole.
    const read = readGrantsFile(grantsFile);
    if ("sentences" in read)
      refusals.push(...read.sentences.map((sentence) => `${PREFIX}: ${grantsFile}: ${sentence}`));
    else if (refusals.length === 0) {
      const granted = grantedEntries(grantsFile, entries, read.rows, grantedElsewhere);
      if ("refusals" in granted) refusals.push(...granted.refusals);
      else entries = granted.entries;
    }
  }
  if (reservedEnginesFile !== null) {
    const read = readReservedEnginesFile(reservedEnginesFile);
    if ("sentences" in read)
      refusals.push(...read.sentences.map((sentence) => `${PREFIX}: ${reservedEnginesFile}: ${sentence}`));
    else if (refusals.length === 0) {
      const handed = handedEntries(reservedEnginesFile, entries, read.rows);
      if ("refusals" in handed) refusals.push(...handed.refusals);
      else entries = handed.entries;
    }
  }
  if (refusals.length === 0) {
    const sourced = sourcedEntries(entries, sources);
    if ("refusals" in sourced) refusals.push(...sourced.refusals);
    else entries = sourced.entries;
  }
  // Last, over a directory and files that are right: the one refusal whose repair is a row the sentence states whole.
  if (refusals.length === 0) refusals.push(...entries.flatMap(reservationRefusals));
  if (refusals.length > 0) return refuse(refusals);
  const text = serializeProvidersLock(entries);
  if (Buffer.byteLength(text) > LOCK_BYTE_CAP) {
    return refuse([`${PREFIX}: the lock would be over its byte limit of ${LOCK_BYTE_CAP} bytes`]);
  }
  const lock = path.join(root, LOCK_FILE_NAME);
  const temporary = path.join(root, `.${LOCK_FILE_NAME}.${process.pid}.tmp`);
  let descriptor: number;
  try {
    descriptor = fs.openSync(temporary, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return refuse([temporaryExistsLine(temporary)]);
    return refuse([unwritableLine(directory, error)]);
  }
  try {
    try {
      fs.writeFileSync(descriptor, text);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch (error) {
    fs.unlinkSync(temporary);
    throw error;
  }
  try {
    fs.renameSync(temporary, lock);
  } catch (error) {
    fs.unlinkSync(temporary);
    return refuse([unwritableLine(directory, error)]);
  }
  console.log(`Wrote ${lock}`);
  for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    console.log(`${entry.name} ${entry.version} ${entry.digest}`);
  }
  return 0;
}

export function main(argv: readonly string[]): number {
  const parsed = lockArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return 2;
  }
  return writeLockWithSources(parsed.directory, parsed.grants, [], printRefusal, new Set(), parsed.reservedEngines);
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
