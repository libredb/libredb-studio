import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import React, { useCallback, useState } from "react";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { BottomPanel, type BottomPanelMode } from "@/components/studio/BottomPanel";
import { migrationSessionKey } from "@/lib/schema-diff/apply-migration";
import type { MigrationExecutionResult, UnresolvedMigrationLock } from "@/lib/schema-diff/migration-execution-types";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { mockSchema } from "../fixtures/schemas";
import { mockPostgresConnection } from "../fixtures/connections";
import { storage } from "@/lib/storage";

const SNAPSHOT_BEFORE = {
  id: "snap-before",
  connectionId: mockPostgresConnection.id,
  connectionName: mockPostgresConnection.name,
  databaseType: mockPostgresConnection.type,
  schema: [
    ...mockSchema,
    {
      name: "legacy_audit",
      kind: "table",
      path: ["public", "legacy_audit"],
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
      indexes: [],
      foreignKeys: [],
    },
  ],
  createdAt: new Date("2026-01-10T10:00:00Z"),
  label: "Before",
};

function Harness({
  onApplyMigration,
  onSchemaChanged,
}: {
  onApplyMigration: () => Promise<MigrationExecutionResult>;
  onSchemaChanged: () => Promise<void>;
}) {
  const catalog = useEngineCatalog() as ClientCatalog;
  const [mode, setMode] = useState<BottomPanelMode>("schemadiff");
  const [locks, setLocks] = useState<Record<string, UnresolvedMigrationLock>>({});

  const sessionKey = migrationSessionKey(mockPostgresConnection, catalog, undefined);
  const handleLockChange = useCallback((key: string, next: UnresolvedMigrationLock | null) => {
    setLocks((prev) => {
      if (next === null) {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: next };
    });
  }, []);

  return (
    <BottomPanel
      mode={mode}
      onSetMode={setMode}
      result={null}
      explainPlan={undefined}
      explainQuery={undefined}
      resultQuery={undefined}
      runError={undefined}
      schema={mockSchema}
      schemaContext="[]"
      activeConnection={mockPostgresConnection}
      metadata={null}
      historyKey={0}
      savedKey={0}
      maskingEnabled={false}
      onToggleMasking={undefined}
      userRole="admin"
      offersAiDescribe={true}
      maskingConfig={{
        enabled: false,
        patterns: [],
        roleSettings: { admin: { canToggle: true, canReveal: true }, user: { canToggle: false, canReveal: false } },
      }}
      editingEnabled={false}
      pendingChanges={[]}
      onCellChange={() => {}}
      onApplyChanges={() => {}}
      onDiscardChanges={() => {}}
      onLoadQuery={() => {}}
      onLoadMore={undefined}
      isLoadingMore={false}
      onExportResults={() => {}}
      onCopyResults={() => {}}
      onApplyMigration={onApplyMigration}
      onSchemaChanged={onSchemaChanged}
      unresolvedMigration={locks[sessionKey] ?? null}
      onUnresolvedMigrationChange={handleLockChange}
    />
  );
}

describe("Phase 3 (C3): durable uncertain lock across real BottomPanel tab unmounting", () => {
  let origFetch: typeof globalThis.fetch;
  let origGetSnapshots: typeof storage.getSchemaSnapshots;
  let txInTransaction = true;

  beforeEach(() => {
    txInTransaction = true;
    origGetSnapshots = storage.getSchemaSnapshots;
    storage.getSchemaSnapshots = () => [SNAPSHOT_BEFORE] as never;

    origFetch = globalThis.fetch;
    globalThis.fetch = mock((url: RequestInfo | URL) => {
      const target = String(url);
      if (target.includes("provider-meta")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              capabilities: {
                queryLanguage: "sql",
                supportsTransactions: true,
                objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
              },
            }),
        });
      }
      if (target.includes("/api/db/transaction")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ inTransaction: txInTransaction }) });
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            objects: mockSchema.map((t) => ({ name: t.name, kind: "table", path: ["public", t.name] })),
            details: mockSchema.map((t) => ({
              path: ["public", t.name],
              columns: t.columns,
              indexes: t.indexes,
              foreignKeys: t.foreignKeys,
            })),
          }),
      });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    storage.getSchemaSnapshots = origGetSnapshots;
  });

  test("lock survives dismissing banner, unmounting SchemaDiff by switching to Results tab, and remounting", async () => {
    const onSchemaChanged = mock(async () => {});
    const onApplyMigration = mock(
      async (): Promise<MigrationExecutionResult> => ({
        status: "interrupted",
        strategy: "transactional",
        statementCount: 1,
        appliedStatements: [],
        rolledBackStatements: [],
        unconfirmedStatements: [0],
        unansweredStatements: [{ index: 0, sql: "CREATE TABLE legacy_audit (id integer);", error: "Timed out" }],
        notExecutedStatements: [],
        rollback: { attempted: false, outcome: "unknown" },
        schemaRefreshRecommended: true,
        correlationId: "corr-tab-switch",
        durationMs: 25,
        message: "Outcome could not be verified.",
      }),
    );

    const view = render(<Harness onApplyMigration={onApplyMigration} onSchemaChanged={onSchemaChanged} />);

    // Open SchemaDiff compare against SNAPSHOT_BEFORE -> SQL Migration
    const triggers = await view.findAllByRole("combobox");
    fireEvent.click(triggers[1]!);
    fireEvent.click(await view.findByRole("option", { name: /Before/ }));
    fireEvent.click(await view.findByRole("button", { name: "SQL Migration" }));

    fireEvent.click(view.getByTestId("schema-diff-migration-apply"));
    fireEvent.click(await view.findByRole("button", { name: "Apply Migration" }));

    await waitFor(() => {
      expect(view.getByTestId("schema-diff-unresolved-lock")).toBeTruthy();
      expect((view.getByTestId("schema-diff-migration-apply") as HTMLButtonElement).disabled).toBe(true);
    });

    // Dismiss execution banner -> lock MUST stay visible
    fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
    expect(view.queryByTestId("schema-diff-migration-result")).toBeNull();
    expect(view.getByTestId("schema-diff-unresolved-lock")).toBeTruthy();

    // Switch BottomPanel to Results -> SchemaDiff completely unmounts
    fireEvent.click(view.getByRole("button", { name: "Results" }));
    expect(view.queryByTestId("schema-diff-migration-apply")).toBeNull();

    // Switch back to Diff -> SchemaDiff remounts fresh -> unresolved lock banner MUST persist immediately
    fireEvent.click(view.getByRole("button", { name: "Diff" }));
    expect(await view.findByTestId("schema-diff-unresolved-lock")).toBeTruthy();

    // Pick a comparison target & open SQL Migration again -> Apply Migration MUST still be locked
    const triggers2 = await view.findAllByRole("combobox");
    fireEvent.click(triggers2[1]!);
    fireEvent.click(await view.findByRole("option", { name: /Before/ }));
    fireEvent.click(await view.findByRole("button", { name: "SQL Migration" }));

    await waitFor(() => {
      expect(view.getByTestId("schema-diff-unresolved-lock")).toBeTruthy();
      expect((view.getByTestId("schema-diff-migration-apply") as HTMLButtonElement).disabled).toBe(true);
    });

    // Clicking Verify Session & Refresh while transaction is STILL open keeps lock
    fireEvent.click(view.getByTestId("schema-diff-migration-verify-unlock"));
    await waitFor(() => {
      expect((view.getByTestId("schema-diff-migration-apply") as HTMLButtonElement).disabled).toBe(true);
      expect(view.getByTestId("schema-diff-unresolved-lock")).toBeTruthy();
    });

    // Once session reports inTransaction: false AND schema reconciles, explicit verify clears lock
    txInTransaction = false;
    fireEvent.click(view.getByTestId("schema-diff-migration-verify-unlock"));
    await waitFor(() => {
      expect(view.queryByTestId("schema-diff-unresolved-lock")).toBeNull();
      expect((view.getByTestId("schema-diff-migration-apply") as HTMLButtonElement).disabled).toBe(false);
    });
  });
});
