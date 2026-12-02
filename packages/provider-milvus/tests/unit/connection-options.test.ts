/**
 * The Milvus connection (vector-family spec 5.2): E1's endpoint, E4's credentials, VF1's plaintext rule, E6's TLS
 * mode mapping and identity, the seed stage of 3.12 (E22), the read-only source and the secret forms. Every refusal is
 * a DatabaseConfigError raised before any client exists, and none repeats the value it refuses. The TLS material checks
 * are Task 9's half of this file.
 *
 * The options are read from the open context's parts, as the record hands them: the connection's fields, the SSL / TLS
 * panel (`ctx.tls`), the tunnel's far end (`ctx.tunnelFarEnd`), the seed id, the connection's read-only mode
 * (`ctx.policy.refuseWrites`), the execution profile's (`ctx.policy.readOnly`) and the call's egress service. The
 * type checks of the read-only mode and the seed id, and the query timeout's range, are Studio's host's, so this file
 * holds none of them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import type { SocketEgress, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import {
  buildMilvusConnectionOptions,
  clientCertificateRefusal,
  MILVUS_DEFAULT_DATABASE,
  MILVUS_DEFAULT_PORT,
  MILVUS_IP_SERVER_NAME,
  MILVUS_RECEIVE_CAP_BYTES,
  type MilvusConnectionInput,
  milvusErrorConnection,
} from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/errors";
import { secretForms } from "../../src/server-text";
import { makeMilvusTlsMaterial, type MilvusTlsMaterial } from "../helpers/tls-material";

// Made at run time, never written in the source: a credential in a test is a stand-in.
const TEST_PASSWORD = crypto.randomUUID();
const CONTEXT = { executionReadOnly: false };
const EXITS = [
  "Choose an SSL mode under SSL / TLS",
  "connect through an SSH tunnel",
  "if authentication is off on this server, clear the password",
];

/** An egress service that is never asked here: building the options asks nothing of it. */
const EGRESS: SocketEgress = {
  lookup: () => {
    throw new Error("building the options must not ask the egress service");
  },
};

/**
 * The input the record hands over, from a connection as the legacy tests wrote it: `ssl` is the context's TLS panel,
 * `readOnly` the connection's read-only mode, `seedId` the seed, `farEnd` the tunnel's far end, and every other key a
 * connection field.
 */
function input(overrides: Record<string, unknown> = {}, context = CONTEXT): MilvusConnectionInput {
  // `sshTunnel` is the dialog's switch, which the package never reads: the far end alone says a tunnel was opened.
  const { ssl, readOnly, seedId, farEnd, ...rest } = overrides;
  const fields = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== "sshTunnel"));
  return {
    connection: { host: "milvus.test", port: 19530, ...fields } as MilvusConnectionInput["connection"],
    ...(ssl === undefined ? {} : { tls: ssl as MilvusConnectionInput["tls"] }),
    ...(farEnd === undefined ? {} : { tunnelFarEnd: farEnd as TunnelFarEnd }),
    ...(seedId === undefined ? {} : { seedId: seedId as string }),
    refuseWrites: readOnly === true,
    executionReadOnly: context.executionReadOnly,
    socketEgress: EGRESS,
  };
}

const build = (overrides: Record<string, unknown> = {}, context = CONTEXT) =>
  buildMilvusConnectionOptions(input(overrides, context));

function refusal(overrides: Record<string, unknown>, context = CONTEXT): DatabaseConfigError {
  try {
    build(overrides, context);
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as DatabaseConfigError).kind).toBe("config");
    return error as DatabaseConfigError;
  }
  throw new Error("buildMilvusConnectionOptions answered, though this case must be refused");
}

const TLS_FULL = { ssl: { mode: "verify-full" } };

describe("E1: the endpoint is exactly what it claims", () => {
  test("the target is dns: and the validated host and port; 19530 by default", () => {
    expect(build().target).toBe("dns:milvus.test:19530");
    expect(build({ port: undefined }).target).toBe(`dns:milvus.test:${MILVUS_DEFAULT_PORT}`);
    expect(build().endpoint).toEqual({ host: "milvus.test", port: 19530 });
  });

  test.each(["unix", "dns", "ipv4", "ipv6"])("a host named %s stays a dns: name, never a resolver", (host) => {
    expect(build({ host }).target).toBe(`dns:${host}:19530`);
  });

  test("an IPv6 literal is bracketed in the target and bare in the endpoint, written either way", () => {
    for (const host of ["::1", "[::1]"]) {
      const options = build({ host });
      expect(options.target).toBe("dns:[::1]:19530");
      expect(options.endpoint.host).toBe("::1");
    }
  });

  test("a scheme or a port in Host is refused naming the Host field, before any client exists", () => {
    for (const host of ["http://localhost", "https://milvus.test:443", "milvus.test:19530"]) {
      expect(refusal({ host }).message).toBe(
        "Host takes a name or address only; put the port in Port and choose TLS under SSL / TLS.",
      );
    }
  });

  test("an invalid port is refused in the shared validator's words, as Milvus's", () => {
    expect(refusal({ port: 70_000 }).message).toMatch(/port/i);
  });

  test("through a tunnel the target is the local forward and the endpoint the far end", () => {
    const options = build({
      host: "127.0.0.1",
      port: 41_001,
      sshTunnel: { enabled: true },
      farEnd: { host: "milvus.internal", port: 19530 },
    });
    expect(options.target).toBe("dns:127.0.0.1:41001");
    expect(options.endpoint).toEqual({ host: "milvus.internal", port: 19530 });
  });

  // Core decides the tunnel before any provider is built and refuses one that is on and was not opened
  // (tests/security/provider-tunnel-decisions.test.ts), so the far end alone says a tunnel carries the connection.
  test("reads no sshTunnel: the far end alone says a tunnel was opened (FND-2 slice 5)", () => {
    for (const sshTunnel of [{ enabled: true }, { enabled: "yes" }, { enabled: false }, null, "on", [], 1]) {
      expect(build({ sshTunnel }).target).toBe("dns:milvus.test:19530");
      expect(build({ sshTunnel }).endpoint).toEqual({ host: "milvus.test", port: 19530 });
    }
  });
});

describe("E4: credentials are validated and never echoed", () => {
  test("a line break or a NUL is refused before anything is sent, and never repeated", () => {
    for (const [field, value] of [
      ["password", "abc\n"],
      ["password", "a\rb"],
      ["user", "ro\0ot"],
    ] as const) {
      const error = refusal({ [field]: value, host: "127.0.0.1" });
      expect(error.message).toBe(
        `The connection's ${field} holds a line break or a NUL character; remove it. Nothing was sent.`,
      );
      expect(error.message).not.toContain(value);
    }
  });

  test("an empty string and null are absent", () => {
    expect(build({ user: "", password: null }).auth).toEqual({ kind: "none" });
    expect(build({ user: null, password: "" }).secretForms).toEqual([]);
  });

  test("a value that is not a string is refused naming the field, never the value", () => {
    expect(refusal({ password: 12345, host: "127.0.0.1" }).message).toBe(
      "The connection's password must be a string; nothing was sent.",
    );
  });

  test("a user name outside Milvus's rule is refused before dialling (R04 F23)", () => {
    for (const user of ["1root", "_root", "a".repeat(33), "ro ot"]) {
      expect(refusal({ user, password: TEST_PASSWORD, host: "127.0.0.1" }).message).toBe(
        "The Milvus user name must start with a letter, hold only letters, digits, _, . and -, and be at most 32 characters.",
      );
    }
    expect(build({ user: "a".repeat(32), password: TEST_PASSWORD, host: "127.0.0.1" }).auth.kind).toBe("password");
    expect(build({ user: "db_admin.ops-1", password: TEST_PASSWORD, host: "127.0.0.1" }).auth.kind).toBe("password");
  });

  test("a user with no password is sent as that user and an empty password, which is no secret (E4)", () => {
    const options = build({ user: "root", password: "", host: "milvus.example.com" });
    expect(options.auth).toEqual({ kind: "password", user: "root", password: "" });
    expect(options.principal).toBe("root");
    expect(options.secretForms).toEqual([]);
  });

  test("a user and a password are a pair; a password alone is a token (5.2)", () => {
    expect(build({ user: "root", password: TEST_PASSWORD, host: "127.0.0.1" }).auth).toEqual({
      kind: "password",
      user: "root",
      password: TEST_PASSWORD,
    });
    expect(build({ password: TEST_PASSWORD, host: "127.0.0.1" }).auth).toEqual({ kind: "token", token: TEST_PASSWORD });
  });

  test("the principal is E33's: the user, the part of a user:password token before its colon, else token", () => {
    expect(build({ user: "reader", password: TEST_PASSWORD, host: "127.0.0.1" }).principal).toBe("reader");
    expect(build({ password: `root:${TEST_PASSWORD}`, host: "127.0.0.1" }).principal).toBe("root");
    expect(build({ password: TEST_PASSWORD, host: "127.0.0.1" }).principal).toBe("token");
    expect(build({ password: `:${TEST_PASSWORD}`, host: "127.0.0.1" }).principal).toBe("token");
    expect(build().principal).toBeUndefined();
  });

  test("the secret forms cover what is sent and what a server could echo (3.9, VF9)", () => {
    expect(build({ user: "root", password: TEST_PASSWORD, host: "127.0.0.1" }).secretForms).toEqual(
      secretForms([TEST_PASSWORD, `root:${TEST_PASSWORD}`]),
    );
    expect(build({ password: `root:${TEST_PASSWORD}`, host: "127.0.0.1" }).secretForms).toEqual(
      secretForms([`root:${TEST_PASSWORD}`, TEST_PASSWORD]),
    );
    expect(build({ password: TEST_PASSWORD, host: "127.0.0.1" }).secretForms).toEqual(secretForms([TEST_PASSWORD]));
  });
});

describe("VF1 and E5: a secret never travels in the clear outside the machine", () => {
  const secret = { user: "root", password: TEST_PASSWORD };

  test.each([
    ["absent", {}],
    ["null", { ssl: null }],
    ["disable", { ssl: { mode: "disable" } }],
  ])("a secret with the TLS panel %s to a remote host is refused with all three exits", (_name, ssl) => {
    for (const host of ["milvus.example.com", "localhost.example", "128.0.0.1", "::ffff:10.0.0.1"]) {
      const message = refusal({ ...secret, ...ssl, host }).message;
      for (const exit of EXITS) expect(message).toContain(exit);
      expect(message).not.toContain(host);
    }
  });

  test.each(["127.0.0.1", "127.255.0.1", "::1", "::ffff:127.0.0.1", "localhost", "LOCALHOST"])(
    "a secret over no TLS to the loopback host %s opens",
    (host) => {
      expect(build({ ...secret, host }).auth.kind).toBe("password");
    },
  );

  test("a token alone is a secret too", () => {
    expect(refusal({ password: TEST_PASSWORD, host: "milvus.example.com" }).message).toContain(EXITS[2]);
  });

  test("a tunnel-shaped connection opens: the secret crosses the network inside SSH", () => {
    const options = build({
      ...secret,
      host: "127.0.0.1",
      port: 41_001,
      sshTunnel: { enabled: true },
      farEnd: { host: "milvus.example.com", port: 19530 },
    });
    expect(options.auth.kind).toBe("password");
  });

  test("no secret opens anywhere, and TLS require opens a remote host", () => {
    expect(build({ host: "milvus.example.com" }).auth).toEqual({ kind: "none" });
    expect(build({ ...secret, host: "milvus.example.com", ssl: { mode: "require" } }).tls?.verify).toBe(false);
  });
});

describe("E6: the five SSL modes map through one record, never retried weaker", () => {
  test("disable is no TLS; require encrypts and verifies nothing; every verify mode verifies", () => {
    expect(build({ ssl: { mode: "disable" } }).tls).toBeUndefined();
    expect(build({ ssl: { mode: "require" } }).tls).toMatchObject({ mode: "require", verify: false });
    for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
      expect(build({ ssl: { mode } }).tls).toMatchObject({ mode, verify: true });
    }
  });

  test("rejectUnauthorized decides when it is set, and a panel with no mode verifies", () => {
    expect(build({ ssl: { mode: "verify-full", rejectUnauthorized: false } }).tls?.verify).toBe(false);
    expect(build({ ssl: { mode: "require", rejectUnauthorized: true } }).tls?.verify).toBe(true);
    expect(build({ ssl: {} }).tls).toMatchObject({ mode: "verify-full", verify: true });
  });

  test("a mode outside SSLMode, or a panel that is not an object, is refused naming the field", () => {
    expect(refusal({ ssl: { mode: "prefer" } }).message).toBe(
      "The connection's ssl.mode must be disable, require, verify-system, verify-ca or verify-full; nothing was sent.",
    );
    expect(refusal({ ssl: "on" }).message).toBe("The connection's ssl must be an object; nothing was sent.");
  });

  test("a DNS identity is the host, set as the override; an IP identity is overridden with milvus.invalid", () => {
    expect(build(TLS_FULL).tls).toMatchObject({
      identity: "milvus.test",
      identityIsIp: false,
      serverNameOverride: "milvus.test",
    });
    expect(build({ ...TLS_FULL, host: "10.0.0.5" }).tls).toMatchObject({
      identity: "10.0.0.5",
      identityIsIp: true,
      serverNameOverride: MILVUS_IP_SERVER_NAME,
    });
    expect(build({ ...TLS_FULL, host: "[::1]" }).tls).toMatchObject({ identity: "::1", identityIsIp: true });
  });

  test("through a tunnel the TLS identity is the far end, never the local forward", () => {
    const options = build({
      ...TLS_FULL,
      host: "127.0.0.1",
      port: 41_001,
      sshTunnel: { enabled: true },
      farEnd: { host: "10.0.0.5", port: 19530 },
    });
    expect(options.tls).toMatchObject({
      identity: "10.0.0.5",
      identityIsIp: true,
      serverNameOverride: MILVUS_IP_SERVER_NAME,
    });
  });

  test("a client certificate and key go together, refused in words before any channel", () => {
    expect(refusal({ ssl: { mode: "verify-full", clientCert: "x" } }).message).toBe(
      "The Client Certificate and the Client Private Key under SSL / TLS go together: add the missing one, or clear both.",
    );
    expect(refusal({ ssl: { mode: "verify-full", clientKey: "x" } }).message).toContain("go together");
  });
});

describe("the database, the read-only source and the query timeout", () => {
  test("the database defaults to default, and a name outside Milvus's rule is refused", () => {
    expect(build().database).toBe(MILVUS_DEFAULT_DATABASE);
    expect(build({ database: "probe_db" }).database).toBe("probe_db");
    expect(refusal({ database: "probe-db" }).message).toBe(
      "The Milvus database name must start with a letter or _, hold only letters, digits and _, and be at most 255 characters.",
    );
  });

  test("read-only comes from the connection, a seed, or the execution profile, in that order", () => {
    expect(build({ readOnly: true }).readOnly).toBe("connection");
    // A seed with a credential of its own, which no declared warning names, so the seed stage passes it in part D too.
    expect(
      build({ readOnly: true, seedId: "s1", host: "127.0.0.1", user: "reader", password: TEST_PASSWORD }).readOnly,
    ).toBe("seed");
    expect(build({}, { ...CONTEXT, executionReadOnly: true }).readOnly).toBe("execution-profile");
    expect(build().readOnly).toBeUndefined();
  });

  test("the error connection names the far end, the identity and whether the runtime reports a TLS cause", () => {
    expect(build().receiveCapBytes).toBe(MILVUS_RECEIVE_CAP_BYTES);
    // The deadline a timeout's sentence names is the call's D, which the record hands over.
    expect(milvusErrorConnection(build({ ...TLS_FULL, host: "10.0.0.5" }), 30_000)).toEqual({
      host: "10.0.0.5",
      port: 19530,
      tls: { serverName: "10.0.0.5", clientCertificate: false },
      runtimeReportsTlsCause: typeof Bun === "undefined",
      receiveCapBytes: MILVUS_RECEIVE_CAP_BYTES,
      timeoutMs: 30_000,
    });
    expect(milvusErrorConnection(build(), 30_000).tls).toBeUndefined();
  });
});

describe("E22: the seed stage of 3.12, after resolution, before any socket", () => {
  /** The manifest's own warnings, read rather than written here, so each text exists once. */
  const warnings = manifestJson.engines[0]?.connection.credentialWarnings ?? [];
  const PAIR = warnings.find((warning) => warning.kind === "pair") as
    | { user: string; password: string; message: string }
    | undefined;
  const NO_SECRET = warnings.find((warning) => warning.kind === "no-secret");

  test("a read-only seed with a declared pair, or with no password, is refused; anything else passes", () => {
    if (PAIR === undefined || NO_SECRET === undefined)
      throw new Error("the manifest states no pair or no-secret warning");
    const seed = { readOnly: true, seedId: "s1", host: "127.0.0.1" };
    const pair = refusal({ ...seed, user: PAIR.user, password: PAIR.password });
    expect(pair.message).toBe(
      `Credential warning: ${PAIR.message} This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.`,
    );
    // The sentence is exactly the manifest's warning and the refusal: the documented default's password is a word the
    // warning itself names (the product's name), so the exact text, not an absence, holds the value out.
    // The pair written as one token in the password box is the same pair (3.12's colon rule).
    expect(refusal({ ...seed, password: `${PAIR.user}:${PAIR.password}` }).message).toStartWith(
      `Credential warning: ${PAIR.message}`,
    );
    expect(refusal(seed).message).toStartWith(`Credential warning: ${NO_SECRET.message}`);
    expect(build({ ...seed, user: "reader", password: TEST_PASSWORD }).readOnly).toBe("seed");
    // Not a seed, or a seed that is not read-only: the dialog's warning is the only reader there.
    expect(build({ readOnly: true, host: "127.0.0.1" }).auth).toEqual({ kind: "none" });
    expect(build({ seedId: "s1", host: "127.0.0.1" }).auth).toEqual({ kind: "none" });
  });
});

describe("E6: the TLS material is refused in words before any channel (R42 M12)", () => {
  let material: MilvusTlsMaterial;
  beforeAll(() => {
    material = makeMilvusTlsMaterial();
  }, 60_000);
  afterAll(() => material.remove());

  const mtls = (cert: string, key: string, ca?: string) => ({
    host: "localhost",
    ssl: { mode: "verify-full", clientCert: cert, clientKey: key, ...(ca === undefined ? {} : { caCert: ca }) },
  });

  test("a good clientAuth certificate and its key pass, and so does one with no extended key usage", () => {
    expect(
      build(mtls(material.pem("client.crt"), material.pem("client.key"), material.pem("ca.crt"))).tls
        ?.clientCertificate,
    ).toBeDefined();
    expect(
      build(mtls(material.pem("client-noeku.crt"), material.pem("client-noeku.key"))).tls?.clientCertificate,
    ).toBeDefined();
  });

  test("a certificate from another CA passes the preflight: only the server can refuse it", () => {
    expect(build(mtls(material.pem("client-other-ca.crt"), material.pem("client-other-ca.key"))).tls).toBeDefined();
  });

  test("a certificate whose extended key usage lacks clientAuth is refused, naming that", () => {
    expect(refusal(mtls(material.pem("client-serverauth.crt"), material.pem("client-serverauth.key"))).message).toBe(
      "The client certificate is not issued for client authentication: its extended key usage lacks clientAuth, so Milvus would refuse it. Paste a certificate issued for client use under SSL / TLS.",
    );
  });

  test("an expired certificate is refused naming its validTo", () => {
    const x509 = new X509Certificate(material.pem("client.crt"));
    expect(clientCertificateRefusal(x509, Date.parse(x509.validTo) - 1000)).toBeUndefined();
    expect(clientCertificateRefusal(x509, Date.parse(x509.validTo) + 1000)).toBe(
      `The client certificate expired on ${x509.validTo}, so Milvus would refuse it: paste a current one under SSL / TLS.`,
    );
  });

  test("a key that does not match the certificate, a key that is not PEM and an encrypted key are refused", () => {
    expect(refusal(mtls(material.pem("client.crt"), material.pem("client-serverauth.key"))).message).toBe(
      "The Client Private Key under SSL / TLS is not the key of the Client Certificate: paste the private key issued with that certificate there.",
    );
    expect(refusal(mtls(material.pem("client.crt"), "not a key")).message).toBe(
      "The Client Private Key under SSL / TLS is not a PEM private key: paste the private key of the Client Certificate there.",
    );
    expect(refusal(mtls(material.pem("client.crt"), material.pem("client-encrypted.key"))).message).toBe(
      "The Client Private Key under SSL / TLS is encrypted, and SSL / TLS has no passphrase field: paste the key unencrypted there.",
    );
  });

  test("a client certificate that is not PEM is refused", () => {
    expect(refusal(mtls("not a certificate", material.pem("client.key"))).message).toBe(
      "The Client Certificate under SSL / TLS is not a PEM certificate: paste the certificate issued for this client there, and its key under Client Private Key.",
    );
  });

  test("a CA that is not PEM, that hides a BEGIN marker inside a line, or that is OpenSSL's trusted form, is refused", () => {
    expect(refusal({ ssl: { mode: "verify-full", caCert: "no certificate" } }).message).toBe(
      "The CA Certificate under SSL / TLS is not one or more PEM certificates: paste the certificate of the CA that issued Milvus's server certificate there.",
    );
    expect(refusal({ ssl: { mode: "verify-full", caCert: ` ${material.pem("ca.crt")}` } }).message).toContain(
      "has a -----BEGIN marker that does not start its line",
    );
    expect(
      refusal({
        ssl: {
          mode: "verify-full",
          caCert: "-----BEGIN TRUSTED CERTIFICATE-----\nx\n-----END TRUSTED CERTIFICATE-----\n",
        },
      }).message,
    ).toContain("holds a TRUSTED CERTIFICATE block");
    expect(
      build({ ssl: { mode: "verify-full", caCert: `${material.pem("ca.crt")}${material.pem("other-ca.crt")}` } }).tls
        ?.ca,
    ).toBeDefined();
  });

  test("the material is checked in every TLS mode, require included, and never with TLS off", () => {
    expect(
      refusal({
        ssl: {
          mode: "require",
          clientCert: material.pem("client-serverauth.crt"),
          clientKey: material.pem("client-serverauth.key"),
        },
      }).message,
    ).toContain("not issued for client authentication");
    expect(build({ ssl: { mode: "disable", caCert: "no certificate" } }).tls).toBeUndefined();
  });
});

function thrown(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("the dialog's password label, the refusals, the credential warning and the audited principal", () => {
  test("thrown refuses a callback that throws nothing", () => {
    expect(thrown(() => thrown(() => undefined))).toBe("expected a refusal");
  });

  test("the dialog labels the password field as a password or token", () => {
    const labels = manifestJson.engines[0]?.connection.dialog.labels ?? [];
    expect(labels.find((label) => label.field === "password")?.text).toBe("Password or token");
  });

  test("a password over plaintext to a remote host is refused, naming its three ways out", () => {
    const plaintext = thrown(() => build({ host: "milvus.example.com", password: crypto.randomUUID() }));
    for (const exit of ["SSL / TLS", "SSH tunnel", "clear the password"]) expect(plaintext).toContain(exit);
  });

  const principalOf = (password: string) => build({ host: "localhost", password }).principal;
  test("a user:password token is audited as its user, a token with no colon as the word token", () => {
    expect(principalOf(`reader:${crypto.randomUUID()}`)).toBe("reader");
    expect(principalOf(crypto.randomUUID())).toBe("token");
  });
});
