/**
 * Druid's page and explain format at its move into its provider package: what Studio's host reads from the package's
 * committed manifest, `libredb-studio-plugins/providers/druid/libredb-provider.json`, held to what the legacy `DruidProvider` answered
 * at 0ebdf19d0, the parent of the move.
 *
 * The legacy provider wrote the page into a statement itself (`prepareQuery`, the SQL base's limiter with one
 * override: a statement that ends in an OFFSET with no LIMIT was left as written, since Druid refuses
 * `OFFSET n LIMIT m`). Studio's host now writes it (`prepareHostPage`) from the manifest's `sqlText.paging` under the
 * manifest's grammar, so the legacy titles of tests/integration/db/druid-provider.test.ts's "query preparation" block
 * are held here, byte for byte, over the paging the manifest declares. The legacy provider's declared explain format is
 * the manifest's `editor.explainFormat`, whose plan the package's own functions build and draw, the two the manifest
 * names under `editor.plan` (the package's tests/unit/plan.test.ts holds them).
 *
 * A package test cannot hold this: a provider package's tests import no Studio module (tests/unit/package-imports.test.ts),
 * and the page writer is Studio's. The file goes with the package when Druid leaves the repository.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { composeHostPaging, type HostPaging, prepareHostPage } from "@/lib/db/host-paging";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import type { SqlTextEntry } from "@/lib/db/engine-catalog/projection";
import type { QueryPrepareOptions } from "@/lib/db/types";
import { bundledPackage } from "../../../../scripts/bundled-set.mjs";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
const MANIFEST_FILE = bundledPackage(ROOT, "provider-druid").manifestFile;

const manifest = JSON.parse(readFileSync(MANIFEST_FILE, "utf8")) as ProviderManifest;
const [engine] = manifest.engines;

/**
 * Druid's host paging, as the served catalog composes it: its register row reviewed the grammar its manifest declares
 * (the package's tests/unit/grammar.test.ts holds the grammar to the row's digest), and Studio reads its text as SQL.
 */
function druidPaging(): HostPaging {
  const paging = composeHostPaging(
    engine?.sqlText?.paging,
    grammarFromFacts(engine?.sqlText?.grammar as SqlTextEntry["grammar"]),
    { reviewedGrammar: true, readsSqlText: engine?.sqlText?.readsSqlText === true },
  );
  if (paging === null) throw new Error("Druid's manifest declares no host paging Studio writes.");
  return paging;
}

/** The page Studio writes into `statement` for Druid, in the shape the legacy `prepareQuery` answered. */
function prepareQuery(statement: string, options: QueryPrepareOptions = {}) {
  return prepareHostPage(druidPaging(), statement, options);
}

describe("DruidProvider explain", () => {
  test("the declared format is the manifest's, and the manifest names the package's plan functions for it", () => {
    // The manifest states the format as text, and the two functions that build and draw its plan by name.
    expect(engine?.editor.explainFormat).toBe("druid-native");
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
  });
});

describe("DruidProvider query preparation", () => {
  test("applies the external row limit to a plain SELECT", () => {
    const prepared = prepareQuery('SELECT * FROM "libredb_demo"', { limit: 25 });

    expect(prepared.query).toBe('SELECT * FROM "libredb_demo" LIMIT 25');
    expect(prepared.wasLimited).toBe(true);
    expect(prepared.limit).toBe(25);
  });

  // Druid's override only decides whether the shared limiter's answer survives, so
  // it inherits the comment tolerance rather than implementing any of its own (#275).
  test("applies the external row limit to a comment-led SELECT", () => {
    const prepared = prepareQuery('-- annotated\nSELECT * FROM "libredb_demo"', { limit: 25 });

    expect(prepared.query).toBe('-- annotated\nSELECT * FROM "libredb_demo" LIMIT 25');
    expect(prepared.wasLimited).toBe(true);
  });

  test("keeps a trailing semicolon, which Druid accepts", () => {
    const prepared = prepareQuery('SELECT * FROM "libredb_demo";', { limit: 25 });

    expect(prepared.query).toBe('SELECT * FROM "libredb_demo" LIMIT 25;');
  });

  test.each([
    ["OFFSET as the last clause", "SELECT id FROM libredb_demo ORDER BY __time OFFSET 2"],
    ["OFFSET followed by a semicolon", "SELECT id FROM libredb_demo ORDER BY __time OFFSET 2;"],
    ["OFFSET padded with whitespace", "SELECT id FROM libredb_demo OFFSET 2  "],
  ])("leaves a statement ending in %s untouched", (_label, sql) => {
    // Live-verified: `SELECT id FROM libredb_demo OFFSET 2 LIMIT 3` answers 400
    // "'OFFSET start LIMIT count' is not allowed under the current SQL
    // conformance level". Same bias as ClickHouse's trailing-clause case -
    // rewriting wrongly fails the query outright, while leaving it alone only
    // returns more rows.
    const prepared = prepareQuery(sql, { limit: 25 });

    expect(prepared.query).toBe(sql);
    expect(prepared.wasLimited).toBe(false);
    expect(prepared.limit).toBe(25);
  });

  // #280. This override reads `analyzeQuery`'s `hasOffset`, which was anchored at
  // the end of the raw text: a trailing comment hid the OFFSET, the shared limiter
  // appended a bound, and Druid answered 400. It inherits the fix rather than
  // implementing one - the point of routing the decision through the shared probe.
  test.each([
    ["OFFSET before a line comment", "SELECT id FROM libredb_demo ORDER BY __time OFFSET 2 -- paged"],
    ["OFFSET before a semicolon and a comment", "SELECT id FROM libredb_demo OFFSET 2; -- paged"],
  ])("leaves a statement ending in %s untouched", (_label, sql) => {
    const prepared = prepareQuery(sql, { limit: 25 });

    expect(prepared.query).toBe(sql);
    expect(prepared.wasLimited).toBe(false);
  });

  test("bounds a statement ending in a comment, before the comment", () => {
    const prepared = prepareQuery('SELECT * FROM "libredb_demo" -- daily check', { limit: 25 });

    expect(prepared.query).toBe('SELECT * FROM "libredb_demo" LIMIT 25 -- daily check');
    expect(prepared.wasLimited).toBe(true);
  });

  test("still limits a statement that merely mentions an offset column", () => {
    const sql = "SELECT offset_minutes FROM libredb_demo WHERE region = 'emea'";

    const prepared = prepareQuery(sql, { limit: 25 });

    expect(prepared.query).toBe(`${sql} LIMIT 25`);
    expect(prepared.wasLimited).toBe(true);
  });

  test("preserves a LIMIT the user wrote, with or without an OFFSET after it", () => {
    // `LIMIT 5 LIMIT 25` is a syntax error; the shared limiter never produces it
    // because it leaves an existing LIMIT alone.
    const withOffset = prepareQuery("SELECT id FROM libredb_demo LIMIT 3 OFFSET 2", { limit: 25 });
    const withoutOffset = prepareQuery("SELECT id FROM libredb_demo LIMIT 3", { limit: 25 });

    expect(withOffset.query).toBe("SELECT id FROM libredb_demo LIMIT 3 OFFSET 2");
    expect(withOffset.wasLimited).toBe(false);
    expect(withoutOffset.query).toBe("SELECT id FROM libredb_demo LIMIT 3");
    expect(withoutOffset.wasLimited).toBe(false);
  });

  // The limiter reads the statement under the Druid SQL grammar row, so an array literal holding a `]`, a quoted name
  // ending in a backslash and a `//` comment end where Druid ends them, and the bound is written after the first two
  // and before the third. The compatibility default left the first two unbounded and wrote the bound into the comment.
  test.each([
    ["an array literal holding a close bracket", "SELECT ARRAY_OFFSET(ARRAY['a]b'], 0) AS a FROM libredb_demo", ""],
    ["a quoted name ending in a backslash", 'SELECT id AS "x\\" FROM libredb_demo', ""],
    ["a trailing // comment", "SELECT id FROM libredb_demo", " // daily check"],
  ])("bounds a read with %s", (_label, code, comment) => {
    const prepared = prepareQuery(`${code}${comment}`, { limit: 25 });

    expect(prepared.query).toBe(`${code} LIMIT 25${comment}`);
    expect(prepared.wasLimited).toBe(true);
  });

  test.each([
    // Live-verified: `SELECT 1 AS a LIMIT 5 OFFSET 0 ROWS` answers the row, and a LIMIT after it is a 400.
    ["a LIMIT before an OFFSET n ROWS", "SELECT id FROM libredb_demo LIMIT 3 OFFSET 2 ROWS"],
    // `LIMIT ALL` is Calcite's spelling of no bound; a second LIMIT after it is a 400.
    ["LIMIT ALL", "SELECT id FROM libredb_demo LIMIT ALL"],
    // An OFFSET with no LIMIT, spelled with ROWS, is left alone like the bare form above.
    ["an OFFSET n ROWS with no LIMIT", "SELECT id FROM libredb_demo ORDER BY __time OFFSET 2 ROWS"],
  ])("leaves %s untouched", (_label, sql) => {
    const prepared = prepareQuery(sql, { limit: 25 });

    expect(prepared.query).toBe(sql);
    expect(prepared.wasLimited).toBe(false);
  });

  test("paginates with LIMIT n OFFSET m, which is correct Druid SQL in that order", () => {
    const prepared = prepareQuery('SELECT * FROM "libredb_demo"', { limit: 25, offset: 50 });

    expect(prepared.query).toBe('SELECT * FROM "libredb_demo" LIMIT 25 OFFSET 50');
    expect(prepared.wasLimited).toBe(true);
  });

  test("lifts the ceiling for an unlimited export", () => {
    const prepared = prepareQuery('SELECT * FROM "libredb_demo"', { unlimited: true });

    expect(prepared.query).toBe('SELECT * FROM "libredb_demo" LIMIT 100000');
    expect(prepared.limit).toBe(100000);
  });

  test("leaves a statement that is not a SELECT alone", () => {
    const prepared = prepareQuery("INSERT INTO libredb_demo SELECT * FROM libredb_rollup");

    expect(prepared.query).toBe("INSERT INTO libredb_demo SELECT * FROM libredb_rollup");
    expect(prepared.wasLimited).toBe(false);
  });

  test("never appends a limit to an EXPLAIN, so the double-limit syntax error cannot happen", () => {
    // `EXPLAIN PLAN FOR SELECT * FROM libredb_demo LIMIT 500` plans fine, but
    // `... LIMIT 5 LIMIT 500` is a 400. The explain statement is not a SELECT, so
    // the limiter never touches it.
    const prepared = prepareQuery("EXPLAIN PLAN FOR SELECT * FROM libredb_demo LIMIT 5");

    expect(prepared.query).toBe("EXPLAIN PLAN FOR SELECT * FROM libredb_demo LIMIT 5");
    expect(prepared.wasLimited).toBe(false);
  });
});
