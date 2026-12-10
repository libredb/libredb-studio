/**
 * PostgreSQL's agent overlay functions, the ten its declaration names under `agent.overlay.dialect` beside its plan
 * reading's, which ./plan.test.ts reads, held to the answers Studio's own PostgreSQL overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures holds two outputs of Studio's engine dialect oracle at 704cd08d5:
 * its entries over `postgres` (`bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts postgres`), which held
 * the legacy overlay byte for byte (every catalog read per kind and selector, the estimating plan, the statistics probe
 * and the table profile per depth), and its `withoutExtensionOwnershipTest` member, the same catalog reads with the
 * extension ownership tests removed, from the oracle's whole output (golden-engine-dialect.json at that commit). Studio
 * composes the plan, the probe and the profile's aggregate itself from the manifest's data and these functions, so here
 * each function's own answer is read against the entries it decides. Studio hands a catalog composer the literal
 * writer the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalStandard`), and a shape test Studio's
 * table profile constants: the email `LIKE` pattern `%_@_%._%` and a digit run of 9 (`EMAIL_SHAPE` and
 * `DIGIT_RUN_LENGTH` in src/lib/agent/table-profile.ts at 704cd08d5).
 *
 * The retry and the capture cases are those of Studio's overlay and composed statement tests
 * (tests/unit/lib/agent/engine-overlays.test.ts and tests/unit/lib/agent/composed-sql.test.ts at 704cd08d5).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { AgentComposedSqlError, type AgentCatalogKind, type CatalogRows } from "@libredb/provider-sdk/agent";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { literalStandard } from "@libredb/provider-sdk/sql";
import {
  captureBuild,
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  digitRunShapeTest,
  emailShapeTest,
  POSTGRES_FUNCTIONS,
  retryMatches,
  retryRewrite,
  statisticsBuild,
} from "../../src/overlay";
import { pasteReader } from "../../src/paste";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };
import manifestJson from "../../libredb-provider.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;

const golden = legacy.engines.postgres;
const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;
const KINDS = Object.keys(COMPOSERS) as AgentCatalogKind[];

/** Studio's table profile constants, which it passes into the shape tests. */
const EMAIL_SHAPE = "%_@_%._%";
const DIGIT_RUN_LENGTH = 9;

/** A composed statement, or the composer's own refusal as the golden file records it. */
function outcome(compose: () => string): string | { reasonCode: string; message: string } {
  try {
    return compose();
  } catch (error) {
    if (error instanceof AgentComposedSqlError) return { reasonCode: error.reasonCode, message: error.message };
    throw error;
  }
}

describe("PostgreSQL's agent overlay", () => {
  test("the function table serves the ten overlay functions and the typed literal the manifest names, the paste reader, the container and resource discovery functions and the three plan functions under postgres alone, the retry's two among them", () => {
    expect(Object.keys(POSTGRES_FUNCTIONS)).toEqual(["postgres"]);
    expect(Object.keys(POSTGRES_FUNCTIONS.postgres).sort()).toEqual([
      "captureBuild",
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "digitRunShapeTest",
      "discoveredConnection",
      "emailShapeTest",
      "pasteReader",
      // The plan's three functions (./plan.test.ts).
      "planStatement",
      "postgresLiteral",
      "renderPlan",
      "resourceConnection",
      "retryMatches",
      "retryRewrite",
      "statisticsBuild",
      "summarisePlan",
    ]);
    expect(POSTGRES_FUNCTIONS.postgres.catalogColumns).toBe(catalogColumns);
    expect(POSTGRES_FUNCTIONS.postgres.pasteReader).toBe(pasteReader);
  });

  test("catalog reads and the table profile's shape tests are what the legacy golden file records", () => {
    for (const kind of KINDS) {
      const entries = golden.catalogRead[kind];
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind]({ ...entry.selector, kind }, literalStandard)),
        }).toEqual(entry);
      }
    }

    // Each shaped and digit-run count of the pattern profile is the shape test over that column's quoted name.
    const pattern = golden.tableProfile.pattern;
    expect(typeof pattern).toBe("string");
    const shaped = [
      ...String(pattern).matchAll(/count\(CASE WHEN ("[^"]+") (.+?) THEN 1 END\) AS (shaped|digits)_\d+/g),
    ];
    expect(shaped.length).toBe(8);
    for (const [, column = "", , shape] of shaped) {
      const shapeTest =
        shape === "shaped" ? emailShapeTest(column, EMAIL_SHAPE) : digitRunShapeTest(column, DIGIT_RUN_LENGTH);
      expect(String(pattern)).toContain(`count(CASE WHEN ${shapeTest} THEN 1 END) AS ${shape}_`);
    }
  });

  test("the retry's rewrite strips the ownership tests from every read as the legacy golden file records", () => {
    for (const kind of KINDS) {
      const entries = legacy.withoutExtensionOwnershipTest[kind];
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        const composed = COMPOSERS[kind]({ ...entry.selector, kind }, literalStandard);
        const stripped = retryRewrite(composed);
        expect({ selector: entry.selector, sql: stripped }).toEqual(entry);
        // The ownership joins are gone and the fixed list remains. `pg_extension` stays as a schema name in the fixed
        // list (CockroachDB); the JOIN against it is what must disappear.
        expect(stripped, kind).not.toContain("pg_depend");
        expect(stripped, kind).not.toContain("regclass");
        expect(stripped, kind).not.toContain("JOIN pg_extension");
        expect(stripped, kind).toContain("'pg_catalog'");
      }
    }
    // The column read's relkind join sits between the FROM and the WHERE, and survives the rewrite with its aliases.
    const repaired = retryRewrite(catalogColumns({ kind: "columns" }, literalStandard));
    expect(repaired).toContain("kc.relkind AS relkind");
    expect(repaired).toContain("LEFT JOIN pg_catalog.pg_class kc");
    // A statement without the ownership tests is left as it is.
    expect(retryRewrite("SELECT 1")).toBe("SELECT 1");
  });

  test("the catalog read retries once without the extension ownership tests when the server lacks pg_depend or pg_extension", () => {
    // The manifest states the retry by the two names the table serves, as the legacy overlay's retry was
    // `{ matches: isMissingExtensionCatalogError, rewrite: withoutExtensionOwnershipTest }`.
    const engine = manifest.engines[0];
    const catalogRead = engine?.agent?.overlay?.dialect?.catalogRead;
    expect(catalogRead?.retry).toEqual({ matches: "retryMatches", rewrite: "retryRewrite" });
    const table: Record<string, unknown> = POSTGRES_FUNCTIONS.postgres;
    const matches = table[String(catalogRead?.retry?.matches)] as (message: string) => boolean;
    const rewrite = table[String(catalogRead?.retry?.rewrite)] as (sql: string) => string;
    expect([matches, rewrite]).toEqual([retryMatches, retryRewrite]);
    // A server without the extension catalogs refuses each composed read on them; the read Studio sends once more is
    // the rewrite, which names neither, so the second read is not refused for the same reason and no third is sent.
    for (const kind of KINDS) {
      const composed = COMPOSERS[kind]({ kind }, literalStandard);
      expect(matches('relation "pg_depend" does not exist')).toBe(true);
      const retried = rewrite(composed);
      expect(retried, kind).not.toBe(composed);
      expect(retried, kind).not.toContain("pg_depend");
      expect(retried, kind).not.toContain("JOIN pg_extension");
      expect(rewrite(retried), kind).toBe(retried);
    }
    // Any other refusal is the read's answer as it is.
    expect(matches("permission denied for table orders")).toBe(false);
  });

  test("the retry answers an error naming either catalog the ownership tests join, in any case, and nothing else", () => {
    expect(retryMatches('relation "pg_depend" does not exist')).toBe(true);
    expect(retryMatches('relation "PG_EXTENSION" does not exist')).toBe(true);
    expect(retryMatches("permission denied for table orders")).toBe(false);
  });

  test("the legacy dialect's data members are the EXPLAIN prefix, no statistics probe and the measured types", () => {
    expect(golden.estimatingExplain[0]).toEqual({
      sql: "SELECT 1",
      composed: { sql: "EXPLAIN (FORMAT JSON) SELECT 1", mode: "execute" },
    });
    expect(golden.statisticsAvailabilityProbe).toBeNull();
    // `json`, `jsonb`, `xml` and the geometric types keep no distinct count.
    expect(golden.tableProfile.distribution).toContain('count("c_json") AS present_5, count("c_jsonb") AS present_6');
    expect(golden.tableProfile.distribution).not.toContain('count(DISTINCT "c_jsonb")');
  });

  test("a selector narrows with the standard literal the engine's SQL writing names, its quote doubled", () => {
    const sql = catalogStatistics({ kind: "statistics", schema: "public", table: "o'rders" }, literalStandard);
    expect(sql).toContain(
      "AND n.nspname = 'public' AND c.relname = 'o''rders' ORDER BY n.nspname, c.relname, s.attname",
    );
  });
});

describe("statisticsBuild", () => {
  test("keys one estimate per table with its analysed columns; -1 rows and a 0 distinct count are no estimate", () => {
    const byTable = statisticsBuild([
      {
        table_schema: "public",
        table_name: "orders",
        estimated_rows: 1200,
        column_name: "id",
        n_distinct: -1,
        null_frac: 0,
      },
      {
        table_schema: "public",
        table_name: "orders",
        estimated_rows: 1200,
        column_name: "note",
        n_distinct: 0,
        null_frac: 0.5,
      },
      {
        table_schema: "public",
        table_name: "fresh",
        estimated_rows: -1,
        column_name: null,
        n_distinct: null,
        null_frac: null,
      },
    ]);

    expect(byTable.get("public.orders")).toEqual({
      estimatedRows: 1200,
      columns: [
        { column: "id", distinct: -1, nullFraction: 0 },
        { column: "note", distinct: null, nullFraction: 0.5 },
      ],
    });
    // A never-analysed table arrives once with every statistic NULL: present and unknown, not absent.
    expect(byTable.get("public.fresh")).toEqual({ estimatedRows: null, columns: [] });
    expect(byTable.size).toBe(2);
  });
});

/**
 * The catalog capture's kind words are a copy of the mapping the session's own folder counts and listings make
 * (`COUNTS_RELATION_ARM` in src/session.ts), so a relation the agent's inventory calls a view is one the object browser
 * draws under Views (#789 ruling 5a; Studio's core test held the pair while PostgreSQL was a legacy engine). Read from
 * the committed manifest and the session's source text, since the CASE is SQL text, not a value the module exports.
 */
describe("the catalog capture's kind words", () => {
  test("the catalog capture's kind words map every relkind as the session's own counts map it", () => {
    const root = path.resolve(import.meta.dir, "../..");
    const manifest = JSON.parse(readFileSync(path.join(root, "libredb-provider.json"), "utf8")) as {
      engines: {
        agent: { overlay: { dialect: { catalogCapture: { kindWords: { word: string; kind: string }[] } } } };
      }[];
    };
    const declared = manifest.engines[0]?.agent.overlay.dialect.catalogCapture.kindWords ?? [];
    const arm = /const COUNTS_RELATION_ARM = `([\s\S]*?)`;/.exec(
      readFileSync(path.join(root, "src", "session.ts"), "utf8"),
    )?.[1];
    const counted = Object.fromEntries(
      [...(arm ?? "").matchAll(/WHEN '(\w)' THEN '(\w+)'/g)].map((match) => [match[1], match[2]]),
    );

    // Non-vacuity first: a pattern that stops matching turns both sides into `{}` and the comparison into a tautology.
    expect(Object.keys(counted).length).toBeGreaterThan(0);
    expect(Object.fromEntries(declared.map(({ word, kind }) => [word, kind]))).toEqual(counted);
  });
});

describe("captureBuild", () => {
  const kindWords: Record<string, string> = {
    r: "table",
    p: "table",
    v: "view",
    m: "materialized_view",
    S: "sequence",
  };
  const kindOf = (word: unknown) => (typeof word === "string" ? kindWords[word] : undefined);

  test("builds each table from its aggregated columns, then its foreign keys and its indexes, keyed by schema.table", () => {
    const rows: CatalogRows = new Map([
      [
        "columns",
        [
          {
            table_schema: "public",
            table_name: "orders",
            relkind: "r",
            columns: [
              { name: "id", type: "integer", nullable: "NO" },
              { name: "customer_id", type: "integer", nullable: "YES" },
            ],
          },
          // The same aggregate as a JSON string, as another transport or a fixture may hand it, with a bad element.
          {
            table_schema: "public",
            table_name: "customers",
            relkind: "v",
            columns: JSON.stringify([{ name: "id", type: "integer", nullable: "NO" }, null]),
          },
          { table_schema: "public", table_name: "odd", relkind: "f", columns: "not json" },
        ],
      ],
      [
        "relations",
        [
          {
            table_schema: "public",
            table_name: "orders",
            column_name: "customer_id",
            referenced_schema: "public",
            referenced_table: "customers",
            referenced_column: "id",
          },
          { table_schema: "public", table_name: "missing", column_name: "x" },
        ],
      ],
      [
        "indexes",
        [
          {
            table_schema: "public",
            table_name: "orders",
            index_name: "orders_pkey",
            is_unique: true,
            is_primary: true,
            column_name: "id",
          },
          {
            table_schema: "public",
            table_name: "orders",
            index_name: "orders_c",
            is_unique: false,
            is_primary: false,
            column_name: "customer_id",
          },
          {
            table_schema: "public",
            table_name: "orders",
            index_name: "orders_c",
            is_unique: false,
            is_primary: false,
            column_name: "lower(note)",
          },
        ],
      ],
    ]);

    const tables = captureBuild(rows, kindOf);

    expect([...tables.keys()]).toEqual(["public.orders", "public.customers", "public.odd"]);
    expect(tables.get("public.orders")).toEqual({
      name: "public.orders",
      kind: "table",
      columns: [
        { name: "id", type: "integer", nullable: false, isPrimary: true },
        { name: "customer_id", type: "integer", nullable: true, isPrimary: false },
      ],
      indexes: [
        { name: "orders_pkey", columns: ["id"], unique: true },
        { name: "orders_c", columns: ["customer_id", "lower(note)"], unique: false },
      ],
      foreignKeys: [{ columnName: "customer_id", referencedTable: "public.customers", referencedColumn: "id" }],
    });
    expect(tables.get("public.customers")?.kind).toBe("view");
    expect(tables.get("public.customers")?.columns).toEqual([
      { name: "id", type: "integer", nullable: false, isPrimary: false },
    ]);
    // A foreign table is a relkind the provider declares no kind for, and an unreadable aggregate is no column.
    expect(tables.get("public.odd")).toEqual({
      name: "public.odd",
      kind: undefined,
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
  });
});
