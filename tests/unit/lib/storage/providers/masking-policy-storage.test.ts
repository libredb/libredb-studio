import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { DEFAULT_MASKING_CONFIG, type MaskingConfig } from "@/lib/data-masking";
import { StoredMaskingPolicyError } from "@/lib/masking-policy-config";
import { decideInitialMaskingPolicy, ensureServerMaskingPolicy } from "@/lib/masking-policy-service";
import { ACCOUNTS, STORAGE_META, USER_STORAGE } from "@/lib/storage/document-tables";
import { withCredentialEncryption } from "@/lib/storage/encrypting-provider";
import { LibreDBStorageProvider } from "@/lib/storage/providers/libredb";
import { SQLiteStorageProvider } from "@/lib/storage/providers/sqlite";
import { LEGACY_MASKING_CONFIG_COLLECTION, MASKING_POLICY_META_KEY, type StorageCollection } from "@/lib/storage/types";

// ── In-memory fake for PostgresStorageProvider SQL queries ───────────────────

interface FakePgState {
  storageMeta: Map<string, string>;
  userStorage: { user_id: string; collection: string; data: string }[];
  accounts: Map<string, string>; // email -> role
}

const pgState: FakePgState = {
  storageMeta: new Map(),
  userStorage: [],
  accounts: new Map(),
};

async function fakePgQuery(sql: string, params: unknown[] = []) {
  const normalized = sql.replace(/\s+/g, " ").trim();
  if (normalized.startsWith("SELECT value FROM") && normalized.includes("storage_meta")) {
    const val = pgState.storageMeta.get(String(params[0]));
    return { rows: val === undefined ? [] : [{ value: val }] };
  }
  if (normalized.startsWith("INSERT INTO") && normalized.includes("storage_meta")) {
    pgState.storageMeta.set(String(params[0]), String(params[1]));
    return { rows: [] };
  }
  if (normalized.includes("LEFT JOIN") && normalized.includes("user_storage")) {
    const collection = String(params[0]);
    const rows = pgState.userStorage
      .filter((r) => r.collection === collection)
      .sort((a, b) => a.user_id.localeCompare(b.user_id))
      .map((r) => ({ user_id: r.user_id, data: r.data, role: pgState.accounts.get(r.user_id) ?? null }));
    return { rows };
  }
  if (normalized.startsWith("SELECT collection, data FROM") && normalized.includes("user_storage")) {
    const userId = String(params[0]);
    return { rows: pgState.userStorage.filter((r) => r.user_id === userId) };
  }
  return { rows: [] };
}

mock.module("pg", () => ({
  Pool: class extends EventEmitter {
    query = fakePgQuery;
    connect = async () => Object.assign(new EventEmitter(), { query: fakePgQuery, release: () => {} });
    end = async () => {};
  },
}));

import { PostgresStorageProvider } from "@/lib/storage/providers/postgres";

const DISABLED_POLICY: MaskingConfig = {
  ...DEFAULT_MASKING_CONFIG,
  enabled: false,
  roleSettings: {
    admin: { canToggle: true, canReveal: true },
    user: { canToggle: true, canReveal: false },
  },
};

describe("SQLiteStorageProvider masking policy & migration", () => {
  let dir: string;
  let dbPath: string;
  let provider: SQLiteStorageProvider;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "libredb-sqlite-masking-"));
    dbPath = join(dir, "store.db");
    provider = new SQLiteStorageProvider(dbPath);
    await provider.initialize();
  });

  afterEach(async () => {
    await provider.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("round-trips deployment masking policy through storage_meta and encrypting decorator", async () => {
    const wrapped = withCredentialEncryption(provider);
    expect(await wrapped.getMaskingPolicy()).toBeNull();

    const init = await wrapped.initializeMaskingPolicy((rows) => decideInitialMaskingPolicy(rows));
    expect(init.outcome).toBe("initialized");

    await wrapped.setMaskingPolicy(DISABLED_POLICY);
    expect(await wrapped.getMaskingPolicy()).toEqual(DISABLED_POLICY);
  });

  test("migrates a single legacy admin masking_config row and stops reading it in getAllData", async () => {
    const raw = new Database(dbPath);
    raw
      .prepare(
        "INSERT INTO accounts (email, password_hash, role, disabled, session_version, created_at, updated_at) VALUES (?, 'h', ?, 0, 1, 't', 't')",
      )
      .run("admin@example.com", "admin");
    raw
      .prepare(
        "INSERT INTO accounts (email, password_hash, role, disabled, session_version, created_at, updated_at) VALUES (?, 'h', ?, 0, 1, 't', 't')",
      )
      .run("user@example.com", "user");
    raw
      .prepare("INSERT INTO user_storage (user_id, collection, data) VALUES (?, ?, ?)")
      .run("admin@example.com", LEGACY_MASKING_CONFIG_COLLECTION, JSON.stringify(DISABLED_POLICY));
    raw
      .prepare("INSERT INTO user_storage (user_id, collection, data) VALUES (?, ?, ?)")
      .run("user@example.com", LEGACY_MASKING_CONFIG_COLLECTION, JSON.stringify(DEFAULT_MASKING_CONFIG));
    raw
      .prepare("INSERT INTO user_storage (user_id, collection, data) VALUES (?, ?, ?)")
      .run("admin@example.com", "active_connection_id", JSON.stringify("conn-1"));
    raw.close();

    const policy = await ensureServerMaskingPolicy(provider);
    expect(policy.enabled).toBe(true);
    expect(policy.roleSettings.user.canToggle).toBe(true);

    // Calling initializeMaskingPolicy again returns existing without invoking decide
    const second = await provider.initializeMaskingPolicy(() => {
      throw new Error("should not run again");
    });
    expect(second).toEqual({ outcome: "existing", policy });

    // Old masking_config rows are no longer returned by getAllData
    const adminData = await provider.getAllData("admin@example.com");
    expect(adminData.active_connection_id).toBe("conn-1");
    expect((adminData as Record<string, unknown>).masking_config).toBeUndefined();
  });

  test("falls back to defaults without merging when two legacy admin rows exist", async () => {
    const raw = new Database(dbPath);
    for (const email of ["admin1@example.com", "admin2@example.com"]) {
      raw
        .prepare(
          "INSERT INTO accounts (email, password_hash, role, disabled, session_version, created_at, updated_at) VALUES (?, 'h', 'admin', 0, 1, 't', 't')",
        )
        .run(email);
      raw
        .prepare("INSERT INTO user_storage (user_id, collection, data) VALUES (?, ?, ?)")
        .run(email, LEGACY_MASKING_CONFIG_COLLECTION, JSON.stringify(DISABLED_POLICY));
    }
    raw.close();

    const init = await provider.initializeMaskingPolicy((rows) => decideInitialMaskingPolicy(rows));
    expect(init.outcome).toBe("initialized");
    if (init.outcome === "initialized") {
      expect(init.decision.unmergedAdminCount).toBe(2);
      expect(init.decision.policy.enabled).toBe(true);
    }
  });

  test("keeps an unreadable storage_meta masking_policy row intact and throws an error", async () => {
    const raw = new Database(dbPath);
    raw
      .prepare("INSERT INTO storage_meta (key, value, updated_at) VALUES (?, ?, datetime('now'))")
      .run(MASKING_POLICY_META_KEY, "{corrupt-json");
    raw.close();

    await expect(provider.getMaskingPolicy()).rejects.toThrow(StoredMaskingPolicyError);
    await expect(
      provider.initializeMaskingPolicy(() => {
        throw new Error("should not run");
      }),
    ).rejects.toThrow(StoredMaskingPolicyError);

    const check = new Database(dbPath, { readonly: true });
    const row = check.prepare("SELECT value FROM storage_meta WHERE key = ?").get(MASKING_POLICY_META_KEY) as {
      value: string;
    };
    check.close();
    expect(row.value).toBe("{corrupt-json");
  });
});

describe("PostgresStorageProvider masking policy & migration", () => {
  let provider: PostgresStorageProvider;

  beforeEach(async () => {
    pgState.storageMeta.clear();
    pgState.userStorage = [];
    pgState.accounts.clear();
    provider = new PostgresStorageProvider("postgresql://localhost:5432/test");
    await provider.initialize();
  });

  afterEach(async () => {
    await provider.close();
  });

  test("round-trips deployment masking policy and skips legacy masking_config in getAllData", async () => {
    expect(await provider.getMaskingPolicy()).toBeNull();
    await provider.setMaskingPolicy(DISABLED_POLICY);
    expect(await provider.getMaskingPolicy()).toEqual(DISABLED_POLICY);

    pgState.userStorage.push(
      {
        user_id: "admin@example.com",
        collection: LEGACY_MASKING_CONFIG_COLLECTION,
        data: JSON.stringify(DISABLED_POLICY),
      },
      { user_id: "admin@example.com", collection: "active_connection_id", data: JSON.stringify("pg-1") },
    );
    const data = await provider.getAllData("admin@example.com");
    expect(data.active_connection_id).toBe("pg-1");
    expect((data as Record<string, unknown>).masking_config).toBeUndefined();
  });

  test("migrates one admin row and falls back to defaults for two admin rows", async () => {
    pgState.accounts.set("admin1@example.com", "admin");
    pgState.accounts.set("user1@example.com", "user");
    pgState.userStorage.push(
      {
        user_id: "admin1@example.com",
        collection: LEGACY_MASKING_CONFIG_COLLECTION,
        data: JSON.stringify(DISABLED_POLICY),
      },
      {
        user_id: "user1@example.com",
        collection: LEGACY_MASKING_CONFIG_COLLECTION,
        data: JSON.stringify(DEFAULT_MASKING_CONFIG),
      },
    );

    const first = await provider.initializeMaskingPolicy((rows) => decideInitialMaskingPolicy(rows));
    expect(first.outcome).toBe("initialized");
    if (first.outcome === "initialized") {
      expect(first.decision.adoptedFrom).toBe("admin1@example.com");
      expect(first.decision.policy.enabled).toBe(true);
      expect(first.decision.policy.roleSettings.user.canToggle).toBe(true);
    }

    // Second call sees existing
    const existing = await provider.initializeMaskingPolicy(() => {
      throw new Error("should not run");
    });
    expect(existing.outcome).toBe("existing");

    // Two admin rows -> defaults + unmergedAdminCount
    pgState.storageMeta.delete(MASKING_POLICY_META_KEY);
    pgState.accounts.set("admin2@example.com", "admin");
    pgState.userStorage.push({
      user_id: "admin2@example.com",
      collection: LEGACY_MASKING_CONFIG_COLLECTION,
      data: JSON.stringify(DISABLED_POLICY),
    });
    const conflict = await provider.initializeMaskingPolicy((rows) => decideInitialMaskingPolicy(rows));
    expect(conflict.outcome).toBe("initialized");
    if (conflict.outcome === "initialized") {
      expect(conflict.decision.unmergedAdminCount).toBe(2);
      expect(conflict.decision.policy.enabled).toBe(true);
    }

    // Corrupt storage_meta row throws instead of being overwritten
    pgState.storageMeta.set(MASKING_POLICY_META_KEY, "{corrupt-pg");
    await expect(provider.getMaskingPolicy()).rejects.toThrow(StoredMaskingPolicyError);
    await expect(
      provider.initializeMaskingPolicy(() => {
        throw new Error("should not run");
      }),
    ).rejects.toThrow(StoredMaskingPolicyError);
    expect(pgState.storageMeta.get(MASKING_POLICY_META_KEY)).toBe("{corrupt-pg");
  });
});

describe("LibreDBStorageProvider masking policy & migration", () => {
  let dir: string;
  let file: string;
  let provider: LibreDBStorageProvider;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "libredb-store-masking-"));
    file = join(dir, "store.libredb");
    provider = new LibreDBStorageProvider(file);
    await provider.initialize();
  });

  afterEach(async () => {
    await provider.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("round-trips policy, migrates single legacy admin row, and ignores it in getAllData", async () => {
    expect(await provider.getMaskingPolicy()).toBeNull();
    await provider.insertAccount({
      email: "admin@example.com",
      passwordHash: "scrypt$x",
      role: "admin",
      totpSecret: null,
      totpPending: null,
      disabled: false,
      sessionVersion: 1,
      createdAt: "t",
      updatedAt: "t",
    });
    await provider.setCollection(
      "admin@example.com",
      LEGACY_MASKING_CONFIG_COLLECTION as unknown as StorageCollection,
      DISABLED_POLICY as never,
    );
    await provider.setCollection("admin@example.com", "active_connection_id", "ldb-1");

    const init = await provider.initializeMaskingPolicy((rows) => decideInitialMaskingPolicy(rows));
    expect(init.outcome).toBe("initialized");
    if (init.outcome === "initialized") {
      expect(init.decision.adoptedFrom).toBe("admin@example.com");
      expect(init.decision.policy.enabled).toBe(true);
      expect(init.decision.policy.roleSettings.user.canToggle).toBe(true);
    }
    expect(await provider.getMaskingPolicy()).toEqual({ ...DISABLED_POLICY, enabled: true });

    const existing = await provider.initializeMaskingPolicy(() => {
      throw new Error("should not run");
    });
    expect(existing.outcome).toBe("existing");

    const data = await provider.getAllData("admin@example.com");
    expect(data.active_connection_id).toBe("ldb-1");
    expect((data as Record<string, unknown>).masking_config).toBeUndefined();

    // Update policy explicitly
    await provider.setMaskingPolicy(DEFAULT_MASKING_CONFIG);
    expect(await provider.getMaskingPolicy()).toEqual(DEFAULT_MASKING_CONFIG);

    // Reference imported tables cleanly
    expect(ACCOUNTS.name).toBe("accounts");
    expect(STORAGE_META.name).toBe("storage_meta");
    expect(USER_STORAGE.name).toBe("user_storage");
  });
});
