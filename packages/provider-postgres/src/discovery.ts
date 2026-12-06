/**
 * PostgreSQL's container discovery function, for the function table's slot `/discovery/connection`: Studio calls it on
 * its server for a container its manifest's discovery recognised, handing it the keys `POSTGRES_USER`,
 * `POSTGRES_PASSWORD` and `POSTGRES_DB` that hold a value, and connects the fields it answers on the discovered host and
 * port 5432, the manifest's default.
 *
 * It ports Studio's legacy mapping of a PostgreSQL service (`credentialsOf` in src/lib/seed/discovery-fingerprint.ts at
 * 460ba88b4), as the official image's entrypoint reads the same keys: the password is required, the user defaults to
 * `postgres` and the database to the user.
 */
import type { DiscoveredConnection, DiscoveredContainer } from "@libredb/provider-sdk/calls";

/** The connection of a discovered PostgreSQL container, or the key it lacks. */
export function discoveredConnection({ env }: DiscoveredContainer): DiscoveredConnection {
  const password = env.POSTGRES_PASSWORD;
  if (password === undefined) return { kind: "missing", key: "POSTGRES_PASSWORD" };
  const user = env.POSTGRES_USER ?? "postgres";
  return { kind: "connection", fields: { user, password, database: env.POSTGRES_DB ?? user } };
}
