import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../scripts/typescript-syntax.mjs";
import { platformTimeoutMs } from "../helpers/platform-timeout";

/**
 * Threat: a new route that opens a provider WITHOUT the server-derived file-access posture. A handle
 * opened with no execution context denies DuckDB's file access (fail closed), and the deny posture
 * adds a cache-key segment, so for an admin's inline file-backed DuckDB connection such a route opens
 * a SECOND read-write handle on the file beside the one the other routes share: the two-writer case
 * the non-admin DuckDB file-access change exists to prevent, where whichever handle closes last
 * checkpoints over the other's committed rows.
 *
 * `tests/api/db/file-access-posture-routes.test.ts` pins the posture for every route it names, but that is
 * a hand-kept list: a route added without the argument is invisible to it. This is the inversion
 * `tests/security/route-auth.test.ts` and `tests/security/audit-channel-callsites.test.ts` apply,
 * for the same reason: enumerate what is on disk and require a commented reason for every call that
 * skips the posture, so a new under-postured call site is red by default rather than invisible.
 *
 * It does not reproduce route-auth's recorded weakness (H10): an allowlist entry is satisfied only by
 * the exact number of under-postured calls it declares, so adding a second one in an allowlisted file
 * is still red.
 */

const SRC_DIR = join(import.meta.dir, "..", "..", "src");

/**
 * The factory functions that open a provider package's session under an execution context (src/lib/db/factory.ts),
 * each with the number of arguments a call passes once it passes the context: the third for every one of them. They
 * replaced the provider factory's legacy entry points, which went in M18a (#3204).
 */
const FACTORY_CONTEXT_ARGUMENT = {
  getOrCreateEditorSession: 3,
  getOrCreateMetadataSession: 3,
  getOrCreateReadOnlyStatementSession: 3,
  getOrCreateReadOnlyMetadataSession: 3,
  openEngineOnce: 3,
} as const;
const FACTORIES = Object.keys(FACTORY_CONTEXT_ARGUMENT) as (keyof typeof FACTORY_CONTEXT_ARGUMENT)[];

/** Every .ts/.tsx file under `rootDir`, as forward-slash paths relative to it. */
function listSources(rootDir: string): string[] {
  const files: string[] = [];
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))
        files.push(relative(rootDir, full).split(sep).join("/"));
    }
  }
  walk(rootDir);
  if (files.length === 0) throw new Error(`no TypeScript sources found under ${rootDir}`);
  return files;
}

interface FactoryCall {
  fn: (typeof FACTORIES)[number];
  /** The number of arguments the call passes; `FACTORY_CONTEXT_ARGUMENT` says which one is the execution context. */
  args: number;
}

/**
 * Every call of a factory in `source`, read by the TypeScript parser rather than by text: a comment
 * or a string is not code to the parser, so a doc example (`* const provider = await
 * getOrCreateEditorSession(...)` in a JSDoc block) or a quoted name is never counted, and a `//` or `/*`
 * inside a string (a URL) cannot hide a real call after it on the same line. The definition is a
 * function declaration, not a call, and a longer name that ends in a factory's is another identifier.
 * A call through a module object (`factory.getOrCreateEditorSession(...)`) is counted like a bare one.
 */
function factoryCalls(sourceFile: ts.SourceFile): FactoryCall[] {
  const calls: FactoryCall[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      const fn = FACTORIES.find((factory) => factory === name);
      if (fn !== undefined) calls.push({ fn, args: node.arguments.length });
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return calls;
}

/** The trees of `files` under `rootDir`, in their order, from one parser. */
function parseFiles(rootDir: string, files: readonly string[]): Promise<ts.SourceFile[]> {
  return parseSources(
    files.map((file) => ({
      path: file,
      text: readFileSync(join(rootDir, file), "utf8"),
      // By extension: a `.ts` file parsed as TSX would misread an angle-bracket cast (`<T>value`).
      kind: file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    })),
  );
}

interface UnposturedCall {
  file: string;
  fn: (typeof FACTORIES)[number];
}

/** Every call of a factory that passes fewer than three arguments, in every source under `rootDir`. */
async function findUnposturedCalls(rootDir: string): Promise<UnposturedCall[]> {
  const files = listSources(rootDir);
  const trees = await parseFiles(rootDir, files);
  return files.flatMap((file, index) =>
    factoryCalls(trees[index])
      .filter((call) => call.args < FACTORY_CONTEXT_ARGUMENT[call.fn])
      .map((call) => ({ file, fn: call.fn })),
  );
}

/**
 * Every call allowed to open a provider without the execution context, with the exact number of such
 * calls the file may have. Each is a capability-only read that never calls `connect()`, so no handle is
 * opened and no posture applies; anything else is a bug (pass `editorExecutionContext`).
 */
const UNPOSTURED_ALLOWLIST: Record<string, { calls: number; reason: string }> = {};

const UNPOSTURED = await findUnposturedCalls(SRC_DIR);

describe("control 3.17: every provider factory call opens under the server-derived file-access posture", () => {
  // Parses every file under src/, which is 1.1s to 1.3s alone with coverage and 9.7s to 13.6s
  // under a 15% CPU quota, past bun's 5s default, so it carries its own bound.
  test(
    "the scan found the real call sites, so it is not vacuously green",
    async () => {
      // A path or parse bug that found fewer calls would pass every assertion below. The API cores, the test
      // connection core, the library's provider and the factory call the session openers 14 times (measured in M18a,
      // #3204), so the total number of calls (postured and not) may not fall below that.
      const total = (await parseFiles(SRC_DIR, listSources(SRC_DIR))).reduce(
        (sum, sourceFile) => sum + factoryCalls(sourceFile).length,
        0,
      );
      expect(total).toBeGreaterThanOrEqual(14);
    },
    platformTimeoutMs(40_000),
  );

  test("no file outside the allowlist calls a factory without the posture", () => {
    const offenders = UNPOSTURED.filter((call) => UNPOSTURED_ALLOWLIST[call.file] === undefined).map(
      (call) => `${call.file}: ${call.fn}`,
    );
    expect(offenders).toEqual([]);
  });

  test("each allowlisted file has exactly the number of unpostured calls its reason covers", () => {
    // H10 guard: an allowlist entry is not satisfied by the file merely being named. A file allowed
    // one unpostured call that grows a second is red here, and a file whose unpostured call was given
    // the posture (so the count drops to zero) must leave the allowlist.
    for (const [file, { calls }] of Object.entries(UNPOSTURED_ALLOWLIST)) {
      const actual = UNPOSTURED.filter((call) => call.file === file).length;
      expect([file, actual]).toEqual([file, calls]);
    }
  });
});

describe("the census detector, proven in both directions on scratch sources", () => {
  const scratch = mkdtempSync(join(tmpdir(), "libredb-posture-census-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  /** The unpostured calls the detector finds in one scratch file holding `source`. */
  function detect(source: string): Promise<UnposturedCall[]> {
    const dir = mkdtempSync(join(scratch, "case-"));
    writeFileSync(join(dir, "route.ts"), source);
    return findUnposturedCalls(dir);
  }

  test.each([
    ["a bare call", "const p = await getOrCreateEditorSession(connection);"],
    ["a call with two arguments over several lines", "const p = await openEngineOnce(\n  connection,\n  {},\n);"],
    ["a call through a module object", "const p = await factory.getOrCreateEditorSession(connection, {});"],
    [
      "a read-only statement session open without the context",
      "const s = await getOrCreateReadOnlyStatementSession(connection, engine);",
    ],
    ["a metadata session open without the context", "const p = await getOrCreateMetadataSession(connection, {});"],
    [
      "a call after a URL string on the same line",
      'const docs = "https://example.test/x"; const p = await getOrCreateEditorSession(connection);',
    ],
    [
      "a call between strings that hold a block-comment opener and closer",
      'const open = "src/*"; getOrCreateEditorSession(connection); const close = "*/";',
    ],
  ])("%s is found", async (_label, source) => {
    expect(await detect(source)).toHaveLength(1);
  });

  test.each([
    [
      "a call with the posture",
      "const p = await getOrCreateEditorSession(connection, {}, editorExecutionContext(s, connection));",
    ],
    [
      "a read-only statement session open with the posture",
      "const s = await getOrCreateReadOnlyStatementSession(connection, engine, execution);",
    ],
    ["a call in a line comment", "// const p = await getOrCreateEditorSession(connection);"],
    ["a call in a doc comment", "/**\n * const p = await getOrCreateEditorSession(connection);\n */"],
    ["a call named inside a string", 'const hint = "getOrCreateEditorSession(connection)";'],
    ["a call named inside a template literal", "const hint = `use getOrCreateEditorSession(connection)`;"],
    ["the definition", "export async function getOrCreateEditorSession(connection: unknown) { return connection; }"],
    ["a longer name that ends in the factory's", "const p = await myGetOrCreateEditorSession(connection);"],
  ])("%s is not found", async (_label, source) => {
    expect(await detect(source)).toEqual([]);
  });
});
