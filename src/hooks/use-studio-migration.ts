"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { readOwner } from "@/lib/connection-read-target";
import { mayHaveChangedSchema, type MigrationOutcome, type MigrationPlan } from "@/lib/schema-diff/apply-migration";
import { applySchemaMigrationRequest } from "@/lib/schema-diff/apply-migration-request";
import type { DatabaseConnection } from "@/lib/types";

/** A migration that was confirmed on a connection, and how it ended: null while it runs. */
export interface MigrationRun {
  readonly plan: MigrationPlan;
  readonly outcome: MigrationOutcome | null;
}

/** What Schema Diff applies a migration through, and what it shows of the last one, for the open connection. */
export interface MigrationControl {
  readonly run: MigrationRun | null;
  /** How many migrations may have changed this connection's schema: a new number means what was read of it is old. */
  readonly changes: number;
  readonly apply: (plan: MigrationPlan, typedConfirmation?: string) => void;
  readonly dismiss: () => void;
}

type ConnectionMigrations = Pick<MigrationControl, "run" | "changes">;

const NO_MIGRATIONS: ConnectionMigrations = { run: null, changes: 0 };

/**
 * Applies Schema Diff's migrations in standalone Studio.
 *
 * It lives in the shell and not in the panel, which a change of tab unmounts: a migration goes on in the database
 * whatever is on screen, and its end is there to read when the person comes back to the tab or to the connection.
 * Whether a migration may start is the server's to say, which holds the connection by its open transaction
 * (src/app/api/db/schema-migration/route.ts); this only keeps one from being sent twice.
 */
export function useStudioMigration(params: {
  readonly connection: DatabaseConnection | null;
  readonly activeCatalog: string | undefined;
  readonly onSchemaChanged: (connection: DatabaseConnection) => void;
  /** Told that a migration on the open connection left its transaction open for the person to end. */
  readonly onTransactionLeftOpen: () => void;
}): MigrationControl {
  const { connection, activeCatalog, onSchemaChanged, onTransactionLeftOpen } = params;
  const engineCatalog = useEngineCatalog();
  const owner = connection === null ? null : readOwner(connection, engineCatalog);
  const [migrations, setMigrations] = useState<Readonly<Record<string, ConnectionMigrations>>>({});
  /** The connections one is running on, as a ref: a second press comes before the first one's state is drawn. */
  const running = useRef(new Set<string>());

  const keep = useCallback((key: string, run: MigrationRun | null, changed = false) => {
    setMigrations((all) => ({ ...all, [key]: { run, changes: (all[key]?.changes ?? 0) + (changed ? 1 : 0) } }));
  }, []);

  /** Runs with what is open when the migration ends, which may not be what it was applied on. */
  const ended = useStableCallback((on: DatabaseConnection, { catalog }: MigrationPlan, outcome: MigrationOutcome) => {
    if (mayHaveChangedSchema(outcome)) onSchemaChanged(on);
    const leftOpen = outcome.kind === "result" && outcome.result.status === "rollback_failed";
    if (leftOpen && connection?.id === on.id && activeCatalog === catalog) onTransactionLeftOpen();
  });

  const apply = useStableCallback((plan: MigrationPlan, typedConfirmation?: string) => {
    if (connection === null || owner === null || running.current.has(owner)) return;
    running.current.add(owner);
    keep(owner, { plan, outcome: null });
    void applySchemaMigrationRequest({ connection, plan, typedConfirmation }).then((outcome) => {
      running.current.delete(owner);
      keep(owner, { plan, outcome }, mayHaveChangedSchema(outcome));
      ended(connection, plan, outcome);
    });
  });

  const dismiss = useStableCallback(() => {
    if (owner !== null) keep(owner, null);
  });

  const { run, changes } = (owner === null ? undefined : migrations[owner]) ?? NO_MIGRATIONS;
  return useMemo(() => ({ run, changes, apply, dismiss }), [run, changes, apply, dismiss]);
}
