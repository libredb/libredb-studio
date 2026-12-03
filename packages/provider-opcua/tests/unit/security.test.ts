/**
 * What is refused before a socket exists (#1677 O-S2, O-S3, O-S7, O-S8).
 *
 * EVERY ENDPOINT SHAPE BELOW WAS READ OFF A REAL SERVER on 2026-10-11/12, because the rule the issue
 * proposed does not survive the shapes that actually occur. It said to refuse "a username on a
 * server whose UserName token policy is itself None". Measured: on secured endpoints OPC PLC and
 * open62541 leave the token's policy NULL, which Part 4 7.41 says means the channel's policy, so
 * that rule would refuse a perfectly protected connection; and stock asyncua declares the token's
 * policy as None on its only endpoint, where the password really would cross in the clear.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readHostEndpoint } from "@libredb/provider-sdk/net";
import { OpcuaConfigError } from "../../src/errors";
import type { OpcuaEndpoint } from "../../src/client";
import {
  effectiveTokenPolicies,
  normaliseThumbprint,
  pinRefusal,
  plaintextIdentityRefusal,
  readEndpointUrl,
} from "../../src/security";

const NONE = "http://opcfoundation.org/UA/SecurityPolicy#None";
const B256 = "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256";

/** OPC PLC's None endpoint: the UserName token carries its own Basic256Sha256 (policyId "5"). */
const PLC_NONE: OpcuaEndpoint = {
  advertisedUrl: "opc.tcp://9b9677b09793:50000/",
  securityMode: "None",
  securityPolicyUri: NONE,
  userIdentityTokens: [
    { tokenType: "Anonymous", securityPolicyUri: NONE },
    { tokenType: "UserName", securityPolicyUri: B256 },
  ],
};

/** OPC PLC's SignAndEncrypt endpoint: the token's policy is null, meaning the channel's. */
const PLC_SECURED: OpcuaEndpoint = {
  advertisedUrl: "opc.tcp://9b9677b09793:50000/",
  securityMode: "SignAndEncrypt",
  securityPolicyUri: B256,
  userIdentityTokens: [{ tokenType: "UserName", securityPolicyUri: null }],
};

/** Stock asyncua, with no certificate: the UserName token's policy is None. */
const ASYNCUA_STOCK: OpcuaEndpoint = {
  advertisedUrl: "opc.tcp://127.0.0.1:4840/freeopcua/server/",
  securityMode: "None",
  securityPolicyUri: NONE,
  userIdentityTokens: [
    { tokenType: "Anonymous", securityPolicyUri: NONE },
    { tokenType: "UserName", securityPolicyUri: NONE },
  ],
};

describe("the effective identity-token policy (Part 4 7.41)", () => {
  test("a token's own policy is used where it has one", () => {
    expect(effectiveTokenPolicies(PLC_NONE, "username")).toEqual([B256]);
  });

  test("a null token policy means the endpoint's, which is what secured endpoints publish", () => {
    expect(effectiveTokenPolicies(PLC_SECURED, "username")).toEqual([B256]);
  });

  test("an explicit None really is None, which stock asyncua publishes", () => {
    expect(effectiveTokenPolicies(ASYNCUA_STOCK, "username")).toEqual([NONE]);
  });

  test("an anonymous identity has no token policy to read", () => {
    expect(effectiveTokenPolicies(PLC_NONE, "anonymous")).toEqual([]);
  });
});

describe("a credential that would cross the network unprotected (O-S3)", () => {
  const remote = "plc.ornek.net";

  test("stock asyncua over None to a remote host is refused, and the sentence names the remedy", () => {
    const refusal = plaintextIdentityRefusal({
      host: remote,
      tunnelled: false,
      mode: "None",
      kind: "username",
      effectivePolicies: effectiveTokenPolicies(ASYNCUA_STOCK, "username"),
    });
    expect(refusal).toBeDefined();
    expect(refusal).toMatch(/Sign and Encrypt|SSH tunnel/);
    // O-S8: no credential in the sentence.
    expect(refusal).not.toMatch(/password is|username is/i);
  });

  /**
   * The case the issue's rule would have got wrong. OPC PLC over None protects the password with
   * the token's own policy: captured on the wire, 2,428 bytes written, the plaintext absent, the
   * token's encryptionAlgorithm rsa-oaep and the encrypted password 256 bytes.
   */
  test("OPC PLC over None is allowed, because the token encrypts the password itself", () => {
    expect(
      plaintextIdentityRefusal({
        host: remote,
        tunnelled: false,
        mode: "None",
        kind: "username",
        effectivePolicies: effectiveTokenPolicies(PLC_NONE, "username"),
      }),
    ).toBeUndefined();
  });

  test("a null token policy on a secured endpoint is allowed, not refused", () => {
    expect(
      plaintextIdentityRefusal({
        host: remote,
        tunnelled: false,
        mode: "SignAndEncrypt",
        kind: "username",
        effectivePolicies: effectiveTokenPolicies(PLC_SECURED, "username"),
      }),
    ).toBeUndefined();
  });

  /**
   * THE MIDDLE ROW OF A THREE-VALUED DECISION, which had no test at all: the suite covered None
   * (refuse) and SignAndEncrypt (allow) and never `Sign`. Found as a surviving mutation - making
   * `channelProtects` accept `"Sign"` as well passed all 341 tests - and this is the decision that
   * governs whether a password crosses the wire readable, so it is the last line that should be
   * invisible to a test.
   *
   * Sign is a SIGNATURE AND NOT AN ENVELOPE: Part 4 6.1.2 signs the message and leaves the body in
   * the clear, so a UserName token with policy None under Sign puts the password on the wire for
   * anyone watching. It is refused as None is, in a sentence that names Sign.
   */
  test("Sign is not encryption: a password under it is refused as plainly as under None", () => {
    const refusal = plaintextIdentityRefusal({
      host: remote,
      tunnelled: false,
      mode: "Sign",
      kind: "username",
      effectivePolicies: [NONE],
    });
    expect(refusal).toBeDefined();
    expect(refusal).toMatch(/Sign and Encrypt|SSH tunnel/);
    // And the control, which is what makes the line above about the MODE: the same Sign channel
    // with a token policy of its own encrypts the password, so it is allowed.
    expect(
      plaintextIdentityRefusal({
        host: remote,
        tunnelled: false,
        mode: "Sign",
        kind: "username",
        effectivePolicies: effectiveTokenPolicies(PLC_NONE, "username"),
      }),
    ).toBeUndefined();
  });

  /**
   * The library picks one UserName token of an endpoint by its own ranking, which is not the order the server lists them
   * in, so the rule reads every UserName token and refuses where any of them leaves the password unencrypted.
   */
  test("every UserName token a server lists is read, not only the first", () => {
    const BASIC256 = "http://opcfoundation.org/UA/SecurityPolicy#Basic256";
    const signed = (policies: readonly string[]): OpcuaEndpoint => ({
      advertisedUrl: "opc.tcp://9b9677b09793:50000/",
      securityMode: "Sign",
      securityPolicyUri: B256,
      userIdentityTokens: policies.map((policy) => ({ tokenType: "UserName", securityPolicyUri: policy })),
    });
    const refusalFor = (endpoint: OpcuaEndpoint) =>
      plaintextIdentityRefusal({
        host: remote,
        tunnelled: false,
        mode: "Sign",
        kind: "username",
        effectivePolicies: effectiveTokenPolicies(endpoint, "username"),
      });
    expect(refusalFor(signed([BASIC256, NONE]))).toBeDefined();
    expect(refusalFor(signed([NONE, BASIC256]))).toBeDefined();
    expect(refusalFor(signed([B256]))).toBeUndefined();
    expect(effectiveTokenPolicies(signed([BASIC256, NONE]), "username")).toEqual([BASIC256, NONE]);
  });

  test("the refusal names the security mode the connection uses", () => {
    const refusalIn = (mode: "None" | "Sign") =>
      plaintextIdentityRefusal({
        host: remote,
        tunnelled: false,
        mode,
        kind: "username",
        effectivePolicies: [NONE],
      }) ?? "";
    const signed = refusalIn("Sign");
    const unsecured = refusalIn("None");
    expect(signed).toContain("the security mode is Sign, which signs the exchange and does not encrypt it");
    expect(signed).not.toContain("the security mode is None");
    expect(unsecured).toContain("the security mode is None");
    expect(unsecured).not.toContain("the security mode is Sign");
    for (const sentence of [signed, unsecured]) {
      expect(sentence).toContain("a UserName token the server lists declares no policy that encrypts the password");
      expect(sentence).toMatch(/Sign and Encrypt/);
      expect(sentence).toMatch(/SSH tunnel/);
    }
  });

  test("this machine, a tunnel, and no credential are each exempt", () => {
    const base = {
      mode: "None",
      kind: "username",
      effectivePolicies: [NONE],
    } as const;
    expect(
      plaintextIdentityRefusal({
        ...base,
        host: "127.0.0.1",
        tunnelled: false,
      }),
    ).toBeUndefined();
    expect(
      plaintextIdentityRefusal({
        ...base,
        host: "localhost",
        tunnelled: false,
      }),
    ).toBeUndefined();
    expect(plaintextIdentityRefusal({ ...base, host: remote, tunnelled: true })).toBeUndefined();
    expect(
      plaintextIdentityRefusal({
        host: remote,
        tunnelled: false,
        mode: "None",
        kind: "anonymous",
        effectivePolicies: [],
      }),
    ).toBeUndefined();
  });
});

describe("the endpoint URL is what the reader typed (O-S7)", () => {
  test("host, port and path are read from it", () => {
    expect(readEndpointUrl("opc.tcp://plc.ornek.net:4841/UA/Server")).toEqual({
      host: "plc.ornek.net",
      port: 4841,
      path: "/UA/Server",
    });
  });

  test("an absent port is the IANA one", () => {
    expect(readEndpointUrl("opc.tcp://plc.ornek.net/").port).toBe(4840);
  });

  test("another scheme is refused by name, because this version has no other transport", () => {
    for (const url of ["http://plc/", "opc.https://plc/", "ws://plc/"]) {
      expect(() => readEndpointUrl(url)).toThrow(OpcuaConfigError);
    }
  });

  /** A credential in the URL would be written into a saved connection's address, and a refusal never repeats it. */
  test("a credential in the URL is refused, and the refusal quotes nothing of it", () => {
    const secret = randomUUID();
    let thrown: unknown;
    try {
      readEndpointUrl(`opc.tcp://user:${secret}@plc:4840/`);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(OpcuaConfigError);
    expect((thrown as Error).message).toMatch(/expected an endpoint URL/);
    expect((thrown as Error).message).not.toContain(secret);
  });

  test("an empty, unparseable or portless-but-broken URL each name what was wrong", () => {
    expect(() => readEndpointUrl("")).toThrow(/needs an endpoint URL/);
    expect(() => readEndpointUrl(undefined)).toThrow(/needs an endpoint URL/);
    expect(() => readEndpointUrl(null)).toThrow(/needs an endpoint URL/);
    expect(() => readEndpointUrl("not a url")).toThrow(/expected an endpoint URL/);
    expect(() => readEndpointUrl("opc.tcp://plc:0/")).toThrow(/Invalid port/);
  });

  /**
   * ONE READER WITH CORE. Studio's open check, the SSH tunnel's far end and its local rewrite read the endpoint URL in
   * `host` with the SDK's `readHostEndpoint` over the manifest's `connection.hostEndpoint` schemes, so the package reads
   * it with the same reader: a text core admits is read to the same host, port and path, and a text core refuses is
   * refused here with the same sentence. Each row runs through both, with the schemes the manifest states.
   */
  test("the endpoint reader is the SDK's host endpoint reader over the manifest's schemes: it reads and refuses each text as core's open check does, quoting nothing of it", () => {
    const schemes = [{ scheme: "opc.tcp", defaultPort: 4840 }];
    const secret = randomUUID();
    const admitted = [
      "opc.tcp://plc.ornek.net:4841/UA/Server",
      "opc.tcp://plc.ornek.net/",
      "opc.tcp://plc.ornek.net:4841",
      "OPC.TCP://PLC.Example.NET",
      "opc.tcp://[::1]:4841/",
    ];
    const refused = [
      " opc.tcp://plc.ornek.net/",
      "opc.tcp://plc.ornek.net/ ",
      "\u0009opc.tcp://plc.ornek.net/",
      "http://plc.ornek.net/",
      `opc.tcp://u:${secret}@plc.ornek.net/`,
      "opc.tcp://plc.ornek.net/?x=1",
      "opc.tcp://plc.ornek.net/#f",
      "opc.tcp://127.1/",
      "opc.tcp://b%C3%BCcher.example/",
      "opc.tcp://b\u00fccher.example/",
      "opc.tcp://plc.ornek.net:0/",
      "opc.tcp://plc.ornek.net:65536/",
    ];
    const answer = (read: () => unknown): Record<string, unknown> => {
      try {
        return { read: read() };
      } catch (error) {
        return { refused: (error as Error).message, own: error instanceof OpcuaConfigError };
      }
    };
    for (const text of admitted) {
      const sdk = readHostEndpoint(text, schemes, (message) => new Error(message));
      expect({ text, answer: answer(() => readEndpointUrl(text)) }).toEqual({
        text,
        answer: { read: { host: sdk.host, port: sdk.port, path: sdk.path } },
      });
    }
    for (const text of refused) {
      const sdk = answer(() => readHostEndpoint(text, schemes, (message) => new OpcuaConfigError(message)));
      const own = answer(() => readEndpointUrl(text));
      expect({ text, own }).toEqual({ text, own: sdk });
      const message = (own as { refused: string }).refused;
      expect({ text, own: (own as { own: boolean }).own }).toEqual({ text, own: true });
      expect(message).not.toContain(secret);
      expect(message).not.toContain("ornek");
      expect(message).not.toContain("cher");
      expect(message).not.toContain("127.1");
    }
  });
});

describe("the server certificate pin (O-S2)", () => {
  /** SHA-256 over the DER, 64 lowercase hex: measured on the running fixture with `sha256sum`. */
  const PLC = "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a";

  test("an operator's paste is read however their tool printed it", () => {
    expect(normaliseThumbprint(PLC.toUpperCase().replace(/(..)(?=.)/g, "$1:"))).toBe(PLC);
    expect(normaliseThumbprint(` ${PLC.replace(/(.{8})(?=.)/g, "$1 ")} `)).toBe(PLC);
  });

  test("the pinned server is allowed", () => {
    expect(pinRefusal(PLC, PLC)).toBeUndefined();
    expect(pinRefusal(undefined, PLC)).toBeUndefined();
  });

  /** The case O-S2 exists for: the server was recreated with a new certificate. */
  test("a different certificate is refused, and the refusal names both thumbprints", () => {
    const other = "0".repeat(64);
    const refusal = pinRefusal(PLC, other);
    expect(refusal).toContain(PLC);
    expect(refusal).toContain(other);
    expect(refusal).toMatch(/Nothing was sent/);
  });

  /** In None mode checkCertificate is never called at all, so a pin cannot be checked there. */
  test("no certificate presented is refused, and the sentence says why None cannot be pinned", () => {
    expect(pinRefusal(PLC, undefined)).toMatch(/None security mode/);
  });

  test("a pin that is not a SHA-256 thumbprint is refused as a mistake in the pin", () => {
    expect(pinRefusal("deadbeef", PLC)).toMatch(/64 hexadecimal/);
    // A SHA-1 thumbprint is the near miss an operator's older tool prints, and it is refused by length.
    expect(pinRefusal("4a25cd3ba6a2ddef16c8c88d33973cdabea3d8b2", PLC)).toMatch(/64 hexadecimal/);
  });
});
