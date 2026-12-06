/**
 * The TLS an SSL mode yields, as the session's byte transport is handed it: Studio's rule for a mode, the name the
 * server's certificate is checked against, and a client pair given whole or not at all. Each case reads what
 * `buildS3ConnectionOptions` answers from an open's context, which the transport takes as it is.
 */
import { describe, expect, test } from "bun:test";
import { buildS3ConnectionOptions } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/kinds";

const open = (tls: Record<string, unknown> | undefined, tunnelFarEnd?: { host: string; port: number }) =>
  buildS3ConnectionOptions({
    connection: { host: tunnelFarEnd === undefined ? "s3.test" : "127.0.0.1", port: 41_001, user: "", password: "" },
    ...(tls === undefined ? {} : { tls: tls as never }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    refuseWrites: false,
    executionReadOnly: false,
  });

describe("the TLS of an SSL mode", () => {
  test("require encrypts and verifies nothing, and every verify mode verifies", () => {
    const required = open({ mode: "require" });
    expect(required.origin.scheme).toBe("https");
    expect(required.tls?.rejectUnauthorized).toBe(false);
    for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
      const verified = open({ mode });
      expect(verified.origin.scheme).toBe("https");
      expect(verified.tls?.rejectUnauthorized).toBe(true);
    }
    // The setting's own `rejectUnauthorized` wins over the mode's default, as Studio's rule reads it.
    expect(open({ mode: "verify-full", rejectUnauthorized: false }).tls?.rejectUnauthorized).toBe(false);
    expect(open({ mode: "require", rejectUnauthorized: true }).tls?.rejectUnauthorized).toBe(true);
    // disable is plaintext, which the loopback-free host here may reach only with the consent box.
    expect(() => open({ mode: "disable" })).toThrow(DatabaseConfigError);
  });

  test("the trust and a whole client pair are handed on as bytes, and an empty field is left out", () => {
    const [ca, cert, key] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const tls = open({ mode: "verify-ca", caCert: ca, clientCert: cert, clientKey: key }).tls;
    expect(tls).toEqual({
      rejectUnauthorized: true,
      ca: Buffer.from(ca, "utf8"),
      cert: Buffer.from(cert, "utf8"),
      key: Buffer.from(key, "utf8"),
      identity: "s3.test",
    });
    expect(open({ mode: "verify-ca", caCert: "", clientCert: "", clientKey: "" }).tls).toEqual({
      rejectUnauthorized: true,
      identity: "s3.test",
    });
  });

  test("the certificate is checked against the far end under a tunnel", () => {
    const tunnelled = open({ mode: "verify-full" }, { host: "s3.internal", port: 8443 });
    // The local forward is dialled, and the far end is the identity.
    expect(tunnelled.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 41_001 });
    expect(tunnelled.tls?.identity).toBe("s3.internal");
    expect(open({ mode: "verify-full" }, { host: "[fd00::5]", port: 8443 }).tls?.identity).toBe("fd00::5");
    expect(open({ mode: "verify-full" }).tls?.identity).toBe("s3.test");
  });

  test("half a client pair is refused before any request", () => {
    const material = crypto.randomUUID();
    for (const half of [{ clientCert: material }, { clientKey: material }]) {
      let thrown: unknown;
      try {
        open({ mode: "verify-full", ...half });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseConfigError);
      expect((thrown as Error).message).toBe("Invalid ssl.clientCert and ssl.clientKey: give both or neither");
      expect((thrown as Error).message).not.toContain(material);
    }
  });
});
