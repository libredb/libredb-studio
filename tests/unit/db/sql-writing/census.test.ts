import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EXTERNAL_DATABASE_TYPES } from "@/lib/db/compatibility";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import { composeSqlWriting, SQL_WRITING, SQL_WRITING_FUNCTIONS, sqlWritingFor } from "@/lib/db/sql-writing";
import { NO_CONNECTION_SQL_WRITING } from "@/lib/db/sql-writing/no-connection";
import * as EXPORT_SHARED from "@/lib/db/sql-writing/export-shared";
import { binaryStandardHex, binaryTextBackslash } from "@/lib/db/sql-writing/export-shared";
import * as SHARED from "@/lib/db/sql-writing/shared";
import {
  BARE_TYPE_FAMILY,
  EXACT_DECIMAL_TYPE_NAMES,
  EXACT_NUMERIC_TYPE,
  FLOAT64_TYPE_NAMES,
  FLOAT_TYPE,
  INSTANT_TYPE_NAMES,
  NO_BARE_SPELLING,
  NO_TYPE_WRAPPER,
  NOTHING_STANDS_ALONE,
  literalBackslash,
  NULL_NON_FINITE,
  STANDARD_DDL_TYPES,
  STANDARD_TYPE_VOCABULARY,
} from "@/lib/db/sql-writing/shared";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import type { DatabaseType } from "@/lib/types";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";
import { TYPED_LITERAL_MODULES } from "./engine-modules";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { censusOf, type ExportHook } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";

/** A pattern as its source and flags, the form a declaration states it in. */
const patternOf = ({ source, flags }: RegExp) => ({ source, flags });

/** The type wrapper every legacy declaration states as its own numericWrapper today: data, not a core constant. */
const DECLARED_WRAPPER = /^\s*(?:Nullable|LowCardinality)\((.*)\)\s*$/;

describe("SQL writing census", () => {
  test("one row per shipped type id", () => {
    expect(Object.keys(SQL_WRITING).sort()).toEqual([...EXTERNAL_DATABASE_TYPES, "libredb"].sort());
    expect(Object.keys(BUNDLED_SQL_WRITING).sort()).toEqual(Object.keys(SQL_WRITING).sort());
  });

  test("the registry is frozen", () => {
    expect(Object.isFrozen(SQL_WRITING)).toBe(true);
  });

  for (const type of Object.keys(SQL_WRITING) as BundledEngineId[]) {
    test(`${type}: the row is its declaration's SQL writing composed with Studio's SQL writing function table`, () => {
      expect(SQL_WRITING[type]).toEqual(composeSqlWriting(type, BUNDLED_SQL_WRITING[type], SQL_WRITING_FUNCTIONS));
    });
  }

  test("every row is its own object", () => {
    const rows = Object.values(SQL_WRITING);
    expect(new Set(rows).size).toBe(rows.length);
  });

  test("no connection reads the named no-connection spec", () => {
    expect(sqlWritingFor(undefined)).toBe(NO_CONNECTION_SQL_WRITING);
  });

  // Only `undefined` is no connection (FND-1, Q6): the empty string a published component's
  // `databaseType?: string` can carry and a JS caller's `null` are refused like any other value outside the union.
  test.each(OUTSIDE_THE_UNION)("sqlWritingFor refuses %s by name", (_label, value) => {
    expect(refusalThrownBy(() => sqlWritingFor(value as string))).toEqual(refusalOf(value));
  });

  test("a member of the union reads its row", () => {
    expect(sqlWritingFor("libredb")).toBe(SQL_WRITING.libredb);
  });

  // Every legacy engine whose census says so declares the shared type-name words, and the
  // no-connection spec reads the shared sets, because before the contract a type outside the
  // dialect sets read those sets.
  const SHARED_SET_ROWS: readonly (readonly [string, SqlWritingSpec])[] = [
    ...legacyEngineIds()
      .filter((id) => censusOf(id).inlineEditTypeNames === "shared words")
      .map((id) => [id, SQL_WRITING[id]] as const),
    ["no connection", NO_CONNECTION_SQL_WRITING],
  ];

  for (const [name, spec] of SHARED_SET_ROWS) {
    test(`${name}: the inline edit reads the shared type-name words`, () => {
      const { instantTypeNames, exactDecimalTypeNames, float64TypeNames } = spec.inlineEdit;
      expect([...instantTypeNames]).toEqual([...INSTANT_TYPE_NAMES]);
      expect([...exactDecimalTypeNames]).toEqual([...EXACT_DECIMAL_TYPE_NAMES]);
      expect(float64TypeNames === "all" ? "all" : [...float64TypeNames]).toEqual([...FLOAT64_TYPE_NAMES]);
    });
  }

  test.each(legacyEngineIds().filter((id) => censusOf(id).inlineEditTypeNames === "none, every key float64"))(
    "%s: no declaration names an instant or exact decimal, and every key is float64",
    (id) => {
      const inlineEdit = SQL_WRITING[id].inlineEdit;
      expect(inlineEdit.instantTypeNames.size).toBe(0);
      expect(inlineEdit.exactDecimalTypeNames.size).toBe(0);
      expect(inlineEdit.float64TypeNames).toBe("all");
    },
  );

  test("no engine binds an edit through its own form", () => {
    // Oracle's, the last, left with its move into its provider package.
    const bound = Object.entries(SQL_WRITING)
      .filter(([, spec]) => spec.inlineEdit.boundEdit !== undefined)
      .map(([id]) => id)
      .sort();
    expect(bound).toEqual([]);
    expect(NO_CONNECTION_SQL_WRITING.inlineEdit.boundEdit).toBeUndefined();
  });
});

// The expected values are copied as data from the tables `src/lib/export/result-export.ts`
// read before each engine stated its export facts: `DIALECT_TYPES`, `STANDS_ALONE`,
// `DIALECT_BARE_SPELLING`, `BINARY_LITERAL`, `NON_FINITE_LITERALS`, `INSERT_SELECT_DIALECTS`,
// `TYPED_WRITERS`, `DECLARED_TYPE_REWRITE` and the oracle and cassandra branches.
// The bare spellings stay below; the DDL types, the binary literal, the non-finite literals,
// the bare names standing alone and the export hooks are each legacy engine's census
// (tests/helpers/engine-census/).
const TODAY_BARE_SPELLING: Readonly<Partial<Record<DatabaseType, Readonly<Record<string, string>>>>> = {
  mysql: { bit: "bit(64)", datetime: "datetime(6)", timestamp: "timestamp(6)", time: "time(6)" },
};

/** The export hooks Studio's `ExportSpec` holds, each defined only by an engine that states it. */
const EXPORT_HOOKS: readonly ExportHook[] = [
  "columnWriters",
  "createTableKey",
  "declareFromSample",
  "rewriteDeclared",
  "typedLiteral",
];

/** The export hooks `spec` defines, sorted. */
const hooksOf = (spec: SqlWritingSpec): ExportHook[] =>
  EXPORT_HOOKS.filter((hook) => (spec.export as unknown as Record<string, unknown>)[hook] !== undefined).sort();

describe("SQL export census", () => {
  const rows = Object.entries(SQL_WRITING) as [DatabaseType, SqlWritingSpec][];

  for (const [id, spec] of rows) {
    test(`${id}: the DDL type spellings are today's`, () => {
      expect(spec.export.ddlTypes).toEqual({ ...STANDARD_DDL_TYPES, ...censusOf(id).exportDdlOverrides });
    });

    test(`${id}: the bare spellings are today's`, () => {
      const today = TODAY_BARE_SPELLING[id];
      expect(spec.export.bareSpelling).toEqual(today ?? {});
    });

    test(`${id}: the type vocabulary is the shared words and patterns`, () => {
      const vocabulary = spec.export.typeVocabulary;
      expect(vocabulary.bareTypeFamily).toEqual(BARE_TYPE_FAMILY);
      expect(patternOf(vocabulary.floatType)).toEqual(patternOf(FLOAT_TYPE));
      expect(patternOf(vocabulary.exactNumericType)).toEqual(patternOf(EXACT_NUMERIC_TYPE));
      expect(patternOf(vocabulary.numericWrapper)).toEqual(patternOf(DECLARED_WRAPPER));
    });

    test(`${id}: the binary literal is today's form`, () => {
      const stated = censusOf(id).exportBinaryLiteral;
      expect({
        stated,
        same: spec.export.binaryLiteral === (EXPORT_SHARED as Record<string, unknown>)[stated],
      }).toEqual({
        stated,
        same: true,
      });
    });

    test(`${id}: the non-finite literals are today's`, () => {
      expect(spec.export.nonFinite).toEqual(censusOf(id).exportNonFinite ?? NULL_NON_FINITE);
    });
  }

  for (const id of legacyEngineIds()) {
    test(`${id}: the bare names standing alone are the ones its census states`, () => {
      const { standsAlone } = SQL_WRITING[id].export;
      const stated = censusOf(id).exportStandsAlone;
      if (stated === "none") expect(standsAlone).toEqual([]);
      else expect(standsAlone.length).toBeGreaterThan(0);
    });
  }

  // A typed writer names its engine's escape rather than reading its row, so the two are held equal here:
  // an engine whose escape changed would otherwise keep the old one in its typed cells and binary literals.
  for (const { ownerId, absPath, repoPath } of TYPED_LITERAL_MODULES) {
    test(`${repoPath}: quotes with its engine's own escape`, () => {
      const imported = [
        ...readFileSync(absPath, "utf8").matchAll(/import \{([^}]*)\} from "@\/lib\/db\/sql-writing\/shared";/g),
      ].flatMap((match) =>
        match[1]
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
      );
      const spec = sqlWritingFor(ownerId);
      for (const name of imported) {
        const used = (SHARED as Record<string, unknown>)[name];
        if (name.startsWith("literal"))
          expect({ name, same: used === spec.escapeLiteral }).toEqual({ name, same: true });
        if (name.startsWith("identifier")) {
          expect({ name, same: used === spec.quoteIdentifier }).toEqual({ name, same: true });
        }
      }
    });
  }

  test("an engine writing binary as backslash-escaped text escapes its literals the same way", () => {
    const backslashText = rows.filter(([, spec]) => spec.export.binaryLiteral === binaryTextBackslash);
    expect(backslashText.map(([id]) => id).sort()).toEqual([]);
    for (const [id, spec] of backslashText) {
      expect({ id, same: spec.escapeLiteral === literalBackslash }).toEqual({ id, same: true });
    }
  });

  test("each census reading of the bare names standing alone is stated by some legacy engine", () => {
    // "some" left with PostgreSQL's and DuckDB's moves into their provider packages (#3177; backlog PP398).
    const stated = new Set(legacyEngineIds().map((id) => censusOf(id).exportStandsAlone));
    expect([...stated].sort()).toEqual(["none"]);
  });

  // The quoted non-finite words were PostgreSQL's and DuckDB's, and no legacy engine writes them since both moved into
  // their packages; the legacy declaration machinery goes in M18a (backlog PP398).

  test("no bundled engine writes its INSERT as a SELECT, and every engine states one of the two forms", () => {
    // The one engine that wrote an INSERT ... SELECT moved into its package.
    const select = rows.filter(([, spec]) => spec.export.insertForm === "select").map(([id]) => id);
    expect(select).toEqual([]);
    for (const [, spec] of rows) expect(["values", "select"]).toContain(spec.export.insertForm);
  });

  for (const id of legacyEngineIds()) {
    test(`${id}: defines exactly the export hooks its census states`, () => {
      expect(hooksOf(SQL_WRITING[id])).toEqual([...censusOf(id).exportHooks]);
    });
  }

  test("the walk above is not empty, and no legacy engine defines an export hook", () => {
    // PostgreSQL's typed literal, the last legacy export hook, left with its move into its provider package (#3177;
    // backlog PP398).
    expect(legacyEngineIds().length).toBeGreaterThan(0);
    expect(legacyEngineIds().filter((id) => censusOf(id).exportHooks.length > 0)).toEqual([]);
  });

  test.each([["no connection", NO_CONNECTION_SQL_WRITING]] as const)(
    "%s: the export is the shared defaults with no hook",
    (_name, spec) => {
      expect(spec.export.ddlTypes).toBe(STANDARD_DDL_TYPES);
      expect(spec.export.standsAlone).toBe(NOTHING_STANDS_ALONE);
      expect(spec.export.bareSpelling).toBe(NO_BARE_SPELLING);
      expect(spec.export.typeVocabulary).toBe(STANDARD_TYPE_VOCABULARY);
      expect(spec.export.typeVocabulary.bareTypeFamily).toBe(BARE_TYPE_FAMILY);
      expect(spec.export.typeVocabulary.floatType).toBe(FLOAT_TYPE);
      expect(spec.export.typeVocabulary.exactNumericType).toBe(EXACT_NUMERIC_TYPE);
      expect(spec.export.typeVocabulary.numericWrapper).toBe(NO_TYPE_WRAPPER);
      expect(spec.export.binaryLiteral).toBe(binaryStandardHex);
      expect(spec.export.nonFinite).toBe(NULL_NON_FINITE);
      expect(spec.export.insertForm).toBe("values");
      for (const hook of EXPORT_HOOKS) {
        expect((spec.export as unknown as Record<string, unknown>)[hook]).toBeUndefined();
      }
    },
  );

  // The hooks nothing reads until the export path does: each answers what today's code in
  // `result-export.ts` writes for the same cell or column.
});
