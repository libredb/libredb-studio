/**
 * The two maintenance operations a libSQL server accepts, and an honest refusal for the rest.
 *
 * Measured on BOTH deployments: `VACUUM`, `ANALYZE`, `PRAGMA optimize` and `PRAGMA wal_checkpoint` are all refused by
 * the server's statement allowlist ("unsupported statement" on sqld, "SQL not allowed statement" on Turso Cloud).
 * `REINDEX` and `PRAGMA integrity_check` are accepted, and they are the only two the manifest offers.
 */
import type { MaintenanceRunAnswer, MaintenanceRunRequest } from "@libredb/provider-sdk/calls";
import { identifierDoubleQuoted } from "@libredb/provider-sdk/sql";
import { LibSQLQueryError } from "./errors";
import type { LibSQLStatementResult } from "./transport";

const INTEGRITY_CHECK_SQL = "PRAGMA integrity_check";

/** Runs one statement and answers it, or throws the provider's own mapping of the failure. */
export type MaintenanceExecute = (sql: string) => Promise<LibSQLStatementResult>;

/**
 * Runs `request` and answers what the engine said.
 *
 * `check` reads the answer rather than the status: `PRAGMA integrity_check` succeeds as a statement and reports the
 * damage in its row, so a provider that only checked for an exception would report a corrupt database as healthy.
 *
 * `container` is deliberately ignored, as Studio's SQLite provider ignores it: a libSQL connection resolves names
 * against its one attached database.
 *
 * Everything else is refused HERE rather than sent and allowed to fail, so the message names the reason instead of
 * relaying "unsupported statement" from a server the user did not ask to talk to; the host refuses an operation the
 * manifest does not list before the call, so this covers a defect of the host alone.
 */
export async function runMaintenance(
  execute: MaintenanceExecute,
  request: MaintenanceRunRequest,
): Promise<MaintenanceRunAnswer> {
  const started = performance.now();
  const outcome = await runOperation(execute, request);
  return { ...outcome, executionTime: Math.round(performance.now() - started) };
}

async function runOperation(
  execute: MaintenanceExecute,
  { operation, target }: MaintenanceRunRequest,
): Promise<{ success: boolean; message: string }> {
  if (operation === "check") {
    const check = await execute(INTEGRITY_CHECK_SQL);
    const verdict = check.rows[0]?.integrity_check;
    return { success: verdict === "ok", message: typeof verdict === "string" ? verdict : "Unknown" };
  }
  if (operation === "reindex") {
    await execute(target ? `REINDEX ${identifierDoubleQuoted(target)}` : "REINDEX");
    return { success: true, message: "REINDEX completed successfully" };
  }
  throw new LibSQLQueryError(
    `libSQL servers do not accept ${operation.toUpperCase()}: only REINDEX and PRAGMA integrity_check are allowed`,
  );
}
