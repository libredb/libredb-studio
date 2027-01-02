import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  decryptConnections,
  encryptConnections,
  type FieldClass,
  rebindConnections,
  resealConnections,
  type UnservedValueShape,
} from "@/lib/storage/connection-secrets";
import { CONNECTION_FIELDS, SSH_TUNNEL_FIELDS, SSL_FIELDS, withoutSecretFields } from "@/lib/storage/secret-fields";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import {
  ENVELOPE_VERSION,
  isVersionTwoEnvelope,
  openSecret,
  resetStorageEncryptionKey,
  sealSecret,
} from "@/lib/storage/encryption";
import { bindingAad, connectionBinding } from "@/lib/storage/envelope-binding";
import { identityFields, secretFieldValues, storedRecordClasses } from "@/lib/storage/secret-fields";
import { ConnectionWriteRefused } from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../../../helpers/package-catalog";
import { sealVersionOne, sealVersionOneSpelled } from "../../../helpers/storage-envelope-v1";

const OWNER = "alice";
const bindingOf = (owner: string, connection: DatabaseConnection, path: string) =>
  connectionBinding(owner, connection, null).field(path);

const snapshot: Record<string, string | undefined> = {};

beforeEach(() => {
  snapshot.JWT_SECRET = process.env.JWT_SECRET;
  snapshot.STORAGE_ENCRYPTION_KEY = process.env.STORAGE_ENCRYPTION_KEY;
  process.env.JWT_SECRET = "connection-secrets-test-jwt-secret-32";
  delete process.env.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();
});

afterEach(() => {
  if (snapshot.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = snapshot.JWT_SECRET;
  if (snapshot.STORAGE_ENCRYPTION_KEY === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
  else process.env.STORAGE_ENCRYPTION_KEY = snapshot.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();
});

/** A connection carrying every secret-bearing field at once, each with a unique canary value. */
function fullConnection(): DatabaseConnection {
  return {
    id: "c1",
    name: "Prod",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    queryTimeout: 120000,
    user: "app",
    password: "CANARY-DB-PASSWORD",
    database: "prod",
    connectionString: "postgres://app:CANARY-IN-URL@db.internal:5432/prod",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    agentUser: "agent-ro",
    agentPassword: "CANARY-AGENT-PASSWORD",
    privateKey: "CANARY-SNOWFLAKE-PRIVATE-KEY",
    privateKeyPassphrase: "CANARY-SNOWFLAKE-PASSPHRASE",
    ssl: {
      mode: "verify-full",
      caCert: "-----BEGIN CERTIFICATE-----CA-----END CERTIFICATE-----",
      clientCert: "-----BEGIN CERTIFICATE-----CLIENT-----END CERTIFICATE-----",
      clientKey: "CANARY-TLS-CLIENT-KEY",
      rejectUnauthorized: true,
    },
    sshTunnel: {
      enabled: true,
      host: "bastion.internal",
      port: 22,
      username: "tunnel",
      authMethod: "privateKey",
      password: "CANARY-SSH-PASSWORD",
      privateKey: "CANARY-SSH-PRIVATE-KEY",
      passphrase: "CANARY-SSH-PASSPHRASE",
    },
  };
}

const CANARIES = [
  "CANARY-DB-PASSWORD",
  "CANARY-IN-URL",
  "CANARY-TLS-CLIENT-KEY",
  "CANARY-SSH-PASSWORD",
  "CANARY-SSH-PRIVATE-KEY",
  "CANARY-SSH-PASSPHRASE",
  "CANARY-AGENT-PASSWORD",
  "CANARY-SNOWFLAKE-PRIVATE-KEY",
  "CANARY-SNOWFLAKE-PASSPHRASE",
];

describe("control 3.1: the classification is exhaustive by construction", () => {
  // These three assertions are a tripwire, not the mechanism. The MECHANISM is that each map is
  // typed Record<keyof T, FieldClass>, so a new interface field breaks `bun run typecheck` before
  // any test runs. What these pin is the opposite direction: a field DELETED from the map (or a
  // map quietly widened to Record<string, FieldClass>) still gets caught here.
  test("every DatabaseConnection field is classified", () => {
    const classified = Object.keys(CONNECTION_FIELDS).sort();

    expect(classified).toEqual(
      [
        "agentColumnValues",
        "agentPassword",
        "agentReadRoots",
        "agentUser",
        // Db2's consent to a cleartext password (#786). A choice about the transport, not a credential, so `identity`:
        // readable, and bound into the record's sealed values.
        "allowInsecureAuth",
        "color",
        "connectionString",
        "createdAt",
        "database",
        "schema",
        "environment",
        "group",
        "host",
        "id",
        "managed",
        "mcp",
        "name",
        "password",
        "port",
        "queryTimeout",
        // Whether the provider refuses writes on this connection (#1089). A mode, not a credential:
        // it grants nothing, and the browser reads it to draw the Read-only marker.
        "readOnly",
        "seedId",
        // Whether this browser reads the catalog when the connection opens (#765). A
        // display preference: it grants nothing and unlocks nothing.
        "skipObjectScan",
        "ssl",
        "sshTunnel",
        "type",
        "user",
        // The warehouse of Databend (design 6.1) and Snowflake. A compute NAME, which picks where a statement runs
        // and grants nothing, so `public`.
        "warehouse",
        // An API path: where requests go, so `identity` (readable, and bound into the record's sealed values); the
        // token and the client key that authenticate them are classified as secrets.
        "apiPath",
        // An AMQP port: an address, as port is, so `identity`: readable, and bound into the record's sealed values.
        // Snowflake's role: what the statements may do, so `public`. The PEM key and its passphrase are the credential
        // and are classified as secrets.
        "privateKey",
        "privateKeyPassphrase",
        "role",
        // Modbus's register map: addresses on a device the user wrote down. Modbus TCP defines no
        // authentication at all, so there is nothing here to leak, and masking a document would
        // stop the person who wrote it from fixing it.
      ].sort(),
    );
  });

  test("exactly the nine credential-bearing fields are classified secret", () => {
    const secrets = [
      ...Object.keys(CONNECTION_FIELDS).filter((k) => CONNECTION_FIELDS[k as never] === "secret"),
      ...Object.keys(SSL_FIELDS)
        .filter((k) => SSL_FIELDS[k as never] === "secret")
        .map((k) => `ssl.${k}`),
      ...Object.keys(SSH_TUNNEL_FIELDS)
        .filter((k) => SSH_TUNNEL_FIELDS[k as never] === "secret")
        .map((k) => `sshTunnel.${k}`),
    ].sort();

    expect(secrets).toEqual(
      [
        "agentPassword",
        "connectionString",
        "password",
        "privateKey",
        "privateKeyPassphrase",
        "ssl.clientKey",
        "sshTunnel.passphrase",
        "sshTunnel.password",
        "sshTunnel.privateKey",
      ].sort(),
    );
  });

  test("exactly the seventeen identity fields are classified identity", () => {
    // The identity set is part of the stored envelope format: moving an existing field into or out of it changes the
    // digest every sealed value of a record carrying that field was bound to, and those values then read as
    // undecryptable. A change to this list is a new envelope version with its own re-seal
    // (src/lib/storage/secret-fields.ts).
    const identity = [
      ...Object.keys(CONNECTION_FIELDS).filter((k) => CONNECTION_FIELDS[k as never] === "identity"),
      ...Object.keys(SSL_FIELDS)
        .filter((k) => SSL_FIELDS[k as never] === "identity")
        .map((k) => `ssl.${k}`),
      ...Object.keys(SSH_TUNNEL_FIELDS)
        .filter((k) => SSH_TUNNEL_FIELDS[k as never] === "identity")
        .map((k) => `sshTunnel.${k}`),
    ].sort();

    expect(identity).toEqual(
      [
        "type",
        "host",
        "port",
        "user",
        "database",
        "allowInsecureAuth",
        "apiPath",
        "agentUser",
        "ssl.mode",
        "ssl.rejectUnauthorized",
        "ssl.caCert",
        "ssl.clientCert",
        "sshTunnel.enabled",
        "sshTunnel.host",
        "sshTunnel.port",
        "sshTunnel.username",
        "sshTunnel.hostKeyFingerprint",
      ].sort(),
    );
    expect(identity).toHaveLength(17);
  });

  test("a certificate is not a secret and stays readable for diagnosis", () => {
    // Readable, and bound into every sealed value of its connection: it decides whom the credential is sent to.
    expect(SSL_FIELDS.caCert).toBe("identity");
    expect(SSL_FIELDS.clientCert).toBe("identity");
  });

  test("the read-only mode is public, because the browser reads it to draw the marker (#1089)", () => {
    // Classified secret, it would be stripped from every managed seed the browser is sent
    // (`withoutSecretFields`), and a read-only seed would lose its marker and its Operations line.
    expect(CONNECTION_FIELDS.readOnly).toBe("public");
  });
});

describe("control 3.1: encryptConnections", () => {
  test("no canary survives anywhere in the serialized result", () => {
    const serialized = JSON.stringify(
      encryptConnections(OWNER, [fullConnection()], "v1-accepted", storedFieldClasses, null).connections,
    );

    for (const canary of CANARIES) {
      expect({ canary, present: serialized.includes(canary) }).toEqual({ canary, present: false });
    }
  });

  test("every secret field becomes a versioned envelope", () => {
    const [encrypted] = encryptConnections(
      OWNER,
      [fullConnection()],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;
    const prefix = `${ENVELOPE_VERSION}:`;

    expect(prefix).toBe("v2:");
    expect(encrypted.password?.startsWith(prefix)).toBe(true);
    expect(encrypted.connectionString?.startsWith(prefix)).toBe(true);
    expect(encrypted.agentPassword?.startsWith(prefix)).toBe(true);
    expect(encrypted.ssl?.clientKey?.startsWith(prefix)).toBe(true);
    expect(encrypted.sshTunnel?.password?.startsWith(prefix)).toBe(true);
    expect(encrypted.sshTunnel?.privateKey?.startsWith(prefix)).toBe(true);
    expect(encrypted.sshTunnel?.passphrase?.startsWith(prefix)).toBe(true);
  });

  test("leaves the fields an operator needs to identify the deployment readable", () => {
    const [encrypted] = encryptConnections(
      OWNER,
      [fullConnection()],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;

    expect(encrypted.host).toBe("db.internal");
    expect(encrypted.user).toBe("app");
    expect(encrypted.database).toBe("prod");
    expect(encrypted.agentUser).toBe("agent-ro");
    expect(encrypted.ssl?.caCert).toContain("BEGIN CERTIFICATE");
  });

  test("does not mutate the caller's object", () => {
    const original = fullConnection();
    encryptConnections(OWNER, [original], "v1-accepted", storedFieldClasses, null);

    expect(original.password).toBe("CANARY-DB-PASSWORD");
    expect(original.sshTunnel?.privateKey).toBe("CANARY-SSH-PRIVATE-KEY");
  });

  test("does not double-envelope a value that is already sealed", () => {
    const once = encryptConnections(OWNER, [fullConnection()], "v1-accepted", storedFieldClasses, null).connections;
    const twice = encryptConnections(OWNER, once, "v1-accepted", storedFieldClasses, null).connections;

    expect(twice).toEqual(once);
  });

  test("handles a connection with no ssl, no tunnel and no password", () => {
    const minimal: DatabaseConnection = {
      id: "c2",
      name: "Local SQLite",
      type: "sqlite",
      database: "/tmp/app.db",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    expect(encryptConnections(OWNER, [minimal], "v1-accepted", storedFieldClasses, null).connections).toEqual([
      minimal,
    ]);
  });

  test("leaves an empty-string secret alone rather than enveloping nothing", () => {
    const blank = { ...fullConnection(), password: "" };

    expect(encryptConnections(OWNER, [blank], "v1-accepted", storedFieldClasses, null).connections[0].password).toBe(
      "",
    );
  });

  test("encrypts a real password shaped like an envelope, rather than writing it verbatim", () => {
    // A user whose actual password is shaped "v2:<text>" produces a two-segment string matching the envelope version
    // tag. It does not open, so the write path seals it as the text it is instead of storing it in the clear.
    const lookalike = { ...fullConnection(), password: `v2:${randomUUID()}` };
    const [sealed] = encryptConnections(OWNER, [lookalike], "v1-accepted", storedFieldClasses, null).connections;

    expect(sealed.password).not.toBe(lookalike.password);
    expect(openSecret(sealed.password as string, bindingOf(OWNER, sealed, "password")).kind).toBe("v2");
    expect(decryptConnections(OWNER, [sealed], "v1-retired", storedFieldClasses).connections[0].password).toBe(
      lookalike.password,
    );
  });

  test("encrypts a corrupted three-segment envelope claim rather than writing it verbatim", () => {
    const corrupted = { ...fullConnection(), password: "v1:not-base64url-iv:not-base64url-body" };
    const [sealed] = encryptConnections(OWNER, [corrupted], "v1-accepted", storedFieldClasses, null).connections;

    expect(sealed.password).not.toBe(corrupted.password);
    expect(openSecret(sealed.password as string, bindingOf(OWNER, sealed, "password")).kind).toBe("v2");
  });
});

describe("control 3.1: decryptConnections", () => {
  test("round-trips every secret field", () => {
    const original = fullConnection();
    const result = decryptConnections(
      OWNER,
      encryptConnections(OWNER, [original], "v1-accepted", storedFieldClasses, null).connections,
      "v1-retired",
      storedFieldClasses,
    );

    expect(result.omitted).toEqual([]);
    expect(result.connections[0]).toEqual(original);
  });

  test("passes a pre-encryption store through untouched while v1 is accepted, which is the whole migration", () => {
    const legacy = fullConnection();
    const result = decryptConnections(OWNER, [legacy], "v1-accepted", storedFieldClasses);

    expect(result.omitted).toEqual([]);
    expect(result.connections[0].password).toBe("CANARY-DB-PASSWORD");
  });

  test("reads a record the previous version half-migrated, version 1 beside unsealed values, while v1 is accepted", () => {
    const sealedBefore = randomUUID();
    const unsealed = randomUUID();
    const halfMigrated = { ...fullConnection(), password: sealVersionOne(sealedBefore), agentPassword: unsealed };
    const result = decryptConnections(OWNER, [halfMigrated], "v1-accepted", storedFieldClasses);

    expect(result.omitted).toEqual([]);
    expect(result.connections[0].password).toBe(sealedBefore);
    expect(result.connections[0].agentPassword).toBe(unsealed);
    expect(result.connections[0].sshTunnel?.privateKey).toBe("CANARY-SSH-PRIVATE-KEY");
  });

  test("a version 1 or unsealed value beside a v2 value of its record is omitted as mixed, in either state", () => {
    const { connection, values } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const unsealedValue = randomUUID();
    const mixed = { ...sealed, connectionString: unsealedValue, agentPassword: sealVersionOne(randomUUID()) };

    for (const state of ["v1-accepted", "v1-retired"] as const) {
      const read = decryptConnections(OWNER, [mixed], state, storedFieldClasses);
      expect(read.omitted).toEqual([
        { id: "c1", path: "connectionString", reason: "mixed" },
        { id: "c1", path: "agentPassword", reason: "mixed" },
      ]);
      expect("connectionString" in read.connections[0]).toBe(false);
      expect("agentPassword" in read.connections[0]).toBe(false);
      expect(read.connections[0].password).toBe(values.password);
    }
  });

  test("a secret that is neither text nor null is omitted as not-text on read and refused on write by index and path", () => {
    const { connection, values } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const nonTextRecord = {
      ...sealed,
      connectionString: [randomUUID()],
      ssl: { ...sealed.ssl, clientKey: 7 },
    };
    const unset = { ...sealed, connectionString: null };

    for (const state of ["v1-accepted", "v1-retired"] as const) {
      const read = decryptConnections(
        OWNER,
        [nonTextRecord as unknown as DatabaseConnection],
        state,
        storedFieldClasses,
      );
      expect(read.omitted).toEqual([
        { id: "c1", path: "connectionString", reason: "not-text" },
        { id: "c1", path: "ssl.clientKey", reason: "not-text" },
      ]);
      expect("connectionString" in read.connections[0]).toBe(false);
      expect("clientKey" in (read.connections[0].ssl ?? {})).toBe(false);
      expect(read.connections[0].password).toBe(values.password);
    }
    expect(
      decryptConnections(OWNER, [unset as unknown as DatabaseConnection], "v1-retired", storedFieldClasses).omitted,
    ).toEqual([]);

    expect(
      encryptConnections(
        OWNER,
        [connection, { ...connection, id: "c2", privateKey: { pem: randomUUID() } } as never],
        "v1-accepted",
        storedFieldClasses,
        null,
      ).detail,
    ).toBe("connections[1] holds a value that is not text at privateKey; a credential is text.");
  });

  test("a list element that is not an object is left exactly as it is, on read and on write", () => {
    const { connection, values } = generatedConnection();
    const list = [null, 7, "text", [connection], connection] as unknown as DatabaseConnection[];

    const written = encryptConnections(OWNER, list, "v1-accepted", storedFieldClasses, null).connections;
    expect(written.slice(0, 4)).toEqual(list.slice(0, 4));
    const read = decryptConnections(OWNER, JSON.parse(JSON.stringify(written)), "v1-retired", storedFieldClasses);
    expect(read.connections.slice(0, 4)).toEqual(JSON.parse(JSON.stringify(list.slice(0, 4))));
    expect(read.omitted).toEqual([]);
    expect(secretFieldValues(read.connections[4], null)).toEqual(values);
  });

  test("a connection with no binding keeps its record with every secret omitted as unbindable, and is refused on write", () => {
    let deep: unknown = "db.internal";
    for (let level = 0; level < 3000; level++) deep = { inner: deep };
    const { connection } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const unbindableRecord = { ...sealed, host: deep } as unknown as DatabaseConnection;

    const read = decryptConnections(OWNER, [unbindableRecord], "v1-accepted", storedFieldClasses);
    expect(read.omitted).toEqual(SECRET_PATHS.map((path) => ({ id: "c1", path, reason: "unbindable" })));
    expect(secretFieldValues(read.connections[0], null)).toEqual({});
    expect(read.connections[0].name).toBe("Prod");

    expect(
      encryptConnections(
        OWNER,
        [connection, { ...connection, id: "c2", host: deep } as never],
        "v1-accepted",
        storedFieldClasses,
        null,
      ).detail,
    ).toContain("connections[1] cannot be stored: The connection's id or identity fields nest deeper than 32 levels");
  });

  test("omits an unreadable secret, keeps the record, and names the loss", () => {
    const encrypted = encryptConnections(
      OWNER,
      [fullConnection()],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;

    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const result = decryptConnections(OWNER, encrypted, "v1-accepted", storedFieldClasses);

    // Nine unreadable fields on one record, each named by its connection and path.
    expect(result.omitted).toHaveLength(9);
    expect(result.omitted[0]).toEqual({ id: "c1", path: "password", reason: "unopenable" });
    // The record SURVIVES. Dropping it would be persisted as a deletion by the write-through
    // cache on the next sync, destroying ciphertext a restored key could still have opened.
    expect(result.connections).toHaveLength(1);
    expect(result.connections[0].name).toBe("Prod");
    expect(result.connections[0].host).toBe("db.internal");
    // And the field is ABSENT, never the raw envelope: "v2:..." must never reach a driver.
    expect("password" in result.connections[0]).toBe(false);
    expect(result.connections[0].sshTunnel?.privateKey).toBeUndefined();
    expect(JSON.stringify(result.connections)).not.toContain(ENVELOPE_VERSION + ":");
  });

  test("names the losses across records rather than reporting only the first", () => {
    const encrypted = encryptConnections(
      OWNER,
      [fullConnection(), { ...fullConnection(), id: "c2" }],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;

    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const { omitted } = decryptConnections(OWNER, encrypted, "v1-accepted", storedFieldClasses);

    expect(omitted).toHaveLength(18);
    expect(new Set(omitted.map(({ id }) => id))).toEqual(new Set(["c1", "c2"]));
  });

  test("an empty list is not an error", () => {
    expect(decryptConnections(OWNER, [], "v1-retired", storedFieldClasses)).toEqual({ connections: [], omitted: [] });
  });
});

/** A connection whose every secret path holds a generated value, returned with those values by path. */
function generatedConnection(overrides: Record<string, unknown> = {}): {
  connection: DatabaseConnection;
  values: Record<string, string>;
} {
  const connection = {
    ...fullConnection(),
    ...overrides,
    password: randomUUID(),
    connectionString: `postgres://app:${randomUUID()}@db.internal:5432/prod`,
    agentPassword: randomUUID(),
    privateKey: randomUUID(),
    privateKeyPassphrase: randomUUID(),
    ssl: { ...fullConnection().ssl, clientKey: randomUUID() },
    sshTunnel: {
      ...fullConnection().sshTunnel!,
      password: randomUUID(),
      privateKey: randomUUID(),
      passphrase: randomUUID(),
    },
  } as DatabaseConnection;
  return { connection, values: secretFieldValues(connection, null) };
}

const SECRET_PATHS = [
  "password",
  "connectionString",
  "privateKey",
  "privateKeyPassphrase",
  "agentPassword",
  "ssl.clientKey",
  "sshTunnel.password",
  "sshTunnel.privateKey",
  "sshTunnel.passphrase",
];

/** A copy of `connection` with `value` written at `path`. */
function withAt(connection: DatabaseConnection, path: string, value: unknown): DatabaseConnection {
  const copy = structuredClone(connection) as unknown as Record<string, Record<string, unknown>>;
  const [head, tail] = path.split(".");
  if (tail === undefined) (copy as unknown as Record<string, unknown>)[head] = value;
  else copy[head] = { ...copy[head], [tail]: value };
  return copy as unknown as DatabaseConnection;
}

describe("control 3.1: the binding", () => {
  test("a value written and read back for the same owner, connection and identity opens, for every secret path", () => {
    const { connection, values } = generatedConnection();
    expect(Object.keys(values).sort()).toEqual([...SECRET_PATHS].sort());
    const stored = JSON.parse(
      JSON.stringify(encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections),
    );

    const read = decryptConnections(OWNER, stored, "v1-retired", storedFieldClasses);

    expect(read.omitted).toEqual([]);
    expect(secretFieldValues(read.connections[0], null)).toEqual(values);
  });

  test("a value moved to another connection of the row does not open, and is named", () => {
    const first = generatedConnection({ id: "first" });
    const second = generatedConnection({ id: "second" });
    const [sealedFirst, sealedSecond] = encryptConnections(
      OWNER,
      [first.connection, second.connection],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;
    const moved = { ...sealedSecond, password: sealedFirst.password };

    const read = decryptConnections(OWNER, [sealedFirst, moved], "v1-accepted", storedFieldClasses);

    expect(read.connections[0].password).toBe(first.values.password);
    expect("password" in read.connections[1]).toBe(false);
    expect(read.omitted).toEqual([{ id: "second", path: "password", reason: "unopenable" }]);
  });

  test("a value moved to another field does not open", () => {
    const { connection } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const moved = withAt(sealed, "sshTunnel.password", sealed.password);

    const read = decryptConnections(OWNER, [moved], "v1-accepted", storedFieldClasses);

    expect(read.omitted).toEqual([{ id: "c1", path: "sshTunnel.password", reason: "unopenable" }]);
  });

  test("a value moved into another owner's row does not open", () => {
    const { connection } = generatedConnection();
    const sealed = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;

    const read = decryptConnections(`other-${randomUUID()}`, sealed, "v1-accepted", storedFieldClasses);

    expect(read.omitted).toHaveLength(SECRET_PATHS.length);
    expect(read.omitted.every(({ reason }) => reason === "unopenable")).toBe(true);
  });

  test("a value whose connection changed an identity field does not open, for every identity field", () => {
    const { connection } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const outcomes: Record<string, number> = {};
    for (const [map, container] of [
      [CONNECTION_FIELDS, ""],
      [SSL_FIELDS, "ssl"],
      [SSH_TUNNEL_FIELDS, "sshTunnel"],
    ] as const) {
      for (const [key, fieldClass] of Object.entries(map)) {
        if (fieldClass !== "identity") continue;
        const path = container === "" ? key : `${container}.${key}`;
        const changed = withAt(sealed, path, `changed ${randomUUID()}`);
        outcomes[path] = decryptConnections(OWNER, [changed], "v1-accepted", storedFieldClasses).omitted.length;
      }
    }

    expect(Object.keys(outcomes)).toHaveLength(17);
    expect(Object.values(outcomes).every((count) => count === SECRET_PATHS.length)).toBe(true);
  });

  test("a value whose connection changed only a public field still opens", () => {
    const { connection, values } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const failures: string[] = [];
    for (const [map, container] of [
      [CONNECTION_FIELDS, ""],
      [SSL_FIELDS, "ssl"],
      [SSH_TUNNEL_FIELDS, "sshTunnel"],
    ] as const) {
      for (const [key, fieldClass] of Object.entries(map)) {
        if (fieldClass !== "public" || key === "id") continue;
        const path = container === "" ? key : `${container}.${key}`;
        const read = decryptConnections(
          OWNER,
          [withAt(sealed, path, `changed ${randomUUID()}`)],
          "v1-retired",
          storedFieldClasses,
        );
        if (read.omitted.length > 0 || secretFieldValues(read.connections[0], null).password !== values.password) {
          failures.push(path);
        }
      }
    }

    expect(failures).toEqual([]);
  });

  test("the write keeps a v2 value that opens for the record as written, seals text that is no envelope, and refuses a v1 envelope and another connection's v2 envelope it does not hold there", () => {
    const { connection } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const [elsewhere] = encryptConnections(
      OWNER,
      [generatedConnection({ id: "elsewhere" }).connection],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;
    const claim = `v2:${randomUUID()}`;

    const [kept] = encryptConnections(OWNER, [sealed], "v1-accepted", storedFieldClasses, null).connections;
    expect(kept.password).toBe(sealed.password);

    const [written] = encryptConnections(
      OWNER,
      [{ ...sealed, password: claim }],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;
    expect(written.password).not.toBe(claim);
    expect(decryptConnections(OWNER, [written], "v1-retired", storedFieldClasses).connections[0].password).toBe(claim);

    for (const submitted of [sealVersionOne(randomUUID()), elsewhere.password as string]) {
      expect(
        encryptConnections(OWNER, [{ ...sealed, password: submitted }], "v1-accepted", storedFieldClasses, [
          sealed,
          elsewhere,
        ]).detail,
      ).toBe(
        "connections[0] cannot be stored: password holds a sealed value that is not the one the store holds there for this connection. Read the connection list again, or enter it again.",
      );
    }
  });

  test("a v1 value and an unsealed value open while v1 is accepted and are refused by name once it is retired", () => {
    const secret = randomUUID();
    const plain = randomUUID();
    const legacy = {
      id: "c1",
      name: "Prod",
      type: "postgres",
      host: "db.internal",
      createdAt: "2026-01-01T00:00:00.000Z",
      password: sealVersionOne(secret),
      agentUser: "agent-ro",
      agentPassword: plain,
    } as unknown as DatabaseConnection;

    const accepted = decryptConnections(OWNER, [legacy], "v1-accepted", storedFieldClasses);
    expect(accepted.omitted).toEqual([]);
    expect([accepted.connections[0].password, accepted.connections[0].agentPassword]).toEqual([secret, plain]);

    const retired = decryptConnections(OWNER, [legacy], "v1-retired", storedFieldClasses);
    expect(retired.omitted).toEqual([
      { id: "c1", path: "password", reason: "retired" },
      { id: "c1", path: "agentPassword", reason: "retired" },
    ]);
    expect("password" in retired.connections[0]).toBe(false);
    expect("agentPassword" in retired.connections[0]).toBe(false);
  });

  test("resealConnections re-seals v1 and unsealed values, keeps v2 values that open, and leaves and names the rest", () => {
    const { connection, values } = generatedConnection();
    const unopenable = `v2:${randomBytes(12).toString("base64url")}:${randomBytes(32).toString("base64url")}`;
    const previous = {
      ...connection,
      password: sealVersionOne(values.password),
      privateKeyPassphrase: unopenable,
    } as DatabaseConnection;
    const [sealed] = encryptConnections(
      OWNER,
      [{ ...connection, id: "c2" }],
      "v1-accepted",
      storedFieldClasses,
      null,
    ).connections;

    const result = resealConnections(OWNER, [previous, sealed], storedFieldClasses);

    expect(result.resealed).toBe(SECRET_PATHS.length - 1);
    expect(result.kept).toBe(SECRET_PATHS.length);
    expect(result.unopened).toEqual([{ id: "c1", path: "privateKeyPassphrase", reason: "unopenable" }]);
    expect(result.unopenedVersionOne).toEqual([]);
    expect(result.refused).toEqual([]);
    const [after, kept] = result.connections;
    expect(after.privateKeyPassphrase).toBe(unopenable);
    expect(kept).toEqual(sealed);
    expect(after.password?.startsWith("v2:")).toBe(true);
    expect(after.agentPassword?.startsWith("v2:")).toBe(true);
    const read = decryptConnections(OWNER, [after], "v1-retired", storedFieldClasses);
    expect(read.connections[0].password).toBe(values.password);
    expect(read.connections[0].agentPassword).toBe(values.agentPassword);
    expect(read.omitted).toEqual([{ id: "c1", path: "privateKeyPassphrase", reason: "unopenable" }]);
  });

  test("resealConnections names a well-formed version 1 envelope the key in use does not open apart from a malformed claim, and leaves both as they are", () => {
    const { connection, values } = generatedConnection();
    const foreign = sealVersionOne(values.password);
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const malformed = `v1:${randomUUID()}`;
    const stored = { ...connection, password: foreign, agentPassword: malformed } as DatabaseConnection;

    const result = resealConnections(OWNER, [stored], storedFieldClasses);

    expect(result.unopenedVersionOne).toEqual([{ id: "c1", path: "password", reason: "unopenable" }]);
    expect(result.unopened).toEqual([{ id: "c1", path: "agentPassword", reason: "unopenable" }]);
    expect(result.connections[0].password).toBe(foreign);
    expect(result.connections[0].agentPassword).toBe(malformed);
  });

  test("resealConnections leaves and names a value beside a v2 value of its record, and a value that is not text, without sealing either", () => {
    const { connection } = generatedConnection();
    const [sealed] = encryptConnections(OWNER, [connection], "v1-accepted", storedFieldClasses, null).connections;
    const unsealedValue = randomUUID();
    const envelope = sealVersionOne(randomUUID());
    const stored = {
      ...sealed,
      connectionString: unsealedValue,
      agentPassword: envelope,
      privateKeyPassphrase: [randomUUID()],
    };

    const result = resealConnections(OWNER, [stored as unknown as DatabaseConnection], storedFieldClasses);

    expect(result.resealed).toBe(0);
    expect(result.kept).toBe(SECRET_PATHS.length - 3);
    expect(result.refused).toEqual([
      { id: "c1", path: "privateKeyPassphrase", reason: "not-text" },
      { id: "c1", path: "connectionString", reason: "mixed" },
      { id: "c1", path: "agentPassword", reason: "mixed" },
    ]);
    expect(result.connections[0]).toEqual(stored as unknown as DatabaseConnection);
  });
});

// No catalog is installed here, so every type is one the server does not serve.
describe("control 3.1: resealConnections over a record whose engine is not served", () => {
  const base = {
    name: "Planted",
    type: "acmeunserved",
    host: "planted.internal",
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  test("names each value retiring version 1 would change, by path and shape, and leaves the record as stored", () => {
    const stored = [
      {
        ...base,
        id: "x2",
        password: randomUUID(),
        privateKey: sealVersionOne(randomUUID()),
        ssl: { mode: "require", clientKey: randomUUID() },
        sshTunnel: { enabled: true, host: "bastion.internal", password: sealVersionOne(randomUUID()), passphrase: "" },
        plannedRoute: `route-${randomUUID()}`,
        tenantToken: sealVersionOne(randomUUID()),
        plannedPort: 7001,
      },
      { id: 7, plannedRoute: `route-${randomUUID()}` },
    ] as unknown as DatabaseConnection[];
    const named = (id: unknown, type: unknown, entries: [string, UnservedValueShape][]) =>
      entries.map(([path, shape]) => ({ id, type, path, shape }));
    const expected = {
      connections: stored,
      resealed: 0,
      kept: 0,
      unopened: [],
      unopenedVersionOne: [],
      refused: [
        ...["plannedRoute", "tenantToken", "plannedPort"].map((path) => ({
          id: "x2",
          path,
          reason: "engine-unserved" as const,
        })),
        { id: 7, path: "plannedRoute", reason: "engine-unserved" as const },
      ],
      unserved: [
        ...named("x2", "acmeunserved", [
          ["password", "unsealed"],
          ["privateKey", "version-1"],
          ["ssl.clientKey", "unsealed"],
          ["sshTunnel.password", "version-1"],
          ["plannedRoute", "unclassified-text"],
          ["tenantToken", "version-1"],
        ]),
        ...named(7, null, [["plannedRoute", "unclassified-text"]]),
      ],
    };

    expect(resealConnections(OWNER, stored, storedFieldClasses)).toEqual(expected);
    // Read by place and shape alone: the same under any key.
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    expect(resealConnections(OWNER, stored, storedFieldClasses)).toEqual(expected);
  });

  test("names nothing retirement does not change", () => {
    const elsewhere = bindingOf("bob", { id: "y1" } as DatabaseConnection, "password");
    const stored = {
      ...base,
      id: "x1",
      password: sealSecret(randomUUID(), elsewhere),
      agentPassword: `v1:${randomUUID()}`,
      connectionString: "",
      plannedPort: 7001,
      plannedFlag: true,
      plannedList: ["a"],
      plannedToken: sealSecret(randomUUID(), elsewhere),
      plannedNote: "",
      plannedClaim: `v7:${randomUUID()}`,
    } as unknown as DatabaseConnection;

    const result = resealConnections(OWNER, [stored], storedFieldClasses);

    expect(result.unserved).toEqual([]);
    expect(result.refused.map(({ path }) => path)).toEqual([
      "plannedPort",
      "plannedFlag",
      "plannedList",
      "plannedToken",
      "plannedNote",
      "plannedClaim",
    ]);
    expect(result.connections[0]).toEqual(stored);
  });

  test("names a version 1 envelope in any spelling openSecret opens as version 1, padded or in the standard alphabet", () => {
    const stored = {
      ...base,
      id: "x4",
      password: sealVersionOneSpelled(randomUUID(), "padded"),
      privateKey: sealVersionOneSpelled(randomUUID(), "standard-alphabet"),
      tenantToken: sealVersionOneSpelled(randomUUID(), "padded"),
    } as unknown as DatabaseConnection;

    expect(resealConnections(OWNER, [stored], storedFieldClasses).unserved).toEqual(
      ["password", "privateKey", "tenantToken"].map((path) => ({
        id: "x4",
        type: "acmeunserved",
        path,
        shape: "version-1",
      })),
    );
  });

  test("a record of an unserved type that holds only core fields is re-sealed as before", () => {
    const stored = { ...base, id: "x3", password: sealVersionOne(randomUUID()) } as unknown as DatabaseConnection;

    const result = resealConnections(OWNER, [stored], storedFieldClasses);

    expect(result).toMatchObject({ resealed: 1, refused: [], unserved: [] });
    expect(result.connections[0].password?.startsWith("v2:")).toBe(true);
  });
});

describe("withoutSecretFields", () => {
  const keysOf = (map: Record<string, FieldClass>, fieldClass: FieldClass): string[] =>
    Object.keys(map).filter((key) => map[key] === fieldClass);
  const groups = (conn: DatabaseConnection) =>
    [
      [conn as unknown as Record<string, unknown>, CONNECTION_FIELDS],
      [conn.ssl as unknown as Record<string, unknown>, SSL_FIELDS],
      [conn.sshTunnel as unknown as Record<string, unknown>, SSH_TUNNEL_FIELDS],
    ] as const;

  // Derived from the maps rather than listed, so a field classified secret tomorrow is covered
  // by this test the day it is classified.
  test("removes every field the maps classify as secret", () => {
    const original = fullConnection();
    for (const [group, map] of groups(original)) {
      for (const key of keysOf(map, "secret")) {
        // Control: the fixture really carries each secret, so the absence below is not vacuous.
        expect(typeof group[key]).toBe("string");
      }
    }

    const withheld = withoutSecretFields(original, null);
    for (const [group, map] of groups(withheld)) {
      for (const key of keysOf(map, "secret")) {
        expect(key in group).toBe(false);
      }
    }
    const serialized = JSON.stringify(withheld);
    for (const canary of CANARIES) {
      expect(serialized).not.toContain(canary);
    }
  });

  test("keeps every public field as it was", () => {
    const original = fullConnection();
    const withheld = withoutSecretFields(fullConnection(), null);
    const before = groups(original);
    const after = groups(withheld);
    const readable = (map: Record<string, FieldClass>): string[] =>
      Object.keys(map).filter((key) => map[key] !== "secret" && map[key] !== "nested");
    for (const [index, [group, map]] of before.entries()) {
      for (const key of readable(map)) {
        expect(after[index][0][key]).toEqual(group[key]);
      }
    }
  });

  // An empty value holds nothing to withhold, and the walker skips it as encryption does.
  test("leaves an empty secret as it is", () => {
    const withheld = withoutSecretFields({ ...fullConnection(), password: "" }, null);
    expect(withheld.password).toBe("");
    expect("privateKeyPassphrase" in withheld).toBe(false);
  });

  test("a managed connection keeps its warehouse and loses its password", () => {
    const managed: DatabaseConnection = { ...fullConnection(), managed: true, warehouse: "small-xy2t" };
    const withheld = withoutSecretFields(managed, null);
    expect(withheld.warehouse).toBe("small-xy2t");
    expect("password" in withheld).toBe(false);
    expect(CONNECTION_FIELDS.warehouse).toBe("public");
  });

  test("leaves the connection it was given untouched", () => {
    const original = fullConnection();
    withoutSecretFields(original, null);
    expect(original.password).toBe("CANARY-DB-PASSWORD");
    expect(original.ssl?.clientKey).toBe("CANARY-TLS-CLIENT-KEY");
    expect(original.sshTunnel?.privateKey).toBe("CANARY-SSH-PRIVATE-KEY");
  });
});

describe("control 3.1: declared connection fields", () => {
  /** A planted package engine's id, never a shipped one. */
  const ENGINE = "acmestore";
  /** The fields it declares: two granted a looser class, one asking identity with no grant, one secret. */
  const DECLARED = [
    { name: "plannedRoute", class: "identity", cacheKey: false },
    { name: "shownNote", class: "public", cacheKey: false },
    { name: "ungrantedRoute", class: "identity", cacheKey: false },
    { name: "tenantToken", class: "secret", cacheKey: true },
  ] as const;
  const STATE = "v1-accepted" as const;

  /** Installs a catalog serving the planted engine, under a row granting `granted` (none when null). */
  function serve(
    granted: readonly { field: string; class: "public" | "identity" }[] | null,
    declared: readonly { name: string; class: "secret" | "public" | "identity"; cacheKey: boolean }[] = DECLARED,
  ): void {
    const pkg = admittedFor("acme-store", admittedManifest(ENGINE, withDeclaredFields(declared)));
    const register =
      granted === null
        ? STUDIO_GRANT_REGISTER
        : STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, ENGINE, { connectionFieldClasses: granted })]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
  }
  const GRANTED = [
    { field: "plannedRoute", class: "identity" },
    { field: "shownNote", class: "public" },
  ] as const;

  /** A record of the planted engine holding every declared field, a stray text key and its password, all generated. */
  function plantedRecord(): DatabaseConnection & Record<string, unknown> {
    return {
      id: `c-${randomUUID()}`,
      name: "Planted",
      type: ENGINE as DatabaseConnection["type"],
      host: "store.internal",
      port: 7000,
      password: randomUUID(),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      plannedRoute: `route-${randomUUID()}`,
      shownNote: `note-${randomUUID()}`,
      ungrantedRoute: `route-${randomUUID()}`,
      tenantToken: randomUUID(),
      strayText: randomUUID(),
    };
  }
  const asStored = (connection: DatabaseConnection) => JSON.parse(JSON.stringify(connection)) as DatabaseConnection;

  afterEach(() => forgetServerCatalog());

  test("a declared field's class reads from its engine's declaration, an undeclared field is secret, and the identity digest of every stored record is unchanged", () => {
    serve(GRANTED);
    const record = plantedRecord();
    // The store reads the record under its engine's classes, with its other text key as a secret.
    const classes = storedRecordClasses(record, storedFieldClasses(ENGINE)?.classes ?? null);
    const [sealed] = encryptConnections(OWNER, [record], "v1-accepted", storedFieldClasses, null)
      .connections as (DatabaseConnection & Record<string, unknown>)[];

    // Readable: the granted identity and public fields. Sealed: the password, the field asking identity with no grant,
    // the declared secret and the stray text key.
    expect([sealed?.plannedRoute, sealed?.shownNote]).toEqual([record.plannedRoute, record.shownNote]);
    for (const key of ["password", "ungrantedRoute", "tenantToken", "strayText"]) {
      expect({ key, sealed: String(sealed?.[key]).startsWith(`${ENVELOPE_VERSION}:`) }).toEqual({ key, sealed: true });
    }
    expect(identityFields(record, classes)).toEqual({
      type: ENGINE,
      host: "store.internal",
      port: 7000,
      plannedRoute: record.plannedRoute,
    });
    expect(secretFieldValues(record, classes)).toEqual({
      password: String(record.password),
      ungrantedRoute: String(record.ungrantedRoute),
      tenantToken: String(record.tenantToken),
      strayText: String(record.strayText),
    });
    expect(Object.keys(withoutSecretFields(record, classes)).sort()).toEqual(
      ["createdAt", "host", "id", "name", "plannedRoute", "port", "shownNote", "type"].sort(),
    );
    // Read back, every value opens.
    const read = decryptConnections(OWNER, [asStored(sealed as DatabaseConnection)], STATE, storedFieldClasses);
    expect(read.omitted).toEqual([]);
    expect(read.connections[0]).toEqual(asStored(record));
    // A record of a shipped engine, which declares no field, binds exactly as with no classes: the digest of every
    // record that holds only core fields is the base's.
    const shipped = fullConnection();
    expect(
      bindingAad(connectionBinding(OWNER, shipped, storedFieldClasses("postgres")?.classes ?? null).field("password")),
    ).toEqual(bindingAad(connectionBinding(OWNER, shipped, null).field("password")));
    // An unsealed stray text value beside a value sealed as v2 was put there outside Studio: omitted as mixed.
    const strayBeside = { ...asStored(sealed as DatabaseConnection), strayText: randomUUID() };
    expect(decryptConnections(OWNER, [strayBeside], STATE, storedFieldClasses).omitted).toEqual([
      { id: record.id, path: "strayText", reason: "mixed" },
    ]);
  });

  test("a declared class looser than secret is honoured only under the engine's grant", () => {
    serve(null);
    const record = plantedRecord();
    const [sealed] = encryptConnections(OWNER, [record], "v1-accepted", storedFieldClasses, null)
      .connections as (DatabaseConnection & Record<string, unknown>)[];

    expect(storedFieldClasses(ENGINE)?.classes.map((granted) => granted.class)).toEqual([
      "secret",
      "secret",
      "secret",
      "secret",
    ]);
    for (const key of ["plannedRoute", "shownNote", "ungrantedRoute", "tenantToken"]) {
      expect({ key, sealed: String(sealed?.[key]).startsWith(`${ENVELOPE_VERSION}:`) }).toEqual({ key, sealed: true });
    }
    expect(identityFields(record, storedFieldClasses(ENGINE)?.classes ?? null)).toEqual({
      type: ENGINE,
      host: "store.internal",
      port: 7000,
    });
  });

  test("an undeclared value that is not text is left as it is and never refused", () => {
    // An editable seed copy is stored with the managed payload's roles (a list) and its MCP flag (a boolean).
    const copy = { ...fullConnection(), roles: ["analyst"], mcp: true } as DatabaseConnection & Record<string, unknown>;
    const sealed = encryptConnections(OWNER, [copy], "v1-accepted", storedFieldClasses, null).connections;
    const stored = asStored(sealed[0] as DatabaseConnection) as DatabaseConnection & Record<string, unknown>;

    expect([stored.roles, stored.mcp]).toEqual([["analyst"], true]);
    const read = decryptConnections(OWNER, [stored], STATE, storedFieldClasses);
    expect(read.omitted).toEqual([]);
    expect(read.connections[0]).toEqual(asStored(copy));
  });

  test("a record whose engine is not served is kept as stored, opened by nobody and named", () => {
    serve(GRANTED);
    const record = plantedRecord();
    const stored = asStored(
      encryptConnections(OWNER, [record], "v1-accepted", storedFieldClasses, null).connections[0] as DatabaseConnection,
    );
    forgetServerCatalog();

    expect(storedFieldClasses(ENGINE)?.classes ?? null).toBeNull();
    const read = decryptConnections(OWNER, [stored], STATE, storedFieldClasses);
    expect(read.connections[0]).toEqual(stored);
    expect(read.omitted).toEqual(
      ["plannedRoute", "shownNote", "ungrantedRoute", "tenantToken", "strayText"].map((path) => ({
        id: record.id,
        path,
        reason: "engine-unserved",
      })),
    );
    // Served again, it opens.
    serve(GRANTED);
    const again = decryptConnections(OWNER, [stored], STATE, storedFieldClasses);
    expect(again.omitted).toEqual([]);
    expect(again.connections[0]).toEqual(asStored(record));
  });

  test("a record of an unserved engine written back as read is stored unchanged, and a plaintext secret in it is refused by index", () => {
    serve(GRANTED);
    const stored = asStored(
      encryptConnections(OWNER, [plantedRecord()], "v1-accepted", storedFieldClasses, null)
        .connections[0] as DatabaseConnection,
    );
    forgetServerCatalog();

    // Its readable declared values are plaintext as stored, and the store already holds each of them.
    expect(encryptConnections(OWNER, [stored], "v1-accepted", storedFieldClasses, [stored]).connections).toEqual([
      stored,
    ]);
    const typed = { ...stored, password: randomUUID() };
    expect(
      encryptConnections(OWNER, [fullConnection(), typed], "v1-accepted", storedFieldClasses, [stored]).detail,
    ).toBe(
      "connections[1] cannot be stored: its engine acmestore is not served here, so its fields cannot be bound, and password holds a value that is neither sealed nor the value the store holds there.",
    );
    // A record of an unserved engine that holds no field core does not classify is sealed as before.
    const coreOnly = { ...fullConnection(), type: ENGINE as DatabaseConnection["type"] };
    expect(
      String(
        encryptConnections(OWNER, [coreOnly], "v1-accepted", storedFieldClasses, null).connections[0]?.password,
      ).startsWith(`${ENVELOPE_VERSION}:`),
    ).toBe(true);
  });

  test("a record of an unserved engine is refused by index when a field core does not classify holds text the store does not already hold there", () => {
    serve(GRANTED);
    const stored = asStored(
      encryptConnections(OWNER, [plantedRecord()], "v1-accepted", storedFieldClasses, null)
        .connections[0] as DatabaseConnection,
    ) as DatabaseConnection & Record<string, unknown>;
    forgetServerCatalog();
    const refusal = (fields: string) =>
      `connections[1] cannot be stored: its engine acmestore is not served here, so which of its fields are secret cannot be known, and ${fields} that is neither sealed nor the value the store holds there.`;

    // A changed value of a field its engine may declare secret: the stored one is sealed, the written one plaintext.
    const changed = { ...stored, tenantToken: randomUUID() };
    expect(
      encryptConnections(OWNER, [fullConnection(), changed], "v1-accepted", storedFieldClasses, [stored]).detail,
    ).toBe(refusal("tenantToken holds text"));
    // A changed value of a field stored readable.
    const edited = { ...stored, plannedRoute: `route-${randomUUID()}` };
    expect(
      encryptConnections(OWNER, [fullConnection(), edited], "v1-accepted", storedFieldClasses, [stored]).detail,
    ).toBe(refusal("plannedRoute holds text"));
    // A new key holding plaintext.
    const added = { ...stored, accessToken: randomUUID() };
    expect(
      encryptConnections(OWNER, [fullConnection(), added], "v1-accepted", storedFieldClasses, [stored]).detail,
    ).toBe(refusal("accessToken holds text"));
    // The value the store holds, but under another record's id.
    const elsewhere = { ...stored, id: `c-${randomUUID()}` };
    expect(
      encryptConnections(OWNER, [fullConnection(), elsewhere], "v1-accepted", storedFieldClasses, [stored]).detail,
    ).toBe(refusal("plannedRoute, shownNote hold text"));
    // Nothing stored: no readable value is held yet either.
    expect(encryptConnections(OWNER, [fullConnection(), stored], "v1-accepted", storedFieldClasses, null).detail).toBe(
      refusal("plannedRoute, shownNote hold text"),
    );
  });

  test("a record of an unserved engine keeps an empty value and a well-formed v2 envelope in a field core does not classify", () => {
    serve(GRANTED);
    const stored = asStored(
      encryptConnections(OWNER, [plantedRecord()], "v1-accepted", storedFieldClasses, null)
        .connections[0] as DatabaseConnection,
    ) as DatabaseConnection & Record<string, unknown>;
    forgetServerCatalog();

    // Emptied readable fields, and a sealed value moved to a new key: neither stores a plaintext value.
    const written = { ...stored, plannedRoute: "", shownNote: "", movedToken: stored.tenantToken };
    expect(encryptConnections(OWNER, [written], "v1-accepted", storedFieldClasses, [stored]).connections).toEqual([
      written,
    ]);
    expect(
      encryptConnections(OWNER, [{ ...written, id: `c-${randomUUID()}` }], "v1-accepted", storedFieldClasses, null)
        .connections,
    ).toEqual([{ ...written, id: expect.any(String) }]);
  });

  test("a served engine's record is sealed under its classes whatever the store holds", () => {
    serve(GRANTED);
    const record = plantedRecord();
    const stored = asStored(
      encryptConnections(OWNER, [record], "v1-accepted", storedFieldClasses, null).connections[0] as DatabaseConnection,
    );
    const changed = { ...record, tenantToken: randomUUID(), addedToken: randomUUID() };

    const [written] = encryptConnections(OWNER, [changed], "v1-accepted", storedFieldClasses, [stored])
      .connections as (DatabaseConnection & Record<string, unknown>)[];
    for (const key of ["tenantToken", "addedToken", "ungrantedRoute", "strayText", "password"]) {
      expect({ key, sealed: String(written?.[key]).startsWith(`${ENVELOPE_VERSION}:`) }).toEqual({ key, sealed: true });
    }
    expect(
      decryptConnections(OWNER, [asStored(written as DatabaseConnection)], STATE, storedFieldClasses).connections,
    ).toEqual([asStored(changed)]);
  });

  test("a record of an unserved engine whose identity field holds a value that is not text is kept as stored, opened by nobody and named", () => {
    // A declared identity field a typed save stores as a number is bound into every sealed value of its record, so the
    // record cannot be opened while its engine is away, whatever the type of that field's value.
    const declared = [{ name: "plannedPort", class: "identity", cacheKey: false }] as const;
    serve([{ field: "plannedPort", class: "identity" }], declared);
    const record = {
      ...fullConnection(),
      type: ENGINE as DatabaseConnection["type"],
      plannedPort: 5672,
    } as DatabaseConnection & Record<string, unknown>;
    const stored = asStored(
      encryptConnections(OWNER, [record], "v1-accepted", storedFieldClasses, null).connections[0] as DatabaseConnection,
    );
    expect(decryptConnections(OWNER, [stored], STATE, storedFieldClasses).omitted).toEqual([]);
    forgetServerCatalog();

    const read = decryptConnections(OWNER, [stored], STATE, storedFieldClasses);
    expect(read.connections[0]).toEqual(stored);
    expect(read.omitted).toEqual([{ id: record.id, path: "plannedPort", reason: "engine-unserved" }]);
    // Written back as read, it is stored unchanged; served again, every value opens.
    expect(encryptConnections(OWNER, [stored], "v1-accepted", storedFieldClasses, [stored]).connections).toEqual([
      stored,
    ]);
    serve([{ field: "plannedPort", class: "identity" }], declared);
    const again = decryptConnections(OWNER, [stored], STATE, storedFieldClasses);
    expect(again.omitted).toEqual([]);
    expect(again.connections[0]).toEqual(asStored(record));
  });

  test("a record of an unserved engine that holds only core fields opens as before", () => {
    serve(GRANTED);
    const coreOnly = { ...fullConnection(), type: ENGINE as DatabaseConnection["type"] };
    const stored = asStored(
      encryptConnections(OWNER, [coreOnly], "v1-accepted", storedFieldClasses, null)
        .connections[0] as DatabaseConnection,
    );
    forgetServerCatalog();

    const read = decryptConnections(OWNER, [stored], STATE, storedFieldClasses);
    expect(read.omitted).toEqual([]);
    expect(read.connections[0]).toEqual(asStored(coreOnly));
  });

  /** A write of `connections` over the list `stored`, in the store's envelope `state`. */
  const write = (connections: DatabaseConnection[], stored: unknown, state: typeof STATE | "v1-retired" = STATE) =>
    encryptConnections(OWNER, connections, state, storedFieldClasses, stored).connections as (DatabaseConnection &
      Record<string, unknown>)[];
  const refusalOf = (connections: DatabaseConnection[], stored: unknown) =>
    encryptConnections(OWNER, connections, STATE, storedFieldClasses, stored).detail;

  /**
   * A record of the planted engine as the release before envelope v2 stored it: every secret a version 1 envelope, a
   * tunnel password among them, and `extra` beside them. Returned with each secret's plaintext by path.
   */
  function versionOneRecord(extra: Record<string, unknown> = {}) {
    const secrets: Record<string, string> = {
      password: randomUUID(),
      tenantToken: randomUUID(),
      "sshTunnel.password": randomUUID(),
    };
    const stored = asStored({
      id: `c-${randomUUID()}`,
      name: "Planted",
      type: ENGINE,
      host: "store.internal",
      port: 7000,
      createdAt: "2026-01-01T00:00:00.000Z",
      plannedRoute: `route-${randomUUID()}`,
      password: sealVersionOne(secrets.password as string),
      tenantToken: sealVersionOne(secrets.tenantToken as string),
      sshTunnel: {
        enabled: true,
        host: "bastion.internal",
        port: 22,
        username: "tunnel",
        authMethod: "password",
        password: sealVersionOne(secrets["sshTunnel.password"] as string),
      },
      ...extra,
    } as unknown as DatabaseConnection) as DatabaseConnection & Record<string, unknown>;
    return { stored, secrets };
  }

  /** The secret paths of a stored record of the planted engine whose value is not a well-formed v2 envelope. */
  const notVersionTwo = (record: DatabaseConnection) =>
    Object.entries(secretFieldValues(record, storedRecordClasses(record, storedFieldClasses(ENGINE)?.classes ?? null)))
      .filter(([, value]) => !isVersionTwoEnvelope(value))
      .map(([path]) => path);

  const handedBack = (index: number, paths: string[]) =>
    paths.length === 1
      ? `connections[${index}] cannot be stored: ${paths[0]} holds a sealed value that is not the one the store holds there for this connection. Read the connection list again, or enter it again.`
      : `connections[${index}] cannot be stored: ${paths.join(", ")} hold sealed values that are not the ones the store holds there for this connection. Read the connection list again, or enter them again.`;

  test("a version 1 record read while its engine is away and written back once it is served keeps every credential", () => {
    // A text key the release before envelope v2 kept in the clear, which this version seals.
    const clearNote = randomUUID();
    const { stored, secrets } = versionOneRecord({ strayNote: clearNote });
    const stale = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;
    expect(stale).toEqual([stored]);
    serve(GRANTED);

    const [written] = write(stale, [stored]).map(asStored);
    const read = decryptConnections(OWNER, [written as DatabaseConnection], STATE, storedFieldClasses);

    expect(read.omitted).toEqual([]);
    const classes = storedRecordClasses(stored, storedFieldClasses(ENGINE)?.classes ?? null);
    expect(secretFieldValues(read.connections[0] as DatabaseConnection, classes)).toEqual({
      ...secrets,
      strayNote: clearNote,
    });
    expect(notVersionTwo(written as DatabaseConnection)).toEqual([]);
    expect(
      decryptConnections(OWNER, [written as DatabaseConnection], "v1-retired", storedFieldClasses).omitted,
    ).toEqual([]);
  });

  test("a version 2 record read while its engine is away keeps its credentials when an identity field is edited in the stale copy", () => {
    serve(GRANTED);
    const record = plantedRecord();
    const stored = write([record], null).map(asStored);
    forgetServerCatalog();
    const stale = decryptConnections(OWNER, stored, STATE, storedFieldClasses).connections;
    expect(stale).toEqual(stored);
    serve(GRANTED);

    // Unchanged, it is kept byte for byte.
    expect(write(stale, stored).map(asStored)).toEqual(stored);
    // Its host edited, every credential is sealed for the record as written.
    const edited = write([{ ...(stale[0] as DatabaseConnection), host: "replica.internal" }], stored).map(asStored);
    const read = decryptConnections(OWNER, edited, "v1-retired", storedFieldClasses);
    expect(read.omitted).toEqual([]);
    expect(read.connections).toEqual([asStored({ ...record, host: "replica.internal" })]);
  });

  test("a sealed value the store does not hold for that connection and field is refused by index and path", () => {
    const { stored } = versionOneRecord({ strayNote: randomUUID() });
    const stale = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;
    serve(GRANTED);
    const fresh = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;
    const moved = write(fresh, [stored]).map(asStored);
    const versionOnePaths = ["password", "tenantToken", "sshTunnel.password"];

    // The stale version 1 list over a store another client moved to v2.
    expect(refusalOf(stale, moved)).toBe(handedBack(0, versionOnePaths));
    // The stale record duplicated under a new id.
    const duplicate = { ...(stale[0] as DatabaseConnection), id: `c-${randomUUID()}` };
    expect(refusalOf([stale[0] as DatabaseConnection, duplicate], [stored])).toBe(handedBack(1, versionOnePaths));
    // A version 1 envelope sent as a password, with nothing stored.
    expect(refusalOf([{ ...fullConnection(), password: sealVersionOne(randomUUID()) }], null)).toBe(
      handedBack(0, ["password"]),
    );
    // Another connection's v2 envelope sent as a password.
    const [own, other] = write([fullConnection(), { ...fullConnection(), id: "elsewhere" }], null).map(asStored);
    expect(refusalOf([{ ...(own as DatabaseConnection), password: other?.password as string }], [own, other])).toBe(
      handedBack(0, ["password"]),
    );
    // Text shaped like an envelope that is no well-formed one is a password, sealed as text.
    const claim = `v2:${randomUUID()}`;
    const [lookalike] = write([{ ...fullConnection(), password: claim }], null).map(asStored);
    expect(
      decryptConnections(OWNER, [lookalike as DatabaseConnection], "v1-retired", storedFieldClasses).connections[0]
        ?.password,
    ).toBe(claim);
  });

  test("one secret typed in a stale record is sealed and the held ones are kept, none mixed", () => {
    const { stored, secrets } = versionOneRecord();
    const stale = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;
    serve(GRANTED);
    const typed = randomUUID();

    const written = write(
      [{ ...(stale[0] as DatabaseConnection), tenantToken: typed } as DatabaseConnection],
      [stored],
    ).map(asStored);
    const read = decryptConnections(OWNER, written, STATE, storedFieldClasses);

    expect(read.omitted).toEqual([]);
    expect(
      secretFieldValues(read.connections[0] as DatabaseConnection, storedFieldClasses(ENGINE)?.classes ?? null),
    ).toEqual({
      ...secrets,
      tenantToken: typed,
    });
  });

  test("a held value the read does not open is kept exactly as stored", () => {
    const { stored } = versionOneRecord();
    const stale = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;
    serve(GRANTED);

    // Version 1 on a store that retired it.
    expect(write(stale, [stored], "v1-retired").map(asStored)).toEqual([stored]);
    // Version 1 sealed under another key.
    process.env.JWT_SECRET = `${randomUUID()}${randomUUID()}`;
    resetStorageEncryptionKey();
    expect(write(stale, [stored]).map(asStored)).toEqual([stored]);
  });

  test("a held value of a stored record whose engine is away is kept exactly as stored when the record is written under a served type", () => {
    const { stored } = versionOneRecord();
    const stale = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;
    // Retyped as a served engine with no declared field, its engine's fields dropped.
    const retyped: Record<string, unknown> = { ...stale[0], type: "postgres" };
    delete retyped.plannedRoute;
    delete retyped.tenantToken;

    const [written] = write([retyped as unknown as DatabaseConnection], [stored]);

    expect([written?.password, written?.sshTunnel?.password]).toEqual([stored.password, stored.sshTunnel?.password]);
  });

  test("a version 1 record written back as read while its engine is away is stored unchanged", () => {
    const { stored } = versionOneRecord();
    const stale = decryptConnections(OWNER, [stored], STATE, storedFieldClasses).connections;

    expect(write(stale, [stored])).toEqual([stored]);
    // A version 1 envelope the store does not hold there is still refused.
    const foreign = { ...(stale[0] as DatabaseConnection), password: sealVersionOne(randomUUID()) };
    expect(refusalOf([fullConnection(), foreign], [stored])).toBe(
      "connections[1] cannot be stored: its engine acmestore is not served here, so its fields cannot be bound, and password holds a value that is neither sealed nor the value the store holds there.",
    );
  });
});

describe("a connection whose engine is served, was not loaded, or is not known", () => {
  const ENGINE = "acmestore";
  const pkg = admittedFor(
    "acme-store",
    admittedManifest(
      ENGINE,
      withDeclaredFields([
        { name: "plannedRoute", class: "identity", cacheKey: false },
        { name: "ungrantedRoute", class: "identity", cacheKey: false },
        { name: "tenantToken", class: "secret", cacheKey: true },
      ]),
    ),
  );
  const register = STUDIO_GRANT_REGISTER.withPackageRows([
    packageRow(pkg, ENGINE, { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] }),
  ]);
  const refused = [{ name: pkg.name, version: pkg.version, engines: [ENGINE], code: "PROVIDER_LOAD_FAILED" }];
  const CATALOGS = {
    served: () => composeServerCatalog([pkg], [], register),
    "not loaded": () => composeServerCatalog([], refused, register, [pkg]),
    unknown: () => composeServerCatalog([], refused, register),
  };
  type Known = keyof typeof CATALOGS;
  type Stored = DatabaseConnection & Record<string, unknown>;

  const under = <T>(known: Known, run: () => T): T => {
    installServerCatalog(CATALOGS[known]());
    try {
      return run();
    } finally {
      forgetServerCatalog();
    }
  };
  const typed = (overrides: Record<string, unknown> = {}): Stored =>
    ({
      id: "s1",
      name: "Store",
      type: ENGINE,
      host: "store.internal",
      plannedRoute: "route-a",
      ungrantedRoute: randomUUID(),
      tenantToken: randomUUID(),
      password: randomUUID(),
      ...overrides,
    }) as unknown as Stored;
  const SECRETS = ["ungrantedRoute", "tenantToken", "password"];
  const save = (known: Known, connection: Stored, stored: unknown) =>
    under(known, () => encryptConnections(OWNER, [connection], "v1-retired", storedFieldClasses, stored));
  const open = (known: Known, connections: DatabaseConnection[]) =>
    under(known, () => decryptConnections(OWNER, connections, "v1-retired", storedFieldClasses));

  for (const known of ["served", "not loaded"] as const) {
    test(`${known}: a new secret is sealed, a sealed one is kept and a changed one is sealed again`, () => {
      const connection = typed();
      const added = save(known, connection, null);
      const [stored] = added.connections as [Stored];

      expect(added.refused).toEqual([]);
      expect(stored.plannedRoute).toBe("route-a");
      for (const field of SECRETS) expect(isVersionTwoEnvelope(String(stored[field]))).toBe(true);
      expect(open(known, [stored])).toEqual({ connections: [connection], omitted: [] });

      expect(save(known, stored, [stored])).toEqual({ connections: [stored], refused: [], detail: "" });

      const edited = typed({ tenantToken: randomUUID() });
      const changed = save(known, edited, [stored]);
      expect(changed.refused).toEqual([]);
      for (const field of SECRETS) {
        expect(isVersionTwoEnvelope(String((changed.connections[0] as Stored)[field]))).toBe(true);
      }
      expect(open(known, changed.connections).connections).toEqual([edited]);
    });
  }

  test("unknown: a new secret is refused, a sealed one is kept and a changed one leaves the stored version", () => {
    expect(save("unknown", typed(), null)).toMatchObject({
      connections: [],
      refused: [{ id: "s1", reason: "engine-unserved", stored: false }],
    });

    const [stored] = save("served", typed(), null).connections as [Stored];
    expect(save("unknown", stored, [stored])).toEqual({ connections: [stored], refused: [], detail: "" });
    expect(save("unknown", { ...stored, tenantToken: randomUUID() }, [stored])).toMatchObject({
      connections: [stored],
      refused: [{ id: "s1", reason: "engine-unserved", stored: true }],
    });
  });

  test("a connection sealed while its package was not loaded opens once the engine is served, and the other way round", () => {
    for (const [from, to] of [
      ["not loaded", "served"],
      ["served", "not loaded"],
    ] as const) {
      const connection = typed();
      expect(open(to, save(from, connection, null).connections)).toEqual({ connections: [connection], omitted: [] });
    }
  });
});

describe("a stored connection of an engine that is not served keeps what the store has", () => {
  const ENGINE = "acmevault";
  type Stored = DatabaseConnection & Record<string, unknown>;
  type Catalog = ReturnType<typeof composeServerCatalog>;
  /** How one version of the package stores a field; `ungranted` is declared readable and granted nothing, so sealed. */
  type Kept = "secret" | "public" | "identity" | "ungranted";

  /** The catalogs of one version of the package: served, and on the server but not loaded. */
  const version = (fields: Record<string, Kept>): { served: Catalog; away: Catalog } => {
    const declared = Object.entries(fields);
    const pkg = admittedFor(
      "acme-vault",
      admittedManifest(
        ENGINE,
        withDeclaredFields(
          declared.map(([name, kept]) => ({
            name,
            class: kept === "ungranted" ? "public" : kept,
            cacheKey: kept === "secret",
          })),
        ),
      ),
    );
    const granted = declared.flatMap(([field, kept]) =>
      kept === "public" || kept === "identity" ? [{ field, class: kept }] : [],
    );
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, ENGINE, { connectionFieldClasses: granted }),
    ]);
    const refused = [{ name: pkg.name, version: pkg.version, engines: [ENGINE], code: "PROVIDER_LOAD_FAILED" }];
    return {
      served: composeServerCatalog([pkg], [], register),
      away: composeServerCatalog([], refused, register, [pkg]),
    };
  };
  const under = <T>(catalog: Catalog, run: () => T): T => {
    installServerCatalog(catalog);
    try {
      return run();
    } finally {
      forgetServerCatalog();
    }
  };
  type State = Parameters<typeof decryptConnections>[2];
  const save = (catalog: Catalog, list: unknown[], stored: unknown, state: State = "v1-retired") =>
    under(catalog, () => encryptConnections(OWNER, list as DatabaseConnection[], state, storedFieldClasses, stored));
  const open = (catalog: Catalog, list: unknown[], state: State = "v1-retired") =>
    under(catalog, () => decryptConnections(OWNER, list as DatabaseConnection[], state, storedFieldClasses));
  const move = (catalog: Catalog, list: unknown[], omitUnreadable: boolean, state: State = "v1-retired") =>
    under(catalog, () =>
      rebindConnections(OWNER, "bob", list as DatabaseConnection[], state, storedFieldClasses, omitUnreadable),
    );

  const V1 = version({ region: "public", route: "identity", token: "secret" });
  /** Versions that store the same record otherwise, each by what it says of one field. */
  const OTHERS = {
    "a field that was readable is secret": version({ region: "secret", route: "identity", token: "secret" }),
    "a field that was readable is not granted": version({ region: "ungranted", route: "identity", token: "secret" }),
    "a field that was readable is not declared": version({ route: "identity", token: "secret" }),
    "a field is bound into the sealed values": version({ region: "identity", route: "identity", token: "secret" }),
    "a field is no longer bound into the sealed values": version({
      region: "public",
      route: "public",
      token: "secret",
    }),
    "a field that was sealed is readable": version({ region: "public", route: "identity", token: "public" }),
  };

  const vault = (overrides: Record<string, unknown> = {}): Stored =>
    ({
      id: "v1",
      name: "Vault",
      type: ENGINE,
      host: "vault.internal",
      region: "eu-1",
      route: "route-a",
      token: randomUUID(),
      password: randomUUID(),
      ...overrides,
    }) as unknown as Stored;
  const orders = (overrides: Record<string, unknown> = {}): Stored =>
    ({
      id: "p1",
      name: "Orders",
      type: "postgres",
      host: "db.internal",
      password: randomUUID(),
      ...overrides,
    }) as unknown as Stored;
  const bytes = (value: unknown) => JSON.stringify(value);
  const away = (...fields: string[]) => fields.map((path) => ({ id: "v1", path, reason: "engine-unserved" }));
  const OPAQUE = away("region", "route", "token") as never;

  for (const [what, other] of Object.entries(OTHERS)) {
    test(`${what} in the version not loaded: it is read as stored, the save of another connection leaves it, and it opens when its version is served`, () => {
      const [typedVault, typedOrders] = [vault(), orders()];
      const stored = save(V1.served, [typedVault, typedOrders], null).connections;

      const read = open(other.away, stored);
      expect(read.omitted).toEqual(OPAQUE);
      expect(bytes(read.connections[0])).toBe(bytes(stored[0]));

      const renamed = { ...(read.connections[1] as Stored), name: "Orders 2" };
      const written = save(other.away, [read.connections[0], renamed], stored);
      expect(written.refused).toEqual([]);
      expect(bytes(written.connections[0])).toBe(bytes(stored[0]));
      expect(open(V1.served, written.connections)).toEqual({
        connections: [typedVault, { ...typedOrders, name: "Orders 2" }],
        omitted: [],
      });
    });

    test(`${what} in the version not loaded: a page open since its version was served is refused this connection alone`, () => {
      const [typedVault, typedOrders] = [vault(), orders()];
      const stored = save(V1.served, [typedVault, typedOrders], null).connections;

      const written = save(other.away, [typedVault, { ...typedOrders, name: "Orders 2" }], stored);

      expect(written.refused).toMatchObject([{ id: "v1", reason: "engine-unserved", stored: true }]);
      expect(bytes(written.connections[0])).toBe(bytes(stored[0]));
      expect(open(V1.served, written.connections)).toEqual({
        connections: [typedVault, { ...typedOrders, name: "Orders 2" }],
        omitted: [],
      });
    });
  }

  test("a served engine reads and saves each of these records under its own classes, whatever stored it", () => {
    const reasons = Object.entries(OTHERS).map(([what, other]) => {
      const typedVault = vault();
      const stored = save(V1.served, [typedVault], null).connections;
      const read = open(other.served, stored);
      const written = save(other.served, [typedVault], stored);
      expect(written.refused).toEqual([]);
      expect(open(other.served, written.connections)).toEqual({ connections: [typedVault], omitted: [] });
      return [what, read.omitted.map(({ path, reason }) => `${path} ${reason}`)];
    });
    expect(Object.fromEntries(reasons)).toEqual({
      "a field that was readable is secret": ["region mixed"],
      "a field that was readable is not granted": ["region mixed"],
      "a field that was readable is not declared": ["region mixed"],
      "a field is bound into the sealed values": ["password unopenable", "token unopenable"],
      "a field is no longer bound into the sealed values": ["password unopenable", "token unopenable"],
      "a field that was sealed is readable": [],
    });
  });

  test("a page open since the engine was served saves its connection when the same version is no longer loaded", () => {
    const typedVault = vault();
    const stored = save(V1.served, [typedVault], null).connections;
    const edited = { ...typedVault, token: randomUUID() };

    const written = save(V1.away, [edited], stored);

    expect(written.refused).toEqual([]);
    for (const field of ["token", "password"]) {
      expect(isVersionTwoEnvelope(String((written.connections[0] as Stored)[field]))).toBe(true);
    }
    expect(open(V1.served, written.connections)).toEqual({ connections: [edited], omitted: [] });
  });

  test("a version 1 or unsealed value is kept as stored, and none typed over it is stored, until the engine is served", () => {
    for (const keep of [sealVersionOne, (value: string) => value]) {
      const typedVault = vault({ password: undefined });
      const stored = [{ ...typedVault, token: keep(typedVault.token as string) }];

      const read = open(V1.away, stored, "v1-accepted");
      expect(read.omitted).toEqual(OPAQUE);
      expect(bytes(read.connections)).toBe(bytes(stored));
      expect(save(V1.away, read.connections, stored, "v1-accepted")).toMatchObject({
        connections: stored,
        refused: [],
      });
      expect(save(V1.away, [{ ...typedVault, token: randomUUID() }], stored, "v1-accepted")).toMatchObject({
        connections: stored,
        refused: [{ id: "v1", reason: "engine-unserved", stored: true }],
      });
      expect(open(V1.served, stored, "v1-accepted").connections).toEqual([typedVault]);
    }
  });

  test("while the store accepts unsealed secrets, one with text of its engine's own and no sealed value is kept as stored", () => {
    // The version that is served keeps the region secret, and the release that stored it did not seal it.
    const keepsItSecret = OTHERS["a field that was readable is secret"];
    const [typedVault] = JSON.parse(bytes([vault({ route: undefined, token: undefined, password: undefined })]));
    const stored = [typedVault];
    const withPassword = { ...typedVault, password: randomUUID() };

    const read = open(V1.away, stored, "v1-accepted");
    expect(read).toEqual({ connections: stored, omitted: away("region") as never });
    expect(save(V1.away, read.connections, stored, "v1-accepted")).toMatchObject({ connections: stored, refused: [] });
    expect(save(V1.away, [withPassword], stored, "v1-accepted")).toMatchObject({
      connections: stored,
      refused: [{ id: "v1", reason: "engine-unserved", stored: true }],
    });
    for (const omitUnreadable of [false, true]) {
      expect(move(V1.away, stored, omitUnreadable, "v1-accepted")).toMatchObject({ kind: "refused" });
    }
    expect(under(V1.away, () => resealConnections(OWNER, stored, storedFieldClasses))).toMatchObject({
      connections: stored,
      resealed: 0,
      unserved: [{ id: "v1", type: ENGINE, path: "region", shape: "unclassified-text" }],
    });
    expect(open(keepsItSecret.served, stored, "v1-accepted")).toEqual({ connections: stored, omitted: [] });

    // Nothing but text can be such a secret, and a store that accepts no unsealed secret holds none.
    for (const [region, state] of [
      [5671, "v1-accepted"],
      ["", "v1-accepted"],
      ["eu-1", "v1-retired"],
    ] as const) {
      const written = save(V1.away, [{ ...withPassword, region }], [{ ...typedVault, region }], state);
      expect(written.refused).toEqual([]);
      expect(open(V1.served, written.connections)).toEqual({ connections: [{ ...withPassword, region }], omitted: [] });
    }
  });

  test("a readable field holding a sealed value of either version is kept as stored, and its opened value is not stored readable", () => {
    const other = OTHERS["a field that was sealed is readable"];
    const typedVault = vault({ password: undefined });
    const sealed = save(V1.served, [typedVault], null).connections as Stored[];
    for (const stored of [sealed, [{ ...typedVault, token: sealVersionOne(typedVault.token as string) }]]) {
      const read = open(other.away, stored, "v1-accepted");
      expect(read.omitted).toEqual(OPAQUE);
      const written = save(other.away, [typedVault], stored, "v1-accepted");
      expect(written.refused).toMatchObject([{ id: "v1", reason: "engine-unserved", stored: true }]);
      expect(bytes(written.connections)).toBe(bytes(stored));
    }
  });

  test("a value that is not text where the version not loaded keeps a secret is kept as stored", () => {
    const typedVault = vault({ region: 5671 });
    const stored = save(V1.served, [typedVault], null).connections;
    const other = OTHERS["a field that was readable is secret"];

    const read = open(other.away, stored);
    expect(read.omitted).toEqual(OPAQUE);
    expect(save(other.away, read.connections, stored)).toMatchObject({ connections: stored, refused: [] });
    expect(open(V1.served, stored).connections).toEqual([typedVault]);
  });

  test("a field nested deeper than a sealed value can be bound to is kept as stored", () => {
    let route: unknown = "route-a";
    for (let level = 0; level < 40; level++) route = { inner: route };
    const stored = [vault({ route, token: sealVersionOne(randomUUID()), password: undefined })];

    const read = open(V1.away, stored, "v1-accepted");

    expect(read.omitted).toEqual(OPAQUE);
    expect(bytes(read.connections)).toBe(bytes(stored));
    expect(save(V1.away, read.connections, stored, "v1-accepted")).toMatchObject({ connections: stored, refused: [] });
  });

  test("after the key was changed it is handed back as stored, kept by a save, and opens under its own key", () => {
    const typedVault = vault();
    const stored = save(V1.served, [typedVault], null).connections;
    const own = process.env.JWT_SECRET;
    process.env.JWT_SECRET = `${randomUUID()}${randomUUID()}`;
    resetStorageEncryptionKey();

    const read = open(V1.away, stored);
    expect(read.omitted).toEqual(OPAQUE);
    const written = save(V1.away, read.connections, stored);
    expect(written.refused).toEqual([]);
    expect(bytes(written.connections)).toBe(bytes(stored));

    process.env.JWT_SECRET = own;
    resetStorageEncryptionKey();
    expect(open(V1.served, written.connections)).toEqual({ connections: [typedVault], omitted: [] });
  });

  test("a connection whose type an edit changes to an engine not loaded, and back, is sealed each time and opens", () => {
    const before = orders({ id: "v1" });
    // What another engine's record holds says nothing of how this one stores its fields.
    const stored = [{ ...before, password: sealVersionOne(before.password as string) }];
    const retyped = vault();

    const to = save(V1.away, [retyped], stored, "v1-accepted");
    expect(to.refused).toEqual([]);
    expect(open(V1.served, to.connections)).toEqual({ connections: [retyped], omitted: [] });

    const back = save(V1.away, [before], to.connections);
    expect(back.refused).toEqual([]);
    expect(open(V1.away, back.connections)).toEqual({ connections: [before], omitted: [] });
  });

  test("a sealed value handed back while the package was away is sealed for the record as edited once the classes explain it", () => {
    const typedVault = vault();
    const stored = save(V1.served, [typedVault], null).connections as Stored[];

    const written = save(V1.away, [{ ...(stored[0] as Stored), host: "replica.internal" }], stored);

    expect(written.refused).toEqual([]);
    expect(open(V1.served, written.connections)).toEqual({
      connections: [{ ...typedVault, host: "replica.internal" }],
      omitted: [],
    });
    // Another version's classes do not open it for an edit either, here to a type whose fields core classifies.
    const other = OTHERS["a field that was sealed is readable"];
    const retyped = orders({ id: "v1", password: (stored[0] as Stored).password });
    expect(save(other.away, [retyped], stored).connections).toEqual([retyped]);
  });

  test("a connection with core's fields alone is read and saved as one whose package is missing", () => {
    const missing = composeServerCatalog(
      [],
      [{ name: "acme-vault", version: "1.0.0", engines: [ENGINE], code: "PROVIDER_LOAD_FAILED" }],
      STUDIO_GRANT_REGISTER,
    );
    const typedVault = vault({ region: undefined, route: undefined, token: undefined });
    const plain = JSON.parse(bytes(typedVault)) as Stored;
    const sealed = save(V1.served, [plain], null).connections;
    const foreign = sealVersionOne(randomUUID()).replace(/.$/, (last) => (last === "A" ? "B" : "A"));
    for (const catalog of [V1.away, ...Object.values(OTHERS).map((other) => other.away)]) {
      for (const stored of [
        sealed,
        [{ ...plain, password: sealVersionOne(plain.password as string) }],
        [plain],
        [{ ...plain, password: 7 }],
        [{ ...plain, password: foreign }],
      ]) {
        for (const state of ["v1-accepted", "v1-retired"] as const) {
          expect(open(catalog, stored, state)).toEqual(open(missing, stored, state));
          const written = save(catalog, [plain], stored, state);
          expect(written.refused).toEqual([]);
          expect(open(missing, written.connections, state)).toEqual({ connections: [plain], omitted: [] });
        }
      }
    }
  });

  test("a list moves to another owner when the classes explain it, and is refused by name when they do not", () => {
    const [typedVault, typedOrders] = [vault(), orders()];
    const stored = save(V1.served, [typedVault, typedOrders], null).connections;

    for (const omitUnreadable of [false, true]) {
      const moved = move(V1.away, stored, omitUnreadable);
      if (moved.kind !== "rebound") throw new Error("the list did not move");
      expect(moved.omitted).toEqual([]);
      const read = under(V1.served, () =>
        decryptConnections("bob", moved.connections, "v1-retired", storedFieldClasses),
      );
      expect(read).toEqual({ connections: [typedVault, typedOrders], omitted: [] });

      for (const other of Object.values(OTHERS)) {
        expect(move(other.away, stored, omitUnreadable)).toEqual({ kind: "refused", unbindable: [], omitted: OPAQUE });
      }
    }
  });

  test("two stored connections with one id, one of them stored otherwise, are both kept", () => {
    const stored = save(V1.served, [vault()], null).connections as Stored[];
    const twice = [stored[0] as Stored, { ...(stored[0] as Stored), token: sealVersionOne(randomUUID()) }];

    const read = open(V1.away, twice, "v1-accepted");
    expect(bytes(read.connections)).toBe(bytes(twice));
    expect(save(V1.away, read.connections, twice, "v1-accepted")).toMatchObject({ connections: twice, refused: [] });
    expect(save(V1.away, [vault()], twice, "v1-accepted")).toMatchObject({
      connections: twice,
      refused: [{ id: "v1", reason: "engine-unserved", stored: true }],
    });
  });

  test("a list whose connections share one id is gone through once, by a read, a save, a move and a re-seal", () => {
    const [sealed] = save(V1.served, [vault()], null).connections as [Stored];
    type Field = "token" | "region";
    /** How often `run` reads `field` of a stored list of `length` connections with one id, each holding its `values`. */
    const looks = (length: number, field: Field, values: readonly unknown[], run: (stored: Stored[]) => unknown) => {
      let count = 0;
      const look = (value: unknown) => {
        count += 1;
        return value;
      };
      run(
        Array.from(
          { length },
          (_, index) =>
            Object.defineProperty({ ...sealed }, field, {
              enumerable: true,
              get: () => look(values[index % values.length]),
            }) as Stored,
        ),
      );
      return count;
    };
    const handedBack = (length: number, field: Field, values: readonly unknown[]) =>
      Array.from({ length }, (_, index) => ({
        ...sealed,
        host: "replica.internal",
        [field]: values[index % values.length],
      }));
    const own = [sealed.token];
    // A well-formed value that opens for none of them.
    const foreign = [(save(V1.served, [vault({ id: "v2" })], null).connections[0] as Stored).token];
    const each = Array.from({ length: 40 }, () => (save(V1.served, [vault()], null).connections[0] as Stored).token);
    const texts = Array.from({ length: 40 }, () => randomUUID());
    const runs: [string, Field, unknown[], (stored: Stored[]) => unknown][] = [
      ["read", "token", own, (stored) => open(V1.away, stored)],
      [
        "save of opened values",
        "token",
        own,
        (stored) =>
          save(
            V1.away,
            stored.map(() => vault()),
            stored,
          ),
      ],
      [
        "save of sealed values",
        "token",
        own,
        (stored) => save(V1.away, handedBack(stored.length, "token", own), stored),
      ],
      [
        "save of another sealed value each",
        "token",
        each,
        (stored) => save(V1.away, handedBack(stored.length, "token", each), stored),
      ],
      [
        "save, engine served",
        "token",
        foreign,
        (stored) => save(V1.served, handedBack(stored.length, "token", foreign), stored),
      ],
      [
        "save of another text each, kept as stored",
        "region",
        texts,
        (stored) =>
          save(OTHERS["a field that was sealed is readable"].away, handedBack(stored.length, "region", texts), stored),
      ],
      ["move", "token", own, (stored) => move(V1.away, stored, false)],
      ["re-seal", "token", own, (stored) => under(V1.away, () => resealConnections(OWNER, stored, storedFieldClasses))],
    ];
    for (const [what, field, values, run] of runs) {
      const [some, twice] = [looks(20, field, values, run), looks(40, field, values, run)];
      expect([what, some > 0, twice <= 2 * some]).toEqual([what, true, true]);
    }
  });

  test("a stored connection is opened once, however many of its sealed values are handed back for another host", () => {
    const looks = (length: number): number => {
      const fields = Object.fromEntries(Array.from({ length }, (_, index) => [`field${index}`, randomUUID()]));
      const typedVault = vault(fields);
      const [sealed] = save(V1.served, [typedVault], null).connections as [Stored];
      let count = 0;
      const look = () => {
        count += 1;
        return sealed.token;
      };
      const stored = [Object.defineProperty({ ...sealed }, "token", { enumerable: true, get: look })];
      const written = save(V1.away, [{ ...sealed, host: "replica.internal" }], stored);
      expect(written.refused).toEqual([]);
      expect(open(V1.served, written.connections).connections).toEqual([{ ...typedVault, host: "replica.internal" }]);
      return count;
    };
    expect(looks(20)).toBe(looks(5));
  });

  test("what the store holds for one connection settles nothing for another with its id or its value", () => {
    const answers = (type: unknown) =>
      type === "acmeone" || type === "acmetwo"
        ? { classes: [{ field: "token", class: "secret" as const }], served: false }
        : { classes: [], served: true };
    const seal = (list: unknown[], stored: unknown) =>
      encryptConnections(OWNER, list as DatabaseConnection[], "v1-accepted", answers, stored).connections as Stored[];
    const read = (list: unknown[]) =>
      decryptConnections(OWNER, list as DatabaseConnection[], "v1-accepted", answers).connections as Stored[];

    // One id under two engines that are not loaded, and only one of them as its package stores it.
    const typed = { id: "x", name: "One", type: "acmeone", host: "one.internal", token: randomUUID() };
    const [explained] = seal([typed], null);
    const older = { ...typed, name: "Two", type: "acmetwo", token: sealVersionOne(typed.token) };
    expect(read([explained, older])).toEqual([typed, older] as unknown as Stored[]);
    expect(read([older, explained])).toEqual([older, typed] as unknown as Stored[]);

    // One sealed value copied to another connection, and to another field of its own, where it opens for neither.
    const [own] = seal([orders()], null);
    const copied = { ...own, id: "p2", connectionString: undefined };
    const both = { ...own, connectionString: own?.password };
    const moved = (record: object) => ({ ...record, host: "replica.internal" });
    for (const stored of [
      [both, copied],
      [copied, both],
    ]) {
      const written = seal(stored.map(moved), stored);
      const byId = new Map(written.map((record) => [record.id, record]));
      expect(byId.get("p2")?.password).toBe(own?.password as string);
      expect(byId.get("p1")?.connectionString).toBe(own?.password as string);
      expect(read(written).find(({ id }) => id === "p1")?.password).toBe(read([own])[0]?.password as string);
    }
  });

  test("text at a root key spelled as a nested secret is held by that key alone", () => {
    const missing = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
    const stray = vault({ region: undefined, token: undefined, password: undefined, "ssl.clientKey": "stray" });
    const stored = [{ ...stray, ssl: { mode: "require", clientKey: sealVersionOne(randomUUID()) } }];

    expect(save(missing, stored, stored, "v1-accepted")).toMatchObject({ connections: stored, refused: [] });
    const copied = { ...stored[0], "ssl.clientKey": stored[0]?.ssl.clientKey };
    expect(save(missing, [copied], stored, "v1-accepted")).toMatchObject({
      connections: stored,
      refused: [{ id: "v1", reason: "engine-unserved", stored: true }],
    });
  });

  test("two stored connections with one id and another value each keep their own when both are handed back edited", () => {
    const typed = [vault(), vault()];
    const stored = typed.flatMap((record) => save(V1.served, [record], null).connections as Stored[]);
    const edited = (records: Stored[]) => records.map((record) => ({ ...record, host: "replica.internal" }));

    const written = save(V1.away, edited(stored), stored);

    expect(written.refused).toEqual([]);
    expect(open(V1.served, written.connections)).toEqual({ connections: edited(typed), omitted: [] });
  });

  test("a connection whose id is not text is read as stored, kept by a save and a re-seal, and takes no typed value", () => {
    const typedVault = vault({ id: 7, region: undefined, route: undefined });
    const stored = JSON.parse(bytes(save(V1.served, [typedVault], null).connections)) as Stored[];

    const read = open(V1.away, stored);
    expect(read.omitted as unknown).toEqual([{ id: 7, path: "token", reason: "engine-unserved" }]);
    expect(bytes(read.connections)).toBe(bytes(stored));
    expect(save(V1.away, read.connections, stored)).toMatchObject({ connections: stored, refused: [] });
    // No stored record can be told to be this one, so the whole write is refused and the store keeps what it has.
    expect(() => save(V1.away, [typedVault], stored)).toThrow(ConnectionWriteRefused);
    const readable = JSON.parse(bytes(save(V1.served, [vault({ id: 7 })], null).connections)) as Stored[];
    expect(() => save(V1.away, readable, readable)).toThrow(ConnectionWriteRefused);

    const resealed = under(V1.away, () => resealConnections(OWNER, stored, storedFieldClasses));
    expect(resealed as unknown).toMatchObject({ kept: 0, resealed: 0, refused: [{ id: 7, path: "token" }] });
    expect(bytes(resealed.connections)).toBe(bytes(stored));
  });
});

describe("encryptConnections refuses one connection and seals the others", () => {
  type Stored = DatabaseConnection & Record<string, unknown>;
  const seal = (connections: unknown[], stored: unknown = null) =>
    encryptConnections(OWNER, connections as DatabaseConnection[], "v1-accepted", storedFieldClasses, stored);
  /** A connection of an engine this server does not serve, with a field core does not classify and a typed password. */
  const away = (overrides: Record<string, unknown> = {}) => ({
    id: "a1",
    name: "Archive",
    type: "acmeaway",
    region: "eu-1",
    password: "CANARY-AWAY-PASSWORD",
    ...overrides,
  });
  /** The same connection as an earlier write stored it. */
  const awayStored = () => away({ password: `v2:${randomUUID()}` }) as unknown as Stored;
  let deep: unknown = "CANARY-DEEP-HOST";
  for (let level = 0; level < 100; level++) deep = { inner: deep };

  test("seals the served connection and answers the other one, which the store does not hold, by its id", () => {
    const { connections, refused, detail } = seal([fullConnection(), away()]);

    expect(connections.map(({ id }) => id)).toEqual(["c1"]);
    expect(connections[0]?.password).toStartWith(`${ENVELOPE_VERSION}:`);
    expect(refused).toEqual([
      {
        id: "a1",
        reason: "engine-unserved",
        stored: false,
        message:
          '"Archive" was not stored on the server: this server does not serve its engine acmeaway. It stays in this browser and is sent again each time Studio opens, so it is stored once the server serves that engine.',
      },
    ]);
    expect(detail).toBe(
      "connections[1] cannot be stored: its engine acmeaway is not served here, so its fields cannot be bound, and password holds a value that is neither sealed nor the value the store holds there.",
    );
  });

  test("keeps the stored version of a refused connection, unchanged, where the refused one stood", () => {
    const stored = awayStored();
    const { connections, refused } = seal(
      [away({ region: "us-1" }), fullConnection()],
      [fullConnection(), stored, { ...stored, id: "deleted" }],
    );

    expect(connections.map(({ id }) => id)).toEqual(["a1", "c1"]);
    expect(connections[0]).toEqual(stored);
    expect(refused).toEqual([
      {
        id: "a1",
        reason: "engine-unserved",
        stored: true,
        message:
          '"Archive" was not changed on the server: this server does not serve its engine acmeaway. The server keeps the version it has, and this browser takes that one when the page is loaded again.',
      },
    ]);
  });

  test("names the fields of a connection whose saved values cannot be used, by reason, with and without a stored version", () => {
    const sealed = () => sealVersionOne(randomUUID());
    const stored = seal([fullConnection()]).connections;
    const cases = [
      { change: { password: [1] }, reason: "not-text", paths: "password" },
      {
        change: { password: true, sshTunnel: { ...fullConnection().sshTunnel, password: { a: 1 } } },
        reason: "not-text",
        paths: "password, sshTunnel.password",
      },
      { change: { host: deep }, reason: "unbindable", paths: "host" },
      { change: { ssl: { caCert: deep }, user: deep }, reason: "unbindable", paths: "user, ssl" },
      { change: { password: sealed() }, reason: "sealed-value", paths: "password" },
      {
        change: { password: sealed(), connectionString: sealed() },
        reason: "sealed-value",
        paths: "password, connectionString",
      },
    ];
    for (const { change, reason, paths } of cases) {
      const record = { ...fullConnection(), ...change };
      expect(seal([record]).refused as unknown).toEqual([
        {
          id: "c1",
          reason,
          stored: false,
          message: `"Prod" was not stored on the server: its saved values cannot be used (${paths}). Edit the connection and enter them again.`,
        },
      ]);
      const over = seal([record], stored);
      expect(over.connections).toEqual(stored);
      expect(over.refused as unknown).toEqual([
        {
          id: "c1",
          reason,
          stored: true,
          message: `"Prod" was not changed on the server: its saved values cannot be used (${paths}). The server keeps the version it has. Edit the connection and enter them again, or load the page again to take the server's version.`,
        },
      ]);
    }
  });

  test("names a connection on one line, cut to 60 characters, and one without a name or a readable type", () => {
    const start = (overrides: Record<string, unknown>) =>
      seal([away(overrides)]).refused[0]?.message.split(". It stays")[0];
    const unserved = "was not stored on the server: this server does not serve its engine";

    expect(start({ name: "n".repeat(60) })).toBe(`"${"n".repeat(60)}" ${unserved} acmeaway`);
    expect(start({ name: "n".repeat(61) })).toBe(`"${"n".repeat(57)}..." ${unserved} acmeaway`);
    expect(start({ name: "Two\nlines" })).toBe(`"Two\\nlines" ${unserved} acmeaway`);
    for (const name of [undefined, null, 7, "", "  "]) {
      expect(start({ name })).toBe(`A connection with no name ${unserved} acmeaway`);
    }
    expect(start({ type: `a\n${"t".repeat(60)}` })).toBe(`"Archive" ${unserved} a\\n${"t".repeat(55)}...`);
    for (const type of [undefined, 7, " "]) {
      expect(start({ type })).toBe('"Archive" was not stored on the server: this server does not know its engine');
    }
  });

  test("names a field on one line, in reading order and cut to 60 characters", () => {
    const sealed = () => sealVersionOne(randomUUID());
    const record = { ...fullConnection(), password: sealed(), [`x\n\u202e${"k".repeat(3000)}`]: sealed() };
    const served = () => ({ classes: [], served: true });

    const { refused, detail } = encryptConnections(OWNER, [record], "v1-accepted", served, null);

    const fields = `password, x\\n\\u202e${"k".repeat(54)}...`;
    expect(refused[0]?.message).toBe(
      `"Prod" was not stored on the server: its saved values cannot be used (${fields}). Edit the connection and enter them again.`,
    );
    expect(detail).toStartWith(`connections[0] cannot be stored: ${fields} hold sealed values`);
    // The other technical sentences that name fields.
    const field = `x\n${"k".repeat(3000)}`;
    const shown = `x\\n${"k".repeat(55)}...`;
    expect(
      encryptConnections(OWNER, [{ ...fullConnection(), [field]: sealed() }], "v1-accepted", served, null).detail,
    ).toStartWith(`connections[0] cannot be stored: ${shown} holds a sealed value`);
    const listed = () => ({ classes: [{ field, class: "secret" as const }], served: true });
    const notText = { ...fullConnection(), [field]: ["listed"] };
    expect(encryptConnections(OWNER, [notText], "v1-accepted", listed, null).detail).toBe(
      `connections[0] holds a value that is not text at ${shown}; a credential is text.`,
    );
    expect(seal([away({ password: undefined, region: undefined, [field]: "text" })]).detail).toContain(
      `cannot be known, and ${shown} holds text`,
    );
    for (const secrets of [{}, { password: undefined }]) {
      expect(seal([away({ type: field, ...secrets })]).detail).toContain(`its engine ${shown} is not served here`);
    }
  });

  test("refuses the whole list when no answer could name the connection or the store could not tell which to keep", () => {
    const sentence = (index: number) =>
      new ConnectionWriteRefused(
        `connections[${index}] cannot be stored: its engine acmeaway is not served here, so its fields cannot be bound, and password holds a value that is neither sealed nor the value the store holds there.`,
      );

    for (const id of [undefined, 7, "", "  "]) {
      expect(() => seal([fullConnection(), away({ id })])).toThrow(sentence(1));
    }
    expect(() => seal([away(), { ...fullConnection(), id: "a1" }])).toThrow(sentence(0));
    expect(() => seal([null, { ...fullConnection(), id: "a1" }, away()])).toThrow(sentence(2));
    // Two that can both be stored are.
    expect(seal([fullConnection(), fullConnection()]).connections).toHaveLength(2);
  });

  test("answers every refused connection of a list, and nothing for a list without one", () => {
    const { connections, refused, detail } = seal([away(), away({ id: "a2", password: undefined })]);

    expect(connections).toEqual([]);
    expect(refused.map(({ id }) => id)).toEqual(["a1", "a2"]);
    expect(detail).toBe(
      "connections[0] cannot be stored: its engine acmeaway is not served here, so its fields cannot be bound, and password holds a value that is neither sealed nor the value the store holds there. connections[1] cannot be stored: its engine acmeaway is not served here, so which of its fields are secret cannot be known, and region holds text that is neither sealed nor the value the store holds there.",
    );
    expect(seal([])).toEqual({ connections: [], refused: [], detail: "" });
  });

  test("the log's sentences are the first twenty, and how many more there are; the answer names every connection", () => {
    const list = (length: number) => seal(Array.from({ length }, (_, index) => away({ id: `a${index}` })));
    const sentences = (detail: string) => detail.match(/connections\[\d+\]/g);

    expect(sentences(list(20).detail)).toHaveLength(20);
    expect(list(20).detail).toEndWith("holds there.");
    const { refused, detail } = list(25);
    expect(refused).toHaveLength(25);
    expect(sentences(detail)?.at(-1)).toBe("connections[19]");
    expect(sentences(detail)).toHaveLength(20);
    expect(detail).toEndWith("holds there. and 5 more");
  });

  test("the id of a connection is read no more often in a longer list of refused ones", () => {
    const readsPerConnection = (length: number) => {
      let reads = 0;
      const list = Array.from({ length }, (_, index) =>
        Object.defineProperty(away(), "id", {
          enumerable: true,
          get: () => {
            reads++;
            return `a${index}`;
          },
        }),
      );
      expect(seal(list).refused).toHaveLength(length);
      return reads / length;
    };

    expect(readsPerConnection(200)).toBe(readsPerConnection(2));
  });

  test("no message and no detail holds a value of the connection but its name and type", () => {
    const older = sealVersionOne(randomUUID());
    const { refused, detail } = seal([
      away({ region: "CANARY-REGION" }),
      { ...fullConnection(), id: "b1", password: ["CANARY-LISTED"] },
      { ...fullConnection(), id: "b2", host: deep },
      { ...fullConnection(), id: "b3", password: older },
    ]);

    expect(refused.map(({ reason }) => reason)).toEqual(["engine-unserved", "not-text", "unbindable", "sealed-value"]);
    const text = JSON.stringify(refused) + detail;
    for (const value of ["CANARY", older, "db.internal", "eu-1", "app"]) expect(text).not.toContain(value);
  });
});
