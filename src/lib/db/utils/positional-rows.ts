import { keyRowsByPosition as keyRows } from "@libredb/provider-sdk/rows";
import { QueryError } from "../errors";
import type { DatabaseType } from "@/lib/types";

/**
 * Key each row a legacy provider's driver read positionally by the result's column names: the SDK's
 * `keyRowsByPosition` (`@libredb/provider-sdk/rows`), whose refusal of a row whose value count is not the column
 * count is raised here as a `QueryError` naming the provider and the statement.
 *
 * Server only, and it names no engine.
 */
export function keyRowsByPosition(
  fields: readonly string[],
  valueRows: readonly (readonly unknown[])[],
  provider: DatabaseType,
  sql: string,
): Record<string, unknown>[] {
  return keyRows(fields, valueRows, (message) => new QueryError(message, provider, sql));
}
