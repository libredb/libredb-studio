// The upgrade leg's seeds (scripts/upgrade-check.mjs): what a person on the published version has stored before the
// update, written two ways. The walked seeds go through the published version's own Add Connection in a VS Code
// profile (test/upgrade/driver.ts plays the person), so the setting entry and the secrets are the bytes that version
// writes; each engine's fields are the published version's rows of src/lib/db/connection-fields.ts at its tag
// (`git show vscode-extension-0.4.1:src/lib/db/connection-fields.ts`). The hand-written entries are written into
// settings.json before the first start, as a person edits the setting by hand.
// A field's value is a function of the run (`SeedRun`): the seeded table's file, a listener's port, a refused port, or
// a low-entropy marker for a secret, so no secret scanner reports a log and no secret is a literal here. Every engine
// fact of the leg lives in this file, so the leg's script names none.

import { join } from "node:path";

/**
 * @typedef {object} SeedRun
 * @property {string} tablePath the file `writeSeedTable` wrote
 * @property {Record<string, number>} ports each listener's loopback port, by the listener's name
 * @property {number} refusedPort a loopback port nothing listens on
 */

/** The table the seed of `TABLE_SEED_KEY` opens, and how many rows it holds: more than the row limit. */
export const SEED_TABLE = { name: "upgrade_rows", rows: 60 };

/** The walked seed whose connection holds `SEED_TABLE`: the candidate opens it, selects its rows and binds an editor to it. */
export const TABLE_SEED_KEY = "sqlite";

/** Writes the file of the seed of `TABLE_SEED_KEY`: one table of `SEED_TABLE.rows` known rows. */
export async function writeSeedTable(path) {
  // Imported when the leg runs, so the unit leg's import of the leg's script loads no node:sqlite.
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(path);
  database.exec(`CREATE TABLE ${SEED_TABLE.name} (n INTEGER PRIMARY KEY, label TEXT NOT NULL)`);
  const insert = database.prepare(`INSERT INTO ${SEED_TABLE.name} (n, label) VALUES (?, ?)`);
  for (let n = 1; n <= SEED_TABLE.rows; n += 1) insert.run(n, `row ${n}`);
  database.close();
}

/** The marker a secret field of a seed holds: low entropy, built at run time. */
const marker = (key, field) => () => `${key}-${field}-marker`;
const loopback = () => "127.0.0.1";
const portOf = (listener) => (run) => String(run.ports[listener]);

/** libredb.query.rowLimit in the seeded settings.json. */
export const ROW_LIMIT = 25;

/** The README's own keybindings.json entry for Run Query. */
export const KEYBINDINGS = [
  { key: "ctrl+alt+r", command: "libredb.runQuery", when: "editorTextFocus && resource in libredb.boundDocuments" },
];

/**
 * Walked through Add Connection and saved; `listener` names the loopback HTTP listener the driver runs for the seed,
 * which records the Authorization header each version sends.
 */
export const WALKED_SEEDS = [
  {
    key: "sqlite",
    type: "sqlite",
    name: "Upgrade SQLite",
    fields: [{ name: "database", value: (run) => run.tablePath }],
  },
  {
    key: "search-key",
    type: "elasticsearch",
    name: "Upgrade Elasticsearch API key",
    listener: "search-key",
    fields: [
      { name: "host", value: loopback },
      { name: "port", value: portOf("search-key") },
      { name: "user", value: () => "upgrade-user" },
      { name: "password", value: marker("search-key", "password") },
      { name: "apiKeyId", value: marker("search-key", "apiKeyId") },
      { name: "apiKeySecret", value: marker("search-key", "apiKeySecret") },
    ],
  },
  {
    key: "search-user",
    type: "elasticsearch",
    name: "Upgrade Elasticsearch user",
    listener: "search-user",
    fields: [
      { name: "host", value: loopback },
      { name: "port", value: portOf("search-user") },
      { name: "user", value: () => "upgrade-user" },
      { name: "password", value: marker("search-user", "password") },
    ],
  },
];

/**
 * Walked through Add Connection to its test, which fails at a refused endpoint, and never saved: the test is what makes
 * the OPC UA provider write its client certificate and trust store into the backend's state directory (suspect S1).
 */
export const STATE_DIRECTORY_SEED = {
  key: "opcua",
  type: "opcua",
  name: "Upgrade OPC UA",
  // The engine's host is its whole endpoint URL.
  fields: [{ name: "host", value: (run) => `opc.tcp://127.0.0.1:${run.refusedPort}` }],
};

/**
 * The client certificate and private key the OPC UA library generates in its state directory at the test of `STATE_DIRECTORY_SEED`, relative to
 * the backend's data directory: node-opcua-client's default certificate file and node-opcua-pki's private key file.
 */
export const STATE_DIRECTORY_IDENTITY = [
  join("opcua-pki", "own", "certs", "client_certificate.pem"),
  join("opcua-pki", "own", "private", "private_key.pem"),
];

const CREATED_AT = "2026-10-30T12:00:00.000Z";

/**
 * Written into settings.json by hand before the first start. `refusal` is the sentence the candidate's load gives an
 * entry it ignores; an entry without one lists as a connection.
 */
export const HAND_WRITTEN_ENTRIES = [
  {
    entry: {
      id: "upgrade-unknown-key",
      name: "Upgrade unknown key",
      type: "postgres",
      host: "127.0.0.1",
      port: 5432,
      user: "upgrade",
      database: "upgrade",
      createdAt: CREATED_AT,
      upgradeNote: "a key no version reads",
    },
  },
  {
    entry: {
      id: "upgrade-bad-port",
      name: "Upgrade bad port",
      type: "postgres",
      host: "127.0.0.1",
      port: 70000,
      user: "upgrade",
      database: "upgrade",
      createdAt: CREATED_AT,
    },
    refusal: "The connection Upgrade bad port has a port that is not a whole number from 1 to 65535.",
  },
  {
    entry: {
      id: "upgrade-environment",
      name: "Upgrade environment",
      type: "postgres",
      host: "127.0.0.1",
      port: 5432,
      user: "upgrade",
      database: "upgrade",
      createdAt: CREATED_AT,
      environment: "prod",
    },
    refusal:
      "The connection Upgrade environment has an environment that is not production, staging, development, local or other.",
  },
];

/**
 * Written into settings.json by hand beside `HAND_WRITTEN_ENTRIES`: one entry for each engine that declares fields of its
 * own which core's table held in the published version (`git show vscode-extension-0.4.1:src/lib/db/connection-fields.ts`),
 * each of those fields filled with a value the engine reads. 0.4.1 saves no connection whose test fails, and does not
 * offer Oracle at all, so a person wrote these by hand. Each entry aims at the refused port, or at no endpoint, so its
 * open fails at the engine and not at the host's checks of the entry; none holds a secret.
 *
 * @param {SeedRun} run
 */
export function declaredFieldEntries(run) {
  const port = run.refusedPort;
  const entry = (id, name, type, fields) => ({ id, name, type, ...fields, createdAt: CREATED_AT });
  return [
    entry("upgrade-oracle", "Upgrade Oracle", "oracle", {
      host: "127.0.0.1",
      port,
      user: "upgrade",
      serviceName: "FREEPDB1",
    }),
    entry("upgrade-mssql-fields", "Upgrade SQL Server fields", "mssql", {
      host: "127.0.0.1",
      port,
      user: "upgrade",
      database: "upgrade",
      instanceName: "SQLEXPRESS",
    }),
    entry("upgrade-cassandra-fields", "Upgrade Cassandra fields", "cassandra", {
      host: "127.0.0.1",
      port,
      database: "upgrade",
      localDataCenter: "datacenter1",
    }),
    entry("upgrade-mongodb-fields", "Upgrade MongoDB fields", "mongodb", {
      host: "127.0.0.1",
      port,
      user: "upgrade",
      database: "upgrade",
      authSource: "admin",
    }),
    entry("upgrade-kafka-fields", "Upgrade Kafka fields", "kafka", {
      host: "127.0.0.1",
      port,
      user: "upgrade",
      saslMechanism: "SCRAM-SHA-256",
    }),
    entry("upgrade-oxia-fields", "Upgrade Oxia fields", "oxia", {
      host: "127.0.0.1",
      port,
      database: "default",
      dataServers: `127.0.0.1:${port}`,
    }),
    entry("upgrade-bigquery-fields", "Upgrade BigQuery fields", "bigquery", {
      database: "upgrade-project",
      location: "EU",
    }),
    entry("upgrade-snowflake-fields", "Upgrade Snowflake fields", "snowflake", {
      host: "upgrade-account",
      user: "UPGRADE",
      authMethod: "keypair",
      role: "UPGRADE_ROLE",
    }),
    entry("upgrade-s3-fields", "Upgrade S3 fields", "s3", {
      host: "127.0.0.1",
      port,
      user: "upgrade-key-id",
      database: "upgrade-bucket",
      region: "eu-west-1",
    }),
    entry("upgrade-kubernetes-fields", "Upgrade Kubernetes fields", "kubernetes", {
      host: "127.0.0.1",
      port,
      database: "default",
      namespaces: "default, kube-system",
      tlsServerName: "kubernetes.default.svc",
    }),
    entry("upgrade-rabbitmq-fields", "Upgrade RabbitMQ fields", "rabbitmq", {
      host: "127.0.0.1",
      port,
      user: "upgrade",
      amqpPort: "5672",
    }),
    entry("upgrade-opcua-fields", "Upgrade OPC UA fields", "opcua", {
      // The engine's host is its whole endpoint URL.
      host: `opc.tcp://127.0.0.1:${port}`,
      securityMode: "SignAndEncrypt",
      // A SHA-256 thumbprint: 64 hexadecimal characters.
      serverCertificateThumbprint: "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a",
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: `${run.tablePath}.client-certificate.pem`,
      clientPrivateKeyPath: `${run.tablePath}.client-private.pem`,
    }),
    entry("upgrade-netconf-fields", "Upgrade NETCONF fields", "netconf", {
      host: "127.0.0.1",
      port,
      user: "upgrade",
      hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
    }),
    entry("upgrade-modbus-fields", "Upgrade Modbus fields", "modbus", {
      host: "127.0.0.1",
      port,
      registerMap: JSON.stringify([
        { name: "volts", unitId: 1, table: "holding_register", address: 0, type: "uint16" },
      ]),
    }),
  ];
}
