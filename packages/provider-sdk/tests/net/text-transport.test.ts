/**
 * The text body, the DELETE and the named response headers of `createTextTransport`, called as a provider package
 * calls it, against raw listeners on 127.0.0.1 that record each request as the client wrote it and answer with the
 * exact bytes a case gives.
 *
 * A DELETE is sent under its own method with no body, signed under its own method, and answers as a GET does.
 *
 * A request may carry `textBody`, a text under the content type the caller states: it is sent under that type with its
 * byte length, and a JSON request is sent as before. A content type that is not `text/<subtype>` in visible ASCII and
 * space of at most 1024 bytes, and a request with two bodies, are refused before any socket, never sent with one
 * dropped. A transport built with `responseHeaderNames` answers those headers, each null when absent and the values of
 * a repeated one joined with ", ", and never an unnamed one; a named value over 8192 bytes or outside visible ASCII and
 * space refuses the response unread. The names are checked when the transport is built: lower-case tokens, at most
 * eight, none the transport reads or sets and none that carries a credential or a cookie. No refusal or failure
 * carries a value: each refused value holds a marker made at run time, and no message holds it.
 *
 * A test waits on a signal a listener gives (a request reaching it, a connection closing), never on a timer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { LookupFunction } from "node:net";
import {
  createTextTransport,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type SigningInput,
  type TextRequest,
  type TextTransportOptions,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { closeAll, type RawAnswer, type RawListener, type RawRequest, rawListener } from "../helpers/net-fixtures";

/** The caller's own refusal class, which no module of the SDK names. */
class CallerRefusal extends Error {}

/** The caller's own failure class: the kind, and the detail the SDK handed it. */
class CallerFailure extends Error {
  constructor(
    readonly kind: TransportFailureKind,
    message: string,
    readonly detail?: TransportFailureDetail,
  ) {
    super(message);
  }
}

const failures: TransportFailures = {
  refusal: (message) => new CallerRefusal(message),
  failure: (kind, message, detail) => new CallerFailure(kind, message, detail),
  unreachable: (endpoint) => new Error(`unreachable ${endpoint}`),
};

/** The name every origin here dials; the stated lookup answers it with 127.0.0.1, so no resolver is asked. */
const HOST = "db.test";

/** A lookup source answering every name with 127.0.0.1, recording each host it was asked for. */
function sourceOf(hosts: string[] = []): LookupSource {
  const lookup = ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  }) as unknown as LookupFunction;
  return (host) => {
    hosts.push(host);
    return lookup;
  };
}

function originOf(listener: RawListener): HttpOrigin {
  return httpOrigin("http", HOST, listener.port, failures.refusal);
}

function options(origin: HttpOrigin, overrides: Partial<TextTransportOptions> = {}): TextTransportOptions {
  return { origin, tls: null, maxSockets: 4, headers: {}, lookup: sourceOf(), failures, ...overrides };
}

function post(origin: HttpOrigin, overrides: Partial<TextRequest> = {}): TextRequest {
  return {
    method: "POST",
    url: endpointUrl(origin, "/", failures.refusal),
    signal: AbortSignal.timeout(5000),
    maxResponseBytes: 1024 * 1024,
    ...overrides,
  };
}

/** What `pending` rejected with, awaited plainly. */
async function rejection(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

/** What `run` threw, or a failure of this test when it threw nothing. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

/** A complete answer of `status` with `headerLines` (each written as given), then the body, and the connection ended. */
function answer(status: number, headerLines: ReadonlyArray<string | Buffer>, body = "ok"): RawAnswer {
  return {
    bytes: Buffer.concat([
      Buffer.from(`HTTP/1.1 ${status} X\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n`),
      ...headerLines.flatMap((line) => [Buffer.from(line), Buffer.from("\r\n")]),
      Buffer.from(`\r\n${body}`),
    ]),
    end: true,
  };
}

/** An answer whose head is complete and whose body has only begun: the connection is held open after it. */
function heldAnswer(headerLines: ReadonlyArray<string | Buffer>): RawAnswer {
  return {
    bytes: Buffer.concat([
      Buffer.from("HTTP/1.1 200 X\r\nContent-Length: 100000\r\n"),
      ...headerLines.flatMap((line) => [Buffer.from(line), Buffer.from("\r\n")]),
      Buffer.from("\r\npartial"),
    ]),
    end: false,
  };
}

/** The value of the header line named `name` (any case) in a raw request, as written. */
function lineValue(request: RawRequest | undefined, name: string): string | undefined {
  const prefix = `${name.toLowerCase()}: `;
  return request?.lines.find((line) => line.toLowerCase().startsWith(prefix))?.slice(prefix.length);
}

/** Every text a failure exposes: its message, its string form and its detail. */
function exposed(error: unknown): string {
  return [(error as Error).message, String(error), JSON.stringify((error as CallerFailure).detail ?? null)].join("\n");
}

afterEach(async () => {
  await closeAll();
});

const TWO_BODIES = "Invalid request: give a text body, a JSON body or form fields, not two";
const BODY_AND_FORM = "Invalid request: give a body or form fields, not both";
const CLICKHOUSE_NAMES = [
  "x-clickhouse-summary",
  "x-clickhouse-format",
  "x-clickhouse-exception-code",
  "x-clickhouse-exception-tag",
] as const;

describe("a text body", () => {
  test("a text body is sent under the content type the caller states, with its byte length", async () => {
    const listener = await rawListener(() => answer(200, ["Content-Type: text/tab-separated-values"], "1\n"));
    const origin = originOf(listener);
    const signed: SigningInput[] = [];
    const transport = createTextTransport(
      options(origin, {
        signer: {
          headerNames: ["x-signature"],
          sign: (input) => {
            signed.push(input);
            return { "x-signature": "signed" };
          },
        },
      }),
    );
    const text = "SELECT '\u00e7a\u011f \u20ac' AS word FORMAT TabSeparated";
    const contentType = "text/plain; charset=utf-8";
    const answered = await transport.request(post(origin, { textBody: { contentType, text } }));
    transport.close();

    expect(answered).toEqual({ status: 200, contentType: "text/tab-separated-values", retryAfter: null, text: "1\n" });
    const [request] = listener.requests;
    expect(request?.lines[0]).toBe("POST / HTTP/1.1");
    expect(lineValue(request, "content-type")).toBe(contentType);
    expect(lineValue(request, "content-length")).toBe(String(Buffer.byteLength(text, "utf8")));
    expect(request?.body.equals(Buffer.from(text, "utf8"))).toBe(true);
    // The signer sees a text body as it sees a JSON body: the text written, and its content type among the headers.
    expect(signed.map(({ body, headers }) => ({ body, type: headers["content-type"] }))).toEqual([
      { body: text, type: contentType },
    ]);
  });

  test("a content type that is not text is refused before any socket", async () => {
    const listener = await rawListener(() => answer(200, []));
    const origin = originOf(listener);
    const hosts: string[] = [];
    const transport = createTextTransport(options(origin, { lookup: sourceOf(hosts) }));
    const marker = crypto.randomUUID();
    const padded = (length: number) => {
      const start = `text/plain; m=${marker}`;
      return start + "a".repeat(length - start.length);
    };
    const refused: Array<[string, unknown]> = [
      ["not text", { contentType: `application/json; m=${marker}`, text: "{}" }],
      ["no subtype", { contentType: "text/", text: marker }],
      ["the type word not lower case", { contentType: `Text/plain; m=${marker}`, text: "x" }],
      ["a line break and a header after it", { contentType: `text/plain\r\nx-injected: ${marker}`, text: "x" }],
      ["a control character in a parameter", { contentType: `text/plain; m=\u0001${marker}`, text: "x" }],
      ["a tab in a parameter", { contentType: `text/plain; m=\t${marker}`, text: "x" }],
      ["a character outside ASCII", { contentType: `text/plain; m=\u00e9${marker}`, text: "x" }],
      ["1025 bytes", { contentType: padded(1025), text: "x" }],
      ["a content type that is not a string", { contentType: { marker }, text: "x" }],
      ["a text that is not a string", { contentType: "text/plain", text: { marker } }],
      ["a text body that is not a record", marker],
    ];
    for (const [label, textBody] of refused) {
      const error = await rejection(transport.request(post(origin, { textBody: textBody as TextRequest["textBody"] })));
      expect({ label, refusal: error instanceof CallerRefusal }).toEqual({ label, refusal: true });
      expect({ label, carriesMarker: exposed(error).includes(marker) }).toEqual({ label, carriesMarker: false });
    }
    expect({ accepted: listener.accepted(), hosts }).toEqual({ accepted: 0, hosts: [HOST] });

    // The bound is 1024 bytes: a content type of exactly that length is sent as written.
    const longest = padded(1024);
    await transport.request(post(origin, { textBody: { contentType: longest, text: "x" } }));
    transport.close();
    expect(lineValue(listener.requests[0], "content-type")).toBe(longest);
  });

  test("a request with two bodies is refused before any socket, and a body with form fields keeps its sentence", async () => {
    const listener = await rawListener(() => answer(200, []));
    const origin = originOf(listener);
    const transport = createTextTransport(options(origin));
    const textBody = { contentType: "text/plain", text: "SELECT 1" };
    const messages = [
      await rejection(transport.request(post(origin, { textBody, body: "{}" }))),
      await rejection(transport.request(post(origin, { textBody, form: { query: "SELECT 1" } }))),
      await rejection(transport.request(post(origin, { body: "{}", form: { query: "SELECT 1" } }))),
    ].map((error) => (error instanceof CallerRefusal ? error.message : error));
    transport.close();
    expect(messages).toEqual([TWO_BODIES, TWO_BODIES, BODY_AND_FORM]);
    expect(listener.accepted()).toBe(0);
  });
});

describe("a DELETE", () => {
  test("a DELETE is sent with its method and no body, and answers the status and text", async () => {
    const listener = await rawListener(() => answer(202, ["Content-Type: text/plain"], "cancelled"));
    const origin = originOf(listener);
    const signed: SigningInput[] = [];
    const transport = createTextTransport(
      options(origin, {
        signer: {
          headerNames: ["x-signature"],
          sign: (input) => {
            signed.push(input);
            return { "x-signature": "signed" };
          },
        },
      }),
    );
    const answered = await transport.request({
      method: "DELETE",
      url: endpointUrl(origin, "/items/q-1", failures.refusal),
      signal: AbortSignal.timeout(5000),
      maxResponseBytes: 1024,
    });
    transport.close();

    expect(answered).toEqual({ status: 202, contentType: "text/plain", retryAfter: null, text: "cancelled" });
    const [request] = listener.requests;
    expect(request?.lines[0]).toBe("DELETE /items/q-1 HTTP/1.1");
    expect(lineValue(request, "content-type")).toBeUndefined();
    expect(request?.body.length).toBe(0);
    // A signed DELETE signs its own method, and an empty body.
    expect(signed.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
      { method: "DELETE", path: "/items/q-1", body: "" },
    ]);
  });
});

describe("named response headers", () => {
  test("a named response header is answered and an unnamed one is not", async () => {
    const listener = await rawListener(() =>
      answer(
        500,
        [
          'X-ClickHouse-Summary: {"written_rows":"3"}',
          "x-clickhouse-format: TabSeparated",
          "X-ClickHouse-Exception-Tag: one",
          "x-clickhouse-exception-tag: two",
          "x-clickhouse-exception-code:",
          "x-unnamed: kept out",
          "Set-Cookie: session=1",
          `x-longest: ${"b".repeat(8192)}`,
        ],
        "Code: 62",
      ),
    );
    const origin = originOf(listener);
    const transport = createTextTransport({
      ...options(origin),
      responseHeaderNames: [...CLICKHOUSE_NAMES, "x-longest", "x-absent", "__proto__"],
    });
    const answered = await transport.request(post(origin, { textBody: { contentType: "text/plain", text: "x" } }));
    transport.close();

    // The names are typed: a named header reads as a string or null, and an unnamed one is a type error.
    const summary: string | null = answered.headers["x-clickhouse-summary"];
    // @ts-expect-error x-unnamed was not named when the transport was built
    expect(answered.headers["x-unnamed"]).toBeUndefined();
    expect(summary).toBe('{"written_rows":"3"}');
    expect({ ...answered, headers: { ...answered.headers } }).toEqual({
      status: 500,
      contentType: null,
      retryAfter: null,
      text: "Code: 62",
      headers: {
        "x-clickhouse-summary": '{"written_rows":"3"}',
        "x-clickhouse-format": "TabSeparated",
        // A repeated header is its values joined in the order received, whatever the spelling of its name.
        "x-clickhouse-exception-tag": "one, two",
        "x-clickhouse-exception-code": "",
        "x-longest": "b".repeat(8192),
        "x-absent": null,
        ["__proto__"]: null,
      },
    });
    // Every named header is an own entry, __proto__ included, and the record cannot be changed.
    expect(Object.keys(answered.headers).sort()).toEqual(
      [...CLICKHOUSE_NAMES, "x-longest", "x-absent", "__proto__"].sort(),
    );
    expect(Object.hasOwn(answered.headers, "__proto__")).toBe(true);
    expect(Object.isFrozen(answered.headers)).toBe(true);
  });

  test("a named header over its bound is refused, and a JSON request is sent exactly as before", async () => {
    const marker = crypto.randomUUID();
    const listener = await rawListener((request) => {
      if (request.lines[0] === "POST /long HTTP/1.1") {
        return heldAnswer([`x-clickhouse-summary: ${marker}${"a".repeat(8193 - marker.length)}`]);
      }
      if (request.lines[0] === "POST /joined HTTP/1.1") {
        // Two values of 4096 bytes each are 8194 once joined with ", ": the bound holds for the joined value.
        return heldAnswer([
          `x-clickhouse-summary: ${marker}${"a".repeat(4096 - marker.length)}`,
          `X-ClickHouse-Summary: ${"a".repeat(4096)}`,
        ]);
      }
      return answer(200, ["Content-Type: application/json"], "{}");
    });
    const origin = originOf(listener);
    const named = createTextTransport({ ...options(origin), responseHeaderNames: ["x-clickhouse-summary"] });
    for (const pathname of ["/long", "/joined"]) {
      const closed = listener.nextClose();
      const error = await rejection(
        named.request(post(origin, { url: endpointUrl(origin, pathname, failures.refusal) })),
      );
      expect({ pathname, kind: (error as CallerFailure).kind }).toEqual({ pathname, kind: "too-large" });
      expect((error as Error).message).toBe(
        "The response header x-clickhouse-summary exceeded the 8192-byte limit for one header value, so the response was not read",
      );
      expect(exposed(error).includes(marker)).toBe(false);
      // The body is never read: the transport destroys the connection the server holds open.
      await closed;
    }

    // A JSON request reads the same on a transport built with names and on one without: names, order, values, body.
    const plain = createTextTransport(options(origin));
    const json = '{"query":"SELECT 1"}';
    const fromNamed = await named.request(
      post(origin, { url: endpointUrl(origin, "/json", failures.refusal), body: json }),
    );
    const fromPlain = await plain.request(
      post(origin, { url: endpointUrl(origin, "/json", failures.refusal), body: json }),
    );
    named.close();
    plain.close();
    expect(fromNamed.headers).toEqual({ "x-clickhouse-summary": null });
    expect(fromPlain).toEqual({ status: 200, contentType: "application/json", retryAfter: null, text: "{}" });
    const [namedRequest, plainRequest] = listener.requests.slice(2);
    expect(namedRequest?.lines).toEqual(plainRequest?.lines ?? []);
    expect(namedRequest?.body.toString("utf8")).toBe(json);
    expect(plainRequest?.body.toString("utf8")).toBe(json);
    expect(["accept-encoding", "content-type", "content-length"].map((name) => lineValue(plainRequest, name))).toEqual([
      "identity",
      "application/json",
      String(Buffer.byteLength(json)),
    ]);
  });

  test("a named header that is not visible ASCII or space is refused, its value in no message", async () => {
    const marker = crypto.randomUUID();
    const values: Record<string, Buffer> = {
      "/tab": Buffer.from(`x-clickhouse-exception-tag: ${marker}\tafter`),
      "/latin1": Buffer.concat([Buffer.from(`x-clickhouse-exception-tag: ${marker}caf`), Buffer.from([0xe9])]),
      "/utf8": Buffer.from(`x-clickhouse-exception-tag: ${marker}\u00e7a\u011f`, "utf8"),
    };
    const listener = await rawListener((request) => {
      const pathname = request.lines[0]?.split(" ")[1] ?? "";
      return heldAnswer([values[pathname] ?? Buffer.from("x-other: 1")]);
    });
    const origin = originOf(listener);
    const transport = createTextTransport({ ...options(origin), responseHeaderNames: ["x-clickhouse-exception-tag"] });
    for (const pathname of Object.keys(values)) {
      const closed = listener.nextClose();
      const error = await rejection(
        transport.request(post(origin, { url: endpointUrl(origin, pathname, failures.refusal) })),
      );
      expect({ pathname, kind: (error as CallerFailure).kind }).toEqual({ pathname, kind: "encoding" });
      expect((error as Error).message).toBe(
        "The response header x-clickhouse-exception-tag held a character outside visible ASCII and space, so the response was not read",
      );
      expect(exposed(error).includes(marker)).toBe(false);
      await closed;
    }
    transport.close();
  });

  test("response header names are checked when the transport is built: lower-case tokens, at most eight, none the transport reads or that carries a credential or a cookie", async () => {
    const listener = await rawListener(() => answer(200, ["x-later: 1", "x-kept: 2"]));
    const origin = originOf(listener);
    const marker = crypto.randomUUID();
    const nine = Array.from({ length: 9 }, (_, index) => `x-name-${index}`);
    const NOT_NAMES = "Invalid responseHeaderNames: expected an array of at most 8 lower-case header names";
    const refused: Array<[unknown, string]> = [
      [`x-${marker}`, NOT_NAMES],
      [[`x-${marker}`, 1], NOT_NAMES],
      [[`X-${marker}`], NOT_NAMES],
      [[`x-${marker} `], NOT_NAMES],
      [nine, NOT_NAMES],
      // Counted as given: eight distinct names and one repeat are nine entries.
      [[...nine.slice(0, 8), "x-name-0"], NOT_NAMES],
      [["content-type"], "Invalid responseHeaderNames: content-type is read or set by the transport"],
      [["retry-after"], "Invalid responseHeaderNames: retry-after is read or set by the transport"],
      [["location"], "Invalid responseHeaderNames: location is read or set by the transport"],
      [["content-encoding"], "Invalid responseHeaderNames: content-encoding is read or set by the transport"],
      [["transfer-encoding"], "Invalid responseHeaderNames: transfer-encoding is read or set by the transport"],
      [["connection"], "Invalid responseHeaderNames: connection is read or set by the transport"],
      [["set-cookie"], "Invalid responseHeaderNames: set-cookie carries a credential or a cookie"],
      [["cookie"], "Invalid responseHeaderNames: cookie carries a credential or a cookie"],
      [["authorization"], "Invalid responseHeaderNames: authorization carries a credential or a cookie"],
      [["www-authenticate"], "Invalid responseHeaderNames: www-authenticate carries a credential or a cookie"],
      [["proxy-authenticate"], "Invalid responseHeaderNames: proxy-authenticate carries a credential or a cookie"],
    ];
    const hosts: string[] = [];
    for (const [names, message] of refused) {
      const error = thrown(() =>
        createTextTransport({
          ...options(origin, { lookup: sourceOf(hosts) }),
          responseHeaderNames: names as readonly string[],
        }),
      );
      expect({ names, refusal: error instanceof CallerRefusal, message: (error as Error).message }).toEqual({
        names,
        refusal: true,
        message,
      });
    }
    // Refused before the lookup source is asked, so a refused list builds nothing.
    expect({ hosts, accepted: listener.accepted() }).toEqual({ hosts: [], accepted: 0 });

    // Read once when the transport is built: a repeat is kept once, and a name added afterwards changes nothing.
    const names = ["x-kept", "x-kept"];
    const transport = createTextTransport({ ...options(origin), responseHeaderNames: names });
    names.push("x-later");
    const answered = await transport.request(post(origin));
    // A transport built without names answers its four members only, at run time and in its type.
    const plain = createTextTransport(options(origin));
    const plainAnswer = await plain.request(post(origin));
    transport.close();
    plain.close();
    expect({ ...answered.headers }).toEqual({ "x-kept": "2" });
    expect(Object.keys(plainAnswer).sort()).toEqual(["contentType", "retryAfter", "status", "text"]);
    const exactKeys: [keyof typeof plainAnswer] extends ["status" | "contentType" | "retryAfter" | "text"]
      ? ["status" | "contentType" | "retryAfter" | "text"] extends [keyof typeof plainAnswer]
        ? true
        : false
      : false = true;
    expect(exactKeys).toBe(true);
  });
});
