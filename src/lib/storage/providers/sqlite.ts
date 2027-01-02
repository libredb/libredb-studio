/**
 * SQLite Server Storage Provider
 * Uses better-sqlite3 (Node.js compatible, works in production runner).
 * WAL mode enabled for concurrent read performance.
 */

import { accountFromRow, type AccountRow } from "../account-row";
import { CREATED_BY_KEY, creatingVersion } from "../created-by";
import { firstVersion } from "../first-version";
import {
  assertLegacyKey,
  claimOfOffer,
  claimToMove,
  OWNER_CLAIM_COLUMNS,
  OWNER_CLAIM_ORDER,
  ownerClaimFromRow,
  type OwnerClaimRow,
  ownerClaimValues,
  ownerKeysOf,
  type OwnerRow,
  undecidedClaim,
} from "../owner-claim-row";
import { subjectOwnerKey } from "../owner-key";
import { PASSKEY_COLUMNS, PASSKEY_COLUMNS_OF_C, passkeyFromRow, type PasskeyRow } from "../passkey-row";
import {
  connectionEnginesOf,
  historyRow,
  PLAN_COLUMNS,
  planFromRow,
  planValues,
  type ProviderPlanRow,
  type ProviderSetSummaryRow,
  type ProviderSetVersionRow,
  REPLICA_COLUMNS,
  replicaFromRow,
  type ReplicaRow,
  replicaValues,
  savedVersion,
  SET_SUMMARY_COLUMNS,
  SET_VERSION_COLUMNS,
  setSummaryFromRow,
  setVersionFromRow,
  setVersionValues,
} from "../provider-set-row";
import {
  boundedColumn,
  boundedSealed,
  settingsFromRow,
  type StoredSettingsRow,
  versionAfter,
  versionFromRow,
  versionNumber,
} from "../settings-row";
import type {
  AccountUpdateOptions,
  AccountWriteOptions,
  LegacyMaskingConfigRow,
  MaskingPolicyInitDecision,
  MaskingPolicyInitResult,
  OwnerClaimOffer,
  OwnerClaimRefusal,
  OwnerConnectionsReseal,
  OwnerRowsMove,
  PasskeyMatch,
  PasskeyRegistrationWrite,
  PasskeyRemovalWrite,
  PasskeySignInWrite,
  ProviderPlanApply,
  ProviderSetHistoryRow,
  ProviderSetSave,
  ProviderSetVersion,
  ProviderSetVersionSummary,
  SealableStorageProvider,
  SettingsVersionRow,
  SettingsWrite,
  SpentChallenge,
  StorageCollection,
  StorageData,
  StoredAccount,
  StoredCredentialRewrite,
  StoredConnectionEngines,
  StoredCredentialRewriteResult,
  StoredFactorRow,
  StoredOwnerClaim,
  StoredOwnerKey,
  StoredPasskey,
  StoredProviderPlan,
  StoredReplica,
  StoredSettings,
  CredentialEnvelopeState,
} from "../types";
import {
  AccountWriteConflict,
  CREDENTIAL_ENVELOPE_KEY,
  envelopeStateOf,
  LEGACY_MASKING_CONFIG_COLLECTION,
  MASKING_POLICY_META_KEY,
  RETIRED_ENVELOPE_MARKER,
  LastAdminError,
  OwnerClaimConflict,
  PasskeyRegistrationConflict,
  PasskeyRemovalConflict,
  PasskeySignInConflict,
  ProviderSetConflict,
  SettingsConflict,
} from "../types";
import type { DatabaseConnection } from "@/lib/types";
import type { MaskingConfig } from "@/lib/data-masking";
import { legacyRowIsAdmin, parseStoredMaskingPolicyJson } from "@/lib/masking-policy-config";
import type BetterSqlite3 from "better-sqlite3";
import { logger } from "@/lib/logger";
import { getStorageSqlitePath } from "@/lib/data-dir";

// oxlint-disable-next-line typescript/no-explicit-any
let Database: any;

/**
 * better-sqlite3 has shipped N-API prebuilds since v13, so its binding is no
 * longer tied to the ABI of the Node that installed it and this guard should
 * not fire through a normal install. It stays for the cases that still can:
 * a pinned older better-sqlite3 (v12 and earlier compiled per Node ABI), or a
 * node_modules assembled from mixed installs. Either way the raw failure reads
 * like an installation bug - translate it into an actionable message.
 *
 * Only the NODE_MODULE_VERSION text (emitted by Node's module-register
 * check) is treated as an ABI mismatch. A bare ERR_DLOPEN_FAILED is NOT
 * enough: missing shared libraries, a libc mismatch, or a corrupted file
 * also surface as ERR_DLOPEN_FAILED - on any Node version - and must keep
 * their original error rather than a misleading ABI claim.
 */
function isNodeAbiMismatch(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /NODE_MODULE_VERSION|was compiled against a different Node\.js version/i.test(message);
}

/** Every table of the store; a store in which none of them exists is created from nothing by initialize. */
const STORE_TABLES = [
  "storage_meta",
  "user_storage",
  "accounts",
  "passkey_users",
  "passkey_credentials",
  "passkey_spent_challenges",
  "provider_set_versions",
  "provider_set_plans",
  "provider_replicas",
  "storage_owner_claims",
  "settings_versions",
  "settings_secrets",
] as const;

/** SQLite keeps a BLOB in a TEXT column as it was given, and the driver hands it over as a Buffer; the cast makes it text. */
const SETTINGS_COLUMNS = `version, ${boundedColumn("document", "CAST(document AS TEXT)")}, ${boundedColumn("signature", "CAST(signature AS TEXT)")}`;

export class SQLiteStorageProvider implements SealableStorageProvider {
  private db: BetterSqlite3.Database | null = null;
  private dbPath: string;

  constructor(dbPath?: string) {
    this.dbPath = dbPath || getStorageSqlitePath();
  }

  async initialize(): Promise<void> {
    try {
      // Dynamic import to avoid requiring better-sqlite3 when not needed
      if (!Database) {
        const mod = await import("better-sqlite3");
        Database = mod.default;
      }

      // Ensure directory exists
      const path = await import("path");
      const fs = await import("fs");
      const dir = path.dirname(this.dbPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      this.db = new Database(this.dbPath) as BetterSqlite3.Database;

      // Enable WAL mode for better concurrent read performance
      this.db!.pragma("journal_mode = WAL");

      // Passkeys follow their account only through ON DELETE CASCADE. better-sqlite3 13 is built
      // with SQLITE_DEFAULT_FOREIGN_KEYS=1, but enforcement is a per-connection setting, so it is
      // set and read back here rather than trusted to a build define.
      this.db!.pragma("foreign_keys = ON");
      if (this.db!.pragma("foreign_keys", { simple: true }) !== 1) {
        throw new Error("SQLite storage cannot enforce foreign keys, which passkeys need to follow their account");
      }

      // user_storage is per-user product data. accounts is the local identity registry (#784).
      // storage_meta records facts about the store itself, such as its credential envelope state.
      // One IMMEDIATE transaction decides whether the store is created from nothing (none of its
      // tables exists yet), creates the tables, and records version 1 as retired on such a store,
      // which holds no version 1 value, and the version that created it; a store that existed
      // before gets neither row.
      const create = this.db!.transaction(() => {
        const existed = this.db!.prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name IN (${STORE_TABLES.map(() => "?").join(", ")})`,
        ).get(...STORE_TABLES);
        this.db!.exec(`
        CREATE TABLE IF NOT EXISTS storage_meta (
          key        TEXT PRIMARY KEY,
          value      TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS user_storage (
          user_id    TEXT NOT NULL,
          collection TEXT NOT NULL,
          data       TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, collection)
        );
        CREATE TABLE IF NOT EXISTS accounts (
          email         TEXT PRIMARY KEY,
          password_hash TEXT NOT NULL,
          role          TEXT NOT NULL,
          totp_secret   TEXT,
          totp_pending  TEXT,
          disabled      INTEGER NOT NULL DEFAULT 0,
          session_version INTEGER NOT NULL DEFAULT 0,
          created_at    TEXT NOT NULL,
          updated_at    TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS passkey_users (
          account_email TEXT PRIMARY KEY REFERENCES accounts(email) ON DELETE CASCADE,
          user_handle   TEXT NOT NULL UNIQUE,
          created_at    TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS passkey_credentials (
          id              TEXT PRIMARY KEY,
          credential_id   TEXT NOT NULL UNIQUE,
          account_email   TEXT NOT NULL REFERENCES passkey_users(account_email) ON DELETE CASCADE,
          public_key      TEXT NOT NULL,
          sign_count      INTEGER NOT NULL,
          transports      TEXT NOT NULL,
          backup_eligible INTEGER NOT NULL,
          backup_state    INTEGER NOT NULL,
          rp_id           TEXT NOT NULL,
          name            TEXT NOT NULL,
          created_at      TEXT NOT NULL,
          last_used_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS passkey_credentials_account ON passkey_credentials (account_email);
        CREATE TABLE IF NOT EXISTS passkey_spent_challenges (
          challenge_hash TEXT PRIMARY KEY,
          expires_at     TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at);
        CREATE TABLE IF NOT EXISTS provider_set_versions (
          version    INTEGER PRIMARY KEY,
          document   TEXT NOT NULL,
          digest     TEXT NOT NULL,
          author     TEXT NOT NULL,
          action     TEXT NOT NULL,
          subject    TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_set_plans (
          id           TEXT PRIMARY KEY,
          base_version INTEGER NOT NULL,
          document     TEXT NOT NULL,
          digest       TEXT NOT NULL,
          action       TEXT NOT NULL,
          subject      TEXT NOT NULL,
          report       TEXT NOT NULL,
          author       TEXT NOT NULL,
          created_at   TEXT NOT NULL,
          expires_at   TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_replicas (
          replica         TEXT PRIMARY KEY,
          running_version INTEGER,
          running_digest  TEXT,
          state           TEXT NOT NULL,
          detail          TEXT,
          booted_at       TEXT NOT NULL,
          seen_at         TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS storage_owner_claims (
          legacy_key     TEXT NOT NULL,
          issuer         TEXT NOT NULL,
          subject        TEXT NOT NULL,
          display_name   TEXT NOT NULL,
          evidence       TEXT NOT NULL,
          state          TEXT NOT NULL,
          blocked_reason TEXT,
          offered_at     TEXT NOT NULL,
          decided_at     TEXT,
          decided_by     TEXT,
          PRIMARY KEY (legacy_key, subject)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON storage_owner_claims (legacy_key) WHERE state = 'moved';
        CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON storage_owner_claims (subject) WHERE state = 'moved';
        CREATE TABLE IF NOT EXISTS settings_versions (
          version    INTEGER PRIMARY KEY,
          document   TEXT NOT NULL,
          signature  TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS settings_secrets (
          name       TEXT PRIMARY KEY,
          sealed     TEXT NOT NULL
        );
      `);
        if (existed === undefined) {
          const record = this.db!.prepare("INSERT INTO storage_meta (key, value) VALUES (?, ?)");
          record.run(CREDENTIAL_ENVELOPE_KEY, RETIRED_ENVELOPE_MARKER);
          record.run(CREATED_BY_KEY, creatingVersion());
          const first = firstVersion();
          if (first !== null) this.appendSetVersion(first);
        }
      });
      create.immediate();
    } catch (error) {
      logger.error("SQLite storage initialization failed", error, { provider: "sqlite", path: this.dbPath });
      if (isNodeAbiMismatch(error)) {
        throw new Error(
          // Deliberately NOT phrased as a floor ("Node 24 or newer"): a native
          // binding loads only on the exact ABI it was built against, so a
          // NEWER Node fails here too and would read such a message as already
          // satisfied.
          `Server-side SQLite storage (STORAGE_PROVIDER=sqlite) cannot start on Node ${process.versions.node}: the better-sqlite3 native module in this install was built for a different Node ABI and cannot load here. ` +
            "better-sqlite3 13 ships N-API prebuilds that work across Node majors, so this normally means a pinned older better-sqlite3 or an incomplete node_modules - reinstall dependencies, or use STORAGE_PROVIDER=postgres or STORAGE_PROVIDER=local instead. " +
            `Underlying error: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  async getAllData(userId: string): Promise<Partial<StorageData>> {
    this.ensureDb();
    const stmt = this.db!.prepare("SELECT collection, data FROM user_storage WHERE user_id = ?");
    const rows = stmt.all(userId) as { collection: string; data: string }[];

    const result: Partial<StorageData> = {};
    for (const row of rows) {
      if (row.collection === LEGACY_MASKING_CONFIG_COLLECTION) continue;
      try {
        (result as Record<string, unknown>)[row.collection] = JSON.parse(row.data);
      } catch {
        logger.warn("Skipping corrupted storage data", { provider: "sqlite", collection: row.collection });
      }
    }
    return result;
  }

  async getCollection<K extends StorageCollection>(userId: string, collection: K): Promise<StorageData[K] | null> {
    this.ensureDb();
    const stmt = this.db!.prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = ?");
    const row = stmt.get(userId, collection) as { data: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.data) as StorageData[K];
    } catch {
      logger.warn("Corrupted data in storage collection", { provider: "sqlite", collection });
      return null;
    }
  }

  async setCollection<K extends StorageCollection>(userId: string, collection: K, data: StorageData[K]): Promise<void> {
    this.ensureDb();
    const stmt = this.db!.prepare(`
      INSERT INTO user_storage (user_id, collection, data, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT (user_id, collection)
      DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `);
    stmt.run(userId, collection, JSON.stringify(data));
  }

  /**
   * `SealableStorageProvider.mergeOverStoredConnections`: one IMMEDIATE transaction, so the write lock is held from the
   * read of the stored connection list to the commit and no other writer, in this process or another, writes between.
   */
  async mergeOverStoredConnections(
    userId: string,
    connections: (stored: string | null) => DatabaseConnection[],
  ): Promise<void> {
    this.ensureDb();
    const read = this.db!.prepare("SELECT data FROM user_storage WHERE user_id = ? AND collection = ?");
    const stmt = this.db!.prepare(`
      INSERT INTO user_storage (user_id, collection, data, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT (user_id, collection)
      DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `);
    const tx = this.db!.transaction(() => {
      const row = read.get(userId, "connections") as { data: string } | undefined;
      stmt.run(userId, "connections", JSON.stringify(connections(row ? row.data : null)));
    });
    tx.immediate();
  }

  async listAccounts(): Promise<StoredAccount[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT email, password_hash, role, totp_secret, totp_pending, disabled, session_version, created_at, updated_at
       FROM accounts ORDER BY email`,
    ).all() as AccountRow[];
    return rows.map(accountFromRow);
  }

  async getAccount(email: string): Promise<StoredAccount | null> {
    this.ensureDb();
    const row = this.db!.prepare(
      `SELECT email, password_hash, role, totp_secret, totp_pending, disabled, session_version, created_at, updated_at
       FROM accounts WHERE email = ?`,
    ).get(email) as AccountRow | undefined;
    return row ? accountFromRow(row) : null;
  }

  async insertAccount(account: StoredAccount): Promise<void> {
    this.ensureDb();
    // Passkey rows under this email exist only when a writer outside Studio deleted the account
    // without foreign keys; they must not pass to the new account. A failed insert rolls both back.
    const insert = this.db!.transaction((): number => {
      const removed =
        this.db!.prepare("DELETE FROM passkey_credentials WHERE account_email = ?").run(account.email).changes +
        this.db!.prepare("DELETE FROM passkey_users WHERE account_email = ?").run(account.email).changes;
      this.db!.prepare(
        `INSERT INTO accounts (email, password_hash, role, totp_secret, totp_pending, disabled, session_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        account.email,
        account.passwordHash,
        account.role,
        account.totpSecret,
        account.totpPending,
        account.disabled ? 1 : 0,
        account.sessionVersion,
        account.createdAt,
        account.updatedAt,
      );
      return removed;
    });
    const removed = insert.immediate();
    if (removed > 0) {
      logger.warn(
        "Removed passkey rows that an account deleted outside Studio left under a reused email; SQLite deletes outside Studio must run PRAGMA foreign_keys = ON first",
        { provider: "sqlite", removed },
      );
    }
  }

  async updateAccount(account: StoredAccount, options: AccountUpdateOptions): Promise<number> {
    this.ensureDb();
    // IMMEDIATE takes the write lock before the check reads, so a second writer, in this process or
    // another, waits for the first to commit and then counts what it left. The account row is
    // written before any passkey row, the one lock order every account and passkey write follows.
    const write = this.db!.transaction((): number => {
      const applied = this.db!.prepare(
        `UPDATE accounts
         SET password_hash = ?, role = ?, totp_secret = ?, totp_pending = ?, disabled = ?, session_version = ?,
             updated_at = ?
         WHERE email = ? AND session_version = ? AND updated_at = ?`,
      ).run(
        account.passwordHash,
        account.role,
        account.totpSecret,
        account.totpPending,
        account.disabled ? 1 : 0,
        account.sessionVersion,
        account.updatedAt,
        account.email,
        options.expected.sessionVersion,
        options.expected.updatedAt,
      );
      if (applied.changes === 0) throw new AccountWriteConflict();
      const removed = options.clearPasskeys
        ? this.db!.prepare("DELETE FROM passkey_credentials WHERE account_email = ?").run(account.email).changes
        : 0;
      if (options.keepEnabledAdmin) this.assertEnabledAdmin();
      return removed;
    });
    return write.immediate();
  }

  async deleteAccount(email: string, options: AccountWriteOptions = {}): Promise<void> {
    this.ensureDb();
    // One transaction: an account removed without its rows would hand them to the next account
    // created with the same email.
    const tx = this.db!.transaction(() => {
      this.db!.prepare("DELETE FROM accounts WHERE email = ?").run(email);
      this.db!.prepare("DELETE FROM user_storage WHERE user_id = ?").run(email);
      if (options.keepEnabledAdmin) this.assertEnabledAdmin();
    });
    tx.immediate();
  }

  async listPasskeys(email: string): Promise<StoredPasskey[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${PASSKEY_COLUMNS} FROM passkey_credentials WHERE account_email = ? ORDER BY created_at, id`,
    ).all(email) as PasskeyRow[];
    return rows.map(passkeyFromRow);
  }

  async countPasskeys(): Promise<Map<string, number>> {
    this.ensureDb();
    const rows = this.db!.prepare(
      "SELECT account_email, COUNT(*) AS n FROM passkey_credentials GROUP BY account_email",
    ).all() as { account_email: string; n: number }[];
    return new Map(rows.map((row) => [row.account_email, Number(row.n)]));
  }

  async getPasskeyUserHandle(email: string): Promise<string | null> {
    this.ensureDb();
    const row = this.db!.prepare("SELECT user_handle FROM passkey_users WHERE account_email = ?").get(email) as
      { user_handle: string } | undefined;
    return row ? row.user_handle : null;
  }

  async findPasskey(credentialId: string): Promise<PasskeyMatch | null> {
    this.ensureDb();
    const row = this.db!.prepare(
      `SELECT ${PASSKEY_COLUMNS_OF_C}, u.user_handle
       FROM passkey_credentials c JOIN passkey_users u ON u.account_email = c.account_email
       WHERE c.credential_id = ?`,
    ).get(credentialId) as (PasskeyRow & { user_handle: string }) | undefined;
    return row ? { passkey: passkeyFromRow(row), userHandle: row.user_handle } : null;
  }

  async insertPasskey(write: PasskeyRegistrationWrite): Promise<void> {
    this.ensureDb();
    const { passkey } = write;
    // IMMEDIATE holds the write lock from the account read on, which is SQLite's form of locking
    // the account row first; any throw rolls every statement back.
    const register = this.db!.transaction(() => {
      const account = this.db!.prepare("SELECT session_version FROM accounts WHERE email = ?").get(
        passkey.accountEmail,
      ) as { session_version: number } | undefined;
      if (!account) throw new PasskeyRegistrationConflict("account_missing");
      if (Number(account.session_version) !== write.expectedSessionVersion) {
        throw new PasskeyRegistrationConflict("session_changed");
      }
      if (!this.spendChallenge(write.challenge, write.purgeSpentBefore)) {
        throw new PasskeyRegistrationConflict("challenge_spent");
      }
      const held = this.db!.prepare("SELECT COUNT(*) AS n FROM passkey_credentials WHERE account_email = ?").get(
        passkey.accountEmail,
      ) as { n: number };
      if (held.n >= write.maxPasskeys) throw new PasskeyRegistrationConflict("passkey_limit");
      this.db!.prepare(
        "INSERT INTO passkey_users (account_email, user_handle, created_at) VALUES (?, ?, ?) ON CONFLICT (account_email) DO NOTHING",
      ).run(passkey.accountEmail, write.userHandle, passkey.createdAt);
      const bound = this.db!.prepare("SELECT user_handle FROM passkey_users WHERE account_email = ?").get(
        passkey.accountEmail,
      ) as { user_handle: string };
      if (bound.user_handle !== write.userHandle) throw new PasskeyRegistrationConflict("user_handle_changed");
      const inserted = this.db!.prepare(
        `INSERT INTO passkey_credentials (${PASSKEY_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (credential_id) DO NOTHING`,
      ).run(
        passkey.id,
        passkey.credentialId,
        passkey.accountEmail,
        passkey.publicKey,
        passkey.signCount,
        JSON.stringify(passkey.transports),
        passkey.backupEligible ? 1 : 0,
        passkey.backupState ? 1 : 0,
        passkey.rpId,
        passkey.name,
        passkey.createdAt,
        passkey.lastUsedAt,
      );
      if (inserted.changes === 0) throw new PasskeyRegistrationConflict("credential_registered");
    });
    register.immediate();
  }

  async recordPasskeySignIn(write: PasskeySignInWrite): Promise<void> {
    this.ensureDb();
    // The account row first, under the immediate write lock, so the session the route mints is the
    // account as this transaction left it.
    const record = this.db!.transaction(() => {
      const account = this.db!.prepare("SELECT role, disabled, session_version FROM accounts WHERE email = ?").get(
        write.email,
      ) as Pick<AccountRow, "role" | "disabled" | "session_version"> | undefined;
      if (
        !account ||
        Number(account.disabled) === 1 ||
        account.role !== write.expectedRole ||
        Number(account.session_version) !== write.expectedSessionVersion
      ) {
        throw new PasskeySignInConflict("account_changed");
      }
      if (!this.spendChallenge(write.challenge, write.purgeSpentBefore)) {
        throw new PasskeySignInConflict("challenge_spent");
      }
      // One guarded statement, so two sign-ins racing on one credential can never lower the counter.
      const advanced = this.db!.prepare(
        `UPDATE passkey_credentials SET sign_count = ?, backup_state = ?, last_used_at = ?
         WHERE id = ? AND ((sign_count = 0 AND ? = 0) OR sign_count < ?)`,
      ).run(write.signCount, write.backupState ? 1 : 0, write.usedAt, write.id, write.signCount, write.signCount);
      if (advanced.changes > 0) return;
      const exists = this.db!.prepare("SELECT 1 FROM passkey_credentials WHERE id = ?").get(write.id);
      throw new PasskeySignInConflict(exists ? "counter_not_increased" : "credential_missing");
    });
    record.immediate();
  }

  async renamePasskey(email: string, id: string, name: string): Promise<boolean> {
    this.ensureDb();
    const renamed = this.db!.prepare("UPDATE passkey_credentials SET name = ? WHERE id = ? AND account_email = ?").run(
      name,
      id,
      email,
    );
    return renamed.changes > 0;
  }

  async deletePasskey(write: PasskeyRemovalWrite): Promise<void> {
    this.ensureDb();
    // The account row first, then the credential: the lock order of every account and passkey write.
    const remove = this.db!.transaction(() => {
      const moved = this.db!.prepare(
        "UPDATE accounts SET session_version = ?, updated_at = ? WHERE email = ? AND session_version = ?",
      ).run(write.nextSessionVersion, write.updatedAt, write.email, write.expectedSessionVersion);
      if (moved.changes === 0) throw new PasskeyRemovalConflict("session_changed");
      const deleted = this.db!.prepare("DELETE FROM passkey_credentials WHERE id = ? AND account_email = ?").run(
        write.id,
        write.email,
      );
      if (deleted.changes === 0) throw new PasskeyRemovalConflict("credential_missing");
    });
    remove.immediate();
  }

  async readEnvelopeState(): Promise<CredentialEnvelopeState> {
    this.ensureDb();
    return envelopeStateOf(this.readEnvelopeMarker());
  }

  /**
   * The operator re-seal (`ServerStorageProvider.rewriteStoredCredentials`), in one IMMEDIATE
   * transaction, so the write lock is held from the marker read to the commit and every other
   * writer, in this process or another, waits. Every row and account is passed to the rewrite and
   * `beforeRetire` runs before anything is written, so a run the rewrite refuses or fails writes no
   * backup either. The backup is `VACUUM INTO` the path `<store file>.<backupLabel>`, run on a
   * second connection because SQLite refuses VACUUM inside a transaction; that connection reads the
   * last committed state, which the held lock keeps equal to the state this transaction read. The
   * backup file is created first with `wx`, which refuses an existing target and an unwritable
   * directory with an error that rolls everything back. A backup file a failed run left stays: a
   * complete copy of the unchanged store when the copy finished and a later write failed, or an
   * empty or partial file when the copy itself failed part way, which is no backup. Only the data
   * and factor columns change: an account write that read its row before the re-seal still applies
   * after it.
   */
  async rewriteStoredCredentials(
    rewrite: StoredCredentialRewrite,
    backupLabel: string,
  ): Promise<StoredCredentialRewriteResult> {
    this.ensureDb();
    if (this.dbPath === ":memory:") {
      throw new Error("An in-memory SQLite store cannot be backed up, so its credentials are not re-sealed");
    }
    const backup = `${this.dbPath}.${backupLabel}`;
    const fs = await import("fs");
    const run = this.db!.transaction((): StoredCredentialRewriteResult => {
      if (envelopeStateOf(this.readEnvelopeMarker()) === "v1-retired") return { kind: "already-retired" };
      const rows = this.db!.prepare(
        "SELECT user_id, data FROM user_storage WHERE collection = 'connections' ORDER BY user_id",
      ).all() as { user_id: string; data: string }[];
      const rowWrites: { userId: string; data: string }[] = [];
      for (const row of rows) {
        const next = rewrite.connections(row.user_id, row.data);
        if (next !== null) rowWrites.push({ userId: row.user_id, data: next });
      }
      const accounts = this.db!.prepare(
        "SELECT email, totp_secret, totp_pending FROM accounts ORDER BY email",
      ).all() as { email: string; totp_secret: string | null; totp_pending: string | null }[];
      const factorWrites: { email: string; next: Pick<StoredFactorRow, "totpSecret" | "totpPending"> }[] = [];
      for (const row of accounts) {
        const next = rewrite.factors({ email: row.email, totpSecret: row.totp_secret, totpPending: row.totp_pending });
        if (next !== null) factorWrites.push({ email: row.email, next });
      }
      rewrite.beforeRetire();
      // Created first, empty, with the store file's own mode, so the copy of every credential is no more readable
      // than the store; `wx` refuses a target that already exists. VACUUM INTO accepts an empty target.
      // turbopackIgnore: an operator's path, not a project file; storageLocation (src/lib/data-dir.ts) says why.
      fs.closeSync(fs.openSync(/* turbopackIgnore: true */ backup, "wx", fs.statSync(this.dbPath).mode & 0o777));
      const copier = new Database(this.dbPath) as BetterSqlite3.Database;
      try {
        copier.prepare("VACUUM INTO ?").run(backup);
      } finally {
        copier.close();
      }
      const updateRow = this.db!.prepare(
        "UPDATE user_storage SET data = ? WHERE user_id = ? AND collection = 'connections'",
      );
      for (const { userId, data } of rowWrites) updateRow.run(data, userId);
      const updateFactors = this.db!.prepare("UPDATE accounts SET totp_secret = ?, totp_pending = ? WHERE email = ?");
      for (const { email, next } of factorWrites) updateFactors.run(next.totpSecret, next.totpPending, email);
      this.db!.prepare(
        `INSERT INTO storage_meta (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(CREDENTIAL_ENVELOPE_KEY, RETIRED_ENVELOPE_MARKER);
      return { kind: "rewritten", backup };
    });
    return run.immediate();
  }

  async readDesiredProviderSet(): Promise<ProviderSetVersion | null> {
    this.ensureDb();
    const row = this.db!.prepare(
      `SELECT ${SET_VERSION_COLUMNS} FROM provider_set_versions ORDER BY version DESC LIMIT 1`,
    ).get() as ProviderSetVersionRow | undefined;
    return row ? setVersionFromRow(row) : null;
  }

  async listProviderSetVersions(): Promise<ProviderSetVersionSummary[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${SET_SUMMARY_COLUMNS} FROM provider_set_versions ORDER BY version DESC`,
    ).all() as ProviderSetSummaryRow[];
    return rows.map(setSummaryFromRow);
  }

  async readProviderSetVersion(version: number): Promise<ProviderSetVersion | null> {
    this.ensureDb();
    const row = this.db!.prepare(`SELECT ${SET_VERSION_COLUMNS} FROM provider_set_versions WHERE version = ?`).get(
      version,
    ) as ProviderSetVersionRow | undefined;
    return row ? setVersionFromRow(row) : null;
  }

  async writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string): Promise<void> {
    this.ensureDb();
    const write = this.db!.transaction(() => {
      this.db!.prepare("DELETE FROM provider_set_plans WHERE expires_at < ?").run(purgeExpiredBefore);
      this.db!.prepare(`INSERT INTO provider_set_plans (${PLAN_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        ...planValues(plan),
      );
    });
    write.immediate();
  }

  async readProviderPlan(id: string): Promise<StoredProviderPlan | null> {
    this.ensureDb();
    const row = this.db!.prepare(`SELECT ${PLAN_COLUMNS} FROM provider_set_plans WHERE id = ?`).get(id) as
      ProviderPlanRow | undefined;
    return row ? planFromRow(row) : null;
  }

  /**
   * `ProviderSetStore.applyProviderPlan`: one IMMEDIATE transaction, so the write lock is held from the plan read to
   * the commit and a second apply, in this process or another, reads the version this one wrote.
   */
  async applyProviderPlan(apply: ProviderPlanApply): Promise<ProviderSetVersion> {
    this.ensureDb();
    const run = this.db!.transaction((): ProviderSetVersion => {
      const row = this.db!.prepare(`SELECT ${PLAN_COLUMNS} FROM provider_set_plans WHERE id = ?`).get(apply.id) as
        ProviderPlanRow | undefined;
      if (!row) throw new ProviderSetConflict("plan-missing");
      const plan = planFromRow(row);
      if (plan.expiresAt <= apply.now) throw new ProviderSetConflict("plan-expired");
      const written = this.appendSetVersion({ ...plan, author: apply.author, now: apply.now });
      this.db!.prepare("DELETE FROM provider_set_plans WHERE id = ?").run(plan.id);
      return written;
    });
    return run.immediate();
  }

  /** `ProviderSetStore.saveProviderSet`: one IMMEDIATE transaction, as `applyProviderPlan`. */
  async saveProviderSet(save: ProviderSetSave): Promise<ProviderSetVersion> {
    this.ensureDb();
    return this.db!.transaction(() => this.appendSetVersion(save)).immediate();
  }

  /** Writes the version `save` makes, unless its base is not the highest. Runs inside a transaction that holds the write lock. */
  private appendSetVersion(save: ProviderSetSave): ProviderSetVersion {
    const highest = this.db!.prepare(
      "SELECT COALESCE(MAX(version), 0) AS version FROM provider_set_versions",
    ).get() as {
      version: number;
    };
    if (highest.version !== save.baseVersion) throw new ProviderSetConflict("base-moved");
    const written = savedVersion(save);
    this.db!.prepare(`INSERT INTO provider_set_versions (${SET_VERSION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      ...setVersionValues(written),
    );
    return written;
  }

  async readProviderSetHistory(limit: number): Promise<ProviderSetHistoryRow[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${SET_VERSION_COLUMNS} FROM provider_set_versions ORDER BY version DESC LIMIT ?`,
    ).all(limit) as ProviderSetVersionRow[];
    return rows.map(historyRow);
  }

  async reportReplica(row: StoredReplica): Promise<void> {
    this.ensureDb();
    this.db!.prepare(
      `INSERT INTO provider_replicas (${REPLICA_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (replica) DO UPDATE SET running_version = excluded.running_version,
         running_digest = excluded.running_digest, state = excluded.state, detail = excluded.detail,
         booted_at = excluded.booted_at, seen_at = excluded.seen_at`,
    ).run(...replicaValues(row));
  }

  async listReplicas(): Promise<StoredReplica[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${REPLICA_COLUMNS} FROM provider_replicas ORDER BY replica`,
    ).all() as ReplicaRow[];
    return rows.map(replicaFromRow);
  }

  async pruneReplicas(seenBefore: string): Promise<number> {
    this.ensureDb();
    return this.db!.prepare("DELETE FROM provider_replicas WHERE seen_at < ?").run(seenBefore).changes;
  }

  async listConnectionEngines(): Promise<StoredConnectionEngines> {
    this.ensureDb();
    const rows = this.db!.prepare(
      "SELECT user_id, data FROM user_storage WHERE collection = 'connections' ORDER BY user_id",
    ).all() as { user_id: string; data: string }[];
    return connectionEnginesOf(rows);
  }

  async readNewestSettings(): Promise<StoredSettings> {
    this.ensureDb();
    const row = this.db!.prepare(
      `SELECT v.version, v.document, v.signature,
         ${boundedSealed("json_group_object(CAST(name AS TEXT), CAST(sealed AS TEXT))", "settings_secrets")} AS sealed
       FROM (SELECT 1) one
       LEFT JOIN (SELECT ${SETTINGS_COLUMNS} FROM settings_versions WHERE version > 0 ORDER BY version DESC LIMIT 1) v ON 1 = 1`,
    ).get() as StoredSettingsRow;
    return settingsFromRow(row);
  }

  async listSettingsVersions(limit: number): Promise<SettingsVersionRow[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${SETTINGS_COLUMNS} FROM settings_versions WHERE version > 0 ORDER BY version DESC LIMIT ?`,
    ).all(versionNumber("limit", limit)) as SettingsVersionRow[];
    return rows.map(versionFromRow);
  }

  async readSettingsVersion(version: number): Promise<SettingsVersionRow | null> {
    this.ensureDb();
    const row = this.db!.prepare(`SELECT ${SETTINGS_COLUMNS} FROM settings_versions WHERE version = ?`).get(
      versionNumber("version", version),
    ) as SettingsVersionRow | undefined;
    return row ? versionFromRow(row) : null;
  }

  /**
   * `SettingsStore.saveSettings`: one IMMEDIATE transaction, so the write lock is held from the comparison to the commit
   * and a second save, in this process or another, reads the version this one wrote.
   */
  async saveSettings(write: SettingsWrite): Promise<void> {
    this.ensureDb();
    const version = versionAfter(write.base);
    const save = this.db!.transaction(() => {
      const highest = this.db!.prepare(
        "SELECT COALESCE(MAX(version), 0) AS version FROM settings_versions WHERE version > 0",
      ).get() as { version: number };
      if (highest.version !== write.base) throw new SettingsConflict(highest.version);
      this.db!.prepare("INSERT INTO settings_versions (version, document, signature) VALUES (?, ?, ?)").run(
        version,
        write.document,
        write.signature,
      );
      const seal = this.db!.prepare(
        "INSERT INTO settings_secrets (name, sealed) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed",
      );
      for (const [name, sealed] of Object.entries(write.seal)) seal.run(name, sealed);
      // A key column that is TEXT takes NULL in SQLite, and NULL is neither in a list nor not in it.
      const [isRemoved, names] =
        "allBut" in write.remove ? ["name IS NULL OR name NOT IN", write.remove.allBut] : ["name IN", write.remove];
      this.db!.prepare(`DELETE FROM settings_secrets WHERE ${isRemoved} (SELECT value FROM json_each(?))`).run(
        JSON.stringify(names),
      );
    });
    save.immediate();
  }

  /** SQLite has no roles: whoever opens the file may do anything in it. */
  async storeRoleIsSuperuser(): Promise<null> {
    return null;
  }

  async listOwnerKeys(): Promise<StoredOwnerKey[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      "SELECT user_id, collection, updated_at FROM user_storage ORDER BY user_id, collection",
    ).all() as OwnerRow[];
    return ownerKeysOf(rows);
  }

  async hasOwnerRows(owner: string): Promise<boolean> {
    this.ensureDb();
    return this.hasRows(owner);
  }

  async recordOwnerClaims(offers: readonly OwnerClaimOffer[]): Promise<void> {
    this.ensureDb();
    const record = this.db!.transaction(() => {
      for (const offer of offers) {
        assertLegacyKey(offer.legacyKey);
        if (!this.hasRows(offer.legacyKey) || this.hasRows(subjectOwnerKey(offer.subject))) continue;
        const movedAway = this.db!.prepare(
          "SELECT 1 FROM storage_owner_claims WHERE legacy_key = ? AND subject <> ? AND state = 'moved'",
        ).get(offer.legacyKey, offer.subject);
        this.db!.prepare(
          `INSERT INTO storage_owner_claims AS claim (${OWNER_CLAIM_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (legacy_key, subject) DO UPDATE SET issuer = excluded.issuer, display_name = excluded.display_name,
             evidence = excluded.evidence, offered_at = excluded.offered_at
           WHERE claim.state IN ('pending', 'blocked')`,
        ).run(...ownerClaimValues(claimOfOffer(offer, movedAway !== undefined)));
      }
    });
    record.immediate();
  }

  async listOwnerClaims(): Promise<StoredOwnerClaim[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${OWNER_CLAIM_COLUMNS} FROM storage_owner_claims ORDER BY ${OWNER_CLAIM_ORDER}`,
    ).all() as OwnerClaimRow[];
    return rows.map(ownerClaimFromRow);
  }

  async readOwnerClaims(subject: string): Promise<StoredOwnerClaim[]> {
    this.ensureDb();
    const rows = this.db!.prepare(
      `SELECT ${OWNER_CLAIM_COLUMNS} FROM storage_owner_claims WHERE subject = ? ORDER BY ${OWNER_CLAIM_ORDER}`,
    ).all(subject) as OwnerClaimRow[];
    return rows.map(ownerClaimFromRow);
  }

  async refuseOwnerClaim(refusal: OwnerClaimRefusal): Promise<StoredOwnerClaim> {
    this.ensureDb();
    const refuse = this.db!.transaction((): StoredOwnerClaim => {
      const row = this.db!.prepare(
        `SELECT ${OWNER_CLAIM_COLUMNS} FROM storage_owner_claims WHERE legacy_key = ? AND subject = ?`,
      ).get(refusal.legacyKey, refusal.subject) as OwnerClaimRow | undefined;
      const claim = undecidedClaim(row && ownerClaimFromRow(row));
      return this.writeClaimState({
        ...claim,
        state: "refused",
        blockedReason: null,
        decidedAt: refusal.decidedAt,
        decidedBy: refusal.decidedBy,
      });
    });
    return refuse.immediate();
  }

  async deleteOwnerRows(legacyKey: string): Promise<number> {
    this.ensureDb();
    assertLegacyKey(legacyKey);
    const remove = this.db!.transaction((): number => {
      const open = this.db!.prepare(
        "SELECT 1 FROM storage_owner_claims WHERE legacy_key = ? AND state IN ('pending', 'blocked')",
      ).get(legacyKey);
      if (open !== undefined) throw new OwnerClaimConflict("claim-open");
      return this.db!.prepare("DELETE FROM user_storage WHERE user_id = ?").run(legacyKey).changes;
    });
    return remove.immediate();
  }

  /**
   * `SealableStorageProvider.moveResealedOwnerRows`: one IMMEDIATE transaction, so the write lock is held from the claim
   * read to the commit, and a second move, in this process or another, reads the claims this one settled.
   */
  async moveResealedOwnerRows(move: OwnerRowsMove, reseal: OwnerConnectionsReseal): Promise<StoredOwnerClaim> {
    this.ensureDb();
    const run = this.db!.transaction((): StoredOwnerClaim => {
      const claims = this.db!.prepare(
        `SELECT ${OWNER_CLAIM_COLUMNS} FROM storage_owner_claims WHERE legacy_key = ? OR subject = ?`,
      ).all(move.legacyKey, move.subject) as OwnerClaimRow[];
      const claim = claimToMove(claims.map(ownerClaimFromRow), move);
      const owner = subjectOwnerKey(move.subject);
      if (!this.hasRows(move.legacyKey)) throw new OwnerClaimConflict("key-empty");
      if (this.hasRows(owner)) throw new OwnerClaimConflict("subject-has-rows");
      const stored = this.db!.prepare(
        "SELECT data FROM user_storage WHERE user_id = ? AND collection = 'connections'",
      ).get(move.legacyKey) as { data: string } | undefined;
      if (stored !== undefined) {
        const resealed = reseal(stored.data);
        if (resealed.kind === "blocked") {
          return this.writeClaimState({ ...claim, state: "blocked", blockedReason: resealed.reason });
        }
        this.db!.prepare("UPDATE user_storage SET data = ? WHERE user_id = ? AND collection = 'connections'").run(
          resealed.data,
          move.legacyKey,
        );
      }
      this.db!.prepare("UPDATE user_storage SET user_id = ? WHERE user_id = ?").run(owner, move.legacyKey);
      this.db!.prepare(
        `UPDATE storage_owner_claims SET state = 'refused', blocked_reason = NULL, decided_at = ?, decided_by = ?
         WHERE legacy_key = ? AND subject <> ? AND state IN ('pending', 'blocked')`,
      ).run(move.decidedAt, move.decidedBy, move.legacyKey, move.subject);
      return this.writeClaimState({
        ...claim,
        state: "moved",
        blockedReason: null,
        decidedAt: move.decidedAt,
        decidedBy: move.decidedBy,
      });
    });
    return run.immediate();
  }

  /** Inside a write transaction: write the claim's state and decision columns, and return it as stored. */
  private writeClaimState(claim: StoredOwnerClaim): StoredOwnerClaim {
    this.db!.prepare(
      `UPDATE storage_owner_claims SET state = ?, blocked_reason = ?, decided_at = ?, decided_by = ?
       WHERE legacy_key = ? AND subject = ?`,
    ).run(claim.state, claim.blockedReason, claim.decidedAt, claim.decidedBy, claim.legacyKey, claim.subject);
    return claim;
  }

  /** Whether `owner` has any `user_storage` row. */
  private hasRows(owner: string): boolean {
    return this.db!.prepare("SELECT 1 FROM user_storage WHERE user_id = ? LIMIT 1").get(owner) !== undefined;
  }

  /** The `credential_envelope` row's value, or undefined when the store has none. */
  private readEnvelopeMarker(): string | undefined {
    const row = this.db!.prepare("SELECT value FROM storage_meta WHERE key = ?").get(CREDENTIAL_ENVELOPE_KEY) as
      { value: string } | undefined;
    return row?.value;
  }

  /** Inside a write transaction: purge old spent rows, then spend this one; false when it was spent. */
  private spendChallenge(challenge: SpentChallenge, purgeSpentBefore: string): boolean {
    this.db!.prepare("DELETE FROM passkey_spent_challenges WHERE expires_at < ?").run(purgeSpentBefore);
    const spent = this.db!.prepare(
      "INSERT INTO passkey_spent_challenges (challenge_hash, expires_at) VALUES (?, ?) ON CONFLICT (challenge_hash) DO NOTHING",
    ).run(challenge.hash, challenge.expiresAt);
    return spent.changes > 0;
  }

  /** Inside a write transaction: throwing rolls the write back. */
  private assertEnabledAdmin(): void {
    const row = this.db!.prepare("SELECT COUNT(*) AS n FROM accounts WHERE role = 'admin' AND disabled = 0").get() as {
      n: number;
    };
    if (row.n === 0) throw new LastAdminError();
  }

  async getMaskingPolicy(): Promise<MaskingConfig | null> {
    this.ensureDb();
    const row = this.db!.prepare("SELECT value FROM storage_meta WHERE key = ?").get(MASKING_POLICY_META_KEY) as
      { value: string } | undefined;
    if (!row) return null;
    return parseStoredMaskingPolicyJson(row.value);
  }

  async setMaskingPolicy(policy: MaskingConfig): Promise<void> {
    this.ensureDb();
    this.db!.prepare(
      `INSERT INTO storage_meta (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    ).run(MASKING_POLICY_META_KEY, JSON.stringify(policy));
  }

  async initializeMaskingPolicy(
    decide: (legacyRows: readonly LegacyMaskingConfigRow[]) => MaskingPolicyInitDecision,
  ): Promise<MaskingPolicyInitResult> {
    this.ensureDb();
    const run = this.db!.transaction((): MaskingPolicyInitResult => {
      const existing = this.db!.prepare("SELECT value FROM storage_meta WHERE key = ?").get(MASKING_POLICY_META_KEY) as
        { value: string } | undefined;
      if (existing) {
        return { outcome: "existing", policy: parseStoredMaskingPolicyJson(existing.value) };
      }

      const rows = this.db!.prepare(
        `SELECT u.user_id, u.data, a.role
         FROM user_storage u
         LEFT JOIN accounts a ON a.email = u.user_id
         WHERE u.collection = ?
         ORDER BY u.user_id`,
      ).all(LEGACY_MASKING_CONFIG_COLLECTION) as { user_id: string; data: string; role: string | null }[];

      const legacyRows: LegacyMaskingConfigRow[] = rows.map((row) => ({
        userId: row.user_id,
        data: row.data,
        isAdmin: legacyRowIsAdmin(row.role),
      }));

      const decision = decide(legacyRows);
      this.db!.prepare(
        `INSERT INTO storage_meta (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
      ).run(MASKING_POLICY_META_KEY, JSON.stringify(decision.policy));
      return { outcome: "initialized", decision };
    });
    return run.immediate();
  }

  async isHealthy(): Promise<boolean> {
    try {
      this.ensureDb();
      const result = this.db!.prepare("SELECT 1 as ok").get() as { ok: number };
      return result?.ok === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private ensureDb(): void {
    if (!this.db) {
      throw new Error("SQLite storage not initialized. Call initialize() first.");
    }
  }
}
