/**
 * Connection hosts and ports
 *
 * The host and port fields of a connection must only ever address the configured
 * server. These tables pin what the shared module accepts, what it refuses, and that
 * a refusal never repeats the value it refused.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseConfigError } from "@/lib/db/errors";
import { validateHost, validatePort } from "@/lib/db/http/endpoint";

function refusal(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the call to throw");
}

describe("control 0.6: validateHost", () => {
  const accepted: [label: string, input: string, host: string][] = [
    ["a single-label name", "localhost", "localhost"],
    ["a dotted name", "db.example.com", "db.example.com"],
    ["a mixed-case name, lowered the way a URL lowers it", "DB.Example.COM", "db.example.com"],
    ["a name with hyphens", "clickhouse-1.internal", "clickhouse-1.internal"],
    ["a compose service name with an underscore", "my_db", "my_db"],
    ["a name with a digit-led label", "1password.example", "1password.example"],
    ["a fully qualified name with the root dot", "example.com.", "example.com."],
    ["a 63-character label", `${"a".repeat(63)}.example`, `${"a".repeat(63)}.example`],
    ["IPv4 loopback", "127.0.0.1", "127.0.0.1"],
    ["IPv4 any", "0.0.0.0", "0.0.0.0"],
    ["IPv4 broadcast", "255.255.255.255", "255.255.255.255"],
    ["bare IPv6 loopback", "::1", "[::1]"],
    ["bracketed IPv6 loopback", "[::1]", "[::1]"],
    ["upper-case IPv6", "2001:DB8::1", "[2001:db8::1]"],
    ["full-form IPv6", "2001:0db8:0000:0000:0000:0000:0000:0001", "[2001:0db8:0000:0000:0000:0000:0000:0001]"],
    ["IPv4-mapped IPv6", "::ffff:127.0.0.1", "[::ffff:127.0.0.1]"],
  ];

  test.each(accepted)("accepts %s", (_label, input, host) => {
    expect(validateHost(input)).toBe(host);
  });

  const refused: [label: string, input: unknown][] = [
    ["an empty string", ""],
    ["a slash", "evil.example/path"],
    ["a question mark", "db?x=1"],
    ["a hash", "db#fragment"],
    ["an at sign", "user@evil.example"],
    ["a backslash", "db\\evil"],
    ["a percent sign", "db%2fevil"],
    ["an inner space", "db evil"],
    ["a leading space", " localhost"],
    ["a trailing newline", "localhost\n"],
    ["a tab", "\t"],
    ["a host:port pair", "db:8080"],
    ["a leading hyphen", "-db.example"],
    ["a trailing hyphen", "db-.example"],
    ["an empty label", "db..example"],
    ["a 64-character label", `${"a".repeat(64)}.example`],
    ["a name over 253 characters", `${"a.".repeat(127)}ab`],
    ["an IPv4 octet above 255", "256.1.1.1"],
    ["a three-part IPv4", "1.2.3"],
    ["an IPv4 octet with a leading zero", "01.2.3.4"],
    ["an IPv4 with a trailing dot", "1.2.3.4."],
    ["a shorthand IPv4", "127.1"],
    ["a bare number", "1234"],
    ["a hexadecimal number", "0x7f"],
    ["a hexadecimal final label", "db.0x7f"],
    ["an unclosed IPv6 bracket", "[::1"],
    ["a stray IPv6 bracket", "::1]"],
    ["a bracketed IPv4", "[127.0.0.1]"],
    ["an IPv6 zone", "fe80::1%eth0"],
    ["an encoded IPv6 zone", "[fe80::1%25eth0]"],
    ["an IPv6 with nine groups", "1:2:3:4:5:6:7:8:9"],
    ["a triple colon", ":::"],
    ["undefined", undefined],
    ["null", null],
    ["a number", 127],
  ];

  test.each(refused)("refuses %s with DatabaseConfigError", (_label, input) => {
    const error = refusal(() => validateHost(input));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toMatch(/\bhost\b/);
  });

  test("names the field without repeating the value", () => {
    const marker = crypto.randomUUID();
    const error = refusal(() => validateHost(`evil.example/leak?token=${marker}`));
    expect(error.message).toMatch(/\bhost\b/);
    expect(error.message).not.toContain(marker);
    expect(error.message).not.toContain("evil.example");
  });
});

describe("control 0.6: validatePort", () => {
  const accepted: [input: unknown, port: number][] = [
    [1, 1],
    [80, 80],
    [8123, 8123],
    [65535, 65535],
    ["8123", 8123],
  ];

  test.each(accepted)("accepts %p", (input, port) => {
    expect(validatePort(input)).toBe(port);
  });

  const refused: [label: string, input: unknown][] = [
    ["zero", 0],
    ["65536", 65536],
    ["a negative number", -1],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["digits followed by letters", "8123abc"],
    ["a leading space", " 8123"],
    ["a trailing space", "8123 "],
    ["a plus sign", "+8123"],
    ["a decimal string", "8123.0"],
    ["a hexadecimal string", "0x1F"],
    ["an exponent string", "1e3"],
    ["a string above the range", "65536"],
    ["an empty string", ""],
    ["null", null],
    ["undefined", undefined],
    ["a boolean", true],
  ];

  test.each(refused)("refuses %s with DatabaseConfigError", (_label, input) => {
    const error = refusal(() => validatePort(input));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toMatch(/\bport\b/);
  });

  test("names the field without repeating the value", () => {
    const error = refusal(() => validatePort("8123/../admin"));
    expect(error.message).toMatch(/\bport\b/);
    expect(error.message).not.toContain("8123");
    expect(error.message).not.toContain("admin");
  });
});

describe("control 0.6: validateHost and validatePort are exported for non-HTTP transports", () => {
  test("a hostname, an IPv4 and an IPv6 literal pass; IPv6 comes back bracketed", () => {
    expect(validateHost("Broker-1.Example.com")).toBe("broker-1.example.com");
    expect(validateHost("10.0.0.7")).toBe("10.0.0.7");
    expect(validateHost("::1")).toBe("[::1]");
  });

  test.each(["a:1", "a/b", "u@a", "a b", "a%25b"])(
    "URL syntax in the host %p is refused without echoing it",
    (host) => {
      const error = refusal(() => validateHost(host));
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).not.toContain(host);
    },
  );

  test("a port from 1 to 65535 passes, as a number or a string of digits", () => {
    expect(validatePort(9092)).toBe(9092);
    expect(validatePort("9092")).toBe(9092);
  });

  test.each([0, 65536, "90a", -1, 1.5])("the port %p is refused", (port) => {
    expect(refusal(() => validatePort(port))).toBeInstanceOf(DatabaseConfigError);
  });
});
