import { describe, expect, test } from "bun:test";
import * as generators from "@/lib/query-generators";
import * as formatting from "@/lib/db/utils/pool-manager";
import { type DialectOffers, offersCountQuery, type ProviderCapabilities } from "@/lib/db/types";
import { generatorEngine } from "../../helpers/generator-engine";

function caps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return { queryLanguage: "sql", defaultPort: 5432, ...overrides } as ProviderCapabilities;
}

describe("compact row counts (#702)", () => {
  test("the title distinguishes a reported figure from an unavailable count", () => {
    expect(formatting.formatRowCountTitle(1553900)).toContain("1,553,900");
    expect(formatting.formatRowCountTitle(1553900)).toContain("estimate");
    expect(formatting.formatRowCountTitle(-1)).toBe("Row count unavailable");
    expect(formatting.formatRowCountTitle(Number.NaN)).toBe("Row count unavailable");
  });
  test("the title counts in the provider's own noun, and in rows where no label states one", () => {
    const tail = ", as the engine reported them, which is an estimate on most engines";
    const messages = { rowName: "Message", rowNamePlural: "Messages" };
    expect(formatting.formatRowCountTitle(400, messages)).toBe(`400 messages${tail}`);
    expect(formatting.formatRowCountTitle(1, messages)).toBe(`1 message${tail}`);
    expect(formatting.formatRowCountTitle(0, messages)).toBe(`0 messages${tail}`);
    expect(formatting.formatRowCountTitle(400, { rowName: "row", rowNamePlural: "rows" })).toBe(`400 rows${tail}`);
    expect(formatting.formatRowCountTitle(400)).toBe(`400 rows${tail}`);
    // An embedding host's metadata is untyped at run time: labels without the nouns read as no labels.
    for (const labels of [null, {}] as unknown as (typeof messages)[]) {
      expect(formatting.formatRowCountTitle(400, labels)).toBe(`400 rows${tail}`);
      expect(formatting.formatRowCountTitle(1, labels)).toBe(`1 rows${tail}`);
    }
  });
  test.each([
    [0, "0"],
    [999, "999"],
    [1000, "1K"],
    [1553900, "1.6M"],
    [1e6, "1M"],
    [1e9, "1B"],
    [1e12, "1T"],
    [999999, "1M"],
    [-1, "N/A"],
    [Number.NaN, "N/A"],
    [Number.POSITIVE_INFINITY, "N/A"],
    [Number.NEGATIVE_INFINITY, "N/A"],
  ])("formats %s as %s", (value, expected) => {
    expect(formatting.formatRowCount(value as number)).toBe(expected);
  });
});

function censusPath(capabilities: ProviderCapabilities): string[] {
  return [...(capabilities.containerLevels ?? []).map((_, index) => `c${index}`), 'Order"Items'];
}

describe("editable count queries (#702)", () => {
  // The legacy engines' count queries had LibreDB as their last subject: no engine is served by the legacy path since
  // LibreDB's move into its provider package (#3182), and the legacy rows go with the legacy machinery (backlog
  // PP398).

  test("unresolved metadata is not a permission", () => {
    expect(offersCountQuery(undefined, null)).toBe(false);
  });

  test("a derived grouping on a language that has a count grammar is still not counted", () => {
    // No shipped provider pairs the two, so the census above cannot reach this arm: Redis and
    // LibreDB are refused by their dialect first. The grouping alone must be enough.
    const derived = caps({ tablesAreDerivedGroupings: true });
    expect(offersCountQuery(derived, null)).toBe(false);
    expect(generators.generateCountQuery(["user:*"], generatorEngine("postgres"), derived)).toBeNull();
  });

  test("a count is written only where the engine's entry offers it", () => {
    // PostgreSQL's entry, served from its provider package (#3177), which states no dialect row and is written a count,
    // and a crafted copy of its entry whose dialect row withholds the count: the copy is written no count, beside the
    // same capabilities, a SQL engine's with one container level.
    const offering = generatorEngine("postgres");
    expect(offering.client.editor.dialect).toBeNull();
    const capabilities = caps({
      containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    });
    const path = censusPath(capabilities);
    expect(generators.generateCountQuery(path, offering, capabilities)).not.toBeNull();
    const crafted = structuredClone(offering) as { client: { editor: { dialect: DialectOffers | null } } };
    crafted.client.editor.dialect = {
      offersColumnProfiling: true,
      offersCodeGeneration: true,
      offersCountQuery: false,
      offersSqlExport: true,
      generators: null,
    };
    const withheld = crafted as unknown as typeof offering;
    expect(offersCountQuery(capabilities, withheld.client.editor.dialect)).toBe(false);
    expect(generators.generateCountQuery(path, withheld, capabilities)).toBeNull();
  });

  test("refuses an empty object address", () => {
    expect(() => generators.generateCountQuery([], generatorEngine("postgres"), caps())).toThrow("no segments");
  });
});
