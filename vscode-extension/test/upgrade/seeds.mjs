// The upgrade leg's seeds (scripts/upgrade-check.mjs): what a person on the published version has stored before the
// update, written two ways. The walked seeds go through the published version's own Add Connection in a VS Code
// profile (test/upgrade/driver.ts plays the person), so the setting entry and the secrets are the bytes that version
// writes; each engine's fields are the published version's rows of src/lib/db/connection-fields.ts at its tag
// (`git show vscode-extension-0.4.1:src/lib/db/connection-fields.ts`). The hand-written entries are written into
// settings.json before the first start, as a person edits the setting by hand.
// A field's value is a function of the run (`SeedRun`): the seeded table's file, a listener's port, a refused port, or
// a low-entropy marker for a secret, so no secret scanner reports a log and no secret is a literal here. Every engine
// fact of the leg lives in this file, so the leg's script names none.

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
    // 0.4.1 does not offer Oracle in Add Connection, so a person wrote it by hand; serviceName is one of the fields
    // that left core's table for the engine's own declaration.
    entry: {
      id: "upgrade-oracle",
      name: "Upgrade Oracle",
      type: "oracle",
      host: "127.0.0.1",
      port: 1521,
      user: "upgrade",
      serviceName: "FREEPDB1",
      createdAt: CREATED_AT,
    },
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
