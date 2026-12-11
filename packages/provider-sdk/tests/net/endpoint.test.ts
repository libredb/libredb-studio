/**
 * The origin builder, the endpoint joiner and the redirect wording of `@libredb/provider-sdk/net`.
 *
 * Every refusal is the error the caller's own `refusal` builds from Studio's sentence, so a package raises its own
 * class and Studio its `DatabaseConfigError`, and no sentence repeats the value it refused.
 */
import { describe, expect, test } from "bun:test";
import {
  endpointUrl,
  expandIPv6,
  type HostEndpointScheme,
  type HttpOrigin,
  hostEndpointAt,
  httpOrigin,
  onOrigin,
  originHost,
  readHostEndpoint,
  redirectSentence,
  validateHost,
  validatePort,
} from "@libredb/provider-sdk/net";

/** The caller's own error class, which no module of the SDK names. */
class CallerRefusal extends Error {}

const refusal = (message: string): Error => new CallerRefusal(message);

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

const INVALID_HOST = "Invalid host: expected a hostname, an IPv4 address or an IPv6 address";
const INVALID_PORT = "Invalid port: expected an integer from 1 to 65535";
const unaddressed = (field: string): string =>
  `Invalid ${field}: the request URL would not address the configured ${field}, so it was not sent`;

describe("the origin builder and the endpoint joiner", () => {
  const origin: HttpOrigin = { scheme: "http", host: "db.example", port: 8123 };
  const marker = crypto.randomUUID();
  // The value each refusal must not repeat; the exact sentence already excludes the numbers a port refusal is given.
  const cases: [label: string, run: () => unknown, sentence: string, value: string | null][] = [
    ["a host with a slash", () => validateHost(`db.example/${marker}`, refusal), INVALID_HOST, marker],
    ["a numeric last label", () => validateHost(`${marker}.0x7f`, refusal), INVALID_HOST, marker],
    ["an IPv6 zone", () => httpOrigin("http", `fe80::1%${marker}`, 80, refusal), INVALID_HOST, marker],
    ["a host that is no string", () => validateHost(127, refusal), INVALID_HOST, null],
    ["a port of 0", () => validatePort(0, refusal), INVALID_PORT, null],
    ["a port of 65536", () => httpOrigin("https", "db.example", 65536, refusal), INVALID_PORT, null],
    ["a port of 80a", () => validatePort("80a", refusal), INVALID_PORT, "80a"],
    [
      "a path the URL would rewrite",
      () => endpointUrl(origin, `/v1/../${marker}`, refusal),
      unaddressed("path"),
      marker,
    ],
    [
      "a forged origin's host",
      () => endpointUrl({ scheme: "http", host: `${marker}@evil.example`, port: 80 }, "/", refusal),
      unaddressed("host"),
      marker,
    ],
    [
      "a forged origin's port",
      () => originHost({ scheme: "http", host: "db.example", port: 70000 }, refusal),
      unaddressed("port"),
      "70000",
    ],
  ];

  test("each refusal of the origin builder and the endpoint joiner is the error the caller's refusal builds, with Studio's sentence and never the value", () => {
    for (const [label, run, sentence, value] of cases) {
      const error = thrown(run);
      expect({ label, caller: error instanceof CallerRefusal, message: (error as Error).message }).toEqual({
        label,
        caller: true,
        message: sentence,
      });
      if (value !== null) expect((error as Error).message).not.toContain(value);
    }
  });

  test("an origin, its endpoint URL and its Host are built as a URL writes them", () => {
    const v6 = httpOrigin("https", "::FFFF:127.0.0.1", "443", refusal);
    expect(v6).toEqual({ scheme: "https", host: "[::ffff:127.0.0.1]", port: 443 });
    expect(endpointUrl(v6, "/v2/pipeline", refusal)).toBe("https://[::ffff:7f00:1]/v2/pipeline");
    expect(originHost(httpOrigin("http", "DB.example", 8080, refusal), refusal)).toBe("db.example:8080");
    expect(endpointUrl(origin, "/q", refusal, new URLSearchParams({ a: "1&b=2" }))).toBe(
      "http://db.example:8123/q?a=1%26b%3D2",
    );
  });

  test("onOrigin reads one IPv6 address in any spelling, and a missing port as the scheme's default", () => {
    const v6: HttpOrigin = { scheme: "https", host: "[::ffff:127.0.0.1]", port: 443 };
    expect(expandIPv6("[::ffff:127.0.0.1]")).toBe("0000:0000:0000:0000:0000:ffff:7f00:0001");
    expect(onOrigin(new URL("https://[::ffff:7f00:1]/x"), v6)).toBe(true);
    expect(onOrigin(new URL("https://[::ffff:7f00:1]:443/x"), v6)).toBe(true);
    expect(onOrigin(new URL("http://[::ffff:7f00:1]:443/x"), v6)).toBe(false);
    expect(onOrigin(new URL("https://[::ffff:7f00:2]/x"), v6)).toBe(false);
    expect(onOrigin(new URL("http://db.example/x"), { scheme: "http", host: "db.example", port: 80 })).toBe(true);
    expect(onOrigin(new URL("http://db.example:81/x"), { scheme: "http", host: "db.example", port: 80 })).toBe(false);
    expect(onOrigin(new URL("ftp://db.example/x"), { scheme: "http", host: "db.example", port: 80 })).toBe(false);
  });

  test("redirectSentence names the status and only the target's origin", () => {
    const requestUrl = "http://db.example:8123/v1/statement";
    const secret = crypto.randomUUID();
    expect(redirectSentence(200, "https://other.example/", requestUrl)).toBeNull();
    expect(redirectSentence(400, null, requestUrl)).toBeNull();
    const sentence = redirectSentence(
      302,
      `https://user:${secret}@other.example:8443/login?token=${secret}`,
      requestUrl,
    );
    expect(sentence).toBe(
      "The server answered HTTP 302, a redirect to https://other.example:8443, and redirects are not followed",
    );
    expect(redirectSentence(307, `/login?next=${secret}`, requestUrl)).toBe(
      "The server answered HTTP 307, a redirect to http://db.example:8123, and redirects are not followed",
    );
    expect(redirectSentence(301, null, requestUrl)).toBe(
      "The server answered HTTP 301, a redirect with no Location header, and redirects are not followed",
    );
    expect(redirectSentence(399, `file:///etc/${secret}`, requestUrl)).toBe(
      "The server answered HTTP 399, a redirect to a Location that is not an http or https URL, and redirects are not followed",
    );
  });
});

describe("the endpoint URL reader", () => {
  // The sentence names the schemes the connection type takes, as 1.3.0's OPC UA refusal named opc.tcp://.
  const NOT_AN_ENDPOINT =
    "Invalid host: expected an endpoint URL of the form scheme://host:port/path, of a scheme this connection type takes: opc.tcp://";
  const schemes: readonly HostEndpointScheme[] = [{ scheme: "opc.tcp", defaultPort: 4840 }];
  const noDefault: readonly HostEndpointScheme[] = [{ scheme: "opc.tcp" }];
  const read = (text: unknown, listed: readonly HostEndpointScheme[] = schemes) =>
    readHostEndpoint(text, listed, refusal);
  const longHost = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(62)}`;

  // [text, scheme, host, port, path]
  const accepted: [string, string, string, number, string][] = [
    ["opc.tcp://plc.example.net:4840/milo", "opc.tcp", "plc.example.net", 4840, "/milo"],
    ["opc.tcp://plc.example.net:4841", "opc.tcp", "plc.example.net", 4841, ""],
    ["opc.tcp://plc.example.net", "opc.tcp", "plc.example.net", 4840, ""],
    ["opc.tcp://plc.example.net/", "opc.tcp", "plc.example.net", 4840, "/"],
    ["OPC.TCP://PLC.Example.NET", "opc.tcp", "plc.example.net", 4840, ""],
    ["opc.tcp://[::1]:4840/x", "opc.tcp", "[::1]", 4840, "/x"],
    ["opc.tcp://[FE80::1]", "opc.tcp", "[fe80::1]", 4840, ""],
    ["opc.tcp://plc_1/x", "opc.tcp", "plc_1", 4840, "/x"],
    ["opc.tcp://127.0.0.1:04840/", "opc.tcp", "127.0.0.1", 4840, "/"],
    ["opc.tcp://plc:65535/a/../b/%2e%2e/c", "opc.tcp", "plc", 65535, "/a/../b/%2e%2e/c"],
  ];

  test("readHostEndpoint reads the scheme, host, port and path of an endpoint URL of a listed scheme, and refuses every other text by sentence, never repeating it", () => {
    for (const [text, scheme, host, port, path] of accepted) {
      const endpoint = read(text);
      expect({ text, endpoint }).toEqual({ text, endpoint: { scheme, host, port, path } });
      expect(Object.isFrozen(endpoint)).toBe(true);
    }

    const marker = crypto.randomUUID();
    const refused: [text: unknown, sentence: string, listed?: readonly HostEndpointScheme[]][] = [
      [5, NOT_AN_ENDPOINT],
      ["", NOT_AN_ENDPOINT],
      [`plc-${marker}.example.net`, NOT_AN_ENDPOINT],
      [`plc-${marker}:4840`, NOT_AN_ENDPOINT],
      ["127.0.0.1", NOT_AN_ENDPOINT],
      [`http://plc-${marker}:4840/`, NOT_AN_ENDPOINT],
      [`opc.tcp:plc-${marker}`, NOT_AN_ENDPOINT],
      [`opc.tcp:/plc-${marker}`, NOT_AN_ENDPOINT],
      [` opc.tcp://plc-${marker}:4840/`, NOT_AN_ENDPOINT],
      [`opc.tcp://plc-${marker}:4840/ `, NOT_AN_ENDPOINT],
      ["opc.tcp://plc:4840/a\u0009b", NOT_AN_ENDPOINT],
      ["opc.tcp://plc:4840/a\u000ab", NOT_AN_ENDPOINT],
      ["opc.tcp://b\u00fccher.example:4840/", NOT_AN_ENDPOINT],
      [`opc.tcp://u:${marker}@plc:4840/`, NOT_AN_ENDPOINT],
      [`opc.tcp://${marker}@plc:4840/`, NOT_AN_ENDPOINT],
      [`opc.tcp://plc:4840/x?token=${marker}`, NOT_AN_ENDPOINT],
      [`opc.tcp://plc:4840?token=${marker}`, NOT_AN_ENDPOINT],
      [`opc.tcp://plc:4840/x#${marker}`, NOT_AN_ENDPOINT],
      ["opc.tcp://", INVALID_HOST],
      [`opc.tcp:///${marker}`, INVALID_HOST],
      ["opc.tcp://127.1:4840/", INVALID_HOST],
      ["opc.tcp://0x7f.1:4840/", INVALID_HOST],
      ["opc.tcp://[fe80::1%25eth0]:4840/", INVALID_HOST],
      ["opc.tcp://[::1:4840/", INVALID_HOST],
      [`opc.tcp://a..${marker}:4840/`, INVALID_HOST],
      [`opc.tcp://a${longHost}:4840/`, INVALID_HOST],
      [`opc.tcp://b%C3%BCcher-${marker}.example:4840/`, INVALID_HOST],
      ["opc.tcp://plc:0/", INVALID_PORT],
      ["opc.tcp://plc:65536/", INVALID_PORT],
      ["opc.tcp://plc:/", INVALID_PORT],
      ["opc.tcp://plc:48x/", INVALID_PORT],
      ["opc.tcp://plc:4840:1/", INVALID_PORT],
      ["opc.tcp://[::1]x/", INVALID_PORT],
      ["opc.tcp://plc/x", INVALID_PORT, noDefault],
    ];
    for (const [text, sentence, listed] of refused) {
      const error = thrown(() => read(text, listed));
      expect({ text, caller: error instanceof CallerRefusal, message: (error as Error).message }).toEqual({
        text,
        caller: true,
        message: sentence,
      });
      expect((error as Error).message).not.toContain(marker);
    }
  });

  test("the refusal names every scheme the connection type takes, in its listed order", () => {
    const two: readonly HostEndpointScheme[] = [{ scheme: "opc.tcp", defaultPort: 4840 }, { scheme: "opc.wss" }];
    expect((thrown(() => read("https://plc:4840/", two)) as Error).message).toBe(
      "Invalid host: expected an endpoint URL of the form scheme://host:port/path, of a scheme this connection type takes: opc.tcp://, opc.wss://",
    );
  });

  test("a scheme that leaves its default port out refuses a URL that names no port", () => {
    for (const text of ["opc.tcp://plc", "opc.tcp://plc/", "opc.tcp://plc.example.net/UA"]) {
      const error = thrown(() => read(text, noDefault));
      expect({ text, caller: error instanceof CallerRefusal, message: (error as Error).message }).toEqual({
        text,
        caller: true,
        message: INVALID_PORT,
      });
    }
    // A URL that names its port reads the same whether the scheme states a default port or not.
    expect(read("opc.tcp://plc.example.net:4841/UA", noDefault)).toEqual(read("opc.tcp://plc.example.net:4841/UA"));
  });

  test("readHostEndpoint and the runtime's URL reader read the same scheme, host and port from every text it accepts", () => {
    for (const [text] of accepted) {
      const endpoint = read(text);
      const url = new URL(text);
      expect({
        text,
        scheme: url.protocol.slice(0, -1),
        host: url.hostname.toLowerCase(),
        port: url.port === "" ? 4840 : Number(url.port),
        userinfo: `${url.username}${url.password}`,
      }).toEqual({ text, scheme: endpoint.scheme, host: endpoint.host, port: endpoint.port, userinfo: "" });
    }
  });

  test("hostEndpointAt writes the same scheme and path at another host and port, and the reader reads it back", () => {
    const endpoint = read("opc.tcp://plc:4840/milo");

    expect(hostEndpointAt(endpoint, "127.0.0.1", 50123, refusal)).toBe("opc.tcp://127.0.0.1:50123/milo");
    expect(hostEndpointAt(endpoint, "::1", 50123, refusal)).toBe("opc.tcp://[::1]:50123/milo");
    expect(read(hostEndpointAt(endpoint, "::1", "50123", refusal))).toEqual({
      scheme: "opc.tcp",
      host: "[::1]",
      port: 50123,
      path: "/milo",
    });
    expect(hostEndpointAt(read("opc.tcp://plc"), "localhost", 1, refusal)).toBe("opc.tcp://localhost:1");
    expect((thrown(() => hostEndpointAt(endpoint, "a/b", 50123, refusal)) as Error).message).toBe(INVALID_HOST);
    expect((thrown(() => hostEndpointAt(endpoint, "127.0.0.1", 0, refusal)) as Error).message).toBe(INVALID_PORT);
  });
});
