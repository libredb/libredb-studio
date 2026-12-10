/**
 * SQLite's agent overlay functions, the nine its manifest names under `agent.overlay.dialect` beside its plan
 * reading's, which ./plan.test.ts reads, and its record serves in its function table, held to the answers Studio's own
 * SQLite overlay gave before the move.
 *
 * `legacy-agent-dialect.json` under tests/fixtures is SQLite's entry of
 * tests/fixtures/agent/engine-dialect/golden-engine-dialect.json from Studio's tree at the parent of the move
 * (f4b581dfe), which the legacy overlay was held to byte for byte: every catalog
 * read per kind and selector, the estimating plan, the statistics probe and the table profile per depth. Studio
 * composes the plan, the probe and the profile's aggregate itself from the manifest's data and these functions, so
 * here each function's own answer is read against the entries it decides, and the data members against the manifest.
 * Studio hands a catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`), and a shape test Studio's table profile constants: the email `LIKE` pattern `%_@_%._%` and a
 * digit run of 9 (`EMAIL_SHAPE` and `DIGIT_RUN_LENGTH` in src/lib/agent/table-profile.ts at f4b581dfe).
 *
 * `legacy-catalog-capture.json` under tests/fixtures is what Studio's own SQLite grounding capture answered at the
 * parent of stage 1b (05e149a1a): the fixture's statements run on `bun:sqlite`, its two catalog reads composed by
 * Studio's overlay and their rows, and the tables Studio's capture builder built from those rows, each catalog word
 * resolved through the declared kind words. It was written by running that overlay, not by hand.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { AgentComposedSqlError, type AgentCatalogKind, type CatalogRows } from "@libredb/provider-sdk/agent";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import {
  captureBuild,
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  declaredSchema,
  digitRunShapeTest,
  emailShapeTest,
  statisticsBuild,
} from "../../src/overlay";
import legacy from "../fixtures/legacy-agent-dialect.json" with { type: "json" };
import legacyCapture from "../fixtures/legacy-catalog-capture.json" with { type: "json" };

const [engine] = manifestJson.engines;
const golden = legacy.engines.sqlite;
const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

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

describe("SQLite's agent overlay", () => {
  test("the record's function table serves exactly the names the manifest states, the overlay's and the plan's, for sqlite alone", () => {
    const stated = readFunctionSlots(engine);
    expect(stated.unread).toEqual([]);
    const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
    expect(names).toEqual([
      "captureBuild",
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "declaredSchema",
      "digitRunShapeTest",
      "emailShapeTest",
      // The plan's three functions (./plan.test.ts).
      "planStatement",
      "renderPlan",
      "statisticsBuild",
      "summarisePlan",
    ]);
    expect(Object.keys(record.functions ?? {})).toEqual(["sqlite"]);
    expect(Object.keys(record.functions?.sqlite ?? {}).sort()).toEqual(names);
    expect(record.functions?.sqlite?.catalogColumns).toBe(catalogColumns);
    expect(record.functions?.sqlite?.statisticsBuild).toBe(statisticsBuild);
    expect(record.functions?.sqlite?.captureBuild).toBe(captureBuild);
  });

  test("catalog reads, estimating plans, the statistics probe and table profiles are what the committed golden file records", () => {
    for (const kind of Object.keys(COMPOSERS) as AgentCatalogKind[]) {
      const entries = golden.catalogRead[kind];
      expect(entries.length).toBe(4);
      for (const entry of entries) {
        expect({
          selector: entry.selector,
          sql: outcome(() => COMPOSERS[kind]({ ...entry.selector, kind }, literalStandard)),
        }).toEqual(entry);
      }
    }

    // The estimating plan is Studio's prefix composition over the manifest's plan estimate.
    expect(engine.agent.overlay.dialect.planEstimate).toEqual({ kind: "prefix", prefix: "EXPLAIN QUERY PLAN" });
    expect(golden.estimatingExplain[0]).toEqual({
      sql: "SELECT 1",
      composed: { sql: "EXPLAIN QUERY PLAN SELECT 1", mode: "execute" },
    });
    expect(engine.agent.overlay.dialect.statistics.probe).toBe(golden.statisticsAvailabilityProbe);

    // Each shaped and digit-run count of the pattern profile is the shape test over that column's quoted name.
    const pattern = golden.tableProfile.pattern;
    const quoted = new Map([...pattern.matchAll(/count\(("[^"]+")\) AS present_(\d+)/g)].map((m) => [m[2], m[1]]));
    const shaped = [...pattern.matchAll(/count\(CASE WHEN (.+?) THEN 1 END\) AS (shaped|digits)_(\d+)/g)];
    expect(shaped.length).toBe(8);
    for (const [, test, shape, index] of shaped) {
      const column = quoted.get(index ?? "") ?? "";
      expect(test).toBe(
        shape === "shaped" ? emailShapeTest(column, EMAIL_SHAPE) : digitRunShapeTest(column, DIGIT_RUN_LENGTH),
      );
    }
  });

  test("a table selector narrows with the literal the engine's SQL writing names, its quote doubled", () => {
    expect(catalogColumns({ kind: "columns", table: "o'rders" }, literalStandard)).toBe(
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite@_%' ESCAPE '@' AND name = 'o''rders' ORDER BY type, name",
    );
    expect(catalogIndexes({ kind: "indexes", schema: "main", table: "orders" }, literalStandard)).toBe(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite@_%' ESCAPE '@' AND tbl_name = 'orders' ORDER BY tbl_name, name",
    );
    expect(catalogStatistics({ kind: "statistics", table: "orders" }, literalStandard)).toBe(
      "SELECT m.name AS table_name, s.idx AS index_name, s.stat AS stat FROM sqlite_master m LEFT JOIN sqlite_stat1 s ON s.tbl = m.name WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite@_%' ESCAPE '@' AND m.name = 'orders' ORDER BY m.name, s.idx",
    );
  });

  test("a declared schema is folded to lower case, since main is matched without case", () => {
    expect(declaredSchema("MAIN")).toBe("main");
    expect(declaredSchema("Main")).toBe("main");
  });

  test("takes the first estimate a table carries, keeps a table with none, and holds no column statistics", () => {
    const byTable = statisticsBuild([
      { table_name: "orders", index_name: "orders_customer_idx", stat: "1000 4" },
      { table_name: "orders", index_name: "orders_total_idx", stat: null },
      { table_name: "notes", index_name: null, stat: null },
      { table_name: "lines", index_name: "lines_idx", stat: null },
      { table_name: "lines", index_name: "lines_order_idx", stat: "40 2" },
    ]);

    expect(byTable.get("orders")).toEqual({ estimatedRows: 1000, columns: [] });
    expect(byTable.get("notes")).toEqual({ estimatedRows: null, columns: [] });
    expect(byTable.get("lines")).toEqual({ estimatedRows: 40, columns: [] });
  });

  test("the capture reads the kinds and kind words the legacy capture read, through the composers the record serves", () => {
    const capture = engine.agent.overlay.dialect.catalogCapture;
    expect(capture?.kinds).toEqual(legacyCapture.kinds);
    expect(capture?.build).toBe("captureBuild");
    expect(Object.fromEntries((capture?.kindWords ?? []).map(({ word, kind }) => [word, kind]))).toEqual(
      legacyCapture.kindWords,
    );

    // The rows the golden file records are SQLite's own: the fixture's statements, replayed on node:sqlite, read back
    // the same rows through the package's composers.
    const database = new DatabaseSync(":memory:");
    try {
      for (const statement of legacyCapture.statements) database.exec(statement);
      for (const kind of legacyCapture.kinds as ("columns" | "indexes")[]) {
        const rows = database.prepare(COMPOSERS[kind]({ kind }, literalStandard)).all();
        expect(rows.map((row) => ({ ...row }))).toEqual(legacyCapture.rows[kind]);
      }
    } finally {
      database.close();
    }
  });

  test("the capture builder reads SQLite's stored DDL into the tables the legacy builder answered, in the SDK's tables form", () => {
    const words = legacyCapture.kindWords as Readonly<Record<string, string>>;
    const kindOf = (word: unknown) =>
      typeof word === "string" && Object.hasOwn(words, word) ? words[word] : undefined;
    const rows: CatalogRows = new Map(
      (legacyCapture.kinds as ("columns" | "indexes")[]).map((kind) => [kind, legacyCapture.rows[kind]]),
    );

    const tables = captureBuild(rows, kindOf);

    expect([...tables.values()]).toEqual(legacyCapture.tables as never);
    expect([...tables.keys()]).toEqual(legacyCapture.tables.map((table) => table.name));
    const checked = checkFunctionAnswer("/agent/overlay/dialect/catalogCapture/build", tables, [rows, kindOf]);
    expect(checked.kind).toBe("read");
  });
});
