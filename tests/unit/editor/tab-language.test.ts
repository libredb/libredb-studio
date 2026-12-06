import { describe, expect, test } from "bun:test";
import { editorLanguageForTabType, editorLanguageOf, resolveTabType } from "@/lib/editor/tab-language";
import type { ProviderCapabilities } from "@/lib/db/types";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
    ...overrides,
  } as ProviderCapabilities;
}

describe("resolveTabType", () => {
  test("SQL providers get a sql tab", () => {
    expect(resolveTabType(makeCaps())).toBe("sql");
  });

  test("JSON with no dialect gets JSON's tab type, mongodb", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "json" }))).toBe("mongodb");
  });

  // A bundled dialect's own tab had LibreDB's as its last subject: a package engine's tab type is its catalog entry's
  // since its move into its provider package (#3182).

  test("queryLanguage cypher with no dialect gets a cypher tab, not the SQL fallback", () => {
    expect(resolveTabType(makeCaps({ queryLanguage: "cypher" }))).toBe("cypher");
  });

  test("missing capabilities fall back to sql", () => {
    expect(resolveTabType(undefined)).toBe("sql");
    expect(resolveTabType(null)).toBe("sql");
  });
});

describe("editorLanguageForTabType", () => {
  test("maps every tab type to its Monaco language id", () => {
    expect(editorLanguageForTabType("sql")).toBe("sql");
  });
});

describe("editorLanguageOf", () => {
  // The declared dialect read before the query language had LibreDB's bundled dialect as its last subject (#3182).
  test("reads an SQL engine's tab as SQL", () => {
    expect(editorLanguageOf(makeCaps())).toBe("sql");
  });
});
