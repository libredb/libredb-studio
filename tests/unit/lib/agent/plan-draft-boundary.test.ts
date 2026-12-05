import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The boundary that keeps the plan-draft reader reachable from a browser (#396).
 *
 * The rail has to read a plan run's deliverable with the SAME reader the server records
 * it with — a second, fence-blind reading in the browser is what let the two disagree
 * about whether a run refused. The obvious way to arrange that was to import
 * `plan-statement.ts`, which was checked, found to import only zod and pure SQL
 * helpers, and called client-safe.
 *
 * It was not. `zod` v4 probes `new Function("")` at module load to decide whether it may
 * compile validators, and a browser under a strict `script-src` fires
 * `securitypolicyviolation` even though zod catches the throw. Every page rendering an
 * agent run took a CSP violation, and nothing caught it until an end-to-end run in a
 * real browser did — six local gates and twenty CI checks all passed.
 *
 * The lesson is not "do not import server code". It is that a module's DIRECT imports
 * were inspected and the TRANSITIVE cost is what the policy measures. So the boundary is
 * pinned here rather than described in a comment: `plan-draft.ts` may import nothing but
 * types and the fence-tag predicate, and the next dependency added to it fails this test
 * instead of a browser.
 */

// Anchored to this file, not to process.cwd(): this read happens at module scope, so a runner
// that launched the file from anywhere but the repository root would kill it before a test ran.
const ROOT = path.resolve(import.meta.dir, "../../../..");

const SOURCE = fs.readFileSync(path.join(ROOT, "src/lib/agent/plan-draft.ts"), "utf8");

/** The SDK's SQL grammar facts, by package name, and the directory its `exports` entry resolves into. */
const SDK_SQL = "@libredb/provider-sdk/sql";
const SDK_DIRECTORY = "packages/provider-sdk";
const SDK_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, SDK_DIRECTORY, "package.json"), "utf8")) as {
  exports: Record<string, string>;
};
const SDK_SQL_SOURCE = "packages/provider-sdk/src/sql/";

/** Every module specifier the file imports, type-only imports included. */
const specifiers = (source: string): readonly string[] =>
  [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);

/** Every module specifier the file imports or re-exports from, type-only lines included. */
const reachedSpecifiers = (source: string): readonly string[] =>
  [...source.matchAll(/^(?:import|export)\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);

/**
 * What the reader is allowed to reach.
 *
 * Deliberately an exact set and not a prefix rule. "Anything under `@/lib/sql`" would
 * have admitted the grammar and span readers, which are pure today and are one commit
 * away from not being — and admitting a module because of where it sits is the same
 * reasoning that admitted the guard.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  "@/lib/sql/fence-tags",
  "@/lib/types",
  /*
    Added when the unfenced reader stopped cutting statements at a blank line and started cutting
    them where the SQL ends, which needs a scanner that knows about strings, comments and
    dollar-quoting.

    Admitted on the ONE ground this file accepts: it imported nothing at all, which the test below
    asserted rather than this comment claiming. It is now core's re-export of the SDK's statement
    splitter, so its one specifier is `@libredb/provider-sdk/sql`, every file of whose entry the test
    below holds to value imports of its own directory. That matters more here than "it is pure today",
    because the lesson recorded above is precisely that direct imports were inspected and the
    transitive cost is what the policy measures — and a specifier list for THIS file cannot see a
    dependency the splitter gains later.
  */
  "@/lib/sql/statement-splitter",
  /*
    Added when the unfenced cut started reading the CONNECTION'S dialect instead of the
    compatibility default. Where a statement ends is exactly what this record decides, and its
    answers differ on shipped engines — `//` is a line comment in CQL and ClickHouse and an
    operator name or a syntax error everywhere else — so a draft whose comment carried a `;` was
    cut at that `;` and the run recorded half its statement.

    Admitted on the same ground as the splitter, and the ground is already MEASURED here rather
    than argued: the closure test below walks `./statement-splitter` and finds `./grammar` in it
    with `@/lib/types` as its only reach, then asserts that reach is type-only. So this specifier
    adds nothing to the browser bundle that the previous entry had not already brought — the
    module was one hop away and is now zero. Since the SQL grammar facts moved to
    `@libredb/provider-sdk/sql`, the splitter no longer reaches `./grammar` at all; this entry's own
    reach is the registry, whose closure the same test walks.
  */
  "@/lib/sql/grammar",
]);

describe("the plan-draft reader stays reachable from a browser", () => {
  test("it imports nothing outside the allowed set", () => {
    expect(specifiers(SOURCE).filter((specifier) => !ALLOWED.has(specifier))).toEqual([]);
  });

  test("everything the splitter reaches is a pure SQL reader, so admitting it costs nothing transitively", () => {
    /*
      The half the allowlist cannot check. This file reads `plan-draft.ts`'s own specifiers, so a
      dependency added to `statement-splitter.ts` would leave that list unchanged and this
      boundary green while the browser pays for it — which is the exact shape of the zod incident
      the header describes.

      This used to assert ZERO imports, which was the stronger property. S1 spent it deliberately:
      the splitter was walking spans itself, disagreeing with every other reader about which `;` is
      code, and one shape yielded a runnable bare `DROP` fragment — so it now reads through
      `spans.ts` under a `grammar.ts` record. Zero is therefore replaced by the CLOSURE, computed
      here rather than named at one level: every module reachable from the splitter must be one of
      these readers, whose own only reach is a TYPE-ONLY import of the shared type module. That
      is checked below, so a value import appearing anywhere in the closure fails this test rather
      than a browser. `./words` joined it with #1312: a procedural body is found by its code
      words, and that reader reaches nothing but the other two. `./operative-keyword` and the
      `./leading-keyword` it reads joined it with SF-046: a T-SQL MERGE keeps its `;`, and the
      statement is a MERGE by its operative keyword; both reach only the readers above.
      `./parenthesised` joined it when the confirmation gate went linear: the CTE list reader remembers where
      each parenthesised run closes, and that memory reaches only `./spans` and `./words`.
      `./grammar` left it when the grammar facts' type and default moved to `@libredb/provider-sdk/sql`: the
      readers now take both from the SDK, so the splitter reaches neither the registry nor `@/lib/types`.
      The splitter and the four readers it reached left core for the SDK's sql entry, and core's
      `statement-splitter.ts` re-exports the splitter from it, so the walk reads re-export lines as well
      as imports and finds the entry alone; the entry's files are walked with the registry below, which
      holds each of them to value imports of its own directory.
    */
    const read = (specifier: string) =>
      fs.readFileSync(path.join(ROOT, "src/lib/sql", `${specifier.replace("./", "")}.ts`), "utf8");

    const closure = new Set<string>();
    const pending = ["./statement-splitter"];
    while (pending.length > 0) {
      const current = pending.pop() as string;
      for (const specifier of reachedSpecifiers(read(current))) {
        if (closure.has(specifier)) continue;
        closure.add(specifier);
        if (specifier.startsWith("./")) pending.push(specifier);
      }
    }

    expect([...closure].sort()).toEqual(["@libredb/provider-sdk/sql"]);
    // The one member is the SDK's sql entry, walked with the registry below. The shared grammar
    // building blocks import nothing.
    const shared = fs.readFileSync(path.join(ROOT, "src/lib/db/sql-grammar/shared.ts"), "utf8");
    expect(specifiers(shared)).toEqual([]);

    // The SQL grammar registry joined the closure when `grammar.ts` started reading each engine's row from it (engine
    // contract spec 5.3). Its own closure is walked here, re-exports included and type-only lines left out: every
    // module it reaches is the registry, the generated SQL text it composes each row from, the function table lookup,
    // an engine's `sql-grammar` function module, or the one leaf an engine module may import, and that leaf
    // imports nothing at all (docs/providers/CONTRACT.md, clause M-78). The type-id check joined it with FND-1: the
    // registry refuses a value outside the type-id union through `typeIdRow`, and the check reaches only its refusal
    // sentences and through them the one-line quote, which imports nothing, the compatibility table, the engine catalog it reads the shipped engines from, the
    // connection flags module it reads three records from, the error classes and the error codes, each named below
    // with its exact value imports. The SDK's SQL grammar facts joined it when the engine rows started importing the
    // compatibility default from `@libredb/provider-sdk/sql`: the specifier resolves through the package's `exports`,
    // and each file it reaches value-imports only files of its own directory. The grammar compiler and the canonical
    // JSON text it compares a fact with its absent reading by are the SDK's since they moved there, so the registry
    // reaches them through the same entry.
    const valueSpecifiers = (source: string): readonly string[] =>
      [...source.matchAll(/^(?:import|export)\s(?!type\s)[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
    const resolve = (specifier: string, from: string): string => {
      if (specifier === SDK_SQL) return path.posix.join(SDK_DIRECTORY, SDK_MANIFEST.exports["./sql"]);
      const base = specifier.startsWith("@/")
        ? `src/${specifier.slice(2)}`
        : path.posix.join(path.posix.dirname(from), specifier);
      return fs.existsSync(path.join(ROOT, `${base}.ts`)) ? `${base}.ts` : `${base}/index.ts`;
    };
    const LEAVES = new Set(["src/lib/is-record.ts"]);
    const COMPOSITION = new Set(["src/lib/db/engine-catalog/sql-text.generated.ts", "src/lib/db/function-table.ts"]);
    const TYPE_ID_CHECK: Readonly<Record<string, readonly string[]>> = {
      "src/lib/db/type-id.ts": ["./compatibility", "./errors", "./type-id-sentences", "./type-id-sentences"],
      "src/lib/db/type-id-sentences.ts": ["@/lib/one-line-quote"],
      "src/lib/one-line-quote.ts": [],
      "src/lib/db/errors.ts": ["@/lib/api/error-codes"],
      "src/lib/db/compatibility.ts": [
        "./engine-catalog/catalog.generated",
        "./engine-catalog/connection-flags.generated",
      ],
      "src/lib/db/engine-catalog/catalog.generated.ts": [],
      "src/lib/db/engine-catalog/connection-flags.generated.ts": [],
      "src/lib/api/error-codes.ts": [],
    };
    const registry = new Set<string>();
    const walk = ["src/lib/db/sql-grammar/index.ts"];
    while (walk.length > 0) {
      const file = walk.pop() as string;
      if (registry.has(file)) continue;
      registry.add(file);
      const source = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const specifier of valueSpecifiers(source)) walk.push(resolve(specifier, file));
    }
    const outside = [...registry].filter(
      (file) =>
        !file.startsWith("src/lib/db/sql-grammar/") &&
        !(file.startsWith("src/lib/db/providers/") && /(?:^|[/-])sql-grammar\.ts$/.test(file)) &&
        !LEAVES.has(file) &&
        !COMPOSITION.has(file) &&
        !Object.hasOwn(TYPE_ID_CHECK, file) &&
        !file.startsWith(SDK_SQL_SOURCE),
    );
    expect(outside).toEqual([]);
    const sdkFiles = [...registry].filter((file) => file.startsWith(SDK_SQL_SOURCE));
    // The entry re-exports the shared SQL writing vocabulary and the functions it names, the shared migration DDL
    // vocabulary, the declared column types collector, the span and word readers, the statement splitter with the
    // leading and operative keyword readers and the parenthesised run reader, the grammar compiler and its canonical
    // JSON text, beside the grammar facts, each a module that imports only modules of its own directory.
    expect(sdkFiles.sort()).toEqual([
      `${SDK_SQL_SOURCE}canonical-json.ts`,
      `${SDK_SQL_SOURCE}column-types.ts`,
      `${SDK_SQL_SOURCE}grammar-facts.ts`,
      `${SDK_SQL_SOURCE}grammar.ts`,
      `${SDK_SQL_SOURCE}index.ts`,
      `${SDK_SQL_SOURCE}leading-keyword.ts`,
      `${SDK_SQL_SOURCE}migration-ddl.ts`,
      `${SDK_SQL_SOURCE}operative-keyword.ts`,
      `${SDK_SQL_SOURCE}parenthesised.ts`,
      `${SDK_SQL_SOURCE}spans.ts`,
      `${SDK_SQL_SOURCE}sql-writing.ts`,
      `${SDK_SQL_SOURCE}statement-splitter.ts`,
      `${SDK_SQL_SOURCE}words.ts`,
    ]);
    for (const file of sdkFiles) {
      for (const specifier of valueSpecifiers(fs.readFileSync(path.join(ROOT, file), "utf8"))) {
        expect(resolve(specifier, file).startsWith(SDK_SQL_SOURCE)).toBe(true);
      }
    }
    for (const [file, imports] of Object.entries(TYPE_ID_CHECK)) {
      expect(registry.has(file)).toBe(true);
      expect(valueSpecifiers(fs.readFileSync(path.join(ROOT, file), "utf8"))).toEqual(imports);
    }
    // No engine module: PostgreSQL's completion quoting, the last the grammar registry imported, left with PostgreSQL
    // for its provider package (#3177).
    expect([...registry].filter((file) => file.startsWith("src/lib/db/providers/")).sort()).toEqual([]);
    for (const file of COMPOSITION) {
      expect(registry.has(file)).toBe(true);
      expect(valueSpecifiers(fs.readFileSync(path.join(ROOT, file), "utf8"))).toEqual([]);
    }
    for (const leaf of LEAVES) {
      expect(valueSpecifiers(fs.readFileSync(path.join(ROOT, leaf), "utf8"))).toEqual([]);
    }
  });

  test("it does not reach the statement guard, which is where zod enters", () => {
    // Named explicitly as well as excluded by the set above, because this is the
    // specific import that shipped an eval probe to the browser and the one a future
    // reader is most likely to add back for the same good reason.
    //
    // Asserted over the SPECIFIERS and not the file text: this module's own docblock
    // names both the guard and zod, which is the whole point of it, and a text search
    // failed on the explanation rather than on an import.
    const imported = specifiers(SOURCE).join(" ");

    expect(imported).not.toContain("statement-guard");
    expect(imported).not.toContain("zod");
  });

  test("the validation half still holds the guard, so the split moved the reader and not the rule", () => {
    // The other direction of the same boundary: had the guard simply been dropped, this
    // test file would pass while the drafted statement stopped being classified at all.
    const validation = fs.readFileSync(path.join(ROOT, "src/lib/agent/plan-statement.ts"), "utf8");

    expect(validation).toContain("@/lib/db/operations/statement-guard");
  });
});
