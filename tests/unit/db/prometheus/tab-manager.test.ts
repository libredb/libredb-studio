/**
 * Prometheus's tab manager cases: describe "useTabManager on a PromQL connection (#1085)" and its three titles, moved out
 * of the shared test tests/hooks/use-tab-manager.test.ts with their titles, describe path, inputs and assertions kept,
 * and with that file's DOM setup, its two shared mocks, `makeConnection`, `defaultMetadata` and the catalog-reading
 * `renderHook` it renders through. The rules over every engine stay in that file on their holders: a new tab takes the
 * tab type its engine's entry states on "addTab uses mongodb type when queryLanguage is json" and the InfluxDB describe's
 * new-tab title, a tree click opens its generator's statement with the preview option on "handleTableClick creates new
 * tab with query and calls executeQueryFn", and Generate Query opens its generator's text on the MongoDB and InfluxDB
 * titles. Prometheus's switch ports or removes tests/unit/db/prometheus/ and names each title here in its case table.
 */
import "../../../setup-dom";

import { describe, test, expect, mock, beforeEach } from "bun:test";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";

// Shared mocks: process-wide singletons (no contamination)
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { useTabManager, PREVIEW_PAGE_SIZE } from "@/hooks/use-tab-manager";
import type { DatabaseConnection } from "@/lib/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";

// Helper to create a minimal connection
function makeConnection(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "conn-1",
    name: "Test DB",
    type: "postgres",
    host: "localhost",
    port: 5432,
    database: "testdb",
    createdAt: new Date(),
    ...overrides,
  };
}

// Helper metadata
const defaultMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql" as const,
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
  },
  labels: {
    entityName: "Table",
    entityNamePlural: "Tables",
    rowName: "Row",
    rowNamePlural: "Rows",
    selectAction: "SELECT",
    generateAction: "Generate SELECT",
    analyzeAction: "Analyze",
    vacuumAction: "Vacuum",
    searchPlaceholder: "Search tables...",
    analyzeGlobalLabel: "Analyze All",
    analyzeGlobalTitle: "Analyze All Tables",
    analyzeGlobalDesc: "Analyze all tables in the database",
    vacuumGlobalLabel: "Vacuum All",
    vacuumGlobalTitle: "Vacuum All Tables",
    vacuumGlobalDesc: "Vacuum all tables in the database",
  },
};

// ============================================================================
// PromQL: a metric opens by its selector (#1085)
// ============================================================================

describe("useTabManager on a PromQL connection (#1085)", () => {
  // The capabilities #1085 section 6.3 gives Prometheus, where they differ from the SQL default above.
  // The connection is a Prometheus one: its tabs take the tab type its engine's catalog entry states.
  const promqlMetadata: ProviderMetadata = {
    capabilities: {
      ...defaultMetadata.capabilities,
      queryLanguage: "promql" as const,
      defaultPort: 9090,
      statementTerminator: "none" as const,
      supportsExplain: false,
      supportsExternalQueryLimiting: false,
      supportsInlineRowEdit: false,
      supportsMaintenance: false,
      supportsConnectionString: false,
    },
    // The SQL labels as they are: nothing here reads them, and `ProviderMetadata.labels` is
    // optional, so spreading it would type every label optional.
    labels: defaultMetadata.labels,
  };

  // A metric as the inventory lists it: its label names, then timestamp and value (#1085, section 4.2).
  const metricSchema: DetailedObject[] = [
    {
      name: "http_requests_total",
      kind: "metric",
      path: ["http_requests_total"],
      columns: [
        { name: "job", type: "string", nullable: true, isPrimary: false },
        { name: "timestamp", type: "timestamp", nullable: false, isPrimary: false },
        { name: "value", type: "float", nullable: false, isPrimary: false },
      ],
      indexes: [],
    },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  test("a new tab on a PromQL connection is a promql tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "prometheus", port: 9090 }),
        metadata: promqlMetadata,
        schema: metricSchema,
      }),
    );

    act(() => {
      result.current.addTab();
    });

    expect(result.current.tabs[1].type).toBe("promql");
  });

  test("a tree click on a metric opens a promql tab and runs its selector with the preview option", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "prometheus", port: 9090 }),
        metadata: promqlMetadata,
        schema: metricSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["http_requests_total"], executeFn);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.name).toBe("http_requests_total");
    expect(newTab.type).toBe("promql");
    expect(newTab.query).toBe("http_requests_total");

    // The hook runs a click's statement on a 100 ms timer, as the SQL test above measures.
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(executeFn).toHaveBeenCalledWith("http_requests_total", newTab.id, false, { limit: PREVIEW_PAGE_SIZE });
        resolve();
      }, 150);
    });
  });

  test("Generate Query on a metric opens a promql tab whose one runnable line is its selector", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "prometheus", port: 9090 }),
        metadata: promqlMetadata,
        schema: metricSchema,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["http_requests_total"]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.name).toBe("Query: http_requests_total");
    expect(newTab.type).toBe("promql");
    expect(newTab.query.split("\n").at(-1)).toBe("http_requests_total");
    expect(newTab.query).not.toContain("SELECT");
  });
});
