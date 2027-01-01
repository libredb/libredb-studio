"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { readOwner } from "@/lib/connection-read-target";
import {
  mayHaveChangedSchema,
  type MigrationControl,
  type MigrationOutcome,
  type MigrationPlan,
  type MigrationRun,
} from "@/lib/schema-diff/apply-migration";
import { applySchemaMigrationRequest, askSchemaMigration } from "@/lib/schema-diff/apply-migration-request";
import type { DatabaseConnection } from "@/lib/types";

type ConnectionMigrations = Pick<MigrationControl, "run" | "changes">;

const NO_MIGRATIONS: ConnectionMigrations = { run: null, changes: 0 };

/**
 * Applies and dry runs Schema Diff's migrations in standalone Studio.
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
  /** The connections one is asked about or runs on, as a ref: a second press comes before the first one's state is drawn. */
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

  const ask = useStableCallback(async (plan: MigrationPlan): Promise<MigrationPlan | null> => {
    if (connection === null || owner === null || running.current.has(owner)) return null;
    running.current.add(owner);
    const answer = await askSchemaMigration(connection, plan);
    running.current.delete(owner);
    if (answer.kind === "asks") return answer.plan;
    keep(owner, { plan, outcome: answer });
    return null;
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
  return useMemo(() => ({ run, changes, ask, apply, dismiss }), [run, changes, ask, apply, dismiss]);
}
