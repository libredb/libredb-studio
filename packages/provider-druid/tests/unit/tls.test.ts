/**
 * TLS on the request, stated rather than defaulted: the legacy provider dialled with the runtime's `fetch`, which
 * verified every HTTPS server against the runtime's trust store and checked its certificate against the host it
 * dialled, or through an SSH tunnel against the far end. The package states the same verification to the SDK's request
 * (`rejectUnauthorized` true) and the identity the open resolved: the connection's host, or through an SSH tunnel the
 * far end, never the local forward the socket dials. These cases hold both against a real TLS listener on 127.0.0.1,
 * as ClickHouse's package test of the same name does.
 *
 * One title comes from Studio's tests/unit/db/druid/http-transport.test.ts at the parent of the move (0ebdf19d0), where
 * a replaced `fetch` threw the legacy tunnel certificate error; here a real certificate refuses the far end.
 *
 * The material is made at run time by openssl (tests/helpers/tls-material.ts): an authority that signed a server
 * certificate for `DNS:localhost, IP:127.0.0.1, IP:::1`. This process does not trust that authority, so its dial is
 * refused; a Bun child started with `NODE_EXTRA_CA_CERTS` naming it, which the runtime reads only when it starts, trusts
 * it, so there the name check alone decides (tests/helpers/tls-child.ts). The child is this same Bun binary, on every
 * platform the suite runs on.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapDruidError } from "../../src/errors";
import { openHttpTransport } from "../../src/http-transport";
import { DRUID_TRANSPORT_FAILURE, DruidTransportError } from "../../src/transport";
import { LOOPBACK_LOOKUP } from "../helpers/http-server";
import type { TlsCase, TlsOutcome } from "../helpers/tls-child";
import { makeTlsMaterial } from "../helpers/tls-material";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-child.ts");
const SELECT_ONE = '[["EXPR$0"],["LONG"],["INTEGER"],[1]]';

let listener: Server;
let port = 0;
let caDir = "";
let trusted: Record<string, TlsOutcome> = {};

beforeAll(async () => {
  const material = makeTlsMaterial();
  listener = createServer({ cert: material.server.cert, key: material.server.key }, (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(SELECT_ONE);
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  port = (listener.address() as AddressInfo).port;
  caDir = mkdtempSync(join(tmpdir(), "druid-ca-"));
  const caFile = join(caDir, "ca.pem");
  writeFileSync(caFile, material.ca);
  const cases: TlsCase[] = [
    { name: "a name the certificate carries", port, identity: "localhost", tunnelled: false },
    // Through a tunnel the socket dials the local forward, 127.0.0.1, which the certificate also names: the identity
    // is the far end's name, and only it decides.
    { name: "a tunnel's far end the certificate does not carry", port, identity: "db.far.test", tunnelled: true },
    { name: "a host dialled directly the certificate does not carry", port, identity: "db.far.test", tunnelled: false },
  ];
  const child = Bun.spawn([process.execPath, CHILD, JSON.stringify(cases)], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the TLS child failed with exit ${exitCode}: ${stderr}`);
  trusted = JSON.parse(stdout.trim().split("\n").at(-1) as string) as Record<string, TlsOutcome>;
}, 60_000);

afterAll(async () => {
  listener.closeAllConnections();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  rmSync(caDir, { recursive: true, force: true });
});

describe("TLS on Druid's request", () => {
  test("a server whose certificate the runtime does not trust is refused as a TLS failure, never read", async () => {
    const transport = openHttpTransport(
      { host: "127.0.0.1", port, secure: true, identity: "localhost", tunnelled: false },
      LOOPBACK_LOOKUP,
    );
    try {
      const error = await transport.query("SELECT 1", { signal: AbortSignal.timeout(10_000) }).then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(DruidTransportError);
      expect((error as DruidTransportError).failure).toBe("tls");
      expect((mapDruidError(error) as { kind: unknown }).kind).toBe("connection");
    } finally {
      await transport.close();
    }
  });

  test("a server whose certificate the runtime trusts is admitted under the name it carries", () => {
    expect(trusted["a name the certificate carries"]).toEqual({ ok: true });
  });

  // Through an SSH tunnel the certificate name check fails with a sentence naming the far end.
  test("a certificate that does not name the tunnel's far end is a TLS failure that keeps its sentence", () => {
    const refused = trusted["a tunnel's far end the certificate does not carry"];

    expect(refused).toMatchObject({ ok: false, failure: "tls", category: DRUID_TRANSPORT_FAILURE });
    // The legacy provider's sentence (TunnelCertificateNameError): the local forward is gone once the call ends, so
    // the refusal names the host the certificate was checked against.
    expect(refused?.ok === false && refused.message).toBe(
      "Druid request failed: the server's certificate does not name db.far.test, the host the SSH tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID)",
    );
  });

  test("dialled directly, a certificate that does not carry the host is refused naming the address dialled", () => {
    const refused = trusted["a host dialled directly the certificate does not carry"];

    expect(refused).toMatchObject({ ok: false, failure: "tls" });
    expect(refused?.ok === false && refused.message).toBe(
      `Druid request failed: TLS connection to 127.0.0.1:${port} failed (ERR_TLS_CERT_ALTNAME_INVALID)`,
    );
  });
});
