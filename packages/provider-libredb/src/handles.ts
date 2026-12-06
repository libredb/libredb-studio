/**
 * The one place this package opens a LibreDB file under its writer lock: a process-wide registry of the handles it
 * holds, one per admitted file, shared by every session of that file.
 *
 * WHY A REGISTRY. `open({ path })` takes an exclusive `<file>.lock` sidecar, and a second open of a file this process
 * already holds throws `LOCKED` rather than answering a second handle. Studio's host opens a session per use, the
 * editor, Test Connection, the operations profile, and each user's own, so a file every one of them opened for itself
 * would lock the second one out. Studio's legacy factory lent the first session's handle to the next
 * (`findOpenSingleWriterProvider`); a provider package is never lent one, so the package keeps the handle itself and
 * counts the sessions holding it.
 *
 * THE RULES, one per kind of open, each the legacy provider's:
 * - an editor open (`acquireWriter`) shares a held writable handle, or opens the file writable, creating it when it is
 *   missing; a file held read-only by the operations profile refuses it with the kernel's `LOCKED` sentence, the trade
 *   the legacy borrow made: the operations profile holds the lock until its session closes;
 * - an operations open (`acquireOperations`) shares any held handle, or opens an existing file through the read-only
 *   adapter under the writer's lock (`libredbLockedReadOnlyFileSystem`), and never creates the file or its lock;
 * - the agent's statement session never comes here: it opens a handle of its own through the read-only adapter, which
 *   takes no lock, so it opens beside the writer (./session.ts).
 *
 * `release` closes the database when the last session holding it closes, which removes the `.lock` sidecar. The
 * registry is keyed by the file Studio admitted, an absolute path, so two sessions of one connection, and two
 * connections naming one file in one spelling, share one handle. The map lives in this module: a second copy of the
 * package in one process would keep its own, and Studio admits one package per engine id, so one copy serves LibreDB.
 */
import { type Database, type Kv, kv, nodeFileSystem, open } from "@libredb/libredb";
import { LibreDBConnectionError } from "./errors";
import { libredbLockedReadOnlyFileSystem } from "./read-only-file";

/** The kernel's `LOCKED` refusal, in the legacy provider's words. */
export const LIBREDB_LOCKED =
  "LibreDB file is already open by another process (exclusive lock). Close the other writer, or wait for its lock to be released.";

/** One held handle: the database, its key-value lens, whether it can write, and how many sessions hold it. */
export interface HeldLibreDBHandle {
  readonly file: string;
  readonly db: Database;
  readonly kv: Kv;
  readonly writable: boolean;
}

interface Holding extends HeldLibreDBHandle {
  holders: number;
}

/** The handles held, by admitted file. */
const HELD = new Map<string, Holding>();

/** Hold `file`'s entry one more time, or open one with `openDatabase` and hold it once. */
function hold(file: string, writable: boolean, openDatabase: () => Database): HeldLibreDBHandle {
  const held = HELD.get(file);
  if (held !== undefined) {
    held.holders += 1;
    return held;
  }
  const db = openDatabase();
  const holding: Holding = { file, db, kv: kv(db), writable, holders: 1 };
  HELD.set(file, holding);
  return holding;
}

/**
 * The editor's handle on `file`: the held writable handle, or a new one, which creates a missing file.
 *
 * @throws {LibreDBConnectionError} With `LIBREDB_LOCKED` when the operations profile holds the file read-only.
 * @throws The kernel's own error when the open fails, for the session to describe.
 */
export function acquireWriter(file: string): HeldLibreDBHandle {
  const held = HELD.get(file);
  if (held !== undefined && !held.writable) throw new LibreDBConnectionError(LIBREDB_LOCKED);
  return hold(file, true, () => open({ path: file }));
}

/**
 * The operations profile's handle on `file`: any held handle, or an existing file opened read-only under the writer's
 * lock.
 *
 * @throws The kernel's or the file system's own error when the open fails (`ENOENT` for a missing file), for the
 *   session to describe.
 */
export function acquireOperations(file: string): HeldLibreDBHandle {
  return hold(file, false, () => {
    const writer = nodeFileSystem();
    return open({ path: file, fs: libredbLockedReadOnlyFileSystem((target) => writer.lock!(target)) });
  });
}

/**
 * Let one session go of `handle`, closing the database when it was the last session holding it.
 *
 * @throws {Error} When the registry does not hold `handle`: a session released it twice, a defect of the package.
 */
export function release(handle: HeldLibreDBHandle): void {
  const held = HELD.get(handle.file);
  if (held === undefined || held.db !== handle.db) {
    throw new Error(`The LibreDB handle on ${handle.file} was released, but this package does not hold it`);
  }
  held.holders -= 1;
  if (held.holders > 0) return;
  HELD.delete(handle.file);
  held.db.close();
}
