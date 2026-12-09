// The upgrade leg's seeds (scripts/upgrade-check.mjs): what a person on the published version has stored before the
// update, written two ways. The walked seeds go through the published version's own Add Connection in a VS Code
// profile (test/upgrade/driver.ts plays the person), so the setting entry and the secrets are the bytes that version
// writes; each engine's fields are the published version's rows of src/lib/db/connection-fields.ts at its tag
// (`git show vscode-extension-0.4.1:src/lib/db/connection-fields.ts`). The hand-written entries are written into
// settings.json before the first start, as a person edits the setting by hand.
// A value is a kind the leg resolves at run time: the SQLite file, the loopback host, a listener's port, a refused
// endpoint, or a low-entropy marker for a secret, so no secret scanner reports a log and no secret is a literal here.

/** The table of the SQLite seed and how many rows it holds: more than the row limit, so a page has more to load. */
export const SQLITE_TABLE = { name: "upgrade_rows", rows: 60 };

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
    fields: [{ name: "database", value: { kind: "sqlite-file" } }],
  },
  {
    key: "search-key",
    type: "elasticsearch",
    name: "Upgrade Elasticsearch API key",
    listener: "search-key",
    fields: [
      { name: "host", value: { kind: "loopback" } },
      { name: "port", value: { kind: "listener-port" } },
      { name: "user", value: { kind: "text", text: "upgrade-user" } },
      { name: "password", value: { kind: "marker" } },
      { name: "apiKeyId", value: { kind: "marker" } },
      { name: "apiKeySecret", value: { kind: "marker" } },
    ],
  },
  {
    key: "search-user",
    type: "elasticsearch",
    name: "Upgrade Elasticsearch user",
    listener: "search-user",
    fields: [
      { name: "host", value: { kind: "loopback" } },
      { name: "port", value: { kind: "listener-port" } },
      { name: "user", value: { kind: "text", text: "upgrade-user" } },
      { name: "password", value: { kind: "marker" } },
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
  fields: [{ name: "host", value: { kind: "refused-endpoint" } }],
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
