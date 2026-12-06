/**
 * MySQL's container discovery function, for the function table's slot `/discovery/connection`: Studio calls it on its
 * server for a container its manifest's discovery recognised as MySQL, MariaDB, Percona or a MySQL-compatible image
 * CapRover built, handing it `MYSQL_ROOT_PASSWORD` where it holds a value, and connects the fields it answers on the
 * discovered host and port 3306, the manifest's default.
 *
 * It ports Studio's legacy mapping of a MySQL service (`credentialsOf` in src/lib/seed/discovery-fingerprint.ts at
 * 460ba88b4): the root user on the `mysql` schema, with the root password the image was started with, required.
 */
import type { DiscoveredConnection, DiscoveredContainer } from "@libredb/provider-sdk/calls";

/** The connection of a discovered MySQL-family container, or the key it lacks. */
export function discoveredConnection({ env }: DiscoveredContainer): DiscoveredConnection {
  const password = env.MYSQL_ROOT_PASSWORD;
  if (password === undefined) return { kind: "missing", key: "MYSQL_ROOT_PASSWORD" };
  return { kind: "connection", fields: { user: "root", password, database: "mysql" } };
}
