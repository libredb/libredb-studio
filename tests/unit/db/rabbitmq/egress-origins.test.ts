/**
 * RabbitMQ's own HTTP origin cases: its row of the shared test tests/unit/db/http/egress-policy-origins.test.ts, moved
 * here as a one-row `test.each` under each of its describe paths, so the printed titles are the same, with its inputs
 * and assertions kept, and the counting server, `OPTIONS` and `connected` copied. The rule over every HTTP origin
 * (`httpOrigin` in src/lib/db/http/endpoint.ts) and its node transport stays held in that file, on the other
 * providers' rows. RabbitMQ's switch ports or removes tests/unit/db/rabbitmq/ whole and names each title here in its
 * case table.
 *
 * RabbitMQ's management API builds its origin through `httpOrigin`, which checks an address literal against the
 * decision it is handed and reads no setting. The provider here is built directly with a decision the test hands it,
 * and connects to a local HTTP server on 127.0.0.1 that counts the connections it accepts and the requests it
 * receives. The variable is left unset, so a refusal shows the handed decision decided. It also builds its node
 * transport with the same decision (FND-2 slice 2b-4): handed a blocking decision and connected to `localhost`, a name
 * `httpOrigin` lets through, it is refused by the node transport's lookup before any connection; handed an allowing
 * decision while the variable is `true`, it reaches 127.0.0.1.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST, EGRESS_DECISION_MISSING } from "@/lib/db/http/egress-policy";
import { RabbitMQProvider } from "@/lib/db/providers/stream/rabbitmq/index";
import type { DatabaseProvider, EgressDecision } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { rabbitmqConnection } from "../../../helpers/rabbitmq-connection";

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

const BUILDS: readonly [string, Build][] = [
  [
    "RabbitMQ",
    // The default management transport, a real node transport: "no request" is the server's own count.
    (host, port, context) =>
      new RabbitMQProvider(rabbitmqConnection({ host, port, password: crypto.randomUUID() }), OPTIONS, context),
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
