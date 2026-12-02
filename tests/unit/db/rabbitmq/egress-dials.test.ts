/**
 * RabbitMQ's own socket dial cases: its rows of the shared test tests/unit/db/http/egress-policy-socket-dials.test.ts,
 * moved here each as a one-row `test.each` under its describe path, so the printed title is the same, with its inputs
 * and assertions kept, and the counting listener, `bind`, `closeServer`, `stubKey`, `connectedStub`, `dialled` and the
 * build types copied. The rule over every socket dial (`socketEgress` in src/lib/db/http/egress-policy.ts) stays held
 * in that file, on NETCONF's rows, by tests/unit/db/http/socket-egress.test.ts and by
 * tests/security/package-egress-dial.test.ts. RabbitMQ's switch ports or removes tests/unit/db/rabbitmq/ whole and
 * names each title here in its case table.
 *
 * Each provider here is built directly with a decision the test hands it, and dials a TCP listener on 127.0.0.1 that
 * counts and closes every connection. Where the variable is written, it is written to the opposite of the decision
 * handed, so a dial that read it would fail the case.
 *
 * RabbitMQ dials AMQP only for a stream read, so its operation is `connect()` over a recorded management API, then the
 * stream read.
 * Its management origin checks a literal host by the same handed decision inside `connect()`, so a blocking decision at
 * 127.0.0.1 is refused there; the row that dials the name localhost passes that origin and is the one that reaches the
 * AMQP dial.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST, EGRESS_DECISION_MISSING, EGRESS_REFUSAL_SENTENCES } from "@/lib/db/http/egress-policy";
import { RabbitMQProvider } from "@/lib/db/providers/stream/rabbitmq/index";
import { routeTarget } from "@/lib/db/providers/stream/rabbitmq/management/routes";
import type { DatabaseProvider, EgressDecision } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { type ManagementStub, createManagementStub } from "../../../helpers/rabbitmq-management-stub";
import { rabbitmqConnection } from "../../../helpers/rabbitmq-connection";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

/**
 * A TCP listener on 127.0.0.1 that counts and closes every connection, and says when a given number have arrived.
 *
 * It also holds the same port on ::1, with a twin counting into the same record, so a dial to "localhost" reaches it
 * whichever family the name resolves to first: `listen`'s docblock in `tests/unit/db/rabbitmq/amqp/dial.test.ts` says
 * why a runner can resolve ::1 first, and what another file's ::1 socket on the same port number would do to the dial.
 */
interface CountingListener {
  readonly port: number;
  accepted(): number;
  /** Resolves when the listener has accepted `count` connections. */
  arrivals(count: number): Promise<void>;
  close(): Promise<void>;
}

const listeners: CountingListener[] = [];

afterEach(async () => {
  setEgressFlag(original);
  await Promise.all(listeners.splice(0).map((listener) => listener.close()));
});

function bind(server: Server, port: number, host: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

const closeServer = (server: Server) =>
  new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

async function countingListener(): Promise<CountingListener> {
  let count = 0;
  const waiting: { count: number; resolve: () => void }[] = [];
  const sockets = new Set<Socket>();
  const accept = (socket: Socket): void => {
    count += 1;
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.destroy();
    for (const waiter of waiting.filter((entry) => entry.count <= count)) {
      waiting.splice(waiting.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  for (let attempt = 1; ; attempt += 1) {
    const server = createServer(accept);
    // oxlint-disable-next-line no-await-in-loop -- each attempt needs the previous one's port to be closed or kept
    const port = await bind(server, 0, "127.0.0.1");
    const twin = createServer(accept);
    // oxlint-disable-next-line no-await-in-loop -- the twin takes the port the line above was given
    const refused = await bind(twin, port, "::1").then(
      () => null,
      (error: NodeJS.ErrnoException) => error,
    );
    if (refused) {
      // oxlint-disable-next-line no-await-in-loop -- the next attempt starts after this port is released
      await closeServer(server);
      if (refused.code !== "EADDRINUSE" || attempt === 10) throw refused;
      continue;
    }
    const listener: CountingListener = {
      port,
      accepted: () => count,
      arrivals: (wanted) =>
        wanted <= count
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              waiting.push({ count: wanted, resolve });
            }),
      close: async () => {
        for (const socket of sockets) socket.destroy();
        await Promise.all([closeServer(server), closeServer(twin)]);
      },
    };
    listeners.push(listener);
    return listener;
  }
}

function stubKey(target: ReturnType<typeof routeTarget>): string {
  const query = [...(target.params ?? new URLSearchParams())]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  return query === "" ? `GET ${target.pathname}` : `GET ${target.pathname}?${query}`;
}

/** whoami and the version overview, which connect() reads, then the type check of `/` `orders` as a stream. */
function connectedStub(): ManagementStub {
  const stub = createManagementStub();
  stub.answer(stubKey(routeTarget("whoami", {}, "")), {
    status: 200,
    body: '{"name":"studio-reader","tags":["management"]}',
  });
  stub.answer(stubKey(routeTarget("overview-version", {}, "")), {
    status: 200,
    body: '{"rabbitmq_version":"4.3.6","product_name":"RabbitMQ"}',
  });
  stub.answer(stubKey(routeTarget("stream-type", { vhost: "/", name: "orders" }, "")), {
    status: 200,
    body: JSON.stringify({ type: "stream", online: ["rabbit@a"], members: ["rabbit@a"] }),
  });
  return stub;
}

/** The build context a case hands: a decision, or none at all. */
type Context = { readonly egress?: EgressDecision };

/** A provider built directly with `context`, and the operation of it that dials. */
interface Built {
  readonly provider: DatabaseProvider;
  readonly dial: () => Promise<unknown>;
}

type Build = (host: string, port: number, context: Context) => Built;

const BUILDS: readonly [string, Build][] = [
  [
    "RabbitMQ",
    (host, port, context) => {
      const config = rabbitmqConnection({ host, amqpPort: String(port), password: crypto.randomUUID() });
      const provider = new RabbitMQProvider(config, {}, context, { managementTransport: connectedStub().factory });
      const read = JSON.stringify({ vhost: "/", stream: "orders" });
      return { provider, dial: () => provider.connect().then(() => provider.query(read)) };
    },
  ],
];

/** Runs the dialling operation and disconnects, resolving to the operation's error, or null when it succeeded. */
async function dialled({ provider, dial }: Built): Promise<unknown> {
  const outcome = await dial().then(
    () => null,
    (error: unknown) => error,
  );
  await provider.disconnect();
  return outcome;
}

describe("a socket-dial provider dials by the egress decision it was built with (FND-2 slice 2b-2)", () => {
  test.each(BUILDS)(
    "%s handed a blocking decision refuses 127.0.0.1 before any socket opens while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset",
    async (_name, build) => {
      setEgressFlag(undefined);
      const listener = await countingListener();
      const failure = await dialled(build("127.0.0.1", listener.port, { egress: BLOCKS_PRIVATE_HOSTS }));
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(listener.accepted()).toBe(0);
    },
  );

  test.each(BUILDS)(
    "%s handed an allowing decision reaches a local listener while DB_HTTP_BLOCK_PRIVATE_HOSTS is true",
    async (_name, build) => {
      setEgressFlag("true");
      const listener = await countingListener();
      const outcome = await dialled(build("127.0.0.1", listener.port, { egress: ALLOWS_PRIVATE_HOSTS }));
      // The engine's own outcome against a listener that closes at once, never an egress refusal.
      const message = outcome instanceof Error ? outcome.message : "";
      expect(EGRESS_REFUSAL_SENTENCES.has(message)).toBe(false);
      expect(message).not.toBe(EGRESS_DECISION_MISSING);
      await listener.arrivals(1);
      expect(listener.accepted()).toBeGreaterThan(0);
    },
  );

  test.each(BUILDS)(
    "%s built without an egress decision is built, and refuses to dial by name before any socket opens",
    async (_name, build) => {
      setEgressFlag(undefined);
      const listener = await countingListener();
      const built = build("127.0.0.1", listener.port, {});
      expect(built.provider.getCapabilities().defaultPort).not.toBeUndefined();
      const failure = await dialled(built);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(EGRESS_DECISION_MISSING);
      expect(listener.accepted()).toBe(0);
    },
  );
});

describe("where a socket dial may connect, whatever the decision allows or blocks", () => {
  test.each([
    [
      "RabbitMQ",
      (port: number) => {
        const config = rabbitmqConnection({ host: "localhost", amqpPort: String(port), password: crypto.randomUUID() });
        const provider = new RabbitMQProvider(
          config,
          {},
          { egress: BLOCKS_PRIVATE_HOSTS },
          { managementTransport: connectedStub().factory },
        );
        const read = JSON.stringify({ vhost: "/", stream: "orders" });
        return { provider, dial: () => provider.connect().then(() => provider.query(read)) };
      },
      BLOCKED_HOST,
    ],
  ] as const)(
    "%s handed a blocking decision refuses the name localhost at the lookup the socket dials through, so no socket reaches the listener",
    async (_name, build, sentence) => {
      setEgressFlag(undefined);
      const listener = await countingListener();
      const failure = await dialled(build(listener.port));
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(sentence);
      expect(listener.accepted()).toBe(0);
    },
  );
});
