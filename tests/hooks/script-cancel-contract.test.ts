import "../setup-dom";
import { mockToastSuccess } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterAll, beforeAll, describe, test, expect, mock, beforeEach } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { servingCommittedPackageOver } from "../helpers/committed-package-catalog";
import type { ExecuteAnswer, ExecuteRequest, OpenAnswer, ProviderImpl } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseConnection, QueryTab } from "@/lib/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The script's units run through the process's host core (src/lib/provider-host/instance.ts), so this file composes
// its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The id the editor's Stop posts must be the id the multi-query route bound for the unit in flight: the hook mints
 * it, the route hands it to the provider, and the cancel route names it. This drives the hook's request through the
 * real handler, the real provider factory and the real host core to PostgreSQL's provider package (#3177), whose
 * implementation is this file's (`servingCommittedPackageOver`): its execute holds the unit until the run is cancelled,
 * so a change on either side that breaks the pairing fails here.
 */

// The run id the package's execute was handed, one per unit it started.
const seen: (string | undefined)[] = [];
let releaseUnit: (() => void) | undefined;
/** The cancel the editor's Stop reaches, by the id it posts: it lets the unit in flight end as cancelled. */
const cancelQuery = mock(async (_id: string) => {
  releaseUnit?.();
  return true;
});
const IMPL: ProviderImpl<object> = {
  open: async (): Promise<OpenAnswer<object>> => ({ handle: {} }),
  close: async () => {},
  health: () => Promise.reject(new Error("the multi-query route reads no health")),
  console: {
    execute: async (_handle, request: ExecuteRequest): Promise<ExecuteAnswer> => {
      seen.push(request.runId);
      await new Promise<void>((resolve) => {
        releaseUnit = resolve;
      });
      throw providerError("cancelled", { message: "The query was cancelled." });
    },
    cancel: async () => ({ cancelled: true }),
    endScope: async () => ({ openTransaction: "none" }),
    transaction: () => Promise.reject(new Error("this route opens no transaction of its own")),
  },
};

const fileCatalog = await servingCommittedPackageOver("provider-postgres", IMPL as ProviderImpl<unknown>);
beforeAll(() => installServerCatalog(fileCatalog));
afterAll(forgetServerCatalog);

mock.module("@/lib/auth", () => ({
  getSession: mock(async () => ({ role: "admin", username: "admin" })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin" },
  })),
  signJWT: mock(async () => "mock-token"),
  verifyJWT: mock(async () => null),
  login: mock(async () => {}),
  logout: mock(async () => {}),
}));

mock.module("@/lib/seed/resolve-connection", () => {
  class SeedConnectionError extends Error {
    constructor(
      message: string,
      public statusCode: number,
    ) {
      super(message);
      this.name = "SeedConnectionError";
    }
  }
  const connectionOfBody = async (body: Record<string, unknown>) => {
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    return body.connection as DatabaseConnection;
  };
  return {
    // The route's resolve: the connection with the server catalog's record of its type, as the real one answers it.
    resolveServedConnection: mock(async (body: Record<string, unknown>) => {
      const connection = await connectionOfBody(body);
      return { connection, engine: servedEngineRecord(connection.type) };
    }),
    SeedConnectionError,
  };
});

mock.module("@/components/QuerySafetyDialog", () => ({
  isDangerousQuery: () => false,
}));

const { POST } = await import("@/app/api/db/multi-query/route");
const { useQueryExecution } = await import("@/hooks/use-query-execution");

const connection: DatabaseConnection = {
  id: "contract-pg-1",
  name: "Contract PostgreSQL",
  type: "postgres",
  host: "localhost",
  port: 5432,
  user: "testuser",
  password: "testpass",
  database: "testdb",
  createdAt: new Date("2025-01-01T00:00:00Z"),
  environment: "development",
};

const metadata = {
  capabilities: { queryLanguage: "sql", supportsQueryCancel: true, defaultPort: 5432 },
  labels: {},
} as unknown as ProviderMetadata;

function params() {
  const tab: QueryTab = {
    id: "tab-1",
    name: "Query 1",
    query: "SELECT 1; SELECT 2",
    result: null,
    isExecuting: false,
    type: "sql",
  };
  return {
    activeConnection: connection,
    metadata,
    tabs: [tab],
    activeTabId: "tab-1",
    currentTab: tab,
    setTabs: mock((fn: unknown) => {
      if (typeof fn === "function") fn([tab]);
    }),
    transactionActive: false,
    playgroundMode: false,
    fetchSchema: mock(async () => {}),
    queryEditorRef: { current: null },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Stop on a script and the multi-query route's binding", () => {
  beforeEach(() => {
    clearRateLimitState();
    seen.length = 0;
    cancelQuery.mockClear();
    mockToastSuccess.mockClear();
  });

  test("the id Stop posts is the id the route bound for the unit in flight", async () => {
    const cancelledIds: string[] = [];
    // What the route answered, read after the run: a route that throws past its own catch would answer 500 unseen.
    const answers: Promise<Response>[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/multi-query")) {
        const signal = init?.signal ?? undefined;
        const answer = POST(
          new Request("http://localhost:3000/api/db/multi-query", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: init?.body,
            signal,
          }) as never,
        );
        answers.push(answer);
        // A real fetch rejects once its signal aborts, whatever the server goes on to answer.
        return new Promise<Response>((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
          answer.then(resolve, reject);
        });
      }
      if (url.includes("/api/db/cancel")) {
        const { queryId } = JSON.parse(init?.body as string) as { queryId: string };
        cancelledIds.push(queryId);
        return json({ cancelled: await cancelQuery(queryId) });
      }
      return json({ error: "Not found" }, 404);
    }) as typeof fetch;
    try {
      const { result } = renderHook(() => useQueryExecution(params()));
      const running = act(async () => {
        await result.current.executeQuery("SELECT 1; SELECT 2");
      });
      await waitFor(() => expect(seen).toHaveLength(1));
      await act(async () => {
        await result.current.cancelQuery();
      });
      await running;

      expect(seen[0]).toMatch(/^q-\d+-/);
      expect(cancelledIds).toEqual([seen[0] as string]);
      expect(seen).toHaveLength(1);
      expect(answers).toHaveLength(1);
      expect((await answers[0])?.status).toBe(200);
      expect(mockToastSuccess).toHaveBeenCalledWith("Query Cancelled", expect.anything());
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
