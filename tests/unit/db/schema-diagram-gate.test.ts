/**
 * `offersSchemaDiagram`, asked by every entry point of the schema diagram: the sidebar button and the command palette
 * item.
 *
 * The gate reads the engine's catalog entry's `client.editor.offersSchemaDiagram`, which its reader passes, and the
 * session's object tree offer, and no query language: an engine withholds the diagram by stating it in its manifest
 * (`editor.withholdsSchemaDiagram`), never by the language it speaks. The two entries here are crafted, so the rule is
 * pinned apart from any engine.
 */
import { describe, expect, test } from "bun:test";
import { offersSchemaDiagram, type ProviderCapabilities } from "@/lib/db/types";

/** Every query language a session may answer, held complete by the type. */
const QUERY_LANGUAGES = Object.keys({
  sql: true,
  json: true,
  promql: true,
  cypher: true,
  influxql: true,
} satisfies Record<ProviderCapabilities["queryLanguage"], true>) as ProviderCapabilities["queryLanguage"][];

const OFFERING = { offersSchemaDiagram: true } as const;
const WITHHOLDING = { offersSchemaDiagram: false } as const;

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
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

describe("offersSchemaDiagram", () => {
  test("offers the diagram for every query language where the engine's entry offers it and the tree is offered", () => {
    for (const queryLanguage of QUERY_LANGUAGES) {
      expect([queryLanguage, offersSchemaDiagram(makeCaps({ queryLanguage }), OFFERING)]).toEqual([
        queryLanguage,
        true,
      ]);
    }
  });

  test("withholds it where the engine's entry withholds it, whatever its capabilities answer and before they answer", () => {
    for (const queryLanguage of QUERY_LANGUAGES) {
      expect([queryLanguage, offersSchemaDiagram(makeCaps({ queryLanguage }), WITHHOLDING)]).toEqual([
        queryLanguage,
        false,
      ]);
    }
    expect(offersSchemaDiagram(undefined, WITHHOLDING)).toBe(false);
  });

  test("withholds it where the session offers no object tree", () => {
    expect(offersSchemaDiagram(makeCaps({ supportsObjectTree: false }), OFFERING)).toBe(false);
    expect(offersSchemaDiagram(makeCaps({ supportsObjectTree: false }), WITHHOLDING)).toBe(false);
  });

  test("capabilities that have not answered keep the diagram for an engine that offers it", () => {
    expect(offersSchemaDiagram(undefined, OFFERING)).toBe(true);
  });
});
