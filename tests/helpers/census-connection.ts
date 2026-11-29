import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import type { DatabaseConnection } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { rabbitmqConnection } from "./rabbitmq-connection";

/**
 * One unconnected connection per shipped type-id, shared by the provider censuses.
 *
 * WHY IT LIVES HERE. `tests/isolated/object-edit-declarations.test.ts` used to import this from
 * `tests/isolated/object-source-declarations.test.ts`, which works but makes a TEST file
 * importable by another one: loading the importer registers the census's own suite a second
 * time. Under one bun process per test file that is nine extra tests, each building every
 * provider through the real `createDatabaseProvider`, run twice and counted twice, so
 * the runner's totals stop matching the suite. Moving the fixture into `tests/helpers/` keeps
 * the single source both censuses need and takes the import out of a test file.
 *
 * Copying it instead was the alternative and it is the worse one: a second per-type-id
 * `Record<BundledEngineId, DatabaseConnection>` goes stale the first time an engine's port moves in
 * only one of them, and the record exists so that a new bundled engine is a COMPILE error
 * rather than a missing row. Two records defeat exactly that.
 *
 * `scripts/read-engine-capabilities.ts` reads it too, for `scripts/generate-engine-declarations.ts`, so an engine's
 * census connection is also the connection its committed declaration's explain format and query dialect are read with.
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

const unconnected = (type: DatabaseType): DatabaseConnection => ({ ...UNCONNECTED, type }) as DatabaseConnection;

/**
 * UNCONNECTED without a user, for an engine that takes none: core refuses a connection that sets a field its engine
 * refuses (`REFUSED_CONNECTION_FIELDS` in src/lib/db/connection-fields.ts) before any provider is built.
 */
const unconnectedWithoutUser = (type: DatabaseType): DatabaseConnection => ({ ...unconnected(type), user: undefined });

/**
 * One connection per shipped type-id, the bundled catalog's (`BundledEngineId`), as a Record so the compiler owns
 * exhaustiveness. A provider package's engine has no row: core builds no provider for it.
 *
 * A new bundled engine fails to compile here, which is a stronger failure than the
 * runtime one the driven populations in the censuses also give: a census cannot be extended to a
 * new engine by accident, and it cannot skip one either.
 */
export const CENSUS_CONNECTION: Readonly<Record<BundledEngineId, DatabaseConnection>> = Object.freeze({
  postgres: unconnected("postgres"),
  mysql: unconnected("mysql"),
  sqlite: unconnected("sqlite"),
  libsql: unconnected("libsql"),
  duckdb: unconnected("duckdb"),
  oracle: unconnected("oracle"),
  // Without the shared MongoDB string: the Db2 provider reads a stored connection string at
  // construction and refuses one that is not db2:// (#786), which is the behaviour a census must
  // not have to route around.
  db2: { ...unconnected("db2"), connectionString: undefined },
  mssql: unconnected("mssql"),
  clickhouse: unconnected("clickhouse"),
  druid: unconnected("druid"),
  trino: unconnected("trino"),
  cassandra: unconnected("cassandra"),
  elasticsearch: unconnected("elasticsearch"),
  opensearch: unconnected("opensearch"),
  mongodb: unconnected("mongodb"),
  redis: unconnected("redis"),
  couchbase: unconnected("couchbase"),
  prometheus: unconnected("prometheus"),
  // No field beyond UNCONNECTED (#1089 3.1): the provider validates nothing in its constructor, so its
  // declarations answer for this connection whatever it holds.
  etcd: unconnected("etcd"),
  // No field beyond UNCONNECTED: the constructor validates nothing and opens nothing (Neo4j spec 6.1).
  neo4j: unconnected("neo4j"),
  // No field beyond UNCONNECTED (vector-family spec 5.7): the constructor validates nothing and opens nothing.
  milvus: unconnected("milvus"),
  // UNCONNECTED without a user, which core refuses (vector-family spec 6.2): the constructor validates nothing and
  // opens nothing.
  qdrant: unconnectedWithoutUser("qdrant"),
  weaviate: unconnectedWithoutUser("weaviate"),
  // No field beyond UNCONNECTED (InfluxDB spec 3.3), and no user on influxdb3, which core refuses: both constructors
  // validate nothing and open nothing; the connection's rules run in connect(), which no census reaches.
  influxdb: unconnected("influxdb"),
  influxdb3: unconnectedWithoutUser("influxdb3"),
  // UNCONNECTED without a user, which core refuses (SB3-1.3): the constructor validates nothing and opens nothing; the
  // fields are read at connect, which no census reaches.
  oxia: unconnectedWithoutUser("oxia"),
  // No field beyond UNCONNECTED (design 2.3): the constructor never dials or throws, and the connection's rules,
  // Warehouse's among them, run in connect(), which no census reaches.
  databend: unconnected("databend"),
  bigquery: unconnected("bigquery"),
  // Sign-in is a programmatic access token, so the shared password is the token: a key-pair row without a key is
  // refused by core before the build. The constructor validates nothing and opens nothing; the account, the token and
  // the role are read at connect, which no census reaches.
  snowflake: { ...unconnected("snowflake"), authMethod: "pat" },
  // UNCONNECTED without a user, which core refuses: the constructor validates nothing and opens nothing; the host, the
  // token, the catalog and the namespace are read at connect, which no census reaches.
  spark: unconnectedWithoutUser("spark"),
  // No field beyond UNCONNECTED: the constructor validates nothing and opens nothing; the fields are read at connect,
  // which no census reaches.
  s3: unconnected("s3"),
  // UNCONNECTED without a user, which core refuses: the constructor validates nothing and opens nothing; the fields are
  // read at connect, which no census reaches.
  kubernetes: unconnectedWithoutUser("kubernetes"),
  mqtt: unconnected("mqtt"),
  // No field beyond UNCONNECTED: `census` is a well-formed project id, and the constructor reads no credential and
  // opens nothing; the credential is resolved at connect, which no census reaches.
  firestore: unconnected("firestore"),
  // The shared test connection: the constructor validates nothing and opens nothing.
  rabbitmq: rabbitmqConnection(),
  opcua: unconnected("opcua"),
  mtconnect: unconnected("mtconnect"),
  modbus: unconnected("modbus"),
  netconf: unconnected("netconf"),
  snmp: unconnected("snmp"),
  sparkplug: unconnected("sparkplug"),
  libredb: unconnected("libredb"),
});

/**
 * The census connection of `type`, for a caller that holds a `DatabaseType`: the published union also keeps the id of
 * an engine a provider package serves, which has no row here.
 *
 * @throws {Error} Naming `type`, where the bundled catalog serves no engine of that id.
 */
export function censusConnection(type: DatabaseType): DatabaseConnection {
  if (!Object.hasOwn(CENSUS_CONNECTION, type)) {
    throw new Error(`${type} has no census connection: the bundled catalog serves no engine of that id.`);
  }
  return CENSUS_CONNECTION[type as BundledEngineId];
}
