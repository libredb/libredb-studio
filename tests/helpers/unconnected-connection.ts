import type { DatabaseConnection } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";

/**
 * The unconnected connection builders the engine census modules (tests/helpers/engine-census/) state each legacy
 * engine's census connection with; tests/helpers/census-connection.ts serves those connections to the censuses.
 *
 * A leaf module: it imports nothing from the census loader or from census-connection.ts, since a census module that
 * imported a value from a file that itself imports the loader would form an import cycle through the loader's
 * top-level await.
 */

/**
 * The fields every provider's `validate()` demands, none of which is ever dialled.
 *
 * Nothing here connects: `createDatabaseProvider` ends in the legacy adapter's switch over dynamic
 * imports and a constructor, and the constructors validate their configuration without opening a socket or a
 * file. The host is the loopback address and the port is 1 so that a provider which ever did
 * try to dial would fail loudly rather than reach something real.
 */
const UNCONNECTED = {
  id: "census",
  name: "census",
  host: "127.0.0.1",
  port: 1,
  database: "census",
  user: "census",
  password: "census",
  filePath: ":memory:",
  url: "http://127.0.0.1:1",
  connectionString: "mongodb://127.0.0.1:1/census",
  // Cassandra's driver refuses to build a client without one, so the census cannot reach that
  // provider's declarations at all without it. A stock single-node install reports datacenter1.
  localDataCenter: "datacenter1",
  createdAt: new Date(0),
} as const;

/** UNCONNECTED for `type`. */
export const unconnected = (type: DatabaseType): DatabaseConnection => ({ ...UNCONNECTED, type }) as DatabaseConnection;

/**
 * UNCONNECTED without a user, for an engine that takes none: core refuses a connection that sets a field its engine
 * refuses (`REFUSED_CONNECTION_FIELDS` in src/lib/db/connection-fields.ts) before any provider is built.
 */
export const unconnectedWithoutUser = (type: DatabaseType): DatabaseConnection => ({
  ...unconnected(type),
  user: undefined,
});
