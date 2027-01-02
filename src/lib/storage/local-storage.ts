/**
 * Pure localStorage CRUD operations.
 * All reads/writes go through these functions.
 * No event dispatching — that's the facade's responsibility.
 */

import { heldWorkspaceOwner, holdWorkspaceOwner } from "@/lib/config/base-path";
import { USER_MASKING_TOGGLE_KEY } from "@/lib/data-masking";
import { logger } from "@/lib/logger";
import { STORAGE_COLLECTIONS } from "./types";

const KEY_PREFIX = "libredb_";

/** Map collection names to localStorage keys */
const COLLECTION_KEYS: Record<string, string> = {
  connections: `${KEY_PREFIX}connections`,
  history: `${KEY_PREFIX}history`,
  saved_queries: `${KEY_PREFIX}saved_queries`,
  schema_snapshots: `${KEY_PREFIX}schema_snapshots`,
  saved_charts: `${KEY_PREFIX}saved_charts`,
  active_connection_id: `${KEY_PREFIX}active_connection_id`,
  audit_log: `${KEY_PREFIX}audit_log`,
  threshold_config: `${KEY_PREFIX}threshold_config`,
};

function isClient(): boolean {
  return typeof window !== "undefined";
}

export function getKey(collection: string): string {
  return COLLECTION_KEYS[collection] || `${KEY_PREFIX}${collection}`;
}

/**
 * Read raw JSON from localStorage.
 * Returns null if not found or parse fails.
 */
export function readJSON<T>(collection: string): T | null {
  if (!isClient()) return null;
  try {
    const key = getKey(collection);
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  } catch {
    logger.warn("Failed to parse JSON from localStorage", { key: getKey(collection) });
    return null;
  }
}

/**
 * Read raw string from localStorage.
 */
export function readString(collection: string): string | null {
  if (!isClient()) return null;
  return localStorage.getItem(getKey(collection));
}

/**
 * Write JSON to localStorage.
 * Returns true on success, false on failure (e.g. QuotaExceededError, or a copy this tab no
 * longer holds: `holdsAccountWorkspace`).
 */
export function writeJSON(collection: string, data: unknown): boolean {
  if (!isClient() || !holdsAccountWorkspace()) return false;
  try {
    localStorage.setItem(getKey(collection), JSON.stringify(data));
    return true;
  } catch (error) {
    logger.warn("Failed to write to localStorage", {
      key: getKey(collection),
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * Write raw string to localStorage.
 * Returns true on success, false on failure (e.g. QuotaExceededError, or a copy this tab no
 * longer holds: `holdsAccountWorkspace`).
 */
export function writeString(collection: string, value: string): boolean {
  if (!isClient() || !holdsAccountWorkspace()) return false;
  try {
    localStorage.setItem(getKey(collection), value);
    return true;
  } catch (error) {
    logger.warn("Failed to write to localStorage", {
      key: getKey(collection),
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * Remove a key from localStorage.
 */
export function remove(collection: string): void {
  if (!isClient() || !holdsAccountWorkspace()) return;
  localStorage.removeItem(getKey(collection));
}

/**
 * The key the editor tabs (the SQL text included) of a page without a connection live under, and
 * the beginning of the key of one connection's. Not a collection: the tab manager reads and writes
 * it straight, and it is never synced to the server. The one place the spelling lives, so
 * `use-tab-manager` and the deletion that has to clear it cannot drift apart (#1448).
 */
const WORKSPACE_TABS_KEY_PREFIX = `${KEY_PREFIX}workspace_tabs_v1`;

/** The collection one server-level connection's active database is stored under (#1530). */
export function activeCatalogKey(connectionId: string): string {
  return `active_catalog:${connectionId}`;
}

/**
 * Which conversation with the agent is open on one database, and, in `sessionStorage`, the question that is not sent
 * yet (`components/agent/conversation-memory.ts`, the one reader and writer of both).
 */
export const AGENT_CONVERSATION_KEY_PREFIX = `${KEY_PREFIX}agent_conversation:`;
export const AGENT_DRAFT_KEY_PREFIX = `${KEY_PREFIX}agent_draft:`;
export const AGENT_PERMISSION_KEY_PREFIX = `${KEY_PREFIX}agent_permission:`;
/** Which schemas or databases the questions on one database are limited to. */
export const AGENT_CONTAINERS_KEY_PREFIX = `${KEY_PREFIX}agent_containers:`;

/**
 * Set while the agent's panel is hidden beside the editor (`components/agent/use-agent-side.ts`). It is how this browser
 * shows Studio, as the theme is, and says nothing about an account, so a sign-out leaves it.
 */
export const AGENT_HIDDEN_KEY = `${KEY_PREFIX}agent_hidden`;

/** The account's keys that are not collections, most of them one per connection, swept by prefix on sign-out. */
const ACCOUNT_KEY_PREFIXES: readonly string[] = [
  WORKSPACE_TABS_KEY_PREFIX,
  getKey(activeCatalogKey("")),
  AGENT_CONVERSATION_KEY_PREFIX,
  AGENT_PERMISSION_KEY_PREFIX,
  AGENT_CONTAINERS_KEY_PREFIX,
];

/** Removes every key of `store` that begins with one of `prefixes`. */
function removeByPrefix(store: Storage, prefixes: readonly string[]): void {
  // Collected first: removing while walking by index would skip the key after each removal.
  const found: string[] = [];
  for (let index = 0; index < store.length; index++) {
    const key = store.key(index);
    if (key !== null && prefixes.some((prefix) => key.startsWith(prefix))) found.push(key);
  }
  for (const key of found) store.removeItem(key);
}

/** The key of a connection's editor tabs or, for null, of those of a page with no connection open. */
export function workspaceTabsKey(connectionId: string | null): string {
  return connectionId === null ? WORKSPACE_TABS_KEY_PREFIX : `${WORKSPACE_TABS_KEY_PREFIX}:${connectionId}`;
}

/** Drop a connection's saved editor tabs; the connection they belonged to is gone. */
export function removeWorkspaceTabs(connectionId: string): void {
  if (!isClient() || !holdsAccountWorkspace()) return;
  localStorage.removeItem(workspaceTabsKey(connectionId));
}

/**
 * The signed-in account the browser copy belongs to: its username, or the identity provider's subject at its issuer
 * where the session has one (src/lib/session-principal.ts). Written in server storage mode only, by
 * `claimAccountWorkspace` and `resetAccountWorkspace` (from `WorkspaceOwnerGate`, `useStorageSync`
 * and the sign-out), which compare it with the signed-in account before the copy is used.
 */
export const WORKSPACE_OWNER_KEY = `${KEY_PREFIX}workspace_owner`;

/**
 * Set once nothing of this browser's copy is local-mode data any more: by the first pull (`recordServerRowsHeld`),
 * and by `resetAccountWorkspace` when the copy is cleared.
 */
export const SERVER_MIGRATED_KEY = `${KEY_PREFIX}server_migrated`;

/**
 * Names the account whose server rows this copy has held, set by its first pull (`joinServerRows`). Until it names the
 * copy's owner, nothing of the copy is pushed: a collection is sent whole, so it would replace rows never read here.
 */
const SERVER_ROWS_HELD_KEY = `${KEY_PREFIX}server_rows_held`;

/** Record that the copy has held its owner's server rows, and that none of it is local-mode data any more. */
export function recordServerRowsHeld(): void {
  const owner = localStorage.getItem(WORKSPACE_OWNER_KEY);
  if (owner === null || !holdsAccountWorkspace()) return;
  localStorage.setItem(SERVER_MIGRATED_KEY, new Date().toISOString());
  // Last: when a write throws, the copy still counts as one that has not held them, and is joined again.
  localStorage.setItem(SERVER_ROWS_HELD_KEY, owner);
}

/** Whether the copy has held its owner's server rows, so a collection of it may be pushed. */
export function holdsServerRows(): boolean {
  const owner = localStorage.getItem(WORKSPACE_OWNER_KEY);
  return owner !== null && localStorage.getItem(SERVER_ROWS_HELD_KEY) === owner;
}

/** Unsaved object-source edits (`components/object-source/source-drafts.ts`). */
export const SOURCE_DRAFTS_KEY = `${KEY_PREFIX}source_drafts_v1`;

/** The last run of the agent conversation an earlier Studio left in this browser. Nothing writes it now; it is cleared. */
export const AGENT_THREAD_KEY = `${KEY_PREFIX}agent_thread`;

/**
 * The last run this tab itself asked, in `sessionStorage`. It belongs to `AGENT_THREAD_KEY` and is cleared with it.
 */
export const AGENT_ASKED_KEY = `${KEY_PREFIX}agent_asked`;

/**
 * Forget it, on a sign-out that keeps the copy: in local mode the next person on this browser works on the same copy,
 * and the run is the account's that signed out.
 */
export function forgetAgentThread(): void {
  localStorage.removeItem(AGENT_THREAD_KEY);
  window.sessionStorage.removeItem(AGENT_ASKED_KEY);
}

/** Forget which conversations were open, what the agent may do and is asked about, and what was typed and not sent, on the same sign-out and for its reason. */
export function forgetAgentConversations(): void {
  removeByPrefix(localStorage, [
    AGENT_CONVERSATION_KEY_PREFIX,
    AGENT_PERMISSION_KEY_PREFIX,
    AGENT_CONTAINERS_KEY_PREFIX,
  ]);
  removeByPrefix(window.sessionStorage, [AGENT_DRAFT_KEY_PREFIX]);
}

/**
 * What the server has not taken (`useStorageSync`): a push of it was refused with no retry, a sign-out could not send
 * it, or it changed while the copy was held. It stays in the copy, and the account's next load on this browser sends it.
 *
 * The record is a list of collection names. Of the connections it says more, in entries beside the name: a list that is
 * unsent as a whole has the entry `connections:`, and each connection the server could not store from a list it took has
 * `connections:<id>`. The name `connections` stands beside either, since it is all an earlier version reads. A record
 * with the name alone was written by such a version, for a list it could never send.
 */
export const UNSAVED_COLLECTIONS_KEY = `${KEY_PREFIX}unsaved_collections`;

const CONNECTIONS = "connections";
/** The entry of a connection recorded by itself, before its id. With no id behind it, the whole list is unsent. */
const CONNECTION_ENTRY = `${CONNECTIONS}:`;

/** The record as read. */
interface UnsavedRecord {
  /** The collections that are unsent as a whole. */
  collections: string[];
  /**
   * The ids of the connections recorded each by itself, `every` for a record an earlier version wrote, and null for
   * none, as when the whole list is unsent.
   */
  connections: readonly string[] | "every" | null;
}

function readUnsaved(): UnsavedRecord {
  const raw = localStorage.getItem(UNSAVED_COLLECTIONS_KEY);
  if (raw === null) return { collections: [], connections: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) {
    logger.warn("Dropped a record of unsaved collections that is not a list", { key: UNSAVED_COLLECTIONS_KEY });
    return { collections: [], connections: null };
  }
  const entries = parsed.filter((entry): entry is string => typeof entry === "string");
  const known: readonly string[] = STORAGE_COLLECTIONS;
  const collections = entries.filter((name) => known.includes(name));
  if (!collections.includes(CONNECTIONS) || entries.includes(CONNECTION_ENTRY)) {
    return { collections, connections: null };
  }
  const ids = entries
    .filter((entry) => entry.startsWith(CONNECTION_ENTRY))
    .map((entry) => entry.slice(CONNECTION_ENTRY.length));
  return {
    collections: collections.filter((name) => name !== CONNECTIONS),
    connections: ids.length === 0 ? "every" : ids,
  };
}

/** Writes the record in one step, while the copy is still this tab's. A list that is unsent whole names no connection. */
function writeUnsaved({ collections, connections }: UnsavedRecord): void {
  if (!holdsAccountWorkspace()) return;
  const entries = [...collections];
  if (collections.includes(CONNECTIONS)) entries.push(CONNECTION_ENTRY);
  else if (connections === "every") entries.push(CONNECTIONS);
  else if (connections !== null && connections.length > 0) {
    entries.push(CONNECTIONS, ...connections.map((id) => `${CONNECTION_ENTRY}${id}`));
  }
  if (entries.length === 0) localStorage.removeItem(UNSAVED_COLLECTIONS_KEY);
  else localStorage.setItem(UNSAVED_COLLECTIONS_KEY, JSON.stringify(entries));
}

/** Record these collections as the only ones the server has not taken, while the copy is still this tab's. */
export function keepUnsavedCollections(collections: readonly string[]): void {
  if (isClient()) writeUnsaved({ collections: [...collections], connections: null });
}

/** Add collections to the record. Every tab of the account shares it, so what another tab recorded stays. */
export function addUnsavedCollections(collections: readonly string[]): void {
  if (!isClient()) return;
  const record = readUnsaved();
  writeUnsaved({ ...record, collections: [...new Set([...record.collections, ...collections])] });
}

/**
 * Take collections the server has taken now out of the record, and leave the others in it. `refusedIds` are the
 * connections it could not store from the list it was sent: in the same write they enter the record, each by itself,
 * unless the whole list is still unsent, as after a change made while it was sent. With the list among `collections`
 * they take the place of the ones recorded there; without it, they are added to them, which another tab may have
 * recorded.
 */
export function removeUnsavedCollections(collections: readonly string[], refusedIds: readonly string[] = []): void {
  if (!isClient()) return;
  const record = readUnsaved();
  const recorded = collections.includes(CONNECTIONS) ? [] : (record.connections ?? []);
  writeUnsaved({
    collections: record.collections.filter((name) => !collections.includes(name)),
    connections: recorded === "every" ? recorded : [...new Set([...recorded, ...refusedIds])],
  });
}

/**
 * The connections of the copy that are recorded each by itself, as the copy holds them, or null when none is: a load
 * reads the server's list first, puts them in and sends it. One that is no longer in the copy is left out, so the
 * answer can be empty.
 */
export function recordedConnections(): unknown[] | null {
  if (!isClient()) return null;
  const { connections } = readUnsaved();
  if (connections === null) return null;
  const listed = readJSON<unknown>(CONNECTIONS);
  if (!Array.isArray(listed)) return [];
  if (connections === "every") return listed;
  return listed.filter((connection) => connections.includes((connection as { id?: string } | null)?.id as string));
}

/** Write a collection as the server answered it: a string as it is, any other value as JSON, null or undefined as no value. */
export function writeCollection(collection: string, data: unknown): void {
  const key = getKey(collection);
  if (data === null || data === undefined) localStorage.removeItem(key);
  else localStorage.setItem(key, typeof data === "string" ? data : JSON.stringify(data));
}

/**
 * The recorded unsaved collections, with them removed from the record: the caller pushes them now. Connections recorded
 * each by itself stay in it, since a load sends them only after it read the server's list.
 * Only names of collections the sync knows come back; a record that is not a list of names (a copy
 * edited by hand) is dropped with a warning rather than failing the sync that reads it.
 */
export function takeUnsavedCollections(): string[] {
  if (!isClient() || !holdsAccountWorkspace()) return [];
  const { collections, connections } = readUnsaved();
  writeUnsaved({ collections: [], connections });
  return collections;
}

/**
 * The collections of the copy the server has not taken: every one present while the copy is local-mode data
 * (`SERVER_MIGRATED_KEY`), and of any other copy the ones recorded as a whole.
 */
export function unsentCollections(): string[] {
  if (!isClient()) return [];
  if (localStorage.getItem(SERVER_MIGRATED_KEY) === null) {
    return STORAGE_COLLECTIONS.filter((collection) => localStorage.getItem(getKey(collection)) !== null);
  }
  return readUnsaved().collections;
}

/**
 * Why the server takes nothing from the copy (docs/STORAGE.md, While saved work waits for a decision): `pending`, the
 * user's earlier rows wait for an administrator; `issuer`, the account comes from another issuer; `moved`, the earlier
 * rows came back and replace the copy at the next load.
 */
export type OwnerRefusalReason = "pending" | "issuer" | "moved";

/**
 * Set to that reason while it holds. Only a sign-out on a page with no sync (the admin pages) reads it: the unsaved
 * collections of such a copy never reach the server, so they are cleared with it rather than kept for the next sign-in.
 */
const OWNER_HOLD_KEY = `${KEY_PREFIX}owner_hold`;

/** Record why the server takes nothing from the copy, or with null that it may, while the copy is still this tab's. */
export function recordOwnerRefusal(reason: OwnerRefusalReason | null): void {
  if (!isClient() || !holdsAccountWorkspace()) return;
  if (reason === null) localStorage.removeItem(OWNER_HOLD_KEY);
  else localStorage.setItem(OWNER_HOLD_KEY, reason);
}

/** Whether the server takes nothing from the copy, so a sign-out has nothing to save. */
export function isServerStorageRefused(): boolean {
  return isClient() && localStorage.getItem(OWNER_HOLD_KEY) !== null;
}

/** One move of a user's earlier rows to the account: the earlier key and when it was decided. */
export interface OwnerMove {
  legacyKey: string;
  decidedAt: string | null;
}

/**
 * The move the copy was pulled after. A copy that does not name the user's move was made without the rows that came
 * back, so they replace it; one that does is sent as any other.
 */
const PULLED_MOVE_KEY = `${KEY_PREFIX}pulled_move`;

const moveRecord = ({ legacyKey, decidedAt }: OwnerMove) => JSON.stringify([legacyKey, decidedAt]);

/** Record that the copy now holds the rows pulled after `move`, while it is still this tab's. */
export function recordPulledMove(move: OwnerMove): void {
  if (!isClient() || !holdsAccountWorkspace()) return;
  localStorage.setItem(PULLED_MOVE_KEY, moveRecord(move));
}

export function isPulledAfter(move: OwnerMove): boolean {
  return isClient() && localStorage.getItem(PULLED_MOVE_KEY) === moveRecord(move);
}

/**
 * Drop the copy's collections and its unsaved ones, local-mode data included, right before the rows that came back are
 * written: a collection the server does not hold is gone too. Editor tabs and drafts stay, since no row replaces them.
 */
export function dropCollections(): void {
  if (!isClient() || !holdsAccountWorkspace()) return;
  localStorage.setItem(SERVER_MIGRATED_KEY, new Date().toISOString());
  localStorage.removeItem(UNSAVED_COLLECTIONS_KEY);
  for (const collection of STORAGE_COLLECTIONS) localStorage.removeItem(getKey(collection));
}

/**
 * The decision times of the refused claims this browser has told its user about, comma separated. Not part of the
 * account's copy: it names nobody, and a sign-out must not make the line show again.
 */
const REFUSALS_SHOWN_KEY = `${KEY_PREFIX}owner_refusals_shown`;

/** Those of `claims` whose refusal this browser has not shown yet, recorded as shown. */
export function takeUnshownRefusals<T extends { decidedAt: string | null }>(claims: readonly T[]): T[] {
  const shown = (localStorage.getItem(REFUSALS_SHOWN_KEY) ?? "").split(",");
  const unshown = claims.filter(({ decidedAt }) => !shown.includes(String(decidedAt)));
  if (unshown.length > 0) {
    localStorage.setItem(REFUSALS_SHOWN_KEY, [...shown, ...unshown.map(({ decidedAt }) => decidedAt)].join(","));
  }
  return unshown;
}

/**
 * Whether this tab may write the browser copy. Before a claim, and so always in local mode, it
 * may. In server storage mode it may only while the copy still belongs to the account this tab
 * claimed it for: once another tab of the browser profile has cleared it or recorded a different
 * owner, this tab writes nothing more and reloads (`WorkspaceOwnerGate`). `storage` is the store
 * the owner key is read from, for a writer that is handed its store.
 */
export function holdsAccountWorkspace(storage: Pick<Storage, "getItem"> = localStorage): boolean {
  const claimed = heldWorkspaceOwner();
  return claimed === null || storage.getItem(WORKSPACE_OWNER_KEY) === claimed;
}

/**
 * Every key that holds the signed-in account's browser copy: the synced collections, the
 * unsynced drafts and hints, and the keys that say whose copy it is and what may be done with it. Per-browser
 * preferences (theme, line numbers, the star prompt counters) are not on it.
 */
const ACCOUNT_KEYS: readonly string[] = [
  ...STORAGE_COLLECTIONS.map(getKey),
  USER_MASKING_TOGGLE_KEY,
  SOURCE_DRAFTS_KEY,
  AGENT_THREAD_KEY,
  UNSAVED_COLLECTIONS_KEY,
  OWNER_HOLD_KEY,
  PULLED_MOVE_KEY,
  SERVER_MIGRATED_KEY,
  SERVER_ROWS_HELD_KEY,
  WORKSPACE_OWNER_KEY,
];

/**
 * Remove the signed-in account's browser copy, editor tabs included, and nothing else. In
 * server storage mode the browser copy belongs to the signed-in account: signing out clears
 * it, and signing in as a different account starts from that account's server data.
 */
export function clearAccountWorkspace(): void {
  if (!isClient()) return;
  for (const key of ACCOUNT_KEYS) localStorage.removeItem(key);
  window.sessionStorage.removeItem(AGENT_ASKED_KEY);
  removeByPrefix(localStorage, ACCOUNT_KEY_PREFIXES);
  removeByPrefix(window.sessionStorage, [AGENT_DRAFT_KEY_PREFIX]);
}

/**
 * Clear the browser copy and mark it as handed to a server account, so `claimAccountWorkspace`
 * never takes what is written to it afterwards for local-mode data. `owner` is the account the
 * emptied copy now belongs to, or null after a sign-out.
 */
export function resetAccountWorkspace(owner: string | null): void {
  if (!isClient()) return;
  clearAccountWorkspace();
  localStorage.setItem(SERVER_MIGRATED_KEY, new Date().toISOString());
  if (owner !== null) localStorage.setItem(WORKSPACE_OWNER_KEY, owner);
}

/**
 * Server storage mode: keep the browser copy only for the account it belongs to, before anything
 * reads it, and hold that account for the requests this tab sends (`holdWorkspaceOwner`). The
 * same owner keeps it. A copy with no owner that was never handed to a server
 * account is local-mode data: it now belongs to the signed-in account and is kept for
 * `useStorageSync` to add to that account alone (docs/STORAGE.md). Anything else is
 * cleared, and the signed-in account starts from its own server data.
 */
export function claimAccountWorkspace(account: string): void {
  if (!isClient()) return;
  // Every request this tab sends from now on names the account it claimed the copy for.
  holdWorkspaceOwner(account);
  const owner = localStorage.getItem(WORKSPACE_OWNER_KEY);
  if (owner === account) return;
  if (owner === null && localStorage.getItem(SERVER_MIGRATED_KEY) === null) {
    localStorage.setItem(WORKSPACE_OWNER_KEY, account);
    return;
  }
  resetAccountWorkspace(account);
}
