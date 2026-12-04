/**
 * `generateTableQuery` and `generateSelectQuery` reach a dialect's text through the engine's catalog entry and through
 * nothing else (vector-family spec 3.8; docs/providers/CONTRACT.md, clause M-50): a dialect added later is one row, and
 * no arm in either generator.
 *
 * Each engine is crafted here: its entry states a dialect of its own, named at run time, whose row states request
 * templates with member names generated at run time, beside PromQL or Cypher capabilities, which no real declaration
 * pairs with a dialect. So a generator that still looked a dialect up by the capabilities' name could not write the
 * row's request, and one that asked its language arm first would write PromQL or Cypher. The shipped rows' text is
 * pinned in `dialect-generators-inputs.test.ts` and by the golden file of `tests/isolated/dialect-golden.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "bun:test";
import type { DialectRequests } from "@libredb/provider-sdk/manifest";
import { writtenRequest } from "@/lib/db/query-generators/request-template";
import type { GeneratorEngine } from "@/lib/db/query-generators/types";
import type { ProviderCapabilities } from "@/lib/db/types";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";

/** A name generated at run time, `prefix` then 24 hex characters. */
const generatedName = (prefix: string): string => `${prefix}${randomUUID().replaceAll("-", "").slice(0, 24)}`;

/** Request templates whose member names are generated at run time. */
function templates(): NonNullable<DialectRequests> {
  const objectMember = generatedName("o");
  return {
    table: { objectMember, members: [{ name: generatedName("f"), value: "latest" }] },
    select: { objectMember, members: [{ name: generatedName("p"), value: 0 }] },
  };
}

/** An engine stating no SQL forms whose entry states a dialect of its own, its row stating `generators`. */
function craftedEngine(generators: NonNullable<DialectRequests>): GeneratorEngine {
  return {
    id: generatedName("acme"),
    client: {
      sqlGenerators: null,
      editor: {
        queryDialect: generatedName("x"),
        dialect: {
          offersColumnProfiling: false,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: true,
          generators,
        },
      },
    },
  };
}

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "promql",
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

describe("the generators take a dialect's text from the engine's catalog entry", () => {
  test("a tree click writes the entry's read, ahead of the language's own arm", () => {
    const requests = templates();
    expect(generateTableQuery(["orders"], craftedEngine(requests), makeCaps())).toBe(
      writtenRequest(requests.table, ["orders"]),
    );
  });

  test("Generate Query writes the entry's text, ahead of the language's own arm", () => {
    const requests = templates();
    expect(generateSelectQuery(["orders"], [], craftedEngine(requests), makeCaps())).toBe(
      writtenRequest(requests.select, ["orders"]),
    );
  });
});

describe("the entry's row comes ahead of the Cypher arm too", () => {
  test("a tree click and Generate Query write the entry's text, never the Cypher read", () => {
    const requests = templates();
    const engine = craftedEngine(requests);
    // Cypher's arm is a row of Studio's LANGUAGE_GENERATORS, which a generator asking the language first would write.
    const caps = makeCaps({ queryLanguage: "cypher" });
    expect(generateTableQuery(["orders"], engine, caps)).toBe(writtenRequest(requests.table, ["orders"]));
    expect(generateSelectQuery(["orders"], [], engine, caps)).toBe(writtenRequest(requests.select, ["orders"]));
  });
});
