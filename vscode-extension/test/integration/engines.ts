// One fixture per v0 engine for the integration and e2e legs: how to connect to its container, the table it_four
// holding n = 1..4, and where the object surface finds that table.
import type { WireConnection } from "../../src/protocol";
import type { EngineService, RunningEngine } from "./containers";

export interface EngineFixture {
  readonly service: EngineService;
  /** The engine's display name, the label the connection picker lists it by. */
  readonly label: string;
  /** Its type is the fixture's service, an engine the extension ships, bundled or from a bundled provider package. */
  connection(
    engine: RunningEngine,
    id: string,
    over?: Partial<Omit<WireConnection, "type">>,
  ): WireConnection & { readonly type: EngineService };
  /** Run one by one with query/run: a table it_four holding n = 1..4. */
  readonly setup: readonly string[];
  /** it_four's rows in order. */
  readonly selectFour: string;
  /** The container path whose objects/counts includes the table's kind. */
  readonly tableContainer: readonly string[];
  /** What objects/list names the table. */
  readonly tableName: string;
  /** A statement that runs for seconds against the fixture's connection: Cancel's subject. */
  readonly slowStatement: string;
}

const CREATED_AT = new Date(0).toISOString();

/** The fields every fixture's connection shares: its id, a name the factory's log line carries, and the address. */
const base = (engine: RunningEngine, id: string) => ({
  id,
  name: `it ${id}`,
  host: engine.host,
  port: engine.port,
  createdAt: CREATED_AT,
});

const postgres: EngineFixture = {
  service: "postgres",
  label: "PostgreSQL",
  connection: (engine, id, over = {}) => ({
    ...base(engine, id),
    type: "postgres",
    user: engine.environment.POSTGRES_USER,
    password: engine.environment.POSTGRES_PASSWORD,
    database: engine.environment.POSTGRES_DB,
    ...over,
  }),
  // libredb_it_lifecycle is the database the lifecycle cases count the child's sessions in.
  setup: [
    "create table it_four (n int)",
    "insert into it_four (n) values (1), (2), (3), (4)",
    "create database libredb_it_lifecycle",
  ],
  selectFour: "select n from it_four order by n",
  tableContainer: ["public"],
  tableName: "it_four",
  slowStatement: "select pg_sleep(30)",
};

const mssql: EngineFixture = {
  service: "mssql",
  label: "SQL Server",
  // The SQL Server TLS mode require encrypts and skips the validation a self-signed local server fails.
  connection: (engine, id, over = {}) => ({
    ...base(engine, id),
    type: "mssql",
    user: "sa",
    password: engine.environment.MSSQL_SA_PASSWORD,
    database: "master",
    ssl: { mode: "require" },
    ...over,
  }),
  setup: ["create table dbo.it_four (n int)", "insert into dbo.it_four (n) values (1), (2), (3), (4)"],
  selectFour: "select n from dbo.it_four order by n",
  tableContainer: ["master", "dbo"],
  tableName: "it_four",
  slowStatement: "waitfor delay '00:00:30'",
};

// The compose file's MYSQL_DATABASE is mysql, the system schema, so the table lives in a database of its own.
const mysql: EngineFixture = {
  service: "mysql",
  label: "MySQL",
  // A fresh server has not cached root's caching_sha2_password hash, and the provider never fetches the server's RSA
  // public key over a connection without TLS, so the first login needs TLS; require encrypts and skips the validation a
  // self-signed local server fails.
  connection: (engine, id, over = {}) => ({
    ...base(engine, id),
    type: "mysql",
    user: "root",
    password: engine.environment.MYSQL_ROOT_PASSWORD,
    database: engine.environment.MYSQL_DATABASE,
    ssl: { mode: "require" },
    ...over,
  }),
  setup: [
    "create database if not exists libredb_it",
    "create table libredb_it.it_four (n int)",
    "insert into libredb_it.it_four (n) values (1), (2), (3), (4)",
  ],
  selectFour: "select n from libredb_it.it_four order by n",
  tableContainer: ["libredb_it"],
  tableName: "it_four",
  // A lone SLEEP that KILL QUERY interrupts returns 1 with no error, so the run would succeed; a SLEEP inside a WHERE
  // makes the interrupted query fail with "Query execution was interrupted", which the provider reads as a cancel.
  slowStatement: "select n from libredb_it.it_four where sleep(10) = 0",
};

// The MongoDB provider's JSON command format.
const mongodb: EngineFixture = {
  service: "mongodb",
  label: "MongoDB",
  connection: (engine, id, over = {}) => ({
    ...base(engine, id),
    type: "mongodb",
    user: engine.environment.MONGO_INITDB_ROOT_USERNAME,
    password: engine.environment.MONGO_INITDB_ROOT_PASSWORD,
    authSource: "admin",
    database: "libredb_it",
    ...over,
  }),
  setup: [
    JSON.stringify({
      collection: "it_four",
      operation: "insertMany",
      documents: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }],
    }),
  ],
  selectFour: JSON.stringify({
    collection: "it_four",
    operation: "aggregate",
    pipeline: [{ $sort: { n: 1 } }, { $project: { _id: 0, n: 1 } }],
  }),
  tableContainer: ["libredb_it"],
  tableName: "it_four",
  // The slow command test/e2e/editors.test.ts runs on MongoDB: $where sleeps 3 s per document it reads.
  slowStatement: JSON.stringify({
    collection: "it_four",
    operation: "find",
    filter: { $where: "sleep(3000) || true" },
  }),
};

export const ENGINES: readonly EngineFixture[] = [postgres, mssql, mysql, mongodb];

/** The fixture of one engine. */
export function engineFixture(service: EngineService): EngineFixture {
  const fixture = ENGINES.find((candidate) => candidate.service === service);
  if (fixture === undefined) throw new Error(`No integration fixture for ${service}.`);
  return fixture;
}
