/**
 * TLS on Trino's transport, stated rather than defaulted: the legacy provider dialled with the runtime's `fetch`, which
 * verified every HTTPS coordinator against the runtime's trust store and checked its certificate against the host it
 * dialled, or through an SSH tunnel against the far end. The package states the same verification to the SDK's request
 * (`rejectUnauthorized` true) and the identity the open resolved: the connection's host, or through an SSH tunnel the
 * far end, never the local forward the socket dials. These cases hold both against a real TLS listener on 127.0.0.1,
 * and with them the two legacy cases that needed a coordinator over TLS: the Basic credential, which this protocol
 * takes over TLS only, on the submission and on every follow-up.
 *
 * The material is made at run time by openssl (tests/helpers/tls-material.ts): an authority that signed a server
 * certificate for `DNS:localhost, IP:127.0.0.1, IP:::1`. This process does not trust that authority, so its dial is
 * refused; a Bun child started with `NODE_EXTRA_CA_CERTS` naming it, which the runtime reads only when it starts, trusts
 * it, so there the name check alone decides (tests/helpers/tls-child.ts). The child is this same Bun binary, on every
 * platform the suite runs on.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TrinoHttpTransport } from "../../src/http-transport";
import { TRINO_DIALECT, TrinoTransportError } from "../../src/transport";
import { loopbackEgress } from "../helpers/egress";
import type { TlsCase, TlsOutcome } from "../helpers/tls-child";
import { makeTlsMaterial } from "../helpers/tls-material";

const CHILD = join(import.meta.dir, "..", "helpers", "tls-child.ts");
const QUERY_ID = "20260819_231125_00001_chvb7";
const COLUMNS = '[{"name":"_col0","type":"integer"}]';

/** One request the listener answered. */
interface Received {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly user: string | undefined;
}

let listener: Server;
let port = 0;
let caDir = "";
let trusted: Record<string, TlsOutcome> = {};
const received: Received[] = [];
/** The password the credential case is built with, made up at run time. */
const secret = randomUUID();

beforeAll(async () => {
  const material = makeTlsMaterial();
  // A coordinator in two pages: the submission answers a next link on this origin, and the link answers the row.
  listener = createServer({ cert: material.server.cert, key: material.server.key }, (request, response) => {
    received.push({
      method: request.method ?? "",
      path: request.url ?? "",
      authorization: request.headers.authorization,
      user: request.headers["x-trino-user"] as string | undefined,
    });
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        request.method === "POST"
          ? `{"id":"${QUERY_ID}","nextUri":"https://127.0.0.1:${port}/v1/statement/executing/${QUERY_ID}/y1/1"}`
          : `{"id":"${QUERY_ID}","columns":${COLUMNS},"data":[[1]]}`,
      );
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  port = (listener.address() as AddressInfo).port;
  caDir = mkdtempSync(join(tmpdir(), "trino-ca-"));
  const caFile = join(caDir, "ca.pem");
  writeFileSync(caFile, material.ca);
  const cases: TlsCase[] = [
    { name: "a name the certificate carries", port, identity: "localhost", tunnelled: false },
    { name: "a credential over TLS", port, identity: "localhost", tunnelled: false, user: "analyst", password: secret },
    // Through a tunnel the socket dials the local forward, 127.0.0.1, which the certificate also names: the identity
    // is the far end's name, and only it decides.
    { name: "a tunnel's far end the certificate does not carry", port, identity: "db.example.test", tunnelled: true },
    {
      name: "a host dialled directly the certificate does not carry",
      port,
      identity: "db.example.test",
      tunnelled: false,
    },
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

describe("TLS on Trino's transport", () => {
  test("a server whose certificate the runtime does not trust is refused as a TLS failure, never read", async () => {
    const before = received.length;
    const transport = new TrinoHttpTransport(
      TRINO_DIALECT,
      { host: "127.0.0.1", port, secure: true, identity: "localhost", tunnelled: false },
      (host) => loopbackEgress().lookup(host),
    );
    try {
      const error = await transport.query("SELECT 1", { signal: AbortSignal.timeout(10_000) }).then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(TrinoTransportError);
      expect((error as TrinoTransportError).category).toBe("unreachable");
      expect((error as Error).message).toStartWith(
        `Trino could not be reached: TLS connection to 127.0.0.1:${port} failed (`,
      );
      expect(received.length).toBe(before);
    } finally {
      await transport.close();
    }
  });

  test("a server whose certificate the runtime trusts is admitted under the name it carries", () => {
    expect(trusted["a name the certificate carries"]).toEqual({ ok: true, rows: [{ _col0: 1 }] });
  });

  // Measured fact 4 of src/http-transport.ts: the coordinator takes a password over TLS only.
  test("sends Basic credentials over TLS, with the username the statement runs as", () => {
    const expected = `Basic ${Buffer.from(`analyst:${secret}`).toString("base64")}`;
    const submission = received.find((one) => one.method === "POST" && one.authorization !== undefined);

    expect(trusted["a credential over TLS"]).toEqual({ ok: true, rows: [{ _col0: 1 }] });
    expect(submission?.authorization).toBe(expected);
    expect(submission?.user).toBe("analyst");
  });

  // The "first POST only" rule is about the X-<Product>-* family; a coordinator
  // behind TLS authenticates each request on its own.
  test("sends the credential on every follow-up", () => {
    const expected = `Basic ${Buffer.from(`analyst:${secret}`).toString("base64")}`;
    const credentialed = received.filter((one) => one.authorization !== undefined);

    expect(credentialed.map((one) => one.method)).toEqual(["POST", "GET"]);
    expect(credentialed.every((one) => one.authorization === expected)).toBe(true);
    // The follow-up carries the credential and not the protocol headers.
    expect(credentialed[1]?.user).toBeUndefined();
  });

  test("through a tunnel the name checked is the far end's, and the refusal names it, not the local forward", () => {
    const refused = trusted["a tunnel's far end the certificate does not carry"];

    expect(refused).toMatchObject({ ok: false, category: "unreachable" });
    // The legacy sentence (TunnelCertificateNameError): the local forward is gone once the call ends, so the refusal
    // names the host the certificate was checked against.
    expect(refused?.ok === false && refused.message).toBe(
      "Trino could not be reached: the server's certificate does not name db.example.test, the host the SSH tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID)",
    );
  });

  test("dialled directly, a certificate that does not carry the host is refused naming the address dialled", () => {
    const refused = trusted["a host dialled directly the certificate does not carry"];

    expect(refused).toMatchObject({ ok: false, category: "unreachable" });
    expect(refused?.ok === false && refused.message).toBe(
      `Trino could not be reached: TLS connection to 127.0.0.1:${port} failed (ERR_TLS_CERT_ALTNAME_INVALID)`,
    );
  });
});
