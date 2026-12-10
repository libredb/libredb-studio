/**
 * libSQL Hrana HTTP transport
 *
 * The only implementation of the `LibSQLTransport` seam, and the only file in the
 * provider allowed to know how Hrana encodes a request or a result: its
 * `/v2/pipeline` endpoint, its request/response envelope, its `baton` and its
 * `{ type, value }` value encoding. `seam-guard.test.ts` fails the build the
 * moment any of that vocabulary appears elsewhere in the directory, which is what
 * keeps "a WebSocket or embedded implementation is one new file" true rather than
 * aspirational.
 *
 * Zero runtime dependency: the statement is JSON in the body of a POST and the
 * answer comes back through the SDK's request (`@libredb/provider-sdk/net`), the
 * text transport Studio's own HTTP providers dial with: one Agent per session,
 * every socket resolved through the host's socket egress service, no redirect
 * followed, no proxy variable read, the answer counted as it streams and the TLS
 * verification stated rather than defaulted. `@libsql/client` would add a
 * dependency to speak a protocol that is three JSON shapes wide.
 *
 * Four measured shapes drive nearly every decision below (2026-08-27, against
 * `ghcr.io/tursodatabase/libsql-server` running sqld 0.24.33 and against a Turso
 * Cloud database, both SQLite 3.47.0), and each is the opposite of what a JSON
 * API teaches:
 *
 * - A failed statement answers HTTP **200**. `response.ok` says the pipeline was
 *   accepted, never that the statement ran, so the failure is read out of
 *   `results[]` (the same trap Trino's provider documents).
 * - An AUTH failure uses a different envelope entirely - `{"error": "<string>"}`
 *   under 401 with no token and under **400** with a malformed one - so the error
 *   path must not assume the `{ message, code }` object shape.
 * - Every integer arrives as a decimal STRING, including `last_insert_rowid`.
 *   That is the protocol protecting 64-bit values from a double, and reading them
 *   with `Number()` throws that protection away.
 * - `GET /version` is a sqld route that Turso Cloud does not have. A deployment
 *   that publishes no version is not a broken one.
 */

import {
  createTextTransport,
  describeFetchFailure,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type TextTransport,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { keyRowsByPosition, uniqueFieldNames } from "@libredb/provider-sdk/rows";
import { LibSQLConfigError } from "./errors";
import { isSQLiteInt64Digits } from "./int64";
import {
  type LibSQLBatchOutcome,
  type LibSQLExecuteOptions,
  type LibSQLRow,
  type LibSQLStatement,
  type LibSQLStatementResult,
  type LibSQLTransport,
  LibSQLBodyLimitError,
  LibSQLDeadlineError,
  LibSQLTransportError,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

/**
 * The most bytes an answer may carry when its caller states no bound of its own: 256 MiB. Every request of the SDK's
 * transport names a bound and the body is counted as it streams, so an answer past this one is refused rather than
 * held whole. Half of the longest string the runtimes decode one body into (V8's 2^29 - 24 UTF-16 code units, Node 24
 * and Bun alike), so a body under the bound always decodes; the legacy provider's `fetch` read a body whole and failed
 * on one past that length with the runtime's own error.
 */
export const ANSWER_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The most requests one session has in flight at once, each on a socket of its own; a further request waits for one.
 * The panels the provider reads at once are two (`readOverview`'s version read beside its batch), and the editor's,
 * the tree's and the monitoring's calls of one connection share a session, so eight leaves room for each without
 * opening a socket per click.
 */
export const MAX_SOCKETS = 8;

const PIPELINE_PATH = "/v2/pipeline";
const VERSION_PATH = "/version";

const NOT_AN_ENVELOPE = "The server answered with a body that is not a libSQL answer";
/** The most bytes the version route's answer may carry: one line naming a build. */
const VERSION_MAX_BYTES = 4096;
const NO_RESULT = "The server accepted the pipeline and returned no result for the statement";

// ============================================================================
// Wire shapes
// ----------------------------------------------------------------------------
// Documented in full because this file is the record of what the wire looks like.
// Members are `unknown` where the code guards them: the shape is what the server
// promised, not what a proxy in front of it is guaranteed to deliver.
// ============================================================================

/** A value as Hrana spells it, in either direction. */
interface HranaValue {
  type?: unknown;
  value?: unknown;
  base64?: unknown;
}

interface HranaColumn {
  name?: unknown;
  decltype?: unknown;
}

interface HranaStatementResult {
  cols?: unknown;
  rows?: unknown;
  affected_row_count?: unknown;
  last_insert_rowid?: unknown;
  query_duration_ms?: unknown;
  /**
   * Declared and deliberately NOT surfaced, so this file stays the record of what
   * the wire carries (the seam guard checks that every one of these is named here
   * and nowhere else):
   *
   * - `replication_index` is the primary's frame number, and it is one of the two
   *   places the deployments differ - "1" on a self-hosted sqld, null on Turso
   *   Cloud. Nothing in the product consumes it, and widening the neutral result
   *   for it would force an embedded implementation to fabricate a value.
   * - `rows_read` and `rows_written` are Turso's BILLING counters for the
   *   statement. They are honest numbers about work done, but not about the result:
   *   `SELECT COUNT(*)` reads 2000 rows and returns one, so surfacing either as a
   *   row count would report the wrong number in the one place a user checks.
   */
  replication_index?: unknown;
  rows_read?: unknown;
  rows_written?: unknown;
}

/**
 * The pipeline envelope itself, declared for the same reason.
 *
 * `baton` is the handle for a server-side stream and `base_url` is where a
 * continuation must be sent. Both are answered on every call and both are ignored:
 * this transport closes its stream in the same request, so there is never a
 * continuation to route. An interactive transaction is exactly the feature that
 * would consume them, and `supportsTransactions: false` in the provider is the
 * other half of that decision.
 */
interface HranaPipelineEnvelope {
  baton?: unknown;
  base_url?: unknown;
  results?: unknown;
}

// ============================================================================
// Pure helpers
// ============================================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * An integer the protocol sent as a decimal string, as a number where a double
 * holds it exactly and as that same string where it does not.
 *
 * SQLite integers and rowids are 64-bit, and Hrana quotes them for exactly this
 * reason. `Number("9007199254740993")` answers 9007199254740992 - a corruption
 * nothing downstream can detect, which is why Trino's provider quotes wide
 * integers before parsing (#460). Here the wire has already done that work, so
 * the only mistake available is undoing it.
 */
function decodeInteger(raw: unknown): number | string | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) ? raw : String(raw);
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  return Number.isSafeInteger(parsed) ? parsed : raw;
}

/**
 * Base64 as bytes. Blobs are the one SQLite type JSON cannot carry directly.
 *
 * A `Buffer`, not a plain `Uint8Array`, because the rows leave through
 * `JSON.stringify` on their way to the browser: a plain `Uint8Array` is written as an
 * object keyed by index (`{"0":222,"1":173,...}`), which the grid showed as JSON and
 * the SQL export wrote back as quoted text. A `Buffer` IS a `Uint8Array`, and it
 * serializes to `{"type":"Buffer","data":[...]}`, the form `asBytes` in
 * `src/lib/export/binary.ts` reads. The SQLite driver seam makes the same choice.
 *
 * A small decoded value is a slice of Node's shared Buffer pool, so its `.buffer` is
 * that pool: a consumer that reaches past the view must honour `byteOffset` and
 * `byteLength`, or copy the bytes out first.
 */
function decodeBlob(raw: unknown): Uint8Array | null {
  if (typeof raw !== "string") return null;
  return Buffer.from(raw, "base64");
}

/**
 * One wire value as a JavaScript one.
 *
 * An unrecognised `type` decodes to null rather than to its raw envelope: a
 * future value type rendered as `{"type":"vector","value":…}` in a results grid
 * would look like data the engine returned, and null at least reads as "nothing
 * this build understands". Hrana has added types before (`blob` and `float` were
 * not in the first version), so this branch is reachable by design.
 */
function decodeValue(raw: unknown): unknown {
  const value = asRecord(raw);
  if (!value) return null;

  switch (value.type) {
    case "null":
      return null;
    case "integer":
      return decodeInteger(value.value);
    case "float":
      return typeof value.value === "number" ? value.value : Number(value.value);
    case "text":
      return typeof value.value === "string" ? value.value : String(value.value ?? "");
    case "blob":
      return decodeBlob(value.base64);
    default:
      return null;
  }
}

/**
 * Sending one back
 * ----------------
 * `decodeInteger` above is lossy in ONE direction that matters: `9007199254740993`
 * the integer and `'9007199254740993'` the text both leave this transport as the
 * same JavaScript string, so a value arriving in a bind carries no clue which it
 * was. SQLite settles it by the COLUMN's affinity, and only for a column that HAS
 * one: measured 2026-09-18 against sqld 0.24.33
 * (`ghcr.io/tursodatabase/libsql-server:v0.24.33`, SQLite 3.45.1), on a row whose
 * key is 9007199254740993 -
 *
 *   column declared   | bound as text | bound as an integer
 *   INTEGER / NUMERIC |       matches |             matches
 *   TEXT              |       matches |             matches
 *   BLOB / undeclared |   NO MATCH    |             matches
 *
 * INTEGER and NUMERIC affinity convert the text to a number before comparing and
 * TEXT affinity converts the integer to text, so those answer the same either way.
 * A column declared BLOB or declared NOTHING has NO affinity: SQLite compares the
 * operands as they stand, a text is never equal to an integer, and the row the grid
 * just read cannot be found again - `UPDATE ... WHERE id = ?` reports 0 rows changed
 * and the editor tells the user nothing happened. Measured here before the fix:
 * INTEGER 1 row, TEXT 1 row, BLOB 0 rows, undeclared 0 rows.
 *
 * Note what this is NOT: unlike bun:sqlite, the libSQL read side never rounds - the
 * neighbouring row is never edited on either side of this change. Hrana quotes its
 * integers, so the damage here is a silent no-op, not a wrong write.
 *
 * The affinity is not knowable here - a bind is a value, with no column attached,
 * and the protocol never names the column an operand belongs to - so the seam
 * answers the question it CAN answer exactly: it accepts back precisely what it
 * handed out. `decodeInteger` emits these digits for one input only, a 64-bit
 * integer outside the safe range, so reading them back as that integer is its exact
 * inverse and every other string is left alone.
 *
 * WHICH strings those are is not restated here: `./int64.ts` states it once, with the
 * full list of shapes that stay text.
 *
 * What that costs, measured and accepted: in a column with NO affinity that
 * genuinely stores this shape as TEXT, the bind now misses where it used to match.
 * That is the same ambiguity read from the other end, it cannot be resolved without
 * the affinity, and the integer reading is the one these digits exist for. A
 * TEXT-declared column is NOT affected - TEXT affinity converts the bind back to
 * text - so an ordinary textual key still matches as text.
 *
 * It is the rule Studio's SQLite driver applies, by design: the two hand out the same
 * shape, so they must accept the same shape back. `./int64.ts` is the package's own copy
 * of it, held to the same table of inputs by tests/unit/int64-bind.test.ts.
 */

/**
 * One JavaScript parameter as a wire value.
 *
 * `bigint` is encoded from its own decimal form rather than through `Number`, for
 * the reason `decodeInteger` states in the other direction. A boolean becomes 1
 * or 0 because that is what SQLite stores - it has no boolean type - and a `Date`
 * becomes an ISO 8601 string because that is the only form SQLite's own date
 * functions read. A STRING carrying the digits of a past-2^53 integer goes back as
 * the integer it was read as, for the reason above; every other string is text.
 */
function encodeValue(param: unknown): HranaValue {
  if (param === null || param === undefined) return { type: "null" };
  if (typeof param === "bigint") return { type: "integer", value: param.toString() };
  if (typeof param === "boolean") return { type: "integer", value: param ? "1" : "0" };
  if (typeof param === "number") {
    return Number.isInteger(param) ? { type: "integer", value: param.toString() } : { type: "float", value: param };
  }
  if (param instanceof Uint8Array) return { type: "blob", base64: Buffer.from(param).toString("base64") };
  if (param instanceof Date) return { type: "text", value: param.toISOString() };
  // Only a real string, never `String(param)` of some other object: the read side
  // hands out strings and nothing else, so nothing else can be a value it emitted.
  if (typeof param === "string" && isSQLiteInt64Digits(param)) return { type: "integer", value: param };
  return { type: "text", value: String(param) };
}

/**
 * The column names and the types the engine declared for them.
 *
 * The names are the declared ones through `uniqueFieldNames`: a column the engine did not
 * name is `(No column name)` and a repeated name is numbered `id (2)`, so every column keeps a
 * key of its own. A positional `column_N` used to stand in for a missing name, and it could
 * collide with a column the statement itself named `column_1`.
 */
function readColumns(cols: unknown): { fieldNames: string[]; columnTypes: Record<string, string> } {
  if (!Array.isArray(cols)) return { fieldNames: [], columnTypes: {} };

  const declared = cols.map((raw) => (asRecord(raw) ?? {}) as HranaColumn);
  const fieldNames = uniqueFieldNames(declared.map((col) => (typeof col.name === "string" ? col.name : "")));
  // `Object.fromEntries` defines each type as an own property, so a column named `__proto__` keeps its type.
  const columnTypes: Record<string, string> = Object.fromEntries(
    declared.flatMap((col, index) =>
      typeof col.decltype === "string" && col.decltype !== "" ? [[fieldNames[index], col.decltype] as const] : [],
    ),
  );

  return { fieldNames, columnTypes };
}

/**
 * The rows, keyed by position under `fieldNames`. A row that is not a list, or carries a value
 * count other than the column count, is refused by `keyRowsByPosition` rather than padded.
 */
function readRows(rows: unknown, fieldNames: string[]): LibSQLRow[] {
  if (!Array.isArray(rows)) return [];

  const values = rows.map((raw) => (Array.isArray(raw) ? raw.map(decodeValue) : []));
  return keyRowsByPosition(fieldNames, values, (message) => new LibSQLTransportError(message, 200));
}

function toNumber(raw: unknown, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * One step of an answered pipeline as an outcome.
 *
 * A step the server did not send becomes that statement's OWN failure rather
 * than shifting every later result onto the wrong statement - the shape a short
 * answer would otherwise silently produce.
 */
function readOutcome(raw: unknown): LibSQLBatchOutcome {
  const step = asRecord(raw);
  if (!step) return { ok: false, error: new LibSQLTransportError(NO_RESULT, 200) };

  if (step.type === "error") {
    const error = asRecord(step.error);
    const message = typeof error?.message === "string" ? error.message : "the statement failed";
    const code = typeof error?.code === "string" ? error.code : null;
    // Status 200 is the truth here and is carried deliberately: the provider maps
    // this to a QueryError so the user reads SQLite's own wording, and a reader of
    // the raw error should see that the transport itself succeeded.
    return { ok: false, error: new LibSQLTransportError(message, 200, code) };
  }

  return { ok: true, result: toStatementResult(asRecord(step.response)?.result) };
}

function toStatementResult(raw: unknown): LibSQLStatementResult {
  const result = (asRecord(raw) ?? {}) as HranaStatementResult;
  const { fieldNames, columnTypes } = readColumns(result.cols);

  return {
    rows: readRows(result.rows, fieldNames),
    fieldNames,
    columnTypes,
    affectedRowCount: toNumber(result.affected_row_count, 0),
    lastInsertRowId: result.last_insert_rowid === null ? null : decodeInteger(result.last_insert_rowid),
    executionTimeMs: toNumber(result.query_duration_ms, 0),
  };
}

/**
 * The error a non-2xx response carried.
 *
 * Two envelopes, both measured: the auth failures answer `{"error": "<string>"}`
 * while other refusals may answer the `{ message, code }` object the statement
 * path uses. Anything else falls back to the raw body, trimmed, because a proxy's
 * HTML page is more use to a reader than "request failed".
 */
function httpError(status: number, text: string): LibSQLTransportError {
  const body = asRecord(parseJson(text));
  const bare = typeof body?.error === "string" ? body.error : null;
  const nested = asRecord(body?.error);
  const message =
    bare ??
    (typeof nested?.message === "string" ? nested.message : null) ??
    (text.trim() === "" ? `HTTP ${status}` : text.trim());
  const code = typeof nested?.code === "string" ? nested.code : null;

  return new LibSQLTransportError(`libSQL request failed: ${message}`, status, code);
}

/**
 * The `Authorization` header a connection's credential makes, or undefined when it has none.
 *
 * The scheme follows the connection, never the deployment:
 *
 * - A non-empty `user` sends `Basic base64(user:password)`, with an empty password when the connection has
 *   none. That is the pair sqld checks when it is started with `SQLD_HTTP_AUTH="basic:<base64(user:password)>"`,
 *   which sqld calls legacy HTTP basic authentication and chooses ahead of any JWT key it was also given.
 * - Otherwise the password is a TOKEN and goes as `Bearer <password>`: Turso Cloud mints a JWT per database, and
 *   sqld started with a JWT key checks the same header.
 * - With neither, no header at all, which is what an unauthenticated local sqld expects: an empty bearer is a
 *   400 there rather than an anonymous connection.
 *
 * A basic-auth sqld would also accept `Bearer <base64(user:password)>`, but only through leniency: its HttpBasic
 * strategy splits the header at the first space, discards the scheme and accepts any token that CONTAINS the
 * configured credential. Read from the sqld source (`libsql-server/src/auth/user_auth_strategies/http_basic.rs`,
 * identical at libsql-server-v0.24.32, v0.24.33 and main), not measured against a live server here. Sending the
 * scheme the server is configured for keeps that leniency out of the contract.
 *
 * The pair is encoded as UTF-8, the charset RFC 7617 names for Basic. Base64 has no character that ends a header
 * line, so a user or password holding one cannot reach the request as a header it refuses.
 */
function authorizationFor(user: string | undefined, password: string | undefined): string | undefined {
  if (user) return `Basic ${Buffer.from(`${user}:${password ?? ""}`, "utf8").toString("base64")}`;
  return password ? `Bearer ${password}` : undefined;
}

/** The answer of one request passed its byte bound: `send` reads it as the seam's `LibSQLBodyLimitError`. */
class AnswerTooLarge extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnswerTooLarge";
  }
}

/**
 * The SDK request's failures, built as the seam's own errors (the SDK's `TransportFailures`): a refused option or
 * request is a configuration error raised before any socket; a deadline is `LibSQLDeadlineError`; an answer past its
 * bound is read by `send` as `LibSQLBodyLimitError`; a refused redirect is the SDK's sentence alone; and every other
 * request that got no answer is a `LibSQLTransportError` of status 0, worded as the legacy provider's `fetch` failures
 * were, by `describeFetchFailure` over what the runtime raised, where it raised something.
 */
function hranaFailures(originUrl: string): TransportFailures {
  const failed = (message: string): string => `libSQL request failed: ${message}`;
  return {
    refusal: (message) => new LibSQLConfigError(message),
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) => {
      if (kind === "timeout") return new LibSQLDeadlineError(failed(message));
      if (kind === "too-large") return new AnswerTooLarge(message);
      // The SDK's redirect sentence, as the legacy provider's refusal of a 3xx carried it: naming the status and the
      // target's origin only, without the request prefix.
      if (kind === "redirect") return new LibSQLTransportError(message, 0);
      const worded =
        detail?.cause !== undefined && detail.truncated !== true
          ? describeFetchFailure(detail.cause, originUrl)
          : message;
      return new LibSQLTransportError(failed(worded), 0);
    },
    unreachable: (endpoint, waitedMs) =>
      new LibSQLTransportError(failed(`${endpoint} could not be reached within ${waitedMs}ms`), 0),
  };
}

/** Where a session's transport dials, and with which credential and verification. */
export interface HranaEndpoint {
  /** The host as the connection names it, or the tunnel's local end, which the socket dials. */
  readonly host: string;
  readonly port: number;
  /** HTTPS, verified, when true; plain HTTP otherwise (the connection's TLS mode `disable`, or no TLS at all). */
  readonly secure: boolean;
  /**
   * The name the server's certificate is checked against on HTTPS: the connection's host, or the tunnel's far end,
   * never the local forward the socket dials.
   */
  readonly identity: string;
  readonly user?: string;
  readonly password?: string;
  /** The source of the lookup every socket dials through: the host's socket egress service. */
  readonly lookup: LookupSource;
}

// ============================================================================
// Transport
// ============================================================================

export class LibSQLHranaTransport implements LibSQLTransport {
  public readonly kind = "hrana-http" as const;

  private readonly origin: HttpOrigin;
  private readonly http: TextTransport;

  /**
   * Builds the session's request: the origin validated, and on HTTPS the server's certificate verified against the
   * runtime's trust store and checked against `identity` on every mode the connection states but `disable`, which is
   * what the legacy provider's `fetch` did (decision D11 of the libSQL move: never weaker). The constructor opens
   * nothing; the egress service's refusal of a literal address is raised here, as the service raised it.
   */
  constructor(endpoint: HranaEndpoint) {
    this.origin = httpOrigin(
      endpoint.secure ? "https" : "http",
      endpoint.host,
      endpoint.port,
      (message) => new LibSQLConfigError(message),
    );
    const authorization = authorizationFor(endpoint.user, endpoint.password);
    this.http = createTextTransport({
      origin: this.origin,
      tls: endpoint.secure ? { rejectUnauthorized: true, identity: endpoint.identity } : null,
      maxSockets: MAX_SOCKETS,
      headers: authorization === undefined ? {} : { authorization },
      lookup: endpoint.lookup,
      failures: hranaFailures(endpointUrl(this.origin, "/", (message) => new LibSQLConfigError(message))),
    });
  }

  public async execute(sql: string, options: LibSQLExecuteOptions): Promise<LibSQLStatementResult> {
    const [outcome] = await this.pipeline([{ sql, params: options.params }], options);
    // A single statement raises its own failure rather than handing one back: the
    // caller asked one question, so there is no other panel for the answer to
    // cost. `executeBatch` is the shape for the other case.
    if (!outcome || !outcome.ok) throw outcome?.error ?? new LibSQLTransportError(NO_RESULT, 200);
    return outcome.result;
  }

  public async executeBatch(
    statements: LibSQLStatement[],
    options: LibSQLExecuteOptions,
  ): Promise<LibSQLBatchOutcome[]> {
    if (statements.length === 0) return [];
    return this.pipeline(statements, options);
  }

  /**
   * One round trip carrying every statement, and one outcome per statement.
   *
   * `close` travels with the statements instead of following them. Hrana keeps a
   * server-side stream alive between requests and hands back a `baton` to
   * continue it; a provider that never continues one must close it in the same
   * request, or every call leaves a stream for the server to time out.
   */
  private async pipeline(statements: LibSQLStatement[], options: LibSQLExecuteOptions): Promise<LibSQLBatchOutcome[]> {
    const requests: Record<string, unknown>[] = statements.map((statement) => {
      const stmt: Record<string, unknown> = { sql: statement.sql };
      // Omitted rather than sent empty: an `args` member on a statement with no
      // placeholders is accepted, but sending one makes every log and every
      // capture of a plain statement look parameterised.
      if (statement.params && statement.params.length > 0) stmt.args = statement.params.map(encodeValue);
      return { type: "execute", stmt };
    });
    requests.push({ type: "close" });

    const text = await this.send(JSON.stringify({ requests }), options);

    const envelope = asRecord(parseJson(text)) as HranaPipelineEnvelope | null;
    const results = envelope?.results;
    // The envelope is the transport's own contract, so a body that is not one
    // fails the whole call: there is no per-statement answer to hand back.
    if (!Array.isArray(results)) throw new LibSQLTransportError(NOT_AN_ENVELOPE, 200);

    return statements.map((_statement, index) => readOutcome(results[index]));
  }

  /**
   * The server's version, or null. A deployment without the route, an answer that is not 2xx, a redirect (refused,
   * never followed) and a server that could not be reached are all "no version to show" for this call: the version
   * panel's connection has already been established by the time it runs, so a failure here cannot mean the server is
   * down. A configuration refusal and the egress service's refusal are raised as they are.
   */
  public async serverVersion(signal: AbortSignal): Promise<string | null> {
    try {
      const response = await this.http.request({
        method: "GET",
        url: endpointUrl(this.origin, VERSION_PATH, (message) => new LibSQLConfigError(message)),
        signal,
        maxResponseBytes: VERSION_MAX_BYTES,
      });
      if (response.status < 200 || response.status > 299) return null;
      const text = response.text.trim();
      return text === "" ? null : text;
    } catch (error) {
      if (error instanceof LibSQLTransportError || error instanceof AnswerTooLarge) return null;
      throw error;
    }
  }

  /** Destroys the session's sockets; every pipeline has already closed its own server-side stream. */
  public close(): void {
    this.http.close();
  }

  private async send(body: string, options: LibSQLExecuteOptions): Promise<string> {
    const maxBodyBytes = options.maxBodyBytes ?? ANSWER_MAX_BYTES;
    let response: Awaited<ReturnType<TextTransport["request"]>>;
    try {
      response = await this.http.request({
        method: "POST",
        url: endpointUrl(this.origin, PIPELINE_PATH, (message) => new LibSQLConfigError(message)),
        body,
        signal: options.signal,
        maxResponseBytes: maxBodyBytes,
      });
    } catch (error) {
      if (error instanceof AnswerTooLarge) throw new LibSQLBodyLimitError(maxBodyBytes);
      throw error;
    }
    if (response.status < 200 || response.status > 299) throw httpError(response.status, response.text);
    return response.text;
  }
}
