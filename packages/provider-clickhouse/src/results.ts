/**
 * One answer of ClickHouse's HTTP interface read into the seam's result, and the
 * only module of the package that knows how that interface encodes a result: the
 * envelope the request asks for, the four response headers a result is read
 * with, and the exception text of a failure.
 *
 * Three measured shapes drive nearly every decision below, and all three are the
 * opposite of what a JSON API teaches:
 *
 * - Failures are real status codes, so the status is the whole test and the
 *   body is never inspected to find out whether the statement failed.
 * - An error body is plain TEXT even when the content type says
 *   `application/json`, so it must never reach `JSON.parse`.
 * - A successful write answers 200 with NO body, and its row count lives only in
 *   a header, so an empty body is success rather than an error.
 *
 * What a row carries is positional on the wire and keyed here, each value under
 * the unique name the SDK's `uniqueFieldNames` gave its column, and
 * `positionalRows` reads the keyed rows back in column order for an answer whose
 * rows are positional.
 */
import { uniqueFieldNames } from "@libredb/provider-sdk/rows";
import { type ClickHouseQueryResult, type ClickHouseRow, ClickHouseTransportError } from "./transport";

/**
 * The envelope this module parses, asked for per statement instead of appended
 * to the user's SQL, so what the editor sends is what the server parses.
 *
 * JSONCompact and not JSON, because only a positional row keeps every value.
 * Measured on 26.7.1.1315: the engine qualifies a joined column itself (`b.x`),
 * and that name can collide with a column already called `b.x`, so
 * `SELECT a.x, b.x, 3 AS \`b.x\` FROM (SELECT 1 AS x) a, (SELECT 2 AS x) b`
 * declares `b.x` twice. Under JSON the row is the object
 * `{"x": 1,"b.x": 2,"b.x": 3}` and JSON.parse keeps only 3; under JSONCompact it
 * is `[1, 2, 3]`, with the same `meta` and the same 64-bit and Decimal quoting.
 */
const RESPONSE_FORMAT = "JSONCompact";

/**
 * The request parameters every statement is sent with, after the caller's own settings so none of them can change
 * them: this module reads the answer they ask for and no other.
 *
 * - `default_format`: the envelope above.
 * - `output_format_json_quote_64bit_integers`: without it a UInt64 arrives as an unquoted JSON number and JSON.parse
 *   rounds 18446744073709551615 to ...552000. Quoted, it arrives as a string.
 * - `output_format_json_quote_decimals`: the same rounding for Decimal, which the setting above does not cover:
 *   measured on 26.9.9.28, a Decimal(38,10) holding 12345678901234567890.1234567891 arrived unquoted and was shown as
 *   12345678901234567000. Measured 2026-09-19 on 26.8.6.5 through Studio's row editor, with two rows one unit
 *   apart in the last place read back as `JSON.parse` leaves them: `Decimal(15, 6)` 123456789.012345 and ...346
 *   stayed two doubles and `WHERE k = ...345` matched its own row; `Decimal(18, 6)` 123456789012.345678 and ...679
 *   both became 123456789012.34567, which matched both rows; `Decimal(38, 10)` the same at 26 digits. So a declared
 *   precision of fifteen or fewer cannot round, and the editor refuses a decimal key past it.
 * - `output_format_json_quote_denormals`: JSON has no number for inf, -inf or nan, and without it ClickHouse writes
 *   them as `null`: measured on 26.9.18.11, a non-Nullable Float64 holding inf was shown as NULL. Quoted, they arrive
 *   as the strings "inf", "-inf" and "nan", which the rows read as words by the column's declared type.
 */
export const RESPONSE_PARAMETERS: Readonly<Record<string, string>> = Object.freeze({
  default_format: RESPONSE_FORMAT,
  output_format_json_quote_64bit_integers: "1",
  output_format_json_quote_decimals: "1",
  output_format_json_quote_denormals: "1",
});

/** The response headers a result is read with, in lower case. */
const SUMMARY_HEADER = "x-clickhouse-summary";
const FORMAT_HEADER = "x-clickhouse-format";
const EXCEPTION_CODE_HEADER = "x-clickhouse-exception-code";
/**
 * Sent on every response, successful ones included, so the client can tell a
 * genuine mid-stream exception trailer from result data that merely looks like
 * one. See `midstreamError`.
 */
const EXCEPTION_TAG_HEADER = "x-clickhouse-exception-tag";

/**
 * Every header `readResponse` reads, a literal list, so the request that answers it names exactly these and no other,
 * and its answer is typed by these four names.
 */
export const RESPONSE_HEADERS = Object.freeze([
  SUMMARY_HEADER,
  FORMAT_HEADER,
  EXCEPTION_CODE_HEADER,
  EXCEPTION_TAG_HEADER,
] as const);

/** One of the four response headers a result is read with. */
export type ResponseHeaderName = (typeof RESPONSE_HEADERS)[number];

const UNPARSABLE_JSON = "ClickHouse announced a JSON result the client could not parse";

/**
 * Trailing build metadata on an exception message: `... (SYNTAX_ERROR) (version
 * 26.7.1.1315 (official build))`. Optional: an authentication failure carries no
 * version at all. It is noise to the person who mistyped a table name, so it is
 * stripped before the message is shown.
 */
const VERSION_SUFFIX = /\s*\(version [^()]*(?:\([^()]*\))?\)\s*$/;

/** `Code: 62.` at the head of every exception body. */
const CODE_PREFIX = /^Code:\s*(\d+)\./;

/**
 * The same marker anywhere in the body, used to drop a partial result that precedes
 * it.
 *
 * JSON output is buffered so the server can count `rows`, which means a statement
 * that fails part-way through can still be answered with a real error STATUS and the
 * half-built body in front of the exception. Measured on 26.7.1: that response is
 * `500` carrying `X-ClickHouse-Exception-Code: 395`, a `meta`/`data` prefix and -
 * unlike the streamed case - NO `__exception__` fence to cut on.
 *
 * Deliberately not anchored to a line start. Whether a newline precedes the exception
 * depends on how much of a row had already been written, so an anchored pattern
 * fails for exactly the longer bodies that most need trimming.
 */
const CODE_ANYWHERE = /Code:\s*\d+\./;

/** The exception name ClickHouse puts last: `... (UNKNOWN_TABLE)`. */
const EXCEPTION_NAME = /\(([A-Z][A-Z0-9_]*)\)\s*$/;

/** A header that is nothing but digits. */
const INTEGER_HEADER = /^\s*(\d+)\s*$/;

/** One answer of the HTTP interface, its body read whole, and its headers read by lower-case name. */
export interface ClickHouseResponse {
  readonly status: number;
  /** The named header's value, or undefined where the response carried none. */
  readonly header: (name: ResponseHeaderName) => string | undefined;
  readonly text: string;
}

interface EnvelopeColumn {
  name: string;
  type: string;
}

/**
 * The JSON envelope, documented here in full because this module is the record of
 * what the wire looks like. Members are `unknown` where the code guards them: the
 * shape is what the server promised, not what a proxy is guaranteed to deliver.
 */
interface ClickHouseJsonEnvelope {
  meta?: unknown;
  data?: unknown;
  statistics?: { elapsed?: unknown };
  /**
   * Added by the server whenever the statement carries a LIMIT. Not surfaced:
   * nothing reads it.
   */
  rows_before_limit_at_least?: number;
}

/** What the summary header told us, with nulls where it told us nothing usable. */
interface ResponseSummary {
  mutationCount: number;
  elapsedMs: number | null;
}

const NO_SUMMARY: ResponseSummary = { mutationCount: 0, elapsedMs: null };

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

/** A counter the server reports as a string, or 0 when it reported nothing usable. */
function toCount(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) ? count : 0;
}

/**
 * The counters a write produces exist only in this header, and every value in it
 * is a STRING. A reverse proxy is free to drop or mangle it, so a missing or
 * unparsable header reads as "the server did not say" rather than failing the
 * statement that already succeeded.
 */
function parseSummary(raw: string | undefined): ResponseSummary {
  const summary = asRecord(parseJson(raw ?? ""));
  if (!summary) return NO_SUMMARY;

  const elapsedNs = Number(summary.elapsed_ns);
  return {
    mutationCount: toCount(summary.written_rows),
    elapsedMs: Number.isFinite(elapsedNs) ? elapsedNs / 1e6 : null,
  };
}

/**
 * The header is authoritative because it is present on every response, including
 * the empty-bodied ones. The envelope's own number is the fallback for a stripped
 * header - it is in seconds where the header is in nanoseconds - and zero is the
 * last resort, since a fabricated duration is worse than an obvious absence.
 */
function executionTimeMs(summary: ResponseSummary, envelope: ClickHouseJsonEnvelope | null): number {
  if (summary.elapsedMs !== null) return summary.elapsedMs;

  const elapsed = envelope?.statistics?.elapsed;
  return typeof elapsed === "number" ? elapsed * 1000 : 0;
}

/**
 * Declared column order and types, or nulls when the envelope described neither.
 * Types are copied verbatim, wrappers included: `Nullable(String)` is what tells
 * the user the column is nullable, and collapsing it would lose that.
 *
 * A name the server declares twice is numbered by the SDK's helper (`b.x`,
 * `b.x (2)`), so every row and type is keyed by a name no other column has.
 */
function describeColumns(envelope: ClickHouseJsonEnvelope): Pick<ClickHouseQueryResult, "fieldNames" | "columnTypes"> {
  if (!Array.isArray(envelope.meta)) return { fieldNames: null, columnTypes: null };

  const columns = envelope.meta as EnvelopeColumn[];
  const fieldNames = uniqueFieldNames(columns.map((column) => column.name));
  return {
    fieldNames,
    columnTypes: Object.fromEntries(columns.map((column, index) => [fieldNames[index], column.type])),
  };
}

/**
 * ClickHouse's quoted spellings of a non-finite float under `output_format_json_quote_denormals`,
 * and the words Studio hands over for the same values: the grid shows them, and the exports
 * write them back as `inf`, `-inf` and `nan`.
 */
const NON_FINITE_FLOAT: Readonly<Record<string, string>> = { inf: "Infinity", "-inf": "-Infinity", nan: "NaN" };

const FLOAT_TYPE = /^(Float(32|64)|BFloat16)$/;

/**
 * The top-level comma-separated arguments of a type's argument list, quotes and
 * parentheses respected (`Tuple(a Enum8('x,y' = 1), b Float64)`).
 */
function typeArguments(text: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "'") quoted = !quoted;
    else if (quoted) continue;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      args.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

/** `Name(args)` as its name and top-level arguments; a type with no argument list has none. */
function splitType(declared: string): { name: string; args: string[] } {
  const text = declared.trim();
  const open = text.indexOf("(");
  if (open <= 0 || !text.endsWith(")")) return { name: text, args: [] };
  return { name: text.slice(0, open).trim(), args: typeArguments(text.slice(open + 1, -1)) };
}

/**
 * `value` with every quoted non-finite float replaced by its word, by the declared type:
 * a scalar `Float32`, `Float64` or `BFloat16`, and the same inside `Nullable`,
 * `LowCardinality`, `Array`, `Tuple` (an array, or an object when its elements are named)
 * and a `Map`'s values. The type decides, never the text, so a `String` holding "inf" stays
 * that string. `Variant`, `Dynamic` and `JSON` declare no element type to go by and are left
 * as sent.
 */
function floatWords(value: unknown, declared: string): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  const { name, args } = splitType(declared);
  if ((name === "Nullable" || name === "LowCardinality") && args.length === 1) return floatWords(value, args[0]);
  if (FLOAT_TYPE.test(name)) {
    return typeof value === "string" && Object.hasOwn(NON_FINITE_FLOAT, value) ? NON_FINITE_FLOAT[value] : value;
  }
  if (name === "Array" && args.length === 1 && Array.isArray(value)) {
    return value.map((element) => floatWords(element, args[0]));
  }
  if (name === "Map" && args.length === 2 && isPlainRecord(value)) {
    return mapValues(value, () => args[1]);
  }
  if (name === "Tuple" && args.length > 0) {
    // `a Float64` in a named tuple, `Float64` in an unnamed one.
    const elements = args.map((arg) => /^([A-Za-z_][A-Za-z0-9_]*)\s+(\S.*)$/.exec(arg));
    if (Array.isArray(value)) {
      return value.map((element, index) =>
        index < args.length ? floatWords(element, elements[index]?.[2] ?? args[index]) : element,
      );
    }
    if (isPlainRecord(value)) {
      const typeOf = new Map(elements.flatMap((match) => (match === null ? [] : [[match[1], match[2]] as const])));
      return mapValues(value, (key) => typeOf.get(key));
    }
  }
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A copy of `record` with each value read by the type `typeOf` gives its key, or kept when it gives none. */
function mapValues(
  record: Record<string, unknown>,
  typeOf: (key: string) => string | undefined,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    const type = typeOf(key);
    // Defined, not assigned: a key named `__proto__` would otherwise replace the prototype.
    Object.defineProperty(copy, key, {
      value: type === undefined ? entry : floatWords(entry, type),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

/**
 * Each JSONCompact row, an array of values in `meta` order, as an object keyed by
 * the field names. A row that is not an array, or whose value count differs from
 * the declared columns, is refused: naming its values would be a guess. A
 * non-finite float is handed over as its word (`floatWords`).
 */
function keyedRows(
  data: unknown,
  fieldNames: readonly string[] | null,
  columnTypes: Record<string, string> | null,
): ClickHouseRow[] {
  if (!Array.isArray(data)) return [];

  const names = fieldNames ?? [];
  const types = names.map((name) => {
    const type = columnTypes !== null && Object.hasOwn(columnTypes, name) ? columnTypes[name] : undefined;
    return typeof type === "string" ? type : undefined;
  });
  return data.map((values: unknown) => {
    if (!Array.isArray(values)) {
      throw new ClickHouseTransportError("ClickHouse answered a row that is not an array of values", 0);
    }
    if (values.length !== names.length) {
      throw new ClickHouseTransportError(
        `ClickHouse answered a row of ${values.length} values for ${names.length} declared columns`,
        0,
      );
    }
    return Object.fromEntries(
      names.map((name, index) => {
        const type = types[index];
        return [name, type === undefined ? values[index] : floatWords(values[index], type)];
      }),
    );
  });
}

function parseEnvelope(text: string): ClickHouseJsonEnvelope {
  const envelope = asRecord(parseJson(text));
  // The server announced JSONCompact, so a body that is not a JSON object means
  // something between here and it rewrote the response. Normalizing that keeps
  // the seam's promise that every throw is a ClickHouseTransportError.
  if (!envelope) throw new ClickHouseTransportError(UNPARSABLE_JSON, 0);

  return envelope as ClickHouseJsonEnvelope;
}

/** A result that describes no columns: a write, or a format the user chose. */
function untabulated(summary: ResponseSummary, rawText: string | null): ClickHouseQueryResult {
  return {
    rows: [],
    fieldNames: null,
    columnTypes: null,
    executionTimeMs: executionTimeMs(summary, null),
    mutationCount: summary.mutationCount,
    rawText,
  };
}

/**
 * The numeric code, preferring the header because it is a discrete integer the
 * server sets, where the `Code: NN.` prefix has to be scraped out of prose. The
 * fallback matters: a proxy that strips unknown headers would otherwise turn
 * every failure into an unclassifiable one, and the provider branches on the code.
 */
function exceptionCode(header: string | undefined, message: string): number {
  return toCount(INTEGER_HEADER.exec(header ?? "")?.[1] ?? CODE_PREFIX.exec(message)?.[1]);
}

/**
 * The status already said this failed, so the body is read only to describe the
 * failure, never to detect it. The body is plain text under an `application/json`
 * content type, which is why it goes nowhere near JSON.parse.
 */
function statementError(response: ClickHouseResponse): ClickHouseTransportError {
  const body = response.text.trim();
  // Keep only the exception itself when a partial result precedes it, so the reader
  // sees the failure and not the buffered rows that never arrived.
  const start = CODE_ANYWHERE.exec(body)?.index ?? 0;
  const message = body.slice(start).trim().replace(VERSION_SUFFIX, "");

  return new ClickHouseTransportError(
    message || `ClickHouse request failed with HTTP ${response.status}`,
    exceptionCode(response.header(EXCEPTION_CODE_HEADER), message),
    EXCEPTION_NAME.exec(message)?.[1],
  );
}

/**
 * The exception a statement that had already started streaming reports at the end
 * of its own body.
 *
 * Measured on 26.7.1: once the first block has been written the status line is
 * already committed as 200, so a failure part-way through arrives as `200` with NO
 * exception-code header, a body truncated mid-array, and the real exception fenced
 * in a trailer:
 *
 *     ...
 *     __exception__
 *     <tag>
 *     Code: 395. DB::Exception: boom: ... (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO) (version ...)
 *     286 <tag>
 *     __exception__
 *
 * The fence is keyed on the per-request tag rather than on `__exception__` alone,
 * because `SELECT '__exception__'` is a legal statement whose result would
 * otherwise be read as a failure. The tag is server-generated per request, so
 * result data cannot forge it - which is precisely why the header exists.
 */
function midstreamError(response: ClickHouseResponse): ClickHouseTransportError | null {
  const tag = response.header(EXCEPTION_TAG_HEADER);
  if (!tag) return null;

  const fence = `__exception__\n${tag}\n`;
  const start = response.text.indexOf(fence);
  if (start === -1) return null;

  const message = response.text
    .slice(start + fence.length)
    // Drop the closing `<byte count> <tag>\n__exception__` fence when it arrived;
    // a connection cut mid-trailer means it did not. The tag is matched as text, never as a pattern.
    .replace(new RegExp(`\\n\\d+ ${escapeRegExp(tag)}\\n__exception__\\s*$`), "")
    .trim()
    .replace(VERSION_SUFFIX, "");

  return new ClickHouseTransportError(
    message || `ClickHouse aborted the response with HTTP ${response.status}`,
    exceptionCode(undefined, message),
    EXCEPTION_NAME.exec(message)?.[1],
  );
}

/** `text` with every character a regular expression reads as syntax escaped, so a pattern matches it literally. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One answer read: a failure status throws the statement's error, a body fenced by a mid-stream exception throws that
 * exception, an empty body is a write's success, a body in a format the user chose is handed back as text, and the
 * envelope is read into rows, their declared order and types.
 *
 * @throws {ClickHouseTransportError} For a failure the server reported, or an answer that is not the envelope it
 * announced.
 */
export function readResponse(response: ClickHouseResponse): ClickHouseQueryResult {
  if (response.status < 200 || response.status > 299) throw statementError(response);
  const summary = parseSummary(response.header(SUMMARY_HEADER));

  // A write answers with no body, and a DDL statement answers with no format header
  // either, so the empty body has to be recognised as success before anything asks
  // what format it was in.
  if (response.text === "") return untabulated(summary, null);

  // Before the format branch: the fence and its tag are format-independent, so a
  // statement carrying its own FORMAT that dies part-way through streaming would
  // otherwise be handed back as a successful short result with the trailer buried in
  // the text - reproduced live as 805000 lost rows reported as success.
  const aborted = midstreamError(response);
  if (aborted) throw aborted;

  // An explicit FORMAT in the user's SQL beats the requested one, and this header
  // reports what the server actually used. Handing the text back beats parsing it,
  // and it beats guessing, which is why nothing about the rows is described alongside it.
  if (response.header(FORMAT_HEADER) !== RESPONSE_FORMAT) return untabulated(summary, response.text);

  const envelope = parseEnvelope(response.text);
  const columns = describeColumns(envelope);
  return {
    rows: keyedRows(envelope.data, columns.fieldNames, columns.columnTypes),
    ...columns,
    executionTimeMs: executionTimeMs(summary, envelope),
    mutationCount: summary.mutationCount,
    rawText: null,
  };
}

/**
 * The rows of `result` positional under its field names, in their declared order: each name is unique, so each value
 * is read back from the one key it was kept under.
 */
export function positionalRows(result: ClickHouseQueryResult): unknown[][] {
  const names = result.fieldNames ?? [];
  return result.rows.map((row) => names.map((name) => row[name]));
}
