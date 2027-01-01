import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { resolveBootstrapPath } from "@/lib/auth-bootstrap";
import { getDataDir } from "@/lib/data-dir";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import type {
  CredentialEnvelopeState,
  SealableStorageProvider,
  StorageCollection,
  StorageData,
} from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import {
  SINGLE_ENGINE_TYPES,
  servingSingleEnginePackages,
  singleEngineConnection,
} from "../helpers/single-engine-fields";

/**
 * Threat: someone who obtains the server store - a stolen SQLite file, a PostgreSQL dump, a leaked
 * backup, a misconfigured volume snapshot - can read every database credential the user configured.
 *
 * The assertion is deliberately about the BYTES that reach the persistence layer, not about which
 * function was called: an implementation that encrypts and then also writes a plaintext copy under
 * a different key would pass a call-shape test and fail this one.
 *
 * No mock.module here on purpose. `bun run test` runs each test file in its own process
 * (tests/run-tests.ts), but a bare `bun test tests/security` runs the directory as ONE process, and
 * route-auth.test.ts imports every API route (hence every driver), so mocking pg or better-sqlite3
 * in this file would poison it there. Provider faithfulness is pinned instead in
 * tests/unit/lib/storage/providers/*.test.ts.
 */

const CANARIES = [
  "CANARY-DB-PASSWORD",
  "CANARY-IN-URL",
  "CANARY-TLS-CLIENT-KEY",
  "CANARY-SSH-PASSWORD",
  "CANARY-SSH-PRIVATE-KEY",
  "CANARY-SSH-PASSPHRASE",
];

function connectionWithEverySecret(): DatabaseConnection {
  return {
    id: "c1",
    name: "Prod",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    user: "app",
    password: "CANARY-DB-PASSWORD",
    database: "prod",
    connectionString: "postgres://app:CANARY-IN-URL@db.internal:5432/prod",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ssl: { mode: "verify-full", clientKey: "CANARY-TLS-CLIENT-KEY", rejectUnauthorized: true },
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

/**
 * Stands in for a real provider at exactly the point one receives its argument. Both shipped
 * providers do `JSON.stringify(data)` into a bound parameter and nothing else
 * (`SQLiteStorageProvider.setCollection` and `mergeOverStoredConnections` in src/lib/storage/providers/sqlite.ts, the same
 * in postgres.ts), which is what `persisted()` models.
 */
class CaptureProvider implements SealableStorageProvider {
  readonly rows = new Map<string, unknown>();

  async initialize(): Promise<void> {}
  async isHealthy(): Promise<boolean> {
    return true;
  }
  async close(): Promise<void> {}

  async getAllData(): Promise<Partial<StorageData>> {
    const data: Record<string, unknown> = {};
    for (const [key, value] of this.rows) data[key] = value;
    return data as Partial<StorageData>;
  }
  async getCollection<K extends StorageCollection>(_userId: string, collection: K): Promise<StorageData[K] | null> {
    return (this.rows.get(collection) as StorageData[K]) ?? null;
  }
  async setCollection<K extends StorageCollection>(
    _userId: string,
    collection: K,
    data: StorageData[K],
  ): Promise<void> {
    this.rows.set(collection, data);
  }
  async mergeOverStoredConnections(
    _userId: string,
    connections: (stored: string | null) => DatabaseConnection[],
  ): Promise<void> {
    const stored = this.rows.get("connections");
    this.rows.set("connections", connections(stored === undefined ? null : JSON.stringify(stored)));
  }

  async listAccounts() {
    return [];
  }
  async getAccount() {
    return null;
  }
  async insertAccount() {}
  async updateAccount() {
    return 0;
  }
  async deleteAccount() {}
  async listPasskeys() {
    return [];
  }
  async countPasskeys() {
    return new Map<string, number>();
  }
  async getPasskeyUserHandle() {
    return null;
  }
  async findPasskey() {
    return null;
  }
  async insertPasskey() {}
  async recordPasskeySignIn() {}
  async renamePasskey() {
    return false;
  }
  async deletePasskey() {}
  /** A store a previous version wrote, which still accepts version 1 envelopes and unsealed values. */
  async readEnvelopeState(): Promise<CredentialEnvelopeState> {
    return "v1-accepted";
  }
  async rewriteStoredCredentials(): Promise<never> {
    throw new Error("CaptureProvider does not model the re-seal; tests/unit/lib/storage/reseal.test.ts does");
  }
  // The provider set tables hold no credential; tests/unit/lib/storage/providers/sqlite-provider-set.test.ts covers them.
  private noProviderSet(method: string): never {
    throw new Error(`CaptureProvider does not model the provider set (${method})`);
  }
  readDesiredProviderSet(): never {
    return this.noProviderSet("readDesiredProviderSet");
  }
  listProviderSetVersions(): never {
    return this.noProviderSet("listProviderSetVersions");
  }
  readProviderSetVersion(): never {
    return this.noProviderSet("readProviderSetVersion");
  }
  writeProviderPlan(): never {
    return this.noProviderSet("writeProviderPlan");
  }
  readProviderPlan(): never {
    return this.noProviderSet("readProviderPlan");
  }
  applyProviderPlan(): never {
    return this.noProviderSet("applyProviderPlan");
  }
  saveProviderSet(): never {
    return this.noProviderSet("saveProviderSet");
  }
  readProviderSetHistory(): never {
    return this.noProviderSet("readProviderSetHistory");
  }
  reportReplica(): never {
    return this.noProviderSet("reportReplica");
  }
  listReplicas(): never {
    return this.noProviderSet("listReplicas");
  }
  pruneReplicas(): never {
    return this.noProviderSet("pruneReplicas");
  }
  listConnectionEngines(): never {
    return this.noProviderSet("listConnectionEngines");
  }
  // The settings reach the store signed and sealed by their caller; tests/unit/lib/storage/providers/sqlite-settings.test.ts
  // covers them.
  private noSettings(method: string): never {
    throw new Error(`CaptureProvider does not model the settings (${method})`);
  }
  readNewestSettings(): never {
    return this.noSettings("readNewestSettings");
  }
  listSettingsVersions(): never {
    return this.noSettings("listSettingsVersions");
  }
  readSettingsVersion(): never {
    return this.noSettings("readSettingsVersion");
  }
  saveSettings(): never {
    return this.noSettings("saveSettings");
  }
  storeRoleIsSuperuser(): never {
    return this.noSettings("storeRoleIsSuperuser");
  }
  // The owner claims hold no credential; tests/unit/lib/storage/providers/sqlite-owner-claims.test.ts covers them, and
  // the credentials a move seals again.
  private noOwnerClaims(method: string): never {
    throw new Error(`CaptureProvider does not model the owner claims (${method})`);
  }
  listOwnerKeys(): never {
    return this.noOwnerClaims("listOwnerKeys");
  }
  hasOwnerRows(): never {
    return this.noOwnerClaims("hasOwnerRows");
  }
  recordOwnerClaims(): never {
    return this.noOwnerClaims("recordOwnerClaims");
  }
  listOwnerClaims(): never {
    return this.noOwnerClaims("listOwnerClaims");
  }
  readOwnerClaims(): never {
    return this.noOwnerClaims("readOwnerClaims");
  }
  refuseOwnerClaim(): never {
    return this.noOwnerClaims("refuseOwnerClaim");
  }
  deleteOwnerRows(): never {
    return this.noOwnerClaims("deleteOwnerRows");
  }
  moveResealedOwnerRows(): never {
    return this.noOwnerClaims("moveResealedOwnerRows");
  }
  private noMaskingPolicy(method: string): never {
    throw new Error(`CaptureProvider does not model masking policy (${method})`);
  }
  getMaskingPolicy(): never {
    return this.noMaskingPolicy("getMaskingPolicy");
  }
  setMaskingPolicy(): never {
    return this.noMaskingPolicy("setMaskingPolicy");
  }
  initializeMaskingPolicy(): never {
    return this.noMaskingPolicy("initializeMaskingPolicy");
  }

  /** Everything this store holds, as the bytes a dump would contain. */
  persisted(): string {
    return JSON.stringify([...this.rows.entries()]);
  }
}

const snapshot: Record<string, string | undefined> = {};

// The envelope settings are cleared too: these stores were written before the re-seal, and a checkout's .env, which
// bun loads in test runs, may set either.
const SAVED = [
  "JWT_SECRET",
  "STORAGE_ENCRYPTION_KEY",
  "STORAGE_ENCRYPTION_REQUIRE_V2",
  "STORAGE_ENCRYPTION_RESEAL",
] as const;

beforeEach(() => {
  for (const key of SAVED) snapshot[key] = process.env[key];
  process.env.JWT_SECRET = "credential-at-rest-test-jwt-secret-32";
  delete process.env.STORAGE_ENCRYPTION_KEY;
  delete process.env.STORAGE_ENCRYPTION_REQUIRE_V2;
  delete process.env.STORAGE_ENCRYPTION_RESEAL;
  resetStorageEncryptionKey();
});

afterEach(() => {
  for (const key of SAVED) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
  resetStorageEncryptionKey();
});

/** The decorator over `inner`, initialized, as the storage factory hands it out: a connection write reads its state. */
async function initialized(inner: CaptureProvider) {
  const provider = withCredentialEncryption(inner);
  await provider.initialize();
  return provider;
}

describe("control 3.1: no plaintext credential reaches the server store", () => {
  test("through a single-collection write, the path the sync hook uses on every change", async () => {
    const inner = new CaptureProvider();
    await (await initialized(inner)).setCollection("u@example.org", "connections", [connectionWithEverySecret()]);

    for (const canary of CANARIES) {
      expect({ canary, inTheStore: inner.persisted().includes(canary) }).toEqual({ canary, inTheStore: false });
    }
  });

  test("the record is still there, still identifiable, and still usable after a round trip", async () => {
    const inner = new CaptureProvider();
    const provider = withCredentialEncryption(inner);
    await provider.initialize();
    const original = connectionWithEverySecret();
    await provider.setCollection("u@example.org", "connections", [original]);

    // The store names the host in the clear on purpose: an operator holding a dump must be able to
    // answer "which of my databases is in here". That is incident response, not leakage.
    expect(inner.persisted()).toContain("db.internal");
    expect(await provider.getCollection("u@example.org", "connections")).toEqual([original]);
  });

  test("a store written before this feature existed still opens, with no migration step", async () => {
    const inner = new CaptureProvider();
    // Seed the INNER provider directly: this is a row that predates the decorator.
    await inner.setCollection("u@example.org", "connections", [connectionWithEverySecret()]);

    const provider = withCredentialEncryption(inner);
    await provider.initialize();
    const data = await provider.getAllData("u@example.org");

    expect(data.connections?.[0].password).toBe("CANARY-DB-PASSWORD");
  });

  test("a credential is never readable through a collection that does not hold one", async () => {
    const inner = new CaptureProvider();
    await withCredentialEncryption(inner).setCollection("u@example.org", "saved_queries", [
      {
        id: "q1",
        name: "canary",
        query: "SELECT 'CANARY-DB-PASSWORD'",
        connectionType: "postgres",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    // SQL text is the product's data, not its secrets, and is stored as written. This pins the
    // scope of the control so nobody later reads its absence here as a gap.
    expect(inner.persisted()).toContain("CANARY-DB-PASSWORD");
  });
});

describe("control 3.1: a key the store cannot be opened with", () => {
  test("returns the connection without its secrets instead of failing the whole read", async () => {
    const inner = new CaptureProvider();
    await (await initialized(inner)).setCollection("u@example.org", "connections", [connectionWithEverySecret()]);

    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const provider = withCredentialEncryption(inner);
    await provider.initialize();
    const data = await provider.getAllData("u@example.org");

    expect(data.connections).toHaveLength(1);
    expect(data.connections?.[0].name).toBe("Prod");
    expect(data.connections?.[0].password).toBeUndefined();
    // Never the envelope itself: "v2:..." reaching a driver as a password is undiagnosable.
    expect(JSON.stringify(data.connections)).not.toContain("v2:");
  });
});

/**
 * A stolen database file "on its own" and a stolen backup or volume snapshot are different
 * threats, and the difference matters only for STORAGE_PROVIDER=sqlite with no
 * STORAGE_ENCRYPTION_KEY set: the fallback key derives from JWT_SECRET, which the first-run
 * bootstrap persists in auth-bootstrap.json (src/lib/auth-bootstrap.ts), and both that file and the
 * SQLite store resolve their directory through the SAME function - getDataDir() - reading the SAME
 * STORAGE_SQLITE_PATH. The Helm chart then mounts that one directory as a single /app/data volume
 * (charts/libredb-studio/templates/deployment.yaml). A snapshot of it therefore contains the
 * ciphertext and the key that opens it side by side; docs/SECURITY_CONTROLS.md and docs/STORAGE.md scope
 * their "protects a backup or volume snapshot" claim to exclude this case for exactly that reason.
 *
 * This test pins the fact the caveat depends on, not the prose. If a future change gives the
 * bootstrap file its own directory (or its own env var), this test fails - which is the signal that
 * the docs can be widened back, not a sign this test is stale.
 */
describe("the SQLite default-key backup boundary the docs carve out", () => {
  test("the auth-bootstrap file (carrying the fallback key) resolves to the same directory as the SQLite store", () => {
    expect(path.dirname(resolveBootstrapPath())).toBe(path.resolve(getDataDir()));
  });

  test("both resolve through the same STORAGE_SQLITE_PATH, not independent configuration", () => {
    const original = process.env.STORAGE_SQLITE_PATH;
    process.env.STORAGE_SQLITE_PATH = "/custom/deployment/path/store.db";
    try {
      expect(path.dirname(resolveBootstrapPath())).toBe(path.resolve(getDataDir()));
    } finally {
      if (original === undefined) delete process.env.STORAGE_SQLITE_PATH;
      else process.env.STORAGE_SQLITE_PATH = original;
    }
  });
});

/**
 * The eleven connection field names one engine states (#3309): a connection of each of the nine engines that state one,
 * served by its package as boot admits it. Elasticsearch's API key pair is a credential, so neither half reaches the
 * store, and every connection reads back as written.
 */
describe("control 3.1: no plaintext API key reaches the server store, for the engines that state a field alone", () => {
  test("neither half of Elasticsearch's API key pair is in the bytes handed to the store, and each of the nine engines' connections reads back as written", async () => {
    installServerCatalog(servingSingleEnginePackages());
    try {
      const connections = SINGLE_ENGINE_TYPES.map((type) => singleEngineConnection(type));
      const keys = connections.find((connection) => connection.type === "elasticsearch") as unknown as Record<
        string,
        string
      >;
      const halves = [keys.apiKeyId, keys.apiKeySecret] as string[];
      const passwords = connections.map((connection) => connection.password as string);
      const inner = new CaptureProvider();
      const provider = withCredentialEncryption(inner);
      await provider.initialize();
      await provider.setCollection("u@example.org", "connections", connections);
      for (const value of [...halves, ...passwords]) expect(inner.persisted().includes(value)).toBe(false);
      expect(await provider.getCollection("u@example.org", "connections")).toEqual(connections);
    } finally {
      forgetServerCatalog();
    }
  });

  test("an Elasticsearch connection holding a plaintext API key pair is refused by the store while Elasticsearch's package is not served, and nothing reaches it", async () => {
    // Elasticsearch declares the pair secret for itself (#3309): with no catalog installed nothing says which of its
    // fields are secret, so a plaintext value is never written readable.
    forgetServerCatalog();
    const keyed = { ...(singleEngineConnection("elasticsearch") as unknown as Record<string, string>) };
    delete keyed.password;
    const halves = [keyed.apiKeyId, keyed.apiKeySecret] as string[];
    const inner = new CaptureProvider();
    const provider = withCredentialEncryption(inner);
    await provider.initialize();
    const writing = provider.setCollection("u@example.org", "connections", [keyed as unknown as DatabaseConnection]);
    await expect(writing).rejects.toMatchObject({
      name: "ConnectionsPartlyStored",
      refused: [{ id: keyed.id, reason: "engine-unserved", stored: false }],
      detail:
        "connections[0] cannot be stored: its engine elasticsearch is not served here, so which of its fields are secret cannot be known, and apiKeyId, apiKeySecret hold text that is neither sealed nor the value the store holds there.",
    });
    for (const value of halves) expect(inner.persisted().includes(value)).toBe(false);
  });
});
