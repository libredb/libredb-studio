/**
 * The LibreDB store files this process has open.
 *
 * - One database per file. LibreDB opens a file once at a time, also within one process, and Next.js bundles the
 *   instrumentation apart from the route handlers, so one server process holds the storage provider twice. What is open
 *   is therefore kept on `globalThis` under a registered symbol: every provider on a file uses the same database, and
 *   the file closes when the last one gives it up.
 * - One process per file. The lock file beside it, `<file>.lock`, is held all that time, also while the database is
 *   closed and opened again. The exit of the process closes what is still open, and not a shutdown hook, because the
 *   hooks run at once and one of them writes to the store. The lock of a process that was killed is taken over where it
 *   can be seen that the process is gone: on the same machine, and in the same container once it runs again. Anywhere
 *   else the file stays refused until somebody deletes the lock file.
 * - After a write that did not reach the disk, the database refuses all work, since it cannot know what the file holds.
 *   It is closed then, and the next use opens it again from the file. The failed write is the caller's to report.
 * - The file is a log: a value that was written over or deleted stays in it until the log is rewritten, which is done
 *   after a use that finds the file grown past `rewriteAbove`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { type Database, type FileSystem, nodeFileSystem, open } from "@libredb/libredb";
import { canonicalPath } from "@/lib/data-dir";
import { logger } from "@/lib/logger";

const OPEN_STORES = Symbol.for("libredb-studio.open-stores");

/** The store files this process has open, by real path. The first call makes the exit of the process close them. */
function openStores(): Map<string, StoreFile> {
  const holder = globalThis as { [OPEN_STORES]?: Map<string, StoreFile> };
  if (holder[OPEN_STORES] === undefined) {
    holder[OPEN_STORES] = new Map();
    process.once("exit", closeOpenStores);
  }
  return holder[OPEN_STORES];
}

/** Closes every store file this process has open, whoever uses it. Nothing may use one afterwards. */
export function closeOpenStores(): void {
  const stores = openStores();
  for (const store of stores.values()) store.close();
  stores.clear();
}

/**
 * The store file at `file`, opened and created where it has to be, for one more provider, which gives it up with
 * `release`. `files` is the file system, a seam for the tests of a disk that fails.
 */
export function acquireStore(
  file: string,
  files: Required<FileSystem> = nodeFileSystem() as Required<FileSystem>,
): StoreFile {
  const stores = openStores();
  // turbopackIgnore: an operator's path, not a project file; storageLocation (src/lib/data-dir.ts) says why.
  const absolute = path.resolve(/* turbopackIgnore: true */ file);
  const real = onFile(() => {
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    // The lock is named after the path, so a file is always opened by the one path that is its own.
    return canonicalPath(absolute);
  });
  const store = stores.get(real) ?? new StoreFile(real, files);
  stores.set(real, store);
  store.holders += 1;
  return store;
}

/** The code of an error of LibreDB; its class differs between two bundled copies of the package. */
function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

/**
 * Runs `work`, which asks the system for the store file. What is thrown here is the answer to a sign-in too, so it does
 * not say where the store is: an error of the system names the file, and goes to the log as it is.
 */
function onFile<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    const { code, path: named, syscall } = error as NodeJS.ErrnoException;
    if (named === undefined) throw error;
    logger.error("The store file cannot be used", error);
    throw new Error(`The LibreDB store cannot be used (${code} from ${syscall}). The server log names the file.`, {
      cause: error,
    });
  }
}

/** Takes the lock of `file`; the log line of the provider says which file it is that another process has open. */
function lock(file: string, files: Required<FileSystem>): () => void {
  try {
    return files.lock(file);
  } catch (error) {
    if (codeOf(error) !== "LOCKED") throw error;
    throw new Error(
      "The LibreDB store is open in another process, and one process at a time can use it, so stop the other one. If there is none, delete the lock file, which is beside the store and has its name with .lock at the end.",
      { cause: error },
    );
  }
}

/** The bytes of every key and value in `database`, about the size its file has when it holds nothing old. */
function bytesHeld(database: Database): number {
  return database.transact((tx) => {
    let bytes = 0;
    // Every key of the store is UTF-8 text, and none has the byte 0xff.
    for (const { key, value } of tx.getRange(Uint8Array.of(), Uint8Array.of(0xff))) bytes += key.length + value.length;
    return bytes;
  });
}

/** The size above which a file that holds `bytes` is rewritten: half of it is old then, and at least 4 MiB. */
function rewriteAbove(bytes: number): number {
  return 2 * bytes + 4 * 1024 * 1024;
}

/** One open store file, used by every provider in this process that has the same path (`acquireStore`). */
export class StoreFile {
  holders = 0;
  private readonly unlock: () => void;
  /** Null from a write that did not reach the disk to the next use. */
  private database: Database | null;
  private limit: number;

  constructor(
    /** The file by its real path. */
    readonly file: string,
    private readonly files: Required<FileSystem>,
  ) {
    this.unlock = onFile(() => {
      // Made with the rights SQLite gives its file. The library leaves them to the umask, and some let a group write.
      fs.closeSync(fs.openSync(file, "a", 0o644));
      return lock(file, files);
    });
    try {
      this.database = this.open();
    } catch (error) {
      this.unlock();
      throw error;
    }
    this.limit = rewriteAbove(bytesHeld(this.database));
  }

  /** Runs `run` in one transaction, as `Database.transact` does. */
  readonly transact: Database["transact"] = (run) => {
    const result = this.use((database) => database.transact(run));
    if (this.size() > this.limit) this.rewrite();
    return result;
  };

  /**
   * Rewrites the file so that it holds what is stored now and nothing older. It takes no part in what was written
   * before, which is in the file already, so a failure is logged and not thrown. The file has to grow as much again
   * before the next try, or one that can never be replaced would be written out at every save.
   */
  rewrite(): void {
    try {
      this.use((database) => database.compact());
    } catch (error) {
      logger.error("The store file could not be rewritten without its old values, and keeps them", error, {
        path: this.file,
      });
    }
    this.limit = rewriteAbove(this.size());
  }

  /** Gives the file up for one provider; the last one closes it. */
  release(): void {
    this.holders -= 1;
    if (this.holders > 0) return;
    openStores().delete(this.file);
    this.close();
  }

  close(): void {
    try {
      this.database?.close();
    } finally {
      this.unlock();
    }
  }

  private size(): number {
    return onFile(() => fs.statSync(this.file).size);
  }

  private open(): Database {
    return onFile(() =>
      open({
        path: this.file,
        // Without its lock, which this object holds.
        fs: { open: (file) => this.files.open(file) },
        onRecovery: ({ truncatedBytes }) =>
          logger.warn(
            "The store file ends in an incomplete record, which is dropped. A crash during a save leaves one, and that save was never confirmed",
            { path: this.file, truncatedBytes },
          ),
      }),
    );
  }

  private use<T>(work: (database: Database) => T): T {
    const database = (this.database ??= this.open());
    try {
      return work(database);
    } catch (error) {
      if (codeOf(error) !== "FAILED") throw error;
      this.database = null;
      database.close();
      const { message } = (error as { cause: Error }).cause;
      throw new Error(`The LibreDB store could not be written: ${message}`, { cause: error });
    }
  }
}
