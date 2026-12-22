"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { declaresCatalogSessions } from "@/lib/db/object-kinds";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import {
  MigrationApplyError,
  migrationSessionKey,
  unresolvedLockFromError,
  unresolvedLockFromResult,
  type SchemaMigrationApplyRequest,
} from "@/lib/schema-diff/apply-migration";
import type { UnresolvedMigrationLock } from "@/lib/schema-diff/migration-execution-types";
import { applySchemaMigrationRequest } from "@/lib/schema-diff/apply-migration-request";

/** Keep unresolved sessions in Studio across BottomPanel tab changes. */
export function useStudioMigration(
  connection: DatabaseConnection | null,
  activeCatalog: string | undefined,
  capabilities: ProviderCapabilities | undefined,
  applyInFlight: boolean,
  refuseWhileApplying: () => void,
) {
  const engineCatalog = useEngineCatalog();
  const [unresolvedMigrations, setUnresolvedMigrations] = useState<Record<string, UnresolvedMigrationLock>>({});
  const unresolvedMigrationsRef = useRef(unresolvedMigrations);
  const handleUnresolvedMigrationChange = useCallback((key: string, next: UnresolvedMigrationLock | null) => {
    const updated = { ...unresolvedMigrationsRef.current };
    if (next === null) delete updated[key];
    else updated[key] = next;
    // A second submission can arrive before React renders the first state update.
    unresolvedMigrationsRef.current = updated;
    setUnresolvedMigrations(updated);
  }, []);

  const activeServerCatalog = useMemo(() => {
    const activeConn = connection;
    const caps = capabilities;
    if (!activeConn || !caps) return undefined;
    return declaresCatalogSessions(caps) && !activeConn.database && !activeConn.connectionString
      ? activeCatalog
      : undefined;
  }, [connection, activeCatalog, capabilities]);

  const activeMigrationSessionKey = useMemo(() => {
    const activeConn = connection;
    if (!activeConn) return null;
    return migrationSessionKey(activeConn, engineCatalog, activeServerCatalog);
  }, [connection, engineCatalog, activeServerCatalog]);

  /** Schema Diff's guarded Apply Migration (#3595), standalone Studio only. */
  const applySchemaMigration = useMemo(() => {
    const activeConn = connection;
    if (!activeConn) return undefined;
    const caps = capabilities;
    const supportsTransactions = caps?.supportsTransactions;
    const sessionKey = migrationSessionKey(activeConn, engineCatalog, activeServerCatalog);
    return async (request: SchemaMigrationApplyRequest) => {
      if (applyInFlight) {
        refuseWhileApplying();
        throw new Error("A schema edit is currently in flight; wait for it to finish.");
      }
      const existingLock = unresolvedMigrationsRef.current[sessionKey];
      if (existingLock) {
        throw new MigrationApplyError(
          existingLock.inFlight
            ? "A migration execution is already in progress on this connection."
            : existingLock.message,
          false,
        );
      }
      handleUnresolvedMigrationChange(sessionKey, {
        sessionKey,
        inFlight: true,
        status: "running",
        transactionState: "unknown",
        supportsTransactions,
        message: "Migration execution is in progress on this session.",
      });
      try {
        const resolvedCatalog =
          caps !== undefined
            ? declaresCatalogSessions(caps) && !activeConn.database && !activeConn.connectionString
              ? (request.catalog ?? activeCatalog)
              : undefined
            : !activeConn.database && !activeConn.connectionString
              ? request.catalog
              : undefined;
        const result = await applySchemaMigrationRequest({
          connection: activeConn,
          sql: request.sql,
          typedConfirmation: request.typedConfirmation,
          catalog: resolvedCatalog,
        });
        handleUnresolvedMigrationChange(sessionKey, unresolvedLockFromResult(sessionKey, result, supportsTransactions));
        return result;
      } catch (err) {
        handleUnresolvedMigrationChange(sessionKey, unresolvedLockFromError(sessionKey, err, supportsTransactions));
        throw err;
      }
    };
  }, [
    applyInFlight,
    refuseWhileApplying,
    connection,
    activeCatalog,
    engineCatalog,
    activeServerCatalog,
    capabilities,
    handleUnresolvedMigrationChange,
  ]);

  return {
    onApplyMigration: applySchemaMigration,
    unresolvedMigration: activeMigrationSessionKey ? (unresolvedMigrations[activeMigrationSessionKey] ?? null) : null,
    onUnresolvedMigrationChange: handleUnresolvedMigrationChange,
  };
}
