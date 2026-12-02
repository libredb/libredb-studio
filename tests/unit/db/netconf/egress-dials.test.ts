/**
 * NETCONF's own socket dial cases: the shared socket dial test of tests/unit/db/http/ held only its rows once Modbus's
 * and RabbitMQ's moved into their own files, so it moved here whole, its titles, describe paths, inputs and assertions
 * kept, so each printed title is the same (FND-2 slice 2b-2, docs/SECURITY.md row 0.6).
 * The rule over every socket dial (`socketEgress` in src/lib/db/http/egress-policy.ts) stays held by
 * tests/unit/db/http/socket-egress.test.ts, by tests/unit/db/http/egress-policy.test.ts (the refusal without a
 * decision) and by tests/security/package-egress-dial.test.ts. NETCONF's switch ports or removes tests/unit/db/netconf/
 * whole and names each title here in its case table.
 *
 * NETCONF opens its own socket through the shared rule, which decides by the decision it is handed and reads no
 * setting. The provider here is built directly, as a test or a live script builds it outside Studio's factory, with a
 * decision the test hands it, and dials a TCP listener on 127.0.0.1 that counts and closes every connection (and holds
 * the same port on ::1, the same step on Linux, macOS and Windows). Where the variable is written, it is written to the
 * opposite of the decision handed, so a dial that read it would fail the case.
 *
 * The agent read of an agent-mode handle dials through the same rule with the same decision, by a path of its own in
 * NETCONF (a fresh session per read). That read is driven here too, and the last case pins what the rule refuses
 * whatever decision is handed (a link-local literal).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  BLOCKED_HOST,
  EGRESS_DECISION_MISSING,
  EGRESS_REFUSAL_SENTENCES,
  LINK_LOCAL_HOST,
} from "@/lib/db/http/egress-policy";
import { NETCONF_AGENT_FAILURE_SENTENCES } from "@/lib/db/providers/network/netconf/agent-read";
import { type DeviceReader, NetconfProvider } from "@/lib/db/providers/network/netconf/index";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import type { DatabaseConnection, DatabaseProvider, EgressDecision, ReadOnlyStatementBudget } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

/**
 * A TCP listener on 127.0.0.1 that counts and closes every connection, and says when a given number have arrived.
 *
 * It also holds the same port on ::1, with a twin counting into the same record, so a dial to "localhost" reaches it
 * whichever family the name resolves to first.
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

/** The build context a case hands: a decision, or none at all. */
type Context = { readonly egress?: EgressDecision };

/** A provider built directly with `context`, and the operation of it that dials. */
interface Built {
  readonly provider: DatabaseProvider;
  readonly dial: () => Promise<unknown>;
}

type Build = (host: string, port: number, context: Context) => Built;

function connection(type: DatabaseConnection["type"], host: string, port: number): DatabaseConnection {
  return { id: `socket-dial-${type}`, name: `socket dial ${type}`, type, host, port, createdAt: new Date() };
}

const BUILDS: readonly [string, Build][] = [
  [
    "NETCONF",
    (host, port, context) => {
      // A pin readPin accepts: SHA256 and the unpadded base64 of 32 bytes, generated per run.
      const pin = `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
      const config = {
        ...connection("netconf", host, port),
        user: "reader",
        password: crypto.randomUUID(),
        hostKeyFingerprint: pin,
      };
      const provider = new NetconfProvider(config, {}, context);
      return { provider, dial: () => provider.connect() };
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

/** The agent read-only profile, under which a handle answers `queryReadOnly`. */
const AGENT = { readOnly: true, sendsStatements: true } as const;

/** The device layer `connect()` opens on a NETCONF handle; the agent read never uses it, so it reads nothing. */
const NETCONF_READER: DeviceReader = {
  facts: { datastores: ["running"], modules: ["ex-if"], nmda: false, capabilities: [], sessionId: "1" },
  topLevelNodes: async () => [],
  children: async () => [],
  rows: async () => ({ fields: [], rows: [], rowCount: 0, executionTime: 0 }),
  moduleText: async () => "module ex-if { }",
  sourceXml: async () => "<data/>",
  close: async () => {},
};

/** A NETCONF connection with its host key pin, a field NETCONF's declaration declares for itself. */
function netconfConfig(host: string, port: number): DatabaseConnection & { readonly hostKeyFingerprint: string } {
  // A pin readPin accepts: SHA256 and the unpadded base64 of 32 bytes, generated per run.
  const pin = `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
  return {
    ...connection("netconf", host, port),
    user: "reader",
    password: crypto.randomUUID(),
    hostKeyFingerprint: pin,
  };
}

const budget = (): ReadOnlyStatementBudget => ({
  statementTimeoutMs: 10_000,
  maxResultRows: 100,
  maxResultBytes: 1_000_000,
  readAllowance: new RunReadAllowance(10_000),
});

/**
 * An agent-mode handle whose agent read dials a socket of its own, and that read.
 * `connects` is whether the read needs `connect()` first, as NETCONF's does.
 */
interface AgentHandle {
  readonly provider: DatabaseProvider;
  readonly connects: boolean;
  readonly read: () => Promise<unknown>;
}

type AgentBuild = (port: number, context: Context) => AgentHandle;

/**
 * Each agent read with the handle that builds it. `connect()` makes no connection to the listener before the read:
 * NETCONF's device layer is the seam above.
 */
const AGENT_READS: readonly [string, AgentBuild][] = [
  [
    "NETCONF",
    (port, context) => {
      const provider = new NetconfProvider(
        netconfConfig("127.0.0.1", port),
        {},
        { ...AGENT, ...context },
        async () => NETCONF_READER,
      );
      const read = '{"datastore": "running", "path": "ex-if:interfaces"}';
      return { provider, connects: true, read: () => provider.queryReadOnly(read, budget()) };
    },
  ],
];

/** Connects the handle where its read needs it, runs the read, and disconnects; resolves to the read's error or null. */
async function agentRead(handle: AgentHandle): Promise<unknown> {
  if (handle.connects) await handle.provider.connect();
  const outcome = await handle.read().then(
    () => null,
    (error: unknown) => error,
  );
  await handle.provider.disconnect();
  return outcome;
}

describe("an agent read dials by the egress decision its handle was built with (FND-2 slice 2b-2)", () => {
  test.each(AGENT_READS)(
    "%s's agent read handed an allowing decision reaches a local listener while DB_HTTP_BLOCK_PRIVATE_HOSTS is true",
    async (_name, build) => {
      setEgressFlag("true");
      const listener = await countingListener();
      const handle = build(listener.port, { egress: ALLOWS_PRIVATE_HOSTS });
      const outcome = await agentRead(handle);
      // The engine's own outcome against a listener that closes the read's connection at once, never a refusal of
      // the destination and never the settings sentence an agent read words a refused destination with.
      const message = outcome instanceof Error ? outcome.message : "";
      expect(EGRESS_REFUSAL_SENTENCES.has(message)).toBe(false);
      expect(message).not.toBe(EGRESS_DECISION_MISSING);
      expect(message).not.toBe(NETCONF_AGENT_FAILURE_SENTENCES.settings);
      await listener.arrivals(1);
      expect(listener.accepted()).toBe(1);
    },
  );

  test.each(AGENT_READS)(
    "%s's agent read on a handle built without an egress decision is refused by name before any socket opens",
    async (_name, build) => {
      setEgressFlag(undefined);
      const listener = await countingListener();
      const failure = await agentRead(build(listener.port, {}));
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(EGRESS_DECISION_MISSING);
      expect(listener.accepted()).toBe(0);
    },
  );

  test.each(AGENT_READS)(
    "%s's agent read handed a blocking decision opens no socket while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset",
    async (_name, build) => {
      setEgressFlag(undefined);
      const listener = await countingListener();
      const failure = await agentRead(build(listener.port, { egress: BLOCKS_PRIVATE_HOSTS }));
      expect(failure).toBeInstanceOf(Error);
      expect(listener.accepted()).toBe(0);
    },
  );
});

describe("where a socket dial may connect, whatever the decision allows or blocks", () => {
  test("NETCONF refuses a link-local literal under an allowing decision, before any socket opens", async () => {
    setEgressFlag(undefined);
    const provider = new NetconfProvider(netconfConfig("169.254.169.254", 830), {}, { egress: ALLOWS_PRIVATE_HOSTS });
    const failure = await dialled({ provider, dial: () => provider.connect() });
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(LINK_LOCAL_HOST);
  });
});
