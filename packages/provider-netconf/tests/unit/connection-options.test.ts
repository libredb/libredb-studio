/**
 * The connection the open context carries (src/connection-options.ts): every field read by name and held to its type
 * before anything is looked up, the host as the socket is handed it, and the device a sentence names.
 *
 * Every fabricated password, key and passphrase is generated per run.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  NETCONF_NO_ACCOUNT,
  NETCONF_NO_ADDRESS,
  NETCONF_NO_CREDENTIAL,
  NETCONF_PORT_RANGE,
  named,
  readConnection,
} from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/kinds";

const PIN = `SHA256:${"A".repeat(43)}`;

/** The error `read` throws, settled before it is asserted. */
function refusal(read: () => unknown): unknown {
  try {
    read();
  } catch (error) {
    return error;
  }
  throw new Error("the connection was read, and it was expected to be refused");
}

describe("the connection", () => {
  test("the connection is read from the open context: host, port, account, password, key, passphrase and pin", () => {
    const password = randomUUID();
    const privateKey = randomUUID();
    const privateKeyPassphrase = randomUUID();
    const read = readConnection({
      connection: {
        host: "192.0.2.10",
        port: 2830,
        user: "ro-key",
        password,
        privateKey,
        privateKeyPassphrase,
        hostKeyFingerprint: PIN,
      },
    });
    expect(read).toEqual({
      dial: { host: "192.0.2.10", port: 2830 },
      device: { host: "192.0.2.10", port: 2830 },
      credential: {
        username: "ro-key",
        hostKeyFingerprint: PIN,
        privateKey,
        passphrase: privateKeyPassphrase,
        password,
      },
    });
    // A connection that names no port dials 830, and the pin is read by the dial, so an absent one is empty here.
    const unnamed = readConnection({ connection: { host: "192.0.2.10", user: "ro-key", password } });
    expect(unnamed.dial.port).toBe(830);
    expect(unnamed.credential).toEqual({ username: "ro-key", hostKeyFingerprint: "", password });
    // Blank texts are absent, and the legacy rules refuse each missing half by name, in the legacy sentences.
    for (const [connection, sentence] of [
      [{ user: "ro-key", password }, NETCONF_NO_ADDRESS],
      [{ host: "  ", user: "ro-key", password }, NETCONF_NO_ADDRESS],
      [{ host: "192.0.2.10", user: " ", password }, NETCONF_NO_ACCOUNT],
      [{ host: "192.0.2.10", user: "ro-key", password: "", privateKey: " " }, NETCONF_NO_CREDENTIAL],
    ] as const) {
      const error = refusal(() => readConnection({ connection }));
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(sentence);
    }
  });

  test("a field of the wrong type is refused by name before any lookup", () => {
    const password = randomUUID();
    for (const [field, value, type] of [
      ["host", 7, "string"],
      ["port", "830", "number"],
      ["user", true, "string"],
      ["password", 1, "string"],
      ["privateKey", ["a"], "string"],
      ["privateKeyPassphrase", 2, "string"],
      ["hostKeyFingerprint", 3, "string"],
    ] as const) {
      const error = refusal(() =>
        readConnection({ connection: { host: "192.0.2.10", user: "ro-key", password, [field]: value } }),
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(`The connection's ${field} must be a ${type}; nothing was sent.`);
    }
  });

  test("a port outside 1 to 65535 is refused by name before any lookup", () => {
    const password = randomUUID();
    for (const port of [0, -1, 65536, 830.5, Number.NaN]) {
      const error = refusal(() =>
        readConnection({ connection: { host: "192.0.2.10", port, user: "ro-key", password } }),
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(NETCONF_PORT_RANGE);
    }
    for (const port of [1, 65535]) {
      expect(readConnection({ connection: { host: "192.0.2.10", port, user: "ro-key", password } }).dial.port).toBe(
        port,
      );
    }
  });

  test("an IPv6 literal in brackets is asked and dialled bare", () => {
    const password = randomUUID();
    const read = readConnection({ connection: { host: "[2001:db8::1]", user: "ro-key", password } });
    expect(read.dial).toEqual({ host: "2001:db8::1", port: 830 });
    // A sentence names it in brackets again, so the port stays readable.
    expect(named(read.device)).toBe("[2001:db8::1]:830");
    expect(named({ host: "192.0.2.10", port: 830 })).toBe("192.0.2.10:830");
  });

  test("through a tunnel the device is named by the far end, never by the local forward", () => {
    const password = randomUUID();
    const read = readConnection({
      connection: { host: "127.0.0.1", port: 41234, user: "ro-key", password },
      tunnelFarEnd: { host: "router.lab.example", port: 830 },
    });
    // The socket dials the tunnel's local forward, and every sentence names the device behind it.
    expect(read.dial).toEqual({ host: "127.0.0.1", port: 41234 });
    expect(read.device).toEqual({ host: "router.lab.example", port: 830 });
    expect(named(read.device)).toBe("router.lab.example:830");
  });
});
