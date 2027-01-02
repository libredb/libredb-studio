/**
 * PostgreSQL Server Storage Provider
 * Uses the existing `pg` package (already a project dependency).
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
  StoredConnectionEngines,
  StoredCredentialRewrite,
  StoredCredentialRewriteResult,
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
  StoreSettingMissingError,
} from "../types";
import type { DatabaseConnection } from "@/lib/types";
import type { MaskingConfig } from "@/lib/data-masking";
import { legacyRowIsAdmin, parseStoredMaskingPolicyJson } from "@/lib/masking-policy-config";
import { readSchemaName } from "../schema-name";
import { logger } from "@/lib/logger";
import { storagePoolConfig } from "../pool-config";

let Pool: typeof import("pg").Pool;
type PoolClient = import("pg").PoolClient;
type QueryResult = import("pg").QueryResult;
/** A query with a limit of its own: pg reads query_timeout from it, and @types/pg declares it on the client's config only. */
type LimitedQuery = import("pg").QueryConfig & { query_timeout: number };

const PERMISSION_PROBLEM =
  "PostgreSQL storage cannot create or check its tables: the user in STORAGE_POSTGRES_URL lacks a privilege. It needs CREATE on the schema, and REFERENCES on accounts to create the passkey tables, or a DBA creates passkey_users, passkey_credentials, passkey_spent_challenges and storage_owner_claims with their two indexes each first (docs/STORAGE.md, Manual Table Creation).";

// PostgreSQL checks that the caller owns the table before it honours IF NOT EXISTS on CREATE
// INDEX, so an app user that does not own a DBA-created table fails on an index that exists.
// initialize() therefore creates an index only when the schema lacks it.
// Each index with the table and column it covers; an index always lives in its table's schema. The two `moved`
// indexes are what keeps one earlier key with one subject, and one subject with one earlier key.
const STORE_INDEXES: Record<string, { table: string; column: string; unique?: true; where?: string }> = {
  passkey_credentials_account: { table: "passkey_credentials", column: "account_email" },
  passkey_spent_challenges_expiry: { table: "passkey_spent_challenges", column: "expires_at" },
  storage_owner_claims_moved_key: {
    table: "storage_owner_claims",
    column: "legacy_key",
    unique: true,
    where: "state = 'moved'",
  },
  storage_owner_claims_moved_subject: {
    table: "storage_owner_claims",
    column: "subject",
    unique: true,
    where: "state = 'moved'",
  },
};

/**
 * Every storage table by its unqualified name, in the order the re-seal backs them up. The backup
 * copies all of them, so "complete" means every table the store holds.
 */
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

/** A backup label becomes part of a table name, so it is held to letters, digits and dashes. */
const BACKUP_LABEL = /^[A-Za-z0-9-]+$/;
/**
 * The key of the transaction-scoped advisory lock initialize takes around its table DDL: a fixed number, the bytes of
 * "LibreDBS" read as a signed 64-bit integer, so it names this lock and nothing else in the database.
 */
const STORAGE_SCHEMA_LOCK = "5506040262901908051";

const SETTINGS_COLUMNS = `version, ${boundedColumn("document")}, ${boundedColumn("signature")}`;
/** How long a read that a request waits for may take, each statement of a save, and each of a replica's report. */
const SETTINGS_READ_MS = 2000;

// PostgreSQL SQLSTATE insufficient_privilege.
const INSUFFICIENT_PRIVILEGE = "42501";

function logCheckedOutError(error: Error): void {
  logger.warn("PostgreSQL storage connection error during a transaction", {
    provider: "postgres",
    error: error.message,
    code: (error as { code?: string }).code,
  });
}

export class PostgresStorageProvider implements SealableStorageProvider {
  private pool: InstanceType<typeof import("pg").Pool> | null = null;
  private connectionString: string;
  /** STORAGE_POSTGRES_SCHEMA, or undefined to leave the tables unqualified as before it existed. */
  private readonly schema: string | undefined;
  /** Every storage table as statements name it, through `qualify`. */
  private readonly tables: {
    storageMeta: string;
    userStorage: string;
    accounts: string;
    passkeyUsers: string;
    passkeyCredentials: string;
    passkeySpentChallenges: string;
    providerSetVersions: string;
    providerSetPlans: string;
    providerReplicas: string;
    ownerClaims: string;
    settingsVersions: string;
    settingsSecrets: string;
  };

  constructor(connectionString?: string) {
    this.connectionString = connectionString || process.env.STORAGE_POSTGRES_URL || "";
    this.schema = readSchemaName("STORAGE_POSTGRES_SCHEMA");
    this.tables = {
      storageMeta: this.qualify("storage_meta"),
      userStorage: this.qualify("user_storage"),
      accounts: this.qualify("accounts"),
      passkeyUsers: this.qualify("passkey_users"),
      passkeyCredentials: this.qualify("passkey_credentials"),
      passkeySpentChallenges: this.qualify("passkey_spent_challenges"),
      providerSetVersions: this.qualify("provider_set_versions"),
      providerSetPlans: this.qualify("provider_set_plans"),
      providerReplicas: this.qualify("provider_replicas"),
      ownerClaims: this.qualify("storage_owner_claims"),
      settingsVersions: this.qualify("settings_versions"),
      settingsSecrets: this.qualify("settings_secrets"),
    };
  }

  /**
   * A table or index name as every statement writes it: `"<schema>".<name>` with
   * STORAGE_POSTGRES_SCHEMA set, so the tables never follow a search_path into another schema,
   * and the bare name, exactly as before, without it.
   */
  private qualify(name: string): string {
    return this.schema ? `"${this.schema}".${name}` : name;
  }

  async initialize(): Promise<void> {
    if (!this.connectionString) {
      throw new StoreSettingMissingError("STORAGE_POSTGRES_URL is required when STORAGE_PROVIDER=postgres");
    }

    const config = storagePoolConfig(this.connectionString);

    // Dynamic import to avoid requiring pg when not needed
    if (!Pool) {
      const pg = await import("pg");
      Pool = pg.Pool;
    }

    this.pool = new Pool(config);

    // An idle client the server drops has no query to reject, so `pg` destroys it and
    // emits on the pool; an `error` event with no listener is an uncaught exception. This
    // pool is long-lived and serves every request while STORAGE_PROVIDER=postgres, so
    // without this handler a dropped idle connection crashes the server (#298). The
    // client is already gone — log it and let the pool open a fresh one on next acquire.
    this.pool.on("error", (error: unknown) => {
      logger.error("PostgreSQL storage pool client error", error, { provider: "postgres" });
    });

    try {
      // Studio never creates the schema: it belongs to whoever provisions the database, and the
      // role it runs as should hold no CREATE on the database.
      if (this.schema) {
        const { rows } = await this.pool.query(
          "SELECT quote_ident(current_user) AS role, EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS present",
          [this.schema],
        );
        const { role, present } = (rows as { role: string; present: boolean }[])[0];
        if (!present) {
          throw new Error(
            `schema ${this.schema} does not exist: create it with CREATE SCHEMA ${this.schema} AUTHORIZATION ${role}`,
          );
        }
      }
      // Create table. storage_meta records facts about the store itself, such as its credential
      // envelope state. One transaction, and the advisory lock comes first: PostgreSQL lets only one
      // of several sessions running CREATE TABLE IF NOT EXISTS for a missing table at once create
      // it, and the others fail on a unique index of pg_type, so replicas starting together would
      // fail their first request. The lock is held until every table and index is committed; the next replica
      // then finds them all. Under the lock, a store none of whose tables exists yet is created from
      // nothing, holds no version 1 value, and records version 1 as retired and the version that
      // created it in the same transaction; a store that existed before gets neither row.
      await this.transaction(async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(${STORAGE_SCHEMA_LOCK})`);
        const existing = await client.query(
          "SELECT table_name FROM unnest($1::text[]) AS store(table_name) WHERE to_regclass(table_name) IS NOT NULL",
          [STORE_TABLES.map((table) => this.qualify(table))],
        );
        await client.query(`
        CREATE TABLE IF NOT EXISTS ${this.tables.storageMeta} (
          key        TEXT PRIMARY KEY,
          value      TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.userStorage} (
          user_id    TEXT NOT NULL,
          collection TEXT NOT NULL,
          data       TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, collection)
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.accounts} (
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
        CREATE TABLE IF NOT EXISTS ${this.tables.passkeyUsers} (
          account_email TEXT PRIMARY KEY REFERENCES ${this.tables.accounts}(email) ON DELETE CASCADE,
          user_handle   TEXT NOT NULL UNIQUE,
          created_at    TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.passkeyCredentials} (
          id              TEXT PRIMARY KEY,
          credential_id   TEXT NOT NULL UNIQUE,
          account_email   TEXT NOT NULL REFERENCES ${this.tables.passkeyUsers}(account_email) ON DELETE CASCADE,
          public_key      TEXT NOT NULL,
          sign_count      BIGINT NOT NULL,
          transports      TEXT NOT NULL,
          backup_eligible INTEGER NOT NULL,
          backup_state    INTEGER NOT NULL,
          rp_id           TEXT NOT NULL,
          name            TEXT NOT NULL,
          created_at      TEXT NOT NULL,
          last_used_at    TEXT
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.passkeySpentChallenges} (
          challenge_hash TEXT PRIMARY KEY,
          expires_at     TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.providerSetVersions} (
          version    INTEGER PRIMARY KEY,
          document   TEXT NOT NULL,
          digest     TEXT NOT NULL,
          author     TEXT NOT NULL,
          action     TEXT NOT NULL,
          subject    TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.providerSetPlans} (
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
        CREATE TABLE IF NOT EXISTS ${this.tables.providerReplicas} (
          replica         TEXT PRIMARY KEY,
          running_version INTEGER,
          running_digest  TEXT,
          state           TEXT NOT NULL,
          detail          TEXT,
          booted_at       TEXT NOT NULL,
          seen_at         TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.ownerClaims} (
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
        CREATE TABLE IF NOT EXISTS ${this.tables.settingsVersions} (
          version    INTEGER PRIMARY KEY,
          document   TEXT NOT NULL,
          signature  TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${this.tables.settingsSecrets} (
          name       TEXT PRIMARY KEY,
          sealed     TEXT NOT NULL
        )
      `);
        if (existing.rows.length === 0) {
          await client.query(`INSERT INTO ${this.tables.storageMeta} (key, value) VALUES ($1, $2), ($3, $4)`, [
            CREDENTIAL_ENVELOPE_KEY,
            RETIRED_ENVELOPE_MARKER,
            CREATED_BY_KEY,
            creatingVersion(),
          ]);
          const first = firstVersion();
          if (first !== null) await this.appendSetVersion(client, first);
        }
        // The indexes under the same lock, for the same reason: two sessions creating one missing index at
        // once fail on a unique index of pg_class. Keyed by the name to_regclass() looks up, which carries the schema
        // when one is set; only the missing ones are created, because CREATE INDEX checks table ownership first.
        const indexes = new Map(
          Object.entries(STORE_INDEXES).map(([index, { table, column, unique, where }]) => [
            this.qualify(index),
            `CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${index} ON ${this.qualify(table)} (${column})${where ? ` WHERE ${where}` : ""}`,
          ]),
        );
        const missing = await client.query(
          "SELECT index_name FROM unnest($1::text[]) AS wanted(index_name) WHERE to_regclass(index_name) IS NULL",
          [[...indexes.keys()]],
        );
        for (const { index_name } of missing.rows as { index_name: string }[]) {
          // oxlint-disable-next-line no-await-in-loop -- one DDL statement at a time on the transaction's client.
          await client.query(indexes.get(index_name)!);
        }
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes("does not support SSL")) {
        throw new Error(
          "PostgreSQL storage connection failed: server does not support SSL. Add ?sslmode=disable to STORAGE_POSTGRES_URL for local PostgreSQL.",
          { cause: error },
        );
      }
      logger.error("PostgreSQL storage initialization failed", error, { provider: "postgres" });
      // PostgreSQL checks CREATE on the schema even when every table already exists, so a
      // missing grant stops every start; say which grants and where the manual DDL lives.
      if ((error as { code?: string }).code === INSUFFICIENT_PRIVILEGE) {
        throw new Error(PERMISSION_PROBLEM, { cause: error });
      }
      throw error;
    }
  }

  async getAllData(userId: string): Promise<Partial<StorageData>> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT collection, data FROM ${this.tables.userStorage} WHERE user_id = $1`,
      [userId],
    );

    const result: Partial<StorageData> = {};
    for (const row of rows) {
      if (row.collection === LEGACY_MASKING_CONFIG_COLLECTION) continue;
      try {
        (result as Record<string, unknown>)[row.collection] = JSON.parse(row.data);
      } catch {
        logger.warn("Skipping corrupted storage data", { provider: "postgres", collection: row.collection });
      }
    }
    return result;
  }

  async getCollection<K extends StorageCollection>(userId: string, collection: K): Promise<StorageData[K] | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT data FROM ${this.tables.userStorage} WHERE user_id = $1 AND collection = $2`,
      [userId, collection],
    );
    if (rows.length === 0) return null;
    try {
      return JSON.parse(rows[0].data) as StorageData[K];
    } catch {
      logger.warn("Corrupted data in storage collection", { provider: "postgres", collection });
      return null;
    }
  }

  async setCollection<K extends StorageCollection>(userId: string, collection: K, data: StorageData[K]): Promise<void> {
    this.ensurePool();
    await this.pool!.query(
      `INSERT INTO ${this.tables.userStorage} (user_id, collection, data, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id, collection)
       DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [userId, collection, JSON.stringify(data)],
    );
  }

  /**
   * `SealableStorageProvider.mergeOverStoredConnections`: one transaction whose read of the stored connection list takes
   * the row's lock (`FOR UPDATE`), so no other writer writes that row between the read and the commit. A user with no
   * row yet holds no lock, and the list is then checked against none, the strictest reading.
   */
  async mergeOverStoredConnections(
    userId: string,
    connections: (stored: string | null) => DatabaseConnection[],
  ): Promise<void> {
    this.ensurePool();
    await this.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT data FROM ${this.tables.userStorage} WHERE user_id = $1 AND collection = $2 FOR UPDATE`,
        [userId, "connections"],
      );
      const stored = (rows as { data: string }[])[0];
      await client.query(
        `INSERT INTO ${this.tables.userStorage} (user_id, collection, data, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (user_id, collection)
         DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
        [userId, "connections", JSON.stringify(connections(stored ? stored.data : null))],
      );
    });
  }

  async listAccounts(): Promise<StoredAccount[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT email, password_hash, role, totp_secret, totp_pending, disabled, session_version, created_at, updated_at
       FROM ${this.tables.accounts} ORDER BY email`,
    );
    return (rows as AccountRow[]).map(accountFromRow);
  }

  async getAccount(email: string): Promise<StoredAccount | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT email, password_hash, role, totp_secret, totp_pending, disabled, session_version, created_at, updated_at
       FROM ${this.tables.accounts} WHERE email = $1`,
      [email],
    );
    const row = (rows as AccountRow[])[0];
    return row ? accountFromRow(row) : null;
  }

  async insertAccount(account: StoredAccount): Promise<void> {
    this.ensurePool();
    // Passkey rows under this email exist only when a delete outside Studio skipped the foreign
    // keys, as a session with session_replication_role = replica does; they must not pass to the
    // new account. The purge runs first and a failed insert rolls both back. It cannot deadlock
    // with insertPasskey, which locks the account row first: no account row exists under this
    // email until this insert, so no passkey write holds a lock this transaction waits behind.
    const removed = await this.transaction(async (client) => {
      const credentials = await client.query(`DELETE FROM ${this.tables.passkeyCredentials} WHERE account_email = $1`, [
        account.email,
      ]);
      const users = await client.query(`DELETE FROM ${this.tables.passkeyUsers} WHERE account_email = $1`, [
        account.email,
      ]);
      await client.query(
        `INSERT INTO ${this.tables.accounts} (email, password_hash, role, totp_secret, totp_pending, disabled, session_version, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          account.email,
          account.passwordHash,
          account.role,
          account.totpSecret,
          account.totpPending,
          account.disabled ? 1 : 0,
          account.sessionVersion,
          account.createdAt,
          account.updatedAt,
        ],
      );
      return (credentials.rowCount ?? 0) + (users.rowCount ?? 0);
    });
    if (removed > 0) {
      logger.warn(
        "Removed passkey rows that an account deleted outside Studio left under a reused email; PostgreSQL deletes outside Studio must keep session_replication_role = origin",
        { provider: "postgres", removed },
      );
    }
  }

  async updateAccount(account: StoredAccount, options: AccountUpdateOptions): Promise<number> {
    this.ensurePool();
    // The account row is written before any passkey row, the one lock order every account and
    // passkey write follows, so an owner removal and an admin clear cannot deadlock.
    return this.accountWrite(options, async (client) => {
      const applied = await client.query(
        `UPDATE ${this.tables.accounts}
         SET password_hash = $1, role = $2, totp_secret = $3, totp_pending = $4, disabled = $5, session_version = $6,
             updated_at = $7
         WHERE email = $8 AND session_version = $9 AND updated_at = $10`,
        [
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
        ],
      );
      if (!applied.rowCount) throw new AccountWriteConflict();
      if (!options.clearPasskeys) return 0;
      const cleared = await client.query(`DELETE FROM ${this.tables.passkeyCredentials} WHERE account_email = $1`, [
        account.email,
      ]);
      return cleared.rowCount ?? 0;
    });
  }

  async deleteAccount(email: string, options: AccountWriteOptions = {}): Promise<void> {
    this.ensurePool();
    // One transaction: an account removed without its rows would hand them to the next account
    // created with the same email.
    await this.accountWrite(options, async (client) => {
      await client.query(`DELETE FROM ${this.tables.accounts} WHERE email = $1`, [email]);
      await client.query(`DELETE FROM ${this.tables.userStorage} WHERE user_id = $1`, [email]);
    });
  }

  async listPasskeys(email: string): Promise<StoredPasskey[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${PASSKEY_COLUMNS} FROM ${this.tables.passkeyCredentials} WHERE account_email = $1 ORDER BY created_at, id`,
      [email],
    );
    return (rows as PasskeyRow[]).map(passkeyFromRow);
  }

  async countPasskeys(): Promise<Map<string, number>> {
    this.ensurePool();
    // COUNT(*) is bigint, which pg returns as a string.
    const { rows } = await this.pool!.query(
      `SELECT account_email, COUNT(*) AS n FROM ${this.tables.passkeyCredentials} GROUP BY account_email`,
    );
    return new Map((rows as { account_email: string; n: string }[]).map((row) => [row.account_email, Number(row.n)]));
  }

  async getPasskeyUserHandle(email: string): Promise<string | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT user_handle FROM ${this.tables.passkeyUsers} WHERE account_email = $1`,
      [email],
    );
    const row = (rows as { user_handle: string }[])[0];
    return row ? row.user_handle : null;
  }

  async findPasskey(credentialId: string): Promise<PasskeyMatch | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${PASSKEY_COLUMNS_OF_C}, u.user_handle
       FROM ${this.tables.passkeyCredentials} c JOIN ${this.tables.passkeyUsers} u ON u.account_email = c.account_email
       WHERE c.credential_id = $1`,
      [credentialId],
    );
    const row = (rows as (PasskeyRow & { user_handle: string })[])[0];
    return row ? { passkey: passkeyFromRow(row), userHandle: row.user_handle } : null;
  }

  async insertPasskey(write: PasskeyRegistrationWrite): Promise<void> {
    this.ensurePool();
    const { passkey } = write;
    await this.transaction(async (client) => {
      // The account row is locked before any passkey statement: the one lock order, and what
      // keeps two concurrent registrations from both passing the limit.
      const account = await client.query(
        `SELECT session_version FROM ${this.tables.accounts} WHERE email = $1 FOR UPDATE`,
        [passkey.accountEmail],
      );
      const locked = (account.rows as { session_version: number }[])[0];
      if (!locked) throw new PasskeyRegistrationConflict("account_missing");
      if (Number(locked.session_version) !== write.expectedSessionVersion) {
        throw new PasskeyRegistrationConflict("session_changed");
      }
      if (!(await this.spendChallenge(client, write.challenge, write.purgeSpentBefore))) {
        throw new PasskeyRegistrationConflict("challenge_spent");
      }
      const held = await client.query(
        `SELECT COUNT(*) AS n FROM ${this.tables.passkeyCredentials} WHERE account_email = $1`,
        [passkey.accountEmail],
      );
      if (Number((held.rows as { n: string }[])[0].n) >= write.maxPasskeys) {
        throw new PasskeyRegistrationConflict("passkey_limit");
      }
      await client.query(
        `INSERT INTO ${this.tables.passkeyUsers} (account_email, user_handle, created_at) VALUES ($1, $2, $3) ON CONFLICT (account_email) DO NOTHING`,
        [passkey.accountEmail, write.userHandle, passkey.createdAt],
      );
      const bound = await client.query(`SELECT user_handle FROM ${this.tables.passkeyUsers} WHERE account_email = $1`, [
        passkey.accountEmail,
      ]);
      if ((bound.rows as { user_handle: string }[])[0].user_handle !== write.userHandle) {
        throw new PasskeyRegistrationConflict("user_handle_changed");
      }
      const inserted = await client.query(
        `INSERT INTO ${this.tables.passkeyCredentials} (${PASSKEY_COLUMNS})
         VALUES ($1, $2, $3, $4, $5::bigint, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (credential_id) DO NOTHING`,
        [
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
        ],
      );
      if (!inserted.rowCount) throw new PasskeyRegistrationConflict("credential_registered");
    });
  }

  async recordPasskeySignIn(write: PasskeySignInWrite): Promise<void> {
    this.ensurePool();
    await this.transaction(async (client) => {
      // The account row first, the one lock order. FOR SHARE holds off every account write until
      // commit, so the session the route mints is the account as it was here, while sign-ins to the
      // same account still run side by side.
      const account = await client.query(
        `SELECT role, disabled, session_version FROM ${this.tables.accounts} WHERE email = $1 FOR SHARE`,
        [write.email],
      );
      const locked = (account.rows as Pick<AccountRow, "role" | "disabled" | "session_version">[])[0];
      if (
        !locked ||
        Number(locked.disabled) === 1 ||
        locked.role !== write.expectedRole ||
        Number(locked.session_version) !== write.expectedSessionVersion
      ) {
        throw new PasskeySignInConflict("account_changed");
      }
      if (!(await this.spendChallenge(client, write.challenge, write.purgeSpentBefore))) {
        throw new PasskeySignInConflict("challenge_spent");
      }
      // One guarded statement, so two sign-ins racing on one credential can never lower the
      // counter. An untyped parameter compared with 0 is inferred as integer and fails above
      // 2147483647, so every use of the counter is cast.
      const advanced = await client.query(
        `UPDATE ${this.tables.passkeyCredentials} SET sign_count = $1::bigint, backup_state = $2, last_used_at = $3 WHERE id = $4 AND ((sign_count = 0 AND $1::bigint = 0) OR sign_count < $1::bigint)`,
        [write.signCount, write.backupState ? 1 : 0, write.usedAt, write.id],
      );
      if (advanced.rowCount) return;
      const exists = await client.query(`SELECT 1 FROM ${this.tables.passkeyCredentials} WHERE id = $1`, [write.id]);
      throw new PasskeySignInConflict(exists.rows.length > 0 ? "counter_not_increased" : "credential_missing");
    });
  }

  async renamePasskey(email: string, id: string, name: string): Promise<boolean> {
    this.ensurePool();
    const renamed = await this.pool!.query(
      `UPDATE ${this.tables.passkeyCredentials} SET name = $1 WHERE id = $2 AND account_email = $3`,
      [name, id, email],
    );
    return (renamed.rowCount ?? 0) > 0;
  }

  async deletePasskey(write: PasskeyRemovalWrite): Promise<void> {
    this.ensurePool();
    // The account row first, then the credential: the lock order of every account and passkey write.
    await this.transaction(async (client) => {
      const moved = await client.query(
        `UPDATE ${this.tables.accounts} SET session_version = $1, updated_at = $2 WHERE email = $3 AND session_version = $4`,
        [write.nextSessionVersion, write.updatedAt, write.email, write.expectedSessionVersion],
      );
      if (!moved.rowCount) throw new PasskeyRemovalConflict("session_changed");
      const deleted = await client.query(
        `DELETE FROM ${this.tables.passkeyCredentials} WHERE id = $1 AND account_email = $2`,
        [write.id, write.email],
      );
      if (!deleted.rowCount) throw new PasskeyRemovalConflict("credential_missing");
    });
  }

  async readEnvelopeState(): Promise<CredentialEnvelopeState> {
    this.ensurePool();
    const { rows } = await this.pool!.query(`SELECT value FROM ${this.tables.storageMeta} WHERE key = $1`, [
      CREDENTIAL_ENVELOPE_KEY,
    ]);
    return envelopeStateOf((rows as { value: string }[])[0]?.value);
  }

  /**
   * The operator re-seal (`ServerStorageProvider.rewriteStoredCredentials`), in one transaction.
   * It first takes EXCLUSIVE locks on storage_meta, accounts, user_storage and settings_versions, in
   * that order (an account deletion locks accounts before user_storage, and a save of the settings
   * takes only settings_versions, so none can deadlock with it): reads go on, every such write and a
   * second re-seal wait until it commits, and the copies of the two settings tables are of one
   * version. The backup is a copy of every store table, `CREATE TABLE <table>_<label> AS TABLE
   * <table>` in the store's own schema, inside the same transaction, so it is durable with the data
   * and needs no file system; the label's dashes become underscores and its letters lower case.
   * Only the data and factor columns change: an account write that read its row before the re-seal
   * still applies after it. Any error before COMMIT, a lost connection included, rolls back the
   * backup tables, the rows and the marker alike. A connection lost during COMMIT itself can lose
   * only the answer to a commit that happened, so the caller is never told the store is unchanged;
   * a later run reports its state.
   */
  async rewriteStoredCredentials(
    rewrite: StoredCredentialRewrite,
    backupLabel: string,
  ): Promise<StoredCredentialRewriteResult> {
    this.ensurePool();
    if (!BACKUP_LABEL.test(backupLabel)) {
      throw new Error(`The backup label ${JSON.stringify(backupLabel)} must be letters, digits and dashes`);
    }
    const suffix = backupLabel.toLowerCase().replaceAll("-", "_");
    return this.transaction(async (client) => {
      await client.query(
        `LOCK TABLE ${this.tables.storageMeta}, ${this.tables.accounts}, ${this.tables.userStorage}, ${this.tables.settingsVersions} IN EXCLUSIVE MODE`,
      );
      const marker = await client.query(`SELECT value FROM ${this.tables.storageMeta} WHERE key = $1`, [
        CREDENTIAL_ENVELOPE_KEY,
      ]);
      if (envelopeStateOf((marker.rows as { value: string }[])[0]?.value) === "v1-retired") {
        return { kind: "already-retired" } as const;
      }
      const backups: string[] = [];
      for (const table of STORE_TABLES) {
        const copy = this.qualify(`${table}_${suffix}`);
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        await client.query(`CREATE TABLE ${copy} AS TABLE ${this.qualify(table)}`);
        backups.push(copy);
      }
      const rows = await client.query(
        `SELECT user_id, data FROM ${this.tables.userStorage} WHERE collection = 'connections' ORDER BY user_id`,
      );
      for (const row of rows.rows as { user_id: string; data: string }[]) {
        const next = rewrite.connections(row.user_id, row.data);
        if (next === null) continue;
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        await client.query(
          `UPDATE ${this.tables.userStorage} SET data = $1 WHERE user_id = $2 AND collection = 'connections'`,
          [next, row.user_id],
        );
      }
      const accounts = await client.query(
        `SELECT email, totp_secret, totp_pending FROM ${this.tables.accounts} ORDER BY email`,
      );
      for (const row of accounts.rows as { email: string; totp_secret: string | null; totp_pending: string | null }[]) {
        const next = rewrite.factors({ email: row.email, totpSecret: row.totp_secret, totpPending: row.totp_pending });
        if (next === null) continue;
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        await client.query(`UPDATE ${this.tables.accounts} SET totp_secret = $1, totp_pending = $2 WHERE email = $3`, [
          next.totpSecret,
          next.totpPending,
          row.email,
        ]);
      }
      rewrite.beforeRetire();
      await client.query(
        `INSERT INTO ${this.tables.storageMeta} (key, value, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [CREDENTIAL_ENVELOPE_KEY, RETIRED_ENVELOPE_MARKER],
      );
      return { kind: "rewritten", backup: backups.join(", ") } as const;
    });
  }

  async readDesiredProviderSet(): Promise<ProviderSetVersion | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${SET_VERSION_COLUMNS} FROM ${this.tables.providerSetVersions} ORDER BY version DESC LIMIT 1`,
    );
    const row = (rows as ProviderSetVersionRow[])[0];
    return row ? setVersionFromRow(row) : null;
  }

  async listProviderSetVersions(): Promise<ProviderSetVersionSummary[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${SET_SUMMARY_COLUMNS} FROM ${this.tables.providerSetVersions} ORDER BY version DESC`,
    );
    return (rows as ProviderSetSummaryRow[]).map(setSummaryFromRow);
  }

  async readProviderSetVersion(version: number): Promise<ProviderSetVersion | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${SET_VERSION_COLUMNS} FROM ${this.tables.providerSetVersions} WHERE version = $1`,
      [version],
    );
    const row = (rows as ProviderSetVersionRow[])[0];
    return row ? setVersionFromRow(row) : null;
  }

  async writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string): Promise<void> {
    this.ensurePool();
    await this.transaction(async (client) => {
      await client.query(`DELETE FROM ${this.tables.providerSetPlans} WHERE expires_at < $1`, [purgeExpiredBefore]);
      await client.query(
        `INSERT INTO ${this.tables.providerSetPlans} (${PLAN_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        planValues(plan),
      );
    });
  }

  async readProviderPlan(id: string): Promise<StoredProviderPlan | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${PLAN_COLUMNS} FROM ${this.tables.providerSetPlans} WHERE id = $1`,
      [id],
    );
    const row = (rows as ProviderPlanRow[])[0];
    return row ? planFromRow(row) : null;
  }

  /**
   * `ProviderSetStore.applyProviderPlan`: one transaction that locks the plan row (`FOR UPDATE`), then the versions
   * table in EXCLUSIVE mode, so reads go on while a second apply waits until this one commits and then reads the
   * version it wrote. Every apply takes the two in that order, and the re-seal locks neither, so no two wait on each
   * other. The primary key on `version` refuses a duplicate version should a writer outside Studio skip the lock.
   */
  async applyProviderPlan(apply: ProviderPlanApply): Promise<ProviderSetVersion> {
    this.ensurePool();
    return this.transaction(async (client) => {
      const held = await client.query(
        `SELECT ${PLAN_COLUMNS} FROM ${this.tables.providerSetPlans} WHERE id = $1 FOR UPDATE`,
        [apply.id],
      );
      const row = (held.rows as ProviderPlanRow[])[0];
      if (!row) throw new ProviderSetConflict("plan-missing");
      const plan = planFromRow(row);
      if (plan.expiresAt <= apply.now) throw new ProviderSetConflict("plan-expired");
      const written = await this.appendSetVersion(client, { ...plan, author: apply.author, now: apply.now });
      await client.query(`DELETE FROM ${this.tables.providerSetPlans} WHERE id = $1`, [plan.id]);
      return written;
    });
  }

  /**
   * `ProviderSetStore.saveProviderSet`: the same table lock and compare in one transaction, without a plan. The server
   * ends a wait that takes longer than a read of the settings may, since each save that waits keeps one of the pool's few
   * connections.
   */
  async saveProviderSet(save: ProviderSetSave): Promise<ProviderSetVersion> {
    this.ensurePool();
    return this.transaction(async (client) => {
      await client.query(`SET LOCAL statement_timeout = ${SETTINGS_READ_MS}`);
      return this.appendSetVersion(client, save);
    });
  }

  /**
   * Takes the versions table, then writes the version `save` makes, unless its base is not the highest. The highest is
   * read in a statement of its own after the lock: only such a statement sees what the save before this one committed.
   */
  private async appendSetVersion(client: PoolClient, save: ProviderSetSave): Promise<ProviderSetVersion> {
    await client.query(`LOCK TABLE ${this.tables.providerSetVersions} IN EXCLUSIVE MODE`);
    const highest = await client.query(
      `SELECT COALESCE(MAX(version), 0) AS version FROM ${this.tables.providerSetVersions}`,
    );
    if (Number((highest.rows as { version: number | string }[])[0].version) !== save.baseVersion) {
      throw new ProviderSetConflict("base-moved");
    }
    const written = savedVersion(save);
    await client.query(
      `INSERT INTO ${this.tables.providerSetVersions} (${SET_VERSION_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      setVersionValues(written),
    );
    return written;
  }

  async readProviderSetHistory(limit: number): Promise<ProviderSetHistoryRow[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${SET_VERSION_COLUMNS} FROM ${this.tables.providerSetVersions} ORDER BY version DESC LIMIT $1`,
      [limit],
    );
    return (rows as ProviderSetVersionRow[]).map(historyRow);
  }

  async reportReplica(row: StoredReplica): Promise<void> {
    await this.writeReport(
      `INSERT INTO ${this.tables.providerReplicas} (${REPLICA_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (replica) DO UPDATE SET running_version = EXCLUDED.running_version,
         running_digest = EXCLUDED.running_digest, state = EXCLUDED.state, detail = EXCLUDED.detail,
         booted_at = EXCLUDED.booted_at, seen_at = EXCLUDED.seen_at`,
      replicaValues(row),
    );
  }

  async listReplicas(): Promise<StoredReplica[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${REPLICA_COLUMNS} FROM ${this.tables.providerReplicas} ORDER BY replica`,
    );
    return (rows as ReplicaRow[]).map(replicaFromRow);
  }

  async pruneReplicas(seenBefore: string): Promise<number> {
    const pruned = await this.writeReport(`DELETE FROM ${this.tables.providerReplicas} WHERE seen_at < $1`, [
      seenBefore,
    ]);
    return pruned.rowCount ?? 0;
  }

  /**
   * One statement of a replica's report, or a rejection once SETTINGS_READ_MS have passed without an answer.
   * query_timeout ends the wait and drops the connection. Without it, a statement that a store took and never answered
   * would be this process's last report, since none is sent while one is out
   * (src/lib/provider-install/replica-report.ts). A server that comes back may still carry the statement out. The next
   * report, a minute on, writes over it; after a stop none follows, and the row counts as a running copy's until it is
   * ten minutes old.
   */
  private async writeReport(text: string, values: unknown[]): Promise<QueryResult> {
    this.ensurePool();
    const query: LimitedQuery = { text, values, query_timeout: SETTINGS_READ_MS };
    return this.pool!.query(query);
  }

  async listConnectionEngines(): Promise<StoredConnectionEngines> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT user_id, data FROM ${this.tables.userStorage} WHERE collection = 'connections' ORDER BY user_id`,
    );
    return connectionEnginesOf(rows as { user_id: string; data: string }[]);
  }

  async readNewestSettings(): Promise<StoredSettings> {
    const rows = await this.readWithinLimit(
      `SELECT v.version, v.document, v.signature,
         ${boundedSealed("COALESCE(json_object_agg(name, sealed)::text, '{}')", this.tables.settingsSecrets)} AS sealed
       FROM (SELECT 1) one
       LEFT JOIN (SELECT ${SETTINGS_COLUMNS} FROM ${this.tables.settingsVersions} WHERE version > 0 ORDER BY version DESC LIMIT 1) v ON 1 = 1`,
    );
    return settingsFromRow((rows as StoredSettingsRow[])[0]);
  }

  async listSettingsVersions(limit: number): Promise<SettingsVersionRow[]> {
    const rows = await this.readWithinLimit(
      `SELECT ${SETTINGS_COLUMNS} FROM ${this.tables.settingsVersions} WHERE version > 0 ORDER BY version DESC LIMIT ${versionNumber("limit", limit)}`,
    );
    return (rows as SettingsVersionRow[]).map(versionFromRow);
  }

  async readSettingsVersion(version: number): Promise<SettingsVersionRow | null> {
    const rows = await this.readWithinLimit(
      `SELECT ${SETTINGS_COLUMNS} FROM ${this.tables.settingsVersions} WHERE version = ${versionNumber("version", version)}`,
    );
    const row = (rows as SettingsVersionRow[])[0];
    return row ? versionFromRow(row) : null;
  }

  /**
   * `SettingsStore.saveSettings`: one transaction that takes the versions table in EXCLUSIVE mode first, so reads go on
   * while a second save waits until this one commits and then reads the version it wrote. The server ends a wait that takes
   * longer than a read may, since each save that waits keeps one of the pool's few connections.
   */
  async saveSettings(write: SettingsWrite): Promise<void> {
    this.ensurePool();
    const version = versionAfter(write.base);
    await this.transaction(async (client) => {
      await client.query(`SET LOCAL statement_timeout = ${SETTINGS_READ_MS}`);
      await client.query(`LOCK TABLE ${this.tables.settingsVersions} IN EXCLUSIVE MODE`);
      const { rows } = await client.query(
        `SELECT COALESCE(MAX(version), 0) AS version FROM ${this.tables.settingsVersions} WHERE version > 0`,
      );
      const highest = Number((rows as { version: number | string }[])[0].version);
      if (highest !== write.base) throw new SettingsConflict(highest);
      await client.query(
        `INSERT INTO ${this.tables.settingsVersions} (version, document, signature) VALUES ($1, $2, $3)`,
        [version, write.document, write.signature],
      );
      await client.query(
        `INSERT INTO ${this.tables.settingsSecrets} (name, sealed) SELECT * FROM unnest($1::text[], $2::text[])
         ON CONFLICT (name) DO UPDATE SET sealed = EXCLUDED.sealed`,
        [Object.keys(write.seal), Object.values(write.seal)],
      );
      const [isRemoved, names] = "allBut" in write.remove ? ["<> ALL", write.remove.allBut] : ["= ANY", write.remove];
      await client.query(`DELETE FROM ${this.tables.settingsSecrets} WHERE name ${isRemoved}($1::text[])`, [names]);
    });
  }

  /** Both users count: a superuser that acts as another role (ALTER ROLE ... SET role) can go back with RESET ROLE. */
  async storeRoleIsSuperuser(): Promise<boolean> {
    const rows = await this.readWithinLimit(
      "SELECT bool_or(rolsuper) AS rolsuper FROM pg_roles WHERE rolname IN (current_user, session_user)",
    );
    return (rows as { rolsuper: boolean }[])[0].rolsuper;
  }

  /**
   * The rows of `select`, or a rejection once SETTINGS_READ_MS have passed without an answer. query_timeout ends the wait
   * here and drops the connection, and the server would go on with the statement: a read held by a lock would keep one of
   * its connections, and each later read one more. So the server gets the same limit, in the same round trip: PostgreSQL
   * runs the two statements as one transaction, and SET LOCAL ends with it. Such a text takes no parameters, so a number
   * in `select` is one `versionNumber` has checked.
   */
  private async readWithinLimit(select: string): Promise<unknown[]> {
    this.ensurePool();
    const query: LimitedQuery = {
      text: `SET LOCAL statement_timeout = ${SETTINGS_READ_MS}; ${select}`,
      query_timeout: SETTINGS_READ_MS,
    };
    // pg answers a text of two statements with a result for each, which its types do not say.
    const results = (await this.pool!.query(query)) as unknown as { rows: unknown[] }[];
    return results[1].rows;
  }

  async listOwnerKeys(): Promise<StoredOwnerKey[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT user_id, collection, updated_at FROM ${this.tables.userStorage} ORDER BY user_id, collection`,
    );
    return ownerKeysOf(rows as OwnerRow[]);
  }

  async hasOwnerRows(owner: string): Promise<boolean> {
    this.ensurePool();
    return this.hasRows(this.pool!, owner);
  }

  async recordOwnerClaims(offers: readonly OwnerClaimOffer[]): Promise<void> {
    this.ensurePool();
    await this.claimWrite(async (client) => {
      for (const offer of offers) {
        assertLegacyKey(offer.legacyKey);
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        if (!(await this.hasRows(client, offer.legacyKey))) continue;
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        if (await this.hasRows(client, subjectOwnerKey(offer.subject))) continue;
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        const movedAway = await client.query(
          `SELECT 1 FROM ${this.tables.ownerClaims} WHERE legacy_key = $1 AND subject <> $2 AND state = 'moved'`,
          [offer.legacyKey, offer.subject],
        );
        // oxlint-disable-next-line no-await-in-loop -- one statement at a time on the transaction's client.
        await client.query(
          `INSERT INTO ${this.tables.ownerClaims} AS claim (${OWNER_CLAIM_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (legacy_key, subject) DO UPDATE SET issuer = EXCLUDED.issuer, display_name = EXCLUDED.display_name,
             evidence = EXCLUDED.evidence, offered_at = EXCLUDED.offered_at
           WHERE claim.state IN ('pending', 'blocked')`,
          ownerClaimValues(claimOfOffer(offer, movedAway.rows.length > 0)),
        );
      }
    });
  }

  async listOwnerClaims(): Promise<StoredOwnerClaim[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${OWNER_CLAIM_COLUMNS} FROM ${this.tables.ownerClaims} ORDER BY ${OWNER_CLAIM_ORDER}`,
    );
    return (rows as OwnerClaimRow[]).map(ownerClaimFromRow);
  }

  async readOwnerClaims(subject: string): Promise<StoredOwnerClaim[]> {
    this.ensurePool();
    const { rows } = await this.pool!.query(
      `SELECT ${OWNER_CLAIM_COLUMNS} FROM ${this.tables.ownerClaims} WHERE subject = $1 ORDER BY ${OWNER_CLAIM_ORDER}`,
      [subject],
    );
    return (rows as OwnerClaimRow[]).map(ownerClaimFromRow);
  }

  async refuseOwnerClaim(refusal: OwnerClaimRefusal): Promise<StoredOwnerClaim> {
    this.ensurePool();
    return this.claimWrite(async (client) => {
      const { rows } = await client.query(
        `SELECT ${OWNER_CLAIM_COLUMNS} FROM ${this.tables.ownerClaims} WHERE legacy_key = $1 AND subject = $2`,
        [refusal.legacyKey, refusal.subject],
      );
      const claim = undecidedClaim((rows as OwnerClaimRow[]).map(ownerClaimFromRow)[0]);
      return this.writeClaimState(client, {
        ...claim,
        state: "refused",
        blockedReason: null,
        decidedAt: refusal.decidedAt,
        decidedBy: refusal.decidedBy,
      });
    });
  }

  async deleteOwnerRows(legacyKey: string): Promise<number> {
    this.ensurePool();
    assertLegacyKey(legacyKey);
    return this.claimWrite(async (client) => {
      const open = await client.query(
        `SELECT 1 FROM ${this.tables.ownerClaims} WHERE legacy_key = $1 AND state IN ('pending', 'blocked')`,
        [legacyKey],
      );
      if (open.rows.length > 0) throw new OwnerClaimConflict("claim-open");
      const deleted = await client.query(`DELETE FROM ${this.tables.userStorage} WHERE user_id = $1`, [legacyKey]);
      return deleted.rowCount ?? 0;
    });
  }

  /**
   * `SealableStorageProvider.moveResealedOwnerRows`: one transaction that holds the claims (`claimWrite`), then the
   * earlier key's rows (`FOR UPDATE`), so a second move waits for this one to commit and then reads the claims it
   * settled, and no row changes between its re-seal and its move. Only the rows locked here move: one an older server
   * writes under the earlier key meanwhile stays there, since it was not re-sealed. A row written under the subject's key
   * meanwhile fails the update on the primary key, which rolls everything back.
   */
  async moveResealedOwnerRows(move: OwnerRowsMove, reseal: OwnerConnectionsReseal): Promise<StoredOwnerClaim> {
    this.ensurePool();
    return this.claimWrite(async (client) => {
      const claims = await client.query(
        `SELECT ${OWNER_CLAIM_COLUMNS} FROM ${this.tables.ownerClaims} WHERE legacy_key = $1 OR subject = $2`,
        [move.legacyKey, move.subject],
      );
      const claim = claimToMove((claims.rows as OwnerClaimRow[]).map(ownerClaimFromRow), move);
      const held = await client.query(
        `SELECT collection, data FROM ${this.tables.userStorage} WHERE user_id = $1 ORDER BY collection FOR UPDATE`,
        [move.legacyKey],
      );
      const rows = held.rows as { collection: string; data: string }[];
      if (rows.length === 0) throw new OwnerClaimConflict("key-empty");
      const owner = subjectOwnerKey(move.subject);
      if (await this.hasRows(client, owner)) throw new OwnerClaimConflict("subject-has-rows");
      const stored = rows.find((row) => row.collection === "connections");
      if (stored !== undefined) {
        const resealed = reseal(stored.data);
        if (resealed.kind === "blocked") {
          return this.writeClaimState(client, { ...claim, state: "blocked", blockedReason: resealed.reason });
        }
        await client.query(
          `UPDATE ${this.tables.userStorage} SET data = $1 WHERE user_id = $2 AND collection = 'connections'`,
          [resealed.data, move.legacyKey],
        );
      }
      await client.query(
        `UPDATE ${this.tables.userStorage} SET user_id = $1 WHERE user_id = $2 AND collection = ANY($3::text[])`,
        [owner, move.legacyKey, rows.map((row) => row.collection)],
      );
      await client.query(
        `UPDATE ${this.tables.ownerClaims} SET state = 'refused', blocked_reason = NULL, decided_at = $1, decided_by = $2
         WHERE legacy_key = $3 AND subject <> $4 AND state IN ('pending', 'blocked')`,
        [move.decidedAt, move.decidedBy, move.legacyKey, move.subject],
      );
      return this.writeClaimState(client, {
        ...claim,
        state: "moved",
        blockedReason: null,
        decidedAt: move.decidedAt,
        decidedBy: move.decidedBy,
      });
    });
  }

  /**
   * Run a claim write in one transaction holding `storage_owner_claims` in EXCLUSIVE mode: reads go on, and every other
   * claim write waits until this one commits. A row lock would not do, since a claim another subject is about to insert
   * is no row yet. Every claim write takes this lock before any `user_storage` row, and the re-seal only reads the
   * table, so no two wait on each other.
   */
  private async claimWrite<T>(write: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(async (client) => {
      await client.query(`LOCK TABLE ${this.tables.ownerClaims} IN EXCLUSIVE MODE`);
      return write(client);
    });
  }

  /** Inside a claim write: write the claim's state and decision columns, and return it as stored. */
  private async writeClaimState(client: PoolClient, claim: StoredOwnerClaim): Promise<StoredOwnerClaim> {
    await client.query(
      `UPDATE ${this.tables.ownerClaims} SET state = $1, blocked_reason = $2, decided_at = $3, decided_by = $4
       WHERE legacy_key = $5 AND subject = $6`,
      [claim.state, claim.blockedReason, claim.decidedAt, claim.decidedBy, claim.legacyKey, claim.subject],
    );
    return claim;
  }

  /** Whether `owner` has any `user_storage` row, asked on `client`, a claim write's own or the pool. */
  private async hasRows(client: Pick<PoolClient, "query">, owner: string): Promise<boolean> {
    const { rows } = await client.query(`SELECT 1 FROM ${this.tables.userStorage} WHERE user_id = $1 LIMIT 1`, [owner]);
    return rows.length > 0;
  }

  /** Inside a transaction: purge old spent rows, then spend this one; false when it was spent. */
  private async spendChallenge(client: PoolClient, challenge: SpentChallenge, purgeSpentBefore: string) {
    await client.query(`DELETE FROM ${this.tables.passkeySpentChallenges} WHERE expires_at < $1`, [purgeSpentBefore]);
    const spent = await client.query(
      `INSERT INTO ${this.tables.passkeySpentChallenges} (challenge_hash, expires_at) VALUES ($1, $2) ON CONFLICT (challenge_hash) DO NOTHING`,
      [challenge.hash, challenge.expiresAt],
    );
    return (spent.rowCount ?? 0) > 0;
  }

  /**
   * Run in one transaction on one pool client: commit and return the run's value, or roll back and rethrow.
   *
   * pg-pool listens for `error` only on idle clients. A backend that ends while this client is checked out (57P01 on
   * a PostgreSQL restart or failover) emits `error` on it, which without a listener ends the process; the statement in
   * flight or the next one then fails, so the transaction rejects through its own path. A ROLLBACK that fails on such
   * a client must not replace the error that failed the transaction, and the client goes back with that error so the
   * pool discards it instead of handing the dead connection to the next caller.
   */
  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool!.connect();
    client.on("error", logCheckedOutError);
    let discard: Error | undefined;
    try {
      await client.query("BEGIN");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        logger.warn("PostgreSQL storage ROLLBACK failed; discarding the connection", {
          provider: "postgres",
          error: (rollbackError as Error).message,
        });
        discard = err as Error;
      }
      throw err;
    } finally {
      client.release(discard);
      // pg-pool listens again from the release on, so the client is never without a listener.
      client.removeListener("error", logCheckedOutError);
    }
  }

  /**
   * Run an account write in one transaction. With keepEnabledAdmin the enabled admin rows are
   * locked first, so a concurrent guarded write waits for this one to commit and then sees what
   * it left; the write is rolled back if no enabled admin remains.
   */
  private async accountWrite<T>(options: AccountWriteOptions, write: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(async (client) => {
      if (options.keepEnabledAdmin) {
        await client.query(
          `SELECT email FROM ${this.tables.accounts} WHERE role = 'admin' AND disabled = 0 ORDER BY email FOR UPDATE`,
        );
      }
      const result = await write(client);
      if (options.keepEnabledAdmin) {
        const { rows } = await client.query(
          `SELECT COUNT(*)::int AS n FROM ${this.tables.accounts} WHERE role = 'admin' AND disabled = 0`,
        );
        if (Number((rows as { n: number | string }[])[0]?.n) === 0) throw new LastAdminError();
      }
      return result;
    });
  }

  async getMaskingPolicy(): Promise<MaskingConfig | null> {
    this.ensurePool();
    const { rows } = await this.pool!.query(`SELECT value FROM ${this.tables.storageMeta} WHERE key = $1`, [
      MASKING_POLICY_META_KEY,
    ]);
    const row = rows[0] as { value: string } | undefined;
    if (!row) return null;
    return parseStoredMaskingPolicyJson(row.value);
  }

  async setMaskingPolicy(policy: MaskingConfig): Promise<void> {
    this.ensurePool();
    await this.pool!.query(
      `INSERT INTO ${this.tables.storageMeta} (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [MASKING_POLICY_META_KEY, JSON.stringify(policy)],
    );
  }

  async initializeMaskingPolicy(
    decide: (legacyRows: readonly LegacyMaskingConfigRow[]) => MaskingPolicyInitDecision,
  ): Promise<MaskingPolicyInitResult> {
    this.ensurePool();
    return this.transaction(async (client) => {
      await client.query(`LOCK TABLE ${this.tables.storageMeta} IN EXCLUSIVE MODE`);
      const existing = await client.query(`SELECT value FROM ${this.tables.storageMeta} WHERE key = $1`, [
        MASKING_POLICY_META_KEY,
      ]);
      const existingRow = existing.rows[0] as { value: string } | undefined;
      if (existingRow) {
        return { outcome: "existing", policy: parseStoredMaskingPolicyJson(existingRow.value) };
      }

      const legacy = await client.query(
        `SELECT u.user_id, u.data, a.role
         FROM ${this.tables.userStorage} u
         LEFT JOIN ${this.tables.accounts} a ON a.email = u.user_id
         WHERE u.collection = $1
         ORDER BY u.user_id`,
        [LEGACY_MASKING_CONFIG_COLLECTION],
      );
      const legacyRows: LegacyMaskingConfigRow[] = (
        legacy.rows as { user_id: string; data: string; role: string | null }[]
      ).map((row) => ({
        userId: row.user_id,
        data: row.data,
        isAdmin: legacyRowIsAdmin(row.role),
      }));

      const decision = decide(legacyRows);
      await client.query(
        `INSERT INTO ${this.tables.storageMeta} (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [MASKING_POLICY_META_KEY, JSON.stringify(decision.policy)],
      );
      return { outcome: "initialized", decision };
    });
  }

  async isHealthy(): Promise<boolean> {
    try {
      this.ensurePool();
      const { rows } = await this.pool!.query("SELECT 1 as ok");
      return rows[0]?.ok === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  private ensurePool(): void {
    if (!this.pool) {
      throw new Error("PostgreSQL storage not initialized. Call initialize() first.");
    }
  }
}
