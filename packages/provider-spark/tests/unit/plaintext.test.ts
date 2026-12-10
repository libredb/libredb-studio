/**
 * The plaintext rule, as the Milvus package's test holds its copy: a token never travels in the clear to a host that
 * is not this machine, unless an SSH tunnel carries it. The rule is checked on the host as the connection names it,
 * the far end under a tunnel.
 */
import { describe, expect, test } from "bun:test";
import { plaintextSecretRefusal } from "../../src/plaintext";

const REFUSAL =
  "This connection would send its token without TLS to a host that is not this machine, where anyone on the path can read it. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or, if authentication is off on this server, clear the token.";

const refusalFor = (host: string, facts: { tunnelled?: boolean; tls?: boolean; hasSecret?: boolean } = {}) =>
  plaintextSecretRefusal({
    host,
    tunnelled: facts.tunnelled ?? false,
    tls: facts.tls ?? false,
    hasSecret: facts.hasSecret ?? true,
  });

describe("the plaintext rule", () => {
  test("a token over no TLS to a host that is not this machine is refused, and a tunnel carries it", () => {
    for (const host of ["spark.example.com", "localhost.example", "128.0.0.1", "10.0.0.5", "::2"]) {
      expect(refusalFor(host)).toBe(REFUSAL);
      expect(refusalFor(host, { tunnelled: true })).toBeUndefined();
      expect(refusalFor(host, { tls: true })).toBeUndefined();
      expect(refusalFor(host, { hasSecret: false })).toBeUndefined();
    }
    expect(REFUSAL).not.toContain("spark.example.com");
  });

  test("a loopback host in any spelling may carry the token in the clear", () => {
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
      expect(refusalFor(host)).toBeUndefined();
    }
  });
});
