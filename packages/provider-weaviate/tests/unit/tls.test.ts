/**
 * The TLS the SSL mode yields, as the REST client's transport is handed it: Studio's rule for a mode, the name the
 * server's certificate is checked against, and a client pair given whole or not at all. Each case reads what
 * `buildWeaviateConnectionOptions` answers from an open's context, which the transport takes as it is.
 */
import { describe, expect, test } from "bun:test";
import { buildWeaviateConnectionOptions } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/errors";

const open = (tls: Record<string, unknown> | undefined, tunnelFarEnd?: { host: string; port: number }) =>
  buildWeaviateConnectionOptions({
    connection: { host: tunnelFarEnd === undefined ? "weaviate.test" : "127.0.0.1", port: 41_001 },
    ...(tls === undefined ? {} : { tls: tls as never }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    refuseWrites: false,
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
    expect(open({ mode: "disable" }).tls).toBeNull();
    expect(open(undefined).tls).toBeNull();
  });

  test("the certificate is checked against the far end under a tunnel", () => {
    const tunnelled = open({ mode: "verify-full" }, { host: "weaviate.internal", port: 8443 });
    // The local forward is dialled, and the far end is the identity.
    expect(tunnelled.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 41_001 });
    expect(tunnelled.tls?.identity).toBe("weaviate.internal");
    expect(open({ mode: "verify-full" }, { host: "[fd00::5]", port: 8443 }).tls?.identity).toBe("fd00::5");
    expect(open({ mode: "verify-full" }).tls?.identity).toBe("weaviate.test");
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
