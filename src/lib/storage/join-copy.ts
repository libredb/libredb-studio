/**
 * How a browser copy that never held its account's server rows takes them (docs/STORAGE.md, "Moving from local to
 * server storage"): the server's rows are written to the copy, and what the copy holds that the server never took is
 * added to them. Nothing the server holds is changed or left out, so the collections this answers can be pushed whole.
 */
import {
  holdsAccountWorkspace,
  keepUnsavedCollections,
  readJSON,
  readString,
  recordedConnections,
  recordServerRowsHeld,
  unsentCollections,
  writeCollection,
} from "./local-storage";
import type { DatabaseConnection } from "@/lib/types";
import { type ConnectionGroup, STORAGE_COLLECTIONS, type StorageCollection, type StorageData } from "./types";

type Rows = Readonly<Partial<StorageData>>;

/**
 * One collection's rule: the server's value (`stored`, undefined when it holds none) with what the copy adds, or
 * `stored` itself when the copy adds nothing.
 */
type Join = (stored: unknown, held: unknown, rows: Rows) => unknown;

/** `stored` followed by the entries of `held` that `isNew` accepts. A value that is not a list is left as it is. */
function append<T>(stored: unknown, held: unknown, isNew: (entry: T, listed: readonly T[]) => boolean): unknown {
  const listed = stored ?? [];
  if (!Array.isArray(listed) || !Array.isArray(held)) return stored;
  const added = (held as T[]).filter((entry) => isNew(entry, listed as T[]));
  return added.length === 0 ? stored : [...listed, ...added];
}

const isUnlisted = (entry: { id: string }, listed: readonly { id: string }[]) =>
  listed.every(({ id }) => id !== entry.id);

/** Records by id: the server's record stays when both hold one. */
const byId: Join = (stored, held) => append(stored, held, isUnlisted);

/** Plain names: each once, the server's order first. */
const byName: Join = (stored, held) => append<string>(stored, held, (name, listed) => !listed.includes(name));

/** One value, not a list to add to: the server's, when it holds one. */
const oneValue: Join = (stored, held) => stored ?? held;

const JOINS: Readonly<Record<StorageCollection, Join>> = {
  // A copy of a seed the account dismissed is not brought back by a browser that still listed it.
  connections: (stored, held, { dismissed_seeds: dismissed }) =>
    append<DatabaseConnection>(
      stored,
      held,
      (connection, listed) =>
        isUnlisted(connection, listed) && !(dismissed ?? []).some((seedId) => seedId === connection.seedId),
    ),
  // Newest first, as the editor writes it and cuts it.
  history: (stored, held) => {
    const joined = byId(stored, held, {});
    if (joined === stored) return stored;
    return (joined as { executedAt: string }[]).sort((a, b) => Date.parse(b.executedAt) - Date.parse(a.executedAt));
  },
  saved_queries: byId,
  // Oldest first: a save appends the new snapshot and cuts from the front.
  schema_snapshots: (stored, held) => {
    const joined = byId(stored, held, {});
    if (joined === stored) return stored;
    return (joined as { createdAt: string }[]).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  },
  saved_charts: byId,
  active_connection_id: oneValue,
  audit_log: byId,
  masking_config: oneValue,
  threshold_config: oneValue,
  // A dismissed seed hides the account's copy of it, so a seed the account holds a copy of is not dismissed.
  dismissed_seeds: (stored, held, { connections }) =>
    append<string>(
      stored,
      held,
      (seedId, listed) => !listed.includes(seedId) && !(connections ?? []).some((copy) => copy.seedId === seedId),
    ),
  favorite_connections: byName,
  connection_order: byName,
  // A connection is in at most one group, and the one the server files it in stays.
  connection_groups: (stored, held) => {
    const joined = byId(stored, held, {});
    if (joined === stored) return stored;
    const listed = (stored ?? []) as ConnectionGroup[];
    const filed = new Set(listed.flatMap(({ connectionIds }) => connectionIds));
    for (const group of (joined as ConnectionGroup[]).slice(listed.length)) {
      group.connectionIds = group.connectionIds.filter((connectionId) => !filed.has(connectionId));
    }
    return joined;
  },
};

/**
 * Writes the server's `rows` to the copy, joined with the collections it holds unsent, records those that now hold
 * more than the server as unsaved, and marks the copy as one that has held the server's rows. Answers whether the copy
 * was still this tab's to the end; a throw of the browser's own (a full `localStorage`) leaves it unmarked, and the
 * same rows can be joined again.
 */
export function joinServerRows(rows: Rows): boolean {
  const unsent = new Set<string>(unsentCollections());
  const recorded = recordedConnections();
  if (recorded !== null) unsent.add("connections");
  const added: StorageCollection[] = [];
  for (const collection of STORAGE_COLLECTIONS) {
    if (!holdsAccountWorkspace()) return false;
    const stored = rows[collection];
    // A collection the server lacks and this copy did not change stays as it is.
    if (!unsent.has(collection)) {
      if (stored !== undefined) writeCollection(collection, stored);
      continue;
    }
    const held =
      collection === "active_connection_id"
        ? readString(collection)
        : collection === "connections" && recorded !== null
          ? recorded
          : readJSON<unknown>(collection);
    const joined = held === null ? stored : JOINS[collection](stored, held, rows);
    writeCollection(collection, joined);
    if (joined !== stored) added.push(collection);
  }
  if (!holdsAccountWorkspace()) return false;
  keepUnsavedCollections(added);
  recordServerRowsHeld();
  return true;
}

/**
 * The server's connection list with the browser's version of each `recorded` connection (`recordedConnections`): in the
 * place of the server's with that id, and at the end where the server holds none. So a list sent with them leaves out
 * nothing another computer saved.
 */
export function withRecordedConnections(stored: unknown, recorded: readonly unknown[]): unknown[] {
  const idOf = (connection: unknown) => (connection as { id?: unknown } | null)?.id;
  const left = [...recorded];
  const listed = (Array.isArray(stored) ? (stored as unknown[]) : []).map((connection) => {
    const id = idOf(connection);
    const at = id === undefined ? -1 : left.findIndex((own) => idOf(own) === id);
    return at === -1 ? connection : left.splice(at, 1)[0];
  });
  return [...listed, ...left];
}
