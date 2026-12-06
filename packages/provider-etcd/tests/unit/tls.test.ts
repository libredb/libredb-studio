/**
 * The TLS the SSL mode yields, as the SDK's gRPC channel is handed it: Studio's rule for a mode, the name the server's
 * certificate is checked against, the fixed override of an IP identity, and a client pair given whole or not at all.
 * Each case reads what `buildEtcdConnectionOptions` answers from an open's context. Through an SSH tunnel Studio's host
 * hands the package the tunnel's local end as the connection's host and port and the far end as `ctx.tunnelFarEnd`:
 * the channel dials the local end, and the certificate must name the far end, never 127.0.0.1 (spec E5). The real
 * handshakes, under both runtimes, are tls-handshake.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { buildEtcdConnectionOptions } from "../../src/connection-options";
import { ETCD_IP_SERVER_NAME } from "../../src/constants";
import { DatabaseConfigError } from "../../src/kinds";
import { passThroughEgress } from "../helpers/egress";

const open = (tls: Record<string, unknown> | undefined, tunnelFarEnd?: { host: string; port: number }) =>
  buildEtcdConnectionOptions({
    connection: { host: tunnelFarEnd === undefined ? "etcd.test" : "127.0.0.1", port: 41_001 },
    ...(tls === undefined ? {} : { tls: tls as { mode: "verify-full" } }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    refuseWrites: false,
    executionReadOnly: false,
    socketEgress: passThroughEgress(),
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

  test("through a tunnel the local end is dialled and the certificate is checked against the far end, in every verifying mode", () => {
    for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
      const tunnelled = open({ mode }, { host: "etcd.internal", port: 2379 });
      expect(tunnelled.target).toBe("dns:127.0.0.1:41001");
      expect(tunnelled.endpoint).toEqual({ host: "etcd.internal", port: 2379 });
      expect(tunnelled.tls).toMatchObject({
        mode,
        verify: true,
        identity: "etcd.internal",
        identityIsIp: false,
        serverNameOverride: "etcd.internal",
      });
    }
  });

  test("an IP far end is checked against its IP under the fixed override, never against the local end", () => {
    expect(ETCD_IP_SERVER_NAME).toBe("etcd.invalid");
    for (const [farEnd, identity] of [
      ["10.0.0.5", "10.0.0.5"],
      ["[fd00::5]", "fd00::5"],
      ["fd00::5", "fd00::5"],
    ]) {
      expect(open({ mode: "verify-full" }, { host: farEnd, port: 2379 }).tls).toMatchObject({
        identity,
        identityIsIp: true,
        serverNameOverride: ETCD_IP_SERVER_NAME,
      });
    }
    // Without a tunnel the host is the identity, an IP one under the same override.
    expect(open({ mode: "verify-full" }).tls).toMatchObject({ identity: "etcd.test", serverNameOverride: "etcd.test" });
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
