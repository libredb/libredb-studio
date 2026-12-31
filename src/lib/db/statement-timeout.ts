/**
 * The statement timeout a connection runs under: the one rule that reads a connection's `queryTimeout`, for a provider
 * package's open and calls.
 *
 * A connection states its query timeout in whole milliseconds, or none, and the connection dialog admits nothing else;
 * an inline connection, a seed or storage can still hold any value. `connectionStatementTimeout` answers the value, or
 * Studio's default (`DEFAULT_QUERY_TIMEOUT`, 60 s) where the connection states none (absent or null), and refuses by
 * name, not-sent, a value that is no whole number of milliseconds from 1 to the longest delay a timer waits (the SDK's
 * `isStatementTimeout`, the range a package's open may be handed). Its readers:
 * - the provider factory's cached open of a package's session (`openPackageEntry` in ./factory.ts), which refuses a
 *   malformed value before the cache, the tunnel and the open, hands the answer to the package's open as its context's
 *   `statementTimeoutMs`, and keeps it on the cache entry, so a session opened under another value is reopened;
 * - the published library's own session (`sessionBackedProvider` in src/lib/provider-host/session-backed-provider.ts),
 *   which refuses it when the provider is built and hands the answer to the package's open;
 * - every call on a package's session (`sessionTarget` and the read-only targets in src/lib/api/session-target.ts),
 *   whose deadline is computed from it, so the open and its calls read one value;
 * - the editor routes' checks (`queryTimeoutError` in src/lib/api/editor-query.ts), which answer the same sentence 400
 *   before any provider resolves.
 * The open of a one-shot run (`withOneShotSession` in src/lib/api/one-shot-session.ts) reads none of it: it is handed
 * that run's own statement timeout.
 *
 * Pure: it imports the SDK's range check, the error classes and Studio's default only.
 */
import { isStatementTimeout } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError, markNotSent } from "@/lib/db/errors";
import { DEFAULT_QUERY_TIMEOUT } from "@/lib/db/types";

/** The sentence a connection's malformed query timeout is refused with, on every route that reads it. */
export const QUERY_TIMEOUT_REFUSAL =
  "The connection's queryTimeout must be a whole number of milliseconds from 1 to 2147483647.";

/** Whether `value` is a query timeout a connection may state: absent (undefined or null), or `isStatementTimeout`. */
export function validQueryTimeout(value: unknown): boolean {
  return value === undefined || value === null || isStatementTimeout(value);
}

/**
 * The statement timeout `connection` runs under, in whole milliseconds: its `queryTimeout`, or `DEFAULT_QUERY_TIMEOUT`
 * where it states none.
 *
 * @throws {DatabaseConfigError} Not-sent, with `QUERY_TIMEOUT_REFUSAL`, when the connection's `queryTimeout` is no whole
 *   number of milliseconds from 1 to 2147483647.
 */
export function connectionStatementTimeout(connection: { readonly queryTimeout?: unknown }): number {
  const value = connection.queryTimeout;
  if (!validQueryTimeout(value)) {
    const error = new DatabaseConfigError(QUERY_TIMEOUT_REFUSAL);
    markNotSent(error);
    throw error;
  }
  return value === undefined || value === null ? DEFAULT_QUERY_TIMEOUT : (value as number);
}
