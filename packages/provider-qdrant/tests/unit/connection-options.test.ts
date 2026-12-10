/**
 * The Qdrant connection (vector-family spec 6.2): QE1's endpoint, QE4's credential, VF1's plaintext rule (QE5), the
 * TLS mapping of QE6, the seed stage of 3.12 (QE22) and the secret forms, read from an open's context. Every refusal
 * is a `DatabaseConfigError` raised before any client exists, and none repeats the value it refuses. The address
 * literal's egress check, the read-only mode's and the seed id's types and the query timeout are Studio's own before
 * the package is called, so no case here reads them.
 */
import { describe, expect, test } from "bun:test";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  buildQdrantConnectionOptions,
  QDRANT_DEFAULT_PORT,
  QDRANT_MAX_IN_FLIGHT,
  QDRANT_RESPONSE_CAP_BYTES,
} from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/errors";
import { secretForms } from "../../src/server-text";

// A stand-in made at run time: a credential in a test is never a literal.
const TEST_PASSWORD = crypto.randomUUID();
const EXITS = [
  "Choose an SSL mode under SSL / TLS",
  "connect through an SSH tunnel",
  "if authentication is off on this server, clear the API key",
];

/**
 * The open's context as the legacy tests wrote a connection: `ssl` is the SSL / TLS settings, `readOnly` the
 * connection's read-only mode, `seedId` the seed it came from, and every other key a connection field.
 */
function input(overrides: Record<string, unknown> = {}, farEnd?: { host: string; port: number }) {
  const { ssl, readOnly, seedId, ...fields } = overrides;
  return {
    connection: { host: "qdrant.test", port: 6333, ...fields } as never,
    ...(ssl === undefined || ssl === null ? {} : { tls: ssl as TlsSettings }),
    ...(farEnd === undefined ? {} : { tunnelFarEnd: farEnd }),
    ...(typeof seedId === "string" && seedId !== "" ? { seedId } : {}),
    refuseWrites: readOnly === true,
  };
}

const build = (overrides: Record<string, unknown> = {}) => buildQdrantConnectionOptions(input(overrides));

function tunnelled(overrides: Record<string, unknown>, farEnd: { host: string; port: number }) {
  return buildQdrantConnectionOptions(input({ host: "127.0.0.1", port: 41_001, ...overrides }, farEnd));
}

function refusal(overrides: Record<string, unknown>): DatabaseConfigError {
  try {
    build(overrides);
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as DatabaseConfigError).kind).toBe("config");
    return error as DatabaseConfigError;
  }
  throw new Error("buildQdrantConnectionOptions answered, though this case must be refused");
}

const TLS_FULL = { ssl: { mode: "verify-full" } };

describe("QE1: the endpoint is exactly what it claims", () => {
  test("the origin is the validated host and port over http, 6333 by default", () => {
    expect(build().origin).toEqual({ scheme: "http", host: "qdrant.test", port: 6333 });
    expect(build({ port: undefined }).origin.port).toBe(QDRANT_DEFAULT_PORT);
    expect(build({ port: "6343" }).origin.port).toBe(6343);
    expect(build().endpoint).toEqual({ host: "qdrant.test", port: 6333 });
  });

  test("TLS makes the origin https on the same port", () => {
    expect(build(TLS_FULL).origin).toEqual({ scheme: "https", host: "qdrant.test", port: 6333 });
  });

  test("an IPv6 literal is bracketed in the origin and bare in the endpoint, written either way", () => {
    for (const host of ["::1", "[::1]"]) {
      const options = build({ host });
      expect(options.origin.host).toBe("[::1]");
      expect(options.endpoint.host).toBe("::1");
    }
  });

  test.each([
    "http://localhost:6333",
    "qdrant.test:6333",
    "qdrant.test/collections",
    "user@qdrant.test",
    "qdrant.test?x=1",
    "qdrant.test#a",
    "127.1",
    "",
    7,
    null,
  ])("the host %j is refused in the shared validator's words, as Qdrant's, and never repeated", (host) => {
    const error = refusal({ host });
    expect(error.message).toBe("Invalid host: expected a hostname, an IPv4 address or an IPv6 address");
  });

  test.each([0, 65_536, 1.5, "6333a", -1])("the port %j is refused", (port) => {
    expect(refusal({ port }).message).toBe("Invalid port: expected an integer from 1 to 65535");
  });

  test("through a tunnel the origin is the local forward and the endpoint the far end", () => {
    const options = tunnelled({}, { host: "qdrant.internal", port: 6333 });
    expect(options.origin).toEqual({ scheme: "http", host: "127.0.0.1", port: 41_001 });
    expect(options.endpoint).toEqual({ host: "qdrant.internal", port: 6333 });
  });

  test("a far end that is no host or port is refused like the connection's own", () => {
    expect(() => tunnelled({}, { host: "a/b", port: 6333 })).toThrow("Invalid host");
    expect(() => tunnelled({}, { host: "qdrant.internal", port: 0 })).toThrow("Invalid port");
  });

  // Core decides the tunnel before any provider is built and refuses one that is on and was not opened
  // (tests/security/provider-tunnel-decisions.test.ts), so the far end alone says a tunnel carries the connection.
  test("reads no sshTunnel: the far end alone says a tunnel was opened (FND-2 slice 5)", () => {
    for (const sshTunnel of [{ enabled: true }, { enabled: "yes" }, { enabled: false }, null, "on", [], 1]) {
      expect(build({ sshTunnel }).origin.host).toBe("qdrant.test");
      expect(build({ sshTunnel }).endpoint.host).toBe("qdrant.test");
    }
  });
});

describe("QE4: the credential is validated and never echoed", () => {
  const local = { host: "127.0.0.1" };

  test("the secret travels as one api-key header and nothing else", () => {
    expect(build({ ...local, password: TEST_PASSWORD }).headers).toEqual({ "api-key": TEST_PASSWORD });
  });

  test("no secret sends no header: an empty string and null are absent", () => {
    expect(build().headers).toEqual({});
    expect(build({ password: "" }).headers).toEqual({});
    expect(build({ password: null, user: "" }).headers).toEqual({});
    expect(build({ user: null }).secretForms).toEqual([]);
  });

  test.each([
    ["a line feed", "abc\n"],
    ["a carriage return", "a\rb"],
    ["a NUL", "abc\u0000"],
    ["a tab", "a\tb"],
    ["a DEL", "abc\u007f"],
    ["a non-breaking space", "abc\u00a0"],
    ["a curly quote", "\u201cabc\u201d"],
    ["a character outside Latin-1", "abc\u4e2d"],
  ])("a secret holding %s is refused naming the field, never the value", (_what, password) => {
    const error = refusal({ ...local, password });
    expect(error.message).toBe(
      "The connection's password (the API key or JWT) holds a line break, a NUL or another character outside printable ASCII; remove it. Nothing was sent.",
    );
    expect(error.message).not.toContain(password);
  });

  test("a secret that is not a string is refused naming the field", () => {
    for (const password of [12_345, true, { key: TEST_PASSWORD }, [TEST_PASSWORD]]) {
      expect(refusal({ ...local, password }).message).toBe(
        "The connection's password must be a string; nothing was sent.",
      );
    }
  });

  test("the secret forms cover the key, and each segment of a JWT (3.9, VF9)", () => {
    expect(build({ ...local, password: TEST_PASSWORD }).secretForms).toEqual(secretForms([TEST_PASSWORD]));
    const jwt = [
      Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url"),
      Buffer.from('{"access":"r"}').toString("base64url"),
      Buffer.from("signature-stand-in").toString("base64url"),
    ].join(".");
    const forms = build({ ...local, password: jwt }).secretForms;
    expect(forms).toEqual(secretForms([jwt]));
    for (const segment of jwt.split(".")) expect(forms).toContain(segment);
  });
});

describe("VF1 and QE5: a secret never travels in the clear outside the machine", () => {
  const secret = { password: TEST_PASSWORD };

  test.each([
    ["absent", {}],
    ["null", { ssl: null }],
    ["disable", { ssl: { mode: "disable" } }],
  ])("a secret with the TLS panel %s to a remote host is refused with all three exits", (_name, ssl) => {
    for (const host of ["qdrant.example.com", "localhost.example", "128.0.0.1", "::ffff:10.0.0.1"]) {
      const message = refusal({ ...secret, ...ssl, host }).message;
      expect(message).toStartWith(
        "This connection would send its API key without TLS to a host that is not this machine",
      );
      for (const exit of EXITS) expect(message).toContain(exit);
      expect(message).not.toContain(host);
      expect(message).not.toContain(TEST_PASSWORD);
    }
  });

  test.each(["127.0.0.1", "127.255.0.1", "::1", "::ffff:127.0.0.1", "localhost", "LOCALHOST"])(
    "a secret over no TLS to the loopback host %s opens",
    (host) => {
      expect(build({ ...secret, host }).headers).toEqual({ "api-key": TEST_PASSWORD });
    },
  );

  test("a tunnel-shaped connection opens: the secret crosses the network inside SSH", () => {
    expect(tunnelled(secret, { host: "qdrant.example.com", port: 6333 }).headers).toEqual({ "api-key": TEST_PASSWORD });
  });

  test("no secret opens anywhere, and TLS require opens a remote host", () => {
    expect(build({ host: "qdrant.example.com" }).headers).toEqual({});
    expect(build({ ...secret, host: "qdrant.example.com", ssl: { mode: "require" } }).tls).toMatchObject({
      rejectUnauthorized: false,
    });
  });
});

describe("QE6: the SSL / TLS mode, never retried weaker", () => {
  test("disable and an absent panel are plaintext; require does not verify; every verify mode verifies", () => {
    expect(build().tls).toBeNull();
    expect(build({ ssl: { mode: "disable" } }).tls).toBeNull();
    expect(build({ ssl: { mode: "require" } }).tls?.rejectUnauthorized).toBe(false);
    for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
      expect(build({ ssl: { mode } }).tls?.rejectUnauthorized).toBe(true);
    }
  });

  test("the CA, the client certificate and its key are passed as bytes", () => {
    const [caCert, clientCert, clientKey] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const tls = build({ ssl: { mode: "verify-full", caCert, clientCert, clientKey } }).tls;
    expect(tls?.ca?.toString()).toBe(caCert);
    expect(tls?.cert?.toString()).toBe(clientCert);
    expect(tls?.key?.toString()).toBe(clientKey);
  });

  test("a panel of the wrong kind is refused in the shared words, as Qdrant's", () => {
    // A panel that is no object is Studio's to refuse before the package is called; the mode is the package's.
    expect(refusal({ ssl: { mode: "prefer" } }).message).toBe(
      "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full",
    );
    expect(refusal({ ssl: { mode: "verify-full", clientCert: crypto.randomUUID() } }).message).toBe(
      "Invalid ssl.clientCert and ssl.clientKey: give both or neither",
    );
  });

  test("the identity is the host, an IPv6 literal without its brackets", () => {
    expect(build(TLS_FULL).tls?.identity).toBe("qdrant.test");
    expect(build({ ...TLS_FULL, host: "10.0.0.5" }).tls?.identity).toBe("10.0.0.5");
    expect(build({ ...TLS_FULL, host: "[::1]" }).tls?.identity).toBe("::1");
  });

  test("through a tunnel the identity is the far end, never the local forward", () => {
    const options = tunnelled(TLS_FULL, { host: "qdrant.internal", port: 6333 });
    expect(options.tls?.identity).toBe("qdrant.internal");
    expect(options.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 41_001 });
  });
});

describe("the bounds", () => {
  test("the socket bound is the in-flight bound, and the response cap is 16 MiB", () => {
    expect(build().maxSockets).toBe(QDRANT_MAX_IN_FLIGHT);
    expect(QDRANT_MAX_IN_FLIGHT).toBe(4);
    expect(build().responseCapBytes).toBe(QDRANT_RESPONSE_CAP_BYTES);
    expect(QDRANT_RESPONSE_CAP_BYTES).toBe(16_777_216);
  });
});

describe("QE22: the seed stage of 3.12, after resolution, before any socket", () => {
  test("the qdrant record's no-secret entry refuses a read-only seed without a key, before any client exists", () => {
    expect(refusal({ readOnly: true, seedId: "s1" }).message).toBe(
      "Credential warning: A Qdrant server without an API key, its default, accepts any key or none, so a read-only seed without a key promises a boundary the server does not keep. This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.",
    );
    // A seed holding a key loads, whatever the key can do: Studio cannot tell what an opaque key allows.
    expect(build({ readOnly: true, seedId: "s1", host: "127.0.0.1", password: TEST_PASSWORD }).headers).toEqual({
      "api-key": TEST_PASSWORD,
    });
    // Not a seed, or a seed that is not read-only: the dialog's warning is the only reader there.
    expect(build({ readOnly: true, host: "127.0.0.1" }).headers).toEqual({});
    expect(build({ seedId: "s1", host: "127.0.0.1" }).headers).toEqual({});
  });
});

describe("the dialog's key label and the plaintext refusal", () => {
  test("the dialog labels the password field as an API key or JWT", () => {
    const [engine] = manifest.engines;
    expect(engine?.connection.dialog.labels).toContainEqual({ field: "password", text: "API key or JWT" });
  });
});
