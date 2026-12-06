/**
 * A declared trailing limit clause is anchored as a whole, at its start and at the statement's end, in a bounded Node
 * child (src/lib/db/utils/query-limiter.ts, `clausePattern`; docs/providers/CONTRACT.md, clause S-6).
 *
 * The schema admits a clause whose source holds a top-level alternative, `\s+A\s*$|\s+B\s*$`, so the limiter cannot
 * anchor only the first alternative behind a character that is not whitespace: every later alternative would then be
 * tried from every position of a whitespace run, in time quadratic in the run's length, and an earlier alternative that
 * does not end in `\s*$` would match in the middle of a statement and strip the text after it. Each child plants such a
 * clause in the grammar facts of the SDK's minimal manifest, as a declaration states it, handed to the child as data and
 * composed there by Studio's own composer (`grammarFromFacts`), and limits under that grammar as an engine record's
 * reader does (`applyLimitUnderGrammar`). LibreDB's generated row stood here before it, the last legacy engine, moved
 * into its provider package (#3182). Without the whole-pattern
 * anchor the first case reads a million spaces for minutes, so the spawn timeout kills the child within seconds and the
 * case fails by its exit, and the second answers a statement with ` = 1` dropped. The child holds a referenced
 * interval, so it cannot exit early (tests/helpers/bounded-node-child.ts).
 *
 * Each case answers whether the limiter gave the statement as written with the bound appended after it, the
 * answer a statement gets where no declared clause matches it, and the answer's tail.
 * tests/unit/db/query-limiter.test.ts and tests/unit/db/bounded-limiter.test.ts hold every shipped clause's answers, in
 * the test process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { grammarFromFacts } from "@/lib/db/sql-grammar";
import type { applyLimitUnderGrammar } from "@/lib/db/utils/query-limiter";
import { type BoundedChild, boundedChild } from "../../helpers/bounded-node-child";

interface ChildDeps {
  readonly applyLimitUnderGrammar: typeof applyLimitUnderGrammar;
  readonly grammarFromFacts: typeof grammarFromFacts;
  readonly FACTS: Parameters<typeof grammarFromFacts>[0];
}

interface ClauseReport {
  readonly limited: boolean;
  readonly appended: boolean;
  readonly tail: string;
}

const SOURCE = path.join(import.meta.dir, "..", "..", "..", "src");

/** The SDK's minimal manifest, whose engine's grammar facts each child plants its clause in. */
const MINIMAL_MANIFEST = path.join(
  SOURCE,
  "..",
  "packages",
  "provider-sdk",
  "tests",
  "fixtures",
  "minimal-manifest.json",
);

/** A data module of the minimal manifest's grammar facts with `source` as its one trailing limit clause, flags `i`. */
function plantedFacts(source: string): string {
  const manifest = JSON.parse(readFileSync(MINIMAL_MANIFEST, "utf8")) as {
    engines: { sqlText: { grammar: Record<string, unknown> } }[];
  };
  const facts = { ...manifest.engines[0]?.sqlText.grammar, trailingLimitClauses: [{ source, flags: "i" }] };
  return `export const FACTS = ${JSON.stringify(facts)};\n`;
}

/** A child whose grammar declares the one clause `source`, answering the limit of the statement its case names. */
function childPlanting(label: string, source: string): BoundedChild {
  return boundedChild({
    label,
    imports: [
      { from: path.join(SOURCE, "lib", "db", "utils", "query-limiter.ts"), names: ["applyLimitUnderGrammar"] },
      { from: path.join(SOURCE, "lib", "db", "sql-grammar", "index.ts"), names: ["grammarFromFacts"] },
      { from: "planted:grammar-facts", names: ["FACTS"] },
    ],
    runCase: (deps: ChildDeps, name: string): ClauseReport => {
      const text =
        name === "long-whitespace" ? `SELECT 1${" ".repeat(1_000_000)}C` : "SELECT * FROM t WHERE x NOWAIT = 1";
      const limited = deps.applyLimitUnderGrammar(text, 10, 0, deps.grammarFromFacts(deps.FACTS));
      return {
        limited: limited.wasLimited,
        appended: limited.sql === `${text} LIMIT 10`,
        tail: limited.sql.slice(-30),
      };
    },
    heapLimitMiB: 256,
    timeoutMs: 10_000,
    stubs: [{ specifier: "planted:grammar-facts", source: plantedFacts(source) }],
  });
}

const alternatives = childPlanting("limiter-clause-alternatives", String.raw`\s+A\s*$|\s+B\s*$`);
const midStatement = childPlanting("limiter-clause-mid-statement", String.raw`\s+NOWAIT|\s+SKIP\s+LOCKED\s*$`);

beforeAll(async () => {
  await alternatives.build();
  await midStatement.build();
});

afterAll(() => {
  alternatives.remove();
  midStatement.remove();
});

describe("a declared trailing limit clause in a bounded child", () => {
  test("a clause with a top-level alternative is anchored at its start, so a long whitespace run is read in linear time", async () => {
    expect(await alternatives.run<ClauseReport>("long-whitespace")).toEqual({
      limited: true,
      appended: true,
      tail: `${" ".repeat(20)}C LIMIT 10`,
    });
  }, 20_000);

  test("a clause with a top-level alternative is anchored at the statement's end, so an alternative that does not end it strips nothing", async () => {
    expect(await midStatement.run<ClauseReport>("mid-statement")).toEqual({
      limited: true,
      appended: true,
      tail: "SELECT * FROM t WHERE x NOWAIT = 1 LIMIT 10".slice(-30),
    });
  }, 20_000);
});
