import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { logger } from "@/lib/logger";
import {
  forgetLoggedEnvelopeStates,
  RETIRED_IN_STORE_WARNING,
  UNDECRYPTABLE_WARNING_PREFIX,
  V1_ACCEPTED_WARNING,
  withCredentialEncryption,
} from "@/lib/storage/encrypting-provider";
import { VERSION_TWO_NOT_RECORDED } from "@/lib/storage/envelope-settings";
import { resetStorageEncryptionKey, sealSecret } from "@/lib/storage/encryption";
import { accountBinding, connectionBinding } from "@/lib/storage/envelope-binding";
import {
  type AccountUpdateOptions,
  ConnectionsPartlyStored,
  ConnectionWriteRefused,
  PasskeySignInConflict,
  type SealableStorageProvider,
  type ServerStorageProvider,
  STORED_CONNECTIONS_UNREADABLE_SENTENCE,
  type StoredAccount,
  StoredConnectionsUnreadable,
} from "@/lib/storage/types";
import { verifyTotp } from "@/lib/totp";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest, packageRow, withDeclaredFields } from "../../../helpers/package-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { MemoryStorageProvider } from "../../../helpers/memory-storage-provider";
import { sealVersionOne } from "../../../helpers/storage-envelope-v1";

/** Mechanics: delegation, collection narrowing, the envelope state, and the single warning line. */

/**
 * A store whose every method is a mock. `mergeOverStoredConnections` hands its callback no stored list and records what
 * the callback returns in `writtenConnections`, which is what the store would write.
 */
function stubProvider(overrides: Partial<SealableStorageProvider> = {}) {
  const writtenConnections: DatabaseConnection[][] = [];
  return {
    writtenConnections,
    mergeOverStoredConnections: mock(
      async (_userId: string, connections: (stored: string | null) => DatabaseConnection[]) => {
        writtenConnections.push(connections(null));
      },
    ),
    initialize: mock(async () => {}),
    readEnvelopeState: mock(async () => "v1-retired"),
    rewriteStoredCredentials: mock(async () => ({ kind: "already-retired" })),
    isHealthy: mock(async () => true),
    close: mock(async () => {}),
    getAllData: mock(async () => ({})),
    getCollection: mock(async () => null),
    setCollection: mock(async () => {}),
    ...overrides,
  } as unknown as SealableStorageProvider &
    Record<string, ReturnType<typeof mock>> & { writtenConnections: DatabaseConnection[][] };
}

// Valid base32 test secrets, never credentials anywhere.
const TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const TOTP_PENDING = "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU";

const connection: DatabaseConnection = {
  id: "c1",
  name: "Prod",
  type: "postgres",
  password: "s3cret",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

/**
 * Filtering by the module's own message keeps these assertions about this module's warning, not
 * about any other `logger.warn` call that lands inside the `spyOn` window.
 */
function ownWarnings(warn: ReturnType<typeof spyOn<typeof logger, "warn">>): string[] {
  return warn.mock.calls.map((call) => call[0]).filter((message) => message.startsWith(UNDECRYPTABLE_WARNING_PREFIX));
}

/** The decorator over `inner`, initialized, as getStorageProvider hands it out. */
async function ready(inner: SealableStorageProvider): Promise<ServerStorageProvider> {
  const provider = withCredentialEncryption(inner);
  await provider.initialize();
  return provider;
}

/** `connection`'s password sealed for the place `owner` stores it, as the store holds it. */
function sealedFor(owner: string, record: DatabaseConnection, secret: string): string {
  return sealSecret(secret, connectionBinding(owner, record, null).field("password"));
}

/** What a copy of the module exports, as this file reads it. */
type EncryptingProviderModule = Pick<typeof import("@/lib/storage/encrypting-provider"), "withCredentialEncryption">;

const snapshot: Record<string, string | undefined> = {};

/** The envelope settings initialize reads; each case starts with neither set. */
const SETTINGS = ["STORAGE_ENCRYPTION_REQUIRE_V2", "STORAGE_ENCRYPTION_RESEAL"] as const;

beforeEach(() => {
  forgetLoggedEnvelopeStates();
  snapshot.JWT_SECRET = process.env.JWT_SECRET;
  snapshot.STORAGE_ENCRYPTION_KEY = process.env.STORAGE_ENCRYPTION_KEY;
  for (const key of SETTINGS) {
    snapshot[key] = process.env[key];
    delete process.env[key];
  }
  process.env.JWT_SECRET = "encrypting-provider-test-jwt-secret-32";
  // An ambient STORAGE_ENCRYPTION_KEY (a developer's local .env.local) takes precedence over
  // JWT_SECRET in inputKeyMaterial(), so the "rotate JWT_SECRET" tests below would silently stop
  // rotating anything - the derived key would never change, and the undecryptable-warning case
  // they exist to exercise would never fire. Match the sibling test's isolation
  // (tests/security/credential-at-rest.test.ts), which snapshots both variables.
  delete process.env.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();
});

afterEach(() => {
  if (snapshot.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = snapshot.JWT_SECRET;
  if (snapshot.STORAGE_ENCRYPTION_KEY === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
  else process.env.STORAGE_ENCRYPTION_KEY = snapshot.STORAGE_ENCRYPTION_KEY;
  for (const key of SETTINGS) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
  resetStorageEncryptionKey();
});

describe("delegation", () => {
  test("initialize, isHealthy and close reach the inner provider unchanged", async () => {
    const inner = stubProvider();
    const provider = withCredentialEncryption(inner);

    await provider.initialize();
    await provider.close();

    expect(await provider.isHealthy()).toBe(true);
    expect(inner.initialize).toHaveBeenCalledTimes(1);
    expect(inner.close).toHaveBeenCalledTimes(1);
  });

  test("a collection that holds no credential is written through byte for byte", async () => {
    const inner = stubProvider();
    await withCredentialEncryption(inner).setCollection("u", "dismissed_seeds", ["seed-1"]);

    expect(inner.setCollection).toHaveBeenCalledWith("u", "dismissed_seeds", ["seed-1"]);
  });

  test("a non-connections read is returned untouched", async () => {
    const inner = stubProvider({ getCollection: mock(async () => ["seed-1"]) as never });

    expect(await (await ready(inner)).getCollection("u", "dismissed_seeds")).toEqual(["seed-1"]);
  });

  test("a null connections read stays null rather than becoming an empty list", async () => {
    const inner = stubProvider();

    expect(await (await ready(inner)).getCollection("u", "connections")).toBeNull();
  });

  test("getAllData without a connections key is passed straight back", async () => {
    const inner = stubProvider({ getAllData: mock(async () => ({ history: [] })) as never });

    expect(await (await ready(inner)).getAllData("u")).toEqual({ history: [] });
  });
});

// FND-1: a stored connection may carry a type no provider has, or none. Sealing and opening never read the type, so
// such a record round-trips like any other: its type unchanged, an absent type still absent.
describe("control 3.1: a connection whose type names no provider", () => {
  test("a connection whose type names no provider is sealed and opened like any other", async () => {
    const unknown = { ...connection, id: "u1", type: "acmefoo" } as unknown as DatabaseConnection;
    const untyped: Record<string, unknown> = { ...connection, id: "n1" };
    delete untyped.type;
    const inner = stubProvider();
    const provider = await ready(inner);

    await provider.setCollection("u", "connections", [unknown, untyped as unknown as DatabaseConnection]);
    const written = inner.writtenConnections[0] as unknown as Record<string, unknown>[];
    expect(written.map((record) => record.type)).toEqual(["acmefoo", undefined]);
    expect("type" in written[1]).toBe(false);
    expect(written[0].password).not.toBe("s3cret");

    const reader = await ready(stubProvider({ getCollection: mock(async () => written) as never }));
    const opened = (await reader.getCollection("u", "connections")) as unknown;
    expect(JSON.parse(JSON.stringify(opened))).toEqual(JSON.parse(JSON.stringify([unknown, untyped])));
  });
});

describe("control 3.1: the classes of each connection's engine", () => {
  afterEach(() => forgetServerCatalog());

  test("the store reads each record's classes from its engine and names a record of an unserved engine once", async () => {
    const pkg = admittedFor(
      "acme-storeclasses",
      admittedManifest(
        "acmestoreclasses",
        withDeclaredFields([{ name: "plannedRoute", class: "identity", cacheKey: false }]),
      ),
    );
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmestoreclasses", { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] }),
    ]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
    const route = `route-${randomUUID()}`;
    const record = { ...connection, id: "d1", type: "acmestoreclasses", plannedRoute: route, strayText: randomUUID() };
    const store = new MemoryStorageProvider();
    const provider = await ready(store);

    // Written: the granted identity field readable, the stray text sealed, each under the engine's classes.
    await provider.setCollection("u", "connections", [record as unknown as DatabaseConnection]);
    const [written] = JSON.parse(store.row("u", "connections") ?? "[]") as Record<string, unknown>[];
    expect(written?.plannedRoute).toBe(route);
    expect(String(written?.strayText).startsWith("v2:")).toBe(true);
    expect(JSON.parse(JSON.stringify(await provider.getCollection("u", "connections")))).toEqual(
      JSON.parse(JSON.stringify([record])),
    );

    // Its engine no longer served: handed back as stored, and named in one line with its advice.
    forgetServerCatalog();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const read = await provider.getAllData("u");
      expect(JSON.parse(JSON.stringify(read.connections))).toEqual([written]);
      const calls = ownWarnings(warn);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("d1 plannedRoute (engine-unserved), d1 strayText (engine-unserved)");
      expect(calls[0]).toContain(
        "A value marked engine-unserved is a field of a connection whose engine's fields this server does not know (its provider package is missing or could not be read), which only that engine classifies",
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("a write of a record of an unserved engine is checked against the list as stored, read in the same store operation", async () => {
    const pkg = admittedFor(
      "acme-storeclasses",
      admittedManifest(
        "acmestoreclasses",
        withDeclaredFields([
          { name: "plannedRoute", class: "identity", cacheKey: false },
          { name: "tenantToken", class: "secret", cacheKey: true },
        ]),
      ),
    );
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmestoreclasses", { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] }),
    ]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
    const record = {
      ...connection,
      id: "d2",
      type: "acmestoreclasses",
      plannedRoute: `route-${randomUUID()}`,
      tenantToken: randomUUID(),
    };
    const store = new MemoryStorageProvider();
    const provider = await ready(store);
    await provider.setCollection("u", "connections", [record as unknown as DatabaseConnection]);
    forgetServerCatalog();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const read = (await provider.getCollection("u", "connections")) as (DatabaseConnection &
        Record<string, unknown>)[];
      const before = store.row("u", "connections");
      const overStored = spyOn(store, "mergeOverStoredConnections");

      // Written back as read: the store already holds each plaintext value of it.
      await provider.setCollection("u", "connections", read);
      expect(store.row("u", "connections")).toBe(before);

      // A new plaintext value in a field its engine declares secret, and a new key holding plaintext: refused, and the
      // record the store holds stays as it is.
      const changed = [{ ...read[0], tenantToken: randomUUID() }] as unknown as DatabaseConnection[];
      await expect(provider.setCollection("u", "connections", changed)).rejects.toBeInstanceOf(ConnectionsPartlyStored);
      const added = [{ ...read[0], accessToken: randomUUID() }] as unknown as DatabaseConnection[];
      await expect(provider.setCollection("u", "connections", added)).rejects.toBeInstanceOf(ConnectionsPartlyStored);
      expect(store.row("u", "connections")).toBe(before);
      expect(overStored).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
    }
  });

  /** A list of a connection that can be stored and one whose engine nothing here serves, with a typed password. */
  const mixedList = () =>
    [
      connection,
      { ...connection, id: "a1", name: "Archive", type: "acmeaway", region: "eu-1", password: randomUUID() },
    ] as unknown as DatabaseConnection[];

  test("a list with a connection that cannot be stored is written without it, and then the write says which one", async () => {
    const store = new MemoryStorageProvider();
    const provider = await ready(store);

    const raised = await provider.setCollection("u", "connections", mixedList()).catch((error: unknown) => error);

    const written = JSON.parse(store.row("u", "connections") ?? "[]") as DatabaseConnection[];
    expect(written.map(({ id }) => id)).toEqual(["c1"]);
    expect(written[0]?.password).toStartWith("v2:");
    expect(raised).toBeInstanceOf(ConnectionsPartlyStored);
    const { refused, message, detail } = raised as ConnectionsPartlyStored;
    expect(refused.map(({ id, reason, stored }) => ({ id, reason, stored }))).toEqual([
      { id: "a1", reason: "engine-unserved", stored: false },
    ]);
    expect(message).toBe(refused[0]?.message as string);
    expect(detail).toStartWith("connections[1] cannot be stored: its engine acmeaway is not served here");
  });

  test("the message of a partly stored list is the first connection's, with the number of the others", () => {
    const refused = ["One.", "Two.", "Three."].map((message, index) => ({
      id: `c${index}`,
      reason: "not-text" as const,
      stored: false,
      message,
    }));

    expect(new ConnectionsPartlyStored(refused.slice(0, 1), "").message).toBe("One.");
    expect(new ConnectionsPartlyStored(refused.slice(0, 2), "").message).toBe("One. 1 more connection was not stored.");
    expect(new ConnectionsPartlyStored(refused, "").message).toBe("One. 2 more connections were not stored.");
  });

  test("a store that does not commit a partly refused list rejects with its own failure", async () => {
    const lost = new Error("could not commit");
    const provider = await ready(
      stubProvider({
        mergeOverStoredConnections: async (_userId, connections) => {
          connections(null);
          throw lost;
        },
      }),
    );

    await expect(provider.setCollection("u", "connections", mixedList())).rejects.toBe(lost);
  });

  test("a refused connection no answer could name refuses the list, and nothing is written", async () => {
    const store = new MemoryStorageProvider();
    const provider = await ready(store);
    const [good, away] = mixedList();

    await expect(
      provider.setCollection("u", "connections", [good, { ...away, id: "" }] as DatabaseConnection[]),
    ).rejects.toBeInstanceOf(ConnectionWriteRefused);
    expect(store.row("u", "connections")).toBeUndefined();
  });

  test("the write opens a held version 1 value only while the store accepts version 1", async () => {
    const pkg = admittedFor(
      "acme-storeclasses",
      admittedManifest(
        "acmestoreclasses",
        withDeclaredFields([{ name: "plannedRoute", class: "identity", cacheKey: false }]),
      ),
    );
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmestoreclasses", { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] }),
    ]);
    const secret = randomUUID();
    // A record as the release before envelope v2 stored it, read while its engine is away and written back once it
    // is served.
    const record = {
      ...connection,
      id: "d3",
      type: "acmestoreclasses",
      plannedRoute: `route-${randomUUID()}`,
      password: sealVersionOne(secret),
    };
    const echo = async (marker: string | undefined) => {
      forgetServerCatalog();
      const store = new MemoryStorageProvider();
      store.marker = marker;
      store.putRow("u", "connections", JSON.stringify([record]));
      const provider = await ready(store);
      const stale = (await provider.getCollection("u", "connections")) ?? [];
      installServerCatalog(composeServerCatalog([pkg], [], register));
      const before = store.row("u", "connections");
      await provider.setCollection("u", "connections", stale);
      return { store, provider, before };
    };
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      // Retired: the held value is not opened, and the row is written byte for byte.
      const retired = await echo("v2");
      expect(retired.store.row("u", "connections")).toBe(retired.before);

      // Accepted: the held value is opened as a read opens it and sealed for the record as written.
      const accepted = await echo(undefined);
      const [stored] = JSON.parse(accepted.store.row("u", "connections") ?? "[]") as Record<string, string>[];
      expect(stored?.password).toStartWith("v2:");
      expect(((await accepted.provider.getCollection("u", "connections")) ?? [])[0]?.password).toBe(secret);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("control 3.1: passkeys", () => {
  test("passes a sign-in conflict through unchanged", async () => {
    const conflict = new PasskeySignInConflict("account_changed");
    const recordPasskeySignIn = mock(async () => {
      throw conflict;
    });
    const wrapped = withCredentialEncryption(stubProvider({ recordPasskeySignIn } as never));

    await expect(wrapped.recordPasskeySignIn({ id: "pk-1" } as never)).rejects.toBe(conflict);
  });

  test("passes every passkey method through unchanged", async () => {
    // Nothing passkey-related is sealed: a public key, a user handle and a name are not secrets.
    const results = {
      listPasskeys: [{ id: "pk-1" }],
      countPasskeys: new Map([["ada@example.com", 1]]),
      getPasskeyUserHandle: "handle",
      findPasskey: { passkey: { id: "pk-1" }, userHandle: "handle" },
      insertPasskey: undefined,
      recordPasskeySignIn: undefined,
      renamePasskey: true,
      deletePasskey: undefined,
    };
    const mocks = Object.fromEntries(Object.entries(results).map(([name, value]) => [name, mock(async () => value)]));
    const updateAccount = mock(async () => 3);
    const wrapped = withCredentialEncryption(stubProvider({ ...mocks, updateAccount } as never));
    const registration = { passkey: { id: "pk-1" }, userHandle: "handle" } as never;
    const signIn = {
      id: "pk-1",
      email: "ada@example.com",
      expectedSessionVersion: 3,
      expectedRole: "user",
      signCount: 2,
    } as never;
    const removal = { email: "ada@example.com", id: "pk-1" } as never;

    expect(await wrapped.listPasskeys("ada@example.com")).toBe(results.listPasskeys as never);
    expect(await wrapped.countPasskeys()).toBe(results.countPasskeys);
    expect(await wrapped.getPasskeyUserHandle("ada@example.com")).toBe("handle");
    expect(await wrapped.findPasskey("cred-1")).toBe(results.findPasskey as never);
    expect(await wrapped.insertPasskey(registration)).toBeUndefined();
    expect(await wrapped.recordPasskeySignIn(signIn)).toBeUndefined();
    expect(await wrapped.renamePasskey("ada@example.com", "pk-1", "Laptop")).toBe(true);
    expect(await wrapped.deletePasskey(removal)).toBeUndefined();

    expect(mocks.listPasskeys).toHaveBeenCalledWith("ada@example.com");
    expect(mocks.countPasskeys).toHaveBeenCalledWith();
    expect(mocks.getPasskeyUserHandle).toHaveBeenCalledWith("ada@example.com");
    expect(mocks.findPasskey).toHaveBeenCalledWith("cred-1");
    expect(mocks.insertPasskey).toHaveBeenCalledWith(registration);
    expect(mocks.recordPasskeySignIn).toHaveBeenCalledWith(signIn);
    expect(mocks.renamePasskey).toHaveBeenCalledWith("ada@example.com", "pk-1", "Laptop");
    expect(mocks.deletePasskey).toHaveBeenCalledWith(removal);

    const account = {
      email: "ada@example.com",
      passwordHash: "scrypt$hash",
      role: "user" as const,
      totpSecret: null,
      totpPending: null,
      disabled: false,
      sessionVersion: 1,
      createdAt: "t",
      updatedAt: "t",
    };
    const options = { expected: { sessionVersion: 1, updatedAt: "t" }, clearPasskeys: true };
    expect(await wrapped.updateAccount({ ...account, sessionVersion: 2 }, options)).toBe(3);
    expect(updateAccount).toHaveBeenCalledWith({ ...account, sessionVersion: 2 }, options);
  });
});

describe("the settings tables", () => {
  test("every method hands the inner store the arguments it got, and the caller the answer it got", async () => {
    const row = { version: 2, document: "d", signature: "s" };
    const results = {
      readNewestSettings: { newest: row, sealed: { A_NAME: "sealed" } },
      listSettingsVersions: [row],
      readSettingsVersion: row,
      saveSettings: undefined,
      storeRoleIsSuperuser: true,
    };
    const mocks = Object.fromEntries(Object.entries(results).map(([name, value]) => [name, mock(async () => value)]));
    const wrapped = withCredentialEncryption(stubProvider(mocks as never));
    const save = { base: 2, document: "d", signature: "s", seal: { A_NAME: "sealed" }, remove: ["B_NAME"] };
    const sent = structuredClone(save);

    expect(await wrapped.readNewestSettings()).toBe(results.readNewestSettings);
    expect(await wrapped.listSettingsVersions(20)).toBe(results.listSettingsVersions);
    expect(await wrapped.readSettingsVersion(2)).toBe(row);
    expect(await wrapped.saveSettings(save)).toBeUndefined();
    expect(await wrapped.storeRoleIsSuperuser()).toBe(true);

    expect(mocks.readNewestSettings.mock.calls as unknown[]).toEqual([[]]);
    expect(mocks.listSettingsVersions.mock.calls as unknown[]).toEqual([[20]]);
    expect(mocks.readSettingsVersion.mock.calls as unknown[]).toEqual([[2]]);
    expect(mocks.saveSettings.mock.calls as unknown[]).toEqual([[sent]]);
    expect(mocks.storeRoleIsSuperuser.mock.calls as unknown[]).toEqual([[]]);
  });
});

describe("control 3.1: the envelope state", () => {
  test("initialize reads the store's envelope state once, and a store that still accepts v1 says so once", async () => {
    const inner = stubProvider({
      readEnvelopeState: mock(async () => "v1-accepted"),
      getAccount: mock(async () => null),
    } as never);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const provider = await ready(inner);
      await provider.getAllData("u");
      await provider.getCollection("u", "connections");
      await provider.getAccount("ada@example.com");

      expect(inner.readEnvelopeState).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.filter((call) => call[0] === V1_ACCEPTED_WARNING)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("the version 1 warning names the whole order in two starts: back up, re-seal without the requirement, then the requirement without the re-seal", () => {
    const order = [
      "back up the store",
      "start once with STORAGE_ENCRYPTION_RESEAL=true and without STORAGE_ENCRYPTION_REQUIRE_V2",
      "then remove STORAGE_ENCRYPTION_RESEAL, set STORAGE_ENCRYPTION_REQUIRE_V2=true and start again",
    ];
    const at = order.map((step) => V1_ACCEPTED_WARNING.indexOf(step));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(V1_ACCEPTED_WARNING).not.toContain("STORAGE_ENCRYPTION_RESEAL=true and STORAGE_ENCRYPTION_REQUIRE_V2=true");
  });

  test("a store that retired v1 says once, at initialize, that only its row holds the retirement and how to require version 2", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const provider = await ready(stubProvider({ getAccount: mock(async () => null) } as never));
      await provider.getAllData("u");
      await provider.getAccount("ada@example.com");

      const calls = warn.mock.calls.map((call) => call[0]);
      expect(calls.filter((line) => line === V1_ACCEPTED_WARNING)).toHaveLength(0);
      expect(calls.filter((line) => line === RETIRED_IN_STORE_WARNING)).toHaveLength(1);
      expect(RETIRED_IN_STORE_WARNING).toContain("credential_envelope");
      expect(RETIRED_IN_STORE_WARNING).toContain("set STORAGE_ENCRYPTION_REQUIRE_V2=true and start again");
      expect(RETIRED_IN_STORE_WARNING).toContain("(docs/STORAGE.md, Requiring version 2)");
      // A store created from nothing records the same row a re-seal writes, so the line holds for an operator who never
      // ran a re-seal: it names no re-seal step. With STORAGE_ENCRYPTION_RESEAL set, the boot step logs its own removal
      // line (src/lib/storage/reseal-at-boot.ts).
      expect(RETIRED_IN_STORE_WARNING).not.toContain("STORAGE_ENCRYPTION_RESEAL");
      expect(RETIRED_IN_STORE_WARNING).not.toContain("Re-sealing the store");
    } finally {
      warn.mockRestore();
    }
  });

  test("two copies of the module, as Next.js bundles the instrumentation apart from the route handlers, log each line once between them", async () => {
    // Each copy has module state of its own, and each opens the store through a provider of its own.
    const [boot, route] = (await Promise.all(
      ["boot", "route"].map((copy) => import(`@/lib/storage/encrypting-provider?copy=${copy}`)),
    )) as [EncryptingProviderModule, EncryptingProviderModule];
    const accepting = () => stubProvider({ readEnvelopeState: mock(async () => "v1-accepted") } as never);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await boot.withCredentialEncryption(accepting()).initialize();
      await route.withCredentialEncryption(accepting()).initialize();
      expect(warn.mock.calls.map((call) => call[0])).toEqual([V1_ACCEPTED_WARNING]);

      // A re-seal at boot retires version 1 before the first request, so the other line holds from then on.
      await route.withCredentialEncryption(stubProvider()).initialize();
      await boot.withCredentialEncryption(stubProvider()).initialize();
      expect(warn.mock.calls.map((call) => call[0])).toEqual([V1_ACCEPTED_WARNING, RETIRED_IN_STORE_WARNING]);
    } finally {
      warn.mockRestore();
    }
  });

  test("with STORAGE_ENCRYPTION_REQUIRE_V2 set and the store retired, initialize says nothing and v1 and unsealed values are refused as retired", async () => {
    process.env.STORAGE_ENCRYPTION_REQUIRE_V2 = "true";
    const store = new MemoryStorageProvider();
    store.marker = "v2";
    store.putRow(
      "u",
      "connections",
      JSON.stringify([
        { ...connection, id: "c1", password: sealVersionOne(randomUUID()) },
        { ...connection, id: "c2", password: randomUUID() },
      ]),
    );
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const provider = await ready(store);
      const initWarnings = warn.mock.calls.map((call) => call[0]);
      const read = (await provider.getCollection("u", "connections")) ?? [];

      expect(initWarnings).toEqual([]);
      expect(read.map((record) => "password" in record)).toEqual([false, false]);
      expect(ownWarnings(warn)[0]).toContain("c1 password (retired), c2 password (retired)");
    } finally {
      warn.mockRestore();
    }
  });

  test("with STORAGE_ENCRYPTION_REQUIRE_V2 set, a store with no marker fails initialize by name, whether or not a re-seal is asked for", async () => {
    process.env.STORAGE_ENCRYPTION_REQUIRE_V2 = "1";
    for (const reseal of [undefined, "off", "true", "leave-unopened"]) {
      if (reseal === undefined) delete process.env.STORAGE_ENCRYPTION_RESEAL;
      else process.env.STORAGE_ENCRYPTION_RESEAL = reseal;
      const inner = stubProvider({ readEnvelopeState: mock(async () => "v1-accepted") as never });
      const provider = withCredentialEncryption(inner);

      // oxlint-disable-next-line no-await-in-loop -- each setting initializes on its own, one after another.
      const failure = await provider.initialize().then(
        () => "initialized",
        (error: Error) => error.message,
      );

      expect({ reseal, failure }).toEqual({ reseal, failure: VERSION_TWO_NOT_RECORDED });
      // oxlint-disable-next-line no-await-in-loop -- each setting initializes on its own, one after another.
      await expect(provider.getAllData("u")).rejects.toThrow("before initialize");
      expect(inner.getAllData).not.toHaveBeenCalled();
    }
  });

  test("an invalid STORAGE_ENCRYPTION_REQUIRE_V2 fails initialize by name before the store is opened", async () => {
    process.env.STORAGE_ENCRYPTION_REQUIRE_V2 = "yes";
    const inner = stubProvider();

    await expect(withCredentialEncryption(inner).initialize()).rejects.toThrow(
      'STORAGE_ENCRYPTION_REQUIRE_V2 is invalid: got "yes"',
    );
    expect(inner.initialize).not.toHaveBeenCalled();
  });

  test("a read before initialize is refused", async () => {
    const provider = withCredentialEncryption(stubProvider({ getAccount: mock(async () => null) } as never));

    await expect(provider.getAllData("u")).rejects.toThrow("before initialize");
    await expect(provider.getCollection("u", "connections")).rejects.toThrow("before initialize");
    await expect(provider.getAccount("ada@example.com")).rejects.toThrow("before initialize");
    await expect(provider.listAccounts()).rejects.toThrow("before initialize");
  });

  test("a connection list written before initialize is refused", async () => {
    const inner = stubProvider();
    const provider = withCredentialEncryption(inner);

    await expect(provider.setCollection("u", "connections", [connection])).rejects.toThrow(
      "Stored credentials were read or written before initialize",
    );
    expect(inner.mergeOverStoredConnections).not.toHaveBeenCalled();
  });

  test("an initialize whose state read fails fails by name", async () => {
    const refusal = new Error("Unknown credential envelope marker v9");
    const inner = stubProvider({
      readEnvelopeState: mock(async () => {
        throw refusal;
      }) as never,
    });

    await expect(withCredentialEncryption(inner).initialize()).rejects.toBe(refusal);
  });

  test("readEnvelopeState is the inner store's answer", async () => {
    const inner = stubProvider({ readEnvelopeState: mock(async () => "v1-accepted") as never });
    const provider = await ready(inner);

    expect(await provider.readEnvelopeState()).toBe("v1-accepted");
    expect(inner.readEnvelopeState).toHaveBeenCalledTimes(2);
  });

  test("rewriteStoredCredentials reaches the inner store, and from then on this process reads v1 as retired", async () => {
    const store = new MemoryStorageProvider();
    const legacy = { ...connection, password: sealVersionOne(randomUUID()) };
    store.putRow("u", "connections", JSON.stringify([legacy]));
    const provider = await ready(store);
    expect(((await provider.getCollection("u", "connections")) ?? [])[0].password).toBeDefined();

    const rewrite = { connections: () => null, factors: () => null, beforeRetire: () => {} };
    const result = await provider.rewriteStoredCredentials(rewrite, "pre-reseal-x");

    expect(result).toEqual({ kind: "rewritten", backup: "memory:pre-reseal-x" });
    expect(store.backups.map(({ label }) => label)).toEqual(["pre-reseal-x"]);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const read = (await provider.getCollection("u", "connections")) ?? [];
      expect("password" in read[0]).toBe(false);
      expect(ownWarnings(warn)[0]).toContain("c1 password (retired)");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("control 3.1: the binding through the decorator", () => {
  test("an identity field edited through setCollection re-seals the value, which opens for the new record", async () => {
    const store = new MemoryStorageProvider();
    store.marker = "v2";
    const provider = await ready(store);
    const secret = randomUUID();
    await provider.setCollection("u", "connections", [{ ...connection, password: secret }]);
    const [read] = (await provider.getCollection("u", "connections")) ?? [];
    const sealedBefore = JSON.parse(store.row("u", "connections") ?? "[]")[0].password;

    await provider.setCollection("u", "connections", [{ ...read, host: "replica.internal" }]);

    const sealedAfter = JSON.parse(store.row("u", "connections") ?? "[]")[0].password;
    expect(sealedAfter).not.toBe(sealedBefore);
    expect(sealedAfter).toStartWith("v2:");
    expect(((await provider.getCollection("u", "connections")) ?? [])[0].password).toBe(secret);
  });

  test("re-saving an unchanged record keeps a v2 value byte for byte", async () => {
    const store = new MemoryStorageProvider();
    const provider = await ready(store);
    await provider.setCollection("u", "connections", [{ ...connection, password: randomUUID() }]);
    const before = store.row("u", "connections");

    // The record exactly as the store holds it, sealed value included: nothing about it changed, so nothing is sealed.
    await provider.setCollection("u", "connections", JSON.parse(before ?? "[]"));

    expect(store.row("u", "connections")).toBe(before);
  });

  test("a write seals for the owner of the row it writes", async () => {
    const store = new MemoryStorageProvider();
    const provider = await ready(store);
    const secret = randomUUID();

    await provider.setCollection("alice", "connections", [{ ...connection, password: secret }]);

    const stored = JSON.parse(store.row("alice", "connections") ?? "[]")[0].password;
    expect(stored).toStartWith("v2:");
    expect(stored).not.toBe(sealedFor("bob", connection, secret));
    expect(((await provider.getCollection("alice", "connections")) ?? [])[0].password).toBe(secret);
    store.putRow("bob", "connections", store.row("alice", "connections") ?? "");
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect("password" in ((await provider.getCollection("bob", "connections")) ?? [])[0]).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test("a read names every omitted value with its connection, field and reason in one line", async () => {
    const store = new MemoryStorageProvider();
    store.marker = "v2";
    const envelope = sealedFor("u", connection, randomUUID());
    store.putRow(
      "u",
      "connections",
      JSON.stringify([
        { ...connection, id: "c2", password: envelope },
        {
          ...connection,
          id: "c3",
          password: sealVersionOne(randomUUID()),
          agentUser: "ro",
          agentPassword: randomUUID(),
        },
      ]),
    );
    const provider = await ready(store);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await provider.getAllData("u");

      const calls = ownWarnings(warn);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("3 field(s) were omitted");
      expect(calls[0]).toContain("c2 password (unopenable), c3 password (retired), c3 agentPassword (retired)");
      expect(calls[0]).toContain("BEFORE the app writes again");
      expect(calls[0]).toContain("STORAGE_ENCRYPTION_RESEAL");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("a stored connections row whose text does not parse", () => {
  test("refuses the write that would replace it, and leaves the row as it is", async () => {
    const store = new MemoryStorageProvider();
    const provider = await ready(store);
    // A row cut short, as a torn write or an edit by hand leaves it, still holding a value nobody may read back.
    const held = randomUUID();
    const unparsed = `[{"id":"c1","type":"postgres","password":"${held}`;
    store.putRow("u", "connections", unparsed);
    const raised = await provider.setCollection("u", "connections", [{ ...connection, password: randomUUID() }]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(raised).toBeInstanceOf(StoredConnectionsUnreadable);
    expect((raised as StoredConnectionsUnreadable).message).toBe(STORED_CONNECTIONS_UNREADABLE_SENTENCE);
    expect((raised as StoredConnectionsUnreadable).userId).toBe("u");
    // The sentence names the row and never what it holds.
    expect(STORED_CONNECTIONS_UNREADABLE_SENTENCE).not.toContain(held);
    expect(store.row("u", "connections")).toBe(unparsed);
    // Another user's list, with no stored row of its own, is written as before.
    await provider.setCollection("v", "connections", [{ ...connection, password: randomUUID() }]);
    expect(store.row("v", "connections")).toStartWith("[");
  });
});

describe("control 3.1: the warning", () => {
  test("gives the cause and the remedy of each reason present: retired, mixed, not-text and unbindable", async () => {
    const store = new MemoryStorageProvider();
    store.marker = "v2";
    let deep: unknown = "x";
    for (let level = 0; level < 100; level++) deep = { inner: deep };
    const envelope = sealedFor("u", connection, randomUUID());
    store.putRow(
      "u",
      "connections",
      JSON.stringify([
        null,
        {
          ...connection,
          password: envelope,
          connectionString: randomUUID(),
          privateKeyPassphrase: Number.parseInt("7", 10),
        },
        { ...connection, id: "c2", host: deep, password: randomUUID() },
        { ...connection, id: "c3", password: sealVersionOne(randomUUID()) },
      ]),
    );
    const provider = await ready(store);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const data = await provider.getAllData("u");

      expect(data.connections?.[0]).toBeNull();
      const calls = ownWarnings(warn);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain(
        "c1 privateKeyPassphrase (not-text), c1 connectionString (mixed), c2 password (unbindable), c3 password (retired)",
      );
      expect(calls[0]).toContain(
        "deleting the store's storage_meta row credential_envelope with every server stopped and re-sealing under the key that sealed it in one start with STORAGE_ENCRYPTION_RESEAL set and STORAGE_ENCRYPTION_REQUIRE_V2 not set, then setting STORAGE_ENCRYPTION_REQUIRE_V2 again",
      );
      expect(calls[0]).toContain("or because STORAGE_ENCRYPTION_REQUIRE_V2 is set");
      expect(calls[0]).toContain("One a re-seal run with leave-unopened left");
      expect(calls[0]).toContain("A value marked mixed is a version 1 or unsealed value");
      expect(calls[0]).toContain("A value marked not-text is a number, a boolean, a list or an object");
      expect(calls[0]).toContain("A value marked unbindable belongs to a connection");
      expect(calls[0]).not.toContain("BEFORE the app writes again");
    } finally {
      warn.mockRestore();
    }
  });

  test("names each loss and the recovery action exactly once per read", async () => {
    const sealed = sealedFor("u", connection, randomUUID());
    const inner = stubProvider({
      getAllData: mock(async () => ({
        connections: [
          { ...connection, password: sealed },
          { ...connection, id: 7, password: sealed },
        ],
      })) as never,
    });
    const provider = await ready(inner);

    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await provider.getAllData("u");

      const calls = ownWarnings(warn);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain(UNDECRYPTABLE_WARNING_PREFIX);
      expect(calls[0]).toContain("2 field(s)");
      expect(calls[0]).toContain("c1 password (unopenable), 7 password (unopenable)");
      expect(calls[0]).toContain("BEFORE the app writes again");
      expect(calls[0]).not.toContain("STORAGE_ENCRYPTION_RESEAL");
    } finally {
      warn.mockRestore();
    }
  });

  test("stays silent when everything opened, so the line means something when it appears", async () => {
    const inner = stubProvider({
      getAllData: mock(async () => ({
        connections: [{ ...connection, password: sealedFor("u", connection, randomUUID()) }],
      })) as never,
    });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await (await ready(inner)).getAllData("u");

      expect(ownWarnings(warn)).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  test("also fires on the single-collection read path, not only on getAllData", async () => {
    const sealed = sealedFor("u", connection, randomUUID());
    const inner = stubProvider({ getCollection: mock(async () => [{ ...connection, password: sealed }]) as never });
    const provider = await ready(inner);

    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await provider.getCollection("u", "connections");

      expect(ownWarnings(warn)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("control 3.1: readConnections", () => {
  test("returns the opened connections and every omitted value, and reports them to the log once", async () => {
    const opens = { ...connection, id: "c2", password: sealedFor("u", { ...connection, id: "c2" }, "kept") };
    const rotated = sealedFor("u", connection, randomUUID());
    const store = new MemoryStorageProvider();
    store.marker = "v2";
    const provider = withCredentialEncryption(store);
    await provider.initialize();
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    store.putRow(
      "u",
      "connections",
      JSON.stringify([
        { ...connection, password: rotated },
        { ...opens, password: sealedFor("u", opens, "kept") },
      ]),
    );
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const read = await provider.readConnections("u");

      expect(read.connections.map((record) => [record.id, record.password])).toEqual([
        ["c1", undefined],
        ["c2", "kept"],
      ]);
      expect(read.omitted).toEqual([{ id: "c1", path: "password", reason: "unopenable" }]);
      const calls = ownWarnings(warn);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("c1 password (unopenable)");
    } finally {
      warn.mockRestore();
    }
  });

  test("an owner with no row reads no connection and omits nothing", async () => {
    const provider = withCredentialEncryption(new MemoryStorageProvider());
    await provider.initialize();

    expect(await provider.readConnections("nobody")).toEqual({ connections: [], omitted: [] });
  });

  test("getCollection of connections still returns the connections alone", async () => {
    const store = new MemoryStorageProvider();
    const provider = withCredentialEncryption(store);
    await provider.initialize();
    await provider.setCollection("u", "connections", [{ ...connection, password: "kept" }]);

    const read = await provider.getCollection("u", "connections");

    expect(read?.map((record) => record.password)).toEqual(["kept"]);
  });
});

describe("control 3.1: account factors", () => {
  const account = (overrides: Partial<StoredAccount> = {}): StoredAccount => ({
    email: "ada@example.com",
    passwordHash: "scrypt$hash",
    role: "admin" as const,
    totpSecret: TOTP_SECRET,
    totpPending: TOTP_PENDING,
    disabled: false,
    sessionVersion: 7,
    createdAt: "t",
    updatedAt: "t",
    ...overrides,
  });

  test("account rows pass through, except the second-factor secrets, which are sealed at rest", async () => {
    const stored: StoredAccount[] = [];
    const insertAccount = mock(async (row: StoredAccount) => {
      stored.push(row);
    });
    const updateAccount = mock(async (row: StoredAccount, _options: AccountUpdateOptions) => {
      stored.push(row);
      return 0;
    });
    const deleteAccount = mock(async () => {});
    const inner = stubProvider({
      insertAccount,
      updateAccount,
      deleteAccount,
      listAccounts: mock(async () => stored),
      getAccount: mock(async () => stored[0] ?? null),
    } as never);
    const wrapped = await ready(inner);
    const row = account();

    await wrapped.insertAccount(row);
    await wrapped.updateAccount({ ...row, totpPending: null }, { expected: row, keepEnabledAdmin: true });
    await wrapped.deleteAccount(row.email, { keepEnabledAdmin: true });

    // What reached the store: no plaintext secret, everything else as given.
    expect(JSON.stringify(stored)).not.toContain(TOTP_SECRET);
    expect(JSON.stringify(stored)).not.toContain(TOTP_PENDING);
    expect(stored[0].totpSecret).toStartWith("v2:");
    expect(stored[0].totpPending).toStartWith("v2:");
    expect(stored[1].totpPending).toBeNull();
    expect({ ...stored[0], totpSecret: null, totpPending: null }).toEqual({
      ...row,
      totpSecret: null,
      totpPending: null,
    });
    expect(updateAccount.mock.calls[0][1]).toEqual({ expected: row, keepEnabledAdmin: true });
    expect(deleteAccount).toHaveBeenCalledWith(row.email, { keepEnabledAdmin: true });

    // What a caller reads back: the secrets open again.
    expect(await wrapped.getAccount(row.email)).toEqual(row);
    expect((await wrapped.listAccounts()).map((read) => read.totpSecret)).toEqual([TOTP_SECRET, TOTP_SECRET]);
  });

  test("a stored factor the key cannot open reads as an unusable secret, never as no factor", async () => {
    const row = account({
      totpSecret: sealSecret(TOTP_SECRET, accountBinding("ada@example.com").field("totpSecret")),
      totpPending: null,
    });
    const inner = stubProvider({ getAccount: mock(async () => row), listAccounts: mock(async () => [row]) } as never);
    const provider = await ready(inner);

    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    resetStorageEncryptionKey();
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const read = await provider.getAccount(row.email);
      // Still a factor, so login keeps asking for a code, and no code opens it.
      expect(read?.totpSecret).not.toBeNull();
      expect(verifyTotp(read?.totpSecret ?? "", "000000")).toBeNull();
      expect((await provider.listAccounts())[0].totpSecret).toBe(read?.totpSecret ?? "");
      expect(error.mock.calls.map((call) => String(call[0])).join("\n")).toContain("ada@example.com");
    } finally {
      error.mockRestore();
    }
  });

  test("a factor moved to another account reads as unusable and is named", async () => {
    const store = new MemoryStorageProvider();
    const provider = await ready(store);
    await provider.insertAccount(account());
    await provider.insertAccount(account({ email: "bob@example.com", totpSecret: null, totpPending: null }));
    const ada = store.accounts.get("ada@example.com")!;
    store.accounts.set("bob@example.com", { ...store.accounts.get("bob@example.com")!, totpSecret: ada.totpSecret });
    store.accounts.set("ada@example.com", { ...ada, totpSecret: ada.totpPending, totpPending: ada.totpSecret });

    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const bob = await provider.getAccount("bob@example.com");
      const swapped = await provider.getAccount("ada@example.com");

      expect(bob?.totpSecret).toBe("!unopenable");
      expect([swapped?.totpSecret, swapped?.totpPending]).toEqual(["!unopenable", "!unopenable"]);
      const lines = error.mock.calls.map((call) => String(call[0]));
      expect(lines.some((line) => line.includes("bob@example.com") && line.includes("unopenable"))).toBe(true);
    } finally {
      error.mockRestore();
    }
  });

  test("a v1 factor opens while v1 is accepted and reads as unusable once it is retired", async () => {
    const row = account({ totpSecret: sealVersionOne(TOTP_SECRET), totpPending: TOTP_PENDING });
    const accepted = await ready(
      stubProvider({
        getAccount: mock(async () => row),
        readEnvelopeState: mock(async () => "v1-accepted"),
      } as never),
    );
    const retired = await ready(stubProvider({ getAccount: mock(async () => row) } as never));

    expect(await accepted.getAccount(row.email)).toEqual({ ...row, totpSecret: TOTP_SECRET });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const read = await retired.getAccount(row.email);
      expect([read?.totpSecret, read?.totpPending]).toEqual(["!unopenable", "!unopenable"]);
      expect(error.mock.calls.map((call) => String(call[0])).join("\n")).toContain("(retired)");
    } finally {
      error.mockRestore();
    }
  });

  test("a factor stored before sealing existed is read as it is while v1 is accepted", async () => {
    const row = account({ totpPending: null });
    const inner = stubProvider({
      getAccount: mock(async () => row),
      readEnvelopeState: mock(async () => "v1-accepted"),
    } as never);
    expect((await (await ready(inner)).getAccount(row.email))?.totpSecret).toBe(TOTP_SECRET);
  });
});

describe("a move between owners", () => {
  const MOVE = {
    legacyKey: "chef@example.test",
    subject: "s1",
    decidedAt: "2026-12-16T00:00:00.000Z",
    decidedBy: null,
    onlyUncontested: true,
    omitUnreadable: false,
  };

  // tests/unit/lib/storage/providers/sqlite-owner-claims.test.ts runs the move itself over a real store.
  test("is refused before initialize, and without usable key material, before the store is asked", async () => {
    const moveResealedOwnerRows = mock(async () => ({}));
    const inner = stubProvider({ moveResealedOwnerRows } as never);
    await expect(withCredentialEncryption(inner).moveOwnerRows(MOVE)).rejects.toThrow("before initialize");

    const provider = withCredentialEncryption(inner);
    await provider.initialize();
    process.env.STORAGE_ENCRYPTION_KEY = "short";
    resetStorageEncryptionKey();
    await expect(provider.moveOwnerRows(MOVE)).rejects.toThrow("STORAGE_ENCRYPTION_KEY is too short");
    expect(moveResealedOwnerRows).not.toHaveBeenCalled();
  });
});
