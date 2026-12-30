import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import React, { useState } from "react";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ExecuteAnswer,
  ExecuteRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  TransactionAnswer,
  TransactionRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import * as realAuth from "@/lib/auth";
import type { SessionReading, UserPayload } from "@/lib/auth";
import { getServerAuditBuffer } from "@/lib/audit";
import { forgetStorageLocation } from "@/lib/data-dir";
import { clearProviderCache } from "@/lib/db/factory";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetUsedRunConfirmations } from "@/lib/api/run-confirmation-token";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider } from "@/lib/storage/factory";
import { SchemaDiff } from "@/components/SchemaDiff";
import { useStudioMigration } from "@/hooks/use-studio-migration";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { servingCommittedPackageOver } from "../helpers/committed-package-catalog";
import { createMockRequest } from "../helpers/mock-next";
import type { DatabaseConnection } from "@/lib/types";
import { storage } from "@/lib/storage";

const SESSION_ADMIN: UserPayload & { iat: number; idpSubject?: string } = {
  role: "admin",
  username: "admin",
  iat: 1_700_000_000,
};

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => SESSION_ADMIN),
  readSession: mock(async (): Promise<SessionReading> => ({ kind: "authenticated", session: SESSION_ADMIN })),
}));

/** The database behind the fake provider: what it ran, in which transaction, which statement it refuses or ends it at. */
const database = {
  opened: [] as (string | undefined)[],
  ran: [] as string[],
  state: "not-in-transaction" as "in-transaction" | "not-in-transaction",
  refuses: undefined as string | undefined,
  endsAt: undefined as string | undefined,
};

const IMPL: ProviderImpl<object> = {
  open: async (ctx: OpenContext): Promise<OpenAnswer<object>> => {
    database.opened.push((ctx.connection as { database?: string }).database);
    return { handle: {} };
  },
  close: async () => {},
  health: async () => ({ databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] }),
  console: {
    execute: async (_h: object, req: ExecuteRequest): Promise<ExecuteAnswer> => {
      if (database.refuses !== undefined && req.statement.includes(database.refuses)) {
        throw providerError("query", { message: `${database.refuses} was refused` });
      }
      database.ran.push(req.statement);
      if (database.endsAt !== undefined && req.statement.includes(database.endsAt)) {
        database.state = "not-in-transaction";
      }
      const sessionState = req.transaction ? { sessionState: database.state } : {};
      return { results: [], warnings: [], executionTimeMs: 1, pageApplied: false, ...sessionState };
    },
    transaction: async (_h: object, req: TransactionRequest): Promise<TransactionAnswer> => {
      if (req.action === "begin") database.state = "in-transaction";
      else if (req.action !== "state") database.state = "not-in-transaction";
      if (req.action === "rollback") database.ran = [];
      return { sessionState: database.state };
    },
    endScope: async () => ({ openTransaction: "none" }),
  },
  // What the route asks of a server-level connection: whether the database it is told to run in is one it lists.
  objects: {
    tree: async (_h: object, req: TreeRequest): Promise<TreeAnswer> =>
      req.action === "containers"
        ? { containers: ["analytics", "postgres"].map((name) => ({ name, path: [name], level: 0 })) }
        : { objects: [] },
  },
};

const { POST: providerMetaPOST } = await import("@/app/api/db/provider-meta/route");
const { POST: schemaMigrationPOST } = await import("@/app/api/db/schema-migration/route");
const { POST: sqlWritingPOST } = await import("@/app/api/db/sql-writing/route");

const table = (path: string[]) => ({
  name: path.at(-1)!,
  kind: "table",
  path,
  columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
  indexes: [],
  foreignKeys: [],
});

const COMMON = { name: "Lab", host: "db.local", port: 1, createdAt: new Date(0) };

/** What one case opens: the engine's own package over the fake database, and what the panel reads of it. */
interface Case {
  readonly engine: string;
  readonly connection?: Partial<DatabaseConnection>;
  /** The container path of Current Schema, and the tables it holds besides those a migration creates in it. */
  readonly root: string[];
  readonly current?: string[];
  /** The snapshot that is compared: the container it was taken in, and its tables. Without one it holds no paths. */
  readonly snapshotRoot?: string[];
  readonly snapshot: string[];
  /** The top-level containers the connection lists, the first being the session's. */
  readonly containers?: string[];
  readonly activeCatalog?: string;
}

describe("Schema Diff's Apply Migration, from the panel through the real routes (#3595)", () => {
  let prevDataDir: string | undefined;
  let tempDir: string;
  let origFetch: typeof globalThis.fetch;
  let origGetSnapshots: typeof storage.getSchemaSnapshots;
  let origGetActiveCatalog: typeof storage.getActiveCatalog;
  let activeCatalogStore: string | null = null;
  /** The migration requests, in order: the one that asks and the one that is confirmed. */
  let requests: Record<string, unknown>[] = [];
  const onSchemaChanged = mock((_connection: DatabaseConnection) => {});

  beforeAll(() => {
    prevDataDir = process.env.DATA_DIR;
    tempDir = mkdtempSync(join(tmpdir(), "libredb-migration-e2e-"));
    process.env.DATA_DIR = tempDir;
    forgetStorageLocation();
    installHostCore(createHostCore(), "test");
  });

  afterAll(() => {
    closeStorageProvider();
    resetStorageEncryptionKey();
    forgetServerCatalog();
    forgetHostCore();
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    forgetStorageLocation();
    rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    Object.assign(database, {
      opened: [],
      ran: [],
      state: "not-in-transaction",
      refuses: undefined,
      endsAt: undefined,
    });
    requests = [];
    onSchemaChanged.mockClear();
    clearRateLimitState();
    forgetUsedRunConfirmations();
    clearProviderCache();
    getServerAuditBuffer().clear();
    origGetSnapshots = storage.getSchemaSnapshots;
    origGetActiveCatalog = storage.getActiveCatalog;
    activeCatalogStore = null;
    storage.getActiveCatalog = () => activeCatalogStore;
    origFetch = globalThis.fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    storage.getSchemaSnapshots = origGetSnapshots;
    storage.getActiveCatalog = origGetActiveCatalog;
    clearProviderCache();
    forgetServerCatalog();
  });

  /** Opens the panel on the case, compares it with the snapshot and shows the migration. */
  async function open({ engine, root, current = [], snapshotRoot, snapshot, containers = [], ...rest }: Case) {
    installServerCatalog(await servingCommittedPackageOver(`provider-${engine}`, IMPL as ProviderImpl<unknown>));
    const connection = { ...COMMON, id: `e2e-${engine}`, type: engine, ...rest.connection } as DatabaseConnection;
    const wanted = snapshot.map((name) => table([...(snapshotRoot ?? []), name]));
    const schema = snapshotRoot === undefined ? wanted.map(({ path: _path, ...bare }) => bare) : wanted;
    const taken = { id: "snap", connectionId: connection.id, connectionName: "Lab", databaseType: engine };
    storage.getSchemaSnapshots = () =>
      [{ ...taken, schema, createdAt: new Date("2026-02-01T00:00:00Z"), label: "Wanted" }] as never;

    globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
      const route = String(url);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const request = createMockRequest(route, { method: "POST", body }) as never;
      if (route === "/api/db/provider-meta") return providerMetaPOST(request);
      if (route === "/api/db/sql-writing") return sqlWritingPOST(request);
      if (route === "/api/db/schema-migration") {
        requests.push(body);
        return schemaMigrationPOST(request);
      }
      if (route === "/api/db/objects/containers") {
        if (body.parent) return Response.json([{ name: "public", path: [...(body.parent as string[]), "public"] }]);
        return Response.json(containers.map((name, i) => ({ name, path: [name], isSessionDefault: i === 0 })));
      }
      // The inventory: what the case holds, and what the migration has made of it since.
      const has = (verb: string, name: string) =>
        database.ran.some((sql) => sql.includes(`${verb} TABLE`) && sql.includes(name));
      const kept = current.filter((name) => !has("DROP", name));
      const created = snapshot.filter((name) => has("CREATE", name));
      const objects = [...kept, ...created].map((name) => table([...root, name]));
      return Response.json({ objects, details: objects });
    }) as unknown as typeof fetch;

    function Shell() {
      const [tab, setTab] = useState(true);
      const [currentConnection, setCurrentConnection] = useState(connection);
      const [currentCatalog, setCurrentCatalog] = useState(rest.activeCatalog);
      const migration = useStudioMigration({
        connection: currentConnection,
        activeCatalog: currentCatalog,
        onSchemaChanged,
        onTransactionLeftOpen: () => {},
      });
      return (
        <>
          <button onClick={() => setTab(!tab)}>{"Change tab"}</button>
          <button
            onClick={() => {
              activeCatalogStore = "postgres";
              setCurrentCatalog("postgres");
            }}
          >
            {"Switch catalog"}
          </button>
          <button onClick={() => setCurrentConnection({ ...currentConnection, id: "other-conn", name: "Other" })}>
            {"Switch connection"}
          </button>
          {tab && (
            <SchemaDiff
              schema={[]}
              connection={currentConnection}
              activeCatalog={currentCatalog}
              migration={migration}
            />
          )}
        </>
      );
    }
    const view = render(<Shell />);
    const target = await waitFor(() => {
      const found = view.getAllByRole("combobox").find((box) => box.textContent?.includes("Select target"));
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(target);
    fireEvent.click(await view.findByRole("option", { name: /Wanted/ }));
    fireEvent.click(await view.findByRole("button", { name: "SQL Migration" }));
    const apply = (await view.findByTestId("schema-diff-migration-apply")) as HTMLButtonElement;
    return { view, apply };
  }

  /** Presses Apply, reads the confirmation, confirms it, and waits for the end. */
  async function applyMigration({ view, apply }: Awaited<ReturnType<typeof open>>) {
    fireEvent.click(apply);
    const confirmation = (await view.findByTestId("migration-confirmation-details")).textContent!;
    expect(requests).toHaveLength(0);
    fireEvent.click(view.getByRole("button", { name: "Apply Migration" }));
    await waitFor(() => expect(view.getByRole("button", { name: "Dismiss" })).toBeTruthy());
    return { confirmation, banner: view.getByTestId("schema-diff-migration-result").textContent! };
  }

  test("a dry run in the selected catalog shows a failed statement and stops before the next one", async () => {
    database.refuses = "bravo";
    const { view } = await open({
      engine: "postgres",
      connection: { database: "" },
      containers: ["analytics", "postgres"],
      activeCatalog: "analytics",
      root: ["analytics", "public"],
      snapshotRoot: ["analytics", "public"],
      snapshot: ["alpha", "bravo", "charlie"],
    });
    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    expect((await view.findByTestId("migration-confirmation-details")).textContent).toContain("analytics");
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await view.findByText("Dismiss");
    const banner = view.getByTestId("schema-diff-migration-result").textContent;
    expect(banner).toMatch(/Passed.*Failed.*Not run/);
    expect(banner).toContain("bravo was refused");
    expect(requests.map((body) => body.catalog)).toEqual(["analytics", "analytics"]);
    expect(onSchemaChanged).not.toHaveBeenCalled();
  });
  test("Dry Run explains why it cannot test implicit commits", async () => {
    const { view } = await open({
      engine: "mysql",
      connection: { database: "shop" },
      containers: ["shop"],
      root: ["shop"],
      snapshotRoot: ["shop"],
      snapshot: ["customers"],
    });
    const button = view.getByTestId("schema-diff-migration-dry-run");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.title).toContain("implicit commits");
  });
  test("Dry Run warns before sending and reports rollback without refreshing", async () => {
    const { view } = await open({
      engine: "postgres",
      connection: { database: "appdb" },
      root: ["public"],
      snapshotRoot: ["public"],
      snapshot: ["widgets"],
    });
    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    const details = await view.findByTestId("migration-confirmation-details");
    expect(details.textContent).toContain("DDL locks");
    expect(details.textContent).toContain("appdb");
    expect(requests).toHaveLength(0);
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await view.findByText("Dismiss");
    const banner = view.getByTestId("schema-diff-migration-result").textContent;
    expect(banner).toContain("Rollback confirmed");
    expect(banner).toMatch(/Passed.*ms/);
    expect(database.ran).toEqual([]);
    expect(onSchemaChanged).not.toHaveBeenCalled();
  });
  test("PostgreSQL: one transaction, and Current Schema is read again and matches", async () => {
    const connection = { database: "appdb" };
    const shape = { root: ["public"], snapshotRoot: ["public"], snapshot: ["customers", "widgets"] };
    const panel = await open({ engine: "postgres", connection, current: ["customers"], ...shape });
    const { confirmation, banner } = await applyMigration(panel);
    expect(confirmation).toContain("Databaseappdb");
    expect(confirmation).toContain("Schemapublic");
    expect(confirmation).toContain("Runs in one transaction.");
    expect(banner).toContain("Migration applied successfully.");
    expect(database).toMatchObject({ opened: ["appdb"], state: "not-in-transaction" });
    expect(requests).toHaveLength(2);
    expect("catalog" in requests[1]).toBe(false);
    expect(onSchemaChanged).toHaveBeenCalledTimes(1);
    expect(await panel.view.findByText("No differences found between source and target")).toBeTruthy();

    // The outcome is the shell's, so another tab and back does not lose it.
    fireEvent.click(panel.view.getByRole("button", { name: "Change tab" }));
    expect(panel.view.queryByTestId("schema-diff-migration-result")).toBeNull();
    fireEvent.click(panel.view.getByRole("button", { name: "Change tab" }));
    expect(panel.view.getByTestId("schema-diff-migration-result").textContent).toContain("applied successfully");
  });

  test("Dry Run keeps its confirmation open across an equivalent schema refresh with a new timestamp and sends the original SQL", async () => {
    const firstTs = "2026-12-26T09:00:01.000Z";
    const secondTs = "2026-12-26T09:00:02.000Z";
    let currentTs = firstTs;
    const isoSpy = spyOn(Date.prototype, "toISOString").mockImplementation(() => currentTs);
    try {
      const { view } = await open({
        engine: "postgres",
        connection: { database: "" },
        containers: ["analytics", "postgres"],
        root: ["analytics", "public"],
        snapshotRoot: ["analytics", "public"],
        snapshot: ["widgets"],
      });
      const baseFetch = globalThis.fetch;
      let inventoryCompleted = 0;
      globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
        const response = await baseFetch(url, init);
        if (String(url) === "/api/db/objects/inventory") inventoryCompleted += 1;
        return response;
      }) as unknown as typeof fetch;

      const refresh = view.getByRole("button", { name: "Refresh" });
      fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
      expect(await view.findByTestId("migration-confirmation-details")).toBeTruthy();

      // Advance the clock so the next generated migration carries a new header timestamp only.
      currentTs = secondTs;
      const beforeRefresh = inventoryCompleted;
      fireEvent.click(refresh);
      await waitFor(() => expect(inventoryCompleted).toBeGreaterThan(beforeRefresh));
      // Wait for the refreshed migration view behind the dialog to display the new timestamp.
      await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toContain(secondTs));

      // The confirmation stays open and still submits the original SQL payload that was confirmed.
      expect(view.getByTestId("migration-confirmation-details")).toBeTruthy();
      fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
      await waitFor(() => expect(view.getByRole("button", { name: "Dismiss" })).toBeTruthy());
      expect(requests).toHaveLength(2);
      expect(requests[0].mode).toBe("dry-run");
      expect(requests[1].mode).toBe("dry-run");
      expect(String(requests[0].sql)).toContain(firstTs);
      expect(String(requests[1].sql)).toContain(firstTs);
      expect(String(requests[1].sql)).not.toContain(secondTs);
    } finally {
      isoSpy.mockRestore();
    }
  });

  test("a failed read and a changed comparison keep the typed Dry Run and its original SQL", async () => {
    const { view } = await open({
      engine: "postgres",
      connection: { database: "appdb", environment: "production" },
      root: ["public"],
      snapshotRoot: ["public"],
      snapshot: ["widgets"],
    });
    const baseFetch = globalThis.fetch;
    let fail = true;
    globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== "/api/db/objects/inventory") return baseFetch(url, init);
      if (fail) return Response.json({ error: "Refresh failed" }, { status: 500 });
      const objects = [table(["public", "legacy"])];
      return Response.json({ objects, details: objects });
    }) as unknown as typeof fetch;

    const original = view.container.querySelector("pre")!.textContent;
    const refresh = view.getByRole("button", { name: "Refresh" });
    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    const input = view.getByLabelText("Type Lab to confirm") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Lab" } });
    fireEvent.click(refresh);
    await waitFor(() => expect(view.container.textContent).toContain("Refresh failed"));
    expect(view.getByLabelText("Type Lab to confirm")).toBe(input);
    expect(input.value).toBe("Lab");

    fail = false;
    fireEvent.click(refresh);
    await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toContain("legacy"));
    expect(view.getByLabelText("Type Lab to confirm")).toBe(input);
    expect(input.value).toBe("Lab");
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await view.findByText("Dismiss");
    expect(requests.map((body) => body.sql)).toEqual([original, original]);
    expect(requests[1].confirmation).toMatchObject({ typed: "Lab" });
    expect(original).not.toContain("legacy");
    expect(view.getByTestId("schema-diff-migration-result").textContent).toContain("Rollback confirmed");
    expect(view.queryByTestId("migration-confirmation-details")).toBeNull();
  });

  test("SQL Server keeps the typed Dry Run while the server rewrites the migration and after it answers", async () => {
    const root = ["shop", "dbo"];
    const { view } = await open({
      engine: "mssql",
      connection: { database: "master", environment: "production" },
      root,
      current: ["customers"],
      snapshotRoot: root,
      snapshot: ["customers", "widgets"],
    });
    const baseFetch = globalThis.fetch;
    const writing = Promise.withResolvers<void>();
    globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/db/sql-writing") await writing.promise;
      return baseFetch(url, init);
    }) as unknown as typeof fetch;
    const original = view.container.querySelector("pre")!.textContent;
    const refresh = view.getByRole("button", { name: "Refresh" });
    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    const input = view.getByLabelText("Type Lab to confirm") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Lab" } });
    fireEvent.click(refresh);
    try {
      await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toContain("server is writing"));
      expect(view.getByLabelText("Type Lab to confirm")).toBe(input);
    } finally {
      writing.resolve();
    }
    await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toContain("widgets"));
    expect(view.getByLabelText("Type Lab to confirm")).toBe(input);
    expect(input.value).toBe("Lab");
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await view.findByText("Dismiss");
    expect(requests.map((body) => body.sql)).toEqual([original, original]);
    expect(original).toContain("[shop].[dbo].[widgets]");
    expect(view.getByTestId("schema-diff-migration-result").textContent).toContain("Rollback confirmed");
    expect(database.ran).toEqual([]);
  });

  test("cancelling Dry Run or moving to another catalog sends nothing", async () => {
    const { view } = await open({
      engine: "postgres",
      connection: { database: "" },
      containers: ["analytics", "postgres"],
      root: ["analytics", "public"],
      snapshotRoot: ["analytics", "public"],
      snapshot: ["widgets"],
    });
    const switchCatalog = view.getByRole("button", { name: "Switch catalog" });
    const start = view.getByTestId("schema-diff-migration-dry-run");
    fireEvent.click(start);
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(view.queryByTestId("migration-confirmation-details")).toBeNull();
    fireEvent.click(start);
    expect(view.getByTestId("migration-confirmation-details")).toBeTruthy();
    fireEvent.click(switchCatalog);
    expect(view.queryByTestId("migration-confirmation-details")).toBeNull();
    expect(requests).toHaveLength(0);
  });

  test("Apply keeps its confirmation open when an equivalent schema refresh lands with a new timestamp", async () => {
    const firstTs = "2026-12-26T09:10:01.000Z";
    const secondTs = "2026-12-26T09:10:02.000Z";
    let currentTs = firstTs;
    const isoSpy = spyOn(Date.prototype, "toISOString").mockImplementation(() => currentTs);
    try {
      const panel = await open({
        engine: "postgres",
        connection: { database: "appdb" },
        root: ["public"],
        snapshotRoot: ["public"],
        snapshot: ["widgets"],
      });
      const baseFetch = globalThis.fetch;
      let inventoryCompleted = 0;
      globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
        const response = await baseFetch(url, init);
        if (String(url) === "/api/db/objects/inventory") inventoryCompleted += 1;
        return response;
      }) as unknown as typeof fetch;

      const refresh = panel.view.getByRole("button", { name: "Refresh" });
      fireEvent.click(panel.apply);
      expect(await panel.view.findByTestId("migration-confirmation-details")).toBeTruthy();
      currentTs = secondTs;
      const beforeRefresh = inventoryCompleted;
      fireEvent.click(refresh);
      await waitFor(() => expect(inventoryCompleted).toBeGreaterThan(beforeRefresh));
      await waitFor(() => expect(panel.view.container.querySelector("pre")?.textContent).toContain(secondTs));
      expect(panel.view.getByTestId("migration-confirmation-details")).toBeTruthy();
    } finally {
      isoSpy.mockRestore();
    }
  });

  test("Dry Run keeps the rollback unconfirmed banner when a refresh of the same source fails, and isolates target changes", async () => {
    database.endsAt = "widgets";
    const { view } = await open({
      engine: "postgres",
      connection: { database: "" },
      containers: ["analytics", "postgres"],
      root: ["analytics", "public"],
      snapshotRoot: ["analytics", "public"],
      snapshot: ["widgets"],
    });
    const baseFetch = globalThis.fetch;
    let failReads = false;
    let inventoryCompleted = 0;
    globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/db/objects/inventory") {
        if (failReads) return Response.json({ error: "Connection lost during refresh" }, { status: 500 });
        const response = await baseFetch(url, init);
        inventoryCompleted += 1;
        return response;
      }
      return baseFetch(url, init);
    }) as unknown as typeof fetch;

    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    expect((await view.findByTestId("migration-confirmation-details")).textContent).toContain("analytics");
    failReads = true;
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await waitFor(() => expect(view.getByRole("button", { name: "Dismiss" })).toBeTruthy());
    await waitFor(() => expect(view.getByText(/Connection lost during refresh/)).toBeTruthy());

    // Failed refresh of the same source must keep the rollback warning visible.
    const banner = view.getByTestId("schema-diff-migration-result");
    expect(banner.textContent).toContain("Rollback unconfirmed");
    expect(onSchemaChanged).toHaveBeenCalledTimes(1);

    // Successful refresh of the same source keeps it visible too.
    failReads = false;
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(view.queryByText(/Connection lost during refresh/)).toBeNull());
    expect(view.getByTestId("schema-diff-migration-result").textContent).toContain("Rollback unconfirmed");

    // Genuine catalog change hides the previous catalog's dry-run banner.
    const completedBeforeSwitch = inventoryCompleted;
    fireEvent.click(view.getByRole("button", { name: "Switch catalog" }));
    await waitFor(() => expect(inventoryCompleted).toBeGreaterThan(completedBeforeSwitch));
    await waitFor(() => expect(view.queryByTestId("schema-diff-migration-result")).toBeNull());

    // Even after the new catalog's read fails, the previous catalog's dry-run banner stays hidden.
    failReads = true;
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(view.getByText(/Connection lost during refresh/)).toBeTruthy());
    expect(view.queryByTestId("schema-diff-migration-result")).toBeNull();
  });

  test("Dry Run hides its banner on connection change and manual dismiss, and keeps confirmed rollback visible", async () => {
    const { view } = await open({
      engine: "postgres",
      connection: { database: "" },
      containers: ["analytics", "postgres"],
      root: ["analytics", "public"],
      snapshotRoot: ["analytics", "public"],
      snapshot: ["widgets"],
    });
    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    await view.findByTestId("migration-confirmation-details");
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await waitFor(() => expect(view.getByRole("button", { name: "Dismiss" })).toBeTruthy());
    expect(view.getByTestId("schema-diff-migration-result").textContent).toContain("Rollback confirmed");

    // Dismiss removes the banner.
    fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
    expect(view.queryByTestId("schema-diff-migration-result")).toBeNull();

    // Run again and verify switching connections isolates the result.
    fireEvent.click(view.getByTestId("schema-diff-migration-dry-run"));
    await view.findByTestId("migration-confirmation-details");
    fireEvent.click(view.getByRole("button", { name: "Start Dry Run" }));
    await waitFor(() => expect(view.getByRole("button", { name: "Dismiss" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Switch connection" }));
    await waitFor(() => expect(view.queryByTestId("schema-diff-migration-result")).toBeNull());
  });

  test("Apply keeps its banner when the schema read after an unconfirmed migration fails", async () => {
    database.endsAt = "widgets";
    const panel = await open({
      engine: "postgres",
      connection: { database: "" },
      containers: ["analytics", "postgres"],
      root: ["analytics", "public"],
      snapshotRoot: ["analytics", "public"],
      snapshot: ["widgets"],
    });
    const baseFetch = globalThis.fetch;
    let failReads = false;
    globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/db/objects/inventory" && failReads) {
        return Response.json({ error: "Connection lost during refresh" }, { status: 500 });
      }
      return baseFetch(url, init);
    }) as unknown as typeof fetch;

    failReads = true;
    const { banner } = await applyMigration(panel);
    await waitFor(() => expect(panel.view.getByText(/Connection lost during refresh/)).toBeTruthy());
    expect(banner).toContain("before Studio sent COMMIT");
    expect(panel.view.getByTestId("schema-diff-migration-result").textContent).toContain("before Studio sent COMMIT");
  });

  test("PostgreSQL: a transaction that ended early is not shown as applied, and the schema is read again", async () => {
    database.endsAt = "widgets";
    const shape = { root: ["public"], snapshotRoot: ["public"], snapshot: ["widgets"] };
    const panel = await open({ engine: "postgres", connection: { database: "appdb" }, ...shape });
    const { banner } = await applyMigration(panel);
    expect(banner).toContain(
      "The transaction ended at statement 1, before Studio sent COMMIT, so Studio does not know whether the migration was applied. Check the refreshed schema before retrying.",
    );
    expect(panel.view.getByTestId("schema-diff-migration-result").className).toContain("text-danger");
    expect(panel.view.queryByTestId("schema-diff-migration-applied")).toBeNull();
    expect(onSchemaChanged).toHaveBeenCalledTimes(1);
  });

  test("PostgreSQL on the server: it runs in the database that was read", async () => {
    const panel = await open({
      engine: "postgres",
      connection: { database: "" },
      containers: ["analytics", "postgres"],
      activeCatalog: "analytics",
      root: ["analytics", "public"],
      snapshotRoot: ["analytics", "public"],
      snapshot: ["widgets"],
    });
    const { confirmation } = await applyMigration(panel);
    expect(confirmation).toContain("Databaseanalytics");
    expect(requests.map((body) => body.catalog)).toEqual(["analytics", "analytics"]);
    expect(database.opened).toContain("analytics");
  });

  test("SQL Server: a connection to master that changes shop names shop, to the person and in the audit log", async () => {
    const dbo = ["shop", "dbo"];
    const shape = { root: dbo, current: ["customers"], snapshotRoot: dbo, snapshot: ["customers", "widgets"] };
    const panel = await open({ engine: "mssql", connection: { database: "master" }, ...shape });
    const { confirmation } = await applyMigration(panel);
    expect(confirmation).toContain("Databaseshop");
    expect(confirmation).not.toContain("master");
    expect(database.ran.join()).toContain("[shop].[dbo].[widgets]");
    const events = getServerAuditBuffer()
      .getAll()
      .filter((event) => event.type === "schema_migration");
    expect(events.map((event) => event.target)).toEqual(["schema-migration:shop", "schema-migration:shop"]);
  });

  test("MySQL: an empty database picked as the Scope gets the tables, not the one the session is in", async () => {
    const shape = { root: ["shop_next"], snapshotRoot: ["shop"], snapshot: ["customers"] };
    const panel = await open({
      engine: "mysql",
      connection: { database: "" },
      containers: ["shop_next", "shop"],
      ...shape,
    });
    const { confirmation } = await applyMigration(panel);
    expect(confirmation).toContain("Databaseshop_next");
    expect(confirmation).toContain("The BEGIN and COMMIT shown in the SQL are not sent.");
    expect(database.ran).toHaveLength(1);
    expect(database.ran[0]).toContain("`shop_next`.`customers`");
  });

  test("MySQL: a failure half way lists what stays applied, and the schema is read again", async () => {
    database.refuses = "widgets";
    const shape = { root: ["shop"], current: ["legacy"], snapshotRoot: ["shop"], snapshot: ["widgets"] };
    const panel = await open({ engine: "mysql", connection: { database: "shop" }, containers: ["shop"], ...shape });
    const { banner } = await applyMigration(panel);
    expect(banner).toContain("widgets was refused");
    const applied = panel.view.getByTestId("schema-diff-migration-applied").textContent;
    expect(applied).toBe("Applied before it stopped (1 of 2):1. DROP TABLE IF EXISTS `shop`.`legacy`");
    // What is offered next is only what is still missing.
    await waitFor(() => expect(panel.view.getByTestId("schema-diff-migration-apply")).toBeTruthy());
    const next = panel.view.container.querySelector("pre")?.textContent;
    expect(next).toContain("`shop`.`widgets`");
    expect(next).not.toContain("legacy");
  });

  test("SQLite: the file is the place, and older snapshots without paths still apply", async () => {
    const connection = { database: "/tmp/e2e-studio.db" };
    const panel = await open({
      engine: "sqlite",
      connection,
      root: [],
      snapshotRoot: undefined,
      snapshot: ["widgets"],
    });
    const { confirmation, banner } = await applyMigration(panel);
    expect(confirmation).toContain("Database/tmp/e2e-studio.db");
    expect(confirmation).toContain("Runs one statement at a time.");
    expect(banner).toContain("Migration applied successfully.");
    expect(requests[1].container).toBe("/tmp/e2e-studio.db");
  });

  test("PostgreSQL: an older snapshot without paths cannot say where, so it is not applied", async () => {
    const shape = { root: ["public"], current: ["customers"], snapshotRoot: undefined, snapshot: ["widgets"] };
    const { apply } = await open({ engine: "postgres", connection: { database: "appdb" }, ...shape });
    expect(apply.disabled).toBe(true);
    expect(apply.title).toContain("does not say which schema");
  });
});
