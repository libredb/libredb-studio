/**
 * Qdrant's documentation corpus read by the console grammar: Qdrant's describe moved out of the shared test
 * tests/unit/db/console/corpus.test.ts, with its titles, describe path, inputs and assertions kept, and the route
 * fixture reads, the full-table dialect, `requestToken` and the tally it reads copied. The 257 blocks of
 * tests/fixtures/vector/corpus/qdrant-docs.json are read against Qdrant's own dialect (`QDRANT_CONSOLE`) over the
 * provider's 17-route v1 table, and over the full route fixture under the same dialect with every method the full
 * table names. The grammar's rules over one corpus, on Bun and Node, stay in the shared test on the stand-in
 * dialects. Qdrant's switch removes tests/unit/db/qdrant/ whole and names these titles in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConsoleDialectSpec } from "@/lib/db/console/dialect";
import { QDRANT_CONSOLE, QDRANT_ROUTES } from "@/lib/db/providers/vector/qdrant/routes";
import { type CorpusCase, type CorpusTable, corpusOutcomes } from "../../../helpers/console-corpus";
import { type FixtureRouteJson, type RouteTableJson, standInRoutes } from "../../../helpers/qdrant-routes";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "fixtures", "vector");
const readJson = <T>(...path: string[]): T => JSON.parse(readFileSync(join(FIXTURES, ...path), "utf8")) as T;

const qdrantV1Table = readJson<RouteTableJson>("routes", "qdrant-v1.json");
const qdrantFullTable = readJson<RouteTableJson>("routes", "qdrant-full.json");
const v1Ops = new Set(qdrantV1Table.routes.map((route) => route.op));

/** Every method the full Qdrant table names, so a documentation block is never refused for its method alone. */
const QDRANT_FULL_CONSOLE: ConsoleDialectSpec = {
  ...QDRANT_CONSOLE,
  methods: [...new Set(qdrantFullTable.routes.map((route) => route.method))],
};

const TABLES: Readonly<Record<string, CorpusTable>> = {
  qdrant: { spec: QDRANT_CONSOLE, routes: QDRANT_ROUTES },
  "qdrant-full": {
    spec: QDRANT_FULL_CONSOLE,
    routes: standInRoutes(qdrantFullTable, (route: FixtureRouteJson) => (v1Ops.has(route.op) ? "read" : "write")),
  },
};

const docs = readJson<{ blocks: { file: string; text: string }[] }>("corpus", "qdrant-docs.json").blocks;

const CASES: readonly CorpusCase[] = [
  ...docs.map((block) => ({ name: `qdrant-full/${block.file}`, table: "qdrant-full", text: block.text, full: true })),
  ...docs.map((block) => ({ name: `qdrant/${block.file}`, table: "qdrant", text: block.text, full: true })),
];

/**
 * The first token of a block's first line that is neither blank nor a comment: a method when the block opens with a
 * request line, anything else when the block is a fragment, which the grammar refuses whatever reason it names.
 */
const requestToken = (text: string): string => {
  const line = text
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item !== "" && !QDRANT_CONSOLE.commentMarkers.some((marker) => item.startsWith(marker)));
  return line?.split(/\s+/)[0] ?? "";
};

const inBun = corpusOutcomes(TABLES, CASES);
const tally = (prefix: string) => {
  const counts: Record<string, number> = {};
  for (const entry of inBun.filter((item) => item.name.startsWith(prefix)))
    counts[entry.verdict] = (counts[entry.verdict] ?? 0) + 1;
  return counts;
};

describe("the Qdrant documentation blocks", () => {
  test("257 blocks: 227 accepted against the full route table and 30 refused by name", () => {
    expect(docs.length).toBe(257);
    const full = tally("qdrant-full/");
    expect(full.accepted).toBe(227);
    expect(257 - full.accepted).toBe(30);
  });

  test("against the 17-route v1 table: 82 accepted, 155 refused as routes v1 does not run, 20 refused by the grammar", () => {
    expect(qdrantV1Table.routes.length).toBe(17);
    const methods = new Set(qdrantFullTable.routes.map((route) => route.method));
    const outcomes = inBun.filter((entry) => entry.name.startsWith("qdrant/"));
    expect(outcomes.length).toBe(docs.length);
    const buckets = { accepted: 0, notRun: 0, grammar: 0 };
    outcomes.forEach((entry, index) => {
      if (entry.verdict === "accepted") buckets.accepted += 1;
      else if (entry.verdict === "unknown-route") buckets.notRun += 1;
      else if (entry.verdict === "unknown-method" && methods.has(requestToken(docs[index].text))) buckets.notRun += 1;
      else buckets.grammar += 1;
    });
    // An earlier count was 81, 155 and 21, taken before query keys were declared per route: the optimizations
    // block with ?with=queued,completed is accepted now, because with is a key that route declares, and the one
    // ?wait=true block refused then for its key is a PUT, which the v1 table refuses first as a route it does not run.
    expect(buckets).toEqual({ accepted: 82, notRun: 155, grammar: 20 });
  });
});
