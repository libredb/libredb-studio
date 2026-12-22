import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  DatabaseError,
  FacetNotOfferedError,
  markNotSent,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryCancelledError,
  TimeoutError,
} from "@/lib/db/errors";
import { type ProviderTextScrub, withheldProviderError } from "@/lib/db/operations/provider-text";
import { openWithinBudget, queryTimeoutError } from "@/lib/api/editor-query";
import { openProfileReads, type ProfileReads } from "@/lib/api/profile-reads";
import type { ConsoleTarget } from "@/lib/api/session-target";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { writePackageRequest } from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { GeneratorRefusedError, requestFunctionNamed } from "@/lib/db/query-generators";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { objectSegment, quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
import type { ColumnProfile, ProfileData } from "@/lib/export/data-profile";
import { renderValue } from "@/lib/export/csv";

/*
 * THE DATA PROFILE OF ONE OBJECT ON THE PROVIDER HOST CORE.
 *
 * The profile `POST /api/db/profile` (src/app/api/db/profile/route.ts) answers and the providers entry's
 * `readObjectProfile` (src/lib/provider-host/library-admission.ts) answers is this module's: each caller checks its own
 * input, then asks `assertObjectProfileOffered` before anything is opened and `objectProfile` for the profile, handing
 * the open, the record of the run and the answer of a failure as ports of its own.
 *
 * Every engine is served through one open, one gate and one set of reads. The caller's `open` is waited for within the
 * connect budget the record states (`packageConnectBudget`) and while the caller stays (`openWithinBudget`), and a
 * statement timeout the host cannot wait on is refused before the open. Its gate is the record's column profile offer,
 * its statements and its names are read under the target's capabilities (`ConsoleTarget.capabilities`), and its names
 * are quoted by the record's own forms. Every read it sends is one host core execute through the profile's reads
 * (`openProfileReads`, src/lib/api/profile-reads.ts): each statement composed here as the target's composed read,
 * exactly as written, never paged, and the SQL sample as the target's sample read asking a page of five, each under a
 * deadline of its own and the caller's signal. No provider statement member is called. A read past its deadline or a
 * caller that leaves answers a `TimeoutError` or a `QueryCancelledError`, so it ends the profile as `ENDS_PROFILE` ends
 * it.
 *
 * An engine whose dialect row names its package's request functions, a count among them, is profiled over documents
 * (`profileDocuments`): no statement is composed, and exactly the request the package's Generate Query function writes
 * for the object and the one its count function writes are sent, each written on this server with no columns and the
 * scope of an object the tree drew, then each field of the documents the first answers is read at its dotted path and
 * the total is taken from the second.
 *
 * Every failure of the open and of each read is the caller's one answer of the engine's failures (`answer`): Studio's
 * own as themselves, a provider package's in the words its register row grants, so a kind that ends the profile answers
 * its own class and any other failure is one measure's refusal.
 */

/** The most columns one profile reads: each one costs the engine a scan of the table. */
const PROFILED_COLUMN_LIMIT = 20;

/** The most documents one profile of a package-written collection asks its package to sample. */
const PROFILED_DOCUMENT_LIMIT = 1000;

/**
 * A refusal the profile answers in its own sentence: 400 for a request it cannot serve, 422 for a package's request
 * function that declined the object, 502 for one that threw or whose answer was refused.
 */
export class ObjectProfileRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 422 | 502,
  ) {
    super(message);
    this.name = "ObjectProfileRefusal";
  }
}

/**
 * Refuses, before anything is opened, what no profile of `connection` of `engine` can serve.
 *
 * Every read waits on the connection's statement timeout, so one the host cannot wait on is refused first, in the query
 * route's sentence: inside a measure's refusal it would read as every column's. Then the record's offer: the profile
 * runs on the editor's session and writes its names with the forms the engine's record states, which a record offers
 * exactly where Studio can serve it (`EngineOffers.columnProfile`). The record offers the profile only where its
 * language is SQL or its dialect row offers the profile and names a count function (`packageProfileOffer` in
 * src/lib/db/server-catalog-compose.ts), the rule the row menus ask (`offersColumnProfiling` in src/lib/db/types.ts)
 * over the same record, so a language no statement is written in here (#1085) is refused by name.
 *
 * @throws {ObjectProfileRefusal} At 400, with the query route's sentence, for a statement timeout the host cannot wait on.
 * @throws {FacetNotOfferedError} Not-sent, naming the column profile, for an engine whose record offers none.
 */
export function assertObjectProfileOffered(engine: EngineRecord, connection: EngineConnection): void {
  const timeoutError = queryTimeoutError(connection.queryTimeout);
  if (timeoutError !== null) throw new ObjectProfileRefusal(timeoutError, 400);
  if (!engine.offers.columnProfile) {
    const refusal = new FacetNotOfferedError(
      "This connection's engine offers no column profile in this LibreDB Studio, so Studio opened nothing.",
      undefined,
      "console",
      "columnProfile",
    );
    markNotSent(refusal);
    throw refusal;
  }
}

/** What one profile reads of its caller; `assertObjectProfileOffered` was asked of the same engine and connection. */
export interface ObjectProfileRequest {
  readonly engine: EngineRecord;
  /** The connection, read for its read-only mode alone, which a package's request function is told. */
  readonly connection: EngineConnection;
  /** The object's address, one element per segment. */
  readonly path: readonly string[];
  /** The columns to profile, in order; the first `PROFILED_COLUMN_LIMIT` are profiled and the rest are named. */
  readonly columns: readonly string[];
  /** The caller's signal: the open's wait and every read stop when it aborts. */
  readonly caller: AbortSignal;
  /** The route a read's late failures and a provider package's failures are logged under. */
  readonly route: string;
  /** Core's scrub of the connection. */
  readonly scrub: ProviderTextScrub;
  /** The caller's answer of a failure of the open or of a read, thrown in its place. */
  readonly answer: (call: "open" | "execute", error: unknown) => unknown;
  /** Opens the editor's console target of the connection, ending its wait with `wait`. */
  readonly open: (wait: OpenWait) => Promise<ConsoleTarget>;
  /** Runs `run` as one recorded profile run whose statement is `statement`. */
  readonly recorded: <T>(statement: string, run: () => Promise<T>) => Promise<T>;
}

/**
 * `row[name]`, or the field whose name differs from it only in case.
 *
 * An unquoted alias is folded by the engine, and not always to lower case: an engine that
 * folds to upper case answers `TOTAL` for `total`, which made its every profile report 0 rows. The exact name is
 * tried first, so a result holding both `id` and `ID` still reads the one asked for.
 */
function field(row: Record<string, unknown> | undefined, name: string): unknown {
  if (row === undefined) return undefined;
  if (Object.hasOwn(row, name)) return row[name];
  const folded = Object.keys(row).find((key) => key.toLowerCase() === name.toLowerCase());
  return folded === undefined ? undefined : row[folded];
}

/** A MIN or MAX as the text the profiler shows, through the export's own spelling of a value. */
function valueText(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : renderValue(value);
}

/**
 * Why a statement failed, as the user may read it: an engine's own message, which is what the
 * editor shows for the same statement, and nothing from an error this server raised itself.
 * The engine's message is answered through the connection's scrub: one that holds a credential of
 * the connection answers Studio's sentence naming the error's class instead.
 */
function reasonOf(scrub: ProviderTextScrub, error: unknown): string {
  if (!(error instanceof DatabaseError)) return "Could not profile this column";
  return withheldProviderError(scrub, error)?.message ?? error.message;
}

/**
 * The failures that say nothing about the column: the connection, the session or the request
 * itself is gone or out of time, or the credential lacks a privilege the read needs. Asking the
 * next measure would only meet them again, and on a table big enough to reach a statement
 * timeout every retry is another full scan, so they end the whole profile and reach the caller,
 * which answers each with its own status.
 */
const ENDS_PROFILE = [
  ConnectionError,
  AuthenticationError,
  PermissionDeniedError,
  PoolExhaustedError,
  TimeoutError,
  QueryCancelledError,
  DatabaseConfigError,
];

/**
 * `error` as one measure's refusal, the engine's reason for it, or thrown on when it ends the
 * profile. Anything else is read as a refusal, the shape in which a type that does not take an
 * aggregate fails, whichever class its provider raised it as.
 */
function refusalOf(scrub: ProviderTextScrub, error: unknown): string {
  if (ENDS_PROFILE.some((kind) => error instanceof kind)) throw error;
  return reasonOf(scrub, error);
}

/**
 * One column's statistics, in as few statements as the engine allows.
 *
 * Every statement is plain SQL every SQL engine here reads: no cast and no arithmetic,
 * because a cast is dialect syntax (`::text` is one dialect's, and the one statement this
 * route used to send failed on every other engine), and MIN and MAX are read on the
 * column's own type so a number is ordered as a number (ids 1..200 answered `max 99`
 * through the text cast). The null count is worked out here rather than in SQL for the
 * same reason, since a wide-column query language may have no arithmetic on aggregates.
 *
 * Not every type takes every aggregate: an engine may refuse COUNT(DISTINCT) on a
 * large-object type, have no MIN(boolean), or have no COUNT(DISTINCT) at all. So when the one
 * statement fails, each measure is asked on its own and a refused one is reported with
 * the engine's reason, instead of the whole column reading as 0 % null and 0 distinct.
 */
async function profileSqlColumn(
  reads: ProfileReads,
  scrub: ProviderTextScrub,
  table: string,
  name: string,
  column: string,
  totalRows: number,
): Promise<ColumnProfile> {
  const counts = `COUNT(*) AS total_count, COUNT(${column}) AS non_null_count`;
  const distinct = `COUNT(DISTINCT ${column}) AS distinct_count`;
  const range = `MIN(${column}) AS min_value, MAX(${column}) AS max_value`;
  const read = async (projection: string) => (await reads.composed(`SELECT ${projection} FROM ${table}`)).rows[0] ?? {};

  let row: Record<string, unknown>;
  const warnings: string[] = [];
  try {
    row = await read(`${counts}, ${distinct}, ${range}`);
  } catch (error) {
    refusalOf(scrub, error);
    try {
      row = { ...(await read(counts)) };
    } catch (countError) {
      const countRefusal = refusalOf(scrub, countError);
      // A large-object type takes no aggregate at all (two shipped engines refuse it on their
      // large-object types), but IS NULL still
      // reads it, so its nulls are counted in a filter against the table's own total. The
      // other two measures are aggregates too, so they are reported refused for that same
      // reason rather than sent to be refused again.
      let nulls: Record<string, unknown> | undefined;
      try {
        nulls = (await reads.composed(`SELECT COUNT(*) AS null_count FROM ${table} WHERE ${column} IS NULL`)).rows[0];
      } catch (nullError) {
        return { name, totalRows, error: refusalOf(scrub, nullError) };
      }
      const nullCount = field(nulls, "null_count");
      if (nullCount === undefined) return { name, totalRows, error: countRefusal };
      return {
        ...columnFigures(name, { total_count: totalRows, non_null_count: totalRows - Number(nullCount) }),
        warnings: [`Distinct count and min/max: ${countRefusal}`],
      };
    }
    for (const [label, projection] of [
      ["Distinct count", distinct],
      ["Min/max", range],
    ]) {
      try {
        Object.assign(row, await read(projection));
      } catch (measureError) {
        warnings.push(`${label}: ${refusalOf(scrub, measureError)}`);
      }
    }
  }

  return { ...columnFigures(name, row), warnings: warnings.length > 0 ? warnings : undefined };
}

/**
 * A document's field at the dotted `path`, `address.geo.lat` read by walking the nested document: a document read
 * whole stays nested, so a dotted column is never a key of the row, and reading it as one would profile every nested
 * field as 100 % null. A path that crosses a scalar, an array or a missing field is absent, as the field is in that
 * document.
 */
function valueAtPath(row: Record<string, unknown>, path: string): unknown {
  let value: unknown = row;
  for (const segment of path.split(".")) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

/**
 * One field's figures over `documents`, the documents a profile read, with `totalRows` the collection's total. Absent
 * and null are both empty (#1456): a document engine declares no nullability, so counting only the absent ones would
 * make an explicit null a value, and a distinct one. The samples keep the nulls, shown as `NULL` like the SQL profile
 * shows them, and are spelled as the SQL profile spells a value: a subdocument or an array as its JSON.
 */
function documentColumnProfile(
  name: string,
  documents: readonly Record<string, unknown>[],
  totalRows: number,
): ColumnProfile {
  const present = documents.map((row) => valueAtPath(row, name)).filter((value) => value !== undefined);
  const values = present.filter((value) => value !== null);
  const nullCount = documents.length - values.length;
  return {
    name,
    type: values.length > 0 ? typeof values[0] : "unknown",
    totalRows,
    nullCount,
    nullPercent: documents.length > 0 ? Math.round((nullCount / documents.length) * 100) : 0,
    distinctCount: new Set(values.map((value) => JSON.stringify(value))).size,
    sampleValues: present.slice(0, 5).map((value) => (value === null ? "NULL" : renderValue(value))),
  };
}

/**
 * The request the package serving `engine` writes for the object at `path` in `form`, with the scope of
 * an object the tree drew on a connection whose read-only mode is `readOnly`, and where `sampled` names the profiled
 * fields, with those names as its columns and the sample the profile reads (`DialectRequestScope.sampleSize`): a decline is refused at 422 with Studio's
 * fixed sentence, and a throw or a refused answer at 502 with `PackageFunctionError`'s sentence, logged once where it was
 * raised, as `POST /api/db/objects/request` answers them.
 */
function packageRequest(
  engine: EngineRecord,
  form: "select" | "count",
  path: readonly string[],
  readOnly: boolean,
  sampled: readonly string[] | null = null,
) {
  const scope = { namesKey: false, readOnly, ...(sampled === null ? {} : { sampleSize: PROFILED_DOCUMENT_LIMIT }) };
  try {
    return writePackageRequest(
      engine,
      form,
      path,
      (sampled ?? []).map((name) => ({ name, type: "" })),
      scope,
    );
  } catch (error) {
    if (error instanceof GeneratorRefusedError) throw new ObjectProfileRefusal(error.message, 422);
    if (error instanceof PackageFunctionError) throw new ObjectProfileRefusal(error.message, 502);
    throw error;
  }
}

/** The figures a profile reports from one result row, whatever case its aliases came back in. */
function columnFigures(name: string, row: Record<string, unknown>): ColumnProfile {
  const total = Number(field(row, "total_count") ?? 0);
  const nullCount = total - Number(field(row, "non_null_count") ?? 0);
  const distinctCount = field(row, "distinct_count");
  return {
    name,
    totalRows: total,
    nullCount,
    nullPercent: total > 0 ? Math.round((nullCount / total) * 100) : 0,
    distinctCount: distinctCount === undefined ? undefined : Number(distinctCount),
    minValue: valueText(field(row, "min_value")),
    maxValue: valueText(field(row, "max_value")),
  };
}

/**
 * The profile of the object at `request.path` over `request.columns`: the open, then the reads, each run recorded once.
 *
 * The open is waited for within the connect budget the engine's record states and while the caller stays: a wait that
 * ends answers Studio's timeout or the caller's cancel, not-sent, and the open goes on for the next caller. A failure of
 * the open is answered as the open's (`request.answer`).
 *
 * @throws {ObjectProfileRefusal} At 400 with "No columns to profile" for an empty column list, after the open; at 422
 *   or 502 where a package's request function declined or failed, before anything is sent.
 * @throws {DatabaseConfigError} Where a count request's answer holds no finite number in its first row's first value.
 * @throws The open's or a read's failure as `request.answer` answers it, where it ends the profile.
 */
export async function objectProfile(request: ObjectProfileRequest): Promise<ProfileData> {
  const { engine, path, columns, caller, route, scrub } = request;
  // The LABEL, for the answer alone: the profiler names its export after it.
  const tableName = objectSegment(path);
  const target = await openWithinBudget(caller, packageConnectBudget(engine), request.open).catch((error: unknown) => {
    throw request.answer("open", error);
  });
  const capabilities = target.capabilities();

  // SQL has no statement to write without a column.
  if (columns.length === 0) throw new ObjectProfileRefusal("No columns to profile", 400);

  // The host core is read once here, before any read and outside every measure's refusal, so a profile run before
  // its install fails by name and sends nothing.
  const reads = openProfileReads(target, {
    caller,
    route,
    scrub,
    answer: (error) => request.answer("execute", error),
  });

  if (requestFunctionNamed(engine, "count")) {
    return await profileDocuments(request, reads, tableName);
  }

  // Quote the ADDRESS once for the target dialect, per segment and never by splitting a
  // string: two containers may hold one label, and a name may itself contain a dot.
  // The names are quoted by the forms the engine's record states (`quoteObjectPath` reads its catalog entry), which
  // a record that offers the profile states as Studio's own or none.
  const safeTable = quoteObjectPath(path, engine, capabilities);

  // The run is recorded with the quoted path as its statement, never the reads Studio built around it
  // (docs/GOVERNANCE.md#query-events).
  return await request.recorded(safeTable, async () => {
    const countResult = await reads.composed(`SELECT COUNT(*) AS total FROM ${safeTable}`);
    const totalRows = Number(field(countResult.rows[0], "total") ?? 0);

    const profiled = columns.slice(0, PROFILED_COLUMN_LIMIT);
    const columnProfiles: ColumnProfile[] = [];
    // One column at a time, on purpose: each statement scans the table, and twenty of them
    // at once would be twenty concurrent scans of the user's database.
    for (const col of profiled) {
      columnProfiles.push(
        await profileSqlColumn(
          reads,
          scrub,
          safeTable,
          col,
          quoteIdentifier(col, engine, capabilities, { always: true }),
          totalRows,
        ),
      );
    }

    // Sample values for the first five columns. The bound is the engine's own spelling, through
    // the target's sample read of a page of five: `LIMIT 5` written here was a syntax error on every
    // engine with no `LIMIT` clause. The engine is asked one row past the page, and five are kept.
    const topCols = profiled.slice(0, 5);
    const safeCols = topCols.map((c) => quoteIdentifier(c, engine, capabilities, { always: true })).join(", ");
    try {
      const sampleRows = await reads.sample(`SELECT ${safeCols} FROM ${safeTable}`, 5);
      for (const profile of columnProfiles) {
        if (topCols.includes(profile.name)) {
          profile.sampleValues = sampleRows
            .map((r) => field(r, profile.name))
            .map((v) => (v === null || v === undefined ? "NULL" : renderValue(v)))
            .slice(0, 5);
        }
      }
    } catch {
      /* skip sample values on error */
    }

    const omittedColumns = columns.slice(PROFILED_COLUMN_LIMIT);
    return {
      tableName,
      totalRows,
      columns: columnProfiles,
      ...(omittedColumns.length > 0 ? { omittedColumns } : {}),
    };
  });
}

/**
 * The profile of an object of an engine whose dialect row names its package's request functions, a count among them:
 * the documents the package's Generate Query request reads, asked for a sample of `PROFILED_DOCUMENT_LIMIT` documents
 * over the request's columns, each of them profiled over them (`documentColumnProfile`), and the total its count
 * request answers, read as the first value of that answer's first row. Both requests are written before anything is
 * sent, and each is sent exactly as written; the run is recorded with the Generate Query request as its statement. A
 * field is read at its dotted path, so a nested field is profiled.
 *
 * @throws {ObjectProfileRefusal} Where either function declined or failed, before anything is sent.
 * @throws {DatabaseConfigError} Where the count request's answer holds no finite number in its first row's first value.
 */
async function profileDocuments(
  request: ObjectProfileRequest,
  reads: ProfileReads,
  tableName: string,
): Promise<ProfileData> {
  const { engine, path, columns } = request;
  const readOnly = request.connection.readOnly === true;
  const select = packageRequest(engine, "select", path, readOnly, columns);
  const count = packageRequest(engine, "count", path, readOnly);
  return await request.recorded(select, async () => {
    const documents = (await reads.composed(select)).rows;
    const counted = (await reads.composed(count)).rows[0];
    const totalRows = counted === undefined ? Number.NaN : Number(Object.values(counted)[0]);
    if (!Number.isFinite(totalRows)) {
      throw new DatabaseConfigError("This engine's count request answered no number, so the profile has no total.");
    }
    return {
      tableName,
      totalRows,
      columns: columns.map((name) => documentColumnProfile(name, documents, totalRows)),
    };
  });
}
