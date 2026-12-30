import type { DatabaseConnection } from "@/lib/types";

/**
 * The fields that only name, show or limit a connection: an edit of one leaves the server, the login and the way to it
 * as they were. A field that is not here changes the key, so a new one never keeps the names of another server.
 */
const OUTSIDE_KEY: ReadonlySet<string> = new Set<keyof DatabaseConnection>([
  "id",
  "createdAt",
  "name",
  "environment",
  "color",
  "group",
  "queryTimeout",
  "skipObjectScan",
  "readOnly",
  "mcp",
  "agentUser",
  "agentPassword",
  "agentColumnValues",
]);

/**
 * What a list of the names `field` can take depends on: `connection` without `field` and without what only names, shows
 * or limits it. The key holds the connection's secrets, so it stays in memory beside the form's own values: never log
 * it or draw it.
 */
export function containerListKey(connection: DatabaseConnection, field: string): string {
  return JSON.stringify(Object.entries(connection).filter(([name]) => name !== field && !OUTSIDE_KEY.has(name)));
}
