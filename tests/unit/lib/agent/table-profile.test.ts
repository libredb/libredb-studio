import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
import {
  DIGIT_RUN_LENGTH,
  HIGH_NULL_RATIO,
  MIN_ROWS_FOR_RATIO_FINDINGS,
  composeTableProfile,
  findUnindexedForeignKeys,
  readTableProfile,
} from "@/lib/agent/table-profile";
import { inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import type { ColumnSchema } from "@/lib/types";
import type { AgentInventoryObject } from "@/lib/agent/types";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackagesWithFunctions } from "../../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest, and its overlay's functions from the package's function table.
// LibreDB's package is served beside PostgreSQL's (#3182): an engine with no verified profile.
beforeAll(async () =>
  installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres", "provider-libredb")),
);
afterAll(forgetServerCatalog);

/**
 * Bounded per-table profiling (#330 T3).
 *
 * The invariant the whole module exists to hold is asserted first and repeatedly:
 * **a profile records counts, never values.** Every composed aggregate is a
 * `count(...)`, and no test here can produce a statement that would return a name,
 * an address or an account number — which is what makes profiling a table of
 * personal data acceptable at all.
 */

const column = (name: string, type = "text"): ColumnSchema => ({ name, type, nullable: true, isPrimary: false });

const COLUMNS: ColumnSchema[] = [column("id", "integer"), column("email", "character varying"), column("status")];

/**
 * The engines whose dialect composes a table profile, read from the served catalog's requirement tables rather than
 * listed, a package engine's dialect from its record, read when a case runs.
 */
const profiling = () =>
  [...servedAvailabilityTables().requirementEngines["sql-catalog"]].filter(
    (type) => engineServerDialect(type).profileComposition !== "unsupported",
  );

describe("the composed statement", () => {
  test.each(["postgres"] as const)("%s: passes the same statement guard a model-drafted read does", (dialect) => {
    for (const depth of ["basic", "distribution", "pattern"] as const) {
      const sql = composeTableProfile(dialect, { segments: ["employee"], depth }, COLUMNS);
      expect(inspectAgentStatement(sql), `${dialect}/${depth}`).toBeNull();
    }
  });

  test("every projected expression is a count, so no value can come back", () => {
    const sql = composeTableProfile("postgres", { segments: ["employee"], depth: "pattern" }, COLUMNS);
    const projection = sql.slice("SELECT ".length, sql.indexOf(" FROM "));

    for (const part of projection.split(", ")) expect(part.startsWith("count("), part).toBe(true);
    // The conventional profiler statistics that WOULD return a value.
    expect(sql).not.toContain("min(");
    expect(sql).not.toContain("max(");
  });

  test("deepening adds aggregates rather than replacing them", () => {
    const basic = composeTableProfile("postgres", { segments: ["t"], depth: "basic" }, COLUMNS);
    const distribution = composeTableProfile("postgres", { segments: ["t"], depth: "distribution" }, COLUMNS);
    const pattern = composeTableProfile("postgres", { segments: ["t"], depth: "pattern" }, COLUMNS);

    expect(basic).not.toContain("DISTINCT");
    expect(distribution).toContain("count(DISTINCT");
    expect(distribution).not.toContain("LIKE");
    expect(pattern).toContain("LIKE");
  });

  test("the shape tests are applied only to columns whose declared type is textual", () => {
    // Comparing an integer column to a string pattern is an error on PostgreSQL,
    // and casting every column to text would turn a bounded read into a full
    // conversion of the table.
    const sql = composeTableProfile("postgres", { segments: ["t"], depth: "pattern" }, COLUMNS);

    expect(sql).toContain('count(CASE WHEN "email" LIKE');
    expect(sql).not.toContain('count(CASE WHEN "id" LIKE');
    expect(sql).toContain('count(CASE WHEN "email" ~ ');
    expect(sql).not.toContain('count(CASE WHEN "id" ~ ');
  });

  // B26: `LIKE` cannot express a run of digits, since `_` means "any character", so a
  // length test would match almost any text. Each engine spells it its own way; see the
  // module comment for the PostgreSQL 18 measurement.
  test("the digit-run test is the dialect's own operator, not a shared LIKE", () => {
    const postgres = composeTableProfile("postgres", { segments: ["t"], depth: "pattern" }, COLUMNS);

    expect(postgres).toContain(`"email" ~ '[0-9]{${DIGIT_RUN_LENGTH},}'`);
    expect(postgres).not.toContain("GLOB");
  });

  test("both shape tests still project a count and nothing else on every dialect", () => {
    const engines = profiling();
    expect(engines).toContain("postgres");
    for (const dialect of engines) {
      const sql = composeTableProfile(dialect, { segments: ["t"], depth: "pattern" }, COLUMNS);
      const projection = sql.slice("SELECT ".length, sql.indexOf(" FROM "));

      for (const part of projection.split(", ")) expect(part.startsWith("count("), `${dialect}: ${part}`).toBe(true);
      expect(inspectAgentStatement(sql), dialect).toBeNull();
    }
  });

  test("an identifier carrying the closing quote is escaped, not interpolated", () => {
    const sql = composeTableProfile("postgres", { segments: ['we"ird'], depth: "basic" }, [column('c"1')]);

    expect(sql).toContain('"we""ird"');
    expect(sql).toContain('"c""1"');
    expect(inspectAgentStatement(sql)).toBeNull();
  });

  test("a schema is qualified when given and omitted when not", () => {
    expect(composeTableProfile("postgres", { segments: ["public", "t"], depth: "basic" }, COLUMNS)).toContain(
      'FROM "public"."t"',
    );
    expect(composeTableProfile("postgres", { segments: ["t"], depth: "basic" }, COLUMNS)).toContain('FROM "t"');
  });

  /**
   * The target is EVERY segment of the resolved address, each quoted on its own (#789).
   *
   * It was a schema and a table, and that pair is enough for the two dialects composed here
   * and for nothing else. The address a resolution now produces is as deep as the object
   * read made it, and joining the leading segments into one string before quoting them
   * composes `"shop.sales"."orders"`: a single identifier no engine holds, built out of two
   * that it does. A refusal would be safe; a fabricated identifier is not, so the shape that
   * can only ever be right is one quoted segment per segment.
   */
  test("every leading segment is quoted on its own, never joined into one identifier", () => {
    const sql = composeTableProfile("postgres", { segments: ["shop", "sales", "orders"], depth: "basic" }, COLUMNS);
    expect(sql).toContain('FROM "shop"."sales"."orders"');
    expect(sql).not.toContain('"shop.sales"');
  });

  test("an address with no segments at all is refused rather than composed", () => {
    expect(() => composeTableProfile("postgres", { segments: [], depth: "basic" }, COLUMNS)).toThrow(/usable length/);
  });

  test("an unverified dialect and an empty column list are refused rather than composed", () => {
    expect(() => composeTableProfile("libredb", { segments: ["t"], depth: "basic" }, COLUMNS)).toThrow(
      /no verified profile/,
    );
    expect(() => composeTableProfile("postgres", { segments: ["t"], depth: "basic" }, [])).toThrow(/no columns/);
    expect(() => composeTableProfile("postgres", { segments: ["  "], depth: "basic" }, COLUMNS)).toThrow(
      /usable length/,
    );
  });
});

describe("reading the aggregate row back", () => {
  const row = (values: Record<string, unknown>) => [values];

  test("a driver's bigint and node-postgres's numeric string both read as counts", () => {
    // `count()` comes back as a bigint on some drivers, and node-postgres returns
    // int8 as text to avoid losing precision.
    const profile = readTableProfile("t", "basic", [column("a")], row({ row_count: "40", present_0: BigInt(40) }));

    expect(profile?.rowCount).toBe(40);
    expect(profile?.columns[0]?.present).toBe(40);
  });

  test("a statistic the engine did not report is absent, never zero", () => {
    const profile = readTableProfile("t", "basic", [column("a")], row({ row_count: 10, present_0: 10 }));

    expect(profile?.columns[0]?.distinct).toBeUndefined();
    expect(profile?.columns[0]?.shaped).toBeUndefined();
    expect(profile?.columns[0]?.digitRun).toBeUndefined();
  });

  test("a result with no row, or no row count, is unreadable rather than a profile of nothing", () => {
    expect(readTableProfile("t", "basic", [column("a")], [])).toBeNull();
    expect(readTableProfile("t", "basic", [column("a")], row({ present_0: 3 }))).toBeNull();
  });
});

describe("the findings, derived from the numbers", () => {
  const codes = (profile: ReturnType<typeof readTableProfile>) => profile?.findings.map((f) => f.code) ?? [];

  test("a mostly empty column is high_null, with the ratio in the app's own words", () => {
    const rows = MIN_ROWS_FOR_RATIO_FINDINGS * 5;
    const profile = readTableProfile(
      "t",
      "basic",
      [column("note")],
      [{ row_count: rows, present_0: Math.floor(rows * (1 - HIGH_NULL_RATIO)) - 1 }],
    );

    expect(codes(profile)).toContain("high_null");
    expect(profile?.findings[0]?.detail).toMatch(/% of \d+ rows have no value/);
  });

  test("a column with one value in a thousand rows is never called 100% empty", () => {
    // A live assessment on 2026-10-17 was told "100% of 1000 rows have no value here" while the profile counted one.
    const almost = readTableProfile("t", "basic", [column("note")], [{ row_count: 1000, present_0: 1 }]);
    expect(almost?.findings[0]?.detail).toBe("over 99% of 1000 rows have no value here.");
    const empty = readTableProfile("t", "basic", [column("note")], [{ row_count: 1000, present_0: 0 }]);
    expect(empty?.findings[0]?.detail).toBe("100% of 1000 rows have no value here.");
  });

  test("a sparse column in a tiny table is not reported, because the ratio would say more about the sample", () => {
    const profile = readTableProfile("t", "basic", [column("note")], [{ row_count: 4, present_0: 0 }]);

    expect(codes(profile)).toEqual([]);
  });

  test("one distinct value across many rows is constant, not low cardinality", () => {
    const profile = readTableProfile(
      "t",
      "distribution",
      [column("flag")],
      [{ row_count: 500, present_0: 500, distinct_0: 1 }],
    );

    expect(codes(profile)).toEqual(["constant"]);
  });

  test("a handful of values across many rows is low_cardinality", () => {
    const profile = readTableProfile(
      "t",
      "distribution",
      [column("status")],
      [{ row_count: 5000, present_0: 5000, distinct_0: 3 }],
    );

    expect(codes(profile)).toEqual(["low_cardinality"]);
  });

  test("a column named like personal data is suspected, and the finding says its values were not read", () => {
    const profile = readTableProfile("t", "basic", [column("email_address")], [{ row_count: 10, present_0: 10 }]);

    expect(codes(profile)).toEqual(["suspected_pii"]);
    expect(profile?.findings[0]?.detail).toContain("values were not inspected");
  });

  test("a column whose values are mostly email-shaped is suspected even when its name says nothing", () => {
    const profile = readTableProfile(
      "t",
      "pattern",
      [column("col_7")],
      [{ row_count: 100, present_0: 100, distinct_0: 100, shaped_0: 99 }],
    );

    expect(codes(profile)).toEqual(["suspected_pii"]);
    // Still no value: the ratio was computed inside the database.
    expect(profile?.findings[0]?.detail).toContain("No value was read out of the database");
  });

  test("a column whose values are mostly digit runs is suspected, and the finding names that shape", () => {
    const profile = readTableProfile(
      "t",
      "pattern",
      [column("col_7")],
      [{ row_count: 100, present_0: 100, distinct_0: 100, shaped_0: 0, digits_0: 96 }],
    );

    expect(codes(profile)).toEqual(["suspected_pii"]);
    expect(profile?.findings[0]?.detail).toContain(`a run of ${DIGIT_RUN_LENGTH} or more digits`);
    expect(profile?.findings[0]?.detail).not.toContain("email");
    expect(profile?.findings[0]?.detail).toContain("No value was read out of the database");
  });

  test("a column matching both shapes reports one finding naming both", () => {
    const profile = readTableProfile(
      "t",
      "pattern",
      [column("col_7")],
      [{ row_count: 100, present_0: 100, distinct_0: 100, shaped_0: 80, digits_0: 70 }],
    );

    expect(codes(profile)).toEqual(["suspected_pii"]);
    expect(profile?.findings[0]?.detail).toContain("an email address");
    expect(profile?.findings[0]?.detail).toContain(`a run of ${DIGIT_RUN_LENGTH} or more digits`);
  });

  test("a column with a few incidental digit runs is not suspected on that ground", () => {
    const profile = readTableProfile(
      "t",
      "pattern",
      [column("col_7")],
      [{ row_count: 100, present_0: 100, distinct_0: 100, shaped_0: 1, digits_0: 3 }],
    );

    expect(codes(profile)).toEqual([]);
  });

  test("a column with a few incidental matches is not suspected", () => {
    const profile = readTableProfile(
      "t",
      "pattern",
      [column("col_7")],
      [{ row_count: 100, present_0: 100, distinct_0: 100, shaped_0: 2 }],
    );

    expect(codes(profile)).toEqual([]);
  });

  test("no finding carries a value, only counts and the app's own words", () => {
    const profile = readTableProfile(
      "t",
      "pattern",
      [column("email")],
      [{ row_count: 100, present_0: 40, distinct_0: 2, shaped_0: 40 }],
    );

    for (const finding of profile?.findings ?? []) {
      expect(finding.detail).not.toContain("@");
    }
  });
});

describe("foreign keys with no covering index", () => {
  const table = (overrides: Partial<AgentInventoryObject>): AgentInventoryObject => ({
    name: "orders",
    columns: [column("id", "integer"), column("customer_id", "integer")],
    indexes: [],
    ...overrides,
  });

  test("an uncovered foreign key is reported, in words that say what was actually checked", () => {
    const findings = findUnindexedForeignKeys(
      table({ foreignKeys: [{ columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" }] }),
    );

    expect(findings.map((f) => f.code)).toEqual(["fk_unindexed"]);
    // Not "this foreign key is unindexed": the inventory has known blind spots.
    expect(findings[0]?.detail).toContain("in the captured inventory");
  });

  test("an index LEADING on the column covers it; one that merely mentions it does not", () => {
    const covered = findUnindexedForeignKeys(
      table({
        indexes: [{ name: "ix", columns: ["customer_id", "created_at"], unique: false }],
        foreignKeys: [{ columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" }],
      }),
    );
    const trailing = findUnindexedForeignKeys(
      table({
        indexes: [{ name: "ix", columns: ["created_at", "customer_id"], unique: false }],
        foreignKeys: [{ columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" }],
      }),
    );

    expect(covered).toEqual([]);
    expect(trailing.map((f) => f.code)).toEqual(["fk_unindexed"]);
  });

  test("a primary-key column is covered without an index row of its own", () => {
    const findings = findUnindexedForeignKeys(
      table({
        columns: [{ name: "customer_id", type: "integer", nullable: false, isPrimary: true }],
        foreignKeys: [{ columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" }],
      }),
    );

    expect(findings).toEqual([]);
  });

  test("a composite key is SKIPPED rather than guessed at", () => {
    // PostgreSQL's catalog read returns a composite foreign key as the cross
    // product of both sides (#463), so its columns cannot be
    // regrouped into the key they belong to — and a covering test over the wrong
    // grouping would be an answer about a key that does not exist.
    const findings = findUnindexedForeignKeys(
      table({
        foreignKeys: [
          { columnName: "a", referencedTable: "parents", referencedColumn: "x" },
          { columnName: "b", referencedTable: "parents", referencedColumn: "y" },
        ],
      }),
    );

    expect(findings).toEqual([]);
  });

  test("a table with no foreign keys at all reports nothing", () => {
    expect(findUnindexedForeignKeys(table({}))).toEqual([]);
  });

  test("the same column named twice is reported once", () => {
    const findings = findUnindexedForeignKeys(
      table({
        foreignKeys: [
          { columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" },
          { columnName: "customer_id", referencedTable: "buyers", referencedColumn: "id" },
        ],
      }),
    );

    expect(findings).toHaveLength(1);
  });
});

describe("types with no equality operator", () => {
  // Found by review on #345. PostgreSQL answers `could not identify an equality
  // operator for type json`, and one unsupported column aborts the WHOLE aggregate —
  // so a single json column would have failed distribution and pattern profiling for
  // every other column in the table.
  test.each(["json", "jsonb", "xml", "point", "polygon"])("%s gets no distinct count", (type) => {
    const sql = composeTableProfile("postgres", { segments: ["t"], depth: "distribution" }, [
      column("payload", type),
      column("name", "text"),
    ]);

    expect(sql).not.toContain('count(DISTINCT "payload")');
    // And the comparable column beside it is still counted.
    expect(sql).toContain('count(DISTINCT "name")');
  });

  test("a skipped distinct count reads as absent rather than zero", () => {
    // Which is exactly true: the engine was never asked.
    const profile = readTableProfile(
      "t",
      "distribution",
      [column("payload", "jsonb")],
      [{ row_count: 10, present_0: 10 }],
    );

    expect(profile?.columns[0]?.distinct).toBeUndefined();
    expect(profile?.findings).toEqual([]);
  });

  test("presence is still counted for a type nothing can compare", () => {
    const sql = composeTableProfile("postgres", { segments: ["t"], depth: "distribution" }, [
      column("payload", "json"),
    ]);

    expect(sql).toContain('count("payload")');
  });
});

describe("a per-dialect uncountable type", () => {
  test("PostgreSQL still counts its own text columns, which SQL Server refuses", () => {
    // The reason the uncountable set is per dialect: `text` is PostgreSQL's ordinary
    // string type and SQL Server's deprecated large-object one.
    const sql = composeTableProfile("postgres", { segments: ["t"], depth: "distribution" }, [column("body", "text")]);

    expect(sql).toContain('count("body")');
    expect(sql).toContain('count(DISTINCT "body")');
  });

  test("a column the composer left out is absent from the profile, never reported empty", () => {
    // Reading the missing presence count back as zero would make every `text` column
    // on SQL Server a high_null finding at 100%: an answer to a question nobody asked.
    const profile = readTableProfile(
      "t",
      "basic",
      [column("body", "text"), column("name", "nvarchar")],
      [{ row_count: 100, present_1: 100 }],
    );

    expect(profile?.columns.map((entry) => entry.column)).toEqual(["name"]);
    expect(profile?.columns[0]?.present).toBe(100);
    expect(profile?.findings).toEqual([]);
  });
});

/**
 * The declared type is what a person reads and the BASE type is what a reader decides on,
 * and on SQL Server they differ for every alias type. Measured on AdventureWorks2022:
 * `Person.PersonPhone.PhoneNumber` is declared `Phone` over `nvarchar`, and the provider's
 * own object read reports the declared name, so this is the path `profile_table` actually
 * takes - the catalog composer's own base-type projection feeds `inspect_schema` and never
 * reaches here. Read on PostgreSQL's dialect, since deciding on the base type is Studio's
 * own; SQL Server's dialect, and its uncountable types, left with its move into its
 * provider package.
 */
describe("composeTableProfile - an alias type is decided on by what it is built on", () => {
  const aliasText = (): ColumnSchema => ({
    name: "PhoneNumber",
    type: "Phone",
    baseType: "varchar",
    nullable: true,
    isPrimary: false,
  });

  test("an alias over a text type still gets its shape tests", () => {
    const sql = composeTableProfile("postgres", { segments: ["Person", "PersonPhone"], depth: "pattern" }, [
      aliasText(),
    ]);

    expect(sql).toContain("LIKE '%_@_%._%'");
    expect(sql).toContain("~ '[0-9]{9,}'");
  });

  test("the declared name alone is not enough, which is what the base type is for", () => {
    const { baseType: _dropped, ...declaredOnly } = aliasText();

    const sql = composeTableProfile("postgres", { segments: ["Person", "PersonPhone"], depth: "pattern" }, [
      declaredOnly,
    ]);

    // `Phone` matches no spelling this module knows, so nothing can fire for it.
    expect(sql).not.toContain("LIKE '%_@_%._%'");
  });

  test("an alias over an incomparable type keeps its presence and loses its distinct count", () => {
    const column: ColumnSchema = { name: "doc", type: "Payload", baseType: "xml", nullable: true, isPrimary: false };

    const sql = composeTableProfile("postgres", { segments: ["public", "t"], depth: "distribution" }, [column]);

    expect(sql).toContain('count("doc") AS present_0');
    expect(sql).not.toContain('count(DISTINCT "doc")');
  });

  test("an engine that draws no such distinction is unchanged, because the field is absent there", () => {
    const column: ColumnSchema = { name: "note", type: "text", nullable: true, isPrimary: false };

    const sql = composeTableProfile("postgres", { segments: ["public", "t"], depth: "pattern" }, [column]);

    // PostgreSQL's own `text` is its ordinary string type: it is counted, and it is shaped.
    expect(sql).toContain('count("note") AS present_0');
    expect(sql).toContain("LIKE '%_@_%._%'");
  });
});
