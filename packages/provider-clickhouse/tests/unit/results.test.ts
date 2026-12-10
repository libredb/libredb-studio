/**
 * One answer of ClickHouse's HTTP interface read into the seam's result (`readResponse`), and the request parameters
 * that ask for the envelope it reads.
 *
 * Ported by title from Studio's tests/unit/db/clickhouse/http-transport.test.ts at the parent of the move (4ea90e7c0),
 * whose responses were captured verbatim from ClickHouse 26.7.1.1315 over its HTTP interface, including the shapes that
 * look like bugs and are not: an error body that is plain text under an `application/json` content type, a successful
 * write with no body at all, and a DDL response that carries no format header. The legacy suite replayed each through
 * a replaced `fetch`; here each is handed to the reader as the status, headers and body the request answers, which is
 * all the reader reads.
 */
import { describe, expect, test } from "bun:test";
import {
  type ClickHouseResponse,
  positionalRows,
  RESPONSE_HEADERS,
  RESPONSE_PARAMETERS,
  readResponse,
} from "../../src/results";
import { CLICKHOUSE_UNKNOWN_ERROR_NAME, ClickHouseTransportError } from "../../src/transport";

/** A captured summary header: every value is a string, never a number. */
function summaryHeader(overrides: Record<string, string> = {}): string {
  return JSON.stringify({ read_rows: "2", written_rows: "2", elapsed_ns: "58781261", ...overrides });
}

/** Headers a JSONCompact-format 200 really carries. */
function jsonHeaders(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json; charset=UTF-8",
    "x-clickhouse-format": "JSONCompact",
    "x-clickhouse-summary": summaryHeader(),
    ...overrides,
  };
}

/** One answer as the request hands it to the reader: its status, its headers by lower-case name, and its body. */
function respond(body: string, init: { status?: number; headers?: Record<string, string> } = {}): ClickHouseResponse {
  const headers = new Map(Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  return { status: init.status ?? 200, header: (name) => headers.get(name), text: body };
}

/**
 * `SELECT id, big FROM tx_probe LIMIT 1` as the server returned it: UInt64 quoted because of
 * `output_format_json_quote_64bit_integers`, `statistics` in seconds, and the `rows_before_limit_at_least` a LIMIT adds.
 */
const SELECT_BODY = JSON.stringify({
  meta: [
    { name: "id", type: "Int32" },
    { name: "big", type: "UInt64" },
  ],
  data: [[1, "18446744073709551615"]],
  rows: 1,
  rows_before_limit_at_least: 2,
  statistics: { elapsed: 0.001164102, rows_read: 2, bytes_read: 12 },
});

/** The thrown ClickHouseTransportError, or a failed expectation if none was thrown. */
function captureError(response: ClickHouseResponse): ClickHouseTransportError {
  try {
    readResponse(response);
  } catch (caught) {
    expect(caught).toBeInstanceOf(ClickHouseTransportError);
    return caught as ClickHouseTransportError;
  }
  throw new Error("the reader answered where it should have thrown");
}

describe("the request parameters the reader reads the answer of", () => {
  test("asks for the JSONCompact envelope through default_format", () => {
    expect(RESPONSE_PARAMETERS.default_format).toBe("JSONCompact");
  });

  test("always quotes 64-bit integers so JSON.parse cannot round them", () => {
    expect(RESPONSE_PARAMETERS.output_format_json_quote_64bit_integers).toBe("1");
  });

  test("always quotes decimals so JSON.parse cannot round them", () => {
    expect(RESPONSE_PARAMETERS.output_format_json_quote_decimals).toBe("1");
  });

  test("always quotes non-finite floats so they do not arrive as null", () => {
    expect(RESPONSE_PARAMETERS.output_format_json_quote_denormals).toBe("1");
  });

  test("names every response header the reader reads, and only those", () => {
    expect([...RESPONSE_HEADERS]).toEqual([
      "x-clickhouse-summary",
      "x-clickhouse-format",
      "x-clickhouse-exception-code",
      "x-clickhouse-exception-tag",
    ]);
    expect(Object.isFrozen(RESPONSE_PARAMETERS) && Object.isFrozen(RESPONSE_HEADERS)).toBe(true);
  });

  test("reads a quoted non-finite float as its word only where the declared type is a float", () => {
    const result = readResponse(
      respond(
        JSON.stringify({
          meta: [
            { name: "f", type: "Float64" },
            { name: "s", type: "String" },
            { name: "a", type: "Array(Float32)" },
            { name: "e", type: "Tuple(Enum8('a,b' = 1), Float64)" },
            { name: "x", type: "Array(Float64)" },
            { name: "p", type: "Tuple(Float64)" },
            { name: "q", type: "Tuple(a Float64)" },
            { name: "m", type: "Map(String, Float64)" },
          ],
          data: [
            [
              "-inf",
              "-inf",
              ["nan", 2],
              ["a,b", "inf"],
              "not an array",
              ["inf", "extra"],
              { a: "nan", b: "inf" },
              ["inf"],
            ],
          ],
        }),
        { headers: jsonHeaders() },
      ),
    );

    expect(result.rows).toEqual([
      {
        f: "-Infinity",
        s: "-inf",
        a: ["NaN", 2],
        e: ["a,b", "Infinity"],
        x: "not an array",
        p: ["Infinity", "extra"],
        q: { a: "NaN", b: "inf" },
        m: ["inf"],
      },
    ]);
  });

  test("a map key named __proto__ keeps its value as an own entry and replaces no prototype", () => {
    const result = readResponse(
      respond(
        JSON.stringify({
          meta: [{ name: "m", type: "Map(String, Float64)" }],
          data: [[JSON.parse('{"__proto__": "inf"}')]],
        }),
        {
          headers: jsonHeaders(),
        },
      ),
    );

    const map = result.rows[0]?.m as Record<string, unknown>;
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(map, "__proto__")?.value).toBe("Infinity");
  });
});

describe("a tabular result", () => {
  test("describes the rows from meta, in the order the statement projected them", () => {
    const result = readResponse(respond(SELECT_BODY, { headers: jsonHeaders() }));

    expect(result.rows).toEqual([{ id: 1, big: "18446744073709551615" }]);
    expect(result.fieldNames).toEqual(["id", "big"]);
    expect(result.columnTypes).toEqual({ id: "Int32", big: "UInt64" });
    expect(result.rawText).toBeNull();
  });

  test("carries declared types verbatim, wrappers and all", () => {
    const result = readResponse(
      respond(
        JSON.stringify({
          meta: [
            { name: "a", type: "Nullable(String)" },
            { name: "b", type: "Map(String, UInt8)" },
            { name: "c", type: "Enum8('x' = 1, 'y' = 2)" },
            { name: "d", type: "LowCardinality(String)" },
          ],
          data: [],
        }),
        { headers: jsonHeaders() },
      ),
    );

    expect(result.columnTypes).toEqual({
      a: "Nullable(String)",
      b: "Map(String, UInt8)",
      c: "Enum8('x' = 1, 'y' = 2)",
      d: "LowCardinality(String)",
    });
  });

  test("reports the mutation count and elapsed time the summary header carries", () => {
    const result = readResponse(respond(SELECT_BODY, { headers: jsonHeaders() }));

    expect(result.mutationCount).toBe(2);
    expect(result.executionTimeMs).toBeCloseTo(58.781261, 6);
  });

  test("falls back to the envelope's own elapsed seconds when the header is missing", () => {
    const result = readResponse(respond(SELECT_BODY, { headers: jsonHeaders({ "x-clickhouse-summary": "" }) }));

    expect(result.executionTimeMs).toBeCloseTo(1.164102, 6);
    expect(result.mutationCount).toBe(0);
  });

  test("reports no elapsed time rather than a guess when neither source has one", () => {
    const result = readResponse(
      respond(JSON.stringify({ meta: [], data: [] }), { headers: { "x-clickhouse-format": "JSONCompact" } }),
    );

    expect(result.executionTimeMs).toBe(0);
  });

  test("does not surface the row-count estimate a LIMIT adds", () => {
    const result = readResponse(respond(SELECT_BODY, { headers: jsonHeaders() }));

    expect(Object.keys(result).sort()).toEqual([
      "columnTypes",
      "executionTimeMs",
      "fieldNames",
      "mutationCount",
      "rawText",
      "rows",
    ]);
  });

  test("reads a column the server names twice by position, numbering the repeat", () => {
    const result = readResponse(
      respond(
        JSON.stringify({
          meta: [
            { name: "x", type: "UInt8" },
            { name: "b.x", type: "UInt8" },
            { name: "b.x", type: "UInt16" },
          ],
          data: [[1, 2, 3]],
          rows: 1,
        }),
        { headers: jsonHeaders() },
      ),
    );

    expect(result.fieldNames).toEqual(["x", "b.x", "b.x (2)"]);
    expect(result.rows).toEqual([{ x: 1, "b.x": 2, "b.x (2)": 3 }]);
    expect(result.columnTypes).toEqual({ x: "UInt8", "b.x": "UInt8", "b.x (2)": "UInt16" });
    expect(positionalRows(result)).toEqual([[1, 2, 3]]);
  });

  test("answers the rows positional under the field names, in their declared order", () => {
    const result = readResponse(respond(SELECT_BODY, { headers: jsonHeaders() }));

    expect(positionalRows(result)).toEqual([[1, "18446744073709551615"]]);
    expect(positionalRows({ ...result, rows: [], fieldNames: null })).toEqual([]);
  });

  test("refuses a row whose value count differs from the declared columns", () => {
    const error = captureError(
      respond(JSON.stringify({ meta: [{ name: "x", type: "UInt8" }], data: [[1, 2]] }), { headers: jsonHeaders() }),
    );

    expect(error.code).toBe(0);
    expect(error.message).toBe("ClickHouse answered a row of 2 values for 1 declared columns");
  });

  test("refuses a row that is not an array of values", () => {
    const error = captureError(
      respond(JSON.stringify({ meta: [{ name: "x", type: "UInt8" }], data: [{ x: 1 }] }), { headers: jsonHeaders() }),
    );

    expect(error.message).toBe("ClickHouse answered a row that is not an array of values");
  });

  test("refuses rows when the envelope carries no meta", () => {
    const error = captureError(respond(JSON.stringify({ data: [[1]] }), { headers: jsonHeaders() }));

    expect(error.message).toBe("ClickHouse answered a row of 1 values for 0 declared columns");
  });

  test("describes nothing when the envelope carries neither meta nor rows", () => {
    const result = readResponse(respond(JSON.stringify({ data: [] }), { headers: jsonHeaders() }));

    expect(result.rows).toEqual([]);
    expect(result.fieldNames).toBeNull();
    expect(result.columnTypes).toBeNull();
  });

  test("yields no rows when the envelope carries no data array", () => {
    const result = readResponse(
      respond(JSON.stringify({ meta: [{ name: "x", type: "UInt8" }] }), { headers: jsonHeaders() }),
    );

    expect(result.rows).toEqual([]);
    expect(result.fieldNames).toEqual(["x"]);
  });
});

describe("a write", () => {
  test("treats an empty body as the success a write really is", () => {
    const result = readResponse(
      respond("", {
        headers: { "content-type": "text/plain; charset=UTF-8", "x-clickhouse-summary": summaryHeader() },
      }),
    );

    expect(result.mutationCount).toBe(2);
    expect(result.executionTimeMs).toBeCloseTo(58.781261, 6);
    expect(result.rows).toEqual([]);
    expect(result.fieldNames).toBeNull();
    expect(result.columnTypes).toBeNull();
    expect(result.rawText).toBeNull();
  });

  test("accepts a DDL response that carries neither body nor format header", () => {
    const result = readResponse(
      respond("", { headers: { "x-clickhouse-summary": summaryHeader({ written_rows: "0" }) } }),
    );

    expect(result.mutationCount).toBe(0);
    expect(result.rawText).toBeNull();
  });

  test("reports the server's zero for a mutation it queued in the background", () => {
    const result = readResponse(
      respond("", { headers: { "x-clickhouse-summary": summaryHeader({ written_rows: "0" }) } }),
    );

    expect(result.mutationCount).toBe(0);
  });
});

describe("a format the user chose", () => {
  test("returns the body as text when the server reports a format other than JSON", () => {
    const result = readResponse(
      respond("1\n", {
        headers: {
          "content-type": "text/tab-separated-values; charset=UTF-8",
          "x-clickhouse-format": "TSV",
          "x-clickhouse-summary": summaryHeader(),
        },
      }),
    );

    expect(result.rawText).toBe("1\n");
    expect(result.rows).toEqual([]);
    expect(result.fieldNames).toBeNull();
    expect(result.columnTypes).toBeNull();
    expect(result.mutationCount).toBe(2);
    expect(result.executionTimeMs).toBeCloseTo(58.781261, 6);
  });

  test.each(["TSV", "CSV", "JSON", "JSONEachRow", "Pretty"])("does not parse a %s response", (format) => {
    expect(readResponse(respond("payload", { headers: { "x-clickhouse-format": format } })).rawText).toBe("payload");
  });

  test("returns text when a non-empty body arrives with no format header", () => {
    expect(readResponse(respond("unlabelled", { headers: { "x-clickhouse-summary": summaryHeader() } })).rawText).toBe(
      "unlabelled",
    );
  });
});

describe("the summary header", () => {
  test.each<[string, string]>([
    ["malformed JSON", "{not json"],
    ["a JSON array", "[]"],
    ["a JSON scalar", '"58781261"'],
    ["JSON null", "null"],
  ])("degrades to zeroes when the header is %s", (_label, summary) => {
    const result = readResponse(respond("", { headers: { "x-clickhouse-summary": summary } }));

    expect(result.mutationCount).toBe(0);
    expect(result.executionTimeMs).toBe(0);
  });

  test("degrades to zeroes when the header is absent entirely", () => {
    const result = readResponse(respond(""));

    expect(result.mutationCount).toBe(0);
    expect(result.executionTimeMs).toBe(0);
  });

  test.each<[string, string]>([
    ["non-numeric", '{"written_rows":"lots","elapsed_ns":"ages"}'],
    ["absent", '{"read_rows":"2"}'],
  ])("degrades to zeroes when the counters are %s", (_label, summary) => {
    const result = readResponse(respond("", { headers: { "x-clickhouse-summary": summary } }));

    expect(result.mutationCount).toBe(0);
    expect(result.executionTimeMs).toBe(0);
  });
});

describe("failures", () => {
  /** The body a real exception carries, version suffix included. */
  function exceptionBody(code: number, text: string, name: string): string {
    return `Code: ${code}. DB::Exception: ${text}. (${name}) (version 26.7.1.1315 (official build))`;
  }

  /** A failure as the server answers it: the content type claims JSON while the body is plain text. */
  function failure(status: number, body: string, headers: Record<string, string> = {}): ClickHouseResponse {
    return respond(body, { status, headers: { "content-type": "application/json; charset=UTF-8", ...headers } });
  }

  test("a 200 is a success even when a value looks like an exception", () => {
    const result = readResponse(
      respond(
        JSON.stringify({
          meta: [{ name: "query", type: "String" }],
          data: [["Code: 62. DB::Exception: Syntax error (SYNTAX_ERROR)"]],
        }),
        { headers: jsonHeaders() },
      ),
    );

    expect(result.rows).toEqual([{ query: "Code: 62. DB::Exception: Syntax error (SYNTAX_ERROR)" }]);
  });

  test("any non-2xx status is a failure", () => {
    const error = captureError(
      failure(400, exceptionBody(62, "Syntax error: failed at position 8", "SYNTAX_ERROR"), {
        "x-clickhouse-exception-code": "62",
      }),
    );

    expect(error.code).toBe(62);
    expect(error.is("SYNTAX_ERROR")).toBe(true);
    // A status past the 2xx range on either side is a failure too.
    expect(captureError(failure(199, "")).message).toBe("ClickHouse request failed with HTTP 199");
  });

  test("strips the version suffix from the message the user sees", () => {
    const error = captureError(
      failure(404, exceptionBody(60, "Table demo.nope does not exist", "UNKNOWN_TABLE"), {
        "x-clickhouse-exception-code": "60",
      }),
    );

    expect(error.message).toBe("Code: 60. DB::Exception: Table demo.nope does not exist. (UNKNOWN_TABLE)");
    expect(error.name).toBe("UNKNOWN_TABLE");
  });

  test("leaves a message that has no version suffix untouched", () => {
    const error = captureError(
      failure(
        403,
        "Code: 516. DB::Exception: libredb: Authentication failed: password is incorrect, or there is no user with such name. (AUTHENTICATION_FAILED)",
        { "x-clickhouse-exception-code": "516" },
      ),
    );

    expect(error.is("AUTHENTICATION_FAILED")).toBe(true);
    expect(error.message).toContain("password is incorrect");
    expect(error.message).toContain("(AUTHENTICATION_FAILED)");
  });

  test("finds the exception name at the end of a multi-line body", () => {
    const error = captureError(
      failure(
        403,
        [
          "Code: 194. DB::Exception: default: Authentication failed: password is incorrect, or there is no user with such name",
          "",
          "If you use ClickHouse Cloud, the password can be reset at https://clickhouse.cloud/",
          "",
          ". (REQUIRED_PASSWORD)",
        ].join("\n"),
      ),
    );

    expect(error.name).toBe("REQUIRED_PASSWORD");
    expect(error.code).toBe(194);
  });

  test("takes the code from the exception header when it is present", () => {
    const error = captureError(
      failure(404, exceptionBody(81, "Database nosuchdb does not exist", "UNKNOWN_DATABASE"), {
        "x-clickhouse-exception-code": "81",
      }),
    );

    expect(error.is("UNKNOWN_DATABASE")).toBe(true);
  });

  test("falls back to the Code: prefix when the header is absent", () => {
    expect(
      captureError(failure(501, exceptionBody(48, "Mutations are not supported", "NOT_IMPLEMENTED"))).is(
        "NOT_IMPLEMENTED",
      ),
    ).toBe(true);
  });

  test("falls back to the Code: prefix when the header is not a number", () => {
    expect(
      captureError(
        failure(400, exceptionBody(62, "Syntax error", "SYNTAX_ERROR"), { "x-clickhouse-exception-code": "unknown" }),
      ).code,
    ).toBe(62);
  });

  test("reports no code rather than a wrong one when nothing carries it", () => {
    const error = captureError(failure(502, "<html>Bad Gateway</html>"));

    expect(error.code).toBe(0);
    expect(error.name).toBe(CLICKHOUSE_UNKNOWN_ERROR_NAME);
    expect(error.message).toBe("<html>Bad Gateway</html>");
  });

  test("describes the status when the body is empty", () => {
    const error = captureError(failure(503, ""));

    expect(error.message).toBe("ClickHouse request failed with HTTP 503");
    expect(error.code).toBe(0);
  });

  test("never parses an error body, whatever the content type claims", () => {
    const error = captureError(
      failure(404, exceptionBody(60, "Unknown table expression identifier 'probe'", "UNKNOWN_TABLE"), {
        "x-clickhouse-exception-code": "60",
      }),
    );

    expect(error).not.toBeInstanceOf(SyntaxError);
    expect(error.message).toContain("Unknown table expression identifier 'probe'");
  });
});

/**
 * A statement that throws after the response has already started streaming. Measured on 26.7.1: the status is 200, no
 * exception-code header is sent, the JSON body is truncated mid-array, and the real exception arrives as a trailer
 * fenced by `__exception__` and the per-request tag from `X-ClickHouse-Exception-Tag`.
 *
 * Repro: POST `SELECT number, throwIf(number = 200000, 'boom') FROM numbers(1000000)` to
 * `/?default_format=JSON&max_block_size=1000`.
 */
const MIDSTREAM_TAG = "rdlnavwamgbwoyjw";
const MIDSTREAM_MESSAGE =
  "Code: 395. DB::Exception: boom: while executing 'FUNCTION throwIf(equals(__table1.number, " +
  "200000_UInt32) :: 0, 'boom'_String :: 2) -> throwIf(equals(__table1.number, 200000_UInt32), " +
  "'boom'_String) UInt8 : 3'. (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO) (version 26.7.1.1315 (official build))";

function midstreamBody(tag: string = MIDSTREAM_TAG, message: string = MIDSTREAM_MESSAGE): string {
  return [
    '{\n\t"meta":\n\t[\n\t\t{ "name": "number", "type": "UInt64" }\n\t],\n\n\t"data":\n\t[',
    '\t\t["180999"],',
    "__exception__",
    tag,
    message,
    `286 ${tag}`,
    "__exception__",
  ].join("\n");
}

/** Headers such a response really carries: JSON format, a tag, and NO exception code. */
function midstreamHeaders(tag: string = MIDSTREAM_TAG): Record<string, string> {
  return jsonHeaders({ "x-clickhouse-exception-tag": tag });
}

describe("mid-stream exceptions", () => {
  test("reports the trailer's exception rather than a parse failure", () => {
    const error = captureError(respond(midstreamBody(), { headers: midstreamHeaders() }));

    expect(error.code).toBe(395);
    expect(error.name).toBe("FUNCTION_THROW_IF_VALUE_IS_NON_ZERO");
    expect(error.message).toContain("boom");
    expect(error.message).not.toContain("official build");
    expect(error.message).not.toContain("could not parse");
    // The closing fence is cut off the message too.
    expect(error.message).not.toContain("__exception__");
  });

  test("keeps a literal __exception__ in the data a success, because the tag does not match", () => {
    const result = readResponse(
      respond(JSON.stringify({ meta: [{ name: "x", type: "String" }], data: [["__exception__"]] }), {
        headers: midstreamHeaders(),
      }),
    );

    expect(result.rows).toEqual([{ x: "__exception__" }]);
  });

  test("reports the trailer even when the statement chose a non-JSON format", () => {
    const body = [
      "1\t0",
      "2\t0",
      "__exception__",
      MIDSTREAM_TAG,
      MIDSTREAM_MESSAGE,
      `286 ${MIDSTREAM_TAG}`,
      "__exception__",
    ].join("\n");
    const error = captureError(
      respond(body, { headers: { "x-clickhouse-format": "TSV", "x-clickhouse-exception-tag": MIDSTREAM_TAG } }),
    );

    expect(error.code).toBe(395);
    expect(error.name).toBe("FUNCTION_THROW_IF_VALUE_IS_NON_ZERO");
  });

  test("still returns raw text for a non-JSON format that did NOT fail", () => {
    const result = readResponse(
      respond("1\t0\n2\t0\n", {
        headers: { "x-clickhouse-format": "TSV", "x-clickhouse-exception-tag": MIDSTREAM_TAG },
      }),
    );

    expect(result.rawText).toBe("1\t0\n2\t0\n");
    expect(result.fieldNames).toBeNull();
  });

  test("strips a partial result body that precedes the exception", () => {
    const partial = '{\n\t"meta":\n\t[\n\t\t{ "name": "number", "type": "UInt64" }\n\t],\n\n\t"data":\n\t[\n';
    const error = captureError(
      respond(`${partial}${MIDSTREAM_MESSAGE}`, {
        status: 500,
        headers: { "content-type": "application/json; charset=UTF-8", "x-clickhouse-exception-code": "395" },
      }),
    );

    expect(error.code).toBe(395);
    expect(error.name).toBe("FUNCTION_THROW_IF_VALUE_IS_NON_ZERO");
    expect(error.message.startsWith("Code: 395.")).toBe(true);
    expect(error.message).not.toContain('"meta"');
  });

  test("strips a partial body even when no newline precedes the exception", () => {
    const error = captureError(
      respond(`{"meta":[],"data":[{"number": "2"${MIDSTREAM_MESSAGE}`, {
        status: 500,
        headers: { "x-clickhouse-exception-code": "395" },
      }),
    );

    expect(error.message.startsWith("Code: 395.")).toBe(true);
    expect(error.message).not.toContain('"meta"');
  });

  test("leaves an ordinary error message that already starts with its code alone", () => {
    const error = captureError(
      respond("Code: 60. DB::Exception: Unknown table expression identifier 'nope'. (UNKNOWN_TABLE)", {
        status: 404,
        headers: { "x-clickhouse-exception-code": "60" },
      }),
    );

    expect(error.message).toBe("Code: 60. DB::Exception: Unknown table expression identifier 'nope'. (UNKNOWN_TABLE)");
  });

  test("falls back to the parse failure when the response carries no tag", () => {
    expect(captureError(respond(midstreamBody(), { headers: jsonHeaders() })).code).toBe(0);
  });

  test("still reports the exception when the truncated body happens to stay parseable", () => {
    const error = captureError(
      respond(`${JSON.stringify({ meta: [], data: [] })}\n__exception__\n${MIDSTREAM_TAG}\n${MIDSTREAM_MESSAGE}`, {
        headers: midstreamHeaders(),
      }),
    );

    expect(error.code).toBe(395);
  });

  test("degrades to a normalized error when the trailer carries no recognizable code", () => {
    const error = captureError(
      respond(midstreamBody(MIDSTREAM_TAG, "truncated beyond recognition"), { headers: midstreamHeaders() }),
    );

    expect(error.code).toBe(0);
    expect(error.name).toBe(CLICKHOUSE_UNKNOWN_ERROR_NAME);
  });

  test("a tag that holds a pattern's syntax is matched as text, and the closing fence is still cut", () => {
    // The tag is the server's, and a proxy could rewrite it: read as a pattern, `(` would throw a SyntaxError past
    // the seam, and `.` would match a fence the server did not write.
    const tag = "a(b.c";
    const error = captureError(respond(midstreamBody(tag), { headers: midstreamHeaders(tag) }));

    expect(error.code).toBe(395);
    expect(error.message).not.toContain("__exception__");
    expect(error.message).not.toContain(tag);
  });
});

describe("answers that are not the server's", () => {
  test("normalizes a body that claims to be JSON and is not", () => {
    const error = captureError(respond("{not json", { headers: jsonHeaders() }));

    expect(error.code).toBe(0);
    expect(error.name).toBe(CLICKHOUSE_UNKNOWN_ERROR_NAME);
    expect(error.message).toContain("JSON");
  });

  test("normalizes a JSON body that is not an envelope object", () => {
    expect(captureError(respond("[1, 2]", { headers: jsonHeaders() })).code).toBe(0);
  });
});
