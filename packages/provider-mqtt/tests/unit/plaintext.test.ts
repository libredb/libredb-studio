/**
 * A password never crosses the network in the clear without the reader saying so.
 *
 * The rule is Studio's for every engine that carries a secret, and the package carries its own copy, since it imports
 * nothing of Studio's: a password without TLS is refused unless the host is this machine, an SSH tunnel carries the
 * connection, or the reader ticked the consent box. The sentences are Studio's own, byte for byte, with MQTT's consent
 * clause after them, so the reader meets the words the legacy provider answered.
 */
import { describe, expect, test } from "bun:test";
import { mqttPlaintextRefusal } from "../../src/plaintext";

const PASSWORD_REFUSAL =
  "This connection would send its password without TLS to a host that is not this machine, where anyone on the path can read it. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or, if authentication is off on this server, clear the password.";
const CONSENT_CLAUSE = ' Or tick "Send the password without TLS", which this connection then does on every read.';

const inTheClear = (host: string, extra: Partial<Parameters<typeof mqttPlaintextRefusal>[0]> = {}) =>
  mqttPlaintextRefusal({ host, tunnelled: false, tls: false, hasPassword: true, consented: false, ...extra });

describe("a password without TLS", () => {
  test.each([
    "127.0.0.1",
    "127.255.0.1",
    "::1",
    "[::1]",
    "0:0:0:0:0:0:0:1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "localhost",
    "LOCALHOST",
    "LocalHost",
  ])("may travel in the clear to the loopback host %s", (host) => {
    expect(inTheClear(host)).toBeUndefined();
  });

  test.each([
    "broker.example.com",
    "10.0.0.5",
    "localhost.example",
    "localhost.",
    "128.0.0.1",
    "::ffff:10.0.0.1",
    "::2",
    "2001:db8::1",
  ])("is refused in the clear to %s, naming the three ways out and the consent box", (host) => {
    expect(inTheClear(host)).toBe(`${PASSWORD_REFUSAL}${CONSENT_CLAUSE}`);
  });

  test("never names the host it refuses", () => {
    expect(inTheClear("broker.example.com")).not.toContain("broker.example.com");
  });

  test("may travel through an SSH tunnel, over TLS, with no password, and once the reader ticks the box", () => {
    expect(inTheClear("broker.example.com", { tunnelled: true })).toBeUndefined();
    expect(inTheClear("broker.example.com", { tls: true })).toBeUndefined();
    expect(inTheClear("broker.example.com", { hasPassword: false })).toBeUndefined();
    expect(inTheClear("broker.example.com", { consented: true })).toBeUndefined();
  });
});
