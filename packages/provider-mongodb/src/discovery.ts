/**
 * MongoDB's container discovery function, for the function table's slot `/discovery/connection`: Studio calls it on
 * its server for a container its manifest's discovery recognised, handing it `MONGO_INITDB_ROOT_USERNAME` and
 * `MONGO_INITDB_ROOT_PASSWORD` where they hold a value, and connects the fields it answers on the discovered host and
 * port 27017, the manifest's default.
 *
 * It ports Studio's legacy mapping of a MongoDB service (`credentialsOf` in src/lib/seed/discovery-fingerprint.ts at
 * 460ba88b4): the root user the image created, authenticated against `admin`, where the image creates it, with no
 * database of its own; the user is required, then the password.
 */
import type { DiscoveredConnection, DiscoveredContainer } from "@libredb/provider-sdk/calls";

/** The connection of a discovered MongoDB container, or the first key it lacks. */
export function discoveredConnection({ env }: DiscoveredContainer): DiscoveredConnection {
  const user = env.MONGO_INITDB_ROOT_USERNAME;
  if (user === undefined) return { kind: "missing", key: "MONGO_INITDB_ROOT_USERNAME" };
  const password = env.MONGO_INITDB_ROOT_PASSWORD;
  if (password === undefined) return { kind: "missing", key: "MONGO_INITDB_ROOT_PASSWORD" };
  return { kind: "connection", fields: { user, password, authSource: "admin" } };
}
