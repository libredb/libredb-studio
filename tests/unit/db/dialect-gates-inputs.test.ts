/**
 * The row-menu gates over the inputs the dialect registry did not exist for (vector-family spec 3.8): a dialect declared
 * beside SQL, a dialect name in a host's own declaration that is not its engine's row, and capabilities that have not
 * arrived. Each gate reads the engine's dialect row its reader passes from the catalog entry, here a planted row, or null
 * for an engine that states none; the dialect the capabilities name is not read. The generated registry holds no
 * shipped row since LibreDB's, the last, moved into its provider package (#3182).
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  type DialectOffers,
  offersCodeGeneration,
  offersColumnProfiling,
  offersCountQuery,
  type ProviderCapabilities,
} from "@/lib/db/types";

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

/**
 * A planted dialect row stating request templates of neutral members, withholding column profiling, code generation and
 * the count, and offering SQL export.
 */
const PLANTED_TEMPLATED_ROW: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: false,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: {
    table: { objectMember: "acmename", members: [{ name: "acmefrom", value: "latest" }] },
    select: { objectMember: "acmename", members: [{ name: "acmefrom", value: "earliest" }] },
  },
};

/**
 * A planted dialect row stating no request templates that withholds column profiling, code generation and the count,
 * so a count refused under it is refused by the row's own answer and not by a template.
 */
const PLANTED_UNTEMPLATED_ROW: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: false,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: null,
};

/**
 * A planted dialect row stating no request templates that offers the code generator and SQL export and withholds column
 * profiling and the count: the row LibreDB's dialect stated before its move.
 */
const PLANTED_GENERATING_ROW: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: true,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: null,
};

const gates = (caps: ProviderCapabilities | undefined, row: DialectOffers | null) => ({
  profile: offersColumnProfiling(caps, row),
  code: offersCodeGeneration(caps, row),
  count: offersCountQuery(caps, row),
});

describe("a dialect declared beside SQL", () => {
  test("is offered Profile and the code generator but withheld its count, the asymmetry kept on purpose", () => {
    // offersColumnProfiling reads a dialect only beside "json"; offersCountQuery reads any declared dialect.
    const planted = `x${randomUUID().replaceAll("-", "").slice(0, 24)}` as ProviderCapabilities["queryDialect"];
    expect(gates(makeCaps({ queryLanguage: "sql", queryDialect: planted }), PLANTED_GENERATING_ROW)).toEqual({
      profile: true,
      code: true,
      count: false,
    });
    expect(gates(makeCaps({ queryLanguage: "sql", queryDialect: planted }), PLANTED_UNTEMPLATED_ROW)).toEqual({
      profile: true,
      code: false,
      count: false,
    });
  });
});

describe("a host declaring a dialect its engine's row is not", () => {
  test("is offered what its engine's row and language say, the declared name never read", () => {
    for (const dialect of ["a-later-engine", "constructor", "toString", "__proto__"]) {
      const caps = makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] });
      expect(gates(caps, null)).toEqual({ profile: false, code: true, count: true });
      expect(gates(caps, PLANTED_GENERATING_ROW)).toEqual(gates(makeCaps(), PLANTED_GENERATING_ROW));
      expect(gates({ ...caps, queryLanguage: "promql" }, null)).toEqual({ profile: false, code: false, count: false });
      expect(gates({ ...caps, queryLanguage: "influxql" }, null)).toEqual({
        profile: false,
        code: false,
        count: false,
      });
    }
  });
});

describe("a host declaring a dialect that is not a string", () => {
  test("never throws, and is offered what its engine's row says", () => {
    const generated = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    for (const dialect of [{ toString: 0 }, [generated], 42, true] as const) {
      const caps = makeCaps({ queryDialect: dialect as unknown as ProviderCapabilities["queryDialect"] });
      expect(gates(caps, null)).toEqual({ profile: false, code: true, count: true });
      expect(gates(caps, PLANTED_TEMPLATED_ROW)).toEqual({ profile: false, code: false, count: false });
    }
  });
});

describe("capabilities that have not arrived", () => {
  test("offer nothing, while provider-meta is in flight or after it failed", () => {
    expect(gates(undefined, null)).toEqual({ profile: false, code: false, count: false });
    // A row that offers all three is no exception: the capabilities decide first.
    const offering: DialectOffers = {
      ...PLANTED_UNTEMPLATED_ROW,
      offersColumnProfiling: true,
      offersCodeGeneration: true,
      offersCountQuery: true,
    };
    expect(gates(makeCaps({ queryLanguage: "sql" }), offering)).toEqual({ profile: true, code: true, count: true });
    expect(gates(undefined, offering)).toEqual({ profile: false, code: false, count: false });
  });
});
