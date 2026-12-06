/**
 * The plaintext rule of an S3 connection: no request, signed or unsigned, travels in the clear to a host that is not
 * this machine, unless an SSH tunnel carries it or the connection's consent box (Connect without TLS) is ticked. The
 * rule is checked on the host as the connection names it, the far end under a tunnel, and the sentence never repeats
 * it.
 */
import { describe, expect, test } from "bun:test";
import { isLoopbackHost, plaintextRefusal } from "../../src/plaintext";

const REFUSAL =
  "This connection would reach a host that is not this machine over plain HTTP, where anyone on the path can read bucket and object names, listings and previews, and replay a signed request. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or tick Connect without TLS. Nothing was sent.";

const refusalFor = (host: string, facts: { tunnelled?: boolean; tls?: boolean; consent?: boolean } = {}) =>
  plaintextRefusal({
    host,
    tunnelled: facts.tunnelled ?? false,
    tls: facts.tls ?? false,
    consent: facts.consent ?? false,
  });

describe("the plaintext rule", () => {
  test("plain HTTP to a host that is not this machine is refused, unless a tunnel, TLS or the consent carries it", () => {
    for (const host of ["s3.example.com", "localhost.example", "128.0.0.1", "10.0.0.5", "::2", "[::2]"]) {
      expect(refusalFor(host)).toBe(REFUSAL);
      expect(refusalFor(host, { tunnelled: true })).toBeUndefined();
      expect(refusalFor(host, { tls: true })).toBeUndefined();
      expect(refusalFor(host, { consent: true })).toBeUndefined();
    }
    expect(REFUSAL).not.toContain("s3.example.com");
  });

  test("a loopback host in any spelling may be reached in the clear", () => {
    for (const host of [
      "localhost",
      "LocalHost",
      "127.0.0.1",
      "127.255.0.9",
      "::1",
      "[::1]",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
      "[::ffff:7f00:1]",
    ]) {
      expect(isLoopbackHost(host)).toBe(true);
      expect(refusalFor(host)).toBeUndefined();
    }
    for (const host of ["localhost.", "127.0.0.1.example", "::ffff:10.0.0.1", "0.0.0.0"]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });
});
