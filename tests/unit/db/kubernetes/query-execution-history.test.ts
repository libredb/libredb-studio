/**
 * The kubectl dialect's history mask at the hook's own history sites: describe "useQueryExecution: the kubectl history
 * mask", with its comment, moved out of the shared test tests/hooks/use-query-execution.test.ts with its titles,
 * inputs, assertions and comment kept, but the connection's password, which is generated at run time. The harness is
 * the least of that file's that loads: the DOM, the shared sonner and navigation mocks, the engine catalog's hook
 * renderer, and copies of its `createTab` and `createDefaultParams` and of its metadata's labels; that file's mock of
 * `@/components/QuerySafetyDialog` is not copied, so the real gate reads the kubectl text, which asks about nothing it
 * runs here. The rules over every engine's history stay in that file: a history entry keeps none of the flags its
 * engine's catalog entry masks, on a planted dialect, and a refused statement never reaches the route nor history.
 * Kubernetes' switch ports or removes tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { useQueryExecution } from "@/hooks/use-query-execution";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { storage } from "@/lib/storage";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";

/** The shared file's metadata labels, which the hook reads beside the capabilities. */
const LABELS: ProviderMetadata["labels"] = {
  entityName: "Table",
  entityNamePlural: "Tables",
  rowName: "Row",
  rowNamePlural: "Rows",
  selectAction: "SELECT * FROM",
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
};

const createTab = (overrides?: Partial<QueryTab>): QueryTab => ({
  id: "tab-1",
  name: "Query 1",
  query: "SELECT * FROM users",
  result: null,
  isExecuting: false,
  type: "sql",
  ...overrides,
});

function createDefaultParams(overrides: { readonly activeConnection: DatabaseConnection } & Record<string, unknown>) {
  const tab = createTab();
  const setTabsMock = mock((fn: unknown) => {
    // Apply function if it's a function (for state updater pattern)
    if (typeof fn === "function") {
      fn([tab]);
    }
  });

  return {
    metadata: null,
    tabs: [tab],
    activeTabId: "tab-1",
    currentTab: tab,
    setTabs: setTabsMock,
    transactionActive: false,
    playgroundMode: false,
    fetchSchema: mock(async () => {}),
    queryEditorRef: { current: null },
    ...overrides,
  };
}

// The kubectl dialect's history mask at the hook's own history sites, with the connection's metadata loaded and
// before it loads. The console refuses a credential flag on its command line, so the only way a typed credential
// reaches a history site is a comment line, which the console drops and sends as typed.
describe("useQueryExecution: the kubectl history mask", () => {
  const MARKER = "kubectl-history-marker-3c9d";
  const kubernetesConnection: DatabaseConnection = {
    id: "qe-k8s-1",
    name: "Test Kubernetes",
    type: "kubernetes",
    host: "api.example",
    port: 6443,
    password: randomUUID(),
    database: "shop",
    createdAt: new Date("2025-01-01T00:00:00Z"),
    environment: "development",
  };
  const kubectlMetadata: ProviderMetadata = {
    capabilities: {
      queryLanguage: "json" as const,
      queryDialect: "kubectl" as const,
      supportsExplain: false,
      supportsExternalQueryLimiting: true,
      supportsInlineRowEdit: false,
      supportsMaintenance: false,
      maintenanceOperations: [],
      supportsConnectionString: false,
      defaultPort: 6443,
      schemaRefreshPattern: "(?!)",
    },
    labels: LABELS,
  };
  const kubectlResult = {
    rows: [{ NAME: "web-1" }],
    fields: ["NAME"],
    rowCount: 1,
    executionTime: 3,
    pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 1, wasLimited: false },
  };

  let historySpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    historySpy = spyOn(storage, "addToHistory").mockImplementation(() => {});
  });
  afterEach(() => {
    historySpy.mockRestore();
    restoreGlobalFetch();
  });

  function mountKubectl(metadata: ProviderMetadata | null) {
    const fetchMock = mockGlobalFetch({ "/api/db/query": { ok: true, json: kubectlResult } });
    const params = createDefaultParams({
      activeConnection: kubernetesConnection,
      metadata,
      currentTab: createTab({ type: "kubectl", query: "kubectl get pods -n shop" }),
    });
    const { result } = renderHook(() => useQueryExecution(params));
    return { result, fetchMock };
  }

  function routeBodies(fetchMock: ReturnType<typeof mockGlobalFetch>): string[] {
    return fetchMock.mock.calls
      .filter(([input]) => new URL(String(input), "http://localhost:3000").pathname === "/api/db/query")
      .map(([, init]) => String(init?.body));
  }

  test.each([
    ["loaded", kubectlMetadata],
    ["still null", null],
  ] as const)(
    "with the metadata %s, history stores no credential while the route gets the text as typed",
    async (_label, metadata) => {
      const { result, fetchMock } = mountKubectl(metadata);
      const typed = `# kubectl get pods --token=${MARKER}\nkubectl get pods -n shop`;
      await act(async () => {
        await result.current.executeQuery(typed);
      });
      const bodies = routeBodies(fetchMock);
      expect(bodies).toHaveLength(1);
      expect(JSON.parse(bodies[0]!).sql).toBe(typed);
      expect(historySpy).toHaveBeenCalledTimes(1);
      const stored = (historySpy.mock.calls[0]![0] as { query: string }).query;
      expect(stored).not.toContain(MARKER);
      expect(stored).toContain("--token");
      expect(stored).toContain("kubectl get pods -n shop");
    },
  );

  test.each([
    ["loaded", kubectlMetadata],
    ["still null", null],
  ] as const)(
    "with the metadata %s, a credential flag on the command line is refused, sent nowhere and never stored",
    async (_label, metadata) => {
      const { result, fetchMock } = mountKubectl(metadata);
      await act(async () => {
        await result.current.executeQuery(`kubectl get pods --token=${MARKER}`);
      });
      expect(routeBodies(fetchMock)).toEqual([]);
      expect(historySpy).not.toHaveBeenCalled();
    },
  );
});
