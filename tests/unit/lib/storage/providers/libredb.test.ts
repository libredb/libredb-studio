import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetStorageLocation } from "@/lib/data-dir";
import { logger } from "@/lib/logger";
import * as createdBy from "@/lib/storage/created-by";
import * as firstVersion from "@/lib/storage/first-version";
import { ACCOUNTS, PASSKEY_USERS, STORAGE_META, USER_STORAGE } from "@/lib/storage/document-tables";
import { LibreDBStorageProvider } from "@/lib/storage/providers/libredb";
import {
  AccountWriteConflict,
  LastAdminError,
  type StoredAccount,
  type StoredCredentialRewrite,
} from "@/lib/storage/types";
import { insideStore, openLibreDbStore } from "../../../../helpers/libredb-store";
import { withStudioVersion } from "../../../../helpers/studio-version";

// What the store contracts (libredb-contracts.test.ts) leave open, over a real file: the collections, the accounts, the
// envelope state, the re-seal and the file itself.

const LABEL = "pre-reseal-20261122T053000Z";

function account(email: string, over: Partial<StoredAccount> = {}): StoredAccount {
  return {
    email,
    passwordHash: "scrypt$hash",
    role: "user",
    totpSecret: null,
    totpPending: null,
    disabled: false,
    sessionVersion: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

let store: Awaited<ReturnType<typeof openLibreDbStore<LibreDBStorageProvider>>>;
let provider: LibreDBStorageProvider;
let warnings: ReturnType<typeof spyOn>;

beforeEach(async () => {
  warnings = spyOn(logger, "warn").mockImplementation(() => {});
  store = await openLibreDbStore((each) => each);
  provider = store.provider;
});

afterEach(async () => {
  await store.close();
  warnings.mockRestore();
});

/** Writes a `user_storage` row as `data`, whatever it is. */
function plant(owner: string, collection: string, data: string): void {
  insideStore(store.file, (tx) =>
    USER_STORAGE.put(tx, { user_id: owner, collection, data, updated_at: "2026-01-01T00:00:00.000Z" }),
  );
}

function storedRow(owner: string, collection: string) {
  return insideStore(store.file, (tx) => USER_STORAGE.get(tx, owner, collection));
}

describe("LibreDB storage: the collections", () => {
  test("each user has their own, and one that was never saved is null", async () => {
    await provider.setCollection("ada", "history", [{ id: "h1" }] as never);
    await provider.setCollection("ada", "connections", [{ id: "c1" }] as never);
    // An owner whose name begins with another's is no part of it.
    await provider.setCollection("ada@example.com", "history", [{ id: "h2" }] as never);
    expect(await provider.getAllData("ada")).toEqual({ connections: [{ id: "c1" }], history: [{ id: "h1" }] } as never);
    expect(await provider.getCollection("ada@example.com", "history")).toEqual([{ id: "h2" }] as never);
    expect(await provider.getCollection("ada@example.com", "connections")).toBeNull();
    expect(await provider.getAllData("nobody")).toEqual({});
  });

  test("a save writes exactly JSON.stringify of what it was given over what was there, with the time of the save", async () => {
    await provider.setCollection("ada", "connections", [{ id: "old" }] as never);
    const data = [{ id: "c1", name: "Grün 🌱", password: undefined, port: 5432 }];
    const before = new Date().toISOString();
    await provider.setCollection("ada", "connections", data as never);
    const row = storedRow("ada", "connections")!;
    expect(row.data).toBe(JSON.stringify(data));
    expect(row.updated_at >= before && row.updated_at <= new Date().toISOString()).toBe(true);
  });

  test("a row whose text is no JSON is left out with a warning, and the others are still read", async () => {
    await provider.setCollection("ada", "history", []);
    plant("ada", "connections", '[{"id":"c1"');
    expect(await provider.getCollection("ada", "connections")).toBeNull();
    expect(await provider.getAllData("ada")).toEqual({ history: [] });
    expect(warnings.mock.calls).toEqual([
      ["Corrupted data in storage collection", { provider: "libredb", collection: "connections" }],
      ["Skipping corrupted storage data", { provider: "libredb", collection: "connections" }],
    ]);
  });

  test("mergeOverStoredConnections hands over the text as stored, or null, and writes the list it gets back", async () => {
    const seen: (string | null)[] = [];
    await provider.mergeOverStoredConnections("ada", (stored) => {
      seen.push(stored);
      return [{ id: "c1" }] as never;
    });
    await provider.mergeOverStoredConnections("ada", (stored) => {
      seen.push(stored);
      return [{ id: "c1" }, { id: "c2" }] as never;
    });
    expect(seen).toEqual([null, '[{"id":"c1"}]']);
    expect(await provider.getCollection("ada", "connections")).toEqual([{ id: "c1" }, { id: "c2" }] as never);
  });

  test("a merge that throws writes nothing", async () => {
    await provider.setCollection("ada", "connections", [{ id: "c1" }] as never);
    const refusal = new Error("one of them cannot be saved");
    const merge = provider.mergeOverStoredConnections("ada", () => {
      throw refusal;
    });
    await expect(merge).rejects.toBe(refusal);
    expect(storedRow("ada", "connections")?.data).toBe('[{"id":"c1"}]');
  });
});

describe("LibreDB storage: the accounts", () => {
  test("are read back as they were written, by email", async () => {
    const zoe = account("zoe@example.com", { role: "admin", totpSecret: "s", totpPending: "p", sessionVersion: 7 });
    const ada = account("ada@example.com", { disabled: true });
    await provider.insertAccount(zoe);
    await provider.insertAccount(ada);
    expect(await provider.listAccounts()).toEqual([ada, zoe]);
    expect(await provider.getAccount("zoe@example.com")).toEqual(zoe);
    expect(await provider.getAccount("nobody@example.com")).toBeNull();
  });

  test("an email that has an account is refused in the words the caller knows it by, and keeps the account", async () => {
    await provider.insertAccount(account("ada@example.com"));
    const again = provider.insertAccount(account("ada@example.com", { role: "admin" }));
    await expect(again).rejects.toThrow("UNIQUE constraint failed: accounts.email");
    expect((await provider.getAccount("ada@example.com"))?.role).toBe("user");
  });

  test("an update applies to the account it was read from, and never changes when that was created", async () => {
    const read = account("ada@example.com", { sessionVersion: 3 });
    await provider.insertAccount(read);
    const next = { ...read, passwordHash: "scrypt$next", sessionVersion: 4, createdAt: "later", updatedAt: "later" };
    for (const expected of [
      { sessionVersion: 2, updatedAt: read.updatedAt },
      { sessionVersion: 3, updatedAt: "earlier" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await expect(provider.updateAccount(next, { expected })).rejects.toBeInstanceOf(AccountWriteConflict);
    }
    expect(await provider.getAccount(read.email)).toEqual(read);
    expect(await provider.updateAccount(next, { expected: read })).toBe(0);
    expect(await provider.getAccount(read.email)).toEqual({ ...next, createdAt: read.createdAt });
  });

  test("an update of an account that is gone is refused", async () => {
    const gone = account("ada@example.com");
    await expect(provider.updateAccount(gone, { expected: gone })).rejects.toBeInstanceOf(AccountWriteConflict);
    expect(await provider.listAccounts()).toEqual([]);
  });

  test("no update and no removal takes the last admin who can sign in", async () => {
    const admin = account("ada@example.com", { role: "admin" });
    await provider.insertAccount(admin);
    // Neither of these can stand in for the admin.
    await provider.insertAccount(account("off@example.com", { role: "admin", disabled: true }));
    await provider.insertAccount(account("user@example.com"));
    await provider.setCollection(admin.email, "history", []);
    const kept = { expected: admin, keepEnabledAdmin: true };
    for (const change of [{ role: "user" }, { disabled: true }] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await expect(provider.updateAccount({ ...admin, ...change }, kept)).rejects.toBeInstanceOf(LastAdminError);
    }
    const removal = provider.deleteAccount(admin.email, { keepEnabledAdmin: true });
    await expect(removal).rejects.toBeInstanceOf(LastAdminError);
    expect(await provider.getAccount(admin.email)).toEqual(admin);
    expect(await provider.getCollection(admin.email, "history")).toEqual([]);

    await provider.insertAccount(account("grace@example.com", { role: "admin" }));
    await provider.deleteAccount(admin.email, { keepEnabledAdmin: true });
    expect(await provider.getAccount(admin.email)).toBeNull();
  });

  test("an account is removed with everything saved under its email, and nothing of anybody else's", async () => {
    for (const email of ["ada@example.com", "ada@example.com.tr"]) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await provider.insertAccount(account(email));
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await provider.setCollection(email, "connections", [{ id: "c1" }] as never);
      insideStore(store.file, (tx) =>
        PASSKEY_USERS.insert(tx, { account_email: email, user_handle: `handle of ${email}`, created_at: "t" }),
      );
    }
    await provider.deleteAccount("ada@example.com");
    expect(await provider.getAccount("ada@example.com")).toBeNull();
    expect(await provider.getAllData("ada@example.com")).toEqual({});
    expect(await provider.getPasskeyUserHandle("ada@example.com")).toBeNull();
    expect(await provider.getAccount("ada@example.com.tr")).not.toBeNull();
    expect(await provider.getAllData("ada@example.com.tr")).toEqual({ connections: [{ id: "c1" }] } as never);
    expect(await provider.getPasskeyUserHandle("ada@example.com.tr")).toBe("handle of ada@example.com.tr");
  });
});

describe("LibreDB storage: what is no order of the ids", () => {
  const passkey = (id: string, email: string, createdAt: string) => ({
    id,
    credential_id: `credential ${id}`,
    account_email: email,
    public_key: "key",
    sign_count: 0,
    transports: "[]",
    backup_eligible: false,
    backup_state: false,
    rp_id: "example.com",
    name: id,
    created_at: createdAt,
    last_used_at: null,
  });

  test("an account's passkeys are listed by when they were made, and one of another account is not removed", async () => {
    await provider.insertAccount(account("ada@example.com"));
    for (const row of [
      passkey("a", "ada@example.com", "2026-03-01"),
      passkey("c", "ada@example.com", "2026-01-01"),
      passkey("b", "ada@example.com", "2026-01-01"),
      passkey("d", "zoe@example.com", "2026-02-01"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await store.insertRaw("passkey_credentials", row);
    }
    expect((await provider.listPasskeys("ada@example.com")).map(({ id }) => id)).toEqual(["b", "c", "a"]);
    const removal = { email: "ada@example.com", id: "d", expectedSessionVersion: 0, nextSessionVersion: 1 };
    await expect(provider.deletePasskey({ ...removal, updatedAt: "later" })).rejects.toThrow("credential_missing");
    expect((await provider.listPasskeys("zoe@example.com")).map(({ id }) => id)).toEqual(["d"]);
    // The refused removal did not end the account's sessions either.
    expect((await provider.getAccount("ada@example.com"))?.sessionVersion).toBe(0);
  });

  test("the owners of connections are listed by name, also one whose name another one starts with", async () => {
    for (const owner of ["ada!", "ada", "ada b"]) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await provider.setCollection(owner, "connections", [{ id: "c1", type: "postgres" }] as never);
    }
    const { connections } = await provider.listConnectionEngines();
    expect(connections.map(({ owner }) => owner)).toEqual(["ada", "ada b", "ada!"]);
  });

  test("versions are ordered as numbers, past the ninth", async () => {
    for (const version of [2, 9, 10, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await store.insertRaw("settings_versions", { version, document: `d${version}`, signature: "s" });
      // oxlint-disable-next-line no-await-in-loop -- one write at a time.
      await store.insertRaw("provider_set_versions", {
        version,
        digest: "sha256",
        author: "ada@example.com",
        action: "install",
        subject: "acme",
        created_at: "2026-01-01",
        document: "{}",
      });
    }
    expect((await provider.readNewestSettings()).newest?.document).toBe("d10");
    expect((await provider.listSettingsVersions(3)).map(({ version }) => version)).toEqual([10, 9, 2]);
    expect((await provider.readDesiredProviderSet())?.version).toBe(10);
    expect((await provider.listProviderSetVersions()).map(({ version }) => version)).toEqual([10, 9, 2, 1]);
  });

  test("the claims on a key are listed by when they were offered", async () => {
    await provider.setCollection("ada", "history", []);
    const offer = {
      legacyKey: "ada",
      issuer: "https://id.example.com",
      displayName: "Ada",
      evidence: "email",
    } as const;
    await provider.recordOwnerClaims([
      { ...offer, subject: "a", offeredAt: "2026-02-01T00:00:00.000Z" },
      { ...offer, subject: "b", offeredAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect((await provider.listOwnerClaims()).map(({ subject }) => subject)).toEqual(["b", "a"]);
  });
});

describe("LibreDB storage: the envelope state", () => {
  test("a store created from nothing records version 1 as retired, once, and keeps it", async () => {
    expect(await provider.readEnvelopeState()).toBe("v1-retired");
    const marker = () => insideStore(store.file, (tx) => STORAGE_META.get(tx, "credential_envelope"));
    const recorded = marker();
    expect(recorded).toMatchObject({ value: "v2" });
    await provider.close();
    const again = await store.peer();
    expect(await again.readEnvelopeState()).toBe("v1-retired");
    expect(marker()).toEqual(recorded);
  });

  test("a store created from nothing names the version that created it, and a later one leaves that", async () => {
    const fresh = await withStudioVersion("9.8.7", () => openLibreDbStore((each) => each));
    try {
      const rows = () => insideStore(fresh.file, (tx) => STORAGE_META.rows(tx));
      const written = rows();
      expect(written).toMatchObject([
        { key: "created_by", value: "9.8.7" },
        { key: "credential_envelope", value: "v2" },
      ]);
      await fresh.provider.close();
      await withStudioVersion("10.0.0", () => fresh.peer());
      expect(rows()).toEqual(written);
    } finally {
      await fresh.close();
    }
  });

  const STOP = () => {
    throw new Error("stopped");
  };

  test.each([
    ["the version that created it", () => spyOn(createdBy, "creatingVersion").mockImplementation(STOP)],
    ["the first choice of engines", () => spyOn(firstVersion, "firstVersion").mockImplementation(STOP)],
  ])("a start that ends before %s leaves no row of the store", async (_row, stop) => {
    const file = `${store.file}.fresh`;
    const stopped = stop();
    const ended = new LibreDBStorageProvider(file);
    try {
      await expect(ended.initialize()).rejects.toThrow("stopped");
    } finally {
      stopped.mockRestore();
      await ended.close();
    }
    expect(insideStore(file, (tx) => STORAGE_META.rows(tx))).toEqual([]);
  });

  test("a store created from nothing holds the first choice of engines, and one that exists gets none", async () => {
    firstVersion.recordFirstVersion({ document: "{}", digest: "0".repeat(64) });
    const fresh = await openLibreDbStore((each) => each);
    try {
      const first = [
        expect.objectContaining({ version: 1, author: "LibreDB Studio", action: "begin", subject: "first list" }),
      ];
      expect(await fresh.provider.listProviderSetVersions()).toEqual(first);
      await fresh.provider.close();
      expect(await (await fresh.peer()).listProviderSetVersions()).toEqual(first);
      await provider.close();
      expect(await (await store.peer()).listProviderSetVersions()).toEqual([]);
    } finally {
      firstVersion.recordFirstVersion(null);
      await fresh.close();
    }
  });

  test("a store of a version that wrote no created_by row gets none", async () => {
    insideStore(store.file, (tx) => STORAGE_META.delete(tx, "created_by"));
    await provider.close();
    await store.peer();
    expect(insideStore(store.file, (tx) => STORAGE_META.rows(tx))).toMatchObject([{ key: "credential_envelope" }]);
  });

  test("a store that existed without the record keeps none, so version 1 stays accepted", async () => {
    await provider.setCollection("ada", "history", []);
    insideStore(store.file, (tx) => STORAGE_META.deleteWhere(tx, () => true));
    await provider.close();
    const again = await store.peer();
    expect(await again.readEnvelopeState()).toBe("v1-accepted");
    expect(insideStore(store.file, (tx) => STORAGE_META.rows(tx))).toEqual([]);
  });

  test("a state this version does not know is refused by name", async () => {
    insideStore(store.file, (tx) =>
      STORAGE_META.put(tx, { key: "credential_envelope", value: "v3", updated_at: "2027-01-01T00:00:00.000Z" }),
    );
    await expect(provider.readEnvelopeState()).rejects.toThrow('credential_envelope is "v3"');
  });
});

describe("LibreDB storage: the re-seal", () => {
  const backup = () => `${store.file}.${LABEL}`;
  const OLD = "an old value in the store file";

  /** Changes every row and every factor. */
  function rewrite(over: Partial<StoredCredentialRewrite> = {}): StoredCredentialRewrite {
    return {
      connections: (_owner, data) => data.replace(OLD, "new"),
      factors: () => ({ totpSecret: "new", totpPending: null }),
      beforeRetire: () => {},
      ...over,
    };
  }

  beforeEach(async () => {
    // A store that may still hold version 1 values.
    insideStore(store.file, (tx) => STORAGE_META.delete(tx, "credential_envelope"));
    await provider.setCollection("bob", "connections", [{ id: "c2", password: OLD }] as never);
    await provider.setCollection("ada", "connections", [{ id: "c1", password: OLD }] as never);
    await provider.setCollection("ada", "history", [{ id: "h1", query: OLD }] as never);
    await provider.insertAccount(account("ada@example.com", { totpSecret: OLD, sessionVersion: 3 }));
  });

  /** Everything the re-seal could change. */
  function everything(file = store.file) {
    return insideStore(file, (tx) => [USER_STORAGE.rows(tx), ACCOUNTS.rows(tx), STORAGE_META.rows(tx)]);
  }

  test("hands over every connections row and every account, replaces those two columns alone and retires version 1", async () => {
    const seen: string[] = [];
    const [rows, accounts, meta] = everything();
    const result = await provider.rewriteStoredCredentials(
      rewrite({
        connections: (owner, data) => {
          seen.push(`connections ${owner} ${data}`);
          // Null leaves the row as it is.
          return owner === "bob" ? null : data.replace(OLD, "new");
        },
        factors: (row) => {
          seen.push(`factors ${JSON.stringify(row)}`);
          return { totpSecret: "new", totpPending: null };
        },
        beforeRetire: () => {
          seen.push("beforeRetire");
          expect(existsSync(backup())).toBe(false);
        },
      }),
      LABEL,
    );
    expect(result).toEqual({ kind: "rewritten", backup: backup() });
    expect(seen).toEqual([
      `connections ada [{"id":"c1","password":"${OLD}"}]`,
      `connections bob [{"id":"c2","password":"${OLD}"}]`,
      `factors {"email":"ada@example.com","totpSecret":"${OLD}","totpPending":null}`,
      "beforeRetire",
    ]);
    const [ada, , bob] = rows as { data: string }[];
    expect(everything()[0]).toEqual([{ ...ada, data: '[{"id":"c1","password":"new"}]' }, rows[1], bob] as never);
    expect(everything()[1]).toEqual([{ ...accounts[0], totp_secret: "new" }] as never);
    expect(everything()[2]).toEqual([...meta, expect.objectContaining({ key: "credential_envelope" })] as never);
    expect(await provider.readEnvelopeState()).toBe("v1-retired");
  });

  test("the backup is the store as it was, and opens as one", async () => {
    const before = everything();
    await provider.rewriteStoredCredentials(rewrite(), LABEL);
    expect(everything(backup())).toEqual(before);
    expect(everything()).not.toEqual(before);
  });

  test("no replaced value is left in the store file", async () => {
    await provider.setCollection("ada", "history", []);
    expect(readFileSync(store.file, "utf8")).toContain(OLD);
    await provider.rewriteStoredCredentials(rewrite(), LABEL);
    expect(readFileSync(store.file, "utf8")).not.toContain(OLD);
    expect(readFileSync(backup(), "utf8")).toContain(OLD);
  });

  test("a rewrite or a beforeRetire that throws changes nothing and leaves no backup", async () => {
    const before = everything();
    const failure = new Error("not this one");
    const fail = () => {
      throw failure;
    };
    for (const failing of [{ connections: fail }, { factors: fail }, { beforeRetire: fail }]) {
      // oxlint-disable-next-line no-await-in-loop -- one run at a time.
      await expect(provider.rewriteStoredCredentials(rewrite(failing), LABEL)).rejects.toBe(failure);
      expect(everything()).toEqual(before);
      expect(existsSync(backup())).toBe(false);
    }
  });

  test("a backup file that exists refuses the run, which changes nothing", async () => {
    const before = everything();
    writeFileSync(backup(), "an earlier backup");
    await expect(provider.rewriteStoredCredentials(rewrite(), LABEL)).rejects.toThrow("EEXIST");
    expect(everything()).toEqual(before);
    expect(readFileSync(backup(), "utf8")).toBe("an earlier backup");
  });

  test.skipIf(process.platform === "win32")(
    "the backup takes the store file's mode, whatever the umask is",
    async () => {
      chmodSync(store.file, 0o600);
      const umask = process.umask(0o022);
      try {
        await provider.rewriteStoredCredentials(rewrite(), LABEL);
      } finally {
        process.umask(umask);
      }
      expect(statSync(backup()).mode & 0o777).toBe(0o600);
      expect(statSync(store.file).mode & 0o777).toBe(0o600);
    },
  );

  test("a file that could not be rewritten is rewritten by the next run, on a store that is retired by then", async () => {
    await provider.setCollection("ada", "history", []);
    const errors = spyOn(logger, "error").mockImplementation(() => {});
    const inTheWay = `${store.file}.libredb-compact`;
    mkdirSync(inTheWay);
    expect(await provider.rewriteStoredCredentials(rewrite(), LABEL)).toEqual({ kind: "rewritten", backup: backup() });
    expect(errors.mock.calls.map(([message]) => message)).toEqual([
      "The store file could not be rewritten without its old values, and keeps them",
    ]);
    errors.mockRestore();
    expect(readFileSync(store.file, "utf8")).toContain(OLD);
    rmdirSync(inTheWay);
    expect(await provider.rewriteStoredCredentials(rewrite(), "second")).toEqual({ kind: "already-retired" });
    expect(readFileSync(store.file, "utf8")).not.toContain(OLD);
  });

  test("a retired store is neither read nor backed up", async () => {
    await provider.rewriteStoredCredentials(rewrite(), LABEL);
    const read = () => {
      throw new Error("read a retired store");
    };
    const again = provider.rewriteStoredCredentials({ connections: read, factors: read, beforeRetire: read }, "second");
    expect(await again).toEqual({ kind: "already-retired" });
    expect(existsSync(`${store.file}.second`)).toBe(false);
  });
});

describe("LibreDB storage: the file", () => {
  test("keeps what was saved when it is closed and opened again", async () => {
    await provider.insertAccount(account("ada@example.com"));
    await provider.setCollection("ada@example.com", "history", [{ id: "h1" }] as never);
    await provider.close();
    const again = await store.peer();
    expect(await again.getAccount("ada@example.com")).toEqual(account("ada@example.com"));
    expect(await again.getAllData("ada@example.com")).toEqual({ history: [{ id: "h1" }] } as never);
  });

  test("lies where STORAGE_LIBREDB_PATH says when the provider is given no path, in a directory made for it", async () => {
    const saved = process.env.STORAGE_LIBREDB_PATH;
    const dir = mkdtempSync(join(tmpdir(), "libredb-storage-path-"));
    process.env.STORAGE_LIBREDB_PATH = join(dir, "data", "studio.libredb");
    forgetStorageLocation();
    const byDefault = new LibreDBStorageProvider();
    try {
      await byDefault.initialize();
      expect(existsSync(join(dir, "data", "studio.libredb"))).toBe(true);
    } finally {
      await byDefault.close();
      if (saved === undefined) delete process.env.STORAGE_LIBREDB_PATH;
      else process.env.STORAGE_LIBREDB_PATH = saved;
      forgetStorageLocation();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("is in use from the first initialize to the close, and every other call before or after is refused", async () => {
    const lock = `${store.file}.lock`;
    await provider.initialize();
    expect([await provider.isHealthy(), existsSync(lock)]).toEqual([true, true]);
    await provider.close();
    expect([await provider.isHealthy(), existsSync(lock)]).toEqual([false, false]);
    await provider.close();
    const refusal = "LibreDB storage not initialized. Call initialize() first.";
    await expect(provider.getCollection("ada", "history")).rejects.toThrow(refusal);
    await expect(provider.setCollection("ada", "history", [])).rejects.toThrow(refusal);
  });

  test("has no role that could have too many rights", async () => {
    expect(await provider.storeRoleIsSuperuser()).toBeNull();
  });

  test("a file that is no LibreDB database is logged with its path, refused and left as it is", async () => {
    const file = join(store.file, "..", "other.libredb");
    writeFileSync(file, "SQLite format 3\0 and then some more bytes");
    const errors = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const refused = new LibreDBStorageProvider(file);
      await expect(refused.initialize()).rejects.toThrow("not a libredb database");
      expect(errors.mock.calls).toEqual([
        ["LibreDB storage initialization failed", expect.any(Error), { provider: "libredb", path: file }],
      ]);
      expect(await refused.isHealthy()).toBe(false);
      expect(readFileSync(file, "utf8")).toStartWith("SQLite format 3");
    } finally {
      errors.mockRestore();
    }
  });
});
