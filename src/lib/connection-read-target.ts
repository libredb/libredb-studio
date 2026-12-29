import { buildConnectionPayload, connectionResolutionKey } from "@/hooks/use-connection-payload";
import { type ClientCatalog, declaredFieldNames } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Which DATABASE a read of this connection would reach, as a string two renders can compare.
 *
 * The connection OBJECT cannot answer this and neither can its id, and they fail in opposite
 * directions. The object can be rebuilt without moving, so identity says "a
 * different database" about one that never moved. The id SURVIVES being pointed somewhere
 * else - a connection edited in place keeps it - so the id says "the same database" about a
 * different host. Between them sits the only question a read has: what would I be sent, and
 * would it reach the same place.
 *
 * So the key is derived from the payload the reads actually post, through the same
 * function, which is what keeps the two from drifting: a field that starts or stops
 * addressing a database changes both answers at once.
 *
 * `activeCatalog` is the database a server-level connection reads (#1530), which the connection's own fields do not
 * name. Without one the key names the connection's reach alone.
 *
 * The key holds the connection's credentials in clear, since they decide what is reached. It is for comparing in
 * memory only: never store, log or render it.
 */
export function readTargetKey(conn: DatabaseConnection, catalog: ClientCatalog, activeCatalog?: string): string {
  const payload = buildConnectionPayload(conn);
  // A managed connection is read BY ITS SEED: the route resolves the credentials at the
  // other end and is sent nothing else, so nothing else about the object can change what
  // comes back - not even a host field a caller has filled in beside it.
  const reach =
    "connection" in payload
      ? connectionResolutionKey(payload.connection, declaredFieldNames(catalog, payload.connection.type))
      : payload.connectionId;
  return activeCatalog === undefined ? reach : JSON.stringify([reach, activeCatalog]);
}

/**
 * What a catalog read belongs to (#3811): the connection, by id, and the database the read reached, so a connection
 * edited in place to reach another database does not own the previous one's objects, and one only renamed does. A read
 * that ended before it chose a server-level connection's database names none. Two connections to one server and login
 * are two owners, since each remembers an active database of its own. Compared in memory only, as `readTargetKey` says.
 */
export const readOwner = (conn: DatabaseConnection, catalog: ClientCatalog, activeCatalog?: string): string =>
  JSON.stringify([conn.id, readTargetKey(conn, catalog, activeCatalog)]);
