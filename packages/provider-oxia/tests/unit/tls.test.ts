/**
 * The TLS the SSL mode yields, as the SDK's gRPC channel is handed it: Studio's rule for a mode, the name the server's
 * certificate is checked against, the fixed override of an IP identity, and a client pair given whole or not at all.
 * Each case reads what `buildOxiaConnectionOptions` answers from an open's context, which the bootstrap channel takes
 * as it is; a listed leader's channel takes the same material with its own host as the identity (grpc-client.test.ts).
 */
import { describe, expect, test } from "bun:test";
import { buildOxiaConnectionOptions } from "../../src/connection-options";
import { OXIA_IP_SERVER_NAME } from "../../src/constants";
import { DatabaseConfigError } from "../../src/errors";
import { oxiaInput } from "../helpers/connection";

const open = (tls: Record<string, unknown> | undefined, tunnelFarEnd?: { host: string; port: number }) =>
  buildOxiaConnectionOptions(
    oxiaInput({
      host: tunnelFarEnd === undefined ? "oxia.test" : "127.0.0.1",
      port: 41_001,
      ...(tls === undefined ? {} : { ssl: tls }),
      ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    }),
  );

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

  test("the certificate is checked against the far end under a tunnel, and an IP identity against oxia.invalid", () => {
    const tunnelled = open({ mode: "verify-full" }, { host: "oxia.internal", port: 6648 });
    // The local forward is dialled, and the far end is the identity, set as the TLS name override.
    expect(tunnelled.target).toBe("dns:127.0.0.1:41001");
    expect(tunnelled.tls).toMatchObject({ identity: "oxia.internal", serverNameOverride: "oxia.internal" });
    // An IP far end is checked against its IP SAN, under the fixed override Node 25 and Bun require.
    expect(open({ mode: "verify-full" }, { host: "10.0.0.5", port: 6648 }).tls).toMatchObject({
      identity: "10.0.0.5",
      identityIsIp: true,
      serverNameOverride: OXIA_IP_SERVER_NAME,
    });
    expect(OXIA_IP_SERVER_NAME).toBe("oxia.invalid");
    expect(open({ mode: "verify-full" }).tls?.identity).toBe("oxia.test");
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
