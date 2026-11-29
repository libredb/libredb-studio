/**
 * Sparkplug B's dial takes the egress decision its provider was built with (FND-2 slice 2b-2, docs/SECURITY.md row
 * 0.6): the shared rule, `socketEgress` in `src/lib/db/http/egress-policy.ts`, which decides by the decision it is
 * handed and reads no setting.
 *
 * The provider is built directly, as a test or a live script builds it outside Studio's factory, with a decision the
 * test hands it, and dials a TCP listener on 127.0.0.1 that counts every connection. Where the variable is written, it
 * is written to the opposite of the decision handed, so a dial that read it would fail the case.
 *
 * The agent read of an agent-mode handle dials a fresh session per read through the same rule with the same decision,
 * after the handshake `connect()` makes. The last cases pin what the rule refuses whatever decision is handed (a
 * link-local literal), and that a name is checked at the lookup the socket dials through.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  BLOCKED_HOST,
  EGRESS_DECISION_MISSING,
  EGRESS_REFUSAL_SENTENCES,
  LINK_LOCAL_HOST,
} from "@/lib/db/http/egress-policy";
import { SparkplugProvider } from "@/lib/db/providers/industrial/sparkplug/index";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import type { DatabaseConnection, EgressDecision, ReadOnlyStatementBudget } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

/** A 5.0 CONNACK that accepts: the broker's answer an agent-mode handle's `connect()` handshake waits for. */
const CONNACK = Buffer.from([0x20, 0x03, 0x00, 0x00, 0x00]);

/**
 * A TCP listener on 127.0.0.1 that counts every connection, and says when a given number have arrived.
 *
 * It also holds the same port on ::1, with a twin counting into the same record, so a dial to "localhost" reaches it
 * whichever family the name resolves to first: `listen`'s docblock in `tests/unit/db/rabbitmq/amqp/dial.test.ts` says
 * why a runner can resolve ::1 first. When `greetFirst` is set, the first connection is answered with a CONNACK once
 * its peer writes, and held open for the peer to close; every other connection is closed at once.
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

async function countingListener(greetFirst = false): Promise<CountingListener> {
  let count = 0;
  const waiting: { count: number; resolve: () => void }[] = [];
  const sockets = new Set<Socket>();
  const accept = (socket: Socket): void => {
    count += 1;
    sockets.add(socket);
    socket.on("error", () => undefined);
    if (greetFirst && count === 1) socket.once("data", () => socket.write(CONNACK));
    else socket.destroy();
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

/** The build context a case hands: a decision, or none at all, and the agent read-only profile where a case reads. */
type Context = { readonly egress?: EgressDecision; readonly readOnly?: true; readonly sendsStatements?: true };

function provider(host: string, port: number, context: Context): SparkplugProvider {
  const connection: DatabaseConnection = {
    id: "socket-dial-sparkplug",
    name: "socket dial sparkplug",
    type: "sparkplug",
    host,
    port,
    createdAt: new Date(),
  };
  return new SparkplugProvider(connection, {}, context);
}

/** Connects and disconnects, resolving to the connect's error, or null when it succeeded. */
async function dialled(built: SparkplugProvider): Promise<unknown> {
  const outcome = await built.connect().then(
    () => null,
    (error: unknown) => error,
  );
  await built.disconnect();
  return outcome;
}

describe("Sparkplug B dials by the egress decision it was built with (FND-2 slice 2b-2)", () => {
  test("handed a blocking decision, it refuses 127.0.0.1 before any socket opens while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset", async () => {
    setEgressFlag(undefined);
    const listener = await countingListener();
    const failure = await dialled(provider("127.0.0.1", listener.port, { egress: BLOCKS_PRIVATE_HOSTS }));
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(BLOCKED_HOST);
    expect(listener.accepted()).toBe(0);
  });

  test("handed an allowing decision, it reaches a local listener while DB_HTTP_BLOCK_PRIVATE_HOSTS is true", async () => {
    setEgressFlag("true");
    const listener = await countingListener();
    const outcome = await dialled(provider("127.0.0.1", listener.port, { egress: ALLOWS_PRIVATE_HOSTS }));
    // The engine's own outcome against a listener that closes at once, never an egress refusal.
    const message = outcome instanceof Error ? outcome.message : "";
    expect(EGRESS_REFUSAL_SENTENCES.has(message)).toBe(false);
    expect(message).not.toBe(EGRESS_DECISION_MISSING);
    await listener.arrivals(1);
    expect(listener.accepted()).toBeGreaterThan(0);
  });

  test("built without an egress decision, it is built, and refuses to dial by name before any socket opens", async () => {
    setEgressFlag(undefined);
    const listener = await countingListener();
    const built = provider("127.0.0.1", listener.port, {});
    expect(built.getCapabilities().defaultPort).not.toBeUndefined();
    const failure = await dialled(built);
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(EGRESS_DECISION_MISSING);
    expect(listener.accepted()).toBe(0);
  });
});

describe("Sparkplug B's agent read dials by the egress decision its handle was built with (FND-2 slice 2b-2)", () => {
  const budget = (): ReadOnlyStatementBudget => ({
    statementTimeoutMs: 10_000,
    maxResultRows: 100,
    maxResultBytes: 1_000_000,
    readAllowance: new RunReadAllowance(10_000),
  });

  // connect()'s handshake dials through the same rule first, so the cases above already hold the read's refusal.
  test("handed an allowing decision, the agent read reaches a local listener while DB_HTTP_BLOCK_PRIVATE_HOSTS is true", async () => {
    setEgressFlag("true");
    // The handshake of connect() is answered; the read's own connection is closed at once.
    const listener = await countingListener(true);
    const handle = provider("127.0.0.1", listener.port, {
      readOnly: true,
      sendsStatements: true,
      egress: ALLOWS_PRIVATE_HOSTS,
    });
    await handle.connect();
    const outcome = await handle.queryReadOnly('{"read": "window"}', budget()).then(
      () => null,
      (error: unknown) => error,
    );
    await handle.disconnect();
    // The engine's own outcome against a listener that closes the read's connection at once, never a refusal of the
    // destination.
    const message = outcome instanceof Error ? outcome.message : "";
    expect(EGRESS_REFUSAL_SENTENCES.has(message)).toBe(false);
    expect(message).not.toBe(EGRESS_DECISION_MISSING);
    await listener.arrivals(2);
    expect(listener.accepted()).toBe(2);
  });
});

describe("where Sparkplug B's dial may connect, whatever the decision allows or blocks", () => {
  test("it refuses a link-local literal under an allowing decision, before any socket opens", async () => {
    setEgressFlag(undefined);
    const failure = await dialled(provider("169.254.169.254", 1883, { egress: ALLOWS_PRIVATE_HOSTS }));
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(LINK_LOCAL_HOST);
  });

  test("handed a blocking decision, it refuses the name localhost at the lookup the socket dials through, so no socket reaches the listener", async () => {
    setEgressFlag(undefined);
    const listener = await countingListener();
    const failure = await dialled(provider("localhost", listener.port, { egress: BLOCKS_PRIVATE_HOSTS }));
    // Sparkplug B words a refusal at the lookup as a dial that never opened, so the count decides.
    expect(failure).toBeInstanceOf(Error);
    expect(listener.accepted()).toBe(0);
  });
});
