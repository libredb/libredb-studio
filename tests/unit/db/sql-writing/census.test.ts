import { describe, expect, test } from "bun:test";
import { composeSqlWriting, sqlWritingFor } from "@/lib/db/sql-writing";
import { NO_CONNECTION_SQL_WRITING } from "@/lib/db/sql-writing/no-connection";
import { binaryStandardHex } from "@/lib/db/sql-writing/export-shared";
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
  NULL_NON_FINITE,
  STANDARD_DDL_TYPES,
  STANDARD_TYPE_VOCABULARY,
} from "@/lib/db/sql-writing/shared";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { writesAlike } from "./writes-alike";

/** The export hooks Studio's `ExportSpec` holds, each defined only by an engine that states it. */
const EXPORT_HOOKS = ["createTableKey", "declareFromSample", "typedLiteral"] as const;

describe("SQL writing with no connection", () => {
  test("no connection reads the named no-connection spec", () => {
    expect(sqlWritingFor(undefined)).toBe(NO_CONNECTION_SQL_WRITING);
  });

  // Only `undefined` is no connection (FND-1, Q6): the empty string a published component's
  // `databaseType?: string` can carry and a JS caller's `null` are refused like any other value.
  test.each(OUTSIDE_THE_UNION)("sqlWritingFor refuses %s by name", (_label, value) => {
    expect(refusalThrownBy(() => sqlWritingFor(value as string))).toEqual(refusalOf(value));
  });

  test("the inline edit reads the shared type-name words and binds no edit of its own", () => {
    const { instantTypeNames, exactDecimalTypeNames, float64TypeNames, boundEdit } =
      NO_CONNECTION_SQL_WRITING.inlineEdit;
    expect([...instantTypeNames]).toEqual([...INSTANT_TYPE_NAMES]);
    expect([...exactDecimalTypeNames]).toEqual([...EXACT_DECIMAL_TYPE_NAMES]);
    expect(float64TypeNames === "all" ? "all" : [...float64TypeNames]).toEqual([...FLOAT64_TYPE_NAMES]);
    expect(boundEdit).toBeUndefined();
  });

  test("the export is the shared defaults with no hook", () => {
    const spec = NO_CONNECTION_SQL_WRITING;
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
  });
});

describe("the standard SQL writing of the shipped engines", () => {
  // An engine whose own record writes as Studio's standard row writes takes the standard by name instead: the SDK
  // holds no copy of the standard's members, so no rule refuses such a record, and this census holds the shipped ones.
  test("no shipped engine restates the standard SQL writing as a record", () => {
    const restating = shippedEngines().flatMap(({ id, declaration: { sqlWriting } }) =>
      typeof sqlWriting === "object" && writesAlike(composeSqlWriting(id, sqlWriting, {}), NO_CONNECTION_SQL_WRITING)
        ? [id]
        : [],
    );
    expect(restating).toEqual([]);
  });
});
