/**
 * The S3 connection's options and every open-time refusal, each asserted with its exact sentence and in its order,
 * read from what Studio's host hands an open: the connection's fields (`ctx.connection`), its TLS settings
 * (`ctx.tls`), the tunnel's far end (`ctx.tunnelFarEnd`), the seed it came from (`ctx.seedId`), its read-only modes
 * (`ctx.policy`) and its statement timeout (`ctx.statementTimeoutMs`). The builder takes no transport, so nothing can
 * be sent here; a refusal never names the value it refuses.
 *
 * The key pair is read from the connection's own `user` and `password` and nowhere else: the agent's dedicated pair
 * arrives in the same two fields, written there by Studio's host, so the builder reads no other source of a key.
 */
import { describe, expect, test } from "bun:test";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  buildS3ConnectionOptions,
  S3_ACCESS_KEY_ID_PATTERN,
  S3_BUCKET_PATTERN,
  S3_CONNECTION_SENTENCES as S,
  S3_REGION_PATTERN,
  type S3ConnectionInput,
  type S3ConnectionOptions,
  s3EndpointText,
} from "../../src/connection-options";
import * as constants from "../../src/constants";
import {
  S3_ACCESS_KEY_ID_MAX_CHARS,
  S3_ACCESS_KEY_ID_MIN_CHARS,
  S3_DEFAULT_PORT,
  S3_DEFAULT_REGION,
} from "../../src/constants";
import { DatabaseConfigError } from "../../src/kinds";
import { secretForms } from "../../src/server-text";
import { s3Connection, testKeys } from "../helpers/connection";

const KEYS = testKeys();
/** What an open hands besides the connection's fields: no tunnel, no TLS, no seed, writable, a 30-second timeout. */
const CONTEXT = { refuseWrites: false, executionReadOnly: false, statementTimeoutMs: 30_000 } as const;
const FAR_END = { tunnelFarEnd: { host: "s3.internal", port: 9000 } };
const TUNNEL = { host: "127.0.0.1", port: 41000 };
const REMOTE = { host: "s3.example.com" };
/** A CA certificate's text as the SSL panel holds it; the builder hands it on unread. */
const CA = `ca-${crypto.randomUUID()}`;

type Overrides = Record<string, unknown>;
type Context = Partial<Omit<S3ConnectionInput, "connection">>;

function build(overrides: Overrides = {}, context: Context = {}): S3ConnectionOptions {
  return buildS3ConnectionOptions({ ...CONTEXT, ...context, connection: s3Connection(overrides) });
}

/** The refusal of `overrides`, which must be the package's DatabaseConfigError and must name none of its values. */
function refusal(overrides: Overrides, context: Context = {}): string {
  let caught: unknown;
  try {
    build(overrides, context);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DatabaseConfigError);
  const error = caught as DatabaseConfigError;
  expect(error.kind).toBe("config");
  for (const value of Object.values(overrides)) {
    if (typeof value === "string" && value.trim().length > 3) expect(error.message).not.toContain(value.trim());
  }
  return error.message;
}

describe("what a connection builds", () => {
  test("a signed connection to this machine, with every default", () => {
    const options = build();
    expect(options).toEqual({
      origin: { scheme: "http", host: "localhost", port: 9000 },
      endpoint: { scheme: "http", host: "localhost", port: 9000 },
      tunnelled: false,
      tls: null,
      region: "us-east-1",
      credentials: { accessKeyId: KEYS.accessKeyId, secretAccessKey: KEYS.secretAccessKey },
      allowInsecureAuth: false,
      callTimeoutMs: 30_000,
      surfaceTimeoutMs: 10_000,
      maxSockets: 4,
      secretForms: secretForms([KEYS.secretAccessKey, KEYS.accessKeyId]),
    });
    expect(s3EndpointText(options)).toBe("http://localhost:9000");
  });

  test("a blank pair sends unsigned requests and has no secret forms", () => {
    const options = build({ user: "", password: "" });
    expect(options.credentials).toBeNull();
    expect(options.secretForms).toEqual([]);
  });

  test("Bucket and Region are read; a short query timeout caps the surface deadline", () => {
    const options = build({ database: "sales", region: "garage-probe" }, { statementTimeoutMs: 2_000 });
    expect(options).toMatchObject({
      pinnedBucket: "sales",
      region: "garage-probe",
      callTimeoutMs: 2_000,
      surfaceTimeoutMs: 2_000,
    });
  });

  test("an open handed no statement timeout keeps none, and the surface deadline is its own bound", () => {
    const options = build({}, { statementTimeoutMs: undefined });
    expect(options.callTimeoutMs).toBeUndefined();
    expect(options.surfaceTimeoutMs).toBe(10_000);
  });

  test("an IPv6 endpoint is kept without brackets and written with them", () => {
    const options = build({ host: "::1" });
    expect(options.endpoint.host).toBe("::1");
    expect(s3EndpointText(options)).toBe("http://[::1]:9000");
  });

  test("under a tunnel the local forward is dialled; TLS identity, the plaintext rule and sentences use the far end", () => {
    const options = build(TUNNEL, { ...FAR_END, tls: { mode: "verify-full", caCert: CA } });
    expect(options.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 41000 });
    expect(options.endpoint).toEqual({ scheme: "https", host: "s3.internal", port: 9000 });
    expect(options.tunnelled).toBe(true);
    expect(options.tls?.identity).toBe("s3.internal");
    expect(options.tls?.ca).toEqual(Buffer.from(CA, "utf8"));
    expect(s3EndpointText(options)).toBe("https://s3.internal:9000");
    expect(build(TUNNEL, FAR_END).tunnelled).toBe(true);
  });

  test("read-only sources: the connection's own flag, a seed's, then the execution profile's", () => {
    expect(build({}, { refuseWrites: true }).readOnly).toBe("connection");
    expect(build({}, { refuseWrites: true, seedId: "seed-1" }).readOnly).toBe("seed");
    expect(build({}, { executionReadOnly: true }).readOnly).toBe("execution-profile");
    expect(build({}, { refuseWrites: false }).readOnly).toBeUndefined();
  });

  test("a field the provider does not read is not refused", () => {
    expect(build({ apiKeyId: 42 }).region).toBe("us-east-1");
  });

  test("the key pair is the connection's own user and password, and nothing in the environment is read", () => {
    const saved = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY };
    process.env.AWS_ACCESS_KEY_ID = `AKID${crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`;
    process.env.AWS_SECRET_ACCESS_KEY = crypto.randomUUID();
    try {
      expect(build().credentials).toEqual({ accessKeyId: KEYS.accessKeyId, secretAccessKey: KEYS.secretAccessKey });
      expect(build({ user: "", password: "" }).credentials).toBeNull();
    } finally {
      for (const [name, value] of [
        ["AWS_ACCESS_KEY_ID", saved.id],
        ["AWS_SECRET_ACCESS_KEY", saved.secret],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe("the refusals, in order", () => {
  test("row 1: a read field of the wrong type", () => {
    expect(refusal({ user: 5 })).toBe(S.wrongType("user", "a string"));
    expect(refusal({ password: 5 })).toBe("The connection's password must be a string; nothing was sent.");
    expect(refusal({ database: 1 })).toBe(S.wrongType("database", "a string"));
    expect(refusal({ region: true })).toBe(S.wrongType("region", "a string"));
    expect(refusal({ allowInsecureAuth: "yes" })).toBe(S.wrongType("allowInsecureAuth", "true or false"));
  });

  // Studio decides the tunnel before any package is opened and refuses one that is on and was not opened, so the far
  // end alone says a tunnel carries the connection.
  test("row 2 is core's: reads no sshTunnel, the far end alone says a tunnel was opened (FND-2 slice 5)", () => {
    for (const sshTunnel of [{ enabled: true }, { enabled: "yes" }, { enabled: false }, null, "on", []]) {
      expect(build({ sshTunnel }).origin).toEqual(build().origin);
    }
  });

  test("row 3: the shared host and port sentences, dialled and far end", () => {
    expect(refusal({ host: "bad host" })).toBe("Invalid host: expected a hostname, an IPv4 address or an IPv6 address");
    expect(refusal({ port: 70000 })).toBe("Invalid port: expected an integer from 1 to 65535");
    expect(refusal(TUNNEL, { tunnelFarEnd: { host: "bad host", port: 9000 } })).toBe(
      "Invalid host: expected a hostname, an IPv4 address or an IPv6 address",
    );
    expect(refusal(TUNNEL, { tunnelFarEnd: { host: "s3.internal", port: 0 } })).toBe(
      "Invalid port: expected an integer from 1 to 65535",
    );
  });

  test("row 5: half a key pair", () => {
    const sentence =
      "Access key ID and Secret access key go together: fill in both to sign requests, or clear both to send unsigned requests. Nothing was sent.";
    expect(refusal({ password: "" })).toBe(sentence);
    expect(refusal({ user: "" })).toBe(sentence);
  });

  test("row 6: an access key ID with a character the Credential parameter cannot carry", () => {
    const sentence =
      "Access key ID must be printable ASCII without spaces, commas, equals signs or slashes, because it is sent inside the signed Authorization header. Nothing was sent.";
    expect(refusal({ user: "AKID=1" })).toBe(sentence);
    expect(refusal({ user: "AKID,1" })).toBe(sentence);
    expect(refusal({ user: "AKID/1" })).toBe(sentence);
  });

  test("a pasted access key ID with a trailing space or newline", () => {
    expect(refusal({ user: `${KEYS.accessKeyId} ` })).toBe(S.accessKeyIdCharacters);
    expect(refusal({ user: `${KEYS.accessKeyId}\n` })).toBe(S.accessKeyIdCharacters);
  });

  test("row 6b: 3 to 512 characters", () => {
    const sentence =
      "Access key ID holds 3 to 512 characters, because S3 servers issue no shorter ID and it is sent inside the signed Authorization header. Nothing was sent.";
    expect(constants.S3_ACCESS_KEY_ID_MIN_CHARS).toBe(3);
    expect(constants.S3_ACCESS_KEY_ID_MAX_CHARS).toBe(512);
    expect(refusal({ user: "ab" })).toBe(sentence);
    expect(refusal({ user: "a".repeat(513) })).toBe(sentence);
    expect(build({ user: "abc" }).credentials?.accessKeyId).toBe("abc");
    expect(build({ user: "a".repeat(512) }).credentials?.accessKeyId).toHaveLength(512);
  });

  test("row 7: a secret with a lone surrogate", () => {
    expect(refusal({ password: "abc\uD800" })).toBe(
      "Secret access key holds a broken character, a lone UTF-16 surrogate, which cannot be used to sign; re-enter it. Nothing was sent.",
    );
  });

  test("row 8: a bucket outside the bucket rule, spaces included", () => {
    const sentence =
      "Bucket must be 1 to 255 letters, digits, dots, hyphens or underscores, starting and ending with a letter or digit. Nothing was sent.";
    expect(refusal({ database: "a b" })).toBe(sentence);
    expect(refusal({ database: ".." })).toBe(sentence);
    expect(refusal({ database: "   " })).toBe(sentence);
  });

  test("row 9: a region outside the region rule, spaces included", () => {
    const sentence =
      "Region must be 1 to 64 letters, digits, hyphens or underscores, such as us-east-1. Nothing was sent.";
    expect(refusal({ region: "us east" })).toBe(sentence);
    expect(refusal({ region: "   " })).toBe(sentence);
  });

  test("row 10: the SSL panel's own refusal, unchanged", () => {
    expect(refusal({}, { tls: { mode: "bogus" } as never })).toBe(
      "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full",
    );
  });

  test("row 11: plain HTTP to a host that is not this machine, signed or not", () => {
    const sentence =
      "This connection would reach a host that is not this machine over plain HTTP, where anyone on the path can read bucket and object names, listings and previews, and replay a signed request. Choose an SSL mode under SSL / TLS, connect through an SSH tunnel, or tick Connect without TLS. Nothing was sent.";
    expect(refusal(REMOTE)).toBe(sentence);
    expect(refusal({ ...REMOTE, user: "", password: "" })).toBe(sentence);
    expect(refusal(REMOTE, { tls: { mode: "disable" } })).toBe(sentence);
  });

  test("row 11 holds for loopback names, an IPv4-mapped loopback and a tunnel; the consent and TLS lift it", () => {
    for (const host of ["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(build({ host }).tls).toBeNull();
    expect(build(TUNNEL, FAR_END).tunnelled).toBe(true);
    expect(build({ ...REMOTE, allowInsecureAuth: true }).allowInsecureAuth).toBe(true);
    // The consent lifts row 11 only.
    expect(refusal({ ...REMOTE, allowInsecureAuth: true, region: "us east" })).toBe(S.region);
    expect(refusal({ ...REMOTE, allowInsecureAuth: true, password: "" })).toBe(S.keyPair);
    expect(build(REMOTE, { tls: { mode: "require" } }).origin.scheme).toBe("https");
  });

  test("row 13: a read-only seed with a credential the warnings refuse", () => {
    const [engine] = manifest.engines;
    const pairs = (engine?.connection.credentialWarnings ?? []).filter((warning) => warning.kind === "pair");
    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      const seeded = { user: pair.user, password: pair.password };
      expect(refusal(seeded, { refuseWrites: true, seedId: "seed-1" })).toBe(
        `Credential warning: ${pair.message} This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.`,
      );
      expect(build(seeded, { refuseWrites: true }).readOnly).toBe("connection");
      expect(build(seeded, { seedId: "seed-1" }).readOnly).toBeUndefined();
    }
    expect(build({}, { refuseWrites: true, seedId: "seed-1" }).readOnly).toBe("seed");
  });

  test("an earlier row wins over a later one", () => {
    expect(refusal({ user: 5, host: "bad host" })).toBe(S.wrongType("user", "a string"));
    expect(refusal({ host: "bad host", password: "" })).toBe(
      "Invalid host: expected a hostname, an IPv4 address or an IPv6 address",
    );
    expect(refusal({ password: "", database: "a b" })).toBe(S.keyPair);
    expect(refusal({ user: "a=b", database: "a b" })).toBe(S.accessKeyIdCharacters);
    expect(refusal({ database: "a b", region: "us east" })).toBe(S.bucket);
    expect(refusal({ region: "us east", ...REMOTE })).toBe(S.region);
  });
});

test("the patterns are the constants module's own objects", () => {
  expect(S3_ACCESS_KEY_ID_PATTERN).toBe(constants.S3_ACCESS_KEY_ID_PATTERN);
  expect(S3_BUCKET_PATTERN).toBe(constants.S3_BUCKET_PATTERN);
  expect(S3_REGION_PATTERN).toBe(constants.S3_REGION_PATTERN);
});

/** The sentence `buildS3ConnectionOptions` refuses an unsigned loopback connection with `overrides` with. */
function builderRefusal(overrides: Record<string, unknown>): string {
  try {
    buildS3ConnectionOptions({
      ...CONTEXT,
      connection: { host: "localhost", port: 9000, user: "", password: "", ...overrides },
    });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`expected the builder to refuse ${JSON.stringify(Object.keys(overrides))}`);
}

describe("the dialog, the access key ID bound, the region, the paste and the refused networks", () => {
  test("an access key ID too short and one too long get the same refusal", () => {
    const short = builderRefusal({ user: "a".repeat(S3_ACCESS_KEY_ID_MIN_CHARS - 1), password: crypto.randomUUID() });
    const long = builderRefusal({ user: "a".repeat(S3_ACCESS_KEY_ID_MAX_CHARS + 1), password: crypto.randomUUID() });
    expect(short).toBe(long);
  });

  test("the default region is us-east-1", () => {
    expect(S3_DEFAULT_REGION).toBe("us-east-1");
  });

  test("a connection with no port dials the S3 API's default port, 9000", () => {
    expect(S3_DEFAULT_PORT).toBe(9000);
    expect(build({ port: undefined, host: "127.0.0.1" }).origin).toEqual({
      scheme: "http",
      host: "127.0.0.1",
      port: S3_DEFAULT_PORT,
    });
  });
});
