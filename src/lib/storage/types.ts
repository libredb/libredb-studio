import type { DatabaseConnection, QueryHistoryItem, SavedQuery, SchemaSnapshot, SavedChartConfig } from "../types";
import type { AuditEvent } from "../audit";
import type { MaskingConfig } from "../data-masking";
import type { ThresholdConfig } from "../monitoring-thresholds";
import type { StorageProviderType } from "./provider-type";

/**
 * All persistable collections and their data types.
 * Maps 1:1 with localStorage keys (minus the `libredb_` prefix).
 */
export interface StorageData {
  connections: DatabaseConnection[];
  history: QueryHistoryItem[];
  saved_queries: SavedQuery[];
  schema_snapshots: SchemaSnapshot[];
  saved_charts: SavedChartConfig[];
  active_connection_id: string | null;
  audit_log: AuditEvent[];
  threshold_config: ThresholdConfig[];
  /** seedIds the user dismissed (deleted a managed:false seed copy) so it is not re-added. */
  dismissed_seeds: string[];
  /**
   * Connection ids the user has starred, kept separate from `connections` rather than as a
   * field on `DatabaseConnection`: a `managed:true` connection is always taken fresh from the
   * server on every load (see `mergeManagedConnections` in `use-connection-manager.ts`), so a
   * field on the connection object itself would be silently discarded on reload for exactly the
   * connections a user is most likely to want to favorite. A separate id list favorites
   * correctly regardless of who owns the connection, and a duplicated connection (which gets a
   * new id) does not inherit the original's favorite status for free.
   */
  favorite_connections: string[];
  /**
   * Connection ids in the user's preferred display order (#748), kept separate from
   * `connections` rather than as a field on `DatabaseConnection`: a `managed:true`
   * connection is always taken fresh from the server on every load (see
   * `mergeManagedConnections` in `use-connection-manager.ts`), so a field on the connection
   * object itself would be silently discarded on reload for exactly the connections a user
   * is most likely to have reordered.
   */
  connection_order: string[];
  /**
   * The user's own sections in the Connections panel (#1170), in display order. Kept out of
   * `DatabaseConnection` for the same reason as `favorite_connections` and `connection_order`:
   * a `managed:true` connection is replaced from the server on every load, so a group field on
   * the record would be discarded for exactly the seeded connections users most want to file.
   * Membership is a preference, not part of the connection. A connection is in at most one
   * group; one in none is "Ungrouped".
   */
  connection_groups: ConnectionGroup[];
}

export interface ConnectionGroup {
  id: string;
  name: string;
  collapsed: boolean;
  connectionIds: string[];
}

/** Collection names that can be synced to server storage */
export type StorageCollection = keyof StorageData;

/** All persistable collection names */
export const STORAGE_COLLECTIONS: StorageCollection[] = [
  "connections",
  "history",
  "saved_queries",
  "schema_snapshots",
  "saved_charts",
  "active_connection_id",
  "audit_log",
  "threshold_config",
  "dismissed_seeds",
  "favorite_connections",
  "connection_order",
  "connection_groups",
];

/**
 * Server-side storage provider interface.
 * Implements the Strategy Pattern: every store under ./providers implements this.
 */
export interface ServerStorageProvider
  extends PasskeyStore, ProviderSetStore, OwnerClaimStore, SettingsStore, MaskingPolicyStore {
  /** Create tables if they don't exist */
  initialize(): Promise<void>;
  /** Get all collections for a user */
  getAllData(userId: string): Promise<Partial<StorageData>>;
  /** Get a single collection for a user */
  getCollection<K extends StorageCollection>(userId: string, collection: K): Promise<StorageData[K] | null>;
  /** Set a single collection for a user */
  setCollection<K extends StorageCollection>(userId: string, collection: K, data: StorageData[K]): Promise<void>;
  /** Health check */
  isHealthy(): Promise<boolean>;
  /** Cleanup resources */
  close(): Promise<void>;
  /** Every local account. Empty until the first seed. Not used for OIDC identities. */
  listAccounts(): Promise<StoredAccount[]>;
  /** One account by its stored email, or null. */
  getAccount(email: string): Promise<StoredAccount | null>;
  /**
   * Insert. The email is the primary key. Passkey rows still stored under that email are removed
   * first, in the same transaction.
   */
  insertAccount(account: StoredAccount): Promise<void>;
  /**
   * Replace the mutable columns while the row still has options.expected; otherwise
   * AccountWriteConflict and nothing is written. Does not rename. Resolves to the number of
   * passkeys removed, 0 unless clearPasskeys.
   */
  updateAccount(account: StoredAccount, options: AccountUpdateOptions): Promise<number>;
  /**
   * Remove the account and its `user_storage` rows; its passkeys and user handle go with it
   * through the schema's foreign keys. Disabling an account does not call this: a disabled
   * account keeps its rows so re-enabling restores them.
   */
  deleteAccount(email: string, options?: AccountWriteOptions): Promise<void>;
  /**
   * The store's credential envelope state, from its `storage_meta` row `credential_envelope`: no
   * row is `v1-accepted`, `v2` is `v1-retired`, and any other value throws by name (a store written
   * by a newer format).
   */
  readEnvelopeState(): Promise<CredentialEnvelopeState>;
  /**
   * The operator re-seal (docs/STORAGE.md, "Re-sealing the store"), in one transaction holding the
   * store's write lock: on a store already retired, nothing is read, written or backed up;
   * otherwise every `connections` row and every account's factors are passed to `rewrite`,
   * `rewrite.beforeRetire` runs, a complete backup of the store as it was is written under
   * `backupLabel`, the rows the rewrite changes are written, and the state becomes `v1-retired`.
   * Any error rolls every change back and is rethrown; a throw from `rewrite` leaves no backup
   * either.
   */
  rewriteStoredCredentials(
    rewrite: StoredCredentialRewrite,
    backupLabel: string,
  ): Promise<StoredCredentialRewriteResult>;
}

/**
 * A store the credential decorator wraps (./encrypting-provider.ts), which writes every connection list through
 * `mergeOverStoredConnections`, so the list it seals is checked against the list as stored in the same store operation
 * (`encryptConnections` in ./connection-secrets.ts). Both shipped providers are one.
 */
export interface SealableStorageProvider extends ServerStorageProvider {
  /**
   * Write the connection list `connections` returns for `userId`, in one transaction holding the store's write lock on
   * the user's `connections` row: `connections` is called inside it, before anything is written, with that row's `data`
   * text as stored, or null when there is none. A throw from it writes nothing and is rethrown.
   */
  mergeOverStoredConnections(
    userId: string,
    connections: (stored: string | null) => DatabaseConnection[],
  ): Promise<void>;
  /**
   * `SealedStorageProvider.moveOwnerRows`, with `reseal` called inside the transaction on the earlier key's
   * `connections` row as stored, when it has one: its `data` replaces the row's, and its `reason` moves nothing and is
   * recorded on the claim. A throw from it writes nothing and is rethrown. It is here, and not on
   * `ServerStorageProvider`, because a row moved without the re-seal holds credentials that no longer open.
   */
  moveResealedOwnerRows(move: OwnerRowsMove, reseal: OwnerConnectionsReseal): Promise<StoredOwnerClaim>;
}

/**
 * The store as the factory hands it out (./factory.ts): behind the credential decorator, which alone can move rows to
 * another owner, since every sealed credential is bound to the owner it is stored under (./envelope-binding.ts).
 */
export interface SealedStorageProvider extends ServerStorageProvider {
  /**
   * The owner's connections opened, and every secret left out with its reason, reported to the log as `getCollection`
   * does; `{ connections: [], omitted: [] }` for an owner with no row. A reader that opens a connection on the owner's
   * behalf reads this, so a secret that does not open refuses the connection instead of opening it without the field.
   */
  readConnections(userId: string): Promise<ConnectionReadResult>;
  /**
   * File every `user_storage` row of `move.legacyKey` under `move.subject`'s key, its credentials sealed again for that
   * key, in one transaction: the claim becomes `moved` and every undecided claim of another subject on the key becomes
   * `refused`. When a credential does not open, or a connection cannot be bound, no row moves, the claim becomes
   * `blocked` with the reason, and it can be moved again later. With `move.omitUnreadable` a credential that does not
   * open is left out of its connection instead, and named in `omitted`; a connection that cannot be bound still blocks.
   * The resolved claim's `state` says which of the two happened. Anything else that forbids the move is an
   * `OwnerClaimConflict`, and nothing is written.
   */
  moveOwnerRows(move: OwnerRowsMove): Promise<OwnerRowsMoveResult>;
}

/**
 * Whether the store still opens version 1 envelopes and unsealed values (`v1-accepted`), or has
 * been re-sealed and refuses them by name (`v1-retired`).
 */
export type CredentialEnvelopeState = "v1-accepted" | "v1-retired";

/** Why a stored value was not handed back: it does not open here, or it is version 1 or unsealed after retirement. */
export type RefusalReason = "unopenable" | "retired";

/**
 * Why a secret value was not handed back: the store's read rule (`RefusalReason`), or one of the rules of
 * ./connection-secrets.ts.
 */
export type OmissionReason = RefusalReason | "mixed" | "not-text" | "unbindable" | "engine-unserved";

/** A secret value a read or a re-seal did not open, named by its connection's id and its field path. */
export interface OmittedSecret {
  id: unknown;
  path: string;
  reason: OmissionReason;
}

/** A read of an owner's connections (`decryptConnections` in ./connection-secrets.ts). */
export interface ConnectionReadResult {
  connections: DatabaseConnection[];
  /** Every secret that was not handed back, by connection and path. The caller reports them once, not per field. */
  omitted: OmittedSecret[];
}

/** The `storage_meta` key whose row records the credential envelope state. */
export const CREDENTIAL_ENVELOPE_KEY = "credential_envelope";
/** Its value once the operator re-seal retired version 1. */
export const RETIRED_ENVELOPE_MARKER = "v2";

/**
 * The state a `credential_envelope` row records: none is `v1-accepted`, `v2` is `v1-retired`, and
 * any other value throws by name, because a store written by a newer format must not be read as one
 * this version understands. The state is read when the store is first opened, at the first request
 * that needs it (or at boot when STORAGE_ENCRYPTION_RESEAL or STORAGE_ENCRYPTION_REQUIRE_V2 is
 * set), so the throw fails those requests; the health and readiness routes do not open the store.
 */
export function envelopeStateOf(marker: string | undefined): CredentialEnvelopeState {
  if (marker === undefined) return "v1-accepted";
  if (marker === RETIRED_ENVELOPE_MARKER) return "v1-retired";
  throw new Error(
    `The store's storage_meta row ${CREDENTIAL_ENVELOPE_KEY} is ${JSON.stringify(marker)}, a credential envelope state this version does not know; it was written by a newer version, so this one refuses to open the store, and every request that needs the store fails with this error.`,
  );
}

/** The sealed factor columns of one account row, as stored. */
export interface StoredFactorRow {
  email: string;
  totpSecret: string | null;
  totpPending: string | null;
}

/**
 * What the re-seal does to each stored row, called synchronously inside the provider's transaction.
 * Each returns the replacement, or null to leave the row as it is.
 */
export interface StoredCredentialRewrite {
  /** One user_storage row of collection `connections`: its owner and its `data` text as stored. */
  connections(userId: string, data: string): string | null;
  /** One account's factor columns as stored. */
  factors(row: StoredFactorRow): Pick<StoredFactorRow, "totpSecret" | "totpPending"> | null;
  /**
   * Called once after every row and account, before the state becomes `v1-retired`, inside the same transaction: a
   * throw rolls every change back and leaves no backup, so the re-seal can refuse to retire version 1 over what the
   * rows held.
   */
  beforeRetire(): void;
}

export type StoredCredentialRewriteResult =
  | { kind: "already-retired" }
  /** `backup` names where the complete copy of the store as it was is: a file path, or a table name pattern. */
  | { kind: "rewritten"; backup: string };

export interface AccountWriteOptions {
  /**
   * Write only if an enabled admin remains afterwards, decided inside the write's own transaction
   * with the admin rows locked, so two concurrent requests cannot each remove one of the last two.
   */
  keepEnabledAdmin?: boolean;
}

/** The version fields of an account row as a writer read it. */
export interface AccountVersion {
  sessionVersion: number;
  updatedAt: string;
}

export interface AccountUpdateOptions extends AccountWriteOptions {
  /** The row as the caller read it; the write applies only while the stored row still has these values. */
  expected: AccountVersion;
  /** Delete every passkey of the account in the same transaction, after the account row is written. */
  clearPasskeys?: boolean;
}

/** A conditional account write whose expected version no longer matched the stored row. Nothing was written. */
export class AccountWriteConflict extends Error {
  constructor() {
    super("The account row changed after it was read");
    this.name = "AccountWriteConflict";
  }
}

/**
 * A connections list a write refused whole, because one of its connections cannot be sealed for its place
 * (`ConnectionRefusalReason`) and has no text id, or shares its id with another connection of the list: no answer could
 * name it, and the store could not tell which record to keep. The message names the list index and never a value; the
 * API answers it as a 400, since the request, not the server, is at fault. Nothing was written.
 */
export class ConnectionWriteRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionWriteRefused";
  }
}

/**
 * Why a write did not take one connection of a saved list: its engine is not served here and it holds a value the store
 * cannot keep as given, a secret of it is not text, it has no binding, or it holds a sealed value the store does not
 * hold at that connection and field.
 */
export type ConnectionRefusalReason = "engine-unserved" | "not-text" | "unbindable" | "sealed-value";

/** A connection of a saved list the store did not take, as the API names it. */
export interface RefusedConnection {
  readonly id: string;
  readonly reason: ConnectionRefusalReason;
  /** Whether the store keeps an earlier version of it. */
  readonly stored: boolean;
  /** The sentence a person reads; it holds no value but the connection's name and engine. */
  readonly message: string;
}

/**
 * A connections list stored without the ones `refused` names. It is thrown after the write is committed, so a caller
 * that does not know of it cannot take the whole list for stored: every other connection of the list is, and of a
 * refused one the store keeps what it held. `message` is for a person, `detail` the technical sentences for the log,
 * and neither holds a value of a connection but its name and engine.
 */
export class ConnectionsPartlyStored extends Error {
  constructor(
    readonly refused: readonly RefusedConnection[],
    readonly detail: string,
  ) {
    const others = refused.length - 1;
    super(
      `${refused[0].message}${others === 0 ? "" : others === 1 ? " 1 more connection was not stored." : ` ${others} more connections were not stored.`}`,
    );
    this.name = "ConnectionsPartlyStored";
  }
}

/**
 * What a write over stored connections that do not parse is refused with: the row, why the save was refused and how
 * an operator repairs it. It names no user and holds nothing of the row, so the API answers it to the user as it is,
 * and it is short enough for the browser to show whole (the sync hook cuts a refusal past 300 characters).
 */
export const STORED_CONNECTIONS_UNREADABLE_SENTENCE =
  'The stored connections of this user do not parse as JSON, so this save was refused and the stored row was left as it is, since writing over it would lose it. An operator repairs or deletes that row, the "connections" collection of this user in Studio\'s storage, and the next save writes the list.';

/**
 * A write of a user's connection list refused because the user's stored `connections` row holds text that does not
 * parse as JSON: the list as stored cannot be read, so the write would replace a row nobody can read back, and with it
 * whatever the row held. The message is `STORED_CONNECTIONS_UNREADABLE_SENTENCE`, and `userId` names whose row it is,
 * for the operator's log line. Nothing was written, and the row is as it was. The API answers it as a 409: the stored
 * state, not the request and not a failing store, is what refuses the save, and sending it again changes nothing.
 */
export class StoredConnectionsUnreadable extends Error {
  constructor(readonly userId: string) {
    super(STORED_CONNECTIONS_UNREADABLE_SENTENCE);
    this.name = "StoredConnectionsUnreadable";
  }
}

export const PASSKEY_TRANSPORTS = ["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"] as const;
export type PasskeyTransport = (typeof PASSKEY_TRANSPORTS)[number];

/**
 * One WebAuthn credential of a stored account. `id` is internal; `credentialId` never leaves the server.
 *
 * No field is sealed at rest: none of them signs anything, so a dump or backup of the store yields nothing to sign in
 * with, and write access to the store already owns every account through its password hashes.
 */
export interface StoredPasskey {
  id: string;
  credentialId: string;
  accountEmail: string;
  /** base64url COSE_Key */
  publicKey: string;
  /** WebAuthn signature counter, unsigned 32-bit */
  signCount: number;
  transports: PasskeyTransport[];
  backupEligible: boolean;
  backupState: boolean;
  rpId: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyMatch {
  passkey: StoredPasskey;
  userHandle: string;
}

export interface SpentChallenge {
  hash: string;
  expiresAt: string;
}

export interface PasskeyRegistrationWrite {
  passkey: StoredPasskey;
  userHandle: string;
  /** The account's session version the registration was confirmed under; the write refuses when the stored one differs. */
  expectedSessionVersion: number;
  /** The most passkeys the account may hold; the write refuses the one past it. */
  maxPasskeys: number;
  challenge: SpentChallenge;
  /** Spent challenges whose expiry is before this instant are purged first. */
  purgeSpentBefore: string;
}

export interface PasskeySignInWrite {
  id: string;
  /** The account the service read and will mint the session for; the write refuses unless it is unchanged. */
  email: string;
  expectedSessionVersion: number;
  expectedRole: StoredAccount["role"];
  signCount: number;
  backupState: boolean;
  usedAt: string;
  challenge: SpentChallenge;
  /** Spent challenges whose expiry is before this instant are purged first. */
  purgeSpentBefore: string;
}

export interface PasskeyRemovalWrite {
  email: string;
  id: string;
  /** The caller's session version; nothing is written unless the account still has it. */
  expectedSessionVersion: number;
  /** The session version the account moves to, decided by the service. */
  nextSessionVersion: number;
  updatedAt: string;
}

export type PasskeyRegistrationConflictReason =
  | "account_missing"
  | "session_changed"
  | "challenge_spent"
  | "passkey_limit"
  | "user_handle_changed"
  | "credential_registered";
export type PasskeySignInConflictReason =
  "account_changed" | "challenge_spent" | "counter_not_increased" | "credential_missing";
export type PasskeyRemovalConflictReason = "session_changed" | "credential_missing";

/** A registration the store refused on its own invariants. Nothing was written. */
export class PasskeyRegistrationConflict extends Error {
  constructor(readonly reason: PasskeyRegistrationConflictReason) {
    super(`passkey registration refused: ${reason}`);
    this.name = "PasskeyRegistrationConflict";
  }
}

/** A sign-in the store refused on its own invariants. Nothing was written. */
export class PasskeySignInConflict extends Error {
  constructor(readonly reason: PasskeySignInConflictReason) {
    super(`passkey sign-in refused: ${reason}`);
    this.name = "PasskeySignInConflict";
  }
}

/** A removal the store refused on its own invariants. Nothing was written. */
export class PasskeyRemovalConflict extends Error {
  constructor(readonly reason: PasskeyRemovalConflictReason) {
    super(`passkey removal refused: ${reason}`);
    this.name = "PasskeyRemovalConflict";
  }
}

export interface PasskeyStore {
  /** The account's passkeys, oldest first. */
  listPasskeys(email: string): Promise<StoredPasskey[]>;
  /** Passkey count per account email; accounts with none are absent. */
  countPasskeys(): Promise<Map<string, number>>;
  /** The account's user handle, or null before its first passkey. */
  getPasskeyUserHandle(email: string): Promise<string | null>;
  /** One credential by its WebAuthn credential ID, with its owner's user handle, or null. */
  findPasskey(credentialId: string): Promise<PasskeyMatch | null>;
  /**
   * Check the account and its session version, purge old spent rows, spend the challenge, check
   * the limit, bind the user handle if the account has none, insert the credential: one transaction.
   */
  insertPasskey(write: PasskeyRegistrationWrite): Promise<void>;
  /**
   * Check the account is present, enabled and at the role and session version the caller read, purge
   * old spent rows, spend the challenge, advance counter, backup state and last use while the counter
   * increases: one transaction.
   */
  recordPasskeySignIn(write: PasskeySignInWrite): Promise<void>;
  /** Rename one passkey of the account; false when it has none with that id. */
  renamePasskey(email: string, id: string, name: string): Promise<boolean>;
  /** Move the account to the next session version while it has the caller's, then remove the passkey: one transaction. */
  deletePasskey(write: PasskeyRemovalWrite): Promise<void>;
}

/** A guarded account write that would have left no enabled admin. Nothing was written. */
export class LastAdminError extends Error {
  constructor() {
    super("The write would leave no enabled admin");
    this.name = "LastAdminError";
  }
}

/**
 * One local email/password account on the server store.
 * `passwordHash` is the scrypt encoding from src/lib/password-hash.ts, never the password; for an account
 * a launch created it is `launch-identity$<issuer>$<subject>` instead, each part base64url, which no password
 * matches (provisionLaunchAccount in src/lib/local-accounts.ts).
 * `totpPending` is an enrolment that has not been confirmed; login ignores it.
 */
export interface StoredAccount {
  email: string;
  passwordHash: string;
  role: "admin" | "user";
  totpSecret: string | null;
  totpPending: string | null;
  disabled: boolean;
  /**
   * Copied into each session token at login. Disabling, a role change, a password change and a
   * passkey removal increment it, which ends every session minted before the change at its next
   * request.
   */
  sessionVersion: number;
  createdAt: string;
  updatedAt: string;
}

/** Storage config returned by /api/storage/config */
export interface StorageConfigResponse {
  provider: StorageProviderType;
  serverMode: boolean;
}

/** Event dispatched on storage mutations */
export interface StorageChangeDetail {
  collection: StorageCollection;
  data: unknown;
}

/**
 * What a set version did: the first four as the install screen applied them, `choose` for the engines an administrator
 * chose and `begin` for the list a new store begins with. A row holding any other value is refused by name when read.
 */
export const PROVIDER_SET_ACTIONS = ["install", "upgrade", "remove", "revert", "choose", "begin"] as const;
export type ProviderSetAction = (typeof PROVIDER_SET_ACTIONS)[number];

/**
 * A replica's state: `serving` or `install-failed` while it runs, `stopped` once its shutdown hook marked the row. A row
 * holding any other value is refused by name when read.
 */
export const REPLICA_STATES = ["serving", "install-failed", "stopped"] as const;
export type ReplicaState = (typeof REPLICA_STATES)[number];

/** One row of `provider_set_versions` without its document, for the history. Times are ISO-8601 text. */
export interface ProviderSetVersionSummary {
  /** 1 for the first set; each apply and each save writes the version above the highest. */
  version: number;
  /** The lowercase hex sha256 of the document's canonical form (`providerSetDigest`), as the writer stated it. */
  digest: string;
  /** The username of the admin who applied the plan or saved the choice. */
  author: string;
  action: ProviderSetAction;
  /** What the action was about: the package name and version, or how many engines are in use. */
  subject: string;
  createdAt: string;
}

/**
 * One row of `provider_set_versions`. `document` is the `libredb.provider-set/1` or `/2` text as written, byte for byte,
 * which the store never reads: `readStoredSet` (src/lib/provider-install/stored-set.ts) reads it strictly.
 */
export interface ProviderSetVersion extends ProviderSetVersionSummary {
  document: string;
}

/**
 * A row of `provider_set_versions` that was read and that this version of Studio does not understand: its action or its
 * number. The store answered, so reading it again changes nothing. `version` is the number the row has.
 */
export class ProviderSetRowError extends Error {
  constructor(
    readonly version: number,
    message: string,
  ) {
    super(message);
    this.name = "ProviderSetRowError";
  }
}

/** A server store that lacks a setting of its own: no attempt opens it, a later one no more than the first. */
export class StoreSettingMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreSettingMissingError";
  }
}

/** One row of the history, read by itself: a row that cannot be read names why, and the rows beside it stay. */
export type ProviderSetHistoryRow =
  | { readonly version: number; readonly row: ProviderSetVersion }
  | { readonly version: number; readonly unreadable: string };

/** The save of one document without a plan: the version above `baseVersion`, 0 for a store that holds none. */
export interface ProviderSetSave {
  readonly baseVersion: number;
  readonly document: string;
  readonly digest: string;
  /** The username of the admin who saved. */
  readonly author: string;
  readonly action: ProviderSetAction;
  readonly subject: string;
  /** The version's time. */
  readonly now: string;
}

/** One row of `provider_set_plans`: a candidate set and the report of its trial, until applied or purged. */
export interface StoredProviderPlan {
  /** Random, from the caller. */
  id: string;
  /** The version the plan was made against, 0 when the store held no set. */
  baseVersion: number;
  document: string;
  digest: string;
  action: ProviderSetAction;
  subject: string;
  /** The trial's report, JSON text the store never reads. */
  report: string;
  /** The username of the admin who made the plan; the applier may be another admin. */
  author: string;
  createdAt: string;
  expiresAt: string;
}

/** The apply of one stored plan: `author` is the applier's username, `now` the instant expiry is judged at. */
export interface ProviderPlanApply {
  id: string;
  author: string;
  now: string;
}

/** One row of `provider_replicas`: what one server process runs, as it last reported. */
export interface StoredReplica {
  /** The host name the process runs on. */
  replica: string;
  /** Both null while the replica runs no installed set. */
  runningVersion: number | null;
  runningDigest: string | null;
  state: ReplicaState;
  /**
   * Text the store never reads: a failed install as JSON, the digest that failed, each refusal's rule and sentence and
   * `serving: "bundled"` (src/lib/provider-install/replica-report.ts).
   */
  detail: string | null;
  bootedAt: string;
  seenAt: string;
}

/**
 * One stored connection as the removal warning names it: the owner of its `connections` row and its three readable
 * fields, each null when the record does not hold it as text. No other field is read, so no secret is touched.
 */
export interface StoredConnectionEngine {
  owner: string;
  id: string | null;
  name: string | null;
  type: string | null;
}

/** A `connections` row whose list cannot be read: its text does not parse as JSON, or parses as no list. */
export interface UnreadableConnections {
  owner: string;
  reason: "not-json" | "not-a-list";
}

export interface StoredConnectionEngines {
  connections: StoredConnectionEngine[];
  unreadable: UnreadableConnections[];
}

export type ProviderSetConflictReason = "plan-missing" | "plan-expired" | "base-moved";

/** An apply or a save the store refused on its own invariants. Nothing was written and the plan, if any, is kept. */
export class ProviderSetConflict extends Error {
  constructor(readonly reason: ProviderSetConflictReason) {
    super(`provider set apply refused: ${reason}`);
    this.name = "ProviderSetConflict";
  }
}

/**
 * The deployment's provider set (docs/STORAGE.md, "The provider set tables"): its versions, the plans not yet applied
 * and the replicas' reports. Rows of these tables are written by the admin routes and the boot step only, and carry no
 * credential, so the credential decorator forwards every method unchanged.
 */
export interface ProviderSetStore {
  /** The highest version, or null when the store holds no set. */
  readDesiredProviderSet(): Promise<ProviderSetVersion | null>;
  /** Every version, newest first, without its document. */
  listProviderSetVersions(): Promise<ProviderSetVersionSummary[]>;
  /** One version with its document, or null. */
  readProviderSetVersion(version: number): Promise<ProviderSetVersion | null>;
  /**
   * In one transaction: delete the plans whose expiry is before `purgeExpiredBefore`, then insert `plan`. An id the
   * store already holds fails the insert, and nothing is written.
   */
  writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string): Promise<void>;
  /** One plan as stored, expired or not, or null. */
  readProviderPlan(id: string): Promise<StoredProviderPlan | null>;
  /**
   * The compare and set, in one transaction holding the plan row and then the versions table: no plan is
   * `ProviderSetConflict("plan-missing")`, an expiry at or before `now` is `"plan-expired"`, and a highest version
   * other than the plan's base is `"base-moved"`; otherwise the version above the base is inserted with the plan's
   * document, digest, action and subject, the applier as author and `now` as its time, and the plan is deleted.
   */
  applyProviderPlan(apply: ProviderPlanApply): Promise<ProviderSetVersion>;
  /**
   * The same compare and set without a plan, in one transaction that takes the write lock before it reads the highest
   * version: one other than `baseVersion` is `ProviderSetConflict("base-moved")`, otherwise the version above it is
   * inserted. Of two saves at once from one version the second reads what the first wrote.
   */
  saveProviderSet(save: ProviderSetSave): Promise<ProviderSetVersion>;
  /** The newest `limit` rows with their documents, newest first, each read by itself. */
  readProviderSetHistory(limit: number): Promise<ProviderSetHistoryRow[]>;
  /** Insert the replica's row, or replace every column of it. */
  reportReplica(row: StoredReplica): Promise<void>;
  /** Every replica row, ordered by replica. */
  listReplicas(): Promise<StoredReplica[]>;
  /** Delete the replica rows last seen before `seenBefore`; resolves to how many. */
  pruneReplicas(seenBefore: string): Promise<number>;
  /** Every stored connection's owner, id, name and type, read without opening anything, and the rows that do not read. */
  listConnectionEngines(): Promise<StoredConnectionEngines>;
}

/**
 * The highest version Studio writes: the last number of PostgreSQL's INTEGER, and the same on every store, so all follow
 * one rule.
 */
export const HIGHEST_SETTINGS_VERSION = 2_147_483_647;

/** One version of the deployment's settings: the document's text and Studio's signature over exactly that text. */
export interface SettingsVersionRow {
  readonly version: number;
  readonly document: string;
  readonly signature: string;
}

/** What the two settings tables hold. */
export interface StoredSettings {
  /** The highest version; null when there is none. */
  readonly newest: SettingsVersionRow | null;
  /** Every row of `settings_secrets`, by name, whether a version stands beside it or not. */
  readonly sealed: Readonly<Record<string, string>>;
}

export interface SettingsWrite {
  /** The version the change was made on, 0 for a store that holds none. The save writes the one after it. */
  readonly base: number;
  readonly document: string;
  readonly signature: string;
  /** The sealed values to insert or replace, by name. */
  readonly seal: Readonly<Record<string, string>>;
  /**
   * The names whose sealed value goes, or `allBut` for every row but the ones it names, which reaches those too that
   * `readNewestSettings` hands over none of. A sealed name that goes ends removed.
   */
  readonly remove: readonly string[] | { readonly allBut: readonly string[] };
}

/** A save on a base that is not the highest version, which is `version`. Nothing was written. */
export class SettingsConflict extends Error {
  constructor(readonly version: number) {
    super(`settings save refused: the store is at version ${version}`);
    this.name = "SettingsConflict";
  }
}

/**
 * The deployment's settings (docs/STORAGE.md, "The settings tables"). The store judges no document and no signature: it
 * hands back the text it was given. Versions start at 1, and a row at 0 or below, which Studio never writes, is not
 * read. A sealed value is sealed by the caller, so the credential decorator forwards every method unchanged. No sealed
 * row goes by itself: `readNewestSettings` shows all of them, and a save says which ones go.
 *
 * On PostgreSQL each read rejects when its statement has no answer after 2 seconds. Getting a connection, a new one or a
 * free one, comes before that and has no limit. A `limit` or a `version` that is no whole number from 1 to
 * `HIGHEST_SETTINGS_VERSION` is a RangeError, and nothing is sent.
 */
export interface SettingsStore {
  /** The highest version and every sealed value, in one statement that returns one row. */
  readNewestSettings(): Promise<StoredSettings>;
  /** The newest `limit` versions, newest first. */
  listSettingsVersions(limit: number): Promise<SettingsVersionRow[]>;
  /** Null when the store does not hold it. */
  readSettingsVersion(version: number): Promise<SettingsVersionRow | null>;
  /**
   * In one transaction: `SettingsConflict` when the highest version is not `base`; otherwise the version after it, the
   * sealed values and the removals. A base at `HIGHEST_SETTINGS_VERSION` is a RangeError, and nothing is sent.
   */
  saveSettings(write: SettingsWrite): Promise<void>;
  /** Whether the role the store signs in with, or the one it acts as, is a superuser; null where a store has no roles. */
  storeRoleIsSuperuser(): Promise<boolean | null>;
}

/**
 * What in a user's token names an earlier key: its subject, its email marked verified, its email with no marker, its
 * email marked unverified, or its username. A row holding any other value is refused by name when read.
 */
export const OWNER_CLAIM_EVIDENCE = ["subject", "verified-email", "email", "unverified-email", "username"] as const;
export type OwnerClaimEvidence = (typeof OWNER_CLAIM_EVIDENCE)[number];

/**
 * `pending` waits for a decision; `blocked` waits too, after a move that found a credential it could not seal again;
 * `moved` and `refused` are decided. A row holding any other value is refused by name when read.
 */
export const OWNER_CLAIM_STATES = ["pending", "blocked", "moved", "refused"] as const;
export type OwnerClaimState = (typeof OWNER_CLAIM_STATES)[number];

/** One sign-in's statement that rows filed under an earlier key may be its user's. Times are ISO-8601 text. */
export interface OwnerClaimOffer {
  /** The `user_id` the rows are filed under: an email, a username or a bare subject, never a subject's own key. */
  legacyKey: string;
  issuer: string;
  /** The provider's subject, without the `sub:` prefix of its key. */
  subject: string;
  displayName: string;
  evidence: OwnerClaimEvidence;
  offeredAt: string;
}

/** One row of `storage_owner_claims`, at most one per earlier key and subject. */
export interface StoredOwnerClaim extends OwnerClaimOffer {
  state: OwnerClaimState;
  /** Why the rows did not move, naming connection ids and field paths and never a value; null unless `blocked`. */
  blockedReason: string | null;
  /** Null until the claim is decided. */
  decidedAt: string | null;
  /** The administrator who decided; null until then, and for a decision no administrator made. */
  decidedBy: string | null;
}

/** One owner that has `user_storage` rows, a subject's key or an earlier one. */
export interface StoredOwnerKey {
  key: string;
  collections: string[];
  /** The time of the newest write among its rows. */
  updatedAt: string;
}

export interface OwnerRowsMove {
  legacyKey: string;
  subject: string;
  decidedAt: string;
  /** The administrator who approved the move, or null for one made at sign-in. */
  decidedBy: string | null;
  /** Refuse the move as `contested` when any other subject ever offered for the key, whatever became of that claim. */
  onlyUncontested: boolean;
  /** Leave out the credentials a read would omit, instead of blocking on them: an administrator's explicit choice. */
  omitUnreadable: boolean;
}

export interface OwnerRowsMoveResult {
  claim: StoredOwnerClaim;
  /** Each value left out, as `<connection id> <field path> (<reason>)`; empty unless `omitUnreadable` left any. */
  omitted: string[];
}

export interface OwnerClaimRefusal {
  legacyKey: string;
  subject: string;
  decidedAt: string;
  decidedBy: string;
}

/** A `connections` row sealed again for its new owner, or why it cannot be (`StoredOwnerClaim.blockedReason`). */
export type ResealedOwnerConnections = { kind: "resealed"; data: string } | { kind: "blocked"; reason: string };
export type OwnerConnectionsReseal = (stored: string) => ResealedOwnerConnections;

/**
 * `claim-missing`: no such claim. `claim-settled`: it is moved or refused already. `claim-open`: a claim on the key
 * waits for a decision, so its rows are not deleted. `subject-bound`: the subject already received another key.
 * `contested`: another subject offered for the key. `key-empty`: the earlier key has no rows. `subject-has-rows`: the
 * subject has rows of its own, which a move would have to merge.
 */
export type OwnerClaimConflictReason =
  "claim-missing" | "claim-settled" | "claim-open" | "subject-bound" | "contested" | "key-empty" | "subject-has-rows";

/** An owner claim write the store refused on its own invariants. Nothing was written. */
export class OwnerClaimConflict extends Error {
  constructor(readonly reason: OwnerClaimConflictReason) {
    super(`owner claim refused: ${reason}`);
    this.name = "OwnerClaimConflict";
  }
}

/**
 * Which subject the rows filed under an earlier key belong to (docs/STORAGE.md, "The owner claims table"). Every write
 * holds the claims against every other claim write, so decisions on one key or one subject are made one at a time. The
 * rows carry no credential, so the credential decorator forwards every method unchanged; the move itself is
 * `SealedStorageProvider.moveOwnerRows`.
 */
export interface OwnerClaimStore {
  /** Every owner that has rows, ordered by key, each with its collections in order. */
  listOwnerKeys(): Promise<StoredOwnerKey[]>;
  /** Whether `owner`, a subject's key or an earlier one, has any row. */
  hasOwnerRows(owner: string): Promise<boolean>;
  /**
   * In one transaction, for each offer whose earlier key has rows and whose subject has none of its own: insert a
   * `pending` claim, or a `refused` one when the key already moved to another subject, or refresh the issuer, display
   * name, evidence and time of the claim the subject already has while it is undecided. Any other offer, and one on a
   * decided claim, changes nothing.
   * Throws, and records none of them, when an offer names a subject's own key.
   */
  recordOwnerClaims(offers: readonly OwnerClaimOffer[]): Promise<void>;
  /** Every claim, ordered by earlier key, then offer time, then subject. */
  listOwnerClaims(): Promise<StoredOwnerClaim[]>;
  /** The claims of one subject, in the same order. */
  readOwnerClaims(subject: string): Promise<StoredOwnerClaim[]>;
  /** Decide an undecided claim as `refused`; otherwise `OwnerClaimConflict` `claim-missing` or `claim-settled`. */
  refuseOwnerClaim(refusal: OwnerClaimRefusal): Promise<StoredOwnerClaim>;
  /**
   * Delete every row of an earlier key and resolve to how many; `OwnerClaimConflict` `claim-open` while a claim on it is
   * undecided. Throws for a subject's own key. The claims stay, as the record of what was decided.
   */
  deleteOwnerRows(legacyKey: string): Promise<number>;
}

/** The `storage_meta` key holding the deployment-wide display masking policy JSON (#2573). */
export const MASKING_POLICY_META_KEY = "masking_policy";

/** The retired per-user `user_storage` collection name consulted once during first-boot migration (#2573). */
export const LEGACY_MASKING_CONFIG_COLLECTION = "masking_config";

/** One legacy per-user `masking_config` row paired with its account role (if the owner is in `accounts`). */
export interface LegacyMaskingConfigRow {
  readonly userId: string;
  readonly data: string;
  /** `true` if `userId` is an admin in `accounts`, `false` if a non-admin in `accounts`, `null` if not in `accounts` (e.g. OIDC). */
  readonly isAdmin: boolean | null;
}

export interface MaskingPolicyInitDecision {
  readonly policy: MaskingConfig;
  readonly adoptedFrom?: string;
  readonly unmergedAdminCount?: number;
  readonly seededFromFile?: string;
}

export type MaskingPolicyInitResult =
  | { readonly outcome: "existing"; readonly policy: MaskingConfig }
  | { readonly outcome: "initialized"; readonly decision: MaskingPolicyInitDecision };

/**
 * Deployment-wide masking policy persistence in `storage_meta` (#2573).
 * No credentials are stored here, so `CredentialEncryptingProvider` forwards every method unchanged.
 */
export interface MaskingPolicyStore {
  /** Read the deployment-wide masking policy, or null if not yet initialized. */
  getMaskingPolicy(): Promise<MaskingConfig | null>;
  /** Save the deployment-wide masking policy. */
  setMaskingPolicy(policy: MaskingConfig): Promise<void>;
  /**
   * Atomically ensure a deployment-wide masking policy exists in `storage_meta`:
   * returns the existing policy when present, or runs `decide` over any legacy `masking_config` rows
   * in `user_storage` and persists the chosen policy in the same transaction.
   */
  initializeMaskingPolicy(
    decide: (legacyRows: readonly LegacyMaskingConfigRow[]) => MaskingPolicyInitDecision,
  ): Promise<MaskingPolicyInitResult>;
}
