/**
 * The three row-menu gates read a declared dialect's answers from the dialect row their reader passes, the engine's
 * catalog entry's `client.editor.dialect`, and from nothing else (vector-family spec 3.8):
 * a dialect added later is one row, and no arm in any gate.
 *
 * Each case passes a row crafted here, so a gate that still looked a dialect up by the capabilities' name, or branched
 * on it, could not answer as the row says. The shipped rows' answers are pinned in `dialect-gates-inputs.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  type DialectOffers,
  offersCodeGeneration,
  offersColumnProfiling,
  offersCountQuery,
  offersSqlExport,
  type ProviderCapabilities,
} from "@/lib/db/types";

const OFFERS_EVERYTHING: DialectOffers = {
  offersColumnProfiling: true,
  offersCodeGeneration: true,
  offersCountQuery: true,
  offersSqlExport: true,
  generators: null,
};
const OFFERS_NOTHING: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: false,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: null,
};

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "json",
    supportsExplain: false,
    supportsExternalQueryLimiting: false,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

/** Every row of the four booleans, stating no request templates, each a crafted row no shipped dialect need state. */
function everyRow(): DialectOffers[] {
  const rows: DialectOffers[] = [];
  for (let bits = 0; bits < 16; bits++) {
    rows.push({
      offersColumnProfiling: (bits & 1) !== 0,
      offersCodeGeneration: (bits & 2) !== 0,
      offersCountQuery: (bits & 4) !== 0,
      offersSqlExport: (bits & 8) !== 0,
      generators: null,
    });
  }
  return rows;
}

describe("the row-menu gates take a dialect's answers from the row their reader passes", () => {
  test("a record that offers profiling, code generation and a count is offered code and a count, and no profile beside JSON", () => {
    const caps = makeCaps({ queryDialect: "libredb" });
    // The profile route writes SQL alone, so profiling follows the language whatever the record offers.
    expect(offersColumnProfiling(caps, OFFERS_EVERYTHING)).toBe(false);
    expect(offersColumnProfiling({ ...caps, queryLanguage: "sql" }, OFFERS_EVERYTHING)).toBe(true);
    expect(offersCodeGeneration(caps, OFFERS_EVERYTHING)).toBe(true);
    expect(offersCountQuery(caps, OFFERS_EVERYTHING)).toBe(true);
  });

  test("a row whose package writes its requests is offered the profile beside JSON exactly where it offers one and names its count function", () => {
    const caps = makeCaps();
    const counting = { count: "countRequest" };
    expect(offersColumnProfiling(caps, { ...OFFERS_EVERYTHING, requestFunctions: counting })).toBe(true);
    expect(offersColumnProfiling(caps, { ...OFFERS_NOTHING, requestFunctions: counting })).toBe(false);
    expect(offersColumnProfiling(caps, { ...OFFERS_EVERYTHING, requestFunctions: {} })).toBe(false);
    // An engine that declines the profiler is refused it whatever its row offers.
    expect(
      offersColumnProfiling(
        { ...caps, supportsColumnProfiling: false },
        { ...OFFERS_EVERYTHING, requestFunctions: counting },
      ),
    ).toBe(false);
  });

  test("a record that offers nothing is offered nothing, LibreDB's dialect included", () => {
    const caps = makeCaps({ queryDialect: "libredb" });
    expect(offersColumnProfiling(caps, OFFERS_NOTHING)).toBe(false);
    expect(offersCodeGeneration(caps, OFFERS_NOTHING)).toBe(false);
    expect(offersCountQuery(caps, OFFERS_NOTHING)).toBe(false);
  });

  test("a derived grouping is still refused its count, whatever the record says", () => {
    const caps = makeCaps({ queryDialect: "libredb", tablesAreDerivedGroupings: true });
    expect(offersCountQuery(caps, OFFERS_EVERYTHING)).toBe(false);
  });

  test("a SQL engine whose rows are objects is offered the count, and one whose tables are derived groupings is not", () => {
    // false, the none value, is the permissive reading: the count is offered, with or without a dialect row.
    const objects = makeCaps({ queryLanguage: "sql", tablesAreDerivedGroupings: false });
    const groupings = makeCaps({ queryLanguage: "sql", tablesAreDerivedGroupings: true });
    expect([offersCountQuery(objects, null), offersCountQuery(objects, OFFERS_EVERYTHING)]).toEqual([true, true]);
    expect([offersCountQuery(groupings, null), offersCountQuery(groupings, OFFERS_EVERYTHING)]).toEqual([false, false]);
  });

  // The probe of `engines[].editor.dialect` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): at its none, null, the
  // language's rule offers code and the count and the result export keeps Studio's shared SQL formats.
  test("a JSON language with no dialect row is offered code, the count and the SQL export, and a row withholding them withholds each", () => {
    const caps = makeCaps({ queryLanguage: "json" });
    const withholding: DialectOffers = { ...OFFERS_NOTHING, offersSqlExport: false };
    expect([offersCodeGeneration(caps, null), offersCountQuery(caps, null), offersSqlExport(null)]).toEqual([
      true,
      true,
      true,
    ]);
    expect([
      offersCodeGeneration(caps, withholding),
      offersCountQuery(caps, withholding),
      offersSqlExport(withholding),
    ]).toEqual([false, false, false]);
  });

  test("the row passed decides code and the count, whatever dialect the capabilities name", () => {
    // The same capabilities, naming one dialect, answer each crafted row as the row says, and no profile beside JSON.
    const caps = makeCaps({ queryDialect: "libredb" });
    for (const row of everyRow()) {
      expect([row, offersColumnProfiling(caps, row)]).toEqual([row, false]);
      expect([row, offersCodeGeneration(caps, row)]).toEqual([row, row.offersCodeGeneration]);
      expect([row, offersCountQuery(caps, row)]).toEqual([row, row.offersCountQuery]);
    }
  });

  test("with no row each gate answers by the language alone", () => {
    for (const queryLanguage of ["sql", "json"] as const) {
      const caps = makeCaps({ queryLanguage });
      expect([queryLanguage, offersColumnProfiling(caps, null)]).toEqual([queryLanguage, queryLanguage === "sql"]);
      expect([queryLanguage, offersCodeGeneration(caps, null)]).toEqual([queryLanguage, true]);
      expect([queryLanguage, offersCountQuery(caps, null)]).toEqual([queryLanguage, true]);
    }
    for (const queryLanguage of ["promql", "cypher"] as const) {
      const caps = makeCaps({ queryLanguage });
      expect([queryLanguage, offersColumnProfiling(caps, null)]).toEqual([queryLanguage, false]);
      expect([queryLanguage, offersCodeGeneration(caps, null)]).toEqual([queryLanguage, false]);
      expect([queryLanguage, offersCountQuery(caps, null)]).toEqual([queryLanguage, false]);
    }
  });

  test("a SQL engine is offered profiling whatever its row says, and its count and code only where the row offers them", () => {
    const caps = makeCaps({ queryLanguage: "sql" });
    expect(offersColumnProfiling(caps, OFFERS_NOTHING)).toBe(true);
    expect(offersCodeGeneration(caps, OFFERS_NOTHING)).toBe(false);
    expect(offersCountQuery(caps, OFFERS_NOTHING)).toBe(false);
    expect(offersCodeGeneration(caps, OFFERS_EVERYTHING)).toBe(true);
    expect(offersCountQuery(caps, OFFERS_EVERYTHING)).toBe(true);
  });

  test("unknown capabilities are offered none of the three, and an engine declining the profiler is refused it", () => {
    for (const row of [null, OFFERS_EVERYTHING]) {
      expect(offersColumnProfiling(undefined, row)).toBe(false);
      expect(offersCodeGeneration(undefined, row)).toBe(false);
      expect(offersCountQuery(undefined, row)).toBe(false);
    }
    expect(offersColumnProfiling(makeCaps({ queryLanguage: "sql", supportsColumnProfiling: false }), null)).toBe(false);
  });
});
