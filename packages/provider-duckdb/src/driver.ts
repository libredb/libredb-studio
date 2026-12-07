/**
 * DuckDB driver seam (issue #424), moved from Studio's tree (src/lib/db/providers/sql/duckdb/client.ts at 1689df5c3).
 *
 * Everything that knows `@duckdb/node-api` exists lives in this file: the driver's load,
 * the instance and connection lifecycle, the read-only open, the interrupt, and the one
 * shape the rest of the package consumes. The seam guard (tests/unit/seam-guard.test.ts)
 * fails when the driver's vocabulary appears anywhere else under the package's `src/`:
 * the session's logic is engine logic, not driver logic.
 *
 * THE DRIVER'S LOAD. The package's build (build-steps.mjs) bundles `@duckdb/node-api` into
 * `dist/duckdb/api.cjs` beside the entry, its bindings package replaced by the package's own
 * loader (native/bindings.cjs), which requires this platform's addon from `dist/duckdb/<target>/`,
 * where the build copies each declared target's addon and the library it links. The entry
 * imports the bundle by that literal path, which the lock records and the import closure
 * admits; the addons are the manifest's `runtime.native` targets, which admission admits in
 * Studio's bundled providers directory alone.
 *
 * The import is DYNAMIC and lives in the default argument of `loadDuckDBDriver`, never at
 * module scope. That is not a style choice: each bindings package ships a ~70 MB shared
 * library that a top-level import would load into every process that so much as admits the
 * package - Studio's host at boot, before any DuckDB connection is opened. A `import type`
 * for the driver's own types is fine and is used below: types are erased, so they load
 * nothing. The session hands the load in (`openDuckDBClient`'s `load`), so the package's
 * tests run the same driver from its npm package, where the source tree has no bundle.
 *
 * Measured facts this seam encodes (DuckDB v1.5.5 / @duckdb/node-api 1.5.5-r.4,
 * 2026-08-27, and recorded in `.duckdb-measured.md`):
 *
 * - `getRowObjects()` throws on `JSON.stringify` ("Do not know how to serialize a
 *   BigInt"), so the JSON readers are the only row readers used here. It is not a
 *   preference: the API route serializes every result.
 * - `columnNames()` and `columnTypes()` answer even for an EMPTY row set, and the row
 *   readers carry no column information at all, so columns are read from the reader
 *   rather than from the first row.
 * - `getRowObjectsJson()` keys a repeated column `a:1` (`deduplicatedColumnNames()`),
 *   while `columnNames()` lists `a` twice, and a column the statement itself named `a:1`
 *   collides with that key and loses its value (measured 2026-10-07, @duckdb/node-api
 *   1.5.5-r.4). So the rows are read as arrays (`getRowsJson()`, the same per-value JSON
 *   conversion) and keyed by position under `uniqueFieldNames`.
 * - `access_mode: 'READ_ONLY'` refuses writes to the attached database AND refuses to
 *   create a missing file, but on its own it is not a filesystem sandbox: `COPY ... TO`,
 *   `read_text('/etc/hostname')` and `glob('/etc/*')` all succeeded on a handle whose
 *   `INSERT` was refused in the same session. `enable_external_access: 'false'` is what
 *   closes that, independently of `access_mode`: a WRITABLE handle with it set refuses every
 *   file route while `CREATE`/`INSERT` on the database still run (measured on v1.5.5-r.5),
 *   which is the editor's denied posture (non-admin DuckDB file access). It is passed alongside - see
 *   `openDuckDBClient`.
 * - With `autoinstall_known_extensions` and `autoload_known_extensions` at their defaults,
 *   opening a SQLite file made the engine fetch the ~34 MB `sqlite_scanner` extension from
 *   extensions.duckdb.org, attach the file and checkpoint its WAL (#1404). Both are off on
 *   every handle, and a file without DuckDB's header is refused before the engine sees it.
 * - A read-only open of a file this process already holds read-write opens on Linux and macOS
 *   and is refused on Windows (`IO Error: Cannot open file "<path>": The process cannot access
 *   the file because it is being used by another process.`, windows-latest, CI run 47643337025).
 *   The read-only handle is never handed the writer instead; its refusal is answered in a plain
 *   sentence (`describeOpenFailure`, fed by the shared writers `openDuckDBClient` counts).
 */

import type { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { keyRowsByPosition, uniqueFieldNames } from "@libredb/provider-sdk/rows";
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { ConnectionError, describeOpenFailure, QueryError } from "./errors";
import { assertRegularFilesOrMissing, readRegularFileStart } from "./files";

/** What the session reads of the driver module, as `@duckdb/node-api` exports it and the built bundle's `module.exports` holds it. */
export interface DuckDBDriver {
  readonly DuckDBInstance: typeof DuckDBInstance;
}

// ============================================================================
// Neutral result shape
// ============================================================================

/**
 * One statement's outcome, in the vocabulary the rest of the provider speaks.
 *
 * `rows` are the JSON projections `getRowsJson()` produces, which survive serialization:
 * BIGINT, HUGEINT and DECIMAL arrive as decimal STRINGS, LIST as an array, STRUCT as an
 * object, INTERVAL as `{months, days, micros}` and UUID as a string.
 */
export interface DuckDBStatementResult {
  /**
   * The names `rows` are keyed under, one per column in the order the engine declared them,
   * present even for an empty row set: the declared names through `uniqueFieldNames`, so a
   * repeated name comes back as `a`, `a (2)` and each column keeps its own value.
   */
  columnNames: string[];
  /** DuckDB's own type text per column, positionally aligned with `columnNames`. */
  columnTypes: string[];
  rows: Record<string, unknown>[];
  /** Rows a DML statement changed, as the engine counted them. */
  rowsChanged: number;
}

/**
 * The provider's handle on one open database.
 *
 * A single connection, deliberately: DuckDB is embedded and in-process, there is no
 * pool to size, and `interrupt()` is a method on the CONNECTION - a pool would make
 * "cancel the running statement" ambiguous about which one.
 */
export interface DuckDBClient {
  /** The resolved path this handle holds, or `:memory:`. */
  readonly path: string;
  /** True when the instance was opened read-only AND with external access disabled. */
  readonly readOnly: boolean;
  run(sql: string, params?: unknown[]): Promise<DuckDBStatementResult>;
  /**
   * Roll back a transaction left open on this connection, and say whether there was
   * one to roll back (D71).
   *
   * It lives on the client rather than in the provider because DuckDB v1.5.5 publishes
   * NO transaction-state reading, so the only answer available is the engine's own
   * refusal of the ROLLBACK, and reading a driver error is driver vocabulary. Measured
   * 2026-08-27 and re-measured 2026-09-13 on v1.5.5 / @duckdb/node-api 1.5.5-r.4:
   * `current_transaction_id()` answers in both states (a new id per implicit
   * transaction outside one, the transaction's own id inside), `transaction_timestamp()`
   * is an alias of `get_current_timestamp()`, and the client context object carries only
   * a connection id. `duckdb_functions()` lists no other candidate.
   */
  endOpenTransaction(): Promise<boolean>;
  /** Ask the engine to abandon whatever this connection is running. */
  interrupt(): void;
  close(): void;
}

export interface DuckDBOpenOptions {
  /** The agent read-only profile: `READ_ONLY` and external access disabled. */
  readOnly: boolean;
  /**
   * The editor on an existing file this process cannot write (a `:ro` mount, a file mode
   * 0444, a file of another user). Opened `READ_ONLY`: a read-write open of such a file
   * answers "Permission denied" and cannot read it at all (measured on v1.5.5), while this
   * is still the editor. On its own it leaves the filesystem around the file reachable; the
   * denied editor posture pairs it with `denyExternalAccess` (see below).
   */
  unwritableFile?: boolean;
  /**
   * The denied editor posture (non-admin DuckDB file access): open a WRITABLE editor handle, but with
   * `enable_external_access: 'false'` so no statement reaches the network, or a file other than
   * the database's own and the handle's private temp directory (see `openDuckDBClient`). It is
   * what every non-admin role gets, and every role on a seed a non-admin role can use
   * (the open's `policy.allowExternalFileAccess`, which Studio derives). Distinct from `readOnly`, which also closes file
   * access but makes the database itself read-only; this keeps the editor's writes and takes
   * only the statement-level file reach away, never the choice of the database file itself.
   * Composes with `unwritableFile` (`READ_ONLY` plus external access off). An admin editor
   * with full reach leaves it unset.
   */
  denyExternalAccess?: boolean;
}

// ============================================================================
// Rollback reading
// ============================================================================

/**
 * DuckDB's own words for "you asked me to roll back and there is nothing open".
 *
 * Measured on v1.5.5: `ROLLBACK` on a connection with no transaction answers
 * "TransactionContext Error: cannot rollback - no transaction is active", and the
 * connection is untouched by the refusal: the very next statement runs normally. That
 * is what makes an attempted rollback a safe way to ASK the question on an engine that
 * publishes no other reading of it (see `DuckDBClient.endOpenTransaction`).
 */
const NO_TRANSACTION_MARKER = "cannot rollback - no transaction is active";

// ============================================================================
// The driver's absence
// ============================================================================

/**
 * The opening of the package's loader's refusal on a platform the manifest declares no target for
 * (native/bindings.cjs words it so).
 */
const NO_TARGET_PREFIX = "The DuckDB provider package carries no native addon for ";

/** The file name of every target's addon, as the loader requires it from `dist/duckdb/<target>/`. */
const ADDON_FILE = "duckdb.node";

/**
 * What an operator is told when this build does not carry this platform's addon.
 *
 * It names the remedy, which is the only reason this message exists: the -alpine-slim image's
 * bundled step leaves the package's native files out (its variant of Studio's bundled list,
 * `--variant alpine-slim`), so on that tag the load is expected to fail, and the operator needs
 * to be told which tags do carry it. They are that image's single biggest removable item: an
 * addon and a ~64 MB `libduckdb.so` per platform, 22 MB of the compressed image (measured on
 * 2026-09-18). Before the driver moved into this package, Studio's Debian image published
 * that day also carried 71 MB of musl DuckDB bindings no glibc process could load.
 */
function driverAbsentMessage(): string {
  return (
    `DuckDB is not available in this deployment: the DuckDB driver's native addon for ${process.platform}-${process.arch} is not in this build. ` +
    "The libredb-studio -alpine-slim image leaves it out to stay small; the default and -alpine tags ship it. " +
    "Use one of those tags, or a build for this platform, to open DuckDB connections."
  );
}

/**
 * The absence of this platform's addon, told apart from every other load failure (issue #840).
 *
 * Raw, the failure reads as "Cannot find module './linux-x64-musl/duckdb.node' Require stack:
 * - /app/providers/...", which answers neither question and prints the deployment's own file
 * layout into a browser toast.
 *
 * NARROW ON PURPOSE. Only a resolution failure that NAMES THE ADDON FILE, and the loader's own
 * refusal of a platform with no declared target, are translated; anything else answers null and
 * is re-raised untouched by the caller. "DuckDB is not in this build" is a false statement about
 * a corrupt addon, a library the addon cannot link or another module going missing, and it would
 * send the operator off to change tags over an unrelated fault.
 */
export function describeDriverAbsence(error: unknown): ConnectionError | null {
  if (!(error instanceof Error)) return null;
  if (error.message.startsWith(NO_TARGET_PREFIX)) return new ConnectionError(driverAbsentMessage());

  const code = (error as Error & { code?: unknown }).code;
  const unresolved = code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND";
  if (!unresolved || !error.message.includes(ADDON_FILE)) return null;

  return new ConnectionError(driverAbsentMessage());
}

/**
 * The driver import, behind its own function so the absence path has a seam.
 *
 * The loader is a parameter with a default rather than a module-scope import:
 * making a real import fail is not something a test can arrange, and both arms
 * of the catch below are load-bearing. The default is the one the built package
 * uses: the bundle the build writes beside the entry (see the file header).
 */
export async function loadDuckDBDriver(
  // The bundle is CommonJS, whose `module.exports` an ES import answers as `default` (Node.js's documented
  // interoperability), so the driver is read there rather than from named exports a minified bundle does not declare.
  load: () => Promise<DuckDBDriver> = async () => (await import("./duckdb/api.cjs")).default,
): Promise<DuckDBDriver> {
  try {
    return await load();
  } catch (error) {
    const absence = describeDriverAbsence(error);
    if (absence) throw absence;
    throw error;
  }
}

// ============================================================================
// The file must be a DuckDB database
// ============================================================================

/** DuckDB's in-memory target. Accepted wherever a path is, and never touched on disk. */
export const MEMORY_TARGET = ":memory:";

/** Where every DuckDB database file, an encrypted one included, carries `DUCK` (measured on v1.5.5). */
const DUCKDB_MAGIC_OFFSET = 8;
const DUCKDB_MAGIC = "DUCK";

/** The 16 bytes every SQLite database file starts with (https://www.sqlite.org/fileformat2.html). */
const SQLITE_HEADER = "SQLite format 3\0";

/**
 * The files DuckDB keeps beside a database file, the names its file allow-list admits with it: the WAL
 * it replays when it opens the file, and the two it moves that WAL through.
 */
const DUCKDB_SIDECAR_SUFFIXES = [".wal", ".wal.checkpoint", ".wal.recovery"] as const;

/**
 * Refuse an existing file that is not a DuckDB database, before the engine opens it (#1404).
 *
 * The engine does not refuse one: it recognises a SQLite file and attaches it through the
 * `sqlite_scanner` extension, installing that from the network when it is missing and
 * checkpointing the SQLite WAL into the file, and the connection then reports success on
 * a database that is not DuckDB's. Reading the header first leaves the file untouched.
 *
 * Before the header is read, a path that exists and is not a regular file (a FIFO, a socket,
 * a device, a directory) is refused as an open failure: opening a FIFO for reading waits for
 * a writer that never comes, and this read is synchronous, so it froze the server. So is such a
 * file at one of the engine's own names beside it: a FIFO `.wal` held the engine's open on a
 * threadpool thread for good (`assertRegularFilesOrMissing`). The header read itself opens
 * without waiting and refuses from the descriptor, so a FIFO renamed onto the path after that
 * check is refused too rather than read (`readRegularFileStart`). A path that cannot be read
 * here (missing, unreadable) is left to the engine, which creates the missing file or names the
 * failure in its own words.
 */
function assertDuckDBFile(path: string): void {
  if (path === MEMORY_TARGET) return;
  let header: Buffer | null;
  try {
    assertRegularFilesOrMissing(path, DUCKDB_SIDECAR_SUFFIXES);
    header = readRegularFileStart(path, SQLITE_HEADER.length);
  } catch (error) {
    throw describeOpenFailure(error, path, false);
  }
  if (header === null) return;

  const magic = header.subarray(DUCKDB_MAGIC_OFFSET, DUCKDB_MAGIC_OFFSET + DUCKDB_MAGIC.length);
  if (magic.toString("latin1") === DUCKDB_MAGIC) return;

  if (header.toString("latin1") === SQLITE_HEADER) {
    throw new ConnectionError(
      `${path} is a SQLite database file, not a DuckDB database file. Open it with a SQLite connection. DuckDB did not open it, so it is unchanged.`,
    );
  }
  throw new ConnectionError(
    `${path} is not a DuckDB database file: a DuckDB file carries "${DUCKDB_MAGIC}" at byte ${DUCKDB_MAGIC_OFFSET}, and this one does not. DuckDB did not open it, so it is unchanged.`,
  );
}

// ============================================================================
// Open
// ============================================================================

/**
 * On every handle: no extension is fetched or loaded behind the user's back, and none
 * from outside DuckDB's own signed set (#1404).
 */
const EXTENSION_POLICY = {
  autoinstall_known_extensions: "false",
  autoload_known_extensions: "false",
  allow_community_extensions: "false",
};

/**
 * The private temp directory a handle with external access off opens with: made under the operating
 * system's temp directory with `mkdtemp` (mode 0700), and removed when the handle closes.
 *
 * A failure is refused in a sentence of its own rather than left as the raw `ENOENT ... mkdtemp`: the
 * full-reach editor still opens in the same deployment, because it makes no such directory, so the raw
 * error reads like a fault of the database. There is no fallback to the engine's shared default, which
 * is the directory the private one exists to keep this handle out of.
 */
async function makePrivateTempDirectory(path: string): Promise<string> {
  const parent = os.tmpdir();
  try {
    return await fs.promises.mkdtemp(join(parent, "libredb-duckdb-"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConnectionError(
      `Could not open DuckDB database ${path}: a handle with file and network access off keeps its temporary files in a private directory, and creating one under ${parent} failed: ${message}. Make that directory writable for the Studio process, or point TMPDIR (TEMP on Windows) at one that is.`,
    );
  }
}

/** A private temp directory one handle holds, and its release, which the handle's close calls. */
interface HeldTempDirectory {
  readonly path: string;
  release(): void;
}

/** The private temp directory the shared writers of one file hold, while any of them is open. */
interface SharedTempDirectory {
  readonly made: Promise<string>;
  holders: number;
}

/**
 * The private temp directories of the shared writers with external access off, keyed by the file they write. A shared
 * writer opens its file through DuckDB's instance cache (see `openDuckDBClient`), which hands a second open the same
 * database only when its configuration is the same, so every shared writer of one file under the denied posture names
 * the same private temp directory: made by the first, removed when the last closes. The holders count those handles,
 * each of which holds one of the cache's instances, so the last release follows the close of the last instance on the
 * file.
 */
const SHARED_TEMP_DIRECTORIES = new Map<string, SharedTempDirectory>();

/**
 * The shared-writer handles this process holds open, counted per file as admitted: one more once a shared writer's
 * `fromCache` and `connect` succeeded, one fewer once its instance closed, the entry gone at zero. A read-only open of
 * a file listed here is one Windows refuses (see `openDuckDBClient`), so its failure is answered in the sentence
 * `describeOpenFailure` gives it. Keyed by the path string, so another spelling of the same file (a link, a short name)
 * misses it and its refusal reads as the generic open failure, still a refusal.
 */
const SHARED_WRITERS = new Map<string, number>();

/** One fewer shared writer held on `path`, the entry gone once none is. */
function releaseSharedWriter(path: string): void {
  const held = (SHARED_WRITERS.get(path) ?? 0) - 1;
  if (held > 0) SHARED_WRITERS.set(path, held);
  else SHARED_WRITERS.delete(path);
}

/** A private temp directory of one handle's own, removed at its release. */
async function ownTempDirectory(path: string): Promise<HeldTempDirectory> {
  const made = await makePrivateTempDirectory(path);
  return { path: made, release: () => fs.rmSync(made, { recursive: true, force: true }) };
}

/** The private temp directory the shared writers of `path` hold, made by the first and removed by the last release. */
async function sharedTempDirectory(path: string): Promise<HeldTempDirectory> {
  let shared = SHARED_TEMP_DIRECTORIES.get(path);
  if (shared === undefined) {
    shared = { made: makePrivateTempDirectory(path), holders: 0 };
    SHARED_TEMP_DIRECTORIES.set(path, shared);
  }
  const held = shared;
  held.holders += 1;
  const release = (made: string | null) => {
    held.holders -= 1;
    if (held.holders > 0) return;
    if (SHARED_TEMP_DIRECTORIES.get(path) === held) SHARED_TEMP_DIRECTORIES.delete(path);
    if (made !== null) fs.rmSync(made, { recursive: true, force: true });
  };
  let made: string;
  try {
    made = await held.made;
  } catch (error) {
    release(null);
    throw error;
  }
  return { path: made, release: () => release(made) };
}

/**
 * The engine options for one open; `openDuckDBClient` says why each is there.
 *
 * Composed from the posture rather than enumerated per profile, so the four handles the
 * provider opens are the four combinations of two independent facts:
 *
 * - `access_mode: 'READ_ONLY'` when the database itself must not be written: the agent
 *   read-only profile (`readOnly`) or an editor on a file this process cannot write
 *   (`unwritableFile`).
 * - `enable_external_access: 'false'` when no statement may reach the network, or a file other than
 *   the database's own and the handle's private temp directory: the agent profile (`readOnly`) or
 *   the denied editor (`denyExternalAccess`).
 *
 * So: agent read-only = both; full-reach editor = neither; denied editor = external access off,
 * database still writable; denied editor on an unwritable file = both.
 *
 * `privateTempDir` is passed for a handle whose external access is off, and it goes into the map
 * BEFORE `enable_external_access` on purpose: the engine refuses a `temp_directory` set after that
 * ("Failed to set config", measured). See `openDuckDBClient` for why the handle needs a private one.
 */
function openConfig(options: DuckDBOpenOptions, privateTempDir: string | null): Record<string, string> {
  const config: Record<string, string> = { ...EXTENSION_POLICY };
  if (options.readOnly || options.unwritableFile) config.access_mode = "READ_ONLY";
  // Must precede `enable_external_access` below: once that is off the engine refuses a temp_directory.
  if (privateTempDir !== null) config.temp_directory = privateTempDir;
  if (options.readOnly || options.denyExternalAccess) config.enable_external_access = "false";
  return config;
}

/**
 * Open one DuckDB database and hand back the neutral handle.
 *
 * Three options are passed on EVERY handle, and two more on the read-only profile.
 * Everything else DuckDB can be configured with is left at its default on purpose: a
 * setting this provider chose would have to be defended per deployment.
 *
 * - `autoinstall_known_extensions: 'false'` and `autoload_known_extensions: 'false'` - no
 *   extension is fetched from the network or loaded because a statement or a file
 *   happened to need one (#1404). An explicit `INSTALL` and `LOAD` still work, and a
 *   session can `SET` either back on; the engine's own refusal names both routes.
 *   Neither stops an extension ALREADY installed on the host from being loaded to attach
 *   a file it recognises (measured), which is why `assertDuckDBFile` runs first.
 * - `allow_community_extensions: 'false'` - a community extension is third-party native
 *   code DuckDB does not vet, so `INSTALL x FROM community` is refused ("doesn't have a
 *   valid signature", measured). Unlike the two above it cannot be turned back on inside
 *   a session: `SET` and `SET GLOBAL` answer "Cannot change allow_community_extensions
 *   setting while database is running" (measured). `allow_unsigned_extensions` is already
 *   off by default and is fixed at open the same way, so only DuckDB's own signed
 *   extensions can load on any handle.
 *
 * Two more options draw the two boundaries, each passed independently of the other:
 *
 * - `access_mode: 'READ_ONLY'` - no write reaches the attached database. Passed on the agent
 *   read-only profile (`readOnly`) and on an editor file this process cannot write
 *   (`unwritableFile`).
 * - `enable_external_access: 'false'` - no statement reaches the filesystem AROUND the
 *   database, except the two places the engine still allow-lists (see the private temp
 *   directory below). Passed on the agent profile (`readOnly`) AND on the denied editor
 *   (`denyExternalAccess`, non-admin DuckDB file access). It is drawn here rather than in the statement guard
 *   because a name denylist cannot see a quoted function name (`"read_text"(...)`), a bare
 *   path in `FROM` (DuckDB's replacement scan makes `FROM '/tmp/x.csv'` a `read_csv_auto`),
 *   or a statement smuggled through a string literal. Measured on v1.5.5: every one of those
 *   forms answers `Permission Error: Cannot access file "..." - file system operations are
 *   disabled by configuration`, while ordinary reads of the attached database, `duckdb_*()`
 *   catalog reads, `pragma_database_size()` and `pragma_storage_info()` are untouched - and,
 *   on a writable handle with external access off, `CREATE`/`INSERT`/`UPDATE`/`DELETE` and
 *   `ATTACH ':memory:'` still run, which is what makes the denied editor read-write.
 *
 * Both are fixed at OPEN and neither can be undone by a later statement: `SET`
 * and `SET GLOBAL enable_external_access = true` both answer `Invalid Input Error:
 * Cannot enable external access while database is running` (measured). That is the
 * property that lets the postures rely on them - `SET memory_limit` IS allowed on a
 * read-only handle, so "the engine refuses to be reconfigured" is not a given.
 *
 * A handle with external access off also gets a PRIVATE temp directory, created here with
 * `mkdtemp` (mode 0700) and removed in `close()`. DuckDB still allow-lists a denied handle's own
 * temp directory, and the default for every `:memory:` database in the process is the shared
 * `<cwd>/.tmp`: without a private one, a denied `:memory:` handle could `glob`, `read_blob` and
 * `COPY ... TO` another session's spill files there (measured). A private per-handle directory makes
 * `allowed_directories` that directory alone. The full-reach editor keeps the engine default, since
 * it can reach any file regardless. What such a handle still reaches is exactly what the engine
 * allow-lists, measured on v1.5.5-r.5: that private directory (a `COPY ... TO`, a `read_csv` or an
 * `ATTACH` of a new file inside it succeeds, and it goes with the handle), and the database's own file
 * names, the file and its `.wal`, `.wal.checkpoint` and `.wal.recovery` siblings, which for `:memory:`
 * are four fixed names in the process directory. When the operating system's temp directory cannot be
 * used, the open is refused (`makePrivateTempDirectory`) rather than given the shared default.
 *
 * ONE WRITER PER FILE. A read-write open of a file (neither `readOnly` nor `unwritableFile`)
 * goes through DuckDB's own instance cache, `DuckDBInstance.fromCache`, which hands every
 * open of this process on one file and with one configuration the same database, and refuses
 * an open of the same file under another configuration while any instance holds it ("Can't
 * open a connection to same database file with a different configuration than existing
 * connections", measured on v1.5.5-r.5); once every instance on the file is closed, another
 * configuration opens. A second `DuckDBInstance.create` on a file this process holds read-write
 * opens instead, and the two keep their own catalogs and checkpoints over one file, so one
 * loses the other's rows: Studio opens a session per caller (Test Connection beside an editor,
 * for one), so the writers of one file share one database here. The writers of the denied
 * posture share their private temp directory too (`sharedTempDirectory`), since the directory
 * is part of the configuration the cache compares. An open that is read-only, and `:memory:`,
 * which is its own database per open, keep `create` and a directory of their own.
 *
 * A read-only open is never handed the writer: it is its own `READ_ONLY` handle with external
 * access off. Linux and macOS open it beside this process's writer; Windows refuses it
 * (`IO Error: Cannot open file "<path>": The process cannot access the file because it is being
 * used by another process.`, measured on windows-latest, CI run 47643337025). This function
 * counts the shared writers it holds per file (`SHARED_WRITERS`), so a read-only open that
 * fails with an `IO Error` while one is held is answered in the plain sentence
 * `describeOpenFailure` gives that refusal: the file is open read-write in the editor, and the
 * read-only session can open it once that session is disconnected or closed.
 *
 * So the handle has three editor postures and the agent one:
 *
 * - AGENT READ-ONLY (`readOnly`): both options. The database is read-only and no statement
 *   reaches a file beyond the two allow-listed places above.
 * - FULL-REACH EDITOR (neither extra option): an admin's editor connection, where `COPY ... TO`
 *   and `read_csv_auto('...')` are features rather than escapes; measured unaffected. On a
 *   file it cannot write it adds `access_mode` alone (`unwritableFile`).
 * - DENIED EDITOR (`denyExternalAccess`): writable, but `enable_external_access: 'false'`, so
 *   the database is editable and no statement reaches the network or a file beyond the two
 *   allow-listed places above. Every non-admin role gets it, and every role on a seed a
 *   non-admin role can use. On a file it cannot write it also carries `access_mode`
 *   (`unwritableFile`).
 */
export async function openDuckDBClient(
  path: string,
  options: DuckDBOpenOptions,
  load?: () => Promise<DuckDBDriver>,
): Promise<DuckDBClient> {
  // Inside the function, never at module scope - see the file header. Through
  // loadDuckDBDriver so that a deployment without the addon says so (#840).
  const { DuckDBInstance: Instance } = await loadDuckDBDriver(load);

  assertDuckDBFile(path);

  // One writer per file: a read-write open of a file shares the database of every other on it (see above).
  const sharedWriter = !options.readOnly && options.unwritableFile !== true && path !== MEMORY_TARGET;

  // A handle with external access off gets a private temp directory, so its spill files and its
  // `allowed_directories` allow-list are its own rather than the process-wide `<cwd>/.tmp` a
  // `:memory:` handle would otherwise share; the shared writers of one file share theirs. The
  // full-reach editor keeps the engine default.
  const externalAccessOff = options.readOnly === true || options.denyExternalAccess === true;
  const tempDirectory = !externalAccessOff
    ? null
    : sharedWriter
      ? await sharedTempDirectory(path)
      : await ownTempDirectory(path);
  const config = openConfig(options, tempDirectory?.path ?? null);

  let instance: DuckDBInstance;
  let connection: DuckDBConnection;
  try {
    instance = sharedWriter ? await Instance.fromCache(path, config) : await Instance.create(path, config);
    connection = await instance.connect();
  } catch (error) {
    // The open failed, so nothing will ever close this handle: release its private temp directory here.
    tempDirectory?.release();
    throw describeOpenFailure(error, path, options.readOnly, options.readOnly && SHARED_WRITERS.has(path));
  }
  if (sharedWriter) SHARED_WRITERS.set(path, (SHARED_WRITERS.get(path) ?? 0) + 1);

  return {
    path,
    readOnly: options.readOnly,
    async run(sql: string, params?: unknown[]): Promise<DuckDBStatementResult> {
      // `runAndReadAll(sql, undefined)` and `runAndReadAll(sql)` are not the same call
      // to the binding, so the parameterless form is issued as such.
      const reader =
        params === undefined
          ? await connection.runAndReadAll(sql)
          : await connection.runAndReadAll(sql, params as Parameters<typeof connection.runAndReadAll>[1]);

      const columnNames = uniqueFieldNames(reader.columnNames());
      return {
        columnNames,
        columnTypes: reader.columnTypes().map(String),
        rows: keyRowsByPosition(columnNames, reader.getRowsJson(), (message) => new QueryError(message)),
        rowsChanged: reader.rowsChanged,
      };
    },
    async endOpenTransaction(): Promise<boolean> {
      try {
        await connection.run("ROLLBACK");
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Only the engine's own "there was nothing to roll back" is an answer. Anything
        // else is a real failure and is raised: a rollback that failed for another
        // reason has left the connection in a state this seam must not paper over.
        if (message.includes(NO_TRANSACTION_MARKER)) return false;
        throw error;
      }
    },
    interrupt(): void {
      connection.interrupt();
    },
    close(): void {
      connection.disconnectSync();
      instance.closeSync();
      if (sharedWriter) releaseSharedWriter(path);
      // Release the private temp directory this handle opened with (if any), which removes it once no
      // handle holds it. `force` makes an already-gone directory a no-op; anything else is raised
      // rather than swallowed.
      tempDirectory?.release();
    },
  };
}
