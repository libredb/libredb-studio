/**
 * Firebird's agent overlay functions, the four catalog composers of `agent.overlay.dialect.catalogRead.compose`. The
 * manifest names them together with the grant of agent execution, since an engine states a statement language, and an
 * overlay with it, exactly where Studio's grant gives it agent execution. Each statement reads the `RDB$` system
 * tables, leaves the engine's own objects out by `RDB$SYSTEM_FLAG`, names each column it answers by an unquoted alias,
 * and narrows on a table the selector names, written as a literal by the writer the manifest's SQL writing names
 * (`literalStandard`). Firebird has no schema, so a selector that names one is refused.
 */
import { describe, expect, test } from "bun:test";
import { type AgentCatalogKind, AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { literalStandard } from "@libredb/provider-sdk/sql";
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics } from "../../src/overlay";

const COMPOSERS = {
  columns: catalogColumns,
  relations: catalogRelations,
  indexes: catalogIndexes,
  statistics: catalogStatistics,
} as const;

const KINDS = Object.keys(COMPOSERS) as (keyof typeof COMPOSERS)[];

describe("Firebird's agent overlay", () => {
  test("the column inventory reads each user relation's columns in order, with the type Firebird spells and Y or N for a null", () => {
    const sql = catalogColumns({ kind: "columns" }, literalStandard);
    expect(sql).toStartWith(
      "SELECT TRIM(TRAILING FROM rf.RDB$RELATION_NAME) AS TABLE_NAME, TRIM(TRAILING FROM rf.RDB$FIELD_NAME) AS COLUMN_NAME, ",
    );
    expect(sql).toContain(
      "CASE WHEN COALESCE(rf.RDB$NULL_FLAG, 0) = 1 OR COALESCE(f.RDB$NULL_FLAG, 0) = 1 THEN 'N' ELSE 'Y' END AS IS_NULLABLE, " +
        "rf.RDB$FIELD_POSITION + 1 AS ORDINAL_POSITION " +
        "FROM RDB$RELATION_FIELDS rf JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = rf.RDB$RELATION_NAME " +
        "JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = rf.RDB$FIELD_SOURCE WHERE COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0",
    );
    expect(sql).toEndWith(" ORDER BY rf.RDB$RELATION_NAME, rf.RDB$FIELD_POSITION");
  });

  test("the column type is spelled from RDB$FIELDS as the object tree spells it", () => {
    const sql = catalogColumns({}, literalStandard);
    // A scaled integer or a NUMERIC or DECIMAL sub-type is that type with its precision and scale.
    expect(sql).toContain(
      "WHEN f.RDB$FIELD_TYPE IN (7, 8, 16, 26) AND (COALESCE(f.RDB$FIELD_SUB_TYPE, 0) IN (1, 2) OR COALESCE(f.RDB$FIELD_SCALE, 0) <> 0) " +
        "THEN CASE WHEN f.RDB$FIELD_SUB_TYPE = 2 THEN 'DECIMAL' ELSE 'NUMERIC' END || '(' || " +
        "COALESCE(NULLIF(f.RDB$FIELD_PRECISION, 0), CASE f.RDB$FIELD_TYPE WHEN 7 THEN 4 WHEN 8 THEN 9 WHEN 16 THEN 18 WHEN 26 THEN 38 END) " +
        "|| ', ' || (-COALESCE(f.RDB$FIELD_SCALE, 0)) || ')'",
    );
    for (const [code, name] of [
      [7, "SMALLINT"],
      [8, "INTEGER"],
      [16, "BIGINT"],
      [26, "INT128"],
      [12, "DATE"],
      [29, "TIMESTAMP WITH TIME ZONE"],
      [24, "DECFLOAT(16)"],
    ] as const) {
      expect(sql).toContain(`WHEN f.RDB$FIELD_TYPE = ${code} THEN '${name}'`);
    }
    expect(sql).toContain(
      "WHEN f.RDB$FIELD_TYPE = 37 THEN 'VARCHAR(' || COALESCE(f.RDB$CHARACTER_LENGTH, f.RDB$FIELD_LENGTH) || ')'",
    );
    expect(sql).toContain(
      "WHEN f.RDB$FIELD_TYPE = 261 THEN CASE f.RDB$FIELD_SUB_TYPE WHEN 0 THEN 'BLOB' WHEN 1 THEN 'BLOB SUB_TYPE TEXT' " +
        "ELSE 'BLOB SUB_TYPE ' || f.RDB$FIELD_SUB_TYPE END",
    );
    // A code the provider does not know is named by its number, never read as another type.
    expect(sql).toContain("ELSE 'TYPE CODE ' || f.RDB$FIELD_TYPE END AS DATA_TYPE");
  });

  test("the relation inventory reads each foreign key column beside the column it references, by position in the key", () => {
    expect(catalogRelations({ kind: "relations" }, literalStandard)).toBe(
      "SELECT TRIM(TRAILING FROM fk.RDB$RELATION_NAME) AS TABLE_NAME, TRIM(TRAILING FROM s.RDB$FIELD_NAME) AS COLUMN_NAME, " +
        "TRIM(TRAILING FROM uq.RDB$RELATION_NAME) AS REFERENCED_TABLE, TRIM(TRAILING FROM us.RDB$FIELD_NAME) AS REFERENCED_COLUMN " +
        "FROM RDB$RELATION_CONSTRAINTS fk JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = fk.RDB$RELATION_NAME " +
        "JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = fk.RDB$INDEX_NAME " +
        "JOIN RDB$REF_CONSTRAINTS ref ON ref.RDB$CONSTRAINT_NAME = fk.RDB$CONSTRAINT_NAME " +
        "JOIN RDB$RELATION_CONSTRAINTS uq ON uq.RDB$CONSTRAINT_NAME = ref.RDB$CONST_NAME_UQ " +
        "JOIN RDB$INDEX_SEGMENTS us ON us.RDB$INDEX_NAME = uq.RDB$INDEX_NAME AND us.RDB$FIELD_POSITION = s.RDB$FIELD_POSITION " +
        "WHERE fk.RDB$CONSTRAINT_TYPE = 'FOREIGN KEY' AND COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0 " +
        "ORDER BY fk.RDB$RELATION_NAME, fk.RDB$CONSTRAINT_NAME, s.RDB$FIELD_POSITION",
    );
  });

  test("the index inventory reads one row per key column, an expression index with none, and says which is unique and which the primary key's", () => {
    expect(catalogIndexes({ kind: "indexes" }, literalStandard)).toBe(
      "SELECT TRIM(TRAILING FROM i.RDB$RELATION_NAME) AS TABLE_NAME, TRIM(TRAILING FROM i.RDB$INDEX_NAME) AS INDEX_NAME, " +
        "CASE WHEN COALESCE(i.RDB$UNIQUE_FLAG, 0) = 1 THEN 'YES' ELSE 'NO' END AS IS_UNIQUE, " +
        "CASE WHEN EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS pk WHERE pk.RDB$INDEX_NAME = i.RDB$INDEX_NAME " +
        "AND pk.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY') THEN 'YES' ELSE 'NO' END AS IS_PRIMARY, " +
        "TRIM(TRAILING FROM s.RDB$FIELD_NAME) AS COLUMN_NAME " +
        "FROM RDB$INDICES i JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = i.RDB$RELATION_NAME " +
        "LEFT JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = i.RDB$INDEX_NAME " +
        "WHERE COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0 ORDER BY i.RDB$RELATION_NAME, i.RDB$INDEX_NAME, s.RDB$FIELD_POSITION",
    );
  });

  test("the statistics inventory lists each user table with no row estimate, since Firebird records none", () => {
    expect(catalogStatistics({ kind: "statistics" }, literalStandard)).toBe(
      "SELECT TRIM(TRAILING FROM r.RDB$RELATION_NAME) AS TABLE_NAME, CAST(NULL AS BIGINT) AS ESTIMATED_ROWS " +
        "FROM RDB$RELATIONS r WHERE r.RDB$VIEW_BLR IS NULL AND COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0 ORDER BY r.RDB$RELATION_NAME",
    );
  });

  test("a table the selector names narrows each read, written as a literal compared exactly as the catalog spells it", () => {
    const narrowed: Record<keyof typeof COMPOSERS, string> = {
      columns: " AND rf.RDB$RELATION_NAME = 'O''BRIEN' ORDER BY",
      relations: " AND fk.RDB$RELATION_NAME = 'O''BRIEN' ORDER BY",
      indexes: " AND i.RDB$RELATION_NAME = 'O''BRIEN' ORDER BY",
      statistics: " AND r.RDB$RELATION_NAME = 'O''BRIEN' ORDER BY",
    };
    for (const kind of KINDS) {
      expect(COMPOSERS[kind]({ kind, table: " O'BRIEN " }, literalStandard)).toContain(narrowed[kind]);
    }
  });

  test("a selector naming a schema is refused for every kind, since Firebird has none", () => {
    for (const kind of KINDS) {
      let refused: unknown;
      try {
        COMPOSERS[kind]({ kind: kind as AgentCatalogKind, schema: "PUBLIC", table: "EMPLOYEE" }, literalStandard);
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(AgentComposedSqlError);
      expect((refused as AgentComposedSqlError).reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
      expect((refused as Error).message).toBe(
        'Firebird has no schema, so the catalog read cannot select the schema "PUBLIC"; name the table alone.',
      );
    }
  });

  test("a table selector the SDK refuses is refused as it refuses it", () => {
    expect(() => catalogColumns({ table: "  " }, literalStandard)).toThrow(AgentComposedSqlError);
    expect(() => catalogColumns({ table: "A\\B" }, literalStandard)).toThrow(AgentComposedSqlError);
  });
});
