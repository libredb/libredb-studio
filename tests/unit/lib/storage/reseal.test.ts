/**
 * `resealStore`, the operator re-seal (docs/STORAGE.md, "Re-sealing the store"), over the in-memory store that keeps
 * rows as a real provider does. The provider's own transaction and backup are tested with each provider.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { decryptConnections, encryptConnections } from "@/lib/storage/connection-secrets";
import {
  openSecret,
  resetStorageEncryptionKey,
  sealSecret,
  STORAGE_ENCRYPTION_KEY_MISSING_MESSAGE,
} from "@/lib/storage/encryption";
import { accountBinding, connectionBinding } from "@/lib/storage/envelope-binding";
import { ResealRefused, ResealRowUnwritable, resealBackupLabel, resealStore } from "@/lib/storage/reseal";
import type { StoredAccount } from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import { MemoryStorageProvider } from "../../../helpers/memory-storage-provider";
import { sealVersionOne } from "../../../helpers/storage-envelope-v1";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../../helpers/committed-package-catalog";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../../../helpers/package-catalog";
import { servingSingleEnginePackages } from "../../../helpers/single-engine-fields";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

const NOW = new Date("2026-11-22T05:30:00.123Z");
const snapshot: Record<string, string | undefined> = {};

beforeEach(() => {
  snapshot.JWT_SECRET = process.env.JWT_SECRET;
  snapshot.STORAGE_ENCRYPTION_KEY = process.env.STORAGE_ENCRYPTION_KEY;
  process.env.JWT_SECRET = randomBytes(32).toString("base64url");
  delete process.env.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();
});

afterEach(() => {
  for (const key of ["JWT_SECRET", "STORAGE_ENCRYPTION_KEY"] as const) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
  resetStorageEncryptionKey();
});

function connection(id: string, overrides: Record<string, unknown> = {}): DatabaseConnection {
  return {
    id,
    name: id,
    type: "postgres",
    host: `${id}.internal`,
    user: "app",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as unknown as DatabaseConnection;
}

function account(email: string, totpSecret: string | null, totpPending: string | null = null): StoredAccount {
  return {
    email,
    passwordHash: "scrypt$hash",
    role: "user",
    totpSecret,
    totpPending,
    disabled: false,
    sessionVersion: 1,
    createdAt: "t",
    updatedAt: "t",
  };
}

const rowOf = (store: MemoryStorageProvider, owner: string): DatabaseConnection[] =>
  JSON.parse(store.row(owner, "connections") ?? "null");

describe("control 3.1: resealStore", () => {
  test("re-seals every v1 and unsealed connection value of every row as v2 bound to its place", async () => {
    const store = new MemoryStorageProvider();
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    store.putRow("alice", "connections", JSON.stringify([connection("c1", { password: sealVersionOne(first) })]));
    store.putRow(
      "bob",
      "connections",
      JSON.stringify([connection("c2", { password: second, sshTunnel: { enabled: true, password: third } })]),
    );

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({ kind: "rewritten", resealed: 3, kept: 0, unopened: [], unread: [] });
    expect(store.marker).toBe("v2");
    expect(rowOf(store, "alice")[0].password).toStartWith("v2:");
    expect(rowOf(store, "bob")[0].sshTunnel?.password).toStartWith("v2:");
    expect(
      decryptConnections("alice", rowOf(store, "alice"), "v1-retired", storedFieldClasses).connections[0].password,
    ).toBe(first);
    const bob = decryptConnections("bob", rowOf(store, "bob"), "v1-retired", storedFieldClasses);
    expect([bob.connections[0].password, bob.connections[0].sshTunnel?.password]).toEqual([second, third]);
    expect(bob.omitted).toEqual([]);
  });

  test("re-seals every v1 and unsealed factor", async () => {
    const store = new MemoryStorageProvider();
    const [secret, pending] = [randomUUID(), randomUUID()];
    store.accounts.set("ada@example.com", account("ada@example.com", sealVersionOne(secret), pending));
    store.accounts.set("bob@example.com", account("bob@example.com", null));

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({ kind: "rewritten", resealed: 2, kept: 0 });
    const ada = store.accounts.get("ada@example.com")!;
    expect(openSecret(ada.totpSecret!, accountBinding("ada@example.com").field("totpSecret"))).toEqual({
      kind: "v2",
      value: secret,
    });
    expect(openSecret(ada.totpPending!, accountBinding("ada@example.com").field("totpPending"))).toEqual({
      kind: "v2",
      value: pending,
    });
    expect(store.accounts.get("bob@example.com")).toEqual(account("bob@example.com", null));
  });

  test("keeps a v2 value that opens, and leaves and names a malformed claim or a v2 value that does not, without blocking the run", async () => {
    const store = new MemoryStorageProvider();
    const record = connection("c1", { agentUser: "ro" });
    const bound = sealSecret(randomUUID(), connectionBinding("alice", record, null).field("password"));
    const elsewhere = sealSecret(randomUUID(), connectionBinding("bob", record, null).field("agentPassword"));
    store.putRow("alice", "connections", JSON.stringify([{ ...record, password: bound, agentPassword: elsewhere }]));
    const factor = sealSecret(randomUUID(), accountBinding("ada@example.com").field("totpSecret"));
    const broken = `v1:${randomUUID()}`;
    store.accounts.set("ada@example.com", account("ada@example.com", factor, broken));

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({
      kind: "rewritten",
      resealed: 0,
      kept: 2,
      unopened: ["alice c1 agentPassword", "ada@example.com totpPending"],
      unopenedVersionOne: [],
    });
    expect(rowOf(store, "alice")[0]).toMatchObject({ password: bound, agentPassword: elsewhere });
    expect(store.accounts.get("ada@example.com")).toMatchObject({ totpSecret: factor, totpPending: broken });
    expect(store.marker).toBe("v2");
  });

  test("leaves a record of an unserved engine whose text is all sealed as version 2 as it is and names it", async () => {
    const store = new MemoryStorageProvider();
    // A record of a package engine no catalog serves here, holding fields only its engine classifies and values a
    // server that served it sealed as version 2, or none: kept exactly as stored, never re-sealed under a guessed
    // binding, and nothing in it reads otherwise once version 1 is retired.
    const elsewhere = accountBinding("nobody@example.com").field("totpSecret");
    const unserved = connection("p1", {
      type: "acmeunserved",
      password: sealSecret(randomUUID(), elsewhere),
      agentPassword: `v1:${randomUUID()}`,
      connectionString: "",
      plannedPort: 7001,
      plannedFlag: true,
      plannedToken: sealSecret(randomUUID(), elsewhere),
      plannedNote: "",
    });
    const shipped = connection("c1", { password: randomUUID() });
    store.putRow("alice", "connections", JSON.stringify([unserved, shipped]));

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({
      kind: "rewritten",
      resealed: 1,
      refused: ["plannedPort", "plannedFlag", "plannedToken", "plannedNote"].map(
        (field) => `alice p1 ${field} (engine-unserved)`,
      ),
    });
    expect(store.marker).toBe("v2");
    expect(rowOf(store, "alice")[0]).toEqual(JSON.parse(JSON.stringify(unserved)));
    expect(String(rowOf(store, "alice")[1]?.password).startsWith("v2:")).toBe(true);
  });

  test("a version 1 value the key in use does not open refuses the run by name and leaves the store as it was", async () => {
    const store = new MemoryStorageProvider();
    const record = connection("c1");
    store.putRow("alice", "connections", JSON.stringify([{ ...record, password: sealVersionOne(randomUUID()) }]));
    store.putRow("bob", "connections", JSON.stringify([connection("c2", { password: randomUUID() })]));
    store.accounts.set("ada@example.com", account("ada@example.com", sealVersionOne(randomUUID())));
    const rows = new Map(store.rows);
    const accounts = structuredClone(store.accounts);
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();

    let refusal: unknown;
    try {
      await resealStore(store, NOW);
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(ResealRefused);
    expect(refusal).toMatchObject({ unopened: ["alice c1 password", "ada@example.com totpSecret"] });
    const message = (refusal as Error).message;
    expect(message).toContain(
      "2 version 1 value(s) do not open under the key in use: alice c1 password, ada@example.com totpSecret",
    );
    expect(message).toContain("the key in use is likely not the one that sealed them");
    expect(message).toContain("STORAGE_ENCRYPTION_RESEAL=leave-unopened");
    expect(store.rows).toEqual(rows);
    expect(store.accounts).toEqual(accounts);
    expect(store.marker).toBeUndefined();
  });

  test("leaves and names a row whose connections are not a JSON list", async () => {
    const store = new MemoryStorageProvider();
    const plain = randomUUID();
    store.putRow("alice", "connections", "{not json");
    store.putRow("bob", "connections", JSON.stringify({ id: "c1" }));
    store.putRow("carol", "connections", JSON.stringify([7, null, connection("c3", { password: plain })]));

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({
      kind: "rewritten",
      resealed: 1,
      unread: ["alice connections", "bob connections", "carol connections[0]", "carol connections[1]"],
    });
    expect(store.row("alice", "connections")).toBe("{not json");
    expect(store.row("bob", "connections")).toBe(JSON.stringify({ id: "c1" }));
    const carol = rowOf(store, "carol");
    expect(carol.slice(0, 2)).toEqual([7, null] as never);
    expect(decryptConnections("carol", [carol[2]], "v1-retired", storedFieldClasses).connections[0].password).toBe(
      plain,
    );
  });

  test("a row with nothing to re-seal is not written", async () => {
    const store = new MemoryStorageProvider();
    const text = JSON.stringify([connection("c1")]);
    store.putRow("alice", "connections", ` ${text}`);

    await resealStore(store, NOW);

    expect(store.row("alice", "connections")).toBe(` ${text}`);
  });

  test("reports where the backup was written", async () => {
    const store = new MemoryStorageProvider();

    const report = await resealStore(store, NOW);

    expect(report).toEqual({
      kind: "rewritten",
      backup: "memory:pre-reseal-20261122T053000Z",
      resealed: 0,
      kept: 0,
      unopened: [],
      unopenedVersionOne: [],
      refused: [],
      unread: [],
    });
    expect(store.backups.map(({ label }) => label)).toEqual(["pre-reseal-20261122T053000Z"]);
  });

  test("a store that retired v1 already is left untouched with no backup", async () => {
    const store = new MemoryStorageProvider();
    store.marker = "v2";
    store.putRow("alice", "connections", JSON.stringify([connection("c1", { password: randomUUID() })]));
    const before = store.row("alice", "connections");

    expect(await resealStore(store, NOW)).toEqual({ kind: "already-retired" });
    expect(store.row("alice", "connections")).toBe(before);
    expect(store.backups).toEqual([]);
  });

  test("a store re-sealed without usable key material is refused by name before anything is read, written or backed up", async () => {
    const store = new MemoryStorageProvider();
    // Only version 1 values, which a missing key could otherwise take for unopenable and retire unopened.
    store.putRow(
      "alice",
      "connections",
      JSON.stringify([connection("c1", { password: sealVersionOne(randomUUID()) })]),
    );
    store.accounts.set("ada@example.com", account("ada@example.com", sealVersionOne(randomUUID())));
    const before = store.row("alice", "connections");
    const nodeEnv = process.env.NODE_ENV;
    delete process.env.JWT_SECRET;
    (process.env as Record<string, string>).NODE_ENV = "production";
    resetStorageEncryptionKey();
    try {
      await expect(resealStore(store, NOW)).rejects.toThrow(STORAGE_ENCRYPTION_KEY_MISSING_MESSAGE);
    } finally {
      if (nodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
      else (process.env as Record<string, string>).NODE_ENV = nodeEnv;
    }

    expect(store.row("alice", "connections")).toBe(before);
    expect(store.marker).toBeUndefined();
    expect(store.backups).toEqual([]);
  });

  test("leaves and names a value that is not text or sits beside a v2 value, and a connection that has no binding", async () => {
    const store = new MemoryStorageProvider();
    const record = connection("c1");
    const password = sealSecret(randomUUID(), connectionBinding("alice", record, null).field("password"));
    const unsealedValue = randomUUID();
    let deep: unknown = "x";
    for (let level = 0; level < 3000; level++) deep = [deep];
    const plain = randomUUID();
    const row = JSON.stringify([
      { ...record, password, connectionString: unsealedValue, privateKeyPassphrase: Number.parseInt("7", 10) },
      connection("c2", { host: deep, password: randomUUID() }),
      connection("c3", { password: plain }),
    ]);
    store.putRow("alice", "connections", row);

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({
      kind: "rewritten",
      resealed: 1,
      kept: 1,
      refused: ["alice c1 privateKeyPassphrase (not-text)", "alice c1 connectionString (mixed)"],
      unread: ["alice connections[1]"],
    });
    const [first, second, third] = rowOf(store, "alice");
    expect(first).toEqual(JSON.parse(row)[0]);
    expect(second).toEqual(JSON.parse(row)[1]);
    expect(decryptConnections("alice", [third], "v1-retired", storedFieldClasses).connections[0].password).toBe(plain);
  });

  test("names a connection nested deeper than JSON.stringify can write, leaves its row as it is, and completes", async () => {
    const store = new MemoryStorageProvider();
    const depth = 200_000;
    const deep = JSON.stringify(connection("c1", { host: "HOST", password: randomUUID() })).replace(
      '"HOST"',
      `${"[".repeat(depth)}"c1.internal"${"]".repeat(depth)}`,
    );
    const row = `[${deep}]`;
    store.putRow("alice", "connections", row);
    store.putRow("bob", "connections", JSON.stringify([connection("c2", { password: sealVersionOne(randomUUID()) })]));

    const report = await resealStore(store, NOW);

    expect(report).toMatchObject({ kind: "rewritten", resealed: 1, unread: ["alice connections[0]"] });
    expect(store.row("alice", "connections")).toBe(row);
    expect(store.marker).toBe("v2");
  }, 60_000);

  test("a row it must write back beside an element too deep to serialize fails the run, naming the owner and the element, and leaves the store as it was", async () => {
    const store = new MemoryStorageProvider();
    const depth = 200_000;
    const deep = JSON.stringify(connection("c1", { host: "HOST" })).replace(
      '"HOST"',
      `${"[".repeat(depth)}"c1.internal"${"]".repeat(depth)}`,
    );
    const row = `[${deep},${JSON.stringify(connection("c2", { password: randomUUID() }))}]`;
    // The precondition: this runtime's serializer cannot write the element back.
    expect(() => JSON.stringify(JSON.parse(row))).toThrow(RangeError);
    store.putRow("alice", "connections", row);
    store.putRow("bob", "connections", JSON.stringify([connection("c3", { password: sealVersionOne(randomUUID()) })]));
    const rows = new Map(store.rows);

    let failure: unknown;
    try {
      await resealStore(store, NOW);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(ResealRowUnwritable);
    expect(failure).toMatchObject({ name: "ResealRowUnwritable", owner: "alice", elements: [0] });
    expect((failure as Error).message).toContain("the connections row of alice");
    expect((failure as Error).message).toContain("connections[0]");
    expect((failure as Error).message).toContain("remove or repair that element and start again");
    expect((failure as Error).cause).toBeInstanceOf(RangeError);
    expect(store.rows).toEqual(rows);
    expect(store.marker).toBeUndefined();
  }, 60_000);

  test("an element the re-seal cannot handle, nested too deep in a field outside the binding, fails the run naming the owner and the element, and leaves the store as it was", async () => {
    const store = new MemoryStorageProvider();
    const depth = 200_000;
    // The binding check measures the id and the identity fields only; `options` is neither, so the element passes it.
    const deep = JSON.stringify(connection("c1", { password: randomUUID(), options: "OPTIONS" })).replace(
      '"OPTIONS"',
      `${"[".repeat(depth)}"x"${"]".repeat(depth)}`,
    );
    store.putRow("alice", "connections", `[${deep}]`);
    store.putRow("bob", "connections", JSON.stringify([connection("c2", { password: sealVersionOne(randomUUID()) })]));
    const rows = new Map(store.rows);

    let failure: unknown;
    try {
      await resealStore(store, NOW);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(ResealRowUnwritable);
    expect(failure).toMatchObject({ name: "ResealRowUnwritable", owner: "alice", elements: [0] });
    expect((failure as Error).message).toContain("the connections row of alice");
    expect((failure as Error).message).toContain("connections[0]");
    expect((failure as Error).message).toContain("remove or repair that element and start again");
    expect((failure as Error).cause).toBeInstanceOf(RangeError);
    expect(store.rows).toEqual(rows);
    expect(store.marker).toBeUndefined();
  }, 60_000);

  test("leave-unopened retires version 1 over the version 1 values it left and names them, and the documented recovery reopens them", async () => {
    // docs/STORAGE.md, "Re-sealing the store": restore the key that sealed the store, delete the credential_envelope
    // row with every server stopped, and re-seal again.
    const store = new MemoryStorageProvider();
    const secret = randomUUID();
    const sealingKey = process.env.JWT_SECRET;
    store.putRow("alice", "connections", JSON.stringify([connection("c1", { password: sealVersionOne(secret) })]));
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();

    // Reported apart from the values retirement does not change, so the advice to recover them names only them.
    expect(await resealStore(store, NOW, { leaveUnopened: true })).toMatchObject({
      resealed: 0,
      unopened: [],
      unopenedVersionOne: ["alice c1 password"],
    });
    expect(store.marker).toBe("v2");

    process.env.JWT_SECRET = sealingKey;
    resetStorageEncryptionKey();
    const [stillStored] = rowOf(store, "alice");
    // The key alone does not bring it back: version 1 is retired, and a second re-seal finds nothing to do.
    expect(decryptConnections("alice", [stillStored], "v1-retired", storedFieldClasses).omitted).toEqual([
      { id: "c1", path: "password", reason: "retired" },
    ]);
    expect(await resealStore(store, NOW)).toEqual({ kind: "already-retired" });

    store.marker = undefined;
    expect(await resealStore(store, new Date("2026-11-22T06:00:00Z"))).toMatchObject({
      resealed: 1,
      unopened: [],
      unopenedVersionOne: [],
    });
    const [after] = rowOf(store, "alice");
    expect(decryptConnections("alice", [after], "v1-retired", storedFieldClasses).connections[0].password).toBe(secret);
  });

  test("the backup label is pre-reseal- and the UTC time to the second", () => {
    expect(resealBackupLabel(NOW)).toBe("pre-reseal-20261122T053000Z");
    expect(resealBackupLabel(new Date("2027-01-02T03:04:05.999+02:00"))).toBe("pre-reseal-20270102T010405Z");
  });
});

// The eleven connection field names one engine states (#3309): Elasticsearch's API key pair, sealed as version 1 by the
// release before envelope version 2, and Oracle's service name, an identity field the version 2 binding hashes.
describe("control 3.1: resealStore over the connections of engines that state a field alone", () => {
  test("re-seals a version 1 API key pair as version 2, and binds an Oracle record's sealed password beside its service name", async () => {
    const fileCatalog = () => servingCommittedPackages("provider-postgres");
    await withCatalogInPlaceOf(fileCatalog, servingSingleEnginePackages("provider-postgres"), async () => {
      const store = new MemoryStorageProvider();
      const [keyId, keyHalf, password] = [randomUUID(), randomUUID(), randomUUID()];
      const serviceName = `service-${randomUUID()}`;
      const keys = {
        id: "es1",
        name: "Logs",
        type: "elasticsearch",
        host: "logs.internal",
        createdAt: "2026-01-01T00:00:00.000Z",
        apiKeyId: sealVersionOne(keyId),
        apiKeySecret: sealVersionOne(keyHalf),
      };
      const oracle = {
        id: "ora1",
        name: "Ledger",
        type: "oracle",
        host: "ledger.internal",
        user: "app",
        serviceName,
        createdAt: "2026-01-01T00:00:00.000Z",
        password: sealVersionOne(password),
      };
      store.putRow("alice", "connections", JSON.stringify([keys, oracle]));

      const report = await resealStore(store, NOW);

      expect(report).toMatchObject({ kind: "rewritten", resealed: 3, kept: 0, unopened: [], unread: [] });
      const [sealedKeys, sealedOracle] = rowOf(store, "alice") as unknown as Record<string, string>[];
      expect(
        [sealedKeys?.apiKeyId, sealedKeys?.apiKeySecret, sealedOracle?.password].map((v) => v?.slice(0, 3)),
      ).toEqual(["v2:", "v2:", "v2:"]);
      expect(sealedOracle?.serviceName).toBe(serviceName);
      const read = decryptConnections("alice", rowOf(store, "alice"), "v1-retired", storedFieldClasses);
      expect(read.omitted).toEqual([]);
      const [openedKeys, openedOracle] = read.connections as unknown as Record<string, string>[];
      expect([openedKeys?.apiKeyId, openedKeys?.apiKeySecret, openedOracle?.password]).toEqual([
        keyId,
        keyHalf,
        password,
      ]);
      expect(openedOracle?.serviceName).toBe(serviceName);
    });
  });
});

// A store as the release before envelope version 2 left it, read while the packages of two of its engines are not
// served: MongoDB's record holds an identity field only its engine classifies, Elasticsearch's holds its API key pair,
// which that release sealed as version 1 in fields core does not classify.
describe("control 3.1: resealStore while an engine a stored connection names is not served", () => {
  const fileCatalog = () => servingCommittedPackages("provider-postgres");
  const everyEngine = () => servingCommittedPackages("provider-postgres", "provider-mongodb", "provider-elasticsearch");
  type Stored = DatabaseConnection & Record<string, unknown>;
  const SECRETS = ["mongoPassword", "mongoUri", "esPassword", "esKeyId", "esKeySecret", "osPassword", "pgPassword"];

  function releasedStore(): { store: MemoryStorageProvider; secrets: Record<string, string> } {
    const secrets = Object.fromEntries(SECRETS.map((name) => [name, randomUUID()]));
    const list = [
      connection("m1", {
        type: "mongodb",
        port: 27017,
        database: "app",
        password: sealVersionOne(secrets.mongoPassword),
        connectionString: sealVersionOne(secrets.mongoUri),
        authSource: "admin",
      }),
      connection("e1", {
        type: "elasticsearch",
        port: 9200,
        password: sealVersionOne(secrets.esPassword),
        apiKeyId: sealVersionOne(secrets.esKeyId),
        apiKeySecret: sealVersionOne(secrets.esKeySecret),
      }),
      connection("o1", { type: "opensearch", port: 9200, password: sealVersionOne(secrets.osPassword) }),
      connection("p1", { password: sealVersionOne(secrets.pgPassword) }),
    ];
    const store = new MemoryStorageProvider();
    store.putRow("alice", "connections", JSON.stringify(list));
    return { store, secrets };
  }

  async function refusalOf(run: Promise<unknown>): Promise<unknown> {
    try {
      await run;
    } catch (error) {
      return error;
    }
    return undefined;
  }

  const MONGO =
    "alice m1 (mongodb): password (version 1), connectionString (version 1), authSource (text only its engine classifies)";
  const ELASTIC = "alice e1 (elasticsearch): password (version 1), apiKeyId (version 1), apiKeySecret (version 1)";
  const UNSERVED_SENTENCE = (connections: string) =>
    `2 connection(s) of an engine this server does not serve hold values the re-seal cannot seal as version 2: ${connections}. The re-seal rolled back and version 1 is not retired, because only a connection's engine says which of its fields are credentials and what its sealed values are bound to, and once version 1 is retired a version 1 or unsealed value among them is refused as retired even after its engine is served again, and the next save of that connection list drops it. Start again with STORAGE_ENCRYPTION_RESEAL still set once every engine named is served (the provider-boot lines of this start name each provider package this server refused, and why) or those connections are deleted; STORAGE_ENCRYPTION_RESEAL=leave-unopened does not retire version 1 over them. To start without re-sealing, remove STORAGE_ENCRYPTION_RESEAL: version 1 stays accepted and nothing is lost (docs/STORAGE.md, Re-sealing the store).`;

  test("refuses to retire version 1 while a connection of an unserved engine holds a version 1 value, an unsealed core secret or text only its engine classifies", async () => {
    const { store, secrets } = releasedStore();
    const rows = new Map(store.rows);
    const accounts = structuredClone(store.accounts);

    const refusal = await refusalOf(resealStore(store, NOW));

    expect(refusal).toBeInstanceOf(ResealRefused);
    expect(refusal).toMatchObject({ unopened: [], unserved: [MONGO, ELASTIC] });
    const message = (refusal as Error).message;
    expect(message).toBe(UNSERVED_SENTENCE(`${MONGO}; ${ELASTIC}`));
    const storedTexts = (JSON.parse(store.row("alice", "connections")!) as Stored[]).flatMap((record) =>
      Object.values(record).filter((value): value is string => typeof value === "string" && value.startsWith("v1:")),
    );
    for (const value of [...Object.values(secrets), ...storedTexts]) expect(message).not.toContain(value);
    expect(store.rows).toEqual(rows);
    expect(store.accounts).toEqual(accounts);
    expect(store.marker).toBeUndefined();
  });

  test("once its engine is served the same store re-seals and every credential reads with version 1 retired", async () => {
    const { store, secrets } = releasedStore();
    expect(await refusalOf(resealStore(store, NOW))).toBeInstanceOf(ResealRefused);

    await withCatalogInPlaceOf(fileCatalog, everyEngine(), async () => {
      const report = await resealStore(store, NOW);

      expect(report).toMatchObject({ kind: "rewritten", resealed: 7, kept: 0, refused: [], unopenedVersionOne: [] });
      expect(store.marker).toBe("v2");
      const read = decryptConnections("alice", rowOf(store, "alice"), "v1-retired", storedFieldClasses);
      expect(read.omitted).toEqual([]);
      const [mongo, elastic, open, postgres] = read.connections as Stored[];
      expect([
        mongo?.password,
        mongo?.connectionString,
        elastic?.password,
        elastic?.apiKeyId,
        elastic?.apiKeySecret,
        open?.password,
        postgres?.password,
      ]).toEqual(SECRETS.map((name) => secrets[name]));
    });
  });

  test("leave-unopened does not lift it, and the refusal is the same under another key", async () => {
    const { store } = releasedStore();
    const rows = new Map(store.rows);

    const refusal = await refusalOf(resealStore(store, NOW, { leaveUnopened: true }));
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const underAnotherKey = await refusalOf(resealStore(store, NOW, { leaveUnopened: true }));

    for (const each of [refusal, underAnotherKey]) {
      expect(each).toBeInstanceOf(ResealRefused);
      expect(each).toMatchObject({ unopened: [], unserved: [MONGO, ELASTIC] });
      expect((each as Error).message).toBe(UNSERVED_SENTENCE(`${MONGO}; ${ELASTIC}`));
    }
    expect(store.rows).toEqual(rows);
    expect(store.marker).toBeUndefined();
  });

  test("names both causes in one refusal", async () => {
    const { store } = releasedStore();
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();

    const refusal = await refusalOf(resealStore(store, NOW));

    expect(refusal).toMatchObject({ unopened: ["alice o1 password", "alice p1 password"], unserved: [MONGO, ELASTIC] });
    const keyRefusal = new ResealRefused(["alice o1 password", "alice p1 password"], [], []).message;
    expect((refusal as Error).message).toBe(`${keyRefusal} ${UNSERVED_SENTENCE(`${MONGO}; ${ELASTIC}`)}`);
    expect(keyRefusal).toStartWith(
      "2 version 1 value(s) do not open under the key in use: alice o1 password, alice p1 password. The re-seal rolled back",
    );
  });

  test("completes once the unserved engine's connections are deleted", async () => {
    const { store } = releasedStore();
    expect(await refusalOf(resealStore(store, NOW))).toBeInstanceOf(ResealRefused);
    store.putRow("alice", "connections", JSON.stringify(rowOf(store, "alice").slice(2)));

    expect(await resealStore(store, NOW)).toMatchObject({ kind: "rewritten", resealed: 2, refused: [] });
    expect(store.marker).toBe("v2");
  });
});

describe("control 3.1: resealStore over a connection whose package is on the server and was not loaded", () => {
  const ENGINE = "acmeaway";
  const pkg = admittedFor(
    "acme-away",
    admittedManifest(
      ENGINE,
      withDeclaredFields([
        { name: "plannedRoute", class: "identity", cacheKey: false },
        { name: "tenantToken", class: "secret", cacheKey: true },
      ]),
    ),
  );
  const register = STUDIO_GRANT_REGISTER.withPackageRows([
    packageRow(pkg, ENGINE, { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] }),
  ]);
  const refused = [{ name: pkg.name, version: pkg.version, engines: [ENGINE], code: "PROVIDER_LOAD_FAILED" }];
  const fileCatalog = () => servingCommittedPackages("provider-postgres");
  const notLoaded = <T>(run: () => T | Promise<T>): Promise<T> =>
    withCatalogInPlaceOf(fileCatalog, composeServerCatalog([], refused, register, [pkg]), run);
  const served = <T>(run: () => T | Promise<T>): Promise<T> =>
    withCatalogInPlaceOf(fileCatalog, composeServerCatalog([pkg], [], register), run);
  const storeOf = (...list: unknown[]) => {
    const store = new MemoryStorageProvider();
    store.putRow("alice", "connections", JSON.stringify(list));
    return store;
  };

  test("a version 1 value of it stops the re-seal, which names it, retires nothing and changes nothing", async () => {
    const [password, tenantToken] = [randomUUID(), randomUUID()];
    const typed = { type: ENGINE, plannedRoute: "route-a", password, tenantToken };
    for (const leaveUnopened of [false, true]) {
      const store = storeOf(
        connection("a1", { ...typed, password: sealVersionOne(password) }),
        connection("p1", { password: sealVersionOne(randomUUID()) }),
      );
      const before = store.row("alice", "connections");

      await notLoaded(async () => {
        const refusal = await resealStore(store, NOW, { leaveUnopened }).then(
          () => null,
          (error: unknown) => error,
        );
        expect(refusal).toBeInstanceOf(ResealRefused);
        expect(refusal).toMatchObject({
          unopened: [],
          unserved: [
            "alice a1 (acmeaway): password (version 1), plannedRoute (text only its engine classifies), tenantToken (text only its engine classifies)",
          ],
        });
      });

      expect(store.row("alice", "connections")).toBe(before);
      expect(store.marker).toBeUndefined();
      await served(() => {
        const read = decryptConnections("alice", rowOf(store, "alice"), "v1-accepted", storedFieldClasses);
        expect(read.omitted).toEqual([]);
        expect(read.connections[0] as unknown).toMatchObject(typed);
      });
    }
  });

  test("where a named engine is on the server and not in use, the refusal says that it has to be in use for this start, and how", async () => {
    const second = admittedFor("acme-idle", admittedManifest("acmeidle"));
    const idle = (...unused: (typeof pkg)[]) =>
      composeServerCatalog(unused, unused.includes(pkg) ? [] : refused, register, [], () => false);
    const sealedBy = (type: string, id: string) =>
      connection(id, { type, plannedRoute: "route-a", password: sealVersionOne(randomUUID()) });
    const messageOver = (catalog: ReturnType<typeof composeServerCatalog>, ...list: unknown[]) =>
      withCatalogInPlaceOf(fileCatalog, catalog, async () => {
        const store = storeOf(...list);
        const refusal = await resealStore(store, NOW).then(
          () => null,
          (error: unknown) => error,
        );
        expect(refusal).toBeInstanceOf(ResealRefused);
        expect(store.marker).toBeUndefined();
        return (refusal as Error).message;
      });
    const WAY_ON = "or those connections are deleted;";

    const one = await messageOver(idle(pkg), sealedBy(ENGINE, "a1"), sealedBy(ENGINE, "a2"), sealedBy("acmefoo", "f1"));
    expect(one).toContain(
      `acmeaway is on this server and not in use: it has to be in use for this start. Where LIBREDB_ENABLED_PROVIDERS decides, name it there; otherwise start once without STORAGE_ENCRYPTION_RESEAL and put it in use under Admin, Engines. It can be left out again once the store is re-sealed. Start again with STORAGE_ENCRYPTION_RESEAL still set`,
    );
    const two = await messageOver(idle(pkg, second), sealedBy(ENGINE, "a1"), sealedBy("acmeidle", "i1"));
    expect(two).toContain(
      `acmeaway, acmeidle are on this server and not in use: they have to be in use for this start. Where LIBREDB_ENABLED_PROVIDERS decides, name them there; otherwise start once without STORAGE_ENCRYPTION_RESEAL and put them in use under Admin, Engines. They can be left out again once the store is re-sealed. Start again with`,
    );
    for (const message of [one, two]) expect(message).toContain(WAY_ON);

    const none = await messageOver(idle(second), sealedBy(ENGINE, "a1"), sealedBy("acmefoo", "f1"));
    expect(none).not.toContain("in use:");
    expect(none).not.toContain("LIBREDB_ENABLED_PROVIDERS");
    expect(none).toContain(
      "and the next save of that connection list drops it. Start again with STORAGE_ENCRYPTION_RESEAL still set once every engine named is served",
    );
  });

  test("a version 1 value of it beside a field nested too deep to bind stops the re-seal too", async () => {
    let plannedRoute: unknown = "route-a";
    for (let level = 0; level < 40; level++) plannedRoute = { inner: plannedRoute };
    const store = storeOf(connection("a1", { type: ENGINE, plannedRoute, password: sealVersionOne(randomUUID()) }));

    await notLoaded(async () => {
      await expect(resealStore(store, NOW)).rejects.toThrow("alice a1 (acmeaway): password (version 1)");
    });
    expect(store.marker).toBeUndefined();
  });

  test("text of its engine's own in one with no sealed value stops the re-seal: an older release may have left a secret in clear", async () => {
    const store = storeOf(connection("a1", { type: ENGINE, plannedRoute: "route-a" }));
    const before = store.row("alice", "connections");

    await notLoaded(async () => {
      await expect(resealStore(store, NOW)).rejects.toThrow(
        "alice a1 (acmeaway): plannedRoute (text only its engine classifies)",
      );
    });
    expect(store.row("alice", "connections")).toBe(before);
    expect(store.marker).toBeUndefined();
  });

  test("one whose every sealed value is version 2 and opens does not stop it, and is left as it is", async () => {
    const secrets = { password: randomUUID(), tenantToken: randomUUID() };
    const typed = connection("a1", { type: ENGINE, plannedRoute: "route-a", ...secrets });
    const sealed = await served(() => encryptConnections("alice", [typed], "v1-retired", storedFieldClasses, null));
    const store = storeOf(...sealed.connections, connection("p1", { password: sealVersionOne(randomUUID()) }));

    await notLoaded(async () => {
      expect(await resealStore(store, NOW)).toMatchObject({
        kind: "rewritten",
        resealed: 1,
        kept: 2,
        refused: [],
        unread: [],
      });
    });

    expect(store.marker).toBe("v2");
    expect(rowOf(store, "alice")[0]).toEqual(JSON.parse(JSON.stringify(sealed.connections[0])));
  });
});
