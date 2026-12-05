/**
 * The row-menu gates over the inputs the dialect registry did not exist for (vector-family spec 3.8): a dialect declared
 * beside SQL, a dialect name in a host's own declaration that is not its engine's row, and capabilities that have not
 * arrived. Each gate reads the engine's dialect row its reader passes from the catalog entry, here the shipped row as the
 * generated registry holds it, a planted row, or null for an engine that states none; the dialect the capabilities name
 * is not read.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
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

/** The first dialect name the bundled registry holds, read at run time: a name an own-key lookup would find. */
function firstBundledDialect(): string {
  const [first] = Object.keys(QUERY_DIALECTS);
  if (first === undefined) throw new Error("the bundled dialect registry holds no dialect");
  return first;
}

const gates = (caps: ProviderCapabilities | undefined, row: DialectOffers | null) => ({
  profile: offersColumnProfiling(caps, row),
  code: offersCodeGeneration(caps, row),
  count: offersCountQuery(caps, row),
});

describe("a dialect declared beside SQL", () => {
  test("is offered Profile and the code generator but withheld its count, the asymmetry kept on purpose", () => {
    // offersColumnProfiling reads a dialect only beside "json"; offersCountQuery reads any declared dialect.
    for (const dialect of ["libredb"] as const) {
      expect(gates(makeCaps({ queryLanguage: "sql", queryDialect: dialect }), QUERY_DIALECTS[dialect])).toEqual({
        profile: true,
        code: true,
        count: false,
      });
    }
    const planted = `x${randomUUID().replaceAll("-", "").slice(0, 24)}` as ProviderCapabilities["queryDialect"];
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
      expect(gates(caps, QUERY_DIALECTS.libredb)).toEqual(gates(makeCaps(), QUERY_DIALECTS.libredb));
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
    for (const dialect of [{ toString: 0 }, [generated], [firstBundledDialect()], 42, true] as const) {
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
