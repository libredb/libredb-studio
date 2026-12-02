/**
 * Modbus/TCP Security (mbaps) checks the device's certificate against the device Studio means: the connection's host
 * directly, the SSH tunnel's far end through a tunnel, never the tunnel's local forward. The provider reads its panel
 * through `nodeTlsMaterial`, whose identity is the name checked, so through a tunnel that identity is the far end.
 *
 * Every case opens a connection through the real `getOrCreateProvider`, the way Test Connection reaches it, against a
 * local listener that completes the TLS handshake from the first byte with a leaf of a run-time CA
 * (tests/helpers/tunnel-tls.ts). The SSH tunnel pool is stood in for the whole file: its local end is a listener on
 * 127.0.0.1 and its far end is the host the record names, `db.far.test`. The provider's open is a bare dial that it
 * closes as soon as the handshake is done and sends nothing, so "accepted" here means the open succeeded and
 * "refused" means it failed with the client's error, which names the host checked.
 *
 * The direct case dials `localhost`, so its listener binds the address the resolver answers first for it (127.0.0.1 or
 * ::1, which differs between Linux, macOS and Windows), the address the client's own connect reaches; the tunnel cases
 * bind 127.0.0.1, the same step on every platform.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { clearProviderCache, getOrCreateProvider } from "@/lib/db/factory";
import type { DatabaseConnection, SSLConfig } from "@/lib/types";
import {
  FAR_END_HOST,
  failedOpen,
  fakeTunnel,
  type TlsListener,
  type TunnelTlsCertificates,
  tlsListener,
  tunnelOn,
  tunnelTlsCertificates,
} from "../../../helpers/tunnel-tls";

const tunnel = fakeTunnel();
mock.module("@/lib/ssh/tunnel", () => tunnel.exports);

let certificates: TunnelTlsCertificates;
/** Bound where `localhost` resolves first, presenting a leaf that names only db.far.test. */
let directFar: TlsListener;
/** On 127.0.0.1, the tunnel's local end, presenting the impostor's leaf, which names only the local forward. */
let tunnelledLocal: TlsListener;
/** On 127.0.0.1, the tunnel's local end, presenting the far end's own leaf. */
let tunnelledFar: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  const { address } = await lookup("localhost");
  directFar = await tlsListener({ leaf: certificates.far, preamble: "none", host: address });
  tunnelledLocal = await tlsListener({ leaf: certificates.local, preamble: "none" });
  tunnelledFar = await tlsListener({ leaf: certificates.far, preamble: "none" });
});

afterAll(async () => {
  await clearProviderCache();
  await Promise.all([directFar, tunnelledLocal, tunnelledFar].map((listener) => listener.close()));
});

/** A Modbus record with no register map, whose open is the bare dial. */
function modbusRecord(fields: Partial<DatabaseConnection>): DatabaseConnection {
  return {
    id: `tunnel-tls-${randomUUID()}`,
    name: "tunnel tls",
    type: "modbus",
    host: "localhost",
    port: 802,
    createdAt: new Date(),
    ...fields,
  };
}

function verifying(mode: SSLConfig["mode"]): SSLConfig {
  return { mode, caCert: certificates.ca };
}

describe("Modbus TLS identity, directly", () => {
  test("modbus: directly, verify-full still checks the host it dials", async () => {
    const before = directFar.accepted();
    const error = await failedOpen(modbusRecord({ port: directFar.port, ssl: verifying("verify-full") }));
    expect(directFar.accepted() - before).toBe(1);
    expect(error.message).toContain("Host: localhost.");
  });
});

describe("Modbus TLS identity, through an SSH tunnel", () => {
  test("modbus: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    tunnel.forwardTo(tunnelledLocal.port);
    const before = tunnelledLocal.accepted();
    const error = await failedOpen(
      modbusRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
    );
    expect(tunnelledLocal.accepted() - before).toBe(1);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 802 });
    expect(error.message).toContain(`Host: ${FAR_END_HOST}.`);
  });

  test("modbus: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    tunnel.forwardTo(tunnelledFar.port);
    const before = tunnelledFar.accepted();
    await getOrCreateProvider(
      modbusRecord({ host: FAR_END_HOST, sshTunnel: tunnelOn(), ssl: verifying("verify-full") }),
    );
    expect(tunnelledFar.accepted() - before).toBe(1);
    expect(tunnel.dials.at(-1)).toEqual({ host: FAR_END_HOST, port: 802 });
  });
});
