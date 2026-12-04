/**
 * Trino HTTP transport (issue #424, Phase 2)
 *
 * The only implementation of the {@link TrinoTransport} seam, and the only file
 * in the provider allowed to know the client protocol: its endpoint paths, the
 * generated `X-<Product>-*` header family, the `nextUri` chain a statement is
 * answered through, the positional `data` rows and their declaration, the
 * `updateType`/`updateCount` pair, the `stats` block, the failure document, the
 * warning envelope, and the statuses the protocol says to retry.
 * `tests/unit/seam-guard.test.ts` fails the build the moment any of that appears
 * elsewhere in the package's `src/`, which is what keeps "PrestoDB is one
 * descriptor" true rather than aspirational.
 *
 * Zero runtime dependency: every request goes through the SDK's text transport
 * (`@libredb/provider-sdk/net`), the request Studio's own HTTP providers dial with:
 * one Agent per session, every socket resolved through the lookup the open's egress
 * service answers, no redirect followed, no proxy variable read, the answer counted
 * as it streams and refused past its bound, and the TLS verification stated rather
 * than defaulted. The retries below are the protocol's, on the statuses it names;
 * the SDK itself retries nothing.
 *
 * SIX MEASURED FACTS drive nearly every decision here, all verified against a
 * live Trino 476 on 2026-08-20, and each is the opposite of what a JSON API
 * teaches:
 *
 * 1. A FAILED STATEMENT ANSWERS HTTP 200. A mistyped keyword, a missing table, an
 *    unsupported DDL - every one is a 200 whose document carries a failure. Success
 *    is therefore never inferred from a status, and the failure is read from the
 *    body of a response whose 2xx status calls it fine.
 * 2. THE LOOP TERMINATES ON THE ABSENCE OF THE NEXT LINK, NEVER ON A STATE. Even
 *    `SELECT version()` takes five pages. A page reporting FINISHED can still carry
 *    a link, and measured, the page that finally holds the rows was one of those.
 *    A page with no `data` is mid-flight, not the end.
 * 3. THE DECLARATION AND THE ROWS ARRIVE ON DIFFERENT PAGES. The first three pages
 *    of a statement typically carry neither. The declaration is captured from the
 *    first page that has one and held for the whole exchange.
 * 4. `Authorization: Basic` OVER PLAIN HTTP IS REFUSED, even by a coordinator with
 *    authentication switched off entirely: HTTP 401, `Password not allowed for
 *    insecure authentication`. So a password is a TLS-only credential here, and
 *    sending it over `http://` breaks a connection that would otherwise have worked.
 * 5. A REQUEST THE COORDINATOR REFUSES BEFORE IT IS A STATEMENT ANSWERS PLAIN TEXT.
 *    A missing user header answers 401 with `Basic authentication or
 *    X-Trino-Original-User or X-Trino-User must be sent` - not JSON. Parsing that as
 *    JSON would throw a second, misleading error on top of the first.
 * 6. ABANDONING THE LOOP DOES NOT STOP THE WORK. An aborted exchange leaves the
 *    statement running on the cluster to completion, so every exit path that is not
 *    a completed answer terminates it explicitly.
 */

import {
  createTextTransport,
  describeFetchFailure,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  onOrigin,
  type TextResponseWithHeaders,
  type TextTransport,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
// A `bigint` column arrives as an UNQUOTED JSON number and this protocol has no
// setting that would quote it, so the raw body is rewritten before it is parsed.
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import { uniqueFieldNames } from "@libredb/provider-sdk/rows";
import { TrinoConfigError, TrinoConnectionError } from "./errors";
import { TRINO_SQL_GRAMMAR } from "./grammar";
import { readStatementEnd } from "./statement-end";
import {
  type TrinoDialect,
  type TrinoEndpoint,
  type TrinoErrorCategory,
  type TrinoExecutionStats,
  type OpenTrinoTransport,
  type TrinoQueryOptions,
  type TrinoQueryResult,
  type TrinoRow,
  type TrinoSourceLocation,
  type TrinoTransport,
  TrinoTransportError,
  type TrinoWarning,
  TrinoAnswerTooLargeError,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_HOST = "localhost";

/**
 * The user a statement runs as when the connection names none.
 *
 * Not optional and not omittable: measured, a request with no user header is
 * refused with HTTP 401 before the statement is parsed, so "no user" is not a
 * configuration this protocol has. The coordinator also reports this name in its
 * own UI and in `system.runtime.queries`, which is why it is a recognisable word
 * rather than a blank.
 */
const DEFAULT_USER = "libredb";

/** Where a statement is submitted. */
const STATEMENT_PATH = "/v1/statement";

/**
 * Where a statement is terminated by id.
 *
 * The protocol offers two cancellations and they are not interchangeable. A
 * DELETE to the current next link ends the statement, but it needs a link the
 * loop may already have consumed; this endpoint needs only the id, which is why
 * it is the one the seam exposes. Measured, it builds a session from the request,
 * so unlike a link DELETE it requires the user header.
 */
const QUERY_PATH = "/v1/query";

/**
 * The statement travels as its own text, with no JSON envelope around it.
 *
 * The endpoint takes exactly one statement with no terminator, and this file is
 * what makes that true of the text it sends: `withoutTerminator` below drops a
 * single trailing semicolon, because measured on 476 `SELECT 1;` is a
 * `SYNTAX_ERROR` (`line 1:9: mismatched input ';'`) where `SELECT 1` succeeds.
 * Nothing else here edits the statement.
 */
const SQL_CONTENT_TYPE = "text/plain";
const JSON_ACCEPT = "application/json";

/**
 * The header family, spelled as SUFFIXES only.
 *
 * Every finished header name is generated as `X-<prefix>-<suffix>` from the
 * dialect, exactly the way `io.trino.client.ProtocolHeaders` generates it server
 * side. No whole header name is written down anywhere in this file, because the
 * moment one is, the second product stops being a descriptor.
 */
const HEADER_SUFFIXES = Object.freeze({
  USER: "User",
  SOURCE: "Source",
  CATALOG: "Catalog",
  SCHEMA: "Schema",
  TIME_ZONE: "Time-Zone",
  /**
   * The transaction a statement runs in, sent on its submission: `NONE` to open one, the id the server answered to
   * run inside it, and absent for autocommit, which is how the editor sends every statement.
   */
  TRANSACTION_ID: "Transaction-Id",
  /** Answered by the statement that opened a transaction, carrying its id. */
  STARTED_TRANSACTION_ID: "Started-Transaction-Id",
  /** Answered `true` by a statement that ended the transaction it ran in. */
  CLEAR_TRANSACTION_ID: "Clear-Transaction-Id",
} as const);

/**
 * The transaction header's value that asks for none yet, which is what lets `START TRANSACTION` open one. Measured on
 * 476: sent with it, `START TRANSACTION READ ONLY` answers the started id; the protocol client sends the same.
 */
const NO_TRANSACTION = "NONE";

/** The clear header's value on a statement that ended its transaction. */
const TRANSACTION_CLEARED = "true";

/** The statements of the agent path's transaction, sent only by this file. */
const BEGIN_READ_ONLY_SQL = "START TRANSACTION READ ONLY";
const ROLLBACK_SQL = "ROLLBACK";

/**
 * What the cluster records as the origin of every statement.
 *
 * Not decoration: it is what appears in `system.runtime.queries.source`, which is
 * how an operator attributes load and how resource groups route it. A cluster
 * whose queries all say "unknown" cannot be operated.
 */
const CLIENT_SOURCE = "libredb-studio";

/**
 * Timestamps render in this zone rather than the cluster's.
 *
 * The protocol's default is "the timezone of the Trino cluster, and not the
 * timezone of the client", so leaving it unset makes the same statement produce
 * different text depending on where the coordinator happens to run. Pinned, so
 * the rendering is a property of the tool rather than of the deployment.
 */
const CLIENT_TIME_ZONE = "UTC";

/**
 * The statuses the protocol names as intermittent, verbatim: "If the client
 * request returns an HTTP 502, 503, or 504, that means there was an intermittent
 * problem processing request and the client should try again in 50-100 ms."
 */
const RETRY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * "if the request returns a 429 status code, the client should retry the request using the Retry-After header value
 * provided." The SDK's text transport reads that header for every answer, as `retryAfter`.
 */
const THROTTLED_STATUS = 429;

const UNAUTHORIZED_STATUS = 401;
const FORBIDDEN_STATUS = 403;
const NOT_FOUND_STATUS = 404;

/** The middle of the protocol's own 50-100 ms window. */
const RETRY_DELAY_MS = 75;

/**
 * Attempts per REQUEST, not per statement.
 *
 * Bounded because the protocol's retry advice has no bound of its own, and an
 * unbounded one turns a coordinator that is down into a client that never
 * returns. Four attempts spans roughly a quarter second of intermittency, which
 * is what "intermittent" means here; anything longer is an outage the caller
 * should hear about.
 */
const MAX_ATTEMPTS = 4;

/**
 * The longest a throttling instruction is honoured before it is treated as an
 * outage.
 *
 * The header is the server's, and a server asking a browser-driven client to
 * sleep for an hour is a refusal wearing a retry's clothes.
 */
const MAX_RETRY_AFTER_MS = 30_000;
const MILLIS_PER_SECOND = 1_000;

/**
 * A runaway guard on the page loop, not a result limit.
 *
 * The loop's real bound is the caller's signal: the server long-polls each page
 * for about a second, so a legitimately slow statement produces hundreds of
 * pages, and a low cap here would truncate honest work. This exists only so a
 * coordinator that keeps handing out links forever cannot spin a request
 * indefinitely, and hitting it is REPORTED rather than silently accepted - the
 * failure mode being avoided is a truncation nobody was told about.
 */
const MAX_PAGES = 5_000;

/**
 * What a page's body may hold beyond the row bytes a caller's `maxRowBytes` still leaves: the page's own envelope, its
 * id, links, column declaration, progress report and remarks, which the cap does not count. A body is read under that
 * bound as it arrives, so no page larger than the rows still allowed plus this is ever held whole. A page's envelope is
 * a few kilobytes; one past a mebibyte is refused as an answer too large.
 */
export const TRINO_PAGE_ENVELOPE_BYTES = 1024 * 1024;

/**
 * The most bytes a response may carry when its caller states no row byte cap: 256 MiB. The SDK's request names a bound
 * on every request and counts the body as it streams, so a page past this one is refused rather than held whole. Half
 * of the longest string the runtimes decode one body into (V8's 2^29 - 24 UTF-16 code units, Node 24 and Bun alike), so
 * a body under the bound always decodes; the legacy provider's `fetch` read a body whole.
 */
const ANSWER_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The most requests one session has in flight at once, each on a socket of its own; a further request waits for one.
 * The editor's, the tree's and the monitoring panel's statements of one connection share a session, and a panel reads
 * several sources at once, so eight leaves room for each without opening a socket per click.
 */
const MAX_SOCKETS = 8;

/** Node's code, which Bun's TLS layer raises too, for a certificate that does not name the host it was checked against. */
const CERTIFICATE_NAME_MISMATCH = "ERR_TLS_CERT_ALTNAME_INVALID";

/** How much of a plain-text refusal is quoted back to the user. */
const MESSAGE_LIMIT = 300;

/**
 * The members of a result document. Frozen and named so no call site spells one
 * twice, and so the seam guard can prove that only this file reads them.
 */
const RESULT_FIELDS = Object.freeze({
  ID: "id",
  /**
   * The whole termination condition. "If present, the URL to use for subsequent
   * GET or DELETE requests. If not present, the query is complete or ended in
   * error."
   */
  NEXT: "nextUri",
  COLUMNS: "columns",
  DATA: "data",
  STATS: "stats",
  ERROR: "error",
  WARNINGS: "warnings",
  UPDATE_TYPE: "updateType",
  UPDATE_COUNT: "updateCount",
  /**
   * Deliberately NOT read. It cancels the running stage rather than the
   * statement, which would leave a half-finished query looking cancelled while
   * the coordinator kept it alive. Recorded here because this file is the record
   * of what the wire contains.
   */
  PARTIAL_CANCEL: "partialCancelUri",
} as const);

/** One declared column. */
const COLUMN_FIELDS = Object.freeze({
  NAME: "name",
  /** The rendered type: `varchar(25)`, `array(integer)`, `row(x integer, y varchar)`. */
  TYPE: "type",
  /**
   * The same type as a parsed tree. Deliberately NOT read: the rendered form is
   * what a user reads in their own DDL, and a label does not need the tree.
   */
  SIGNATURE: "typeSignature",
} as const);

/** The failure document, present exactly when the statement failed. */
const ERROR_FIELDS = Object.freeze({
  MESSAGE: "message",
  /** The stable fault name, e.g. `TABLE_NOT_FOUND`. The classifier. */
  NAME: "errorName",
  /** The coarse family, e.g. `USER_ERROR`. The fallback classifier. */
  TYPE: "errorType",
  LOCATION: "errorLocation",
  LINE: "lineNumber",
  COLUMN: "columnNumber",
  /**
   * The Java exception chain, with a stack. Deliberately NOT surfaced here: a
   * `io.trino.spi.TrinoException` and forty frames of ANTLR tell the person who
   * mistyped a keyword nothing, and the message already carries the line and
   * column. Recorded because a later change may want the deepest cause, which is
   * where a connector's own failure hides.
   */
  FAILURE: "failureInfo",
} as const);

/** The execution report the coordinator attaches to every page. */
const STATS_FIELDS = Object.freeze({
  STATE: "state",
  ELAPSED: "elapsedTimeMillis",
  CPU: "cpuTimeMillis",
  QUEUED: "queuedTimeMillis",
  PROCESSED_ROWS: "processedRows",
  PROCESSED_BYTES: "processedBytes",
  PEAK_MEMORY: "peakMemoryBytes",
} as const);

/** One non-fatal remark. */
const WARNING_FIELDS = Object.freeze({
  CODE: "warningCode",
  NAME: "name",
  MESSAGE: "message",
} as const);

/**
 * Fault name -> category, exact match. Only names observed on the live server, or
 * documented as part of the engine's own enum, appear.
 *
 * Measured on 476, one probe per entry that carries a measured note:
 * `SELEKT 1` -> SYNTAX_ERROR; `FROM nosuchcatalog...` -> CATALOG_NOT_FOUND;
 * `tpch.sf1.no_such_table` -> TABLE_NOT_FOUND; a bad projection ->
 * COLUMN_NOT_FOUND; `CREATE TABLE` on the tpch connector -> NOT_SUPPORTED;
 * a DELETE to the running statement -> USER_CANCELED; `CALL
 * system.runtime.kill_query` against one -> ADMINISTRATIVELY_KILLED.
 */
const FAULT_CATEGORIES: Readonly<Record<string, TrinoErrorCategory>> = Object.freeze({
  SYNTAX_ERROR: "syntax",
  CATALOG_NOT_FOUND: "unknown-object",
  SCHEMA_NOT_FOUND: "unknown-object",
  TABLE_NOT_FOUND: "unknown-object",
  COLUMN_NOT_FOUND: "unknown-object",
  FUNCTION_NOT_FOUND: "unknown-object",
  NOT_SUPPORTED: "unsupported",
  PERMISSION_DENIED: "auth",
  USER_CANCELED: "cancelled",
  // The other way a statement stops, and it must not read as an engine fault: its
  // `errorType` is USER_ERROR, so without this row it falls through to the family
  // table and categorises as `engine`. Measured on 476 - a long join killed with
  // `CALL system.runtime.kill_query(query_id => …, message => 'probe')` reports
  // `"errorName":"ADMINISTRATIVELY_KILLED"`, `"errorCode":38`, message "Query killed.
  // Message: probe". That procedure is this provider's own `kill` maintenance
  // operation, so the wrong category would make the monitoring panel report the query
  // it had just stopped as a failure.
  ADMINISTRATIVELY_KILLED: "cancelled",
  EXCEEDED_TIME_LIMIT: "timeout",
});

/**
 * The coarse family a fault name this table has never seen falls back to.
 *
 * `USER_ERROR` becomes `engine` rather than anything more specific on purpose:
 * the family says whose fault it is, not what went wrong, and measured, a
 * mismatched INSERT column list (`TYPE_MISMATCH`) lands here. "The engine refused
 * this statement, and here is what it said" is the honest report; inferring a
 * cause from a blame label would not be.
 */
const FAULT_TYPE_CATEGORIES: Readonly<Record<string, TrinoErrorCategory>> = Object.freeze({
  USER_ERROR: "engine",
  INSUFFICIENT_RESOURCES: "resources",
  INTERNAL_ERROR: "engine",
  EXTERNAL: "engine",
});

// ============================================================================
// Pure helpers
// ============================================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The page document, with every integer too wide for a double quoted first.
 *
 * The rewrite runs over the WHOLE envelope rather than over `data` alone, because
 * the rows are not separable from it at this point: the body is one JSON text and
 * splitting it to protect the six `stats` numbers would mean parsing it twice. The
 * cost of that is bounded and stated: a `stats` counter above 2^53 would arrive as a
 * string and `numberField` would read it as absent, which needs `processedBytes`
 * past 9 PB in a single statement. An absent statistic is recoverable; a rounded
 * `bigint` in a result row is not, because nothing downstream can tell it happened.
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(quoteUnsafeIntegers(text)) as unknown;
  } catch {
    return null;
  }
}

/**
 * Exactly the trivia this may drop: whitespace around ONE semicolon.
 *
 * Trino's grammar has no statement terminator, so a semicolon a caller wrote out
 * of habit is a syntax error rather than a no-op - and this is the second Trino
 * quirk the provider absorbs for a caller rather than reporting. The first is the
 * paging order: the manifest states the `offset-limit` clause, so Studio writes a
 * page as `OFFSET m LIMIT n`, the one order the grammar has; absorbing that and not
 * this would leave a library consumer calling `query("SELECT 1;")` with an
 * engine-specific failure and no hint that the semicolon caused it (#463).
 */
const LONE_TERMINATOR = /^\s*;\s*$/;

/**
 * The statement without the terminator Trino refuses, or the statement unchanged.
 *
 * Deliberately NOT a splitter. The endpoint takes one statement, so
 * `SELECT 1; SELECT 2` has to keep failing the way the engine already fails it -
 * and it does, because a semicolon with code after it belongs to the statement's
 * own text as `readStatementEnd` reads it, leaving no trailing run to match.
 *
 * `readStatementEnd` and not `replace(/;\s*$/, "")` for the reason that module
 * exists (#280): it scans spans, so a `;` inside a literal or inside a trailing
 * comment is not the end of anything. What it reports is the whole trailing run,
 * and only a run that is exactly one semicolon is dropped - which is what leaves a
 * doubled terminator (a second, empty statement) and a comment written after the
 * terminator alone rather than guessed at. `rewritable` is that module's own answer
 * to whether the end may be CUT: it is false where a span never closes, and text
 * nobody can parse is text nobody may edit.
 */
function withoutTerminator(sql: string, grammar: SqlGrammar): string {
  const { end, rewritable } = readStatementEnd(sql, grammar);
  return rewritable && LONE_TERMINATOR.test(sql.slice(end)) ? sql.slice(0, end) : sql;
}

/** A member the document reported as usable text, or null when it reported none. */
function textField(source: Record<string, unknown>, field: string): string | null {
  const value = source[field];
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * A member the document reported as a usable number, or null.
 *
 * Non-finite is refused along with the wrong type: a caller renders these, and
 * `NaN ms` is worse than "unknown".
 */
function numberField(source: Record<string, unknown>, field: string): number | null {
  const value = source[field];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * One line of a server's own words, short enough to render.
 *
 * Refusals arrive as plain text of unbounded length, and a stack trace pasted
 * into a toast is not a message. Collapsing the whitespace first keeps a
 * multi-line body readable on one line.
 */
function summarize(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > MESSAGE_LIMIT ? `${collapsed.slice(0, MESSAGE_LIMIT)}...` : collapsed;
}

/** `<reason>` appended to a message, or nothing when the server said nothing. */
function withDetail(message: string, text: string): string {
  const detail = summarize(text);
  return detail === "" ? message : `${message}: ${detail}`;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    // A retry instruction can ask for tens of seconds, and a caller who aborts
    // must not have to wait out the server's advice before hearing about it.
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });
}

// ============================================================================
// Reading a page
// ============================================================================

/**
 * The declared names, made unique, with their rendered types.
 *
 * Measured on 476: `SELECT 1 AS c, 2 AS c` really declares
 * `[{name:"c",...},{name:"c",...}]`, and a row is a record, so the repeat has to
 * be numbered while the row is built or the second column disappears BEFORE the
 * seam rather than after it. A column declared with no name is shown as
 * `(No column name)`, the shared helper's `UNNAMED_FIELD`.
 */
function readColumns(page: Record<string, unknown>): { names: string[]; types: Record<string, string> } | null {
  const declared = page[RESULT_FIELDS.COLUMNS];
  if (!Array.isArray(declared)) return null;

  const columns = declared.map((entry) => asRecord(entry) ?? {});
  const names = uniqueFieldNames(columns.map((column) => textField(column, COLUMN_FIELDS.NAME) ?? ""));
  const types = Object.fromEntries(
    names.map((name, index) => [name, textField(columns[index], COLUMN_FIELDS.TYPE) ?? ""]),
  );

  return { names, types };
}

/**
 * The positional rows on this page.
 *
 * A page with no rows is the ordinary mid-flight case, not the end of anything.
 * A `data` member that is not an array is the spooling protocol: the client opts
 * into that by advertising an encoding, this one never does, and if a server ever
 * sends it anyway the honest answer is a refusal rather than rows silently read
 * out of a segment index. The alternative is failing later as
 * "rows.map is not a function".
 */
function readData(dialect: TrinoDialect, page: Record<string, unknown>): unknown[] {
  const data = page[RESULT_FIELDS.DATA];
  if (data === undefined || data === null) return [];
  if (!Array.isArray(data)) {
    throw new TrinoTransportError(
      "unsupported",
      `${dialect.displayName} answered with spooled result segments, which this client does not request and cannot read`,
    );
  }

  return data;
}

/**
 * One positional row, rebuilt as the record the seam promises.
 *
 * A row whose value count differs from its declaration cannot be read by
 * position: padding it would invent nulls and cutting it would drop values,
 * both silently. So it is refused.
 */
function toRow(dialect: TrinoDialect, fieldNames: readonly string[], row: unknown): TrinoRow {
  if (!Array.isArray(row) || row.length !== fieldNames.length) {
    const count = Array.isArray(row) ? row.length : 0;
    throw new TrinoTransportError(
      "engine",
      `${dialect.displayName} answered a row with ${count} values for ${fieldNames.length} columns, so the result cannot be read`,
    );
  }
  const values = row as unknown[];
  return Object.fromEntries(fieldNames.map((name, column) => [name, values[column]]));
}

function readStats(page: Record<string, unknown>): TrinoExecutionStats | null {
  const stats = asRecord(page[RESULT_FIELDS.STATS]);
  if (stats === null) return null;

  return {
    state: textField(stats, STATS_FIELDS.STATE),
    elapsedMs: numberField(stats, STATS_FIELDS.ELAPSED),
    cpuMs: numberField(stats, STATS_FIELDS.CPU),
    queuedMs: numberField(stats, STATS_FIELDS.QUEUED),
    processedRows: numberField(stats, STATS_FIELDS.PROCESSED_ROWS),
    processedBytes: numberField(stats, STATS_FIELDS.PROCESSED_BYTES),
    peakMemoryBytes: numberField(stats, STATS_FIELDS.PEAK_MEMORY),
  };
}

/** What a statement whose pages never carried an execution report can honestly say. */
const UNREPORTED_STATS: TrinoExecutionStats = Object.freeze({
  state: null,
  elapsedMs: null,
  cpuMs: null,
  queuedMs: null,
  processedRows: null,
  processedBytes: null,
  peakMemoryBytes: null,
});

/**
 * The remarks on this page.
 *
 * Measured: the same remark is repeated on every page of the exchange, so these
 * are accumulated into a keyed map by the caller rather than concatenated. A
 * remark with no readable message is dropped - an empty row in a warning list
 * tells a user nothing and looks like a bug.
 */
function readWarnings(page: Record<string, unknown>): TrinoWarning[] {
  const warnings = page[RESULT_FIELDS.WARNINGS];
  if (!Array.isArray(warnings)) return [];

  return warnings.flatMap((entry) => {
    const warning = asRecord(entry);
    const message = warning === null ? null : textField(warning, WARNING_FIELDS.MESSAGE);
    if (message === null) return [];

    const code = textField(asRecord(warning?.[WARNING_FIELDS.CODE]) ?? {}, WARNING_FIELDS.NAME);
    return [{ code: code ?? "", message }];
  });
}

function readLocation(error: Record<string, unknown>): TrinoSourceLocation | null {
  // Measured: legitimately null on a NOT_SUPPORTED and absent entirely on a
  // USER_CANCELED, so "no location" is ordinary rather than a parse failure.
  const location = asRecord(error[ERROR_FIELDS.LOCATION]);
  if (location === null) return null;

  const line = numberField(location, ERROR_FIELDS.LINE);
  const column = numberField(location, ERROR_FIELDS.COLUMN);
  return line === null || column === null ? null : { line, column };
}

/**
 * The category the failure document describes.
 *
 * The fault name first, because it says WHAT went wrong; the family second,
 * because it only says whose fault it was. A document with neither becomes
 * `engine`: the engine refused the statement, and that is all that was observed.
 */
function categorize(name: string | null, family: string | null): TrinoErrorCategory {
  if (name !== null && name in FAULT_CATEGORIES) return FAULT_CATEGORIES[name] as TrinoErrorCategory;
  if (family !== null && family in FAULT_TYPE_CATEGORIES) return FAULT_TYPE_CATEGORIES[family] as TrinoErrorCategory;

  return "engine";
}

/**
 * The failure this page reports, or null when it reports none.
 *
 * Nothing here reads a status code, because there is none worth reading: the
 * response carrying this document is an HTTP 200 (fact 1 in the header).
 */
function pageFailure(dialect: TrinoDialect, page: Record<string, unknown>): TrinoTransportError | null {
  const error = asRecord(page[RESULT_FIELDS.ERROR]);
  if (error === null) return null;

  const name = textField(error, ERROR_FIELDS.NAME);
  return new TrinoTransportError(
    categorize(name, textField(error, ERROR_FIELDS.TYPE)),
    // The engine's own wording, verbatim: it is the only text that locates the
    // fault for the user, and rewriting it would throw away "line 1:15: Table
    // 'tpch.sf1.no_such_table' does not exist".
    textField(error, ERROR_FIELDS.MESSAGE) ?? `${dialect.displayName} refused the statement`,
    name,
    readLocation(error),
  );
}

// ============================================================================
// Failures that are not statements
// ============================================================================

/**
 * The failure a non-OK response describes.
 *
 * The body is treated as TEXT throughout, never parsed as JSON, because at this
 * layer it is not JSON: measured, a missing user header answers 401 with the
 * plain sentence `Basic authentication or X-Trino-Original-User or X-Trino-User
 * must be sent`, and a wrong path answers 404 with `Error 404 Not Found: HTTP 404
 * Not Found`. Parsing either would throw a second, misleading error on top of the
 * first and lose the sentence that says what to fix.
 */
function responseFailure(dialect: TrinoDialect, status: number, text: string): TrinoTransportError {
  const name = dialect.displayName;
  if (status === UNAUTHORIZED_STATUS || status === FORBIDDEN_STATUS) {
    return new TrinoTransportError("auth", withDetail(`${name} refused the credentials (HTTP ${status})`, text));
  }
  if (status === NOT_FOUND_STATUS) {
    return new TrinoTransportError(
      "unreachable",
      withDetail(`${name} has no client protocol endpoint at this address (HTTP 404)`, text),
    );
  }

  return new TrinoTransportError("engine", withDetail(`${name} rejected the request with HTTP ${status}`, text));
}

/**
 * The failure a request the caller's signal stopped describes: a deadline or a cancellation.
 *
 * The SIGNAL is consulted, never what the stop threw, because the thrown value is
 * not reliably abort-shaped: `controller.abort(new Error("the tab closed"))` raises
 * that Error verbatim, and attaching a reason is the normal way to say why a
 * request was cancelled. `AbortSignal.timeout()` aborts with a reason named
 * `TimeoutError`, which is what tells a deadline apart.
 */
function stoppedBy(dialect: TrinoDialect, signal: AbortSignal | undefined): TrinoTransportError {
  const timedOut = signal?.reason instanceof Error && signal.reason.name === "TimeoutError";
  return timedOut ? deadlineFailure(dialect) : cancelledFailure(dialect);
}

function deadlineFailure(dialect: TrinoDialect): TrinoTransportError {
  return new TrinoTransportError("timeout", `${dialect.displayName} did not answer before the deadline`);
}

function cancelledFailure(dialect: TrinoDialect): TrinoTransportError {
  return new TrinoTransportError("cancelled", `The request to ${dialect.displayName} was cancelled`);
}

function unreachableFailure(dialect: TrinoDialect, reason: string): TrinoTransportError {
  return new TrinoTransportError("unreachable", `${dialect.displayName} could not be reached: ${reason}`);
}

/**
 * A response whose body passed the bound its request was read under, built by the SDK's request (`too-large`) and
 * turned by `send` into what the caller asked about: a `TrinoAnswerTooLargeError` under a row byte cap, an engine
 * failure under the package's own bound. Never leaves this module.
 */
class BodyPastBoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BodyPastBoundError";
  }
}

function ownCode(value: unknown): unknown {
  return typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined;
}

/** Whether what the runtime raised, or the error it wraps, is a certificate that does not name the host checked. */
function isCertificateNameMismatch(cause: unknown): boolean {
  const wrapped = typeof cause === "object" && cause !== null ? (cause as { cause?: unknown }).cause : undefined;
  return ownCode(cause) === CERTIFICATE_NAME_MISMATCH || ownCode(wrapped) === CERTIFICATE_NAME_MISMATCH;
}

/**
 * The SDK request's failures, built as this module's own errors (the SDK's `TransportFailures`), so every throw out of
 * a request is the seam's error but a refused configuration and a refused redirect:
 *
 * - a refused option or request is a `TrinoConfigError`, raised before any socket;
 * - a deadline is the seam's `timeout` and a cancel (the caller's, or the session closed under it) its `cancelled`,
 *   in the legacy provider's sentences;
 * - a body past its bound is `BodyPastBoundError`, which `send` turns into the answer the caller asked about;
 * - a refused redirect is the SDK's sentence alone, naming the status and the target's origin, as a
 *   `TrinoConnectionError`, which the legacy provider raised as Studio's connection error;
 * - through an SSH tunnel, a certificate that does not name the far end (`tunnelFarEnd`) is worded naming that far
 *   end, as the legacy provider's `TunnelCertificateNameError` was: the socket dialled the tunnel's local forward, which
 *   is gone once the call ends, and the runtime's own reason lists the names the certificate carries, which come from
 *   the server;
 * - any other TLS or network failure is worded by `describeFetchFailure` over what the runtime raised, and one with no
 *   such cause (a body the server cut short, a refused encoding) carries the SDK's sentence; each is the seam's
 *   `unreachable`, prefixed as the legacy provider prefixed a failed `fetch`.
 *
 * `unreachable` is called only on a transport built with `reportsUnreachable`, which this one is not, so a deadline
 * while the socket was still connecting is the deadline failure, as it was over `fetch`.
 */
function trinoFailures(dialect: TrinoDialect, originUrl: string, tunnelFarEnd: string | undefined): TransportFailures {
  return {
    refusal: (message) => new TrinoConfigError(message),
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) => {
      if (kind === "timeout") return deadlineFailure(dialect);
      if (kind === "aborted") return cancelledFailure(dialect);
      if (kind === "too-large") return new BodyPastBoundError(message);
      if (kind === "redirect") return new TrinoConnectionError(message);
      if (kind === "tls" && tunnelFarEnd !== undefined && isCertificateNameMismatch(detail?.cause)) {
        return unreachableFailure(
          dialect,
          `the server's certificate does not name ${tunnelFarEnd}, the host the SSH tunnel forwards to (${CERTIFICATE_NAME_MISMATCH})`,
        );
      }
      if ((kind === "tls" || kind === "network") && detail?.cause !== undefined && detail.truncated !== true) {
        return unreachableFailure(dialect, describeFetchFailure(detail.cause, originUrl));
      }
      return unreachableFailure(dialect, message);
    },
    unreachable: () => deadlineFailure(dialect),
  };
}

/**
 * Refuse a link the coordinator handed back unless it sits on the configured origin.
 *
 * The loop follows links from a response body, so it would otherwise send the connection's credential wherever the
 * body points. The refusal names only the two origins: a link's path and query identify a running statement. The SDK's
 * request refuses another origin too, but by its own sentence and as a configuration refusal; this one is the
 * coordinator's answer refused, as the legacy provider worded it.
 */
function rejectForeignLink(link: string, origin: HttpOrigin): void {
  let target: URL;
  try {
    target = new URL(link);
  } catch {
    throw new TrinoConnectionError("The server advertised a link that is not a URL, so it was not followed");
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new TrinoConnectionError(
      "The server advertised a link that is not an http or https URL, so it was not followed",
    );
  }

  if (onOrigin(target, origin)) return;

  const configured = new URL(endpointUrl(origin, "/", (message) => new TrinoConfigError(message))).origin;
  throw new TrinoConnectionError(
    `The server advertised a link on ${target.origin}, not on ${configured}, the address the connection uses, so it was not followed. A proxy that rewrites the Host header can cause this`,
  );
}

/**
 * How long to wait before retrying this response, or null when it must not be
 * retried.
 *
 * The attempt bound is checked FIRST, so a coordinator that answers 503 forever
 * surfaces its own last 503 rather than a client-invented timeout.
 */
function retryDelayMs(status: number, retryAfter: string | null, attempt: number): number | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  if (RETRY_STATUSES.has(status)) return RETRY_DELAY_MS;
  if (status !== THROTTLED_STATUS) return null;

  // The header is expressed in seconds. A server may also send an HTTP date, and
  // anything unreadable falls back to the protocol's own interval rather than to
  // no wait at all - a 429 answered instantly is a 429 again.
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds < 0) return RETRY_DELAY_MS;

  return Math.min(seconds * MILLIS_PER_SECOND, MAX_RETRY_AFTER_MS);
}

// ============================================================================
// Transport
// ============================================================================

/** One drained HTTP response. */
interface HttpOutcome {
  status: number;
  text: string;
  /** The transaction response headers, by their generated lower-case names: null when the answer did not carry one. */
  headers: Readonly<Record<string, string | null>>;
}

/** One page of an exchange, with the response headers it came with. */
interface PageAnswer {
  page: Record<string, unknown>;
  headers: Readonly<Record<string, string | null>>;
}

/** One request: its method, its URL on the connection's origin, its protocol headers and the statement it carries. */
interface Outgoing {
  method: "GET" | "POST" | "DELETE";
  url: string;
  headers: Record<string, string>;
  /** The statement, sent as its own text; absent for a follow-up and a cancel. */
  statement?: string;
}

/**
 * The bound a request's body is read under: the caller's `maxRowBytes` (`cap`), the row bytes the pages before it
 * already held (`accepted`), and so what is left of the cap plus a page's envelope. Absent, a body is read under the
 * package's own bound, `ANSWER_MAX_BYTES`.
 */
interface BodyBudget {
  cap: number;
  accepted: number;
}

/**
 * The bound for the answers to Studio's own control requests (`START TRANSACTION`, `ROLLBACK` and the cancel), which
 * carry no rows: each is read under the page envelope allowance alone, so no such answer is ever held whole either.
 */
const CONTROL_BODY_BUDGET: BodyBudget = { cap: 0, accepted: 0 };

/** A completed exchange, with the transaction it started, if any. */
interface Exchange {
  result: TrinoQueryResult;
  startedTransactionId: string | null;
}

export class TrinoHttpTransport implements TrinoTransport {
  public readonly dialect: TrinoDialect;

  private readonly origin: HttpOrigin;
  private readonly user: string;
  private readonly catalog: string | undefined;
  private readonly schema: string | undefined;
  /** The session's request: one Agent, every socket dialled through the open's egress lookup. */
  private readonly http: TextTransport<TextResponseWithHeaders<string>>;

  /**
   * Builds the session's request: the origin validated, and on HTTPS the server's certificate verified against the
   * runtime's trust store and checked against `endpoint.identity`, the connection's host or the SSH tunnel's far end,
   * never the local forward the socket dials. That is what the legacy provider's `fetch` did on every TLS mode but
   * `disable`, so the package is never weaker. The constructor opens nothing; the lookup source is asked once, here,
   * for the host the transport dials, and a refusal it throws leaves the constructor as thrown.
   *
   * @throws {TrinoConfigError} For a host or port that is not one, before anything is built or sent.
   * @throws {TrinoTransportError} Of category `auth`, for a password over plain HTTP (fact 4).
   */
  constructor(dialect: TrinoDialect, endpoint: TrinoEndpoint, lookup: LookupSource) {
    this.dialect = dialect;
    const refusal = (message: string) => new TrinoConfigError(message);
    this.origin = httpOrigin(endpoint.secure ? "https" : "http", endpoint.host, endpoint.port, refusal);
    this.user = endpoint.user ?? DEFAULT_USER;
    // The connection's `database` holds the CATALOG, the way a PostgreSQL
    // connection pins one database. It is a default for unqualified names, not a
    // boundary: a fully qualified statement still reaches any catalog the session
    // can see.
    this.catalog = endpoint.catalog;
    this.schema = endpoint.schema;

    const password = endpoint.password;
    // Fact 4, measured: a password over plain HTTP is refused by the coordinator
    // itself - HTTP 401, "Password not allowed for insecure authentication" - even
    // with authentication switched off, because "All authentication requires
    // secure connections using TLS". Both other options are worse than refusing
    // here. Sending it anyway turns a connection that would have worked into a 401
    // on every statement; dropping it silently lets a user believe a credential is
    // in force when nothing is authenticating them at all.
    if (password !== undefined && password !== "" && !endpoint.secure) {
      throw new TrinoTransportError(
        "auth",
        `${dialect.displayName} refuses a password over plain HTTP. Enable TLS on the connection, or remove the password to connect as an unauthenticated user.`,
      );
    }
    // The credential travels on every request, unlike the protocol headers: the
    // "first POST only" rule is about the `X-<Product>-*` family, and a coordinator
    // behind TLS authenticates each request on its own.
    const authorization =
      password === undefined || password === ""
        ? undefined
        : `Basic ${Buffer.from(`${this.user}:${password}`).toString("base64")}`;

    this.http = createTextTransport({
      origin: this.origin,
      tls: endpoint.secure ? { rejectUnauthorized: true, identity: endpoint.identity } : null,
      maxSockets: MAX_SOCKETS,
      headers: { accept: JSON_ACCEPT, ...(authorization === undefined ? {} : { authorization }) },
      // The protocol headers a request may carry, each generated from the dialect's prefix.
      requestHeaderNames: [
        HEADER_SUFFIXES.USER,
        HEADER_SUFFIXES.SOURCE,
        HEADER_SUFFIXES.CATALOG,
        HEADER_SUFFIXES.SCHEMA,
        HEADER_SUFFIXES.TIME_ZONE,
        HEADER_SUFFIXES.TRANSACTION_ID,
      ].map((suffix) => this.header(suffix)),
      // The two answers of a transaction, the only response headers this protocol reads.
      responseHeaderNames: [
        this.header(HEADER_SUFFIXES.STARTED_TRANSACTION_ID),
        this.header(HEADER_SUFFIXES.CLEAR_TRANSACTION_ID),
      ],
      lookup,
      failures: trinoFailures(
        dialect,
        endpointUrl(this.origin, "/", refusal),
        endpoint.tunnelled ? endpoint.identity : undefined,
      ),
    });
  }

  public async query(sql: string, options: TrinoQueryOptions = {}): Promise<TrinoQueryResult> {
    return (await this.exchange(sql, options, options.transactionId)).result;
  }

  public async beginReadOnlyTransaction(signal?: AbortSignal): Promise<string> {
    const { startedTransactionId } = await this.exchange(
      BEGIN_READ_ONLY_SQL,
      { signal, maxRowBytes: 0 },
      NO_TRANSACTION,
    );
    if (startedTransactionId === null) {
      throw new TrinoTransportError(
        "engine",
        `${this.dialect.displayName} answered ${BEGIN_READ_ONLY_SQL} without starting a transaction`,
      );
    }
    return startedTransactionId;
  }

  public async rollback(transactionId: string, signal?: AbortSignal): Promise<void> {
    const { result } = await this.exchange(ROLLBACK_SQL, { signal, maxRowBytes: 0 }, transactionId);
    if (!result.endedTransaction) {
      throw new TrinoTransportError(
        "engine",
        `${this.dialect.displayName} answered ${ROLLBACK_SQL} without ending the transaction`,
      );
    }
  }

  /** One statement to completion, under `transaction` as the transaction header, or none when it is undefined. */
  private async exchange(sql: string, options: TrinoQueryOptions, transaction: string | undefined): Promise<Exchange> {
    const first = await this.submit(sql, options, transaction);
    const queryId = textField(first.page, RESULT_FIELDS.ID);
    if (queryId === null) {
      throw new TrinoTransportError(
        "unreachable",
        `${this.dialect.displayName} accepted the statement without identifying it, so this is not a coordinator`,
      );
    }

    // Announced before the answer exists, because a caller that wants to cancel
    // has to learn the id while the statement is still running.
    options.onQueryStarted?.(queryId);

    try {
      return await this.follow(first, queryId, options);
    } catch (error) {
      // Fact 6: abandoning the loop leaves the statement running on the cluster to
      // completion. Every exit path that is not a completed answer - an abort, a
      // deadline, a failure this client raised, a runaway page count - owes the
      // cluster a termination.
      await this.abandon(queryId);
      throw error;
    }
  }

  /**
   * Terminates a statement by id with a DELETE to the query endpoint, which builds a session from the request and so
   * carries the session headers.
   */
  public async cancel(queryId: string, signal?: AbortSignal): Promise<void> {
    await this.send(
      {
        method: "DELETE",
        url: this.endpoint(`${QUERY_PATH}/${encodeURIComponent(queryId)}`),
        headers: this.sessionHeaders(),
      },
      signal,
      CONTROL_BODY_BUDGET,
    );
  }

  /**
   * Destroys the session's sockets. One exchange per statement and no session pinned on the coordinator, so nothing
   * else is released; a request made after it is refused as cancelled, before any socket.
   */
  public close(): Promise<void> {
    this.http.close();
    return Promise.resolve();
  }

  /**
   * Follow the chain until the server stops offering a next link.
   *
   * Facts 2 and 3 in the header are the whole of this loop. The declaration is
   * captured from the first page that carries one; the rows are accumulated
   * POSITIONALLY and rebuilt at the end, so a page that somehow carried rows ahead
   * of the declaration cannot silently lose them; the execution report is taken
   * from the latest page that has one, which is the most complete; and the remarks
   * are keyed, because the same remark repeats on every page.
   */
  private async follow(first: PageAnswer, queryId: string, options: TrinoQueryOptions): Promise<Exchange> {
    const positional: unknown[] = [];
    const warnings = new Map<string, TrinoWarning>();
    let fieldNames: string[] | null = null;
    let columnTypes: Record<string, string> | null = null;
    let operation: string | null = null;
    let affectedRows: number | null = null;
    let stats: TrinoExecutionStats = UNREPORTED_STATS;
    let startedTransactionId: string | null = null;
    let endedTransaction = false;
    let bytes = 0;
    let answer = first;

    for (let visited = 1; ; visited += 1) {
      const { page, headers } = answer;
      startedTransactionId ??= headers[this.header(HEADER_SUFFIXES.STARTED_TRANSACTION_ID)] ?? null;
      endedTransaction ||= headers[this.header(HEADER_SUFFIXES.CLEAR_TRANSACTION_ID)] === TRANSACTION_CLEARED;

      const failure = pageFailure(this.dialect, page);
      if (failure !== null) throw failure;

      const declared = readColumns(page);
      if (declared !== null && fieldNames === null) {
        fieldNames = declared.names;
        columnTypes = declared.types;
      }

      const data = readData(this.dialect, page);
      positional.push(...data);
      if (options.maxRows !== undefined && positional.length > options.maxRows) {
        throw new TrinoAnswerTooLargeError("rows", positional.length, options.maxRows);
      }
      if (options.maxRowBytes !== undefined && data.length > 0) {
        bytes += Buffer.byteLength(JSON.stringify(data));
        if (bytes > options.maxRowBytes) throw new TrinoAnswerTooLargeError("bytes", bytes, options.maxRowBytes);
      }
      for (const warning of readWarnings(page)) warnings.set(`${warning.code}\u0000${warning.message}`, warning);
      operation = textField(page, RESULT_FIELDS.UPDATE_TYPE) ?? operation;
      affectedRows = numberField(page, RESULT_FIELDS.UPDATE_COUNT) ?? affectedRows;
      stats = readStats(page) ?? stats;

      const next = textField(page, RESULT_FIELDS.NEXT);
      if (next === null) break;
      if (visited >= MAX_PAGES) {
        throw new TrinoTransportError(
          "engine",
          `${this.dialect.displayName} kept the statement open past ${MAX_PAGES} pages, so the answer was abandoned rather than reported as complete`,
        );
      }

      rejectForeignLink(next, this.origin);
      // oxlint-disable-next-line no-await-in-loop -- the next page exists only once this one has named it.
      answer = await this.request(
        { method: "GET", url: next, headers: {} },
        options.signal,
        options.maxRowBytes === undefined ? undefined : { cap: options.maxRowBytes, accepted: bytes },
      );
    }

    if (fieldNames === null && positional.length > 0) {
      throw new TrinoTransportError(
        "engine",
        `${this.dialect.displayName} sent rows it never declared columns for, so they cannot be read`,
      );
    }

    return {
      result: {
        rows: fieldNames === null ? [] : positional.map((row) => toRow(this.dialect, fieldNames, row)),
        fieldNames,
        columnTypes,
        queryId,
        operation,
        affectedRows,
        warnings: [...warnings.values()],
        stats,
        endedTransaction,
      },
      startedTransactionId,
    };
  }

  private async submit(sql: string, options: TrinoQueryOptions, transaction: string | undefined): Promise<PageAnswer> {
    return await this.request(
      {
        method: "POST",
        url: this.endpoint(STATEMENT_PATH),
        headers: this.submitHeaders(options, transaction),
        statement: withoutTerminator(sql, TRINO_SQL_GRAMMAR),
      },
      options.signal,
      options.maxRowBytes === undefined ? undefined : { cap: options.maxRowBytes, accepted: 0 },
    );
  }

  /** Terminate a statement this transport started, without letting the attempt mask the real failure. */
  private async abandon(queryId: string): Promise<void> {
    try {
      // Deliberately no signal: the caller's is very likely the aborted one that
      // brought us here, and passing it would abort the cleanup too.
      await this.cancel(queryId);
    } catch {
      // Best effort by construction. The statement's own failure is what the
      // caller asked about, and replacing it with "and the cancellation also
      // failed" would hide it.
    }
  }

  /**
   * Protocol headers, generated from the dialect's prefix exactly the way the
   * server generates them.
   *
   * Sent only on the submission: the protocol states the headers "are only
   * required in the initial POST request, and not when following the nextUri
   * links".
   */
  private submitHeaders(options: TrinoQueryOptions, transaction: string | undefined): Record<string, string> {
    const catalog = options.catalog ?? this.catalog;
    const schema = options.schema ?? this.schema;
    return {
      ...(transaction === undefined ? {} : { [this.header(HEADER_SUFFIXES.TRANSACTION_ID)]: transaction }),
      ...this.sessionHeaders(),
      [this.header(HEADER_SUFFIXES.TIME_ZONE)]: CLIENT_TIME_ZONE,
      ...(catalog === undefined || catalog === "" ? {} : { [this.header(HEADER_SUFFIXES.CATALOG)]: catalog }),
      ...(schema === undefined || schema === "" ? {} : { [this.header(HEADER_SUFFIXES.SCHEMA)]: schema }),
    };
  }

  /**
   * What identifies the session: the user and who we are. The credential and the accepted type are the connection's
   * own headers, sent on every request.
   */
  private sessionHeaders(): Record<string, string> {
    return {
      [this.header(HEADER_SUFFIXES.USER)]: this.user,
      [this.header(HEADER_SUFFIXES.SOURCE)]: CLIENT_SOURCE,
    };
  }

  /**
   * `X-<Product>-<Suffix>`, never written down whole, in the lower case the SDK's request names a header in (a header
   * name is case-insensitive on the wire).
   */
  private header(suffix: string): string {
    return `X-${this.dialect.headerPrefix}-${suffix}`.toLowerCase();
  }

  /** The URL of `path` on the connection's origin. */
  private endpoint(path: string): string {
    return endpointUrl(this.origin, path, (message) => new TrinoConfigError(message));
  }

  private async request(
    outgoing: Outgoing,
    signal: AbortSignal | undefined,
    budget: BodyBudget | undefined,
  ): Promise<PageAnswer> {
    const outcome = await this.send(outgoing, signal, budget);
    const page = asRecord(parseJson(outcome.text));
    if (page === null) {
      throw new TrinoTransportError(
        "unreachable",
        withDetail(
          `${this.dialect.displayName} answered something that is not a client protocol document`,
          outcome.text,
        ),
      );
    }

    return { page, headers: outcome.headers };
  }

  /**
   * One request, retried while the protocol says the failure was intermittent.
   *
   * The body is drained as text before anything is decided, so a refusal and a
   * result are read the same way, and each attempt's body, a refusal's as well as
   * a page's, is read under the same bound as it arrives: the caller's budget, or
   * the package's own. The SDK's request takes a signal on every request; one the
   * caller did not give is a signal that never fires, made for this request alone.
   */
  private async send(outgoing: Outgoing, signal?: AbortSignal, budget?: BodyBudget): Promise<HttpOutcome> {
    const bound = budget === undefined ? ANSWER_MAX_BYTES : budget.cap - budget.accepted + TRINO_PAGE_ENVELOPE_BYTES;
    for (let attempt = 1; ; attempt += 1) {
      let response: TextResponseWithHeaders<string>;
      try {
        // oxlint-disable-next-line no-await-in-loop -- an attempt is sent only once the one before it was refused.
        response = await this.http.request({
          method: outgoing.method,
          url: outgoing.url,
          headers: outgoing.headers,
          ...(outgoing.statement === undefined
            ? {}
            : { textBody: { contentType: SQL_CONTENT_TYPE, text: outgoing.statement } }),
          signal: signal ?? new AbortController().signal,
          maxResponseBytes: bound,
        });
      } catch (error) {
        if (!(error instanceof BodyPastBoundError)) throw error;
        // The read stopped at the first byte past `bound`, so one past it is the least that had arrived.
        if (budget !== undefined) throw new TrinoAnswerTooLargeError("bytes", budget.accepted + bound + 1, budget.cap);
        throw new TrinoTransportError(
          "engine",
          `${this.dialect.displayName} answered more than ${ANSWER_MAX_BYTES} bytes in one response, so it was not read`,
        );
      }

      if (response.status >= 200 && response.status < 300) {
        return { status: response.status, text: response.text, headers: response.headers };
      }

      const wait = retryDelayMs(response.status, response.retryAfter, attempt);
      if (wait === null) throw responseFailure(this.dialect, response.status, response.text);

      try {
        // oxlint-disable-next-line no-await-in-loop -- the protocol's own interval before the next attempt.
        await delay(wait, signal);
      } catch {
        // The wait rejects only when the caller's signal stops it.
        throw stoppedBy(this.dialect, signal);
      }
    }
  }
}

/** The transport the record opens every session with: the client protocol over the SDK's text transport. */
export const openHttpTransport: OpenTrinoTransport = (dialect, endpoint, lookup) =>
  new TrinoHttpTransport(dialect, endpoint, lookup);
