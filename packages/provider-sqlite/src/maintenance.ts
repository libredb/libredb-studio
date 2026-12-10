/**
 * SQLite's four maintenance operations: `VACUUM`, `ANALYZE`, `REINDEX` and `PRAGMA integrity_check`.
 *
 * `VACUUM` rewrites the whole file and `PRAGMA integrity_check` reads it the same way, so both ignore a target (the
 * manifest's specs offer neither per row); `ANALYZE` and `REINDEX` take a bare name and run over everything without
 * one. `container` is deliberately ignored: SQLite resolves a bare name against the database it was opened on, always
 * `main` for this provider. The host refuses an operation the manifest does not list before the call.
 */
import type { MaintenanceRunAnswer, MaintenanceRunRequest } from "@libredb/provider-sdk/calls";
import { identifierDoubleQuoted } from "@libredb/provider-sdk/sql";
import { SQLiteQueryError } from "./errors";
import type { SQLiteHandle } from "./handle";

/**
 * Runs `request` and answers what the engine said. `check` reads the answer rather than the status: `PRAGMA
 * integrity_check` succeeds as a statement and reports the damage in its row.
 */
export async function runMaintenance(
  handle: SQLiteHandle,
  request: MaintenanceRunRequest,
): Promise<MaintenanceRunAnswer> {
  const started = performance.now();
  const outcome = await runOperation(handle, request);
  return { ...outcome, executionTime: Math.round(performance.now() - started) };
}

async function runOperation(
  handle: SQLiteHandle,
  { operation, target }: MaintenanceRunRequest,
): Promise<{ success: boolean; message: string }> {
  switch (operation) {
    case "check": {
      const check = (await handle.get("PRAGMA integrity_check")) as { integrity_check?: unknown } | null;
      const verdict = check?.integrity_check;
      return {
        success: verdict === "ok",
        message: typeof verdict === "string" && verdict !== "" ? verdict : "Unknown",
      };
    }
    case "vacuum":
      await handle.exec("VACUUM");
      break;
    case "analyze":
      await handle.exec(target ? `ANALYZE ${identifierDoubleQuoted(target)}` : "ANALYZE");
      break;
    case "reindex":
      await handle.exec(target ? `REINDEX ${identifierDoubleQuoted(target)}` : "REINDEX");
      break;
    default:
      throw new SQLiteQueryError(`Unsupported maintenance type for SQLite: ${operation}`);
  }
  return { success: true, message: `${operation.toUpperCase()} completed successfully` };
}
