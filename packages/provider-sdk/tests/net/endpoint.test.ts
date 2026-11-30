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
  type HttpOrigin,
  httpOrigin,
  onOrigin,
  originHost,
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
