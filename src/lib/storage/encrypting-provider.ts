import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { logger } from "@/lib/logger";
import { decryptConnections, encryptConnections, rebindConnections } from "./connection-secrets";
import { readStoredSecret, requireStorageEncryptionKey, sealSecret } from "./encryption";
import { type AccountFactorField, accountBinding } from "./envelope-binding";
import { requiresVersionTwo, VERSION_TWO_NOT_RECORDED } from "./envelope-settings";
import { subjectOwnerKey } from "./owner-key";
import { ConnectionsPartlyStored, StoredConnectionsUnreadable } from "./types";
import type {
  AccountUpdateOptions,
  ConnectionReadResult,
  AccountWriteOptions,
  CredentialEnvelopeState,
  LegacyMaskingConfigRow,
  MaskingPolicyInitDecision,
  MaskingPolicyInitResult,
  OwnerClaimOffer,
  OwnerClaimRefusal,
  OwnerRowsMove,
  OmittedSecret,
  OwnerRowsMoveResult,
  RefusedConnection,
  PasskeyMatch,
  PasskeyRegistrationWrite,
  PasskeyRemovalWrite,
  PasskeySignInWrite,
  ProviderPlanApply,
  ProviderSetHistoryRow,
  ProviderSetSave,
  ProviderSetVersion,
  ProviderSetVersionSummary,
  ResealedOwnerConnections,
  SealableStorageProvider,
  SealedStorageProvider,
  SettingsVersionRow,
  SettingsWrite,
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
} from "./types";
import type { MaskingConfig } from "@/lib/data-masking";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Credential encryption, applied ABOVE the ServerStorageProvider boundary.
 *
 * Why here and not inside each provider: one implementation means the stores cannot
 * drift, a new provider inherits the control instead of having to remember it, and the
 * ciphertext stays portable so copying rows from a SQLite store into PostgreSQL still opens.
 * No provider knows this exists; each simply receives a connection list whose secret
 * fields are already sealed and JSON.stringify it into their `data` column. The list comes from the callback each
 * calls with the list as stored, inside the transaction that writes it (`SealableStorageProvider`), since a record
 * whose engine is unserved is checked against the values the store already holds.
 *
 * Of the collections, only `connections` is touched. No other collection carries a credential
 * field: history and saved_queries hold SQL text (the product's data, not its secrets), audit_log
 * is already sanitized by src/lib/audit.ts, and the remaining eight hold metadata. Of the account
 * registry, only the TOTP secrets are sealed (see openFactor below). Nothing passkey-related is
 * sealed: a public key, a user handle and a name are not secrets.
 *
 * Every value is sealed for its place (./envelope-binding.ts): a connection's for the row's owner
 * (the `userId` each method receives, which the route derived from the session), the connection's
 * id, the field and its identity fields; a factor for the account's email and the field. A connection's fields are
 * classified under the classes the server catalog grants its engine, read at every read and write
 * (`storedFieldClasses` in src/lib/db/stored-field-classes.ts). Whether a
 * version 1 envelope or an unsealed value still opens is the store's envelope state, decided ONCE, in
 * initialize: the factory memoizes one provider per process, so a read never queries it, and a
 * process observes another replica's re-seal at its next restart, which the re-seal procedure
 * performs (docs/STORAGE.md, "Re-sealing the store"). With STORAGE_ENCRYPTION_REQUIRE_V2 set, the
 * state is `v1-retired` whatever the store records.
 */

const CONNECTIONS: StorageCollection = "connections";

/**
 * Quoted verbatim in docs/STORAGE.md's troubleshooting section, and exported so the doc and the
 * code cannot drift into describing different messages.
 */
export const UNDECRYPTABLE_WARNING_PREFIX = "Stored connection secrets could not be decrypted";

/** Logged once per process, at initialize, while the store still opens version 1 envelopes and unsealed values. */
export const V1_ACCEPTED_WARNING =
  "Stored credentials still accept the version 1 envelope and unsealed values. Once every server runs this version, back up the store, start once with STORAGE_ENCRYPTION_RESEAL=true and without STORAGE_ENCRYPTION_REQUIRE_V2 to re-seal and retire version 1, then remove STORAGE_ENCRYPTION_RESEAL, set STORAGE_ENCRYPTION_REQUIRE_V2=true and start again (docs/STORAGE.md, Re-sealing the store).";

/**
 * Logged once per process, at initialize, when the store records version 1 as retired and STORAGE_ENCRYPTION_REQUIRE_V2
 * is not set. A store created from nothing records the same row a re-seal writes, and this line does not tell the two
 * apart, so it names no re-seal step: with STORAGE_ENCRYPTION_RESEAL set, the boot step logs its own removal line
 * (./reseal-at-boot.ts).
 */
export const RETIRED_IN_STORE_WARNING =
  "This store refuses version 1 envelopes and unsealed values because its storage_meta row credential_envelope records version 1 as retired, and nothing but that row holds it: set STORAGE_ENCRYPTION_REQUIRE_V2=true and start again, to have the server refuse them whatever the store holds (docs/STORAGE.md, Requiring version 2).";

const LOGGED_STATES_KEY = Symbol.for("libredb-studio.logged-envelope-states");

type LoggedStatesHolder = { [LOGGED_STATES_KEY]?: Set<CredentialEnvelopeState> };

/**
 * Logs the line of `state`, once per process. Which lines were logged is kept on `globalThis`, since Next.js bundles the
 * instrumentation apart from the route handlers, and each opens the store through a provider of its own.
 */
function logEnvelopeState(state: CredentialEnvelopeState): void {
  const holder = globalThis as LoggedStatesHolder;
  const logged = (holder[LOGGED_STATES_KEY] ??= new Set());
  if (logged.has(state)) return;
  logged.add(state);
  logger.warn(state === "v1-accepted" ? V1_ACCEPTED_WARNING : RETIRED_IN_STORE_WARNING, {
    provider: "storage-encryption",
  });
}

/** Test seam: forgets which lines were logged, so the next initialize logs as a new process does. */
export function forgetLoggedEnvelopeStates(): void {
  delete (globalThis as LoggedStatesHolder)[LOGGED_STATES_KEY];
}

const UNOPENABLE_ADVICE =
  "A value marked unopenable does not open for the place it is stored in with the current key: restore the previous JWT_SECRET (or STORAGE_ENCRYPTION_KEY) BEFORE the app writes again, or re-enter the affected credentials.";
const RETIRED_ADVICE =
  "A value marked retired is a version 1 or unsealed value, which this store refuses since STORAGE_ENCRYPTION_RESEAL retired version 1, or because STORAGE_ENCRYPTION_REQUIRE_V2 is set. One a re-seal run with leave-unopened left because the key then in use did not open it, or one an older server wrote after a downgrade, comes back by deleting the store's storage_meta row credential_envelope with every server stopped and re-sealing under the key that sealed it in one start with STORAGE_ENCRYPTION_RESEAL set and STORAGE_ENCRYPTION_REQUIRE_V2 not set, then setting STORAGE_ENCRYPTION_REQUIRE_V2 again; any other one is re-entered (docs/STORAGE.md, Values refused as retired after the re-seal).";
const MIXED_ADVICE =
  "A value marked mixed is a version 1 or unsealed value in a connection whose other values are sealed as v2, which this version never writes: it was put there outside Studio, so re-enter the affected credentials.";
const NOT_TEXT_ADVICE =
  "A value marked not-text is a number, a boolean, a list or an object where a credential is stored as text: it was put there outside Studio, so re-enter the affected credentials.";
const ENGINE_UNSERVED_ADVICE =
  "A value marked engine-unserved is a field of a connection whose engine this server does not serve (its provider package is missing or refused), which only that engine classifies: the connection is kept exactly as stored, and opens once its engine is served again.";
const UNBINDABLE_ADVICE =
  "A value marked unbindable belongs to a connection whose id or identity fields nest deeper than any connection does, so no sealed value can be bound to it: delete that connection and create it again.";

const USED_BEFORE_INITIALIZE =
  "Stored credentials were read or written before initialize: the store's envelope state is read there, so call initialize() first.";

/** An id as a report line names it: a string as it is, any other JSON value as its JSON text. */
function idText(id: unknown): string {
  return typeof id === "string" ? id : JSON.stringify(id);
}

/** A value not handed back, as a report names it: `<connection id> <field path> (<reason>)`, never the value. */
function omittedName({ id, path, reason }: OmittedSecret): string {
  return `${idText(id)} ${path} (${reason})`;
}

/**
 * One line per read, naming every omitted value as `<connection id> <field path> (<reason>)`, not
 * one line per field. A read happens on every page load through the sync hook, and a per-field line
 * would turn a single misconfiguration into a log flood that buries the one thing the operator
 * needs to see. The advice follows the reasons present.
 */
function reportOmitted(omitted: OmittedSecret[]): void {
  if (omitted.length === 0) return;
  const names = omitted.map(omittedName).join(", ");
  const advice = (
    [
      ["unopenable", UNOPENABLE_ADVICE],
      ["retired", RETIRED_ADVICE],
      ["mixed", MIXED_ADVICE],
      ["not-text", NOT_TEXT_ADVICE],
      ["unbindable", UNBINDABLE_ADVICE],
      ["engine-unserved", ENGINE_UNSERVED_ADVICE],
    ] as const
  )
    .filter(([reason]) => omitted.some((entry) => entry.reason === reason))
    .map(([, line]) => line);
  logger.warn(
    `${UNDECRYPTABLE_WARNING_PREFIX}: ${omitted.length} field(s) were omitted: ${names}. ${advice.join(" ")}`,
    { provider: "storage-encryption" },
  );
}

/** `owner`'s stored connections opened, every value left out reported to the log in one line and handed back too. */
function openConnections(
  owner: string,
  connections: DatabaseConnection[],
  state: CredentialEnvelopeState,
): ConnectionReadResult {
  const read = decryptConnections(owner, connections, state, storedFieldClasses);
  reportOmitted(read.omitted);
  return read;
}

/**
 * The connection list a write is checked against, from the `data` text of `userId`'s stored `connections` row: null
 * when there is no row, else the text parsed.
 *
 * @throws {StoredConnectionsUnreadable} When the text does not parse as JSON, carrying the user whose row it is. It is
 * raised inside the store's own write (`SealableStorageProvider.mergeOverStoredConnections`), which then writes
 * nothing, so the write that would have replaced the row is refused and the row stays as it is. A read still takes
 * such a row for no list, with a warning (`getCollection` and `getAllData` of each shipped provider).
 */
function storedConnectionList(userId: string, stored: string | null): unknown {
  if (stored === null) return null;
  try {
    return JSON.parse(stored) as unknown;
  } catch {
    throw new StoredConnectionsUnreadable(userId);
  }
}

/**
 * The `connections` row of `from`, `stored` as the store holds it, sealed again for `to` (`rebindConnections`), or why
 * it is not: every connection and field that stands in the way, or the row itself when it holds no list. `omitted` names
 * each value left out, which only `omitUnreadable` allows.
 */
function resealForOwner(
  from: string,
  to: string,
  stored: string,
  state: CredentialEnvelopeState,
  omitUnreadable: boolean,
): { row: ResealedOwnerConnections; omitted: string[] } {
  const blocked = (reason: string) => ({ row: { kind: "blocked" as const, reason }, omitted: [] });
  let list: unknown;
  try {
    list = JSON.parse(stored);
  } catch {
    return blocked("the connections row does not parse as JSON");
  }
  if (!Array.isArray(list)) return blocked("the connections row is not a list");
  const result = rebindConnections(from, to, list as DatabaseConnection[], state, storedFieldClasses, omitUnreadable);
  if (result.kind === "rebound") {
    return {
      row: { kind: "resealed", data: JSON.stringify(result.connections) },
      omitted: result.omitted.map(omittedName),
    };
  }
  const unbindable = result.unbindable.map((index) => `connections[${index}] (unbindable)`);
  return blocked([...unbindable, ...result.omitted.map(omittedName)].join(", "));
}

/**
 * Not base32, so verifyTotp() rejects every code against it. A sealed factor the current key cannot
 * open must never read as null: null means "no second factor", and a rotated key would silently
 * turn MFA off. It reads as this instead, the account keeps asking for a code no one can produce,
 * and signs in again once an admin clears the factor (or ADMIN_PASSWORD_RESET does, for the env
 * admin). Written back by a later update, it stays unusable.
 */
const UNOPENABLE_FACTOR = "!unopenable";

function sealFactor(value: string | null, email: string, field: AccountFactorField): string | null {
  return value === null ? null : sealSecret(value, accountBinding(email).field(field));
}

function openFactor(
  value: string | null,
  email: string,
  field: AccountFactorField,
  state: CredentialEnvelopeState,
): string | null {
  if (value === null) return null;
  const read = readStoredSecret(value, accountBinding(email).field(field), state);
  if (read.kind === "opened") return read.value;
  logger.error(
    `The stored second factor of ${email} (${field}) does not open for this account (${read.reason}), so the account cannot sign in until an admin clears it. For unopenable, restore the previous JWT_SECRET (or STORAGE_ENCRYPTION_KEY) to recover it.`,
    undefined,
    { provider: "storage-encryption" },
  );
  return UNOPENABLE_FACTOR;
}

/** Seals both factors for the account's email on every insert and update. The email never changes (updateAccount does not rename). */
function sealAccount(account: StoredAccount): StoredAccount {
  return {
    ...account,
    totpSecret: sealFactor(account.totpSecret, account.email, "totpSecret"),
    totpPending: sealFactor(account.totpPending, account.email, "totpPending"),
  };
}

function openAccount(account: StoredAccount, state: CredentialEnvelopeState): StoredAccount {
  return {
    ...account,
    totpSecret: openFactor(account.totpSecret, account.email, "totpSecret", state),
    totpPending: openFactor(account.totpPending, account.email, "totpPending", state),
  };
}

class CredentialEncryptingProvider implements SealedStorageProvider {
  /** The store's envelope state, read once by initialize; null before it. */
  private state: CredentialEnvelopeState | null = null;

  constructor(private readonly inner: SealableStorageProvider) {}

  /**
   * Opens the inner store and decides the envelope state for the life of this provider. With
   * STORAGE_ENCRYPTION_REQUIRE_V2 set, the state is `v1-retired` whatever the store's marker says, and a store with no
   * marker is refused by name whatever STORAGE_ENCRYPTION_RESEAL says, so no re-seal runs on it (./reseal-at-boot.ts).
   * Without the setting, the marker decides.
   */
  async initialize(): Promise<void> {
    const required = requiresVersionTwo();
    await this.inner.initialize();
    const recorded = await this.inner.readEnvelopeState();
    if (required) {
      if (recorded === "v1-accepted") throw new Error(VERSION_TWO_NOT_RECORDED);
      this.state = "v1-retired";
      return;
    }
    this.state = recorded;
    logEnvelopeState(recorded);
  }

  /** The state initialize read; a read or a connection write before it is refused rather than guessed. */
  private envelopeState(): CredentialEnvelopeState {
    if (this.state === null) throw new Error(USED_BEFORE_INITIALIZE);
    return this.state;
  }

  readEnvelopeState(): Promise<CredentialEnvelopeState> {
    return this.inner.readEnvelopeState();
  }

  /** The re-seal, in the inner store; once it succeeds, this process reads version 1 as retired at once. */
  async rewriteStoredCredentials(
    rewrite: StoredCredentialRewrite,
    backupLabel: string,
  ): Promise<StoredCredentialRewriteResult> {
    const result = await this.inner.rewriteStoredCredentials(rewrite, backupLabel);
    this.state = "v1-retired";
    return result;
  }

  isHealthy(): Promise<boolean> {
    return this.inner.isHealthy();
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  async getAllData(userId: string): Promise<Partial<StorageData>> {
    const state = this.envelopeState();
    const data = await this.inner.getAllData(userId);
    if (!data.connections) return data;
    const { connections, omitted } = decryptConnections(userId, data.connections, state, storedFieldClasses);
    reportOmitted(omitted);
    return { ...data, connections };
  }

  async getCollection<K extends StorageCollection>(userId: string, collection: K): Promise<StorageData[K] | null> {
    const state = this.envelopeState();
    const value = await this.inner.getCollection(userId, collection);
    if (collection !== CONNECTIONS || value === null) return value;
    // TypeScript cannot narrow StorageData[K] from a runtime comparison on K, so the two casts are
    // unavoidable; the runtime guard above is what makes them sound.
    return openConnections(userId, value as DatabaseConnection[], state).connections as StorageData[K];
  }

  async readConnections(userId: string): Promise<ConnectionReadResult> {
    const state = this.envelopeState();
    const value = await this.inner.getCollection(userId, "connections");
    if (value === null) return { connections: [], omitted: [] };
    return openConnections(userId, value, state);
  }

  setCollection<K extends StorageCollection>(userId: string, collection: K, data: StorageData[K]): Promise<void> {
    if (collection !== CONNECTIONS) return this.inner.setCollection(userId, collection, data);
    return this.writeConnections(userId, data as DatabaseConnection[]);
  }

  /**
   * Every connection list is written here: sealed by `encryptConnections` against the list as stored, which the inner
   * store reads in the same transaction it writes in (`SealableStorageProvider.mergeOverStoredConnections`), so no
   * write lands between that read and this one. The write opens a sealed value a client hands back as a read would,
   * so it takes the envelope state initialize read, before the store operation starts: a write before initialize is
   * refused as a read is. A connection that cannot be stored does not keep the others from it: once they are committed,
   * `ConnectionsPartlyStored` names it.
   */
  private async writeConnections(userId: string, connections: DatabaseConnection[]): Promise<void> {
    const state = this.envelopeState();
    let refused: readonly RefusedConnection[] = [];
    let detail = "";
    await this.inner.mergeOverStoredConnections(userId, (stored) => {
      const sealed = encryptConnections(
        userId,
        connections,
        state,
        storedFieldClasses,
        storedConnectionList(userId, stored),
      );
      refused = sealed.refused;
      detail = sealed.detail;
      return sealed.connections;
    });
    if (refused.length > 0) throw new ConnectionsPartlyStored(refused, detail);
  }

  // Account rows: the password hash is already a KDF output and passes through. The TOTP secret
  // is not: it is the shared key that mints codes, so it is sealed like a connection password.
  async listAccounts(): Promise<StoredAccount[]> {
    const state = this.envelopeState();
    return (await this.inner.listAccounts()).map((account) => openAccount(account, state));
  }

  async getAccount(email: string): Promise<StoredAccount | null> {
    const state = this.envelopeState();
    const account = await this.inner.getAccount(email);
    return account ? openAccount(account, state) : null;
  }

  insertAccount(account: StoredAccount): Promise<void> {
    return this.inner.insertAccount(sealAccount(account));
  }

  updateAccount(account: StoredAccount, options: AccountUpdateOptions): Promise<number> {
    return this.inner.updateAccount(sealAccount(account), options);
  }

  deleteAccount(email: string, options?: AccountWriteOptions): Promise<void> {
    return this.inner.deleteAccount(email, options);
  }

  listPasskeys(email: string): Promise<StoredPasskey[]> {
    return this.inner.listPasskeys(email);
  }

  countPasskeys(): Promise<Map<string, number>> {
    return this.inner.countPasskeys();
  }

  getPasskeyUserHandle(email: string): Promise<string | null> {
    return this.inner.getPasskeyUserHandle(email);
  }

  findPasskey(credentialId: string): Promise<PasskeyMatch | null> {
    return this.inner.findPasskey(credentialId);
  }

  insertPasskey(write: PasskeyRegistrationWrite): Promise<void> {
    return this.inner.insertPasskey(write);
  }

  recordPasskeySignIn(write: PasskeySignInWrite): Promise<void> {
    return this.inner.recordPasskeySignIn(write);
  }

  renamePasskey(email: string, id: string, name: string): Promise<boolean> {
    return this.inner.renamePasskey(email, id, name);
  }

  deletePasskey(write: PasskeyRemovalWrite): Promise<void> {
    return this.inner.deletePasskey(write);
  }

  // The provider set tables hold no credential: each method is the inner store's, unchanged.

  readDesiredProviderSet(): Promise<ProviderSetVersion | null> {
    return this.inner.readDesiredProviderSet();
  }

  listProviderSetVersions(): Promise<ProviderSetVersionSummary[]> {
    return this.inner.listProviderSetVersions();
  }

  readProviderSetVersion(version: number): Promise<ProviderSetVersion | null> {
    return this.inner.readProviderSetVersion(version);
  }

  writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string): Promise<void> {
    return this.inner.writeProviderPlan(plan, purgeExpiredBefore);
  }

  readProviderPlan(id: string): Promise<StoredProviderPlan | null> {
    return this.inner.readProviderPlan(id);
  }

  applyProviderPlan(apply: ProviderPlanApply): Promise<ProviderSetVersion> {
    return this.inner.applyProviderPlan(apply);
  }

  saveProviderSet(save: ProviderSetSave): Promise<ProviderSetVersion> {
    return this.inner.saveProviderSet(save);
  }

  readProviderSetHistory(limit: number): Promise<ProviderSetHistoryRow[]> {
    return this.inner.readProviderSetHistory(limit);
  }

  reportReplica(row: StoredReplica): Promise<void> {
    return this.inner.reportReplica(row);
  }

  listReplicas(): Promise<StoredReplica[]> {
    return this.inner.listReplicas();
  }

  pruneReplicas(seenBefore: string): Promise<number> {
    return this.inner.pruneReplicas(seenBefore);
  }

  /** The owner, id, name and type of every stored connection, read by the inner store; nothing is opened. */
  listConnectionEngines(): Promise<StoredConnectionEngines> {
    return this.inner.listConnectionEngines();
  }

  // The settings tables: the caller signs each document and seals each secret before it gets here, so each method is the
  // inner store's, unchanged.

  readNewestSettings(): Promise<StoredSettings> {
    return this.inner.readNewestSettings();
  }

  listSettingsVersions(limit: number): Promise<SettingsVersionRow[]> {
    return this.inner.listSettingsVersions(limit);
  }

  readSettingsVersion(version: number): Promise<SettingsVersionRow | null> {
    return this.inner.readSettingsVersion(version);
  }

  saveSettings(write: SettingsWrite): Promise<void> {
    return this.inner.saveSettings(write);
  }

  storeRoleIsSuperuser(): Promise<boolean | null> {
    return this.inner.storeRoleIsSuperuser();
  }

  // The owner claims hold no credential: each method is the inner store's, unchanged, except the move.

  listOwnerKeys(): Promise<StoredOwnerKey[]> {
    return this.inner.listOwnerKeys();
  }

  hasOwnerRows(owner: string): Promise<boolean> {
    return this.inner.hasOwnerRows(owner);
  }

  recordOwnerClaims(offers: readonly OwnerClaimOffer[]): Promise<void> {
    return this.inner.recordOwnerClaims(offers);
  }

  listOwnerClaims(): Promise<StoredOwnerClaim[]> {
    return this.inner.listOwnerClaims();
  }

  readOwnerClaims(subject: string): Promise<StoredOwnerClaim[]> {
    return this.inner.readOwnerClaims(subject);
  }

  refuseOwnerClaim(refusal: OwnerClaimRefusal): Promise<StoredOwnerClaim> {
    return this.inner.refuseOwnerClaim(refusal);
  }

  deleteOwnerRows(legacyKey: string): Promise<number> {
    return this.inner.deleteOwnerRows(legacyKey);
  }

  getMaskingPolicy(): Promise<MaskingConfig | null> {
    return this.inner.getMaskingPolicy();
  }

  setMaskingPolicy(policy: MaskingConfig): Promise<void> {
    return this.inner.setMaskingPolicy(policy);
  }

  initializeMaskingPolicy(
    decide: (legacyRows: readonly LegacyMaskingConfigRow[]) => MaskingPolicyInitDecision,
  ): Promise<MaskingPolicyInitResult> {
    return this.inner.initializeMaskingPolicy(decide);
  }

  /**
   * The inner store's move, with the re-seal from the earlier key's binding to the subject's. The key is derived first,
   * as the operator re-seal does (./reseal.ts): without usable key material every value would read as unopenable and the
   * claim would be recorded as blocked over a setting, so the move throws by name instead.
   */
  async moveOwnerRows(move: OwnerRowsMove): Promise<OwnerRowsMoveResult> {
    const state = this.envelopeState();
    requireStorageEncryptionKey();
    const to = subjectOwnerKey(move.subject);
    let omitted: string[] = [];
    const claim = await this.inner.moveResealedOwnerRows(move, (stored) => {
      const resealed = resealForOwner(move.legacyKey, to, stored, state, move.omitUnreadable);
      omitted = resealed.omitted;
      return resealed.row;
    });
    return { claim, omitted };
  }
}

export function withCredentialEncryption(provider: SealableStorageProvider): SealedStorageProvider {
  return new CredentialEncryptingProvider(provider);
}
