/**
 * Row admission under governance (docs/GOVERNANCE.md#row-admission-and-skip-codes): which rows of `connections_v1`
 * Studio serves, and why it skips the rest.
 *
 * Every case seals real `lsb1` envelopes with the test sealer and opens them with Studio's own opener, so an admitted
 * row also proves that admission bound each envelope to its own row: connection id, level, engine and the definition
 * exactly as the governance source returned it. A skip is checked against the shape the manifest publishes for the
 * heartbeat, `{kind, id, level?, path?, code}`, which names the row, the level and the field and never a value.
 *
 * A governed row names an engine of a provider package the case's catalog serves: `acmegov`, planted by
 * tests/helpers/governance/planted-engine.ts, unless a case names another, so admission reads the engine's record from
 * the installed catalog as it reads the record of any package an install admits.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { type ServerCatalog, serverCatalogInstalled, servedEngineRecord } from "@/lib/db/server-catalog";
import {
  type AdmissionOptions,
  type AdmissionResult,
  admitConnectionRows,
  type ConnectionRow,
  type SkippedItem,
} from "@/lib/governance/admission";
import { PLAINTEXT_KEYS, SKIP_CODES, SkippedItemSchema } from "@/lib/governance/contract";
import { type EnvelopeCode, x25519PrivateKey } from "@/lib/governance/hpke";
import { resetGovernanceKeyring } from "@/lib/governance/keyring";
import { type Keyring, type OpenedSecret, openSealedSecret, type SecretBinding } from "@/lib/governance/lsb1";
import { openGovernedSecret } from "@/lib/governance/secrets";
import { keyringFileOf, removeKeyringFiles, testKey } from "../../../helpers/governance/keyring-file";
import { sealSecret } from "../../../helpers/governance/lsb1-seal";
import { GOVERNED_ENGINE, governedCatalog } from "../../../helpers/governance/planted-engine";
import { OUTSIDE_THE_UNION } from "../../../helpers/outside-the-union";
import { DATABASE_SERVER_LEVEL } from "../../../helpers/server-level-package";
import {
  craftedCatalog,
  type EditableEngine,
  hostPathGrants,
  opensLocalFile,
  PLANTED_HOST_PATH_FIELDS,
  withCatalog,
  withDeclaredFields,
  withHostEndpoint,
  withHostPathFields,
} from "../../../helpers/package-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

const ROOT = path.resolve(import.meta.dir, "../../../..");

interface Manifest {
  readonly definitionAllowlist: readonly { readonly path: string; readonly domain: Record<string, unknown> }[];
  readonly heartbeat: { readonly skipped: { readonly schema: Record<string, unknown> } };
}

/** The published manifest, which a control plane builds its connection form and its heartbeat reader from. */
const MANIFEST = JSON.parse(
  readFileSync(path.join(ROOT, "tests/fixtures/governance/contract-v1.json"), "utf8"),
) as Manifest;

/** The heartbeat's `skipped` column as the manifest publishes it, a JSON Schema. */
const SKIPPED_SHAPE = z.fromJSONSchema(MANIFEST.heartbeat.skipped.schema);

const KEY = testKey();
const KEYRING: Keyring = new Map([[KEY.kid, x25519PrivateKey(KEY.raw)]]);

/** Every binding admission asked to open, in order, so a case can tell which envelopes it tried. */
const opened: SecretBinding[] = [];

const OPTIONS: AdmissionOptions = {
  allowedEngines: [GOVERNED_ENGINE],
  openSecret: (envelope, binding, credentialKeys) => {
    opened.push(binding);
    return openSealedSecret(KEYRING, envelope, binding, credentialKeys);
  },
};

const admit = (rows: readonly ConnectionRow[], options: Partial<AdmissionOptions> = {}): AdmissionResult =>
  admitConnectionRows(rows, { ...OPTIONS, ...options });

/** An engine of the same declaration as `acmegov` whose package opens a local file. */
const FILE_ENGINE = "acmegovfile";
/** An engine of the same declaration as `acmegov` that `OPTIONS.allowedEngines` does not name. */
const UNNAMED_ENGINE = "acmegovother";
/** An engine of the same declaration as `acmegov` whose package states a field rule on its host. */
const RULED_ENGINE = "acmegovrules";
/** An engine only a refused package names. */
const REFUSED_ENGINE = "acmegone";

/** The sentence of `RULED_ENGINE`'s host rule. */
const HOST_RULE = "Host is lower-case letters, digits, dots and hyphens.";

/** States a field rule on the host: lower-case letters, digits, dots and hyphens. */
function hostRule(engine: EditableEngine): void {
  engine.connection.fieldRules = [
    {
      field: "host",
      format: { pattern: { source: "^[a-z0-9.-]+$", flags: "" }, sentence: HOST_RULE },
    },
  ];
}

/**
 * The catalog every case reads unless it names another: `acmegov`, the file engine, the engine the allow list leaves
 * out and the engine with a field rule, each served from a package of its own, beside a refused package.
 */
const GOVERNED: ServerCatalog = governedCatalog(
  [
    { id: GOVERNED_ENGINE },
    { id: FILE_ENGINE, edit: opensLocalFile, grants: { opensLocalFile: true } },
    { id: UNNAMED_ENGINE },
    { id: RULED_ENGINE, edit: hostRule },
  ],
  [REFUSED_ENGINE],
);

/** What `read` answers with `GOVERNED` installed, the grants of `acmegov` changed by `change` where a case gives one. */
const governed = <T>(read: () => T, change?: Partial<EngineGrants>): Promise<T> =>
  withCatalog(change === undefined ? GOVERNED : craftedCatalog({ [GOVERNED_ENGINE]: change }, {}, GOVERNED), read);

/** The heartbeat items of a result's skips. */
const itemsOf = (result: AdmissionResult) => result.skipped.map((skip) => skip.item);

/** The engine of each admitted connection's read record: a package engine's id. */
const enginesOf = (result: AdmissionResult): string[] => result.admitted.map((connection) => connection.read.type);

const ID = "3f6c2a91-0d4e-4b7a-9e15-c8a2f7d64b03";
const DEFINITION = { host: "db.example.internal", port: 5432, database: "orders" };
const READ = { user: "reader", password: `example-only-${randomUUID()}` };
const WRITE = { user: "writer", password: `example-only-${randomUUID()}` };

/** Envelope text admission must never reach for: it does not have the `lsb1` form, so it could not open anyway. */
const UNOPENED = "lsb1.never-opened";

const bindingOf = (
  connectionId: string,
  level: "read" | "write",
  engine = GOVERNED_ENGINE,
  definition: Readonly<Record<string, unknown>> = DEFINITION,
): SecretBinding => ({ connectionId, level, engine, definition });

interface RowOptions {
  readonly id?: string;
  readonly engine?: string;
  readonly definition?: Readonly<Record<string, unknown>>;
  /** The credential sealed into `read_secret` for the row's own binding. */
  readonly read?: Readonly<Record<string, unknown>>;
  /** The credential sealed into `write_secret` for the row's own binding; without one the column is NULL. */
  readonly write?: Readonly<Record<string, unknown>>;
  /** Columns as the governance source returns them, applied last; a secret given here is not sealed. */
  readonly columns?: Readonly<Record<string, unknown>>;
}

/** A `connections_v1` row with every column the snapshot reads. */
function connectionRow(options: RowOptions = {}): ConnectionRow {
  const id = options.id ?? ID;
  const engine = options.engine ?? GOVERNED_ENGINE;
  const definition = options.definition ?? DEFINITION;
  const columns = options.columns ?? {};
  const sealed = (level: "read" | "write", secret: Readonly<Record<string, unknown>>) =>
    sealSecret(KEY.publicKey, bindingOf(id, level, engine, definition), secret);
  return {
    connection_id: id,
    name: "Orders",
    engine,
    environment: "production",
    group_name: "Sales",
    color: "#1f6feb",
    definition,
    read_secret: "read_secret" in columns ? undefined : sealed("read", options.read ?? READ),
    write_secret: "write_secret" in columns || options.write === undefined ? null : sealed("write", options.write),
    mcp_enabled: false,
    updated_at: new Date("2026-10-14T12:00:00.000Z"),
    ...columns,
  };
}

/** The skip item of a row skipped for `code`, with the level and path given. */
const skipItem = (
  id: string,
  code: SkippedItem["code"],
  at: { readonly level?: SkippedItem["level"]; readonly path?: string } = {},
): SkippedItem => ({
  kind: "connection",
  id,
  ...at,
  code,
});

beforeEach(() => {
  opened.length = 0;
});

afterAll(() => {
  removeKeyringFiles();
});

describe("admitConnectionRows", () => {
  test("admits a governed row of an engine an admitted provider package serves, with a record for each credential level", async () => {
    const definition = { ...DEFINITION };
    const row = connectionRow({ definition, write: WRITE });
    const result = await governed(() => {
      // Vacuity: the engine is a provider package's, read from the installed catalog, and its row grants what
      // admission reads.
      const record = servedEngineRecord(GOVERNED_ENGINE);
      expect(record.source.package).not.toBeNull();
      const { exposable, opensLocalFile, singleWriterFile, serverLevelAtAdmission } = record.grants;
      expect([exposable, opensLocalFile, singleWriterFile, serverLevelAtAdmission]).toEqual([
        true,
        false,
        false,
        { field: "database" },
      ]);
      return admit([row]);
    });

    expect(result.skipped).toEqual([]);
    expect(result.admitted).toHaveLength(1);
    const [connection] = result.admitted;
    expect(connection.id).toBe(ID);
    expect(connection.read).toMatchObject({
      id: `seed:${ID}`,
      seedId: ID,
      name: "Orders",
      type: GOVERNED_ENGINE,
      environment: "production",
      group: "Sales",
      color: "#1f6feb",
      managed: true,
      roles: ["*"],
      literal: true,
      mcp: false,
      host: "db.example.internal",
      port: 5432,
      database: "orders",
      user: "reader",
      password: READ.password,
    });
    expect(connection.write).toMatchObject({ id: `seed:${ID}`, literal: true, user: "writer" });
    expect(connection.write?.password).toBe(WRITE.password);
    // A governed record carries no agent credential: the envelope has no agent key, and a definition holding one is
    // refused below, so the seed schema's agent fields never reach a governed connection.
    for (const record of [connection.read, connection.write]) {
      expect([record?.agentUser, record?.agentPassword]).toEqual([undefined, undefined]);
    }

    // Each envelope was opened for its own level, with the definition exactly as the row holds it.
    expect(opened).toEqual([bindingOf(ID, "read"), bindingOf(ID, "write")]);
    expect(opened[0].definition).toBe(definition);
    // And kept as read, so a reload tells a credential sealed again from the one its providers were opened with.
    expect(connection.envelopes).toEqual({ read: String(row.read_secret), write: String(row.write_secret) });
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("a definition carrying password is skipped as DEFINITION_HAS_SECRET at path password with no value in the skip", async () => {
    const leaked = `example-only-${randomUUID()}`;
    const result = await governed(() => admit([connectionRow({ definition: { ...DEFINITION, password: leaked } })]));

    expect(result.admitted).toEqual([]);
    expect(result.skipped).toEqual([{ item: skipItem(ID, "DEFINITION_HAS_SECRET", { path: "password" }) }]);
    expect(JSON.stringify(result.skipped)).not.toContain(leaked);
    // A refused definition never reaches the cipher.
    expect(opened).toEqual([]);
  });

  test("every lsb1 plaintext key, agentUser, agentPassword, sshTunnel and ssl.clientKey is DEFINITION_HAS_SECRET", async () => {
    const secret = `example-only-${randomUUID()}`;
    const secrets: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
      ...PLAINTEXT_KEYS.map((key) => [key, { [key]: secret }] as const),
      ["agentUser", { agentUser: "agent" }],
      ["agentPassword", { agentPassword: secret }],
      ["sshTunnel", { sshTunnel: { host: "bastion.example.internal", user: "jump" } }],
      ["ssl.clientKey", { ssl: { mode: "verify-full", clientKey: secret } }],
    ];
    await governed(() => {
      for (const [field, extra] of secrets) {
        const result = admit([connectionRow({ definition: { ...DEFINITION, ...extra } })]);
        expect([field, itemsOf(result)]).toEqual([field, [skipItem(ID, "DEFINITION_HAS_SECRET", { path: field })]]);
        expect(JSON.stringify(result.skipped)).not.toContain(secret);
      }

      // A credential is reported before any other fault of the definition, whatever the key order.
      const both = admit([connectionRow({ definition: { aaa: 1, ...DEFINITION, user: "reader", zzz: 2 } })]);
      expect(itemsOf(both)).toEqual([skipItem(ID, "DEFINITION_HAS_SECRET", { path: "user" })]);
    });
    expect(opened).toEqual([]);
  });

  test("a server-level row of a package engine whose record grants the database server level it requests is SERVER_LEVEL_NOT_ALLOWED", async () => {
    await governed(() => {
      for (const definition of [
        { host: "db.example.internal", port: 5432 },
        { host: "db.example.internal", port: 5432, database: "" },
        { host: "db.example.internal", port: 5432, database: null },
        { host: "db.example.internal", port: 5432, database: " " },
      ]) {
        const result = admit([connectionRow({ definition })]);
        expect(result.admitted).toEqual([]);
        expect(itemsOf(result)).toEqual([skipItem(ID, "SERVER_LEVEL_NOT_ALLOWED", { path: "database" })]);
      }
    });
    expect(opened).toEqual([]);

    // An engine whose record grants no server level without a database takes a definition without one.
    const noServerLevel = await governed(
      () => admit([connectionRow({ definition: { host: "orders.example.internal", port: 5432 } })]),
      { serverLevelAtAdmission: null },
    );
    expect(itemsOf(noServerLevel)).toEqual([]);
    expect(enginesOf(noServerLevel)).toEqual([GOVERNED_ENGINE]);
  });

  test("a governed row of an engine whose server level names a field of its own is SERVER_LEVEL_NOT_ALLOWED at that field where the field is empty, whatever database it names", async () => {
    const own = { serverLevelAtAdmission: { field: "serviceName" } };
    await governed(() => {
      for (const definition of [
        { host: "db.example.internal", port: 5432, database: "orders" },
        { host: "db.example.internal", port: 5432, database: "orders", serviceName: "" },
        { host: "db.example.internal", port: 5432, serviceName: null },
      ]) {
        const result = admit([connectionRow({ definition })]);
        expect([definition, itemsOf(result)]).toEqual([
          definition,
          [skipItem(ID, "SERVER_LEVEL_NOT_ALLOWED", { path: "serviceName" })],
        ]);
      }
    }, own);
    expect(opened).toEqual([]);
  });

  test("a governed row that names its database in another field its engine's server level lists is admitted, and one that names it in none is SERVER_LEVEL_NOT_ALLOWED at the level's own field", async () => {
    const place = { host: "db.example.internal", port: 5432 };
    const statesService = governedCatalog([
      {
        id: GOVERNED_ENGINE,
        edit: (engine) => {
          withDeclaredFields([
            { name: "serviceName", class: "identity", cacheKey: false, fingerprint: true, agentIdentity: true },
          ])(engine);
          engine.connection.serverLevel = { ...DATABASE_SERVER_LEVEL, alsoNamedBy: ["serviceName"] };
        },
        grants: { connectionFieldClasses: [{ field: "serviceName", class: "identity" }] },
      },
    ]);
    await withCatalog(statesService, () => {
      const named = admit([connectionRow({ definition: { ...place, serviceName: "ORDERS" } })]);
      expect(itemsOf(named)).toEqual([]);
      expect(named.admitted[0]?.read).toMatchObject({ serviceName: "ORDERS" });
      opened.length = 0;
      for (const definition of [place, { ...place, serviceName: "" }, { ...place, database: "", serviceName: " " }]) {
        const result = admit([connectionRow({ definition })]);
        expect([definition, itemsOf(result)]).toEqual([
          definition,
          [skipItem(ID, "SERVER_LEVEL_NOT_ALLOWED", { path: "database" })],
        ]);
      }
      // A value that is no text is a fault of its own key, never read as a name left out.
      const untyped = admit([connectionRow({ definition: { ...place, serviceName: 0 } })]);
      expect(itemsOf(untyped)).toEqual([skipItem(ID, "DEFINITION_INVALID", { path: "serviceName" })]);
    });
    expect(opened).toEqual([]);
  });

  test("a governed row of an engine whose row grants a server level its request does not state is SERVER_LEVEL_NOT_ALLOWED whatever it names", async () => {
    const unstated = { serverLevelAtAdmission: { field: null } };
    await governed(() => {
      for (const definition of [
        { host: "db.example.internal", port: 5432 },
        { host: "db.example.internal", port: 5432, database: "orders" },
      ]) {
        const result = admit([connectionRow({ definition })]);
        expect([definition, itemsOf(result)]).toEqual([definition, [skipItem(ID, "SERVER_LEVEL_NOT_ALLOWED")]]);
      }
    }, unstated);
    expect(opened).toEqual([]);
  });

  test("a package engine whose record opens a local file or keeps one handle per file is ENGINE_UNSUPPORTED before the allow list is read", async () => {
    const fileRow = connectionRow({ id: "file", engine: FILE_ENGINE, definition: { database: "/srv/orders.acme" } });
    await governed(() => {
      // Named in GOVERNED_ENGINE's allow list or not, and with no allow list at all.
      for (const allowedEngines of [[], [GOVERNED_ENGINE], [GOVERNED_ENGINE, FILE_ENGINE]]) {
        const result = admit([fileRow], { allowedEngines });
        expect([allowedEngines, itemsOf(result)]).toEqual([allowedEngines, [skipItem("file", "ENGINE_UNSUPPORTED")]]);
      }
    });
    expect(opened).toEqual([]);

    // A record that keeps one handle per file, whose sessions a per-user provider would make a second handle on the
    // file, is skipped the same way, whether or not it also opens a local file.
    for (const change of [{ singleWriterFile: true }, { opensLocalFile: true }]) {
      for (const allowedEngines of [[], [GOVERNED_ENGINE]]) {
        const result = await governed(() => admit([connectionRow()], { allowedEngines }), change);
        expect([change, allowedEngines, itemsOf(result)]).toEqual([
          change,
          allowedEngines,
          [skipItem(ID, "ENGINE_UNSUPPORTED")],
        ]);
      }
    }
    expect(opened).toEqual([]);
  });

  test("a package engine the allow list does not name is ENGINE_NOT_ALLOWED", async () => {
    const rows = [
      connectionRow({ id: "unnamed", engine: UNNAMED_ENGINE }),
      connectionRow({ id: "named", engine: GOVERNED_ENGINE }),
    ];
    await governed(() => {
      expect(itemsOf(admit(rows))).toEqual([skipItem("unnamed", "ENGINE_NOT_ALLOWED")]);
      expect(opened.map((binding) => binding.connectionId)).toEqual(["named"]);

      // Every engine is left out while the allow list names none of them.
      opened.length = 0;
      expect(itemsOf(admit(rows, { allowedEngines: [] }))).toEqual([
        skipItem("unnamed", "ENGINE_NOT_ALLOWED"),
        skipItem("named", "ENGINE_NOT_ALLOWED"),
      ]);
      expect(opened).toEqual([]);

      // Admitted once the allow list names it.
      const named = admit(rows, { allowedEngines: [GOVERNED_ENGINE, UNNAMED_ENGINE] });
      expect(itemsOf(named)).toEqual([]);
      expect(named.admitted.map((connection) => [connection.id, connection.read.type])).toEqual([
        ["unnamed", UNNAMED_ENGINE],
        ["named", GOVERNED_ENGINE],
      ]);
    });
  });

  test("a row whose engine names no provider is PROVIDER_UNKNOWN, never ENGINE_UNSUPPORTED, before any envelope is opened, whatever GOVERNANCE_ALLOWED_ENGINES names", () => {
    const rows: readonly (readonly [string, unknown])[] = [["a typo of a type id", "postgress"], ...OUTSIDE_THE_UNION];
    const allowedEngines = [...OPTIONS.allowedEngines, "postgress", "acmefoo", "constructor"];
    for (const [label, engine] of rows) {
      opened.length = 0;
      const result = admit([connectionRow({ columns: { engine } })], { allowedEngines });
      expect([label, result.admitted, itemsOf(result)]).toEqual([label, [], [skipItem(ID, "PROVIDER_UNKNOWN")]]);
      expect([label, SKIPPED_SHAPE.safeParse(itemsOf(result)).success]).toEqual([label, true]);
      expect([label, opened]).toEqual([label, []]);
    }
  });

  test("a row whose engine no admitted package serves, or only a refused package names, is PROVIDER_UNKNOWN", async () => {
    const engines = [REFUSED_ENGINE, "acmeabsent", "postgres", "constructor"];
    const allowedEngines = [...OPTIONS.allowedEngines, ...engines];
    await governed(() => {
      for (const engine of engines) {
        const result = admit([connectionRow({ engine })], { allowedEngines });
        expect([engine, result.admitted, itemsOf(result)]).toEqual([engine, [], [skipItem(ID, "PROVIDER_UNKNOWN")]]);
      }
    });
    expect(opened).toEqual([]);

    // With no catalog installed, the engine a package serves under an install is no provider this process has.
    const bare = admit([connectionRow()]);
    expect(itemsOf(bare)).toEqual([skipItem(ID, "PROVIDER_UNKNOWN")]);
    expect(opened).toEqual([]);
  });

  test("every engine the distribution's packages serve whose record opens a local file or keeps one handle per file stays ENGINE_UNSUPPORTED, named in GOVERNANCE_ALLOWED_ENGINES or not", async () => {
    const published = publishedServerCatalog();
    const files = [...published.engines.values()]
      .filter((engine) => engine.grants.opensLocalFile || engine.grants.singleWriterFile)
      .map((engine) => engine.id);
    expect(files.length).toBeGreaterThan(0);
    await withCatalog(published, () => {
      for (const allowedEngines of [[], files]) {
        const result = admit(
          files.map((engine) =>
            connectionRow({ id: engine, engine, definition: { database: `/srv/orders.${engine}` } }),
          ),
          { allowedEngines },
        );
        expect(itemsOf(result)).toEqual(files.map((engine) => skipItem(engine, "ENGINE_UNSUPPORTED")));
      }
    });
    expect(opened).toEqual([]);
  });

  test("an unopenable write envelope keeps the row with read access and records WRITE_SECRET_UNOPENABLE", async () => {
    // Sealed for the read level of the same row: moved to the write column, it fails AUTH_FAILED.
    const misplaced = sealSecret(KEY.publicKey, bindingOf(ID, "read"), WRITE);
    await governed(() => {
      const result = admit([connectionRow({ columns: { write_secret: misplaced } })]);

      expect(result.admitted).toHaveLength(1);
      expect(result.admitted[0].read.user).toBe("reader");
      expect(result.admitted[0].write).toBeUndefined();
      // Only the envelope a record was opened from is kept.
      expect(Object.keys(result.admitted[0].envelopes)).toEqual(["read"]);
      expect(result.skipped).toEqual([
        { item: skipItem(ID, "WRITE_SECRET_UNOPENABLE", { level: "write" }), envelopeCode: "AUTH_FAILED" },
      ]);

      // A write column that holds no envelope at all is unopenable in the same way, as FORMAT.
      for (const writeSecret of ["", 7]) {
        const malformed = admit([connectionRow({ columns: { write_secret: writeSecret } })]);
        expect(malformed.admitted.map((connection) => connection.write)).toEqual([undefined]);
        expect(malformed.skipped).toEqual([
          { item: skipItem(ID, "WRITE_SECRET_UNOPENABLE", { level: "write" }), envelopeCode: "FORMAT" },
        ]);
      }
    });
  });

  test("a read envelope that does not open skips the row as READ_SECRET_UNOPENABLE with its envelope code", async () => {
    const stranger = testKey();
    const cases: readonly (readonly [unknown, EnvelopeCode])[] = [
      [sealSecret(stranger.publicKey, bindingOf(ID, "read"), READ), "UNKNOWN_KID"],
      [sealSecret(KEY.publicKey, bindingOf("another-connection", "read"), READ), "AUTH_FAILED"],
      [sealSecret(KEY.publicKey, bindingOf(ID, "write"), READ), "AUTH_FAILED"],
      [sealSecret(KEY.publicKey, bindingOf(ID, "read", UNNAMED_ENGINE), READ), "AUTH_FAILED"],
      [
        sealSecret(KEY.publicKey, bindingOf(ID, "read", GOVERNED_ENGINE, { ...DEFINITION, host: "other" }), READ),
        "AUTH_FAILED",
      ],
      [sealSecret(KEY.publicKey, bindingOf(ID, "read"), { user: "reader", token: "x" }), "PLAINTEXT_INVALID"],
      [UNOPENED, "FORMAT"],
      [null, "FORMAT"],
    ];
    await governed(() => {
      for (const [readSecret, envelopeCode] of cases) {
        opened.length = 0;
        const result = admit([connectionRow({ write: WRITE, columns: { read_secret: readSecret } })]);
        expect(result.admitted).toEqual([]);
        expect(result.skipped).toEqual([
          { item: skipItem(ID, "READ_SECRET_UNOPENABLE", { level: "read" }), envelopeCode },
        ]);
        // The write envelope of a row that is skipped is never opened.
        expect(opened.filter((binding) => binding.level === "write")).toEqual([]);
      }
    });
  });

  test("a ${DB_PASSWORD} password stays literal text on the admitted record", async () => {
    const saved = process.env.DB_PASSWORD;
    const environmentPassword = `example-only-${randomUUID()}`;
    process.env.DB_PASSWORD = environmentPassword;
    try {
      const definition = { host: "db.example.internal", port: 5432, database: "${vault:secret/data/orders#database}" };
      const result = await governed(() =>
        admit([connectionRow({ definition, read: { user: "reader", password: "${DB_PASSWORD}" } })]),
      );

      expect(itemsOf(result)).toEqual([]);
      const { read } = result.admitted[0];
      expect(read.password).toBe("${DB_PASSWORD}");
      expect(read.database).toBe("${vault:secret/data/orders#database}");
      // The marker resolveServedConnection reads to hand a connection back with its values as written.
      expect(read.literal).toBe(true);
      expect(JSON.stringify(read)).not.toContain(environmentPassword);

      // A reference in the host is the host as written, which no open takes, so the row is skipped at host.
      process.env.DB_HOST = "db.example.internal";
      const referenced = await governed(() =>
        admit([connectionRow({ definition: { ...definition, host: "${DB_HOST}" } })]),
      );
      expect(itemsOf(referenced)).toEqual([skipItem(ID, "DEFINITION_INVALID", { path: "host" })]);
    } finally {
      delete process.env.DB_HOST;
      if (saved === undefined) delete process.env.DB_PASSWORD;
      else process.env.DB_PASSWORD = saved;
    }
  });

  test("sslClientKey and sslClientCert land in ssl.clientKey and ssl.clientCert", async () => {
    const definition = { ...DEFINITION, ssl: { mode: "verify-full", caCert: "ca-certificate-text" } };
    const tls = { sslClientKey: "client-key-text", sslClientCert: "client-certificate-text" };
    await governed(() => {
      const result = admit([
        connectionRow({ definition, read: { ...READ, ...tls }, write: { ...WRITE, sslClientCert: "write-cert-text" } }),
      ]);

      expect(itemsOf(result)).toEqual([]);
      const { read, write } = result.admitted[0];
      expect(read.ssl).toEqual({
        mode: "verify-full",
        caCert: "ca-certificate-text",
        clientKey: "client-key-text",
        clientCert: "client-certificate-text",
      });
      expect(read).not.toHaveProperty("sslClientKey");
      expect(read).not.toHaveProperty("sslClientCert");
      // Each level's envelope is a complete credential set: the write record carries only what its own envelope holds.
      expect(write?.ssl).toEqual({ mode: "verify-full", caCert: "ca-certificate-text", clientCert: "write-cert-text" });

      // Without TLS fields in the definition, the credential's client key and certificate still make an ssl object.
      const bare = admit([connectionRow({ read: { ...READ, ...tls } })]);
      // SSLConfig types mode as required, which the seed schema leaves optional, so the record is compared untyped.
      expect(bare.admitted[0].read.ssl as unknown).toEqual({
        clientKey: "client-key-text",
        clientCert: "client-certificate-text",
      });
      // And a credential without them leaves the definition's ssl object as it is.
      const plain = admit([connectionRow({ definition })]);
      expect(plain.admitted[0].read.ssl).toEqual({ mode: "verify-full", caCert: "ca-certificate-text" });
    });
  });

  test("a row whose environment, group_name and color are NULL is admitted without those fields", async () => {
    const result = await governed(() =>
      admit([connectionRow({ columns: { environment: null, group_name: null, color: null } })]),
    );

    expect(itemsOf(result)).toEqual([]);
    const { read } = result.admitted[0];
    expect(read.environment).toBeUndefined();
    expect(read.group).toBeUndefined();
    expect(read.color).toBeUndefined();
    expect(Object.values(read)).not.toContain(null);
  });

  test("of two keys outside the allowlist the one first in code unit order is the fault, whatever order or locale says", async () => {
    // Code units put every upper-case letter before every lower-case one and é (U+00E9) after z. The stored order and
    // a locale's order both name the other key: readOnly before Timeout, émulation before zone, alpha before Zeta.
    const cases: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
      ["Timeout", { ...DEFINITION, readOnly: true, Timeout: 5 }],
      ["zone", { ...DEFINITION, émulation: 1, zone: "eu" }],
      ["ssl.Zeta", { ...DEFINITION, ssl: { mode: "verify-full", alpha: 1, Zeta: 2 } }],
    ];
    await governed(() => {
      for (const [path, definition] of cases) {
        const result = admit([connectionRow({ definition, columns: { read_secret: UNOPENED } })]);
        expect([path, itemsOf(result)]).toEqual([path, [skipItem(ID, "DEFINITION_INVALID", { path })]]);
      }
    });
    expect(opened).toEqual([]);
  });

  test("a boolean definition key admits only a boolean, and any other value is DEFINITION_INVALID at its path", async () => {
    // skipObjectScan and ssl.rejectUnauthorized are the allowlist's boolean domains (contract.ts): the control plane's
    // form offers a switch for each, and a value that is no boolean is refused at its path rather than read as one.
    const admitted = { ...DEFINITION, skipObjectScan: true, ssl: { mode: "verify-full", rejectUnauthorized: false } };
    const refused: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
      ["skipObjectScan", { ...DEFINITION, skipObjectScan: "true" }],
      ["ssl.rejectUnauthorized", { ...DEFINITION, ssl: { mode: "verify-full", rejectUnauthorized: 0 } }],
    ];
    await governed(() => {
      const result = admit([connectionRow({ definition: admitted })]);
      expect(itemsOf(result)).toEqual([]);
      expect(result.admitted.map((connection) => connection.id)).toEqual([ID]);
      for (const [path, definition] of refused) {
        const skipped = admit([connectionRow({ definition, columns: { read_secret: UNOPENED } })]);
        expect([path, itemsOf(skipped)]).toEqual([path, [skipItem(ID, "DEFINITION_INVALID", { path })]]);
      }
    });
  });

  test("a malformed id is DEFINITION_INVALID, and every row of a duplicated id is skipped at path connection_id", async () => {
    const longest = "a".repeat(64);
    const rows = [
      connectionRow({ id: "orders" }),
      connectionRow({ id: "Orders_DB" }),
      connectionRow({ id: "a".repeat(65) }),
      connectionRow({ id: longest }),
      connectionRow({ id: "twice" }),
      connectionRow({ id: "kept" }),
      connectionRow({ id: "twice" }),
      connectionRow({ columns: { connection_id: "" } }),
      connectionRow({ columns: { connection_id: null } }),
      connectionRow({ columns: { connection_id: undefined } }),
    ];
    const result = await governed(() => admit(rows));

    expect(result.admitted.map((connection) => connection.id)).toEqual(["orders", longest, "kept"]);
    const atId = (id: string) => skipItem(id, "DEFINITION_INVALID", { path: "connection_id" });
    // A malformed id is named as the governance source wrote it, or by its JSON text when that is not a non-empty
    // string, so the item still names something to look for.
    expect(itemsOf(result)).toEqual([
      atId("Orders_DB"),
      atId("a".repeat(65)),
      atId("twice"),
      atId("twice"),
      atId('""'),
      atId("null"),
      atId("undefined"),
    ]);
    // Neither row of a repeated id is opened: Studio cannot tell which one the control plane meant.
    expect(opened.map((binding) => binding.connectionId)).toEqual(["orders", longest, "kept"]);
  });

  test("a definition that is not a JSON object is DEFINITION_INVALID at path definition", async () => {
    await governed(() => {
      for (const definition of [null, [], ["host"], "host=db.example.internal", 5432]) {
        const result = admit([connectionRow({ columns: { definition } })]);
        expect([definition, itemsOf(result)]).toEqual([
          definition,
          [skipItem(ID, "DEFINITION_INVALID", { path: "definition" })],
        ]);
      }
    });
    expect(opened).toEqual([]);
  });

  test("a credential key the package engine declares no field for is DEFINITION_INVALID at that key, naming no value", async () => {
    // The read credential carries a private key, a plaintext key of lsb1 that acmegov declares no field for: the row is
    // skipped.
    const privateKey = `example-only-${randomUUID()}`;
    const keyed = await governed(() => admit([connectionRow({ read: { ...READ, privateKey } })]));
    expect(keyed.admitted).toEqual([]);
    expect(itemsOf(keyed)).toEqual([skipItem(ID, "DEFINITION_INVALID", { level: "read", path: "privateKey" })]);
    expect(JSON.stringify(keyed.skipped)).not.toContain(privateKey);

    // The write credential carries an API key id the engine declares no field for either: the row is kept with read
    // access only.
    const keyId = `example-only-${randomUUID()}`;
    const writeKey = await governed(() => admit([connectionRow({ write: { ...WRITE, apiKeyId: keyId } })]));
    expect(writeKey.admitted.map((connection) => [connection.read.user, connection.write])).toEqual([
      ["reader", undefined],
    ]);
    expect(itemsOf(writeKey)).toEqual([skipItem(ID, "DEFINITION_INVALID", { level: "write", path: "apiKeyId" })]);
    expect(JSON.stringify(writeKey.skipped)).not.toContain(keyId);

    // A credential key outside the lsb1 plaintext keys (docs/GOVERNANCE.md#sealed-credentials-lsb1), which only an
    // opener that broke its own contract could hand over, is named.
    const loose = await governed(() =>
      admit([connectionRow()], { openSecret: () => ({ ...READ, sessionToken: "x" }) as OpenedSecret }),
    );
    expect(itemsOf(loose)).toEqual([skipItem(ID, "DEFINITION_INVALID", { level: "read", path: "sessionToken" })]);
  });

  test("a merged record whose columns Studio's seed validation refuses is DEFINITION_INVALID at the first issue's path and level", async () => {
    // The row's own columns are validated with the read record, the first refused field named.
    const columns: readonly (readonly [Readonly<Record<string, unknown>>, string])[] = [
      [{ name: "n".repeat(129) }, "name"],
      [{ name: 42 }, "name"],
      [{ environment: "prod" }, "environment"],
      [{ environment: "prod", color: "red" }, "environment"],
      [{ group_name: "g".repeat(65) }, "group"],
      [{ color: "red" }, "color"],
      [{ mcp_enabled: null }, "mcp"],
    ];
    await governed(() => {
      for (const [overrides, field] of columns) {
        const result = admit([connectionRow({ columns: overrides })]);
        expect([overrides, itemsOf(result)]).toEqual([
          overrides,
          [skipItem(ID, "DEFINITION_INVALID", { level: "read", path: field })],
        ]);
      }
    });
  });

  test("the package engine's field rules refuse the merged record at the field", async () => {
    const ruled = (host: string) =>
      connectionRow({ id: "ruled", engine: RULED_ENGINE, definition: { ...DEFINITION, host } });
    const refused = await governed(() =>
      admit([ruled("DB_EXAMPLE")], { allowedEngines: [GOVERNED_ENGINE, RULED_ENGINE] }),
    );
    expect(refused.admitted).toEqual([]);
    expect(itemsOf(refused)).toEqual([skipItem("ruled", "DEFINITION_INVALID", { level: "read", path: "host" })]);
    // The skip names the field, never the rule's sentence or the value.
    expect(JSON.stringify(refused.skipped)).not.toContain(HOST_RULE);
    expect(JSON.stringify(refused.skipped)).not.toContain("DB_EXAMPLE");

    const kept = await governed(() =>
      admit([ruled("db.example.internal")], { allowedEngines: [GOVERNED_ENGINE, RULED_ENGINE] }),
    );
    expect([itemsOf(kept), enginesOf(kept)]).toEqual([[], [RULED_ENGINE]]);
  });

  test("mcp follows mcp_enabled only where the grant of mcp.exposable offers the engine", async () => {
    const offered = await governed(() => admit([connectionRow({ write: WRITE, columns: { mcp_enabled: true } })]));
    expect(offered.admitted.map((connection) => [connection.read.mcp, connection.write?.mcp])).toEqual([[true, true]]);

    // MCP is not offered for an engine whose grant leaves exposure off, so its flag is left off rather than refused, and
    // the row is served.
    const picked = await governed(() => admit([connectionRow({ columns: { mcp_enabled: true } })]), {
      exposable: false,
    });
    expect(itemsOf(picked)).toEqual([]);
    expect(picked.admitted[0].read.mcp).toBeUndefined();

    // An engine offered to MCP only under a seed agent credential, which a governed record never carries, has its flag
    // left off the same way and the row is still served.
    const credentialed = await governed(() => admit([connectionRow({ columns: { mcp_enabled: true } })]), {
      agentCredentialRequired: true,
    });
    expect(itemsOf(credentialed)).toEqual([]);
    expect(credentialed.admitted[0].read.mcp).toBeUndefined();

    // An engine whose grant requires read roots is offered to MCP only beneath read roots a seed declares, which a
    // governed record never carries, so its flag is left off and the row is still served, with no roots.
    const rooted = await governed(() => admit([connectionRow({ columns: { mcp_enabled: true } })]), {
      readRootsRequired: true,
    });
    expect(itemsOf(rooted)).toEqual([]);
    expect(rooted.admitted[0].read.mcp).toBeUndefined();
    expect(rooted.admitted[0].read.agentReadRoots).toBeUndefined();
  });

  test("the gate reads the connection's record's grants: an engine whose record grants exposure keeps the row's MCP opt-in, and one whose record does not leaves it off", async () => {
    const governedRow = connectionRow({ columns: { mcp_enabled: true } });
    // The opt-in of the one admitted record, which the projection leaves undefined where the record carries none.
    const mcpOf = (result: AdmissionResult) => {
      expect(itemsOf(result)).toEqual([]);
      expect(result.admitted).toHaveLength(1);
      return result.admitted[0]?.read.mcp;
    };
    // The planted engine's grants as its register row states them: what each crafted grant below differs from.
    expect(mcpOf(await governed(() => admit([governedRow])))).toBe(true);
    for (const change of [{ exposable: false }, { agentCredentialRequired: true }, { readRootsRequired: true }]) {
      expect([change, mcpOf(await governed(() => admit([governedRow]), change))]).toEqual([change, undefined]);
    }
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("a PostgreSQL row without a database over its package's own record is SERVER_LEVEL_NOT_ALLOWED", async () => {
    // The record the committed provider-postgres manifest composes, which grants the server level (#3191).
    const result = await withCatalog(servingCommittedPackages("provider-postgres"), () =>
      admit([connectionRow({ engine: "postgres", definition: { host: "db.example.internal", port: 5432 } })], {
        allowedEngines: ["postgres"],
      }),
    );
    expect(result.admitted).toEqual([]);
    expect(itemsOf(result)).toEqual([skipItem(ID, "SERVER_LEVEL_NOT_ALLOWED", { path: "database" })]);
    expect(opened).toEqual([]);
  });

  test("a row is skipped as its engine record's grants say: a local file, and a server-level definition", async () => {
    const serverLevel = connectionRow({ definition: { host: "db.example.internal", port: 5432 } });
    // The planted engine's grants as its register row states them: what each crafted grant below differs from.
    expect(itemsOf(await governed(() => admit([connectionRow()])))).toEqual([]);
    expect(itemsOf(await governed(() => admit([serverLevel])))).toEqual([
      skipItem(ID, "SERVER_LEVEL_NOT_ALLOWED", { path: "database" }),
    ]);

    expect(itemsOf(await governed(() => admit([connectionRow()]), { opensLocalFile: true }))).toEqual([
      skipItem(ID, "ENGINE_UNSUPPORTED"),
    ]);
    const open = await governed(() => admit([serverLevel]), { serverLevelAtAdmission: null });
    expect([itemsOf(open), enginesOf(open)]).toEqual([[], [GOVERNED_ENGINE]]);
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("an opener failure that carries no envelope code is no row's fault, so admission throws it", async () => {
    const missingKeyring = new Error("GOVERNANCE_PRIVATE_KEYS_FILE is not set");
    const openSecret = () => {
      throw missingKeyring;
    };
    await governed(() => expect(() => admit([connectionRow()], { openSecret })).toThrow(missingKeyring));
  });

  test("openGovernedSecret, the opener the snapshot loader passes, admits a row sealed to the keyring file", async () => {
    const savedFile = process.env.GOVERNANCE_PRIVATE_KEYS_FILE;
    // The keyring logs its kids when it loads; nothing here is about that line.
    const quiet = spyOn(console, "info").mockImplementation(() => {});
    try {
      process.env.GOVERNANCE_PRIVATE_KEYS_FILE = keyringFileOf(KEY);
      resetGovernanceKeyring();
      const result = await governed(() =>
        admitConnectionRows([connectionRow({ write: WRITE })], {
          allowedEngines: OPTIONS.allowedEngines,
          openSecret: openGovernedSecret,
        }),
      );
      expect(itemsOf(result)).toEqual([]);
      expect(result.admitted.map((connection) => [connection.read.user, connection.write?.user])).toEqual([
        ["reader", "writer"],
      ]);
    } finally {
      quiet.mockRestore();
      if (savedFile === undefined) delete process.env.GOVERNANCE_PRIVATE_KEYS_FILE;
      else process.env.GOVERNANCE_PRIVATE_KEYS_FILE = savedFile;
      resetGovernanceKeyring();
    }
  });

  test("every skip entry validates against the manifest's skipped shape and carries no value", async () => {
    const definition = { host: "host-value.example.internal", port: 5432, database: "database-value" };
    const leaked = `example-only-${randomUUID()}`;
    const rows = [
      connectionRow({ id: "Bad_Id", definition }),
      connectionRow({ id: "twice", definition }),
      connectionRow({ id: "twice", definition }),
      connectionRow({ id: "file", engine: FILE_ENGINE, definition: { database: "/srv/file-value.db" } }),
      connectionRow({ id: "unnamed", engine: UNNAMED_ENGINE, definition }),
      connectionRow({ id: "no-provider", engine: "acmefoo", definition }),
      connectionRow({ id: "server", definition: { host: "host-value.example.internal", port: 5432 } }),
      connectionRow({ id: "leak", definition: { ...definition, password: leaked } }),
      connectionRow({ id: "timeout", definition: { ...definition, queryTimeout: 60000 } }),
      connectionRow({
        id: "stranger",
        definition,
        columns: {
          read_secret: sealSecret(
            testKey().publicKey,
            bindingOf("stranger", "read", GOVERNED_ENGINE, definition),
            READ,
          ),
        },
      }),
      connectionRow({
        id: "moved",
        definition,
        columns: {
          write_secret: sealSecret(KEY.publicKey, bindingOf("elsewhere", "write", GOVERNED_ENGINE, definition), WRITE),
        },
      }),
      connectionRow({ id: "api-key", definition, read: { ...READ, apiKeyId: leaked } }),
      connectionRow({ id: "kept", definition, write: WRITE }),
    ];
    const result = await governed(() => admit(rows, { allowedEngines: [GOVERNED_ENGINE, FILE_ENGINE] }));
    const items = itemsOf(result);

    expect(result.admitted.map((connection) => connection.id)).toEqual(["moved", "kept"]);
    expect(SKIPPED_SHAPE.safeParse(items).success).toBe(true);
    for (const item of items) expect(SkippedItemSchema.safeParse(item).success).toBe(true);
    // Every skip code of docs/GOVERNANCE.md#row-admission-and-skip-codes but SETTING_INVALID, which settings produce,
    // comes out of a connection row.
    expect([...new Set(items.map((item) => item.code))].sort()).toEqual(
      SKIP_CODES.filter((code) => code !== "SETTING_INVALID").sort(),
    );

    const text = JSON.stringify(result.skipped);
    const values = [
      leaked,
      READ.password,
      WRITE.password,
      "host-value",
      "database-value",
      "file-value",
      "Orders",
      "Sales",
      "#1f6feb",
      "60000",
      ...rows.flatMap((row) => [row.read_secret, row.write_secret]).filter((secret) => typeof secret === "string"),
    ];
    for (const value of values) expect([value, text.includes(value as string)]).toEqual([value, false]);
  });
});

/** An engine that declares fields of its own of each class and a select, and takes `allowInsecureAuth`. */
const DECLARING_ENGINE = "acmegovdeclaring";
/** An engine whose provider fixes its own TLS, so it lists no TLS mode. */
const NO_TLS_ENGINE = "acmegovnotls";
/** An engine with host path fields, which only the operator's seed file sets. */
const HOST_FILES_ENGINE = "acmegovfiles";

function declaring(engine: EditableEngine): void {
  withDeclaredFields([
    {
      name: "acmeZone",
      class: "public",
      cacheKey: false,
      dialog: { control: { kind: "select", offerNone: false }, save: "always" },
      label: "Zone",
    },
    { name: "acmeNodes", class: "identity", cacheKey: true, label: "Nodes" },
    { name: "acmeVault", class: "secret", cacheKey: true, label: "Vault secret" },
  ])(engine);
  engine.connection.fields = [...(engine.connection.fields as string[]), "allowInsecureAuth"];
  const dialog = engine.connection.dialog as Record<string, unknown[]>;
  engine.connection.dialog = {
    ...dialog,
    options: [
      {
        field: "acmeZone",
        choices: [
          { value: "north", label: "North" },
          { value: "south", label: "South" },
        ],
      },
    ],
  };
}

/** The catalog of the per-engine cases: `acmegov` beside engines that declare more, less and host paths. */
const PER_ENGINE: ServerCatalog = governedCatalog([
  { id: GOVERNED_ENGINE },
  {
    id: DECLARING_ENGINE,
    edit: declaring,
    grants: {
      connectionFieldClasses: [
        { field: "acmeZone", class: "public" },
        { field: "acmeNodes", class: "identity" },
      ],
    },
  },
  {
    id: NO_TLS_ENGINE,
    edit: (engine) => {
      engine.connection.tls = { modes: [] };
    },
  },
  { id: HOST_FILES_ENGINE, edit: withHostPathFields(), grants: hostPathGrants() },
]);

const PER_ENGINE_OPTIONS: Partial<AdmissionOptions> = {
  allowedEngines: [GOVERNED_ENGINE, DECLARING_ENGINE, NO_TLS_ENGINE, HOST_FILES_ENGINE],
};

/** The first skip item of one row of `engine` with `definition`, its read envelope one that never opens. */
const definitionSkip = (engine: string, definition: Readonly<Record<string, unknown>>): SkippedItem[] =>
  itemsOf(admit([connectionRow({ engine, definition, columns: { read_secret: UNOPENED } })], PER_ENGINE_OPTIONS));

describe("admission by the engine's own governed keys", () => {
  test("a key the engine declares and Studio stores as public or identity is admitted, its choices and its type kept", async () => {
    const definition = {
      ...DEFINITION,
      acmeZone: "south",
      acmeNodes: "node-0:7000,node-1:7000",
      allowInsecureAuth: true,
    };
    const result = await withCatalog(PER_ENGINE, () =>
      admit([connectionRow({ engine: DECLARING_ENGINE, definition })], PER_ENGINE_OPTIONS),
    );
    expect(itemsOf(result)).toEqual([]);
    const [connection] = result.admitted;
    expect(connection.read).toMatchObject({ acmeZone: "south", acmeNodes: "node-0:7000,node-1:7000" });
    expect(connection.read.allowInsecureAuth).toBe(true);

    await withCatalog(PER_ENGINE, () => {
      // A select value outside its choices, and a boolean written as text, are refused at their path.
      expect(definitionSkip(DECLARING_ENGINE, { ...DEFINITION, acmeZone: "west" })).toEqual([
        skipItem(ID, "DEFINITION_INVALID", { path: "acmeZone" }),
      ]);
      expect(definitionSkip(DECLARING_ENGINE, { ...DEFINITION, allowInsecureAuth: "true" })).toEqual([
        skipItem(ID, "DEFINITION_INVALID", { path: "allowInsecureAuth" }),
      ]);
    });
    expect(opened).toHaveLength(1);
  });

  test("a key the engine declares that Studio stores as secret is DEFINITION_HAS_SECRET, and one only another engine declares is DEFINITION_INVALID", async () => {
    const secret = `example-only-${randomUUID()}`;
    await withCatalog(PER_ENGINE, () => {
      const own = definitionSkip(DECLARING_ENGINE, { ...DEFINITION, acmeVault: secret });
      expect(own).toEqual([skipItem(ID, "DEFINITION_HAS_SECRET", { path: "acmeVault" })]);
      expect(JSON.stringify(own)).not.toContain(secret);
      // acmegov declares no such field: it is no key of its engine at all, whatever another engine stores it as.
      for (const key of ["acmeVault", "acmeZone", "allowInsecureAuth"]) {
        expect([key, definitionSkip(GOVERNED_ENGINE, { ...DEFINITION, [key]: "north" })]).toEqual([
          key,
          [skipItem(ID, "DEFINITION_INVALID", { path: key })],
        ]);
      }
    });
    expect(opened).toEqual([]);
  });

  test("a first-allowlist key the engine does not take is DEFINITION_INVALID before any envelope is opened, with no level", async () => {
    await withCatalog(PER_ENGINE, () => {
      for (const key of ["schema", "serviceName", "instanceName", "authSource"]) {
        expect([key, definitionSkip(GOVERNED_ENGINE, { ...DEFINITION, [key]: "app" })]).toEqual([
          key,
          [skipItem(ID, "DEFINITION_INVALID", { path: key })],
        ]);
      }
    });
    expect(opened).toEqual([]);
  });

  test("a host path or another field only the operator sets is DEFINITION_INVALID", async () => {
    await withCatalog(PER_ENGINE, () => {
      for (const key of PLANTED_HOST_PATH_FIELDS) {
        expect([key, definitionSkip(HOST_FILES_ENGINE, { ...DEFINITION, [key]: "/etc/passwd" })]).toEqual([
          key,
          [skipItem(ID, "DEFINITION_INVALID", { path: key })],
        ]);
      }
    });
    expect(opened).toEqual([]);
  });

  test("ssl is admitted only where the engine lists a TLS mode, and ssl.mode only within its modes, while a client key is a secret everywhere", async () => {
    await withCatalog(PER_ENGINE, () => {
      expect(definitionSkip(NO_TLS_ENGINE, { ...DEFINITION, ssl: { mode: "require" } })).toEqual([
        skipItem(ID, "DEFINITION_INVALID", { path: "ssl.mode" }),
      ]);
      expect(definitionSkip(NO_TLS_ENGINE, { ...DEFINITION, ssl: { caCert: "pem" } })).toEqual([
        skipItem(ID, "DEFINITION_INVALID", { path: "ssl.caCert" }),
      ]);
      expect(definitionSkip(NO_TLS_ENGINE, { ...DEFINITION, ssl: { clientKey: "pem" } })).toEqual([
        skipItem(ID, "DEFINITION_HAS_SECRET", { path: "ssl.clientKey" }),
      ]);
      expect(definitionSkip(GOVERNED_ENGINE, { ...DEFINITION, ssl: { mode: "prefer" } })).toEqual([
        skipItem(ID, "DEFINITION_INVALID", { path: "ssl.mode" }),
      ]);
    });
    expect(opened).toEqual([]);
    const admitted = await withCatalog(PER_ENGINE, () =>
      admit(
        [connectionRow({ definition: { ...DEFINITION, ssl: { mode: "verify-ca", caCert: "pem" } } })],
        PER_ENGINE_OPTIONS,
      ),
    );
    expect(itemsOf(admitted)).toEqual([]);
    expect(admitted.admitted[0].read.ssl).toEqual({ mode: "verify-ca", caCert: "pem" });
  });

  test("a credential key the engine declares opens from the envelope onto the record, and the opener is handed the engine's credential keys", async () => {
    const vault = `example-only-${randomUUID()}`;
    const keys: (readonly string[])[] = [];
    const result = await withCatalog(PER_ENGINE, () =>
      admit([connectionRow({ engine: DECLARING_ENGINE, read: { ...READ, acmeVault: vault } })], {
        ...PER_ENGINE_OPTIONS,
        openSecret: (envelope, binding, credentialKeys) => {
          keys.push(credentialKeys);
          return openSealedSecret(KEYRING, envelope, binding, credentialKeys);
        },
      }),
    );
    expect(itemsOf(result)).toEqual([]);
    expect(result.admitted[0].read).toMatchObject({ user: "reader", acmeVault: vault });
    expect(keys).toEqual([["user", "password", "acmeVault", "sslClientKey", "sslClientCert"]]);

    // The same key sealed for acmegov, which declares no such field, does not open.
    const elsewhere = await withCatalog(PER_ENGINE, () =>
      admit([connectionRow({ read: { ...READ, acmeVault: vault } })], PER_ENGINE_OPTIONS),
    );
    expect(elsewhere.skipped).toEqual([
      { item: skipItem(ID, "READ_SECRET_UNOPENABLE", { level: "read" }), envelopeCode: "PLAINTEXT_INVALID" },
    ]);
  });

  test("a Redis Sentinel row over its package's own record is admitted with the sentinel password from its envelope, and a reference in it stays text", async () => {
    const sentinel = {
      topology: "sentinel",
      masterName: "mymaster",
      sentinelNodes: "sentinel-0:26379,sentinel-1:26379",
    };
    const sentinelPassword = `example-only-${randomUUID()}`;
    const result = await withCatalog(servingCommittedPackages("provider-redis"), () =>
      admit(
        [
          connectionRow({
            id: "cache",
            engine: "redis",
            definition: sentinel,
            read: { password: "p", sentinelPassword },
          }),
          connectionRow({
            id: "cache-ref",
            engine: "redis",
            definition: sentinel,
            read: { sentinelPassword: "${vault:secret/data/cache#sentinel}" },
          }),
        ],
        { allowedEngines: ["redis"] },
      ),
    );
    expect(itemsOf(result)).toEqual([]);
    const [plain, referenced] = result.admitted.map((connection) => connection.read);
    expect(plain).toMatchObject({ type: "redis", ...sentinel, password: "p", sentinelPassword, literal: true });
    expect(referenced).toMatchObject({
      sentinelPassword: "${vault:secret/data/cache#sentinel}",
      literal: true,
    });

    // A standalone server is reached at the host, which the same record then requires.
    const standalone = await withCatalog(servingCommittedPackages("provider-redis"), () =>
      admit([connectionRow({ engine: "redis", definition: { port: 6379 } })], { allowedEngines: ["redis"] }),
    );
    expect(itemsOf(standalone)).toEqual([skipItem(ID, "DEFINITION_INVALID", { path: "host" })]);

    // The sentinel password in the definition is a credential of the engine, told apart from an unknown key.
    const leaked = await withCatalog(servingCommittedPackages("provider-redis"), () =>
      admit([connectionRow({ engine: "redis", definition: { ...sentinel, sentinelPassword } })], {
        allowedEngines: ["redis"],
      }),
    );
    expect(itemsOf(leaked)).toEqual([skipItem(ID, "DEFINITION_HAS_SECRET", { path: "sentinelPassword" })]);
    expect(JSON.stringify(leaked.skipped)).not.toContain(sentinelPassword);
  });

  test("a sentinel password sealed for a PostgreSQL row does not open, so the row is READ_SECRET_UNOPENABLE", async () => {
    const sentinelPassword = `example-only-${randomUUID()}`;
    const result = await withCatalog(servingCommittedPackages("provider-postgres", "provider-redis"), () =>
      admit([connectionRow({ engine: "postgres", read: { ...READ, sentinelPassword } })], {
        allowedEngines: ["postgres", "redis"],
      }),
    );
    expect(result.admitted).toEqual([]);
    expect(result.skipped).toEqual([
      { item: skipItem(ID, "READ_SECRET_UNOPENABLE", { level: "read" }), envelopeCode: "PLAINTEXT_INVALID" },
    ]);
    expect(JSON.stringify(result.skipped)).not.toContain(sentinelPassword);
  });
});

/** An engine whose host is an endpoint URL of `acme.tcp`, default port 4840. */
const ENDPOINT_ENGINE = "acmegovendpoint";
/** An engine whose host is an account name of its own, read into a host under one domain. */
const READING_ENGINE = "acmegovreading";

/** The catalog of the host cases: `acmegov`, whose host is a bare host name, beside an endpoint and a reading engine. */
const HOSTS: ServerCatalog = governedCatalog([
  { id: GOVERNED_ENGINE },
  {
    id: ENDPOINT_ENGINE,
    edit: (engine) => {
      withHostEndpoint()(engine);
      delete engine.connection.serverLevel;
    },
    grants: { serverLevelWithoutDatabase: false },
  },
  {
    id: READING_ENGINE,
    edit: (engine) => {
      engine.connection.sshTunnel = { offered: false, refusal: "This engine reaches its hosts over HTTPS." };
      engine.connection.hostReading = {
        forms: [
          {
            pattern: { source: "^(?:https://)?([a-z0-9-]+)(?:\\.acme-cloud\\.example)?/?$", flags: "" },
            host: "$1.acme-cloud.example",
          },
        ],
        refusal: "Enter an account name such as myorg-myacct, or its https URL.",
      };
    },
  },
]);

const HOSTS_OPTIONS: Partial<AdmissionOptions> = { allowedEngines: [GOVERNED_ENGINE, ENDPOINT_ENGINE, READING_ENGINE] };

/** The skip items of one row of `engine` whose definition is `definition`, its read envelope one that never opens. */
const hostSkip = (engine: string, definition: Readonly<Record<string, unknown>>): SkippedItem[] =>
  itemsOf(admit([connectionRow({ engine, definition, columns: { read_secret: UNOPENED } })], HOSTS_OPTIONS));

/** A host no connection's open reads as one host: a user name, a path, a port, a query, a fragment, a list, a space. */
const SMUGGLING_HOSTS = [
  "reader@db.example.internal",
  "db.example.internal/orders",
  "db.example.internal:5432",
  "db.example.internal?ssl=false",
  "db.example.internal#orders",
  "db-0.example.internal,db-1.example.internal",
  "db .example.internal",
  " db.example.internal",
  "db.example.internal\n",
];

describe("the host a governed row names", () => {
  test("a row of an engine that takes a host is DEFINITION_INVALID at host when it names none, before any envelope is opened", async () => {
    const { host: _host, ...hostless } = DEFINITION;
    await withCatalog(HOSTS, () => {
      for (const [engine, definition] of [
        [GOVERNED_ENGINE, hostless],
        [ENDPOINT_ENGINE, {}],
      ] as const) {
        expect(hostSkip(engine, definition)).toEqual([skipItem(ID, "DEFINITION_INVALID", { path: "host" })]);
      }
    });
    expect(opened).toEqual([]);
  });

  test("a host the open would refuse is DEFINITION_INVALID at host before any envelope is opened, never naming the value", async () => {
    await withCatalog(HOSTS, () => {
      for (const host of SMUGGLING_HOSTS) {
        const skipped = hostSkip(GOVERNED_ENGINE, { ...DEFINITION, host });
        expect([host, skipped]).toEqual([host, [skipItem(ID, "DEFINITION_INVALID", { path: "host" })]]);
        expect(JSON.stringify(skipped)).not.toContain(host.trim());
      }
    });
    expect(opened).toEqual([]);
  });

  test("a host name, an IPv4 or IPv6 address, and a host with one slash at its end, which the open reads as that host, pass to the envelope", async () => {
    await withCatalog(HOSTS, () => {
      for (const host of ["db.example.internal", "db_1", "10.0.0.7", "::1", "[fd00::7]", "db.example.internal/"]) {
        expect([host, hostSkip(GOVERNED_ENGINE, { ...DEFINITION, host })]).toEqual([
          host,
          [skipItem(ID, "READ_SECRET_UNOPENABLE", { level: "read" })],
        ]);
      }
    });
    const admitted = await withCatalog(HOSTS, () =>
      admit([connectionRow({ definition: { ...DEFINITION, host: "db.example.internal/" } })], HOSTS_OPTIONS),
    );
    expect([itemsOf(admitted), enginesOf(admitted)]).toEqual([[], [GOVERNED_ENGINE]]);
  });

  test("an engine whose host is an endpoint URL admits one of a scheme it lists, and refuses any other text at host", async () => {
    await withCatalog(HOSTS, () => {
      for (const host of [
        "plc.example.internal",
        "other://plc.example.internal:4840",
        "acme.tcp://reader@plc.example.internal:4840",
        "acme.tcp://plc.example.internal:4840?x=1",
        "acme.tcp://plc.example.internal:4840 ",
      ]) {
        expect([host, hostSkip(ENDPOINT_ENGINE, { host })]).toEqual([
          host,
          [skipItem(ID, "DEFINITION_INVALID", { path: "host" })],
        ]);
      }
      expect(opened).toEqual([]);
      for (const host of ["acme.tcp://plc.example.internal:4840", "acme.tcp://plc.example.internal/line-1"]) {
        expect([host, hostSkip(ENDPOINT_ENGINE, { host })]).toEqual([
          host,
          [skipItem(ID, "READ_SECRET_UNOPENABLE", { level: "read" })],
        ]);
      }
    });
  });

  test("an engine whose host is a name of its own admits a text one of its forms reads, and refuses a text none reads at host", async () => {
    await withCatalog(HOSTS, () => {
      for (const host of ["reader@myorg-myacct", "myorg-myacct/orders", "myorg_myacct", "myorg-myacct:443"]) {
        expect([host, hostSkip(READING_ENGINE, { ...DEFINITION, host })]).toEqual([
          host,
          [skipItem(ID, "DEFINITION_INVALID", { path: "host" })],
        ]);
      }
      expect(opened).toEqual([]);
      for (const host of ["myorg-myacct", "https://myorg-myacct.acme-cloud.example/"]) {
        expect([host, hostSkip(READING_ENGINE, { ...DEFINITION, host })]).toEqual([
          host,
          [skipItem(ID, "READ_SECRET_UNOPENABLE", { level: "read" })],
        ]);
      }
    });
  });
});
