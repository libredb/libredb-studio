/**
 * MTConnect's egress cases (FND-2 slices 2b-3a and 2b-4, docs/SECURITY.md row 0.6), moved out of the shared tests
 * tests/security/provider-egress-decision.test.ts and tests/unit/db/http/egress-policy-origins.test.ts: each formatted
 * row a one-row loop under its describe path, so its title prints as before, with its inputs and assertions kept, and
 * each file's counting server, connection and connect helpers copied (the factory's connection with MTConnect's TLS
 * shape alone). The rules over every guarded engine, the factory's handed decision and the origin and node transport
 * each provider builds by it, stay in those files over the engines that remain there.
 *
 * Both servers listen on loopback; the factory's server has a twin on ::1 at the same port, so a request to the name
 * localhost reaches it whichever family the name resolves to first on Linux, macOS or Windows. MTConnect's switch
 * ports or retires tests/unit/db/mtconnect/ whole and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { BLOCKED_HOST, EGRESS_DECISION_MISSING, LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { MTConnectProvider } from "@/lib/db/providers/industrial/mtconnect/index";
import type { DatabaseConnection, DatabaseProvider, EgressDecision } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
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

/** The origin cases' server (egress-policy-origins.test.ts): 127.0.0.1 alone, counting connections and requests. */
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

/**
 * The factory case's server (provider-egress-decision.test.ts): a local HTTP server on 127.0.0.1 that counts the
 * requests it receives, with a twin on ::1 at the same port counting into the same record, so a request to the name
 * localhost reaches it whichever family the name resolves to first.
 */
async function countingServerOnBothFamilies(): Promise<{
  port: number;
  hits: () => number;
  close: () => Promise<void>;
}> {
  let hits = 0;
  const handler = (_request: unknown, response: { end: (body: string) => void }) => {
    hits += 1;
    response.end("unexpected request");
  };
  const listen = (server: Server, port: number, host: string) =>
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.removeListener("error", reject);
        resolve((server.address() as AddressInfo).port);
      });
    });
  const close = (server: Server) =>
    new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });
  for (let attempt = 1; ; attempt += 1) {
    const v4 = createServer(handler);
    // oxlint-disable-next-line no-await-in-loop -- each attempt needs the previous one's port to be closed or kept
    const port = await listen(v4, 0, "127.0.0.1");
    const v6 = createServer(handler);
    // oxlint-disable-next-line no-await-in-loop -- the twin takes the port the line above was given
    const refused = await listen(v6, port, "::1").then(
      () => null,
      (error: NodeJS.ErrnoException) => error,
    );
    if (refused === null) {
      return { port, hits: () => hits, close: () => Promise.all([close(v4), close(v6)]).then(() => undefined) };
    }
    // oxlint-disable-next-line no-await-in-loop -- the next attempt starts after this port is released
    await close(v4);
    if (refused.code !== "EADDRINUSE" || attempt === 10) throw refused;
  }
}

/** Builds `type` at `host` through the factory and connects, resolving to the error connect() rejected with, or null. */
async function factoryConnect(type: DatabaseType, host: string, port: number): Promise<unknown> {
  const connection: DatabaseConnection = {
    id: `egress-n4-${type}`,
    name: `egress n4 ${type}`,
    type,
    host,
    port,
    // A short deadline, so a refusal that regressed fails inside the test's time budget instead of waiting out the
    // default one.
    queryTimeout: 1500,
    createdAt: new Date(),
    // MTConnect over TLS, so the engine has one connection shape.
    ssl: { mode: "verify-full" as const },
  };
  return createDatabaseProvider(connection)
    .then((provider) => provider.connect())
    .then(
      () => null,
      (error: unknown) => error,
    );
}

describe("what the provider docs of MTConnect, InfluxDB, InfluxDB 3 and Kubernetes say about egress (FND-2 slice 2b-3a)", () => {
  test.each(
    (["mtconnect"] as const).flatMap((type) => ["127.0.0.1", "localhost"].map((host) => [type, host] as const)),
  )(
    "%s built by createDatabaseProvider with DB_HTTP_BLOCK_PRIVATE_HOSTS true refuses %s before any request with the guard's sentence",
    async (type, host) => {
      setEgressFlag("true");
      const server = await countingServerOnBothFamilies();
      try {
        const failure = await factoryConnect(type, host, server.port);
        expect(failure).toBeInstanceOf(DatabaseConfigError);
        expect((failure as Error).message).toBe(BLOCKED_HOST);
        expect(server.hits()).toBe(0);
      } finally {
        await server.close();
      }
    },
  );

  // Unset, the link-local rule refuses with its own sentence; true, the blocking decision refuses first with the guard's.
  test.each(
    (["mtconnect"] as const).flatMap((type) =>
      ["169.254.169.254", "[fe80::1]", "[fd00:ec2::254]"].flatMap((host) => [
        [type, host, "unset", undefined, LINK_LOCAL_HOST] as const,
        [type, host, "true", "true", BLOCKED_HOST] as const,
      ]),
    ),
  )(
    "%s built by createDatabaseProvider never reaches the link-local literal %s with DB_HTTP_BLOCK_PRIVATE_HOSTS %s",
    async (type, host, _label, flag, sentence) => {
      setEgressFlag(flag);
      const failure = await factoryConnect(type, host, 6443);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(sentence);
    },
  );
});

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
  ["MTConnect", (host, port, context) => new MTConnectProvider(connection("mtconnect", host, port), OPTIONS, context)],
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
      // The engine's own error against a server that answers 500.
      expect((failure as Error | null)?.message).not.toBe(BLOCKED_HOST);
      expect(server.connections()).toBeGreaterThan(0);
    },
  );
});
