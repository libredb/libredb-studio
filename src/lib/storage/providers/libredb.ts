/**
 * LibreDB Server Storage Provider
 * One LibreDB file holds the store, a document for each row of the tables in ../document-tables.ts.
 *
 * A transaction runs from its first line to its last with nothing in between, in the one process that has the file open
 * (../open-store.ts), and a throw from it writes nothing. So what a method reads in its transaction still holds when it
 * writes, and it locks nothing.
 */

import { closeSync, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import type { Transaction } from "@libredb/libredb";
import { accountFromRow, type AccountRow } from "../account-row";
import { CREATED_BY_KEY, creatingVersion } from "../created-by";
import { firstVersion } from "../first-version";
import {
  ACCOUNTS,
  type DocumentTable,
  neverWritten,
  OWNER_CLAIMS,
  PASSKEY_CREDENTIALS,
  PASSKEY_SPENT_CHALLENGES,
  PASSKEY_USERS,
  PROVIDER_REPLICAS,
  PROVIDER_SET_PLANS,
  PROVIDER_SET_VERSIONS,
  rowOf,
  SETTINGS_SECRETS,
  SETTINGS_VERSIONS,
  sorted,
  STORAGE_META,
  USER_STORAGE,
} from "../document-tables";
import { acquireStore, type StoreFile } from "../open-store";
import {
  assertLegacyKey,
  claimOfOffer,
  claimToMove,
  isUndecidedClaim,
  OWNER_CLAIM_COLUMNS,
  OWNER_CLAIM_ORDER,
  ownerClaimFromRow,
  type OwnerClaimRow,
  ownerClaimValues,
  ownerKeysOf,
  undecidedClaim,
} from "../owner-claim-row";
import { subjectOwnerKey } from "../owner-key";
import { passkeyFromRow, type PasskeyRow } from "../passkey-row";
import {
  connectionEnginesOf,
  historyRow,
  PLAN_COLUMNS,
  planFromRow,
  planValues,
  type ProviderPlanRow,
  type ProviderSetVersionRow,
  REPLICA_COLUMNS,
  replicaFromRow,
  type ReplicaRow,
  replicaValues,
  savedVersion,
  SET_VERSION_COLUMNS,
  setSummaryFromRow,
  setVersionFromRow,
  setVersionValues,
} from "../provider-set-row";
import { isBoundedText, versionAfter, versionNumber } from "../settings-row";
import type {
  AccountUpdateOptions,
  AccountWriteOptions,
  CredentialEnvelopeState,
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
} from "../types";
import {
  AccountWriteConflict,
  CREDENTIAL_ENVELOPE_KEY,
  envelopeStateOf,
  LastAdminError,
  LEGACY_MASKING_CONFIG_COLLECTION,
  MASKING_POLICY_META_KEY,
  OwnerClaimConflict,
  PasskeyRegistrationConflict,
  PasskeyRemovalConflict,
  PasskeySignInConflict,
  ProviderSetConflict,
  RETIRED_ENVELOPE_MARKER,
  SettingsConflict,
} from "../types";
import { storageLocation } from "@/lib/data-dir";
import type { MaskingConfig } from "@/lib/data-masking";
import { legacyRowIsAdmin, parseStoredMaskingPolicyJson } from "@/lib/masking-policy-config";
import { logger } from "@/lib/logger";
import type { DatabaseConnection } from "@/lib/types";

const LOG = { provider: "libredb" } as const;

/** Records that the store holds no version 1 envelope, so that none is opened from it (`envelopeStateOf`). */
function retireVersionOne(tx: Transaction): void {
  const updatedAt = new Date().toISOString();
  STORAGE_META.put(tx, { key: CREDENTIAL_ENVELOPE_KEY, value: RETIRED_ENVELOPE_MARKER, updated_at: updatedAt });
}

function envelopeState(tx: Transaction): CredentialEnvelopeState {
  return envelopeStateOf(STORAGE_META.get(tx, CREDENTIAL_ENVELOPE_KEY)?.value);
}

function putCollection(tx: Transaction, owner: string, collection: StorageCollection, data: unknown): void {
  const updatedAt = new Date().toISOString();
  USER_STORAGE.put(tx, { user_id: owner, collection, data: JSON.stringify(data), updated_at: updatedAt });
}

function hasRows(tx: Transaction, owner: string): boolean {
  return USER_STORAGE.keys(tx, owner).next().done !== true;
}

function rowsOf(tx: Transaction, owner: string) {
  return Array.from(USER_STORAGE.keys(tx, owner), (key) => USER_STORAGE.get(tx, ...key)!);
}

/** Removes every row of `owner`; how many there were. */
function deleteRowsOf(tx: Transaction, owner: string): number {
  const keys = [...USER_STORAGE.keys(tx, owner)];
  for (const key of keys) USER_STORAGE.delete(tx, ...key);
  return keys.length;
}

/** The connections of every owner, by the owner. */
function connectionsRows(tx: Transaction) {
  const keys = [...USER_STORAGE.keys(tx)].filter(([, collection]) => collection === "connections");
  const rows = keys.map((key) => USER_STORAGE.get(tx, ...key)!);
  return sorted(rows, "user_id");
}

function accountIn(tx: Transaction, email: string): StoredAccount | null {
  const row = ACCOUNTS.get(tx, email);
  return row === undefined ? null : accountFromRow(row);
}

function accountRow(account: StoredAccount): AccountRow {
  return {
    email: account.email,
    password_hash: account.passwordHash,
    role: account.role,
    totp_secret: account.totpSecret,
    totp_pending: account.totpPending,
    disabled: account.disabled,
    session_version: account.sessionVersion,
    created_at: account.createdAt,
    updated_at: account.updatedAt,
  };
}

/** Throws where the write leaves no enabled admin, so that it is not made. */
function assertEnabledAdmin(tx: Transaction): void {
  if (!ACCOUNTS.rows(tx).some((row) => row.role === "admin" && row.disabled === false)) throw new LastAdminError();
}

function passkeysOf(tx: Transaction, email: string): PasskeyRow[] {
  return PASSKEY_CREDENTIALS.rows(tx).filter((row) => row.account_email === email);
}

/** Removes every passkey of `email`, but not its user handle; how many there were. */
function deletePasskeysOf(tx: Transaction, email: string): number {
  return PASSKEY_CREDENTIALS.deleteWhere(tx, (row) => row.account_email === email);
}

function passkeyWith(tx: Transaction, credentialId: string): PasskeyRow | undefined {
  return PASSKEY_CREDENTIALS.rows(tx).find((row) => row.credential_id === credentialId);
}

/** Purges the old spent challenges, then spends this one; false when it was spent. */
function spendChallenge(tx: Transaction, challenge: SpentChallenge, purgeSpentBefore: string): boolean {
  PASSKEY_SPENT_CHALLENGES.deleteWhere(tx, (row) => row.expires_at < purgeSpentBefore);
  if (PASSKEY_SPENT_CHALLENGES.get(tx, challenge.hash) !== undefined) return false;
  PASSKEY_SPENT_CHALLENGES.insert(tx, { challenge_hash: challenge.hash, expires_at: challenge.expiresAt });
  return true;
}

/** The versions `table` has, whose ids they are, the newest first. */
function versionsIn<Row extends object>(tx: Transaction, table: DocumentTable<Row>): number[] {
  return Array.from(table.keys(tx), ([id]) => Number(id)).toSorted((a, b) => b - a);
}

function newestSet(tx: Transaction): ProviderSetVersionRow | undefined {
  const [newest] = versionsIn(tx, PROVIDER_SET_VERSIONS);
  return newest === undefined ? undefined : PROVIDER_SET_VERSIONS.get(tx, String(newest));
}

/** Writes the version `save` makes, unless its base is not the highest. */
function appendSetVersion(tx: Transaction, save: ProviderSetSave): ProviderSetVersion {
  if (Number(newestSet(tx)?.version ?? 0) !== save.baseVersion) throw new ProviderSetConflict("base-moved");
  const written = savedVersion(save);
  PROVIDER_SET_VERSIONS.insert(tx, rowOf<ProviderSetVersionRow>(SET_VERSION_COLUMNS, setVersionValues(written)));
  return written;
}

/** The versions of the settings, the newest first; a row below 1 is none. */
function settingsVersions(tx: Transaction): number[] {
  return versionsIn(tx, SETTINGS_VERSIONS).filter((version) => version > 0);
}

function settingsVersion(tx: Transaction, version: number | undefined): SettingsVersionRow | null {
  const row = version === undefined ? undefined : SETTINGS_VERSIONS.get(tx, String(version));
  if (row === undefined) return null;
  const bounded = (text: string) => (isBoundedText(text) ? text : "");
  return { version: Number(row.version), document: bounded(row.document), signature: bounded(row.signature) };
}

function putClaim(tx: Transaction, claim: StoredOwnerClaim): StoredOwnerClaim {
  OWNER_CLAIMS.put(tx, rowOf<OwnerClaimRow>(OWNER_CLAIM_COLUMNS, ownerClaimValues(claim)));
  return claim;
}

export class LibreDBStorageProvider implements SealableStorageProvider {
  private readonly file: string;
  private store: StoreFile | null = null;

  constructor(file?: string) {
    this.file = file ?? storageLocation().libredbFile;
  }

  async initialize(): Promise<void> {
    try {
      this.store ??= acquireStore(this.file);
      // A store that is new holds no version 1 value, so it records version 1 as retired, and the version that created
      // it; one that existed before gets neither row.
      this.transact((tx) => {
        if (!neverWritten(tx)) return;
        retireVersionOne(tx);
        STORAGE_META.put(tx, { key: CREATED_BY_KEY, value: creatingVersion(), updated_at: new Date().toISOString() });
        const first = firstVersion();
        if (first !== null) appendSetVersion(tx, first);
      });
    } catch (error) {
      logger.error("LibreDB storage initialization failed", error, { ...LOG, path: this.file });
      throw error;
    }
  }

  async getAllData(userId: string): Promise<Partial<StorageData>> {
    const result: Partial<StorageData> = {};
    for (const row of this.transact((tx) => rowsOf(tx, userId))) {
      if (row.collection === LEGACY_MASKING_CONFIG_COLLECTION) continue;
      try {
        (result as Record<string, unknown>)[row.collection] = JSON.parse(row.data);
      } catch {
        logger.warn("Skipping corrupted storage data", { ...LOG, collection: row.collection });
      }
    }
    return result;
  }

  async getCollection<K extends StorageCollection>(userId: string, collection: K): Promise<StorageData[K] | null> {
    const row = this.transact((tx) => USER_STORAGE.get(tx, userId, collection));
    if (row === undefined) return null;
    try {
      return JSON.parse(row.data) as StorageData[K];
    } catch {
      logger.warn("Corrupted data in storage collection", { ...LOG, collection });
      return null;
    }
  }

  async setCollection<K extends StorageCollection>(userId: string, collection: K, data: StorageData[K]): Promise<void> {
    this.transact((tx) => putCollection(tx, userId, collection, data));
  }

  async mergeOverStoredConnections(
    userId: string,
    connections: (stored: string | null) => DatabaseConnection[],
  ): Promise<void> {
    this.transact((tx) => {
      const stored = USER_STORAGE.get(tx, userId, "connections");
      putCollection(tx, userId, "connections", connections(stored?.data ?? null));
    });
  }

  async listAccounts(): Promise<StoredAccount[]> {
    return this.transact((tx) => ACCOUNTS.rows(tx)).map(accountFromRow);
  }

  async getAccount(email: string): Promise<StoredAccount | null> {
    return this.transact((tx) => accountIn(tx, email));
  }

  async insertAccount(account: StoredAccount): Promise<void> {
    // Passkey rows under this email exist only when a writer outside Studio deleted the account alone; they must not
    // pass to the new account.
    const removed = this.transact((tx) => {
      const orphaned = deletePasskeysOf(tx, account.email) + Number(PASSKEY_USERS.delete(tx, account.email));
      ACCOUNTS.insert(tx, accountRow(account));
      return orphaned;
    });
    if (removed > 0) {
      logger.warn("Removed passkey rows that an account deleted outside Studio left under a reused email", {
        ...LOG,
        removed,
      });
    }
  }

  async updateAccount(account: StoredAccount, options: AccountUpdateOptions): Promise<number> {
    return this.transact((tx) => {
      const stored = accountIn(tx, account.email);
      const { sessionVersion, updatedAt } = options.expected;
      if (stored?.sessionVersion !== sessionVersion || stored.updatedAt !== updatedAt) throw new AccountWriteConflict();
      ACCOUNTS.put(tx, accountRow({ ...account, createdAt: stored.createdAt }));
      const removed = options.clearPasskeys ? deletePasskeysOf(tx, account.email) : 0;
      if (options.keepEnabledAdmin) assertEnabledAdmin(tx);
      return removed;
    });
  }

  async deleteAccount(email: string, options: AccountWriteOptions = {}): Promise<void> {
    // One transaction: an account removed without its rows would hand them to the next account created with the same
    // email.
    this.transact((tx) => {
      ACCOUNTS.delete(tx, email);
      deleteRowsOf(tx, email);
      deletePasskeysOf(tx, email);
      PASSKEY_USERS.delete(tx, email);
      if (options.keepEnabledAdmin) assertEnabledAdmin(tx);
    });
  }

  async listPasskeys(email: string): Promise<StoredPasskey[]> {
    return sorted(
      this.transact((tx) => passkeysOf(tx, email)),
      "created_at, id",
    ).map(passkeyFromRow);
  }

  async countPasskeys(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const { account_email } of this.transact((tx) => PASSKEY_CREDENTIALS.rows(tx))) {
      counts.set(account_email, (counts.get(account_email) ?? 0) + 1);
    }
    return counts;
  }

  async getPasskeyUserHandle(email: string): Promise<string | null> {
    return this.transact((tx) => PASSKEY_USERS.get(tx, email))?.user_handle ?? null;
  }

  async findPasskey(credentialId: string): Promise<PasskeyMatch | null> {
    return this.transact((tx) => {
      const row = passkeyWith(tx, credentialId);
      const user = row && PASSKEY_USERS.get(tx, row.account_email);
      return row && user ? { passkey: passkeyFromRow(row), userHandle: user.user_handle } : null;
    });
  }

  async insertPasskey(write: PasskeyRegistrationWrite): Promise<void> {
    const { passkey } = write;
    const email = passkey.accountEmail;
    this.transact((tx) => {
      const account = accountIn(tx, email);
      if (account === null) throw new PasskeyRegistrationConflict("account_missing");
      if (account.sessionVersion !== write.expectedSessionVersion) {
        throw new PasskeyRegistrationConflict("session_changed");
      }
      if (!spendChallenge(tx, write.challenge, write.purgeSpentBefore)) {
        throw new PasskeyRegistrationConflict("challenge_spent");
      }
      if (passkeysOf(tx, email).length >= write.maxPasskeys) throw new PasskeyRegistrationConflict("passkey_limit");
      const bound = PASSKEY_USERS.get(tx, email);
      if (bound === undefined) {
        PASSKEY_USERS.insert(tx, {
          account_email: email,
          user_handle: write.userHandle,
          created_at: passkey.createdAt,
        });
      } else if (bound.user_handle !== write.userHandle) {
        throw new PasskeyRegistrationConflict("user_handle_changed");
      }
      if (passkeyWith(tx, passkey.credentialId)) throw new PasskeyRegistrationConflict("credential_registered");
      PASSKEY_CREDENTIALS.insert(tx, {
        id: passkey.id,
        credential_id: passkey.credentialId,
        account_email: email,
        public_key: passkey.publicKey,
        sign_count: passkey.signCount,
        transports: JSON.stringify(passkey.transports),
        backup_eligible: passkey.backupEligible,
        backup_state: passkey.backupState,
        rp_id: passkey.rpId,
        name: passkey.name,
        created_at: passkey.createdAt,
        last_used_at: passkey.lastUsedAt,
      });
    });
  }

  async recordPasskeySignIn(write: PasskeySignInWrite): Promise<void> {
    this.transact((tx) => {
      const account = accountIn(tx, write.email);
      if (
        account === null ||
        account.disabled ||
        account.role !== write.expectedRole ||
        account.sessionVersion !== write.expectedSessionVersion
      ) {
        throw new PasskeySignInConflict("account_changed");
      }
      if (!spendChallenge(tx, write.challenge, write.purgeSpentBefore)) {
        throw new PasskeySignInConflict("challenge_spent");
      }
      const stored = PASSKEY_CREDENTIALS.get(tx, write.id);
      if (stored === undefined) throw new PasskeySignInConflict("credential_missing");
      // An authenticator that keeps no counter sends 0 every time.
      const counter = Number(stored.sign_count);
      if (counter >= write.signCount && !(counter === 0 && write.signCount === 0)) {
        throw new PasskeySignInConflict("counter_not_increased");
      }
      const { signCount, backupState, usedAt } = write;
      PASSKEY_CREDENTIALS.put(tx, {
        ...stored,
        sign_count: signCount,
        backup_state: backupState,
        last_used_at: usedAt,
      });
    });
  }

  async renamePasskey(email: string, id: string, name: string): Promise<boolean> {
    return this.transact((tx) => {
      const stored = PASSKEY_CREDENTIALS.get(tx, id);
      if (stored?.account_email !== email) return false;
      PASSKEY_CREDENTIALS.put(tx, { ...stored, name });
      return true;
    });
  }

  async deletePasskey(write: PasskeyRemovalWrite): Promise<void> {
    this.transact((tx) => {
      const account = accountIn(tx, write.email);
      if (account?.sessionVersion !== write.expectedSessionVersion) throw new PasskeyRemovalConflict("session_changed");
      const { nextSessionVersion: sessionVersion, updatedAt } = write;
      ACCOUNTS.put(tx, accountRow({ ...account, sessionVersion, updatedAt }));
      if (PASSKEY_CREDENTIALS.get(tx, write.id)?.account_email !== write.email) {
        throw new PasskeyRemovalConflict("credential_missing");
      }
      PASSKEY_CREDENTIALS.delete(tx, write.id);
    });
  }

  async readEnvelopeState(): Promise<CredentialEnvelopeState> {
    return this.transact(envelopeState);
  }

  /**
   * The operator re-seal (`ServerStorageProvider.rewriteStoredCredentials`), in one transaction. Every row and account is
   * passed to the rewrite and `beforeRetire` runs before anything is written, so a run the rewrite refuses or fails
   * writes no backup either. The backup is a copy of the store file, `<store file>.<backupLabel>`: what a transaction
   * writes reaches the file when it ends, so until then the file is the store as it was. The copy refuses a target that
   * exists, takes the store file's own mode, so it is no more readable than the store, and is on the disk before the
   * first old value goes. One that fails part way leaves a partial file, which is no backup. Only the data and factor
   * columns change: an account write that read its row before the re-seal still applies after it. The store file is
   * rewritten at the end, or the values just replaced would still be in it, and also when the store is retired already,
   * since the run that retired it may have failed at that, which is only logged.
   */
  async rewriteStoredCredentials(
    rewrite: StoredCredentialRewrite,
    backupLabel: string,
  ): Promise<StoredCredentialRewriteResult> {
    const backup = `${this.file}.${backupLabel}`;
    const result = this.transact((tx): StoredCredentialRewriteResult => {
      if (envelopeState(tx) === "v1-retired") return { kind: "already-retired" };
      const rows = connectionsRows(tx).flatMap((row) => {
        const data = rewrite.connections(row.user_id, row.data);
        return data === null ? [] : [{ ...row, data }];
      });
      const accounts = ACCOUNTS.rows(tx).flatMap((row) => {
        const { email, totp_secret: totpSecret, totp_pending: totpPending } = row;
        const next = rewrite.factors({ email, totpSecret, totpPending });
        return next === null ? [] : [{ ...row, totp_secret: next.totpSecret, totp_pending: next.totpPending }];
      });
      rewrite.beforeRetire();
      const source = openSync(this.file, "r");
      try {
        const mode = fstatSync(source).mode & 0o777;
        writeFileSync(backup, readFileSync(source), { flag: "wx", mode, flush: true });
      } finally {
        closeSync(source);
      }
      for (const row of rows) USER_STORAGE.put(tx, row);
      for (const row of accounts) ACCOUNTS.put(tx, row);
      retireVersionOne(tx);
      return { kind: "rewritten", backup };
    });
    this.store?.rewrite();
    return result;
  }

  async readDesiredProviderSet(): Promise<ProviderSetVersion | null> {
    const newest = this.transact(newestSet);
    return newest === undefined ? null : setVersionFromRow(newest);
  }

  async listProviderSetVersions(): Promise<ProviderSetVersionSummary[]> {
    const rows = this.transact((tx) => PROVIDER_SET_VERSIONS.rows(tx));
    return sorted(rows, "version").toReversed().map(setSummaryFromRow);
  }

  async readProviderSetVersion(version: number): Promise<ProviderSetVersion | null> {
    const row = this.transact((tx) => PROVIDER_SET_VERSIONS.get(tx, String(version)));
    return row === undefined ? null : setVersionFromRow(row);
  }

  async writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string): Promise<void> {
    this.transact((tx) => {
      PROVIDER_SET_PLANS.deleteWhere(tx, (row) => row.expires_at < purgeExpiredBefore);
      PROVIDER_SET_PLANS.insert(tx, rowOf<ProviderPlanRow>(PLAN_COLUMNS, planValues(plan)));
    });
  }

  async readProviderPlan(id: string): Promise<StoredProviderPlan | null> {
    const row = this.transact((tx) => PROVIDER_SET_PLANS.get(tx, id));
    return row === undefined ? null : planFromRow(row);
  }

  async applyProviderPlan(apply: ProviderPlanApply): Promise<ProviderSetVersion> {
    return this.transact((tx) => {
      const row = PROVIDER_SET_PLANS.get(tx, apply.id);
      if (row === undefined) throw new ProviderSetConflict("plan-missing");
      const plan = planFromRow(row);
      if (plan.expiresAt <= apply.now) throw new ProviderSetConflict("plan-expired");
      const written = appendSetVersion(tx, { ...plan, author: apply.author, now: apply.now });
      PROVIDER_SET_PLANS.delete(tx, plan.id);
      return written;
    });
  }

  /** One transaction holds the store file's writes from the compare to the insert, and one process the store file. */
  async saveProviderSet(save: ProviderSetSave): Promise<ProviderSetVersion> {
    return this.transact((tx) => appendSetVersion(tx, save));
  }

  async readProviderSetHistory(limit: number): Promise<ProviderSetHistoryRow[]> {
    const rows = this.transact((tx) => PROVIDER_SET_VERSIONS.rows(tx));
    return sorted(rows, "version").toReversed().slice(0, limit).map(historyRow);
  }

  async reportReplica(row: StoredReplica): Promise<void> {
    this.transact((tx) => PROVIDER_REPLICAS.put(tx, rowOf<ReplicaRow>(REPLICA_COLUMNS, replicaValues(row))));
  }

  async listReplicas(): Promise<StoredReplica[]> {
    return this.transact((tx) => PROVIDER_REPLICAS.rows(tx)).map(replicaFromRow);
  }

  async pruneReplicas(seenBefore: string): Promise<number> {
    return this.transact((tx) => PROVIDER_REPLICAS.deleteWhere(tx, (row) => row.seen_at < seenBefore));
  }

  async listConnectionEngines(): Promise<StoredConnectionEngines> {
    return connectionEnginesOf(this.transact(connectionsRows));
  }

  async readNewestSettings(): Promise<StoredSettings> {
    return this.transact((tx) => {
      const [newest] = settingsVersions(tx);
      const sealed = Object.fromEntries(SETTINGS_SECRETS.rows(tx).map((row) => [row.name, row.sealed]));
      // The sealed values have one bound together, as the text they are handed over as elsewhere.
      return { newest: settingsVersion(tx, newest), sealed: isBoundedText(JSON.stringify(sealed)) ? sealed : {} };
    });
  }

  async listSettingsVersions(limit: number): Promise<SettingsVersionRow[]> {
    const count = versionNumber("limit", limit);
    return this.transact((tx) => {
      const newest = settingsVersions(tx).slice(0, count);
      return newest.map((version) => settingsVersion(tx, version)!);
    });
  }

  async readSettingsVersion(version: number): Promise<SettingsVersionRow | null> {
    const number = versionNumber("version", version);
    return this.transact((tx) => settingsVersion(tx, number));
  }

  async saveSettings(write: SettingsWrite): Promise<void> {
    const version = versionAfter(write.base);
    this.transact((tx) => {
      const [highest = 0] = settingsVersions(tx);
      if (highest !== write.base) throw new SettingsConflict(highest);
      SETTINGS_VERSIONS.insert(tx, { version, document: write.document, signature: write.signature });
      for (const [name, sealed] of Object.entries(write.seal)) SETTINGS_SECRETS.put(tx, { name, sealed });
      const { remove } = write;
      SETTINGS_SECRETS.deleteWhere(tx, ({ name }) =>
        "allBut" in remove ? !remove.allBut.includes(name) : remove.includes(name),
      );
    });
  }

  /** LibreDB has no roles: whoever opens the file may do anything in it. */
  async storeRoleIsSuperuser(): Promise<null> {
    return null;
  }

  async listOwnerKeys(): Promise<StoredOwnerKey[]> {
    return ownerKeysOf(
      sorted(
        this.transact((tx) => USER_STORAGE.rows(tx)),
        "user_id, collection",
      ),
    );
  }

  async hasOwnerRows(owner: string): Promise<boolean> {
    return this.transact((tx) => hasRows(tx, owner));
  }

  async recordOwnerClaims(offers: readonly OwnerClaimOffer[]): Promise<void> {
    this.transact((tx) => {
      for (const offer of offers) {
        const { legacyKey, subject } = offer;
        assertLegacyKey(legacyKey);
        if (!hasRows(tx, legacyKey) || hasRows(tx, subjectOwnerKey(subject))) continue;
        const stored = OWNER_CLAIMS.get(tx, legacyKey, subject);
        if (stored === undefined) {
          const moved = OWNER_CLAIMS.rows(tx).some((row) => row.legacy_key === legacyKey && row.state === "moved");
          putClaim(tx, claimOfOffer(offer, moved));
        } else if (isUndecidedClaim(stored)) {
          OWNER_CLAIMS.put(tx, {
            ...stored,
            issuer: offer.issuer,
            display_name: offer.displayName,
            evidence: offer.evidence,
            offered_at: offer.offeredAt,
          });
        }
      }
    });
  }

  async listOwnerClaims(): Promise<StoredOwnerClaim[]> {
    const rows = this.transact((tx) => OWNER_CLAIMS.rows(tx));
    return sorted(rows, OWNER_CLAIM_ORDER).map(ownerClaimFromRow);
  }

  async readOwnerClaims(subject: string): Promise<StoredOwnerClaim[]> {
    const rows = this.transact((tx) => OWNER_CLAIMS.rows(tx)).filter((row) => row.subject === subject);
    return sorted(rows, OWNER_CLAIM_ORDER).map(ownerClaimFromRow);
  }

  async refuseOwnerClaim(refusal: OwnerClaimRefusal): Promise<StoredOwnerClaim> {
    return this.transact((tx) => {
      const row = OWNER_CLAIMS.get(tx, refusal.legacyKey, refusal.subject);
      const claim = undecidedClaim(row && ownerClaimFromRow(row));
      const { decidedAt, decidedBy } = refusal;
      return putClaim(tx, { ...claim, state: "refused", blockedReason: null, decidedAt, decidedBy });
    });
  }

  async deleteOwnerRows(legacyKey: string): Promise<number> {
    assertLegacyKey(legacyKey);
    return this.transact((tx) => {
      if (OWNER_CLAIMS.rows(tx).some((row) => row.legacy_key === legacyKey && isUndecidedClaim(row))) {
        throw new OwnerClaimConflict("claim-open");
      }
      return deleteRowsOf(tx, legacyKey);
    });
  }

  async moveResealedOwnerRows(move: OwnerRowsMove, reseal: OwnerConnectionsReseal): Promise<StoredOwnerClaim> {
    return this.transact((tx) => {
      const { legacyKey, subject, decidedAt, decidedBy } = move;
      const claims = OWNER_CLAIMS.rows(tx).filter((row) => row.legacy_key === legacyKey || row.subject === subject);
      const claim = claimToMove(claims.map(ownerClaimFromRow), move);
      const owner = subjectOwnerKey(subject);
      if (!hasRows(tx, legacyKey)) throw new OwnerClaimConflict("key-empty");
      if (hasRows(tx, owner)) throw new OwnerClaimConflict("subject-has-rows");
      // First, because a blocked move is committed, with the claim that says so and nothing else.
      const connections = USER_STORAGE.get(tx, legacyKey, "connections");
      if (connections !== undefined) {
        const resealed = reseal(connections.data);
        if (resealed.kind === "blocked") {
          return putClaim(tx, { ...claim, state: "blocked", blockedReason: resealed.reason });
        }
        USER_STORAGE.put(tx, { ...connections, data: resealed.data });
      }
      for (const row of rowsOf(tx, legacyKey)) USER_STORAGE.put(tx, { ...row, user_id: owner });
      deleteRowsOf(tx, legacyKey);
      for (const other of claims) {
        if (other.legacy_key !== legacyKey || other.subject === subject || !isUndecidedClaim(other)) continue;
        OWNER_CLAIMS.put(tx, {
          ...other,
          state: "refused",
          blocked_reason: null,
          decided_at: decidedAt,
          decided_by: decidedBy,
        });
      }
      return putClaim(tx, { ...claim, state: "moved", blockedReason: null, decidedAt, decidedBy });
    });
  }

  async getMaskingPolicy(): Promise<MaskingConfig | null> {
    const row = this.transact((tx) => STORAGE_META.get(tx, MASKING_POLICY_META_KEY));
    if (row === undefined) return null;
    return parseStoredMaskingPolicyJson(row.value);
  }

  async setMaskingPolicy(policy: MaskingConfig): Promise<void> {
    this.transact((tx) => {
      STORAGE_META.put(tx, {
        key: MASKING_POLICY_META_KEY,
        value: JSON.stringify(policy),
        updated_at: new Date().toISOString(),
      });
    });
  }

  async initializeMaskingPolicy(
    decide: (legacyRows: readonly LegacyMaskingConfigRow[]) => MaskingPolicyInitDecision,
  ): Promise<MaskingPolicyInitResult> {
    return this.transact((tx) => {
      const existing = STORAGE_META.get(tx, MASKING_POLICY_META_KEY);
      if (existing !== undefined) {
        return { outcome: "existing", policy: parseStoredMaskingPolicyJson(existing.value) };
      }

      const rawRows = [...USER_STORAGE.keys(tx)]
        .filter(([, collection]) => collection === LEGACY_MASKING_CONFIG_COLLECTION)
        .map((key) => USER_STORAGE.get(tx, ...key)!);
      const legacyRows: LegacyMaskingConfigRow[] = sorted(rawRows, "user_id").map((row) => ({
        userId: row.user_id,
        data: row.data,
        isAdmin: legacyRowIsAdmin(ACCOUNTS.get(tx, row.user_id)?.role),
      }));

      const decision = decide(legacyRows);
      STORAGE_META.put(tx, {
        key: MASKING_POLICY_META_KEY,
        value: JSON.stringify(decision.policy),
        updated_at: new Date().toISOString(),
      });
      return { outcome: "initialized", decision };
    });
  }

  async isHealthy(): Promise<boolean> {
    try {
      return this.transact(() => true);
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    const store = this.store;
    this.store = null;
    store?.release();
  }

  private readonly transact: StoreFile["transact"] = (run) => {
    if (this.store === null) throw new Error("LibreDB storage not initialized. Call initialize() first.");
    return this.store.transact(run);
  };
}
