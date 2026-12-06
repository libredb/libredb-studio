/**
 * The connection's fields as the session dials them: the legacy provider's `validate()` (src/lib/db/providers/sql/
 * cassandra/index.ts at a3e79b594) over the open's connection fields, answering the endpoint the driver adapter takes.
 *
 * A host and a data centre are required. The data centre is the unusual one, and it is required because the DRIVER
 * requires it: measured, a client built without `localDataCenter` throws `'localDataCenter' is not defined in Client
 * options and also was not specified in constructor. At least one is required. Available DCs are: [datacenter1]`
 * before any statement is sent. Refusing here names the field a user can fill instead of surfacing a driver-internal
 * sentence.
 *
 * The KEYSPACE (the connection's `database`) is not required, deliberately: a connection with none still runs every
 * fully qualified statement, and what it cannot do is show a flat schema listing or read the overview and health
 * panels, which the session says in those words. The port is the native protocol's where the connection names none.
 */
import type { ConnectionFieldValue, OpenContext } from "@libredb/provider-sdk/calls";
import { CASSANDRA_DEFAULT_PORT, type CassandraEndpoint } from "./driver-transport";
import { DatabaseConfigError } from "./errors";

/** A text field's value, or undefined where the connection does not set it; any other type is refused by name. */
function textField(
  connection: OpenContext["connection"],
  name: "host" | "user" | "password" | "database" | "localDataCenter",
): string | undefined {
  const value: ConnectionFieldValue | undefined = connection[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DatabaseConfigError(`The Apache Cassandra connection's ${name} is not text`);
  return value;
}

/** The port field's value, or undefined where the connection does not set it; any other type is refused by name. */
function portField(connection: OpenContext["connection"]): number | undefined {
  const value = connection.port;
  if (value === undefined) return undefined;
  if (typeof value !== "number")
    throw new DatabaseConfigError("The Apache Cassandra connection's port is not a number");
  return value;
}

/**
 * The endpoint the connection names.
 *
 * @throws {DatabaseConfigError} In the legacy provider's words, when the host or the local data centre is missing or
 *   empty, and naming the field, when a field holds a value of the wrong type.
 */
export function readEndpoint(connection: OpenContext["connection"]): CassandraEndpoint {
  const host = textField(connection, "host");
  if (!host) throw new DatabaseConfigError("Apache Cassandra requires a host");
  const localDataCenter = textField(connection, "localDataCenter");
  if (!localDataCenter) {
    throw new DatabaseConfigError(
      "Apache Cassandra requires a local data centre (localDataCenter): the driver refuses to connect without one. A stock single-node install reports datacenter1.",
    );
  }
  const database = textField(connection, "database");
  const user = textField(connection, "user");
  const password = textField(connection, "password");
  return {
    host,
    port: portField(connection) ?? CASSANDRA_DEFAULT_PORT,
    ...(database === undefined ? {} : { database }),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    localDataCenter,
  };
}
