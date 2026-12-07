/**
 * DuckDB's session: the legacy provider ported into the package (src/lib/db/providers/sql/duckdb/index.ts at 1689df5c3,
 * `DuckDBProvider`), over the driver seam (./driver.ts), its method names, its SQL texts, its comments and its result
 * shapes kept.
 *
 * What the legacy provider's base class gave it is read from the open's context instead (`OpenContext`): the file
 * Studio admitted (`admittedFile`, an absolute path or `:memory:`), whether the session is opened under the agent
 * read-only profile (`policy.readOnly`) and the file access posture (`policy.allowExternalFileAccess`). Its capabilities
 * and labels are the manifest's facts, the object model its tree reads among them (`DUCKDB_OBJECT_MODEL`). Its log line
 * for a file opened read-only is gone, and so is the one for an interrupt the driver refused. The errors are the
 * package's own classes (./errors), each carrying the contract kind Studio answers it as, in the legacy provider's
 * words.
 *
 * An embedded analytical engine, opened in-process through `@duckdb/node-api` against
 * a local file or `:memory:`. There is no host, no port and no connection string: the
 * whole configuration is a path.
 *
 * Four things make this session different from SQLite's package, and all four are measured
 * rather than assumed (DuckDB v1.5.5 / @duckdb/node-api 1.5.5-r.4, 2026-08-27):
 *
 * - **One process per file, one writer per file in this process.** DuckDB takes an
 *   operating-system lock at open and refuses a second process even in read-only mode,
 *   and a second read-write handle inside THIS process keeps its own catalog over the same
 *   file. So every read-write session of this process on one file shares one database
 *   through DuckDB's instance cache (`openDuckDBClient` in ./driver.ts says how); the
 *   agent's read-only handle opens the file read-only beside it on Linux and macOS, and
 *   Windows refuses that open, answered in a plain sentence (`describeOpenFailure`).
 * - **`access_mode: 'READ_ONLY'` is not a filesystem sandbox.** It refuses every write
 *   to the attached database and it does NOT refuse `COPY ... TO '<path>'`,
 *   `EXPORT DATABASE`, `INSTALL`, `LOAD` or `read_text('/etc/hostname')` - all measured
 *   as succeeding on a genuinely read-only handle. Same class as the SQLite
 *   `VACUUM INTO` and PostgreSQL `COPY TO PROGRAM` escapes this repo has already paid
 *   for. What closes it is a SECOND engine option, `enable_external_access: 'false'`,
 *   passed beside `access_mode` when the read-only handle is opened (`driver.ts`); the
 *   statement guard (./read-only-guard.ts) is the layer above it, not the boundary.
 * - **File access is decided per requester and per connection on the editor handle,
 *   independently of `access_mode` (non-admin DuckDB file access).** `enable_external_access: 'false'` closes every
 *   statement-level file route on a WRITABLE handle too, but for the database's own files and the
 *   handle's private temp directory (`driver.ts`), with the database still writable
 *   (measured). Every non-admin role opens that denied posture and keeps its writes, and so does
 *   every role on a seed a non-admin role can use; an admin on an inline connection or an
 *   admin-only seed keeps full reach. The posture reaches the session through the open's
 *   `policy.allowExternalFileAccess`, which Studio derives server-side and keys its sessions by,
 *   through its grant of `readsFileAccessPosture`. The statement denylist is NOT added to this
 *   editor path: the engine option is the boundary, as it is for the agent profile.
 * - **No statement router.** Every statement takes ONE code path and the answer's shape
 *   decides what it was - see `values.ts`. DuckDB has four row-producing forms a leading
 *   keyword set does not know (`FROM tbl`, `CALL`, `SUMMARIZE`, `PIVOT`).
 * - **Cancellation exists.** `DuckDBConnection.prototype.interrupt()` is on the 1.5.5-r.4
 *   prototype and was measured stopping a long scan ("INTERRUPT Error: Interrupted!")
 *   and leaving the connection usable, so `cancelQuery` is implemented.
 *
 * What DuckDB does NOT publish is stated as absence rather than filled in: there is no
 * `duckdb_queries()` and no `duckdb_connections()`, so the manifest offers neither the
 * slow-query panel nor the session panel.
 */

import type {
  Container,
  DatabaseObject,
  DatabaseOverview,
  HealthInfo,
  IndexStats,
  KindCount,
  MaintenanceRunAnswer,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
  OpenContext,
  StorageStats,
  TableStats,
} from "@libredb/provider-sdk/calls";
import { applySourceBound } from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type { MaintenanceOperation, ComposedObjectModel, ObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { readLeadingKeyword } from "@libredb/provider-sdk/sql";
import * as fs from "node:fs";
import * as path from "node:path";
import manifest from "../libredb-provider.json" with { type: "json" };
import { type DuckDBClient, type DuckDBDriver, MEMORY_TARGET, openDuckDBClient } from "./driver";
import {
  ByteBudgetRefusal,
  DatabaseConfigError,
  describeOpenFailure,
  ExecutionProfileError,
  mapDuckDBError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeBudgetRefusal,
} from "./errors";
import { createMissingDirectories, isUnwritableExistingFile } from "./files";
import { DUCKDB_GRAMMAR } from "./grammar";
import {
  type DuckDBFileSizes,
  readHealth,
  readIndexStats,
  readOverview,
  readStorageStats,
  readTableStats,
} from "./introspect";
import {
  callerBoundTruncationReason,
  containerDepth,
  declaredKinds,
  findKind,
  requireSourceKind,
} from "./object-kinds";
import {
  CATALOGS_SQL,
  type CatalogRow,
  type ColumnRow,
  type ForeignKeyRow,
  type IndexRow,
  type KindCountRow,
  OBJECT_COLUMNS_SQL,
  OBJECT_FOREIGN_KEYS_SQL,
  OBJECT_INDEXES_SQL,
  OBJECT_PRIMARY_KEY_SQL,
  type ObjectRow,
  type PrimaryKeyRow,
  SCHEMAS_SQL,
  type SchemaNameRow,
  applyKindCounts,
  bulkColumnsSql,
  bulkForeignKeysSql,
  bulkIndexesSql,
  bulkPrimaryKeySql,
  bulkTargetSql,
  containerRead,
  parentCatalog,
  groupByObject,
  objectDetailFromRows,
  type OfObject,
  countsSql,
  listObjectsSql,
  listedObject,
  objectRead,
  type ObjectSourceRow,
  blankDefinitionReason,
  blankDefinitionShape,
  objectSourceColumn,
  objectSourceForm,
  objectSourceOrigin,
  objectSourceSql,
  seedZeroCounts,
} from "./objects";
import {
  assertReadOnlyBudget,
  byteBudgetSentence,
  measureResultBytes,
  type ReadOnlyStatementBudget,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "./read-only-budget";
import { assertReadOnlyStatementIsBounded } from "./read-only-guard";
import { unicodeSpaceRefusal } from "./statement-shape";
import { readCount, type StatementAnswer, toQueryResult } from "./values";

// ============================================================================
// Constants
// ============================================================================

/** DuckDB's default schema; a maintenance target with no schema is resolved into it. */
const DEFAULT_SCHEMA = "main";

/** DuckDB's object model, the manifest's `objects`, which the object surface reads (./objects). */
export const DUCKDB_OBJECT_MODEL = composeObjectModel(manifest.engines[0].objects as ObjectModel);

/**
 * The refusal of an open handed no admitted file: Studio admits the file a DuckDB connection opens before it opens the
 * session, so an open with none was not built by Studio's host.
 */
const DUCKDB_NO_ADMITTED_FILE =
  "This connection's file was not admitted by Studio: a DuckDB session opens only the file the host admitted for it";

/**
 * The seams a session is built over: its driver's load, the built bundle's unless a test hands another, and the object
 * model its object surface reads, the manifest's (`DUCKDB_OBJECT_MODEL`) unless a test hands another. Every read of the
 * object surface derives its container levels, its kinds and its path shapes from that model and never from a position
 * (standing ruling 5g, #789), so a test pins that by handing the session a declaration DuckDB does not ship (the
 * levels reversed, one level, none) and reading the bound value from the real engine.
 */
export interface DuckDBSessionSeams {
  readonly loadDriver?: () => Promise<DuckDBDriver>;
  readonly objectModel?: ComposedObjectModel;
}

// ============================================================================
// Statement refusals
// ============================================================================

/**
 * DuckDB's own sentence for a write on a database attached read-only, measured on v1.5.5:
 * `Invalid Input Error: Cannot execute statement of type "INSERT" on database "<name>"
 * which is attached in read-only mode!`. Matched as a whole from the start, so the same
 * words echoed inside some other error (a cast of a string literal, say) are not read as
 * it, and the database it names is captured: a refusal on another ATTACHed database is
 * not about the editor's file.
 */
const READ_ONLY_REFUSAL =
  /^Invalid Input Error: Cannot execute statement of type "[^"]+" on database "([^"]+)" which is attached in read-only mode!/;

/**
 * How the engine opens every refusal `enable_external_access: 'false'` raises, measured on
 * v1.5.5-r.5: a file read or write ("Cannot access file"), `INSTALL` and `CREATE SECRET`
 * ("Cannot access directory"), `LOAD` and `SET temp_directory`.
 */
const PERMISSION_REFUSAL_PREFIX = "Permission Error:";

/**
 * The reason put in front of such a refusal on an editor handle opened with file access denied (the
 * non-admin DuckDB file-access change). The engine says only that file system operations are "disabled
 * by configuration", which reads like a server fault to the user and tells the operator nothing about
 * why, so the handle's posture is named the way the read-only reason is for an unwritable file
 * (#1405).
 *
 * It is worded around the HANDLE, not Studio's roles alone, because the handle opens denied in three
 * cases: a non-admin role, every role on a connection a non-admin role can use, and a library embedder
 * of `@libredb/studio/providers` that built the provider without passing
 * `{ allowExternalFileAccess: true }` (fail closed). The last caller has no admin/non-admin model, so
 * the opt-in is named rather than a role policy it cannot act on.
 */
const FILE_ACCESS_DENIED_REASON =
  "File and network access is off on this DuckDB connection: the handle was opened with external access denied, which Studio does for every role but admin and for any connection a non-admin role can use, and which an embedder overrides by passing { allowExternalFileAccess: true }";

/**
 * A file's size in bytes, or `undefined` when it cannot be stat'd - a `.wal` does not
 * exist at all after a checkpoint, which is an absent file rather than an empty one.
 */
function fileSizeOrUndefined(file: string): number | undefined {
  try {
    return fs.statSync(file).size;
  } catch {
    return undefined;
  }
}

// ============================================================================
// DuckDB session
// ============================================================================

/**
 * One open session: the handle on the admitted file, the posture it was opened under and the run ids in flight. The
 * record (./provider.ts) builds one per open and calls its methods for each call the manifest offers.
 */
export class DuckDBSession {
  private client: DuckDBClient | null = null;
  /** Whether the session holds an open handle: set by `connect`, cleared by `disconnect`. */
  private connected = false;
  /** The file Studio admitted, an absolute path or `:memory:`. */
  private readonly dbPath: string;
  /** The driver's load, which `openDuckDBClient` calls at the open. */
  private readonly loadDriver: (() => Promise<DuckDBDriver>) | undefined;
  /** The object model the object surface reads: the manifest's unless the seams hand another. */
  private readonly objectModel: ComposedObjectModel;
  /**
   * The editor's file and its catalog name, when it was opened read-only because this
   * process cannot write it (#1405). The name is what DuckDB's refusal quotes.
   */
  private unwritableFile: { path: string; catalog: string } | null = null;

  /** True when this instance was opened under the agent read-only profile. */
  private readonly readOnlyProfile: boolean;

  /**
   * True when the editor handle must open with `enable_external_access: 'false'` (non-admin DuckDB file access):
   * the posture for every role but admin, and for an admin too on a seed a non-admin role can
   * use (one writer per file). Derived once in the constructor from the open's policy, which
   * Studio's host derives server-side, and NEVER from the connection's fields, which are
   * caller-supplied. The agent read-only profile
   * already closes file access through `readOnly`, so this stays false there and does not
   * double up.
   */
  private readonly denyExternalAccess: boolean;

  /**
   * Client-supplied run ids currently in flight, so `cancelQuery` can tell "I
   * never started that" from "I interrupted it". DuckDB holds one connection, so the
   * set is at most one deep in practice; it is a set rather than a field so a
   * cancellation for a token that already finished answers false instead of
   * interrupting whatever started next.
   */
  readonly runningRunIds = new Set<string>();

  /**
   * @throws {DatabaseConfigError} For an open handed no admitted file.
   */
  constructor(ctx: OpenContext, seams: DuckDBSessionSeams = {}) {
    if (ctx.admittedFile === undefined) throw new DatabaseConfigError(DUCKDB_NO_ADMITTED_FILE);
    this.dbPath = ctx.admittedFile;
    this.loadDriver = seams.loadDriver;
    this.objectModel = seams.objectModel ?? DUCKDB_OBJECT_MODEL;
    this.readOnlyProfile = ctx.policy.readOnly;
    // Deny the editor handle's file and network reach unless Studio's posture allowed it. `readOnly` already closes
    // file access and keeps precedence, so an agent handle does not also carry this (it would be redundant).
    this.denyExternalAccess = !ctx.policy.readOnly && !ctx.policy.allowExternalFileAccess;
  }

  /**
   * The resolved target: `:memory:` verbatim, or an absolute filesystem path, as Studio admitted it
   * (`OpenContext.admittedFile`): `database` resolved against Studio's working directory, with a NUL byte and Studio's
   * own storage files refused there. An open handed no admitted file is refused by name.
   *
   * Deliberately the admitted file and NOTHING else: DuckDB's own extra spellings - `md:` for MotherDuck, `s3://`,
   * `:memory:named` - are NOT handled: this provider is local files only, and each of those resolves into a relative
   * filesystem path, which is a worse answer than none.
   */
  private getDatabasePath(): string {
    return this.dbPath;
  }

  /**
   * @throws {DatabaseConfigError} When the session holds no open handle.
   */
  private ensureConnected(): void {
    if (!this.connected) throw new DatabaseConfigError("Provider is not connected. Call connect() first.");
  }

  /** `run`'s result and the whole milliseconds it took. */
  private async measureExecution<T>(run: () => Promise<T>): Promise<{ result: T; executionTime: number }> {
    const startTime = performance.now();
    const result = await run();
    return { result, executionTime: Math.round(performance.now() - startTime) };
  }

  /** An identifier in DuckDB's double quotes, an embedded double quote doubled. */
  private escapeIdentifier(identifier: string): string {
    return `"${identifier.replaceAll('"', '""')}"`;
  }

  public async connect(): Promise<void> {
    if (this.client) return;

    try {
      const dbPath = this.getDatabasePath();

      if (this.readOnlyProfile) {
        this.client = await this.connectReadOnly(dbPath);
        this.connected = true;
        return;
      }

      if (dbPath !== MEMORY_TARGET) {
        // One level at a time: Node's recursive mkdir never returns for a folder under /proc.
        // A refused folder is the open failure it causes, so it reads like every other one.
        try {
          createMissingDirectories(path.dirname(dbPath));
        } catch (error) {
          throw describeOpenFailure(error, dbPath, false);
        }
      }

      // An existing file this process cannot write, or whose directory it cannot write, is
      // opened read-only rather than left to fail (#1404): a read-write open of an
      // unwritable file answers "Permission denied" and reads nothing at all, and one in an
      // unwritable directory fails its first commit on the `.wal` it cannot create.
      const unwritableFile = isUnwritableExistingFile(dbPath);
      // The denied editor posture rides on `denyExternalAccess`: a writable handle with
      // `enable_external_access: 'false'`, composed with `access_mode: 'READ_ONLY'` when the
      // file is also unwritable. A full-reach editor passes neither (non-admin DuckDB file access).
      this.client = await openDuckDBClient(
        dbPath,
        { readOnly: false, unwritableFile, denyExternalAccess: this.denyExternalAccess },
        this.loadDriver,
      );
      // Set on every open, never carried over from an earlier handle on this provider.
      this.unwritableFile = null;
      if (unwritableFile) {
        const [{ name }] = (await this.client.run("SELECT current_database() AS name")).rows as { name: string }[];
        this.unwritableFile = { path: dbPath, catalog: name };
      }
      this.connected = true;
    } catch (error) {
      // Typed refusals keep their own identity: wrapping them would strip the config
      // diagnosis, the profile's deny reason code, or the lock holder's PID.
      throw mapDuckDBError(error);
    }
  }

  /**
   * Open the agent read-only handle.
   *
   * No directory is created and no file is: a read-only open of a missing database is
   * refused by the engine itself ("Cannot open database ... in read-only mode: database
   * does not exist"), which is precisely the property that makes this handle safe, and
   * `driver.ts` turns that sentence into an actionable one.
   *
   * An in-memory target is refused outright. A read-only open of `:memory:` yields a
   * fresh, empty, anonymous database - there is nothing in it to read - so vending it
   * would hand the agent a silently useless target rather than an error.
   *
   * It is its own handle, never the writer an editor session of this process holds on the
   * file: Linux and macOS open it beside that writer, and Windows refuses the open, which
   * `driver.ts` answers in a plain sentence (`describeOpenFailure`) saying the file is open
   * read-write in the editor and what to do.
   */
  private async connectReadOnly(dbPath: string): Promise<DuckDBClient> {
    if (dbPath === MEMORY_TARGET) {
      throw new ExecutionProfileError(
        "The agent read-only execution profile cannot target an in-memory DuckDB database: a read-only handle on :memory: opens an empty database with nothing to read",
        "PROFILE_UNSUPPORTED_TARGET",
      );
    }

    return openDuckDBClient(dbPath, { readOnly: true }, this.loadDriver);
  }

  public async disconnect(): Promise<void> {
    if (this.client) {
      try {
        this.client.close();
      } finally {
        // Cleared whatever close() raised. It closes the engine handle before it removes the private
        // temp directory, so a removal that fails (EACCES, or EBUSY on Windows) must not leave this
        // provider marked connected on a closed client: connect() would return early on it and the
        // handle could never be reopened. The error still reaches the caller.
        this.client = null;
        this.runningRunIds.clear();
        this.connected = false;
      }
    }
  }

  // ==========================================================================
  // Query execution
  // ==========================================================================

  /**
   * The statement's leading keyword as DuckDB reads it, or `undefined` when the text
   * opens with something that is not one. Only used to tell a write acknowledgement
   * from a projection - see `values.ts`.
   */
  private leadingKeyword(sql: string): string | undefined {
    return readLeadingKeyword(sql, DUCKDB_GRAMMAR)?.keyword;
  }

  /**
   * One statement on the connection. A Unicode space DuckDB reads as a space and Studio's reader does not is refused
   * before the engine reads the statement (`unicodeSpaceRefusal`, which `queryReadOnly` applies too), so the statement
   * that runs is the one the confirmation gate and the row limiter read.
   */
  public async query(sql: string, params?: unknown[], queryId?: string): Promise<StatementAnswer> {
    this.ensureConnected();
    const refusal = unicodeSpaceRefusal(sql);
    if (refusal !== undefined) throw new QueryError(refusal);

    if (queryId) this.runningRunIds.add(queryId);
    try {
      const { result, executionTime } = await this.measureExecution(async () => {
        try {
          return await this.client!.run(sql, params);
        } catch (error) {
          const mapped = mapDuckDBError(error);
          // The engine's refusal names the read-only mode but not why the editor is in
          // it, so the reason is put in front of it (#1405), as the SQLite provider does,
          // and only when the refused database is the editor's own file.
          const refusedCatalog = READ_ONLY_REFUSAL.exec(mapped.message)?.[1];
          if (this.unwritableFile !== null && refusedCatalog === this.unwritableFile.catalog) {
            throw new QueryError(
              `DuckDB database ${this.unwritableFile.path} is open read-only because this process cannot write the file or its directory: ${mapped.message}`,
            );
          }
          // The same for the file-access posture (non-admin DuckDB file access): only on a handle opened with file
          // access denied, and only for the engine's permission refusals.
          if (this.denyExternalAccess && mapped.message.startsWith(PERMISSION_REFUSAL_PREFIX)) {
            throw new QueryError(`${FILE_ACCESS_DENIED_REASON}: ${mapped.message}`);
          }
          throw mapped;
        }
      });

      return toQueryResult(result, executionTime, this.leadingKeyword(sql));
    } finally {
      if (queryId) this.runningRunIds.delete(queryId);
    }
  }

  /**
   * End a transaction a statement left open on this connection (D71).
   *
   * DuckDB holds ONE connection here (see `DuckDBClient`), so a transaction a script
   * opened and did not finish stays open on the handle every later request on the session
   * borrows, and Studio's host keeps a session per connection for as long as it is used.
   * Measured 2026-09-13 through the product's own routes on v1.5.5, the loss was SILENT:
   * the next user's INSERT answered HTTP 200 and read its own row back, and a later
   * ROLLBACK discarded it with no error at any point.
   *
   * The ask and the act are one call because on this engine they cannot be separated:
   * v1.5.5 publishes no transaction-state reading, so the engine's refusal of the
   * ROLLBACK is the answer. `client.endOpenTransaction()` carries that measurement and
   * raises anything that is not that refusal.
   *
   * THE SCOPE OF THE CALL IS NOT READ HERE, deliberately (D87). It
   * exists so a provider that borrows a DIFFERENT pooled client per call can name the one the
   * caller's own statements ran on; this provider holds ONE connection for its whole life, so
   * there is no other client to name. A signature that took it and did nothing with it would only
   * suggest the question had been considered per call, which it has not.
   *
   * WHAT THAT DOES NOT MEAN: that the transaction ended here is the caller's own. One connection shared by every
   * request on this stored connection is what makes another request's transaction REACHABLE, not
   * what puts it out of reach - the paragraph above measures that sharing from the other side. The
   * act here is an unconditional `ROLLBACK` whose refusal is the reading, and a refusal cannot say
   * WHOSE transaction it found, so a request whose own statements left nothing open still discards
   * a concurrent request's. That is the D87 shape on a single connection and it is NOT closed:
   * closing it needs the transaction owned by a scope rather than by a client, which is a design
   * change and not a parameter.
   */
  public async endOpenQueryTransaction(): Promise<"none" | "rolled-back"> {
    this.ensureConnected();

    return (await this.client!.endOpenTransaction()) ? "rolled-back" : "none";
  }

  /**
   * Stop the statement this connection is running, named by the CLIENT's token.
   *
   * `false` means nothing was recorded under this token, so there is nothing here to
   * cancel. `true` means the interrupt was delivered - measured, it stops a running
   * scan with "INTERRUPT Error: Interrupted!" and leaves the connection usable for the
   * next statement.
   *
   * A failure answers `false` rather than being thrown, as the legacy provider answered it: this
   * is called from a UI affordance whose whole purpose is to
   * stop something, and an error dialog on top of a query that is still running helps
   * nobody.
   */
  public async cancelQuery(queryId: string): Promise<boolean> {
    if (!this.runningRunIds.has(queryId) || this.client === null) return false;

    try {
      this.client.interrupt();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Execute exactly one statement under BOTH read-only controls (#328).
   *
   * The order is fixed and each step is load-bearing:
   *
   * 1. `assertReadOnlyBudget` - the shared fail-closed budget check, identical on every
   *    provider that implements this method.
   * 2. The profile check - a writable handle has no boundary to enforce, so running the
   *    statement there would be exactly the fail-open this layer exists to prevent.
   * 3. `unicodeSpaceRefusal` - the refusal `query` makes too, of a Unicode space DuckDB
   *    reads as a space and Studio's readers do not, so the statement the guard below
   *    reads is the one the engine parses. A `RefusedBeforeSendError` here, as every
   *    refusal of this path before the engine is.
   * 4. `assertReadOnlyStatementIsBounded` - the statement guard, BEFORE the engine, for
   *    the forms `access_mode` does not refuse. This is the one step with no equivalent
   *    in `sqlite.ts`, where `PRAGMA query_only` covers the same ground engine-side;
   *    DuckDB has no such pragma, so the boundary has to be drawn here.
   * 5. The engine, which owns "no writes to this database" and is re-asserted by
   *    construction rather than per statement: `access_mode` is fixed at OPEN and no
   *    statement can change it (unlike `PRAGMA query_only`, which is why sqlite
   *    re-asserts).
   * 6. The result budgets - rows, then bytes, then time.
   *
   * `client.run()` issues ONE `runAndReadAll`, which executes only the FIRST statement
   * of a multi-statement string (measured: `"SELECT 1 AS a; SELECT 2 AS b"` answers
   * `[{"a":1}]`). Rejecting multi-statement input is the policy pipeline's job; this
   * method guarantees the tail is never executed - and the guard above reads the whole
   * string anyway, so a forbidden form hiding in that tail is still refused.
   */
  public async queryReadOnly(sql: string, budget: ReadOnlyStatementBudget): Promise<StatementAnswer> {
    this.ensureConnected();
    assertReadOnlyBudget(budget);
    if (!this.readOnlyProfile) {
      throw new QueryError("Read-only execution requires a provider opened under the agent read-only profile");
    }
    const refusal = unicodeSpaceRefusal(sql);
    if (refusal !== undefined) throw new RefusedBeforeSendError(refusal);
    assertReadOnlyStatementIsBounded(sql);

    const { result, executionTime } = await this.measureExecution(async () => {
      try {
        return await this.client!.run(sql);
      } catch (error) {
        throw mapDuckDBError(error);
      }
    });

    if (result.rows.length > budget.maxResultRows) {
      throw new RowBudgetRefusal(rowBudgetSentence(result.rows.length, budget.maxResultRows));
    }
    const resultBytes = measureResultBytes(result.rows);
    if (resultBytes > budget.maxResultBytes) {
      throw new ByteBudgetRefusal(byteBudgetSentence(resultBytes, budget.maxResultBytes));
    }
    // DuckDB has no statement-level timeout setting, so the budget's timeout is a
    // post-execution deadline here: an overrunning statement is not preempted, but its
    // result is refused rather than returned as if it had been within budget. The
    // engine CAN be interrupted (`cancelQuery`), and wiring the deadline to that is
    // recorded as follow-up work in `docs/providers/duckdb.md` rather than claimed.
    if (executionTime > budget.statementTimeoutMs) {
      throw new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: ${executionTime}ms > ${budget.statementTimeoutMs}ms allowed`);
    }

    return toQueryResult(result, executionTime, this.leadingKeyword(sql));
  }

  // ==========================================================================
  // The object surface (#789)
  // ==========================================================================

  /** One catalog read, with DuckDB's own refusal mapped and quoting the statement it sent. */
  private async runObjectRows<T>(sql: string, params?: readonly (string | number)[]): Promise<T[]> {
    try {
      const result = params === undefined ? await this.client!.run(sql) : await this.client!.run(sql, [...params]);
      return result.rows as unknown as T[];
    } catch (error) {
      throw mapDuckDBError(error);
    }
  }

  /**
   * The containers at `parent`: the catalogs this connection can address, or one
   * catalog's schemas.
   *
   * The top level is `duckdb_databases()` and not "the file this connection named", which
   * is the whole point of the level: `ATTACH` puts another database in the same session
   * and a three-part name reaches into it, so a DuckDB connection routinely holds more
   * than one catalog. `system` and `temp` are excluded by the engine's own `internal`
   * flag - see `CATALOGS_SQL`.
   *
   * The nested read binds the CALLER's catalog. It is a bound string here rather than a
   * three-part name, so the failure a bad implementation gets is an empty folder rather
   * than a syntax error: a provider that read `current_database()` instead would answer
   * the connected catalog's schemas under every ATTACHed database and look healthy.
   *
   * Below the last declared level the answer is `[]` rather than a refusal, because
   * "nothing nests under a schema" is a true statement about DuckDB and not a caller
   * mistake. The depth is `containerDepth()` for the reason standing ruling 5g gives.
   */
  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    this.ensureConnected();
    const capabilities = this.objectModel;
    const parentPath = parent ?? [];
    // `Container.level` is the index into `containerLevels`, so a container listed under a
    // parent of depth d sits at level d. Derived from the parent rather than written twice
    // as a literal 0 and 1.
    const level = parentPath.length;

    if (level === 0) {
      const rows = await this.runObjectRows<CatalogRow>(CATALOGS_SQL);
      return rows.map((row) => ({
        path: [row.database_name],
        name: row.database_name,
        level,
        isSessionDefault: row.is_session_default === true,
      }));
    }
    if (level >= containerDepth(capabilities)) return [];

    const catalog = parentCatalog(capabilities, parentPath);
    const rows = await this.runObjectRows<SchemaNameRow>(SCHEMAS_SQL, [catalog]);
    return rows.map((row) => ({
      path: [...parentPath, row.schema_name],
      name: row.schema_name,
      level,
      // Marked at THIS level too, not only at the catalog. Standing ruling 5a2 (#789):
      // first paint walks the chain to the session default at the DEEPEST declared level,
      // so a two-level engine that marked only its catalogs would open a database and
      // stop there, having read no counts at all. Only the session's own catalog carries
      // a marked schema - `current_schema()` names a schema in `current_database()` - so
      // an ATTACHed catalog answers false for every row, which is the truth.
      isSessionDefault: row.is_session_default === true,
    }));
  }

  /**
   * How many objects of each declared kind one container holds, in one round trip.
   *
   * Three outcomes, and `KindCount` keeps all three apart. A kind the statement answered
   * for carries its count. A kind it did not carries `{ count: 0 }`, because it was seeded
   * before the read. A kind whose read was refused carries DuckDB's own sentence, so the
   * object browser can say why a folder has no number instead of showing a zero nobody
   * measured.
   *
   * A catalog-level count is the whole catalog and a schema-level one is that schema, and
   * on this engine the first really is the sum of the second over the schemas
   * `listContainers` lists: every DuckDB object of every declared kind belongs to a schema,
   * so there is no base-less row of the sort an Oracle or SQL Server trigger has.
   *
   * The statement is built BEFORE the try. A kind declared with no catalog function behind
   * it is a DECLARATION defect, and reporting it as `{ unavailable }` would render it as
   * the engine refusing a read.
   */
  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    this.ensureConnected();
    const capabilities = this.objectModel;
    const read = containerRead(capabilities, container);
    const declared = declaredKinds(capabilities);
    const counts = seedZeroCounts(declared);
    const sql = countsSql(declared, read.bySchema);

    try {
      const rows = await this.runObjectRows<KindCountRow>(sql, read.binds);
      applyKindCounts(counts, rows, readCount);
      return counts;
    } catch (error) {
      // A refused read is never 0. "Out of Memory Error: failed to allocate data of size
      // 32.0 KiB" and "this schema holds no tables" are different facts, and `KindCount`
      // is the type that keeps them apart, so the object browser can say WHY a folder has
      // no number instead of showing a zero nobody measured. DuckDB's sentence is carried
      // verbatim: `mapDuckDBError` has already given it this product's typing, and the
      // text a person reads here is the engine's own.
      const reason = error instanceof Error ? error.message : String(error);
      return Object.fromEntries(declared.map((kind) => [kind.id, { unavailable: reason } as KindCount]));
    }
  }

  /**
   * The objects of one kind in one container, names only.
   *
   * Ordering is done here rather than with an `ORDER BY`, so one rule covers all four
   * kinds: four `ORDER BY` clauses are four chances to disagree, and a code-point sort over
   * the produced PATH is what keeps a catalog-level listing grouped by schema.
   */
  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    this.ensureConnected();
    const capabilities = this.objectModel;
    const read = containerRead(capabilities, container);
    // Two questions, asked in order, and only the DECLARATION answers the first. Deciding
    // "is this kind declared" from whether a statement exists would make the two methods
    // disagree, and would report "declares no object kind" about a kind `objectKinds` does
    // declare.
    if (findKind(capabilities, kind) === undefined) {
      throw new QueryError(`DuckDB declares no object kind "${kind}"`);
    }
    const rows = await this.runObjectRows<ObjectRow>(listObjectsSql(kind, read.bySchema), read.binds);
    return rows
      .map((row) => listedObject(capabilities, read.catalog, kind, row))
      .sort((left, right) => comparePaths(left.path, right.path));
  }

  /**
   * Columns, indexes and foreign keys for one object of one KIND.
   *
   * The kind decides everything and nothing here reads the name to work out what it is
   * holding. Only the two relation kinds have any of the three, so a macro and a sequence
   * answer three empty arrays without a round trip - a true fact about those kinds rather
   * than a failed read, and a macro's parameters are Phase 2's job.
   *
   * Without the kind the same answer would come out by accident, and on this engine that
   * accident is reachable rather than theoretical. Measured on DuckDB v1.5.5, a table, a
   * sequence and a macro can all be called `overlap` in one schema
   * (`CREATE SEQUENCE overlap` and `CREATE MACRO overlap(x)` both succeed while the table
   * exists; only `CREATE VIEW overlap` is refused), so a read keyed on the name alone would
   * hand the sequence the table's columns.
   */
  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    this.ensureConnected();
    const capabilities = this.objectModel;
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`DuckDB declares no object kind "${kind}"`);
    }

    const read = objectRead(capabilities, spec, path);

    if (spec.role !== "relation") {
      return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
    }

    const columnRows = await this.runObjectRows<ColumnRow>(OBJECT_COLUMNS_SQL, read.binds);
    if (columnRows.length === 0) {
      // Measured: `CREATE TABLE t ()` is `Parser Error: Table must have at least one
      // column!` and a view over an empty selection list is a parser error too, so a
      // relation with no column row is a relation that is not there. Answering
      // `{ columns: [] }` would render a dropped table as a table with no columns.
      throw new QueryError(`No column row for ${path.join(".")}`);
    }
    const primaryKeyRows = await this.runObjectRows<PrimaryKeyRow>(OBJECT_PRIMARY_KEY_SQL, read.binds);
    const foreignKeyRows = await this.runObjectRows<ForeignKeyRow>(OBJECT_FOREIGN_KEYS_SQL, read.binds);
    const indexRows = await this.runObjectRows<IndexRow>(OBJECT_INDEXES_SQL, read.binds);

    return objectDetailFromRows(path, read.schema, {
      columns: columnRows,
      primaryKey: primaryKeyRows,
      foreignKeys: foreignKeyRows,
      indexes: indexRows,
    });
  }

  /**
   * Columns, indexes and foreign keys for EVERY object of one kind in one container (#789).
   *
   * FIVE round trips for a whole folder, constant in the number of objects: the target read
   * plus the four detail reads, each of which is `describeObject()`'s own statement with the
   * schema-and-name pair replaced by a join against the target. The caller's alternative was
   * one `describeObject` per object, which is four statements each.
   *
   * The four guards are asked in the same order the reference implementation asks them, and
   * each one is a different fact:
   *   1. a kind this engine does not declare RAISES, naming the engine and the kind. An
   *      empty batch would be a claim about the container; an undeclared kind is a fact
   *      about DuckDB.
   *   2. the container path is resolved by `containerRead`, the same reader `listObjects`
   *      uses, so both the depth and the segment-to-level mapping come from the declaration
   *      (standing ruling 5g).
   *   3. a `limit` that is not a positive whole number raises rather than clamping: a 0
   *      would answer nothing while reporting a truncation nobody asked for.
   *   4. a kind with no columns answers `{ details: [] }` with NO round trip. On DuckDB that
   *      is `macro` and `sequence` - measured, `duckdb_columns()` holds no row for either -
   *      which is the same fact `describeObject` answers as three empty arrays.
   *
   * The bound is the CALLER's. `limit + 1` reaches the target's `LIMIT`, the extra object is
   * dropped and `truncated` carries the caller's own limit; an unbounded call can never
   * report truncation, and nothing here caps the columns of an object.
   *
   * A CATALOG-level container spans every schema under it, so the target carries the SCHEMA
   * of each object and the paths are built from the row rather than from the container -
   * `listedObject` again, the same rule `listObjects` builds its paths with.
   */
  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    this.ensureConnected();
    const capabilities = this.objectModel;
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`DuckDB declares no object kind "${kind}"`);
    }
    const read = containerRead(capabilities, container);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new QueryError(`A DuckDB bulk column read limit must be a positive whole number, received ${limit}`);
    }
    if (spec.role !== "relation") return { details: [] };

    const bounded = limit !== undefined;
    const binds = bounded ? [...read.binds, limit + 1] : read.binds;
    const of = (row: { schema_name: string; table_name: string }): string =>
      `${row.schema_name}\u0000${row.table_name}`;

    const targets = await this.runObjectRows<ObjectRow>(bulkTargetSql(kind, read.bySchema, bounded), binds);
    const truncated = bounded && targets.length > limit;
    // The extra object the `limit + 1` bound brought back is dropped here, so its rows in
    // the four maps below are simply never read.
    const described = truncated ? targets.slice(0, limit) : targets;

    const columns = groupByObject(
      await this.runObjectRows<OfObject<ColumnRow>>(bulkColumnsSql(kind, read.bySchema, bounded), binds),
      of,
    );
    const primaryKey = groupByObject(
      await this.runObjectRows<OfObject<PrimaryKeyRow>>(bulkPrimaryKeySql(kind, read.bySchema, bounded), binds),
      of,
    );
    const foreignKeys = groupByObject(
      await this.runObjectRows<OfObject<ForeignKeyRow>>(bulkForeignKeysSql(kind, read.bySchema, bounded), binds),
      of,
    );
    const indexes = groupByObject(
      await this.runObjectRows<OfObject<IndexRow>>(bulkIndexesSql(kind, read.bySchema, bounded), binds),
      of,
    );

    const details = described
      .map((row) => {
        const key = of({ schema_name: row.schema_name, table_name: row.name });
        return objectDetailFromRows(listedObject(capabilities, read.catalog, kind, row).path, row.schema_name, {
          columns: columns.get(key) ?? [],
          primaryKey: primaryKey.get(key) ?? [],
          foreignKeys: foreignKeys.get(key) ?? [],
          indexes: indexes.get(key) ?? [],
        });
      })
      .sort((left, right) => comparePaths(left.path, right.path));

    return truncated ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
  }

  /**
   * One object's definition text, as DuckDB rebuilds it from its own catalog (#789).
   *
   * EVERY DECLARED KIND CAN ANSWER, and no kind here declares nothing: `duckdb_tables()`,
   * `duckdb_views()` and `duckdb_sequences()` each publish a `sql` column and
   * `duckdb_functions()` publishes `macro_definition`, so this engine's row in #789 has an
   * empty "declares nothing" half.
   *
   * `origin` IS `regenerated` FOR ALL FOUR, and that is measured rather than assumed.
   * `CREATE TABLE main.customers (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, note
   * VARCHAR DEFAULT 'none')` reads back as `CREATE TABLE customers(id INTEGER PRIMARY KEY,
   * "name" VARCHAR NOT NULL, note VARCHAR DEFAULT('none'));` on v1.5.5: the schema
   * qualification is gone, `name` is quoted, the default is parenthesised, and on the
   * neighbouring table an inline `REFERENCES` comes back as a table-level `FOREIGN KEY`
   * clause. None of that is the author's bytes. SQLite is the engine where `stored` has a
   * producer; claiming it here would make the caption's distinction decoration.
   *
   * `form` IS PER KIND AND THE MACRO IS THE EXCEPTION, deliberately. A table, a view and a
   * sequence each answer a statement ending in `;` that runs as given, so they are
   * `complete`. A macro answers a BODY - `(x + 1)` for a scalar macro, `SELECT * FROM
   * analytics.events LIMIT n` for a table macro - because DuckDB publishes no `CREATE
   * MACRO` statement anywhere, so it is `partial` and the Source caption says what that
   * means. Assembling a statement out of `parameters` would show a user something the
   * engine never published, which they might copy and run; Phase 3 assembles, per the rule
   * that the provider builds the statement and core never does. `objects.ts` carries the
   * whole argument beside the record that decides it.
   *
   * NO REFUSAL IS REACHABLE HERE, and it is a measured CANNOT rather than an omission.
   * Measured on v1.5.5: zero `duckdb_tables()` rows, zero of 47 `duckdb_views()` rows, zero
   * `duckdb_sequences()` rows and zero of 136 macros carry a NULL or whitespace-only text,
   * and even `CREATE MACRO no_body() AS NULL` publishes the four characters `NULL`. The
   * blank arm exists anyway, because an empty definition must never reach an editor as a
   * definition, and it says which SHAPE produced it, one sentence per arm of
   * `blankDefinitionShape()` in `objects.ts`, which is the list. That measurement reaches
   * only the two shapes that are facts about the ROW, a NULL and a text holding no
   * non-whitespace character. The other two are facts about the READ, a reply carrying no
   * such column at all and the driver handing that column back as something other than a
   * text, and no scan of the engine's own rows could have observed either of those.
   *
   * ABSENCE RAISES, and on this engine it is the ONLY failure the read has. A missing name
   * answers ZERO ROWS rather than a row carrying nothing, and no rows says nothing of that
   * name is there under that kind, which is a different fact from "the definition cannot be
   * read". The message names the object AND its container, because on a two-level engine
   * the same name in the neighbouring catalog is a real object and the caller needs to know
   * which one was looked for.
   *
   * THE KIND IS A REQUIRED ARGUMENT AND THIS ENGINE IS ONE OF THE THREE REASONS IT IS.
   * Measured on v1.5.5 and held by `tests/fixtures/object-fixture/01-object-fixture.sql`: a table, a
   * sequence and a macro can all be called `overlap` in one schema, so a read keyed on the
   * path alone answers one of the three at random.
   *
   * NOTHING HERE IS POSITIONAL (standing ruling 5g). The three binds and the container
   * names in the message all come from `objectRead()`, the same reader `describeObject`
   * uses, so the Source tab and the detail pane cannot disagree about what a path
   * addresses. A declaration with its two levels SWAPPED is driven all the way to a bound
   * value in this provider's suite, which is what a declaration that merely matches the
   * real one cannot do.
   */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    this.ensureConnected();
    const capabilities = this.objectModel;
    const spec = requireSourceKind(capabilities, kind, { displayName: "DuckDB" });

    const read = objectRead(capabilities, spec, path);
    const sql = objectSourceSql(kind);
    const rows = await this.runObjectRows<ObjectSourceRow>(sql, read.binds);
    const row = rows[0];
    if (row === undefined) {
      throw new QueryError(`No DuckDB ${kind} named ${read.name} in ${read.catalog}.${read.schema}`);
    }

    const definition = row.definition;
    if (typeof definition !== "string" || definition.trim() === "") {
      return {
        path: [...path],
        kind,
        parts: [
          {
            id: "definition",
            label: "Definition",
            unavailable: blankDefinitionReason(
              blankDefinitionShape(row),
              kind,
              objectSourceColumn(kind),
              read.name,
              typeof definition,
            ),
          },
        ],
      };
    }

    const bounded = applySourceBound(definition, limit);
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: "definition",
          label: "Definition",
          text: bounded.text,
          language: spec.sourceLanguage,
          form: objectSourceForm(kind),
          // Both read off the per-kind record in `objects.ts`, beside the statement they
          // describe. `origin` was a literal here until the #789 fix round, which made the
          // two halves of one per-kind fact live in two places: a fifth kind whose text
          // really were stored bytes would have been declared with its column and its form
          // and silently kept this literal.
          origin: objectSourceOrigin(kind),
          ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
        },
      ],
    };
  }

  // ==========================================================================
  // Health & monitoring
  // ==========================================================================

  /**
   * The database's files as the filesystem measures them, for the readings that fall back
   * to them when the engine answers 0 (#1449, see `withFileSizes`). `undefined` for an
   * in-memory database, which has no file.
   */
  private readFileSizes(): DuckDBFileSizes | undefined {
    const dbPath = this.getDatabasePath();
    if (dbPath === MEMORY_TARGET) return undefined;
    return { mainBytes: fileSizeOrUndefined(dbPath), walBytes: fileSizeOrUndefined(`${dbPath}.wal`) };
  }

  public async getHealth(): Promise<HealthInfo> {
    this.ensureConnected();
    return readHealth(this.client!, this.readFileSizes());
  }

  public async getOverview(): Promise<DatabaseOverview> {
    this.ensureConnected();
    return readOverview(this.client!, this.readFileSizes());
  }

  public async getTableStats(): Promise<TableStats[]> {
    this.ensureConnected();
    return readTableStats(this.client!);
  }

  public async getIndexStats(): Promise<IndexStats[]> {
    this.ensureConnected();
    return readIndexStats(this.client!);
  }

  public async getStorageStats(): Promise<StorageStats[]> {
    this.ensureConnected();
    return readStorageStats(this.client!, this.readFileSizes());
  }

  // ==========================================================================
  // Maintenance
  // ==========================================================================

  /**
   * A maintenance target as a schema-qualified, quoted identifier. A bare name is
   * resolved into `main`, DuckDB's default schema; `schema.table` is quoted part by part.
   */
  private qualifyMaintenanceTarget(target: string, container?: string): string {
    // A caller-supplied container is authoritative: `main` is only the fallback for a name
    // that arrives without one, and a container can itself contain a dot.
    if (container) {
      return this.escapeIdentifier(container) + "." + this.escapeIdentifier(target);
    }
    if (target.includes(".")) {
      return target
        .split(".")
        .map((part) => this.escapeIdentifier(part))
        .join(".");
    }
    return `${this.escapeIdentifier(DEFAULT_SCHEMA)}.${this.escapeIdentifier(target)}`;
  }

  public async runMaintenance(
    type: MaintenanceOperation,
    target?: string,
    container?: string,
  ): Promise<MaintenanceRunAnswer> {
    this.ensureConnected();

    const { result, executionTime } = await this.measureExecution(async () => {
      const qualified = target ? this.qualifyMaintenanceTarget(target, container) : "";
      let sql = "";

      switch (type) {
        case "vacuum":
          sql = target ? `VACUUM ${qualified}` : "VACUUM";
          break;
        case "analyze":
          sql = target ? `ANALYZE ${qualified}` : "ANALYZE";
          break;
        case "optimize":
          // DuckDB's `optimize` is CHECKPOINT: it flushes the write-ahead log into the
          // database file and is the operation that actually reclaims space here. It
          // takes no object, which is why its spec declares `perEntity: false` - a
          // target reaching this branch would be silently ignored, so it is refused
          // instead.
          if (target) {
            throw new QueryError(
              `DuckDB's ${type} operation is CHECKPOINT, which runs over the whole database and takes no target`,
            );
          }
          sql = "CHECKPOINT";
          break;
      }

      // Unsupported types fall through the switch with sql left empty. A `default:`
      // label is deliberately avoided here: bun's coverage emits a 0-hit line record
      // for `default:` that no runtime execution ever credits, which permanently
      // poisons the merged lcov report.
      if (!sql) {
        throw new QueryError(
          `DuckDB does not support the ${type} maintenance operation: REINDEX is a parser error on this engine, and PRAGMA integrity_check and PRAGMA optimize do not exist`,
        );
      }

      try {
        await this.client!.run(sql);
      } catch (error) {
        throw mapDuckDBError(error);
      }
      return { success: true, message: `${type.toUpperCase()} completed successfully` };
    });

    return { success: result.success, executionTime, message: result.message };
  }
}
