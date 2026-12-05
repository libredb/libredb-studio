/**
 * What the package asks of the file it opens, before any open: the package's own copies of the three checks Studio's
 * embedded engines shared (src/lib/db/utils/regular-file.ts, and create-directory.ts and unwritable-file.ts, both
 * deleted with DuckDB's move), since a package imports nothing from Studio and the checks act on the file the package
 * itself then opens (lead decision OQ11 of the SQLite move: copies now, DuckDB's move re-measures). Each names no
 * engine; the provider raises each refusal as its own open failure.
 *
 * - A path that exists and is not a regular file is refused, and so is each file SQLite keeps beside it. Opening a FIFO
 *   for reading waits for a writer that never comes, and SQLite's read-only open of one never returned (measured on bun
 *   1.4.2): in the child that request stayed unanswered for good, and in process it blocked the server. A character
 *   device answered wrongly instead: SQLite reported a connection to /dev/null and /dev/zero. `stat` never opens the
 *   path and follows a symlink to its target; a missing path passes, so SQLite creates the file where it always did.
 * - An existing file this process cannot write, or whose directory it cannot write, is answered so the provider opens it
 *   read-only: SQLite keeps its journal beside the database.
 * - The folder a new database file goes in is made one level at a time: Node's recursive mkdir never returns for a path
 *   under /proc (procfs answers ENOENT for a parent that exists, and Node's loop retries it forever, measured on Node
 *   v24.14.0).
 */
import * as fs from "node:fs";
import * as path from "node:path";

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
 * `/data/app.db is a named pipe (FIFO), not a regular file`.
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
 * The first `length` bytes of the file at `filePath`, or fewer when it is shorter, read on the caller's thread without
 * ever waiting: the open does not wait for a FIFO's writer, and the refusal is raised from what was opened (`fstat` of
 * the descriptor), so a FIFO renamed onto the path after `assertRegularFilesOrMissing` passed is refused here instead of
 * read. Null when the path cannot be opened (missing, unreadable), which the caller leaves to the engine.
 */
export function readRegularFileStart(filePath: string, length: number): Buffer | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, READ_WITHOUT_WAITING);
  } catch {
    return null;
  }
  try {
    refuseUnlessRegular(filePath, fs.fstatSync(fd));
    const start = Buffer.alloc(length);
    return start.subarray(0, fs.readSync(fd, start, 0, length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The `access()` refusals that mean "this process may not write here": no permission (`EACCES`, `EPERM`) or a read-only
 * filesystem (`EROFS`, a `:ro` Docker mount). Any other answer is a real failure and is raised as one.
 */
const NOT_WRITABLE_CODES: ReadonlySet<string> = new Set(["EACCES", "EPERM", "EROFS"]);

/**
 * True when `dbPath` names an existing file that this process cannot write, or whose directory it cannot write. The
 * directory counts because the journal SQLite keeps lives beside the database. A missing file and `:memory:` answer
 * false: the caller creates the file.
 */
export function isUnwritableExistingFile(dbPath: string): boolean {
  if (dbPath === ":memory:" || !fs.existsSync(dbPath)) return false;
  for (const target of [dbPath, path.dirname(dbPath)]) {
    try {
      fs.accessSync(target, fs.constants.W_OK);
    } catch (error) {
      if (NOT_WRITABLE_CODES.has((error as NodeJS.ErrnoException).code ?? "")) return true;
      throw error;
    }
  }
  return false;
}

/**
 * Make `dir` and every missing folder above it, never with `recursive`: walk up to the nearest existing ancestor and
 * make each missing level in order. A level that appears between the walk and its mkdir (EEXIST) is accepted only when
 * it is a directory; any other error is raised as it came, naming its code and the folder, and nothing below that level
 * is tried.
 */
export function createMissingDirectories(dir: string): void {
  const missing: string[] = [];
  let current = dir;
  while (!fs.existsSync(current)) {
    missing.unshift(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const level of missing) {
    try {
      fs.mkdirSync(level);
    } catch (error) {
      const isDirectory = fs.statSync(level, { throwIfNoEntry: false })?.isDirectory() === true;
      if ((error as NodeJS.ErrnoException).code === "EEXIST" && isDirectory) continue;
      throw error;
    }
  }
}
