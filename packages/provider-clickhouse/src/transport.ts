/**
 * ClickHouse transport seam
 *
 * Provider logic never talks to the server directly. It goes through this
 * interface, so the request that carries a statement over the HTTP interface is
 * one module and every reader (the object tree, the panels, maintenance, the
 * agent boundary's proof, the cancel) is written against what a caller needs,
 * not against how one source encodes it. Anything the HTTP interface invented -
 * its response envelope, its parameter names, its summary fields - stays inside
 * the module that reads a response (`results.ts`) and the one that sends a
 * request (`http-transport.ts`).
 *
 * Apart from the error types this file is purely structural: no I/O.
 */
import type { LookupSource, NetworkFailureKind } from "@libredb/provider-sdk/net";

/**
 * One result row, keyed by the names in `fieldNames`.
 *
 * ClickHouse has no projection that produces a non-object row, so this type is
 * honest rather than a cast.
 */
export type ClickHouseRow = Record<string, unknown>;

/**
 * Normalized outcome of one statement.
 *
 * `columnTypes` sits in the neutral type because any ClickHouse client knows
 * the types of the columns it received; it is not an artefact of one protocol.
 * `rawText` is neutral for the same reason: output formats are a server
 * feature, not an HTTP feature.
 */
export interface ClickHouseQueryResult {
  rows: ClickHouseRow[];

  /**
   * Column order as the server declared it, or null when the source could not
   * describe the rows (see `rawText`). Declared order matters: it is the only
   * way to render columns the way the statement projected them.
   *
   * Every name is unique, and it is the key each row and `columnTypes` use: a
   * name the server declares twice (a join can qualify a column into a name the
   * statement already has, `b.x`) is numbered with the SDK's `uniqueFieldNames`,
   * and its value read by position, because two values under one key would
   * leave one.
   */
  fieldNames: string[] | null;

  /**
   * Declared type per column, verbatim as ClickHouse spells it - `Int32`,
   * `Nullable(String)`, `Map(String, UInt8)`, `Enum8('x' = 1)`,
   * `LowCardinality(String)`. Collapsing these onto a generic family loses the
   * wrapper, and the wrapper is exactly what tells a user whether a column is
   * nullable or low-cardinality. Null when the source could not describe the
   * rows.
   */
  columnTypes: Record<string, string> | null;

  executionTimeMs: number;

  /**
   * How many rows the server says the statement changed.
   *
   * Report this verbatim and never derive it: an `ALTER TABLE ... UPDATE` and a
   * lightweight `DELETE FROM` both report zero even though the mutation really
   * applied, because they are queued as background mutations.
   */
  mutationCount: number;

  /**
   * The result verbatim as text, set only when the statement produced something
   * other than the envelope the request asks for (an explicit `FORMAT JSON`
   * included): an explicit `FORMAT` clause in the user's own SQL wins over the
   * format the request asks for, so `SELECT 1 FORMAT TSV` comes back as TSV.
   * `fieldNames` and `columnTypes` are null whenever this is set.
   */
  rawText: string | null;
}

/** Per-statement options. */
export interface ClickHouseQueryOptions {
  /**
   * Run this one statement against a different database than the connection's,
   * without rewriting the statement.
   */
  database?: string;

  /**
   * ClickHouse settings to apply to this statement only: a deadline
   * (`max_execution_time`), a read-only guard (`readonly`) or a row bound,
   * without the seam growing a field per concern. Values are stringified by the
   * implementation; booleans are accepted because the server takes `true` and
   * `false` for boolean settings.
   */
  settings?: Record<string, string | number | boolean>;

  /**
   * Ends the whole exchange, client side: the connect, the handshake and a body
   * that stops arriving part-way, which a server-side execution limit cannot
   * bound because it starts counting only once the server accepted the
   * statement. The call's own signal, or one composed with a bound of the
   * caller's. Required: no statement is sent without one.
   */
  signal: AbortSignal;

  /**
   * The id this statement runs under on the server, so it can be stopped later
   * by that id (`KILL QUERY WHERE query_id = ...`). Left out, the server makes
   * one up, which nothing outside it can know.
   */
  queryId?: string;

  /**
   * The most bytes this statement's answer may carry. The implementation stops
   * reading at the first chunk that crosses it, closes the exchange, and throws
   * `ClickHouseBodyLimitError`, so a result larger than the caller can use is
   * never held whole in memory. Left out, the implementation's own bound applies.
   */
  maxBodyBytes?: number;
}

/**
 * The seam itself. Every ClickHouse metric, session and storage statistic the
 * provider needs is a `system.*` table reachable by SQL, so there is no second
 * entry point beside `query()`.
 */
export interface ClickHouseTransport {
  query(sql: string, opts: ClickHouseQueryOptions): Promise<ClickHouseQueryResult>;
  close(): void;
}

/** The server one session dials, its every field resolved from the connection the open was handed. */
export interface ClickHouseEndpoint {
  readonly host: string;
  readonly port: number;
  /** HTTPS when true. */
  readonly secure: boolean;
  /** The name the server's certificate is checked against: the host, or the SSH tunnel's far end. */
  readonly identity: string;
  /** True when `host` and `port` are an SSH tunnel's local forward, so `identity` is the far end it forwards to. */
  readonly tunnelled: boolean;
  readonly user?: string;
  readonly password?: string;
  /** The database every statement runs in, unless a statement names another. */
  readonly database?: string;
}

/**
 * Builds the transport of one session: the request over ClickHouse's HTTP interface (`http-transport.ts`), which
 * resolves every host it dials through the lookup `lookup` answers, the open's egress service.
 */
export type OpenClickHouseTransport = (endpoint: ClickHouseEndpoint, lookup: LookupSource) => ClickHouseTransport;

/**
 * The exception codes the provider branches on, read back from the live
 * server's own numbering rather than transcribed from documentation
 * (`SELECT number, errorCodeToName(toUInt32(number)) FROM numbers(1500)` on
 * 26.7.1.1315), and frozen so every module and test shares one definition.
 */
export const CLICKHOUSE_ERROR_CODES = Object.freeze({
  /** A statement ClickHouse does not implement, such as a bare `UPDATE ... SET`. */
  NOT_IMPLEMENTED: 48,
  UNKNOWN_TABLE: 60,
  SYNTAX_ERROR: 62,
  UNKNOWN_DATABASE: 81,
  /** A user without the grant for the table it asked for. */
  ACCESS_DENIED: 497,
  AUTHENTICATION_FAILED: 516,
} as const);

export type ClickHouseErrorName = keyof typeof CLICKHOUSE_ERROR_CODES;

/**
 * Stand-in name for a failure that never reached the server, or reached it and
 * came back without an exception name to read - a refused socket, an aborted
 * request. Inventing a specific name would let a caller believe the server had
 * spoken.
 */
export const CLICKHOUSE_UNKNOWN_ERROR_NAME = "CLICKHOUSE_ERROR";

/**
 * How a request that never got an answer failed, where that is a reason to report a connection failure: the runtime's
 * network failure kinds (a refused socket, a name that does not resolve, a connect that timed out, a reset, a TLS
 * failure), and a redirect, which is refused unfollowed.
 */
export type ClickHouseFailureKind = NetworkFailureKind | "redirect";

/**
 * Codes that mean "this surface is not available here", as opposed to "this
 * request was wrong": a user without monitoring grants and a deployment with
 * `query_log` switched off are both ordinary, so every monitoring read degrades
 * to an empty panel on these two codes and only these two. Anything else keeps
 * propagating: hiding a syntax error behind an empty panel is the failure this
 * list exists to prevent.
 */
const MONITORING_UNAVAILABLE_CODES: readonly number[] = [
  CLICKHOUSE_ERROR_CODES.ACCESS_DENIED,
  CLICKHOUSE_ERROR_CODES.UNKNOWN_TABLE,
];

/**
 * Normalized transport failure.
 *
 * `code` is ClickHouse's numeric exception code and is the only thing callers
 * branch on: the server reports it as a discrete value, whereas the symbolic
 * name has to be recovered from the message prose. `name` carries that symbol
 * anyway, overriding the class name, because it is the vocabulary a ClickHouse
 * user already reads in `clickhouse-client` output; the class stays recoverable
 * through `instanceof`.
 *
 * `failure` says how a request that never got an answer failed (refused, timed
 * out, ...). It is set only alongside code 0, where the server named nothing.
 */
export class ClickHouseTransportError extends Error {
  constructor(
    message: string,
    public readonly code: number,
    name: string = CLICKHOUSE_UNKNOWN_ERROR_NAME,
    public readonly failure?: ClickHouseFailureKind,
  ) {
    super(message);
    this.name = name;
    // Subclassing a builtin loses the prototype under a downlevel emit, which
    // would make every instanceof check quietly fall through.
    Object.setPrototypeOf(this, ClickHouseTransportError.prototype);
  }

  /** True when this failure is the named one. Keyed by name so no call site spells a number. */
  is(errorName: ClickHouseErrorName): boolean {
    return this.code === CLICKHOUSE_ERROR_CODES[errorName];
  }

  /** True when a monitoring read should degrade to empty instead of surfacing this. */
  isMonitoringUnavailable(): boolean {
    return MONITORING_UNAVAILABLE_CODES.includes(this.code);
  }
}

/**
 * An answer that ran past `ClickHouseQueryOptions.maxBodyBytes`, or one whose named response header ran past the
 * SDK's bound for one header value: refused unread rather than cut. A transport error like every other throw out of
 * the seam, with code 0 because the server named nothing: the client stopped reading. Its message is the request's
 * own, naming the bound and, for a header, the header, never a value.
 */
export class ClickHouseBodyLimitError extends ClickHouseTransportError {
  constructor(message: string) {
    super(message, 0);
    Object.setPrototypeOf(this, ClickHouseBodyLimitError.prototype);
  }
}

/**
 * A statement whose signal ended at its deadline before the answer was read: the client stopped waiting, so the
 * server named nothing (code 0). Studio reads it as a timeout, never as a connection failure.
 */
export class ClickHouseDeadlineError extends ClickHouseTransportError {
  constructor(message: string) {
    super(message, 0);
    Object.setPrototypeOf(this, ClickHouseDeadlineError.prototype);
  }
}
