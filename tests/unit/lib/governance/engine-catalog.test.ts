/**
 * The governed engine catalog (docs/GOVERNANCE.md#engine-catalog): what a control plane may write for each engine,
 * read from the engine's record alone.
 *
 * Every case reads planted provider package engines served from a catalog of their own
 * (tests/helpers/governance/planted-engine.ts), so the entry is built from the record exactly as it is for an engine of
 * the distribution's or an operator's package: its fields, the class Studio grants each field it declares for itself,
 * its dialog's labels, choices, conditions and absent values, its TLS modes and its grants.
 */
import { describe, expect, test } from "bun:test";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { DEFINITION_ALLOWLIST } from "@/lib/governance/contract";
import {
  CONTROL_KINDS,
  governedEngine,
  governedEngineCatalog,
  NOT_GOVERNABLE_REASONS,
} from "@/lib/governance/engine-catalog";
import { GOVERNED_ENGINE, governedCatalog } from "../../../helpers/governance/planted-engine";
import {
  craftedCatalog,
  type EditableEngine,
  hostPathGrants,
  opensLocalFile,
  withDeclaredFields,
  withHostPathFields,
} from "../../../helpers/package-catalog";

/** An engine that declares fields of its own of each class, a select, a document and a key. */
const DECLARING = "acmegovdeclaring";
/** An engine whose provider fixes its own TLS, so it lists no TLS mode. */
const NO_TLS = "acmegovnotls";
/** An engine with host path fields, which only the operator's seed file sets. */
const HOST_FILES = "acmegovfiles";
/** An engine whose package opens a local file. */
const FILE = "acmegovfile";

function declaring(engine: EditableEngine): void {
  withDeclaredFields([
    {
      name: "acmeZone",
      class: "public",
      cacheKey: false,
      dialog: { control: { kind: "select", offerNone: false }, save: "always" },
      label: "Zone",
    },
    {
      name: "acmeNodes",
      class: "identity",
      cacheKey: true,
      dialog: { control: { kind: "textarea", rows: 3 }, save: "nonEmpty" },
      label: "Nodes",
    },
    { name: "acmeVault", class: "secret", cacheKey: true, label: "Vault secret" },
    { name: "acmeUnconfirmed", class: "public", cacheKey: false, label: "Unconfirmed" },
  ])(engine);
  engine.connection.fields = [...(engine.connection.fields as string[]), "privateKey"];
  delete engine.connection.defaults;
  const dialog = engine.connection.dialog as Record<string, unknown[]>;
  engine.connection.dialog = {
    ...dialog,
    labels: [...dialog.labels, { field: "host", text: "Endpoint" }],
    options: [
      {
        field: "acmeZone",
        choices: [
          { value: "north", label: "North" },
          { value: "south", label: "South" },
        ],
      },
    ],
    shownWhen: [
      { field: "acmeNodes", when: { field: "acmeZone", equals: "north" } },
      { field: "acmeVault", when: { field: "acmeZone", equals: "north" } },
    ],
    absentValues: [{ field: "acmeZone", value: "north" }],
  };
}

const noTls = (engine: EditableEngine): void => {
  engine.connection.tls = { modes: [] };
};

const CATALOG: ServerCatalog = governedCatalog([
  { id: GOVERNED_ENGINE },
  {
    id: DECLARING,
    edit: declaring,
    // acmeUnconfirmed asks for public and its row confirms no class, so Studio stores it as secret.
    grants: {
      connectionFieldClasses: [
        { field: "acmeZone", class: "public" },
        { field: "acmeNodes", class: "identity" },
      ],
    },
  },
  { id: NO_TLS, edit: noTls },
  { id: HOST_FILES, edit: withHostPathFields(), grants: hostPathGrants() },
  { id: FILE, edit: opensLocalFile, grants: { opensLocalFile: true, serverLevelWithoutDatabase: false } },
]);

const recordOf = (id: string, catalog: ServerCatalog = CATALOG): EngineRecord => {
  const record = catalog.engines.get(id);
  if (record === undefined) throw new Error(`the case's catalog serves no ${id}`);
  return record;
};

const SSL_MODES = ["disable", "require", "verify-system", "verify-ca", "verify-full"];

const SKIP_OBJECT_SCAN = {
  path: "skipObjectScan",
  domain: { type: "boolean" },
  control: { kind: "checkbox", label: "Skip object scan" },
};

const SSL_KEYS = (modes: readonly string[]) => [
  {
    path: "ssl.mode",
    domain: { type: "string", enum: modes },
    control: { kind: "select", label: "SSL Mode", choices: modes.map((mode) => ({ value: mode, label: mode })) },
  },
  {
    path: "ssl.rejectUnauthorized",
    domain: { type: "boolean" },
    control: { kind: "checkbox", label: "Reject unauthorized certificates" },
  },
  { path: "ssl.caCert", domain: { type: "string" }, control: { kind: "pem", label: "CA Certificate (PEM)" } },
];

const CLIENT_TLS = [
  { key: "sslClientKey", control: { kind: "pem", label: "Client Private Key (PEM)" } },
  { key: "sslClientCert", control: { kind: "pem", label: "Client Certificate (PEM)" } },
];

describe("governedEngine", () => {
  test("an engine of the shared fields: identity and public fields in the definition, user and every secret in the credentials, TLS keys for its modes", () => {
    const record = recordOf(GOVERNED_ENGINE);
    expect(governedEngine(record) as unknown).toEqual({
      id: GOVERNED_ENGINE,
      displayName: record.displayName,
      governable: true,
      notGovernable: [],
      serverLevelField: "database",
      tlsModes: SSL_MODES,
      definition: [
        { path: "host", domain: { type: "string" }, control: { kind: "text", label: "Host & Instance" } },
        {
          path: "port",
          domain: { type: "integer", minimum: 1, maximum: 65535 },
          control: { kind: "integer", label: "Port", default: 7000 },
        },
        { path: "database", domain: { type: "string" }, control: { kind: "text", label: "Database Name" } },
        SKIP_OBJECT_SCAN,
        ...SSL_KEYS(SSL_MODES),
      ],
      credentials: [
        { key: "user", control: { kind: "text", label: "Username" } },
        { key: "password", control: { kind: "secret", label: "Password" } },
        ...CLIENT_TLS,
      ],
    });
  });

  test("a field the engine declares goes where the class Studio grants it says, with its label, choices, absent value and condition", () => {
    const entry = governedEngine(recordOf(DECLARING));
    expect(entry.definition as unknown).toEqual([
      { path: "host", domain: { type: "string" }, control: { kind: "text", label: "Endpoint" } },
      {
        path: "port",
        domain: { type: "integer", minimum: 1, maximum: 65535 },
        control: { kind: "integer", label: "Port" },
      },
      { path: "database", domain: { type: "string" }, control: { kind: "text", label: "Database Name" } },
      {
        path: "acmeZone",
        domain: { type: "string", enum: ["north", "south"] },
        control: {
          kind: "select",
          label: "Zone",
          choices: [
            { value: "north", label: "North" },
            { value: "south", label: "South" },
          ],
          default: "north",
        },
      },
      {
        path: "acmeNodes",
        domain: { type: "string" },
        control: { kind: "textarea", label: "Nodes", shownWhen: { field: "acmeZone", equals: "north" } },
      },
      SKIP_OBJECT_SCAN,
      ...SSL_KEYS(SSL_MODES),
    ]);
    expect(entry.credentials as unknown).toEqual([
      { key: "user", control: { kind: "text", label: "Username" } },
      { key: "password", control: { kind: "secret", label: "Password" } },
      {
        key: "acmeVault",
        control: { kind: "secret", label: "Vault secret", shownWhen: { field: "acmeZone", equals: "north" } },
      },
      // Asked for as public with no row confirming it: Studio stores it as secret, so it travels in the envelope.
      { key: "acmeUnconfirmed", control: { kind: "secret", label: "Unconfirmed" } },
      { key: "privateKey", control: { kind: "pem", label: "Private key" } },
      ...CLIENT_TLS,
    ]);
  });

  test("an engine that lists no TLS mode has no ssl key and no client certificate", () => {
    const entry = governedEngine(recordOf(NO_TLS));
    expect(entry.tlsModes).toEqual([]);
    expect(entry.definition.map(({ path }) => path)).toEqual(["host", "port", "database", "skipObjectScan"]);
    expect(entry.credentials.map(({ key }) => key)).toEqual(["user", "password"]);
  });

  test("a field only the operator's seed file sets, a host path among them, is neither a definition key nor a credential", () => {
    const record = recordOf(HOST_FILES);
    expect(record.connection.operatorOnlyFields.length).toBeGreaterThan(0);
    expect(record.grants.hostPathFields.length).toBeGreaterThan(0);
    const entry = governedEngine(record);
    const keys = [...entry.definition.map(({ path }) => path), ...entry.credentials.map(({ key }) => key)];
    for (const field of [...record.connection.operatorOnlyFields, ...record.grants.hostPathFields]) {
      expect(keys).not.toContain(field);
    }
    expect(entry.governable).toBe(true);
  });

  test("an engine governance never serves has its reasons in their order and nothing a form could draw", () => {
    expect(governedEngine(recordOf(FILE))).toEqual({
      id: FILE,
      displayName: recordOf(FILE).displayName,
      governable: false,
      notGovernable: ["opensLocalFile"],
      serverLevelField: null,
      tlsModes: [],
      definition: [],
      credentials: [],
    });
    const every = craftedCatalog(
      { [GOVERNED_ENGINE]: { opensLocalFile: true, singleWriterFile: true, serverLevelAtAdmission: { field: null } } },
      {},
      CATALOG,
    );
    expect(governedEngine(recordOf(GOVERNED_ENGINE, every)).notGovernable).toEqual([...NOT_GOVERNABLE_REASONS]);
    const unscoped = craftedCatalog({ [GOVERNED_ENGINE]: { serverLevelAtAdmission: { field: null } } }, {}, CATALOG);
    expect(governedEngine(recordOf(GOVERNED_ENGINE, unscoped))).toMatchObject({
      governable: false,
      notGovernable: ["serverLevelUnscoped"],
    });
    const unleveled = craftedCatalog({ [GOVERNED_ENGINE]: { serverLevelAtAdmission: null } }, {}, CATALOG);
    expect(governedEngine(recordOf(GOVERNED_ENGINE, unleveled))).toMatchObject({
      governable: true,
      serverLevelField: null,
    });
  });

  test("an entry is read once per record, and never names a key of Studio's own policy or an agent credential", () => {
    const record = recordOf(DECLARING);
    expect(governedEngine(record)).toBe(governedEngine(record));
    for (const id of [GOVERNED_ENGINE, DECLARING, NO_TLS, HOST_FILES]) {
      const entry = governedEngine(recordOf(id));
      const paths = entry.definition.map(({ path }) => path);
      for (const never of [
        "agentUser",
        "agentPassword",
        "sshTunnel",
        "readOnly",
        "queryTimeout",
        "mcp",
        "ssl.clientKey",
      ]) {
        expect([id, never, paths.includes(never)]).toEqual([id, never, false]);
      }
      for (const { control } of [...entry.definition, ...entry.credentials]) {
        expect(CONTROL_KINDS).toContain(control.kind);
      }
      // Every legacy key the engine has keeps the legacy domain.
      for (const { path, domain } of DEFINITION_ALLOWLIST) {
        const kept = entry.definition.find((key) => key.path === path);
        if (kept !== undefined && path !== "ssl.mode") expect([id, path, kept.domain]).toEqual([id, path, domain]);
      }
    }
  });
});

describe("governedEngineCatalog", () => {
  test("lists every record it is handed, by id in code unit order", () => {
    const records = [...CATALOG.engines.values()].reverse();
    const ids = governedEngineCatalog(records).map(({ id }) => id);
    expect(ids).toEqual([...ids].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)));
    expect(ids.sort()).toEqual([...CATALOG.engines.keys()].sort());
  });
});
