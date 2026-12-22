import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CallContext,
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
import * as realAuth from "@/lib/auth";
import type { SessionReading, UserPayload } from "@/lib/auth";
import { getServerAuditBuffer } from "@/lib/audit";
import { forgetStorageLocation } from "@/lib/data-dir";
import { clearProviderCache } from "@/lib/db/factory";
import type { ProviderCapabilities } from "@/lib/db/types";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetUsedRunConfirmations } from "@/lib/api/run-confirmation-token";
import { resetSessionExclusivity } from "@/lib/api/session-exclusivity";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider } from "@/lib/storage/factory";
import { SchemaDiff } from "@/components/SchemaDiff";
import { useStudioMigration } from "@/hooks/use-studio-migration";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { servingCommittedPackageOver } from "../helpers/committed-package-catalog";
import { createMockRequest } from "../helpers/mock-next";
import { mockSchema } from "../fixtures/schemas";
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

let txState: "in-transaction" | "not-in-transaction" = "not-in-transaction";
const openedDatabases: (string | undefined)[] = [];
const executedStatements: string[] = [];

const IMPL: ProviderImpl<object> = {
  open: async (ctx: OpenContext): Promise<OpenAnswer<object>> => {
    openedDatabases.push((ctx.connection as { database?: string }).database);
    return { handle: {} };
  },
  close: async () => {},
  health: async () => ({ databaseSize: "0 B", cacheHitRatio: "100%", slowQueries: [], activeSessions: [] }),
  console: {
    execute: async (_h: object, req: ExecuteRequest, _ctx: CallContext): Promise<ExecuteAnswer> => {
      executedStatements.push(req.statement);
      return {
        results: [],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(req.transaction ? { sessionState: txState } : {}),
      };
    },
    transaction: async (_h: object, req: TransactionRequest): Promise<TransactionAnswer> => {
      if (req.action === "state") return { sessionState: txState };
      if (req.action === "begin") {
        txState = "in-transaction";
        return { sessionState: "in-transaction", stateReported: true };
      }
      txState = "not-in-transaction";
      return { sessionState: "not-in-transaction" };
    },
    endScope: async () => ({ openTransaction: "none" }),
  },
  objects: {
    tree: async (_h: object, req: TreeRequest): Promise<TreeAnswer> => {
      if (req.action === "containers") {
        if (!req.parent) {
          return {
            containers: [
              { name: "analytics", path: ["analytics"], level: 0 },
              { name: "postgres", path: ["postgres"], level: 0 },
            ],
          };
        }
        return { containers: [{ name: "public", path: [...req.parent, "public"], level: 1 }] };
      }
      return { objects: [] };
    },
  },
};

const { POST: providerMetaPOST } = await import("@/app/api/db/provider-meta/route");
const { POST: schemaMigrationPOST } = await import("@/app/api/db/schema-migration/route");
const { POST: sqlWritingPOST } = await import("@/app/api/db/sql-writing/route");

const TARGET_SNAPSHOT = {
  id: "e2e-snap",
  connectionId: "e2e-conn",
  connectionName: "E2E",
  databaseType: "postgres",
  schema: [
    ...mockSchema,
    {
      name: "widgets",
      kind: "table",
      path: ["public", "widgets"],
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
      indexes: [],
      foreignKeys: [],
    },
  ],
  createdAt: new Date("2026-02-01T00:00:00Z"),
  label: "Target Widgets",
};

describe("Phase 4 (C1) E2E: SchemaDiff -> Studio callback -> real POST /api/db/schema-migration", () => {
  let prevDataDir: string | undefined;
  let tempDir: string;
  let origFetch: typeof globalThis.fetch;
  let origGetSnapshots: typeof storage.getSchemaSnapshots;

  beforeAll(() => {
    prevDataDir = process.env.DATA_DIR;
    tempDir = mkdtempSync(join(tmpdir(), "libredb-c1-e2e-"));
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
    txState = "not-in-transaction";
    openedDatabases.length = 0;
    executedStatements.length = 0;
    clearRateLimitState();
    forgetUsedRunConfirmations();
    resetSessionExclusivity();
    clearProviderCache();
    getServerAuditBuffer().clear();
    origGetSnapshots = storage.getSchemaSnapshots;
    storage.getSchemaSnapshots = () => [TARGET_SNAPSHOT] as never;
    origFetch = globalThis.fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    storage.getSchemaSnapshots = origGetSnapshots;
    clearProviderCache();
    forgetServerCatalog();
  });

  async function runEndToEndCase(params: {
    pkg: string;
    connection: DatabaseConnection;
    activeCatalog?: string;
    containersResponse?: unknown[];
    expectedOpenedDatabase?: string;
    expectedDisplayDatabase: string;
    expectCatalogInPostBody: string | undefined;
  }) {
    const serverCat = await servingCommittedPackageOver(params.pkg, IMPL as ProviderImpl<unknown>);
    installServerCatalog(serverCat);
    const seenMigrationBodies: Record<string, unknown>[] = [];

    let capturedMetaCaps: ProviderCapabilities | undefined;
    globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
      const target = String(url);
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (target.endsWith("/api/db/provider-meta")) {
        const res = await providerMetaPOST(
          createMockRequest("/api/db/provider-meta", { method: "POST", body: parsedBody }) as never,
        );
        const cloneData = (await res.clone().json()) as { capabilities?: ProviderCapabilities };
        capturedMetaCaps = cloneData.capabilities;
        return res;
      }
      if (target.endsWith("/api/db/schema-migration")) {
        seenMigrationBodies.push(parsedBody);
        return schemaMigrationPOST(
          createMockRequest("/api/db/schema-migration", { method: "POST", body: parsedBody }) as never,
        );
      }
      if (target.endsWith("/api/db/sql-writing")) {
        return sqlWritingPOST(createMockRequest("/api/db/sql-writing", { method: "POST", body: parsedBody }) as never);
      }
      if (target.endsWith("/api/db/objects/containers")) {
        if (parsedBody.parent) {
          return new Response(
            JSON.stringify([{ name: "public", path: [...(parsedBody.parent as string[]), "public"] }]),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return new Response(JSON.stringify(params.containersResponse ?? []), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (target.endsWith("/api/db/objects/inventory")) {
        return new Response(
          JSON.stringify({
            objects: mockSchema.map((t) => ({ name: t.name, kind: "table", path: ["public", t.name] })),
            details: mockSchema.map((t) => ({
              path: ["public", t.name],
              columns: t.columns,
              indexes: t.indexes,
              foreignKeys: t.foreignKeys,
            })),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL in E2E test: ${target}`);
    }) as unknown as typeof fetch;

    function MigrationPanel() {
      const migration = useStudioMigration(params.connection, params.activeCatalog, capturedMetaCaps, false, () => {});
      return (
        <SchemaDiff
          schema={mockSchema}
          connection={params.connection}
          activeCatalog={params.activeCatalog}
          {...migration}
        />
      );
    }
    const view = render(<MigrationPanel />);

    const targetCombo = await waitFor(() => {
      const match = view.getAllByRole("combobox").find((b) => b.textContent?.includes("Select target"));
      expect(match).toBeTruthy();
      return match!;
    });
    fireEvent.click(targetCombo);
    fireEvent.click(await view.findByRole("option", { name: /Target Widgets/ }));
    fireEvent.click(await view.findByRole("button", { name: "SQL Migration" }));

    fireEvent.click(await view.findByTestId("schema-diff-migration-apply"));
    const details = await view.findByTestId("migration-confirmation-details");
    expect(details.textContent).toContain(params.expectedDisplayDatabase);
    fireEvent.click(await view.findByRole("button", { name: "Apply Migration" }));

    await waitFor(() => {
      expect(view.getByTestId("schema-diff-migration-result").textContent).toContain("Migration applied");
    });

    expect(seenMigrationBodies.length).toBe(2);
    for (const body of seenMigrationBodies) {
      if (params.expectCatalogInPostBody === undefined) {
        expect("catalog" in body).toBe(false);
      } else {
        expect(body.catalog).toBe(params.expectCatalogInPostBody);
      }
    }
    if (params.expectedOpenedDatabase !== undefined) {
      expect(openedDatabases).toContain(params.expectedOpenedDatabase);
    }
    expect(executedStatements.some((s) => s.toUpperCase().includes("WIDGETS"))).toBe(true);
    cleanup();
  }

  test("PostgreSQL with connection.database='appdb' succeeds end-to-end without sending catalog", async () => {
    await runEndToEndCase({
      pkg: "provider-postgres",
      connection: {
        id: "e2e-pg-appdb",
        name: "PG AppDB",
        type: "postgres",
        host: "db.local",
        port: 5432,
        database: "appdb",
        createdAt: new Date(0),
      },
      expectedDisplayDatabase: "appdb",
      expectCatalogInPostBody: undefined,
      expectedOpenedDatabase: "appdb",
    });
  });

  test("MySQL with connection.database='mydb' succeeds end-to-end without sending catalog", async () => {
    await runEndToEndCase({
      pkg: "provider-mysql",
      connection: {
        id: "e2e-my-db",
        name: "MySQL DB",
        type: "mysql",
        host: "db.local",
        port: 3306,
        database: "mydb",
        createdAt: new Date(0),
      },
      expectedDisplayDatabase: "mydb",
      expectCatalogInPostBody: undefined,
      expectedOpenedDatabase: "mydb",
    });
  });

  test("SQLite file-backed connection succeeds end-to-end without sending catalog", async () => {
    await runEndToEndCase({
      pkg: "provider-sqlite",
      connection: {
        id: "e2e-sqlite",
        name: "SQLite File",
        type: "sqlite",
        database: "/tmp/e2e-studio.db",
        createdAt: new Date(0),
      },
      expectedDisplayDatabase: "/tmp/e2e-studio.db",
      expectCatalogInPostBody: undefined,
      expectedOpenedDatabase: "/tmp/e2e-studio.db",
    });
  });

  test("MSSQL with connection.database='master' succeeds end-to-end without sending catalog", async () => {
    await runEndToEndCase({
      pkg: "provider-mssql",
      connection: {
        id: "e2e-mssql",
        name: "MSSQL Master",
        type: "mssql",
        host: "db.local",
        port: 1433,
        database: "master",
        createdAt: new Date(0),
      },
      expectedDisplayDatabase: "master",
      expectCatalogInPostBody: undefined,
      expectedOpenedDatabase: "master",
    });
  });

  test("Server-level PostgreSQL with activeCatalog='analytics' sends catalog='analytics' and opens 'analytics'", async () => {
    await runEndToEndCase({
      pkg: "provider-postgres",
      connection: {
        id: "e2e-pg-server",
        name: "PG Server",
        type: "postgres",
        host: "db.local",
        port: 5432,
        database: "",
        createdAt: new Date(0),
      },
      activeCatalog: "analytics",
      containersResponse: [
        { name: "analytics", path: ["analytics"] },
        { name: "postgres", path: ["postgres"] },
      ],
      expectedDisplayDatabase: "analytics",
      expectCatalogInPostBody: "analytics",
      expectedOpenedDatabase: "analytics",
    });
  });

  test("Session-container MySQL with scopes.selected='shop' displays 'shop' and succeeds without sending catalog", async () => {
    await runEndToEndCase({
      pkg: "provider-mysql",
      connection: {
        id: "e2e-my-session",
        name: "MySQL Session",
        type: "mysql",
        host: "db.local",
        port: 3306,
        database: "",
        createdAt: new Date(0),
      },
      containersResponse: [
        { name: "shop", path: ["shop"], isSessionDefault: true },
        { name: "archive", path: ["archive"] },
      ],
      expectedDisplayDatabase: "shop",
      expectCatalogInPostBody: undefined,
    });
  });
});
