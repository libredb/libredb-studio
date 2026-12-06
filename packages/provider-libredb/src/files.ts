/**
 * What the package asks of the file it opens, before and at the open: the package's own copies of two checks Studio's
 * embedded engines share (src/lib/db/utils/regular-file.ts at 1689df5c3, `assertRegularFilesOrMissing` and
 * `openRegularFileForReading`), since a package imports nothing from Studio (the SQLite package's files.ts holds the
 * same copy of the first). Each names no engine; the provider raises each refusal as its own open failure.
 *
 * - A path that exists and is not a regular file is refused, and so is the writer lock the kernel keeps beside it
 *   (`<path>.lock`). Opening a FIFO for reading waits for a writer that never comes, and the kernel's open is
 *   synchronous, so in the server's own process it would block the event loop; LibreDB reported a connection to a FIFO
 *   before the check. `stat` never opens the path and follows a symlink to its target; a missing path passes, so the
 *   kernel creates the file where it always did.
 * - The read-only file system's own open asks the descriptor it opened, not the path, so a FIFO put at the path since
 *   the check is refused instead of read.
 */
import * as fs from "node:fs";

/** What the check reads of a `stat` answer. */
type FileKind = Pick<
  fs.Stats,
  "isFile" | "isDirectory" | "isFIFO" | "isSocket" | "isCharacterDevice" | "isBlockDevice"
>;

/**
 * The codes that mean "nothing at this path": ENOENT, and ENOTDIR for a path below a file. Node's
 * `throwIfNoEntry: false` answers both as no entry while Bun raises ENOTDIR (measured, Node v24.14.0 and bun 1.4.2), so
 * the check names them itself and reads the same on both runtimes.
 */
const NO_ENTRY_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/** `stat`, or undefined when nothing is at the path; any other failure is raised as it came. */
function statOrMissing(filePath: string): FileKind | undefined {
  try {
    return fs.statSync(filePath);
  } catch (error) {
    if (NO_ENTRY_CODES.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/** How a kind that is not a regular file is named in the refusal, in the order they are asked. */
const KIND_NAMES: ReadonlyArray<readonly [Exclude<keyof FileKind, "isFile">, string]> = [
  ["isDirectory", "a directory"],
  ["isFIFO", "a named pipe (FIFO)"],
  ["isSocket", "a socket"],
  ["isCharacterDevice", "a character device"],
  ["isBlockDevice", "a block device"],
];

/** Raise the refusal unless `kind` is a regular file. */
function refuseUnlessRegular(filePath: string, kind: FileKind): void {
  if (kind.isFile()) return;
  const name = KIND_NAMES.find(([is]) => kind[is]())?.[1] ?? "a special file";
  throw new Error(`${filePath} is ${name}, not a regular file`);
}

/**
 * Raise unless `dbPath` is a regular file, a symlink to one, or missing, and then the same for each file kept beside it,
 * named by its suffix. The first that is not a regular file is the one named, so a refused database path is reported
 * before its sidecars; the message names the path and its kind, for example
 * `/data/app.libredb is a named pipe (FIFO), not a regular file`.
 */
export function assertRegularFilesOrMissing(dbPath: string, sidecarSuffixes: readonly string[]): void {
  for (const filePath of [dbPath, ...sidecarSuffixes.map((suffix) => `${dbPath}${suffix}`)]) {
    const kind = statOrMissing(filePath);
    if (kind !== undefined) refuseUnlessRegular(filePath, kind);
  }
}

/**
 * Read-only, and O_NONBLOCK so that opening a FIFO returns at once instead of waiting for a writer. Windows defines no
 * O_NONBLOCK and has no FIFO in its filesystem, and OR-ing its `undefined` adds nothing.
 */
const READ_WITHOUT_WAITING = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;

/**
 * A read-only descriptor on `filePath`, for the package's own read of a file the server opens again after
 * `assertRegularFilesOrMissing` passed. Opened without waiting, and refused (the descriptor closed) unless what was
 * opened is a regular file, so a FIFO put at the path since the check is refused instead of read. An open failure
 * (missing, unreadable) is raised as it came, for the caller to describe.
 */
export function openRegularFileForReading(filePath: string): number {
  const fd = fs.openSync(filePath, READ_WITHOUT_WAITING);
  try {
    refuseUnlessRegular(filePath, fs.fstatSync(fd));
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
  return fd;
}
