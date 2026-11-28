import "../setup-dom";
import { mockToastSuccess, mockToastError } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { renderHook, act, waitFor } from "@testing-library/react";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";

import { useMonitoringData } from "@/hooks/use-monitoring-data";
import type { DatabaseConnection } from "@/lib/types";
import path from "node:path";
import { readFileSync } from "node:fs";

// =============================================================================
// Test Data
// =============================================================================
const mockConnection: DatabaseConnection = {
  id: "mon-pg-1",
  name: "Test PostgreSQL",
  type: "postgres",
  host: "localhost",
  port: 5432,
  user: "testuser",
  password: "testpass",
  database: "testdb",
  createdAt: new Date("2025-01-01T00:00:00Z"),
  environment: "development",
};

const mockMonitoringResponse = {
  timestamp: new Date().toISOString(),
  overview: {
    version: "15.4",
    uptime: 86400,
    startTime: new Date().toISOString(),
    connections: { active: 5, idle: 10, total: 15, max: 100 },
    databaseSize: "256 MB",
  },
  performance: {
    queriesPerSecond: 150,
    avgQueryTime: 2.5,
    cacheHitRatio: 99.1,
    transactionsPerSecond: 50,
  },
  slowQueries: [],
  activeSessions: [],
};

// =============================================================================
// useMonitoringData Tests
// =============================================================================
describe("useMonitoringData", () => {
  beforeEach(() => {
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  // ── Returns null data when connection is null ──────────────────────────────

  test("returns null data when connection is null", () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useMonitoringData(null));

    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  // ── Fetches monitoring data on connection change ───────────────────────────

  test("fetches monitoring data on connection change", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    const monCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
    );
    expect(monCall).toBeDefined();
    expect(monCall![1]).toMatchObject({ method: "POST" });
  });

  // ── Sets loading true during fetch, false after ────────────────────────────

  test("sets loading true during fetch, false after", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    // Loading should be true initially (fetch in progress)
    // Eventually resolves
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data).not.toBeNull();
  });

  // ── Sets data from successful response ─────────────────────────────────────

  test("sets data from successful response", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.data!.overview).toBeDefined();
    expect(result.current.data!.performance).toBeDefined();
    expect(result.current.error).toBeNull();
    expect(result.current.lastUpdated).not.toBeNull();
  });

  // ── Sets error from failed response ────────────────────────────────────────

  test("sets error from failed response", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: false, status: 500, json: { error: "Database unreachable" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });

    expect(result.current.error).toBe("Database unreachable");
    expect(result.current.loading).toBe(false);
  });

  // Under governance the route refuses a user session with 403 (docs/GOVERNANCE.md#grants-and-the-connection-list). The
  // page shows that refusal through the same error path as any other failed read, with the route's own sentence.
  test("a governance refusal (403) is the page's error, in the route's sentence", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: false, status: 403, json: { error: "Unauthorized. Admin access required." } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });

    expect(result.current.error).toBe("Unauthorized. Admin access required.");
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  // ── Does not clear existing data on error ──────────────────────────────────

  test("does not clear existing data on error", async () => {
    // First, load data successfully
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    // Now make fetch fail
    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/monitoring": { ok: false, status: 500, json: { error: "Temporary failure" } },
    });

    await act(async () => {
      await result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });

    // Data should still be present (stale data preserved)
    expect(result.current.data).not.toBeNull();
  });

  // ── refresh triggers a new fetch ───────────────────────────────────────────

  test("refresh triggers a new fetch", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    const callCountBefore = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
    ).length;

    await act(async () => {
      await result.current.refresh();
    });

    const callCountAfter = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
    ).length;

    expect(callCountAfter).toBeGreaterThan(callCountBefore);
  });

  // ── killSession calls /api/db/maintenance with type 'kill' ─────────────────

  test("killSession calls /api/db/maintenance with type kill", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "Session killed" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await act(async () => {
      await result.current.killSession(12345);
    });

    const maintenanceCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/maintenance"),
    );
    expect(maintenanceCall).toBeDefined();

    const body = JSON.parse(maintenanceCall![1]!.body as string);
    expect(body.type).toBe("kill");
    expect(body.target).toBe("12345");
    expect(body.connection).toBeDefined();
  });

  // ── killSession returns true on success ────────────────────────────────────

  test("killSession returns true on success", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "Session killed" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let killResult = false;
    await act(async () => {
      killResult = await result.current.killSession(12345);
    });

    expect(killResult).toBe(true);
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  // ── killSession returns false on failure ───────────────────────────────────

  test("killSession returns false on failure", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: false, status: 500, json: { error: "Permission denied" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let killResult = true;
    await act(async () => {
      killResult = await result.current.killSession(12345);
    });

    expect(killResult).toBe(false);
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── runMaintenance calls correct endpoint ──────────────────────────────────

  test("runMaintenance calls correct endpoint", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "VACUUM completed" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let maintenanceResult = false;
    await act(async () => {
      maintenanceResult = await result.current.runMaintenance("vacuum", "public.users");
    });

    expect(maintenanceResult).toBe(true);

    const maintenanceCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/maintenance"),
    );
    expect(maintenanceCall).toBeDefined();

    const body = JSON.parse(maintenanceCall![1]!.body as string);
    expect(body.type).toBe("vacuum");
    expect(body.target).toBe("public.users");
    expect(mockToastSuccess).toHaveBeenCalled();
  });

  // #772: the container travels beside the target, so a provider can act on the namespace the
  // row named instead of guessing one from a bare name.
  test("runMaintenance sends the container it was given", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "VACUUM completed" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await act(async () => {
      await result.current.runMaintenance("vacuum", "users", "reporting");
    });

    const maintenanceCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/maintenance"),
    );
    const body = JSON.parse(maintenanceCall![1]!.body as string);
    expect(body.target).toBe("users");
    expect(body.container).toBe("reporting");
  });

  // ── a refused operation is reported as refused, not as a green tick ────────

  test("runMaintenance reports an HTTP 200 carrying success:false as a failure", async () => {
    /*
      The route answers 200 whenever the STATEMENT reached the engine; whether the engine
      DID the work is `result.success`, and reading only the status code made every
      refusal a green success toast. Measured through the real MySQL provider on
      2026-08-25: OPTIMIZE on a table that is not there answers
      `{"success":false,"message":"OPTIMIZE failed: u9v.missing: Table 'u9v.missing'
      doesn't exist"}` with a 200, so the operator was told the optimize completed and
      the Operations tab logged it as a success.
    */
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": {
        ok: true,
        json: { success: false, message: "OPTIMIZE failed: u9v.missing: Table 'u9v.missing' doesn't exist" },
      },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let maintenanceResult = true;
    await act(async () => {
      maintenanceResult = await result.current.runMaintenance("optimize", "missing");
    });

    // The boolean is what OperationsTab writes into its own log, so it has to carry the
    // engine's verdict rather than the transport's.
    expect(maintenanceResult).toBe(false);
    expect(mockToastError).toHaveBeenCalledWith("OPTIMIZE failed: u9v.missing: Table 'u9v.missing' doesn't exist");
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });

  // ── history is empty initially ─────────────────────────────────────────────

  test("history is empty initially", () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useMonitoringData(null));

    expect(result.current.history).toEqual([]);
  });

  // ── history grows after successful fetch ───────────────────────────────────

  test("history grows after successful fetch", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.history.length).toBeGreaterThan(0);
    expect(result.current.history[0]).toHaveProperty("timestamp");
    expect(result.current.history[0]).toHaveProperty("data");
  });

  // ── runMaintenance returns false on failure ────────────────────────────

  test("runMaintenance returns false on failure", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: false, status: 500, json: { error: "Permission denied" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let maintenanceResult = true;
    await act(async () => {
      maintenanceResult = await result.current.runMaintenance("vacuum", "public.users");
    });

    expect(maintenanceResult).toBe(false);
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── runMaintenanceOutcome carries the refusal's own sentence (#1418) ────
  //
  // A boolean cannot say why. The Operations tab writes the reason into its operation log and shows it in the
  // dialog that asked, so the sentence has to leave the hook as well as reach the toast.

  test("runMaintenanceOutcome carries the route's sentence for a 4xx refusal, and toasts it", async () => {
    const sentence = "This connection is read-only: turn off Read-only in its settings to write.";
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: false, status: 400, json: { error: sentence } },
    });
    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.runMaintenanceOutcome("load", "docs_int64", "default");
    });

    expect(outcome).toEqual({ success: false, error: sentence });
    expect(mockToastError).toHaveBeenCalledWith(sentence);
  });

  test("runMaintenanceOutcome carries the engine's own message for a 200 the engine refused", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: false, message: "OPTIMIZE failed: no such table" } },
    });
    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.runMaintenanceOutcome("optimize", "missing");
    });

    expect(outcome).toEqual({ success: false, error: "OPTIMIZE failed: no such table" });
  });

  test("runMaintenanceOutcome answers a run that worked with no error, and no connection with no request", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "VACUUM completed" } },
    });
    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.runMaintenanceOutcome("vacuum", "users", "public");
    });
    expect(outcome).toEqual({ success: true });

    const { result: unselected } = renderHook(() => useMonitoringData(null));
    await act(async () => {
      outcome = await unselected.current.runMaintenanceOutcome("vacuum");
    });
    expect(outcome).toEqual({ success: false });
  });

  test("a connection whose panels are not read sends no monitoring read, and still runs its maintenance and kill with their toasts", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "VACUUM completed" } },
    });
    const monitoringReads = () =>
      fetchMock.mock.calls.filter((call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"))
        .length;
    const { result } = renderHook(() => useMonitoringData(mockConnection, undefined, undefined, false));
    await act(async () => {
      result.current.setRefreshInterval(100);
      result.current.setAutoRefresh(true);
    });
    await act(async () => {
      await result.current.refresh();
    });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.runMaintenanceOutcome("vacuum");
    });
    expect(outcome).toEqual({ success: true });
    expect(mockToastSuccess).toHaveBeenCalledWith("VACUUM completed");
    let killed = false;
    await act(async () => {
      killed = await result.current.killSession(7);
    });
    expect(killed).toBe(true);
    expect(mockToastSuccess).toHaveBeenCalledWith("Session 7 terminated successfully");

    expect(monitoringReads()).toBe(0);
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
    act(() => {
      result.current.setAutoRefresh(false);
    });
  });

  // ── killSession returns false when connection is null ──────────────────

  test("killSession returns false when connection is null", async () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useMonitoringData(null));

    let killResult = true;
    await act(async () => {
      killResult = await result.current.killSession(12345);
    });

    expect(killResult).toBe(false);
  });

  // ── runMaintenance returns false when connection is null ────────────────

  test("runMaintenance returns false when connection is null", async () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useMonitoringData(null));

    let maintenanceResult = true;
    await act(async () => {
      maintenanceResult = await result.current.runMaintenance("vacuum");
    });

    expect(maintenanceResult).toBe(false);
  });

  // ── setAutoRefresh enables/disables auto-refresh ───────────────────────

  test("setAutoRefresh enables auto-refresh", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.autoRefresh).toBe(false);

    act(() => {
      result.current.setAutoRefresh(true);
    });

    expect(result.current.autoRefresh).toBe(true);

    act(() => {
      result.current.setAutoRefresh(false);
    });

    expect(result.current.autoRefresh).toBe(false);
  });

  // ── setRefreshInterval changes interval ────────────────────────────────

  test("setRefreshInterval changes the refresh interval", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.refreshInterval).toBe(30000); // default

    act(() => {
      result.current.setRefreshInterval(5000);
    });

    expect(result.current.refreshInterval).toBe(5000);
  });

  // ── clears history on connection change ────────────────────────────────

  test("clears history when connection changes to null", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result, rerender } = renderHook(({ conn }) => useMonitoringData(conn), {
      initialProps: { conn: mockConnection as DatabaseConnection | null },
    });

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.history.length).toBeGreaterThan(0);

    // Change connection to null
    rerender({ conn: null });

    await waitFor(() => {
      expect(result.current.data).toBeNull();
    });

    expect(result.current.history).toEqual([]);
  });

  // ── handles fetch exception (non-Error) ────────────────────────────────

  test("handles fetch rejection with non-Error", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw "string error";
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });

    expect(result.current.error).toBe("Unknown error");

    globalThis.fetch = originalFetch;
  });

  // ── killSession handles fetch exception ────────────────────────────────

  test("killSession handles fetch exception", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    // Now make maintenance endpoint throw
    restoreGlobalFetch();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/maintenance")) {
        throw new Error("Network failure");
      }
      return new Response(JSON.stringify(mockMonitoringResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    let killResult = true;
    await act(async () => {
      killResult = await result.current.killSession(99);
    });

    expect(killResult).toBe(false);
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── runMaintenance handles fetch exception ─────────────────────────────

  test("runMaintenance handles fetch exception", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    restoreGlobalFetch();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/maintenance")) {
        throw new Error("Connection refused");
      }
      return new Response(JSON.stringify(mockMonitoringResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    let maintenanceResult = true;
    await act(async () => {
      maintenanceResult = await result.current.runMaintenance("analyze");
    });

    expect(maintenanceResult).toBe(false);
    expect(mockToastError).toHaveBeenCalled();
  });

  // ── Timestamp string → Date conversion ─────────────────────────────────

  test("converts timestamp string to Date object", async () => {
    const isoTimestamp = "2026-01-15T10:30:00.000Z";
    const responseWithTimestamp = {
      ...mockMonitoringResponse,
      timestamp: isoTimestamp,
    };

    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: responseWithTimestamp },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    // timestamp should be converted to Date
    expect(result.current.data!.timestamp).toBeInstanceOf(Date);
  });

  // ── overview.startTime → Date conversion ───────────────────────────────

  test("converts overview.startTime string to Date object", async () => {
    const isoStart = "2026-01-15T08:00:00.000Z";
    const responseWithStartTime = {
      ...mockMonitoringResponse,
      overview: { ...mockMonitoringResponse.overview, startTime: isoStart },
    };

    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: responseWithStartTime },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.data!.overview!.startTime).toBeInstanceOf(Date);
  });

  // ── Response without overview.startTime (no crash) ─────────────────────

  test("handles response without overview.startTime", async () => {
    const noStartResponse = {
      ...mockMonitoringResponse,
      overview: {
        ...mockMonitoringResponse.overview,
        startTime: undefined,
      },
    };

    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: noStartResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    // Should not crash even without startTime
    expect(result.current.data!.overview).toBeDefined();
  });

  // ── runMaintenance uses result.message ─────────────────────────────────

  test("runMaintenance uses result.message when provided", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "VACUUM completed on public.users" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await act(async () => {
      await result.current.runMaintenance("vacuum", "public.users");
    });

    expect(mockToastSuccess).toHaveBeenCalledWith("VACUUM completed on public.users");
  });

  // ── runMaintenance keeps rows, and drops them when the next result has none ─

  test("runMaintenance exposes the rows a result carried, then clears them", async () => {
    let calls = 0;
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": () => {
        calls += 1;
        if (calls === 1) {
          return {
            ok: true,
            json: {
              success: true,
              message: "Server info retrieved (1 metrics)",
              rows: [{ section: "Server", key: "redis_version", value: "7.2.4" }],
              fields: ["section", "key", "value"],
            },
          };
        }
        return { ok: true, json: { success: true, message: "VACUUM completed" } };
      },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await act(async () => {
      await result.current.runMaintenance("analyze");
    });

    expect(result.current.maintenanceReport).toEqual({
      rows: [{ section: "Server", key: "redis_version", value: "7.2.4" }],
      fields: ["section", "key", "value"],
    });

    await act(async () => {
      await result.current.runMaintenance("vacuum");
    });

    expect(result.current.maintenanceReport).toBeNull();
  });

  test("a refused or failed maintenance call clears the table the last one left", async () => {
    const infoReply = {
      ok: true,
      json: {
        success: true,
        message: "Server info retrieved (1 metrics)",
        rows: [{ section: "Server", key: "redis_version", value: "7.2.4" }],
        fields: ["section", "key", "value"],
      },
    };
    const replies: Array<() => typeof infoReply> = [
      () => infoReply,
      () => ({ ok: true, json: { success: false, message: "refused" } }) as unknown as typeof infoReply,
      () => infoReply,
      () => {
        throw new Error("Network failure");
      },
    ];
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": () => (replies.shift() as () => typeof infoReply)(),
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    for (let i = 0; i < 2; i += 1) {
      await act(async () => {
        await result.current.runMaintenance("analyze");
      });
      expect(result.current.maintenanceReport?.rows).toHaveLength(1);

      await act(async () => {
        await result.current.runMaintenance("analyze");
      });
      expect(result.current.maintenanceReport).toBeNull();
    }
  });

  test("a result with rows but no fields, or fields but no rows, is not a table", async () => {
    const replies = [
      { success: true, message: "a", rows: [{ k: 1 }] },
      { success: true, message: "b", fields: ["k"] },
      { success: true, message: "c", rows: [], fields: ["k"] },
    ];
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": () => ({ ok: true, json: replies.shift() }),
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await result.current.runMaintenance("analyze");
      });
      expect(result.current.maintenanceReport).toBeNull();
    }
  });

  // ── A switch while the call is in flight does not adopt its table ──────

  test("a connection switch while maintenance is in flight leaves the table with the selection that asked", async () => {
    const secondConnection: DatabaseConnection = {
      ...mockConnection,
      id: "mon-pg-2",
      name: "Second DB",
    };

    // Hold the maintenance reply open, so the switch below happens while the
    // call that connection 1 asked for is still outstanding. The table that
    // reply carries must not appear under connection 2.
    let releaseMaintenance: (() => void) | undefined;
    const maintenanceHeld = new Promise<void>((resolve) => {
      releaseMaintenance = resolve;
    });

    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": async () => {
        await maintenanceHeld;
        return {
          ok: true,
          json: {
            success: true,
            message: "Server info retrieved (1 metrics)",
            rows: [{ section: "Server", key: "redis_version", value: "7.2.4" }],
            fields: ["section", "key", "value"],
          },
        };
      },
    });

    const { result, rerender } = renderHook(({ conn }) => useMonitoringData(conn), {
      initialProps: { conn: mockConnection as DatabaseConnection },
    });

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let maintenanceDone: Promise<boolean> | undefined;
    act(() => {
      maintenanceDone = result.current.runMaintenance("analyze");
    });

    rerender({ conn: secondConnection });

    expect(result.current.maintenanceReport).toBeNull();

    releaseMaintenance?.();

    await act(async () => {
      await maintenanceDone;
    });

    expect(result.current.maintenanceReport).toBeNull();

    // Coming back is a new selection, so the table does not reappear.
    rerender({ conn: mockConnection });

    expect(result.current.maintenanceReport).toBeNull();
  });

  // ── runMaintenance uses fallback when result.message empty ─────────────

  test("runMaintenance uses fallback when result.message is empty", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
      "/api/db/maintenance": { ok: true, json: { success: true, message: "" } },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await act(async () => {
      await result.current.runMaintenance("analyze");
    });

    expect(mockToastSuccess).toHaveBeenCalledWith("analyze completed successfully");
  });

  // ── killSession with non-Error throw ──────────────────────────────────

  test("killSession with non-Error throw shows fallback message", async () => {
    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    // Override fetch to throw a non-Error
    restoreGlobalFetch();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/maintenance")) {
        throw "non-error string";
      }
      return new Response(JSON.stringify(mockMonitoringResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    let killResult = true;
    await act(async () => {
      killResult = await result.current.killSession(99);
    });

    expect(killResult).toBe(false);
    expect(mockToastError).toHaveBeenCalledWith("Failed to kill session");
  });

  // ── Connection change clears data and aborts ──────────────────────────

  test("connection change to different connection resets history and fetches", async () => {
    const secondConnection: DatabaseConnection = {
      ...mockConnection,
      id: "mon-pg-2",
      name: "Second DB",
    };

    mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result, rerender } = renderHook(({ conn }) => useMonitoringData(conn), {
      initialProps: { conn: mockConnection as DatabaseConnection | null },
    });

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    expect(result.current.history.length).toBeGreaterThan(0);

    // Switch to second connection
    rerender({ conn: secondConnection });

    // History should reset (new connection)
    await waitFor(() => {
      // After reconnection, history may grow again from new fetch
      expect(result.current.data).not.toBeNull();
    });
  });

  // ── A switch shows none of the previous connection's history ──────────

  test("a connection switch shows none of the previous connection's history", async () => {
    const secondConnection: DatabaseConnection = {
      ...mockConnection,
      id: "mon-pg-2",
      name: "Second DB",
    };

    // Hold the second connection's response open, so the assertion below can
    // observe the window between the switch and the new data landing. That
    // window is the point: no point from mon-pg-1 may be visible inside it.
    let releaseSecond: (() => void) | undefined;
    const secondLanded = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let calls = 0;

    mockGlobalFetch({
      "/api/db/monitoring": async () => {
        calls += 1;
        if (calls > 1) await secondLanded;
        return { ok: true, json: mockMonitoringResponse };
      },
    });

    const { result, rerender } = renderHook(({ conn }) => useMonitoringData(conn), {
      initialProps: { conn: mockConnection as DatabaseConnection | null },
    });

    await waitFor(() => {
      expect(result.current.history.length).toBeGreaterThan(0);
    });

    rerender({ conn: secondConnection });

    await waitFor(() => {
      expect(result.current.history).toEqual([]);
    });

    releaseSecond?.();

    await waitFor(() => {
      expect(result.current.history.length).toBeGreaterThan(0);
    });
  });

  // ── A switch shows none of the previous connection's payload ──────────
  // The payload belongs to the selection that read it, as history does: a connection whose read is refused must
  // answer its own error and no data, never the previous connection's panels under its own name.

  test("a connection switch shows none of the previous connection's data, and a refused read is the new one's error", async () => {
    const refused: DatabaseConnection = { ...mockConnection, id: "mon-k8s-refused", name: "Refused cluster" };

    let releaseRefused: (() => void) | undefined;
    const refusedLanded = new Promise<void>((resolve) => {
      releaseRefused = resolve;
    });

    mockGlobalFetch({
      "/api/db/monitoring": async (req) => {
        const body = (await req.json()) as { connection: DatabaseConnection };
        if (body.connection.id === refused.id) {
          await refusedLanded;
          return { ok: false, status: 400, json: { error: "overview read refused" } };
        }
        return { ok: true, json: mockMonitoringResponse };
      },
    });

    const { result, rerender } = renderHook(({ conn }) => useMonitoringData(conn), {
      initialProps: { conn: mockConnection as DatabaseConnection },
    });

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    rerender({ conn: refused });

    // The window before the new connection's answer lands holds none of the previous one's payload.
    expect(result.current.data).toBeNull();

    releaseRefused?.();

    await waitFor(() => {
      expect(result.current.error).toBe("overview read refused");
    });
    expect(result.current.data).toBeNull();
  });

  // ── Returning after a failed excursion starts a fresh chart ───────────

  test("returning to a connection after a failed one starts a fresh history", async () => {
    const unreachable: DatabaseConnection = {
      ...mockConnection,
      id: "mon-pg-unreachable",
      name: "Unreachable DB",
    };

    mockGlobalFetch({
      "/api/db/monitoring": async (req) => {
        const body = (await req.json()) as { connection: DatabaseConnection };
        // The excursion never settles: this host's monitoring read 500s, so it
        // leaves nothing behind that could re-key the buffer.
        if (body.connection.id === unreachable.id) {
          return { ok: false, status: 500, json: { error: "unreachable" } };
        }
        return { ok: true, json: mockMonitoringResponse };
      },
    });

    const { result, rerender } = renderHook(({ conn }) => useMonitoringData(conn), {
      initialProps: { conn: mockConnection as DatabaseConnection },
    });

    await waitFor(() => {
      expect(result.current.history.length).toBe(1);
    });
    const beforeExcursion = result.current.lastUpdated;

    rerender({ conn: unreachable });

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.history).toEqual([]);

    rerender({ conn: mockConnection });

    // Re-selecting is a new selection, not a resumption: nothing may be on the
    // chart until this selection has collected a sample of its own.
    expect(result.current.history).toEqual([]);

    await waitFor(() => {
      expect(result.current.lastUpdated).not.toBe(beforeExcursion);
    });

    // Exactly one fresh sample - the point recorded before the excursion must
    // not be spliced onto it across the dead interval.
    expect(result.current.history.length).toBe(1);
  });

  // ── Auto-refresh interval fires ───────────────────────────────────────

  test("auto-refresh interval fires and triggers fetch", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    const callsBefore = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
    ).length;

    // Enable auto-refresh with very short interval
    act(() => {
      result.current.setRefreshInterval(100);
      result.current.setAutoRefresh(true);
    });

    // Waits on the fact this test asserts - the call count rising - instead of on 200ms of
    // wall clock. The interval is armed at 100ms, so the sleep this replaces was betting that
    // two interval periods fit inside one 200ms sleep, which is a bet a machine running every
    // other test file at the same time loses. The wait cannot pass early: nothing but the
    // interval issues a monitoring call after `callsBefore` is read.
    await waitFor(() => {
      const callsAfter = fetchMock.mock.calls.filter(
        (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
      ).length;
      expect(callsAfter).toBeGreaterThan(callsBefore);
    });

    // Clean up
    act(() => {
      result.current.setAutoRefresh(false);
    });
  });

  // ── Auto-refresh cleared when disabled ────────────────────────────────

  test("auto-refresh stops when disabled", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    // Enable and immediately disable
    act(() => {
      result.current.setRefreshInterval(100);
      result.current.setAutoRefresh(true);
    });

    act(() => {
      result.current.setAutoRefresh(false);
    });

    const callsAfterDisable = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
    ).length;

    // THE SLEEP STAYS HERE, and it is the one shape of sleep that survives a busy machine.
    // This is a negative: it asserts that nothing fires. There is no fact to wait on, and a
    // `waitFor` would only prove the count had not risen YET. What makes it sound under load
    // is deadline ordering rather than elapsed time: the interval was armed at 100ms and this
    // sleep is due at 200ms, so however far behind the machine falls, an interval that was
    // never cleared is overdue before this timer and runs first. Slowness delays both timers
    // together and cannot reorder them, so a stall makes this negative stricter, never vacuous.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    const callsLater = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/monitoring"),
    ).length;

    expect(callsLater).toBe(callsAfterDisable);
  });

  // ── refresh with null connection returns early ─────────────────────────

  test("refresh with null connection clears data and skips fetch", async () => {
    const fetchMock = mockGlobalFetch({});

    const { result } = renderHook(() => useMonitoringData(null));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // ── AbortError rejection is ignored ─────────────────────────────────────

  test("ignores AbortError rejections without setting error", async () => {
    const originalFetch = globalThis.fetch;
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    globalThis.fetch = (async () => {
      throw abortError;
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useMonitoringData(mockConnection));

    // The control, and it is deterministic rather than lucky: `fetchData` calls `setLoading(true)`
    // before its first await, and `renderHook` is act-wrapped, so the mount effect has run and the
    // state is committed by the time this line reads it. Reading `true` here is what proves the
    // fetch was issued at all, so the three silence assertions below cannot pass because nothing
    // ever happened.
    expect(result.current.loading).toBe(true);

    // Then wait on the `finally`, which is the moment the rejection has been handled. The 50ms
    // sleep this replaces was a guess at how long a rejected promise takes to come back, and a
    // machine that missed the guess read the three facts below while the fetch was still in
    // flight - where they are all true for the wrong reason.
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    // Cancellation must be silent: no error, no data
    expect(result.current.error).toBeNull();
    expect(result.current.data).toBeNull();

    globalThis.fetch = originalFetch;
  });
});

describe("useMonitoringData previewMaintenance (spec 3.11)", () => {
  beforeEach(() => {
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  const PREVIEW = { summary: "Load Object reads users.", facts: [{ label: "Rows", value: "12" }] };

  test("posts the operation, the object, its container and the connection, and answers the route's preview", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/maintenance/preview": { ok: true, json: { preview: PREVIEW } },
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });
    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    let answered: unknown;
    await act(async () => {
      answered = await result.current.previewMaintenance("compact", "users", "public");
    });

    expect(answered).toEqual(PREVIEW);
    const call = fetchMock.mock.calls.find(
      (entry) => typeof entry[0] === "string" && entry[0].includes("/api/db/maintenance/preview"),
    );
    expect(JSON.parse(call![1]!.body as string)).toMatchObject({
      type: "compact",
      target: "users",
      container: "public",
      connection: { id: "mon-pg-1" },
    });
    // The dialog that asked shows the answer; the hook announces nothing.
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a refused preview raises the route's own sentence and shows no toast", async () => {
    mockGlobalFetch({
      "/api/db/maintenance/preview": { status: 400, ok: false, json: { error: "This operation has no preview" } },
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });
    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await expect(result.current.previewMaintenance("disarm", "users")).rejects.toThrow("This operation has no preview");
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a failure with no sentence raises one naming the operation", async () => {
    mockGlobalFetch({
      "/api/db/maintenance/preview": { status: 500, ok: false, json: {} },
      "/api/db/monitoring": { ok: true, json: mockMonitoringResponse },
    });
    const { result } = renderHook(() => useMonitoringData(mockConnection));
    await waitFor(() => {
      expect(result.current.data).not.toBeNull();
    });

    await expect(result.current.previewMaintenance("compact", "users")).rejects.toThrow("Failed to preview compact");
  });

  test("with no connection it raises before any request", async () => {
    const fetchMock = mockGlobalFetch({});
    const { result } = renderHook(() => useMonitoringData(null));

    await expect(result.current.previewMaintenance("compact", "users")).rejects.toThrow("No connection is selected");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const ROOT = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");
/** Prose is one sentence per line, so a sentence that spans lines is compared with its line breaks read as spaces. */
const flat = (text: string): string => text.replace(/\s*\n\s*/g, " ");

describe("the kill a refused session gets", () => {
  test("a refused kill throws the provider's message and shows it as an error toast (cl-ops F2)", () => {
    const hook = read("src/hooks/use-monitoring-data.ts");
    expect(hook).toContain('throw new Error(result.error || "Failed to kill session");');
    expect(hook).toContain("toast.error(errorMessage);");
  });

  test("the Sessions panel asks before it terminates, and the hook reports the session terminated (U98)", () => {
    // The panel's copy as the shared UI holds it today; U98 changes both.
    expect(read("src/components/monitoring/tabs/SessionsTab.tsx")).toContain("Terminate Session?");
    const dialog =
      "will forcefully end the connection and may cause data loss if the session has uncommitted transactions";
    expect(flat(read("src/components/monitoring/tabs/SessionsTab.tsx"))).toContain(dialog);
    expect(read("src/hooks/use-monitoring-data.ts")).toContain("`Session ${pid} terminated successfully`");
  });
});
