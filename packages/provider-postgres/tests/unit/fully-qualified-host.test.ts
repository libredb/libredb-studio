/**
 * A Kubernetes-discovered PostgreSQL connection names its server by a fully qualified name with a trailing dot (Studio's
 * src/lib/seed/kubernetes-discovery-contract.ts writes `<service>.<namespace>.svc.<cluster domain>.`), so the pod's DNS
 * search path never applies.
 *
 * The three cases of Studio's tests/unit/db/postgres-fully-qualified-host.test.ts (at 704cd08d5), their titles kept,
 * over the package's own pool configuration (`postgresPoolConfig`): Studio's discovery and its golden fixture are
 * Studio's, so the discovered connection is stated here as that fixture's first database lists it, a `require` TLS
 * mode on `orders-rw.team-a.svc.cluster.local.`. A session opens with that configuration through the real `pg` driver,
 * against a local server that answers the TLS request and the startup message the way PostgreSQL does, reached as
 * `localhost.`: the socket dials through an egress service whose lookup is the platform resolver (`dns.lookup`), so
 * the trailing dot goes through the resolver, the TLS server name and, in a verifying mode, the certificate check, and
 * the session still opens.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import { TLSSocket } from "node:tls";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import { Pool, type PoolConfig } from "pg";
import { egressLookup, postgresPoolConfig, readEndpoint } from "../../src/connection";
import { type TunnelTlsCertificates, tunnelTlsCertificates } from "../helpers/tls-material";

/** A name the resolver takes as written, as it takes a discovered host; the local leaf names localhost. */
const LOCALHOST_FQDN = "localhost.";
/** The host Studio's discovery writes for the golden fixture's first database. */
const DISCOVERED_HOST = "orders-rw.team-a.svc.cluster.local.";
/** The request code of PostgreSQL's SSLRequest message. */
const SSL_REQUEST_CODE = 80877103;
/** AuthenticationOk, then ReadyForQuery with the idle status. */
const AUTHENTICATED_AND_READY = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]);

let tls: TunnelTlsCertificates;
let server: Server | null = null;
/** Every server-side socket, destroyed after each test: `close()` waits for open ones. */
let accepted: Socket[] = [];
/** Every host the egress service was asked to look up. */
let asked: string[] = [];

beforeAll(() => {
  tls = tunnelTlsCertificates();
});

afterEach(async () => {
  for (const socket of accepted) socket.destroy();
  accepted = [];
  asked = [];
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

/** The pool configuration of the discovered connection, at `host` and `port`, under `mode` and its authority. */
function poolConfigOf(host: string, port: number, mode: TlsSettings): PoolConfig {
  const connection = { host, port, user: "orders", password: randomUUID(), database: "orders" };
  const endpoint = readEndpoint(connection);
  // An egress service whose lookup is the platform resolver, every host it is asked for recorded.
  const service = {
    lookup(name: string): LookupFunction {
      asked.push(name);
      return lookup as unknown as LookupFunction;
    },
  };
  return postgresPoolConfig({
    ctx: { tls: mode },
    endpoint,
    database: endpoint.database,
    lookupOf: (name) => egressLookup(service, name, {}),
  });
}

/**
 * A server that answers a client asking for TLS as PostgreSQL does: `S`, the TLS handshake, then AuthenticationOk and
 * ReadyForQuery for the startup message. `servername` is the name the client sent (SNI).
 */
async function listenLikePostgres() {
  const seen = { sslRequest: false, startup: false, servername: undefined as string | false | undefined };
  const listening = createServer((socket) => {
    accepted.push(socket);
    socket.once("data", (chunk) => {
      const bytes = Buffer.from(chunk);
      seen.sslRequest = bytes.length === 8 && bytes.readInt32BE(4) === SSL_REQUEST_CODE;
      socket.write("S");
      const secure = new TLSSocket(socket, { isServer: true, key: tls.local.key, cert: tls.local.cert });
      secure.on("secure", () => {
        seen.servername = (secure as TLSSocket & { servername?: string | false }).servername;
      });
      secure.once("data", () => {
        seen.startup = true;
        secure.write(AUTHENTICATED_AND_READY);
      });
      secure.on("error", () => socket.destroy());
    });
  });
  server = listening;
  await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
  const address = listening.address();
  return { port: typeof address === "object" && address !== null ? address.port : 0, seen };
}

/** Opens one session with `config` and closes the pool again. */
async function openSession(config: PoolConfig): Promise<void> {
  const pool = new Pool(config);
  try {
    const client = await pool.connect();
    client.release();
  } finally {
    await pool.end();
  }
}

describe("a Kubernetes-discovered connection's fully qualified host", () => {
  test("reaches pg as written, with TLS on and the certificate unchecked, as ssl mode require asks", () => {
    const config = poolConfigOf(DISCOVERED_HOST, 5432, { mode: "require" });
    expect(config.host).toBe(DISCOVERED_HOST);
    expect(config.ssl).toEqual({ rejectUnauthorized: false });
  });

  test("opens a TLS session with that configuration, naming the host as the TLS server name", async () => {
    const { port, seen } = await listenLikePostgres();
    await openSession(poolConfigOf(LOCALHOST_FQDN, port, { mode: "require" }));
    expect(seen).toMatchObject({ sslRequest: true, startup: true });
    expect(asked).toEqual([LOCALHOST_FQDN]);
    // With or without its trailing dot: a server that does not route on the name ignores it.
    expect(String(seen.servername).replace(/\.$/, "")).toBe("localhost");
  });

  test("passes a verifying mode's certificate check, which compares the name without its trailing dot", async () => {
    const { port, seen } = await listenLikePostgres();
    await openSession(poolConfigOf(LOCALHOST_FQDN, port, { mode: "verify-full", caCert: tls.ca }));
    expect(seen).toMatchObject({ sslRequest: true, startup: true });
  });
});
