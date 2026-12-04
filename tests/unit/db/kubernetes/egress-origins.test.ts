/**
 * Kubernetes' origin and node transport take the egress decision its provider was built with: Kubernetes' row of
 * `BUILDS`, moved out of the shared test tests/unit/db/http/egress-policy-origins.test.ts as a one-row table under the
 * same describe paths, with the file's four test bodies, its counting server and its `connection` and `connected`
 * helpers copied, so the printed titles, inputs and assertions are exact. The accepted connections are the count that
 * matters for Kubernetes: over TLS it opens a socket to a plain HTTP server and never sends a request. The rule over
 * every HTTP origin stays in that file on its other rows. Kubernetes' switch ports or removes tests/unit/db/kubernetes/
 * and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST, EGRESS_DECISION_MISSING } from "@/lib/db/http/egress-policy";
import { KubernetesProvider } from "@/lib/db/providers/platform/kubernetes/index";
import type { DatabaseConnection, DatabaseProvider, EgressDecision } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

/** A local HTTP server on 127.0.0.1 that counts the connections it accepts and the requests it receives. */
interface CountingServer {
  readonly port: number;
  connections(): number;
  hits(): number;
  close(): Promise<void>;
}

const servers: CountingServer[] = [];

afterEach(async () => {
  setEgressFlag(original);
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function countingServer(): Promise<CountingServer> {
  let connections = 0;
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.statusCode = 500;
    response.end("unexpected request");
  });
  server.on("connection", () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const counting: CountingServer = {
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    hits: () => hits,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
  servers.push(counting);
  return counting;
}

/** The build context a case hands: a decision, or none at all. */
type Context = { readonly egress?: EgressDecision };

type Build = (host: string, port: number, context: Context) => DatabaseProvider;

/**
 * A short deadline, so a case whose refusal regressed fails inside the test's time budget instead of waiting out the
 * default one.
 */
const OPTIONS = { queryTimeout: 1500 };

function connection(type: DatabaseConnection["type"], host: string, port: number): DatabaseConnection {
  return { id: `origin-${type}`, name: `origin ${type}`, type, host, port, createdAt: new Date() };
}

const BUILDS: readonly [string, Build][] = [
  [
    "Kubernetes",
    // Over TLS, so its own refusal of plain HTTP to a loopback host never comes first.
    (host, port, context) =>
      new KubernetesProvider(
        { ...connection("kubernetes", host, port), ssl: { mode: "verify-full" } },
        OPTIONS,
        {},
        context,
      ),
  ],
];

/** Runs `connect()` and disconnects, resolving to the error `connect()` rejected with, or null when it succeeded. */
async function connected(provider: DatabaseProvider): Promise<unknown> {
  const outcome = await provider.connect().then(
    () => null,
    (error: unknown) => error,
  );
  await provider.disconnect();
  return outcome;
}

describe("a provider builds its origin by the egress decision it was built with (FND-2 slices 2b-3a and 2b-3b)", () => {
  test.each(BUILDS)(
    "%s handed a blocking decision refuses 127.0.0.1 when connect() builds its origin, before any request, while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset",
    async (_name, build) => {
      setEgressFlag(undefined);
      const server = await countingServer();
      const failure = await connected(build("127.0.0.1", server.port, { egress: BLOCKS_PRIVATE_HOSTS }));
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(server.connections()).toBe(0);
      expect(server.hits()).toBe(0);
    },
  );

  test.each(BUILDS)(
    "%s built without an egress decision is built, and refuses to connect by name before any request",
    async (_name, build) => {
      setEgressFlag(undefined);
      const server = await countingServer();
      const provider = build("127.0.0.1", server.port, {});
      expect(provider.getCapabilities().defaultPort).not.toBeUndefined();
      const failure = await connected(provider);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(EGRESS_DECISION_MISSING);
      expect(server.connections()).toBe(0);
      expect(server.hits()).toBe(0);
    },
  );
});

describe("a provider builds its node transport by the egress decision it was built with (FND-2 slice 2b-4)", () => {
  test.each(BUILDS)(
    "%s handed a blocking decision refuses localhost at its node transport's lookup, before any connection, while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset",
    async (_name, build) => {
      setEgressFlag(undefined);
      const server = await countingServer();
      const failure = await connected(build("localhost", server.port, { egress: BLOCKS_PRIVATE_HOSTS }));
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(server.connections()).toBe(0);
    },
  );

  test.each(BUILDS)(
    "%s handed an allowing decision reaches 127.0.0.1 while DB_HTTP_BLOCK_PRIVATE_HOSTS is true",
    async (_name, build) => {
      setEgressFlag("true");
      const server = await countingServer();
      const failure = await connected(build("127.0.0.1", server.port, { egress: ALLOWS_PRIVATE_HOSTS }));
      // The engine's own error against a server that answers 500, or Kubernetes' TLS failure against a plain one.
      expect((failure as Error | null)?.message).not.toBe(BLOCKED_HOST);
      expect(server.connections()).toBeGreaterThan(0);
    },
  );
});
