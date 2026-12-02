/**
 * The TLS the SSL mode yields, as the SDK's gRPC channel is handed it: Studio's rule for a mode, the name the server's
 * certificate is checked against, the fixed override of an IP identity, and a client pair given whole or not at all.
 * Each case reads what `buildMilvusConnectionOptions` answers from an open's context, which the channel takes as it is.
 */
import { describe, expect, test } from "bun:test";
import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { buildMilvusConnectionOptions, MILVUS_IP_SERVER_NAME } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/errors";

const open = (tls: Record<string, unknown> | undefined, tunnelFarEnd?: { host: string; port: number }) =>
  buildMilvusConnectionOptions({
    connection: { host: tunnelFarEnd === undefined ? "milvus.test" : "127.0.0.1", port: 41_001 },
    ...(tls === undefined ? {} : { tls: tls as never }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    refuseWrites: false,
    executionReadOnly: false,
    socketEgress: { lookup: () => lookup as LookupFunction },
  });

describe("the TLS of an SSL mode", () => {
  test("require encrypts and verifies nothing, and every verify mode verifies", () => {
    expect(open({ mode: "require" }).tls).toMatchObject({ mode: "require", verify: false });
    for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
      expect(open({ mode }).tls).toMatchObject({ mode, verify: true });
    }
    // The setting's own `rejectUnauthorized` wins over the mode's default, as Studio's rule reads it.
    expect(open({ mode: "verify-full", rejectUnauthorized: false }).tls?.verify).toBe(false);
    expect(open({ mode: "disable" }).tls).toBeUndefined();
    expect(open(undefined).tls).toBeUndefined();
  });

  test("the certificate is checked against the far end under a tunnel, and an IP identity against milvus.invalid", () => {
    const tunnelled = open({ mode: "verify-full" }, { host: "milvus.internal", port: 19530 });
    // The local forward is dialled, and the far end is the identity, set as the TLS name override.
    expect(tunnelled.target).toBe("dns:127.0.0.1:41001");
    expect(tunnelled.tls).toMatchObject({ identity: "milvus.internal", serverNameOverride: "milvus.internal" });
    // An IP far end is checked against its IP SAN, under the fixed override Node 25 and Bun require.
    expect(open({ mode: "verify-full" }, { host: "10.0.0.5", port: 19530 }).tls).toMatchObject({
      identity: "10.0.0.5",
      identityIsIp: true,
      serverNameOverride: MILVUS_IP_SERVER_NAME,
    });
    expect(MILVUS_IP_SERVER_NAME).toBe("milvus.invalid");
    expect(open({ mode: "verify-full" }).tls?.identity).toBe("milvus.test");
  });

  test("half a client pair is refused before any channel", () => {
    const material = crypto.randomUUID();
    for (const half of [{ clientCert: material }, { clientKey: material }]) {
      let thrown: unknown;
      try {
        open({ mode: "verify-full", ...half });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseConfigError);
      expect((thrown as Error).message).toBe(
        "The Client Certificate and the Client Private Key under SSL / TLS go together: add the missing one, or clear both.",
      );
      expect((thrown as Error).message).not.toContain(material);
    }
  });
});
