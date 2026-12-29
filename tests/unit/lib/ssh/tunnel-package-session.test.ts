import "../../../setup";
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "events";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";

/**
 * A provider package's session on the real tunnel pool (src/lib/ssh/tunnel.ts), opened by the real provider factory,
 * with `ssh2` and the loopback listener faked as `tunnel-pool-route.test.ts` fakes them: the package's forward is the
 * pool's, dialled once for every session of one connection, closed by an open that failed with no other caller on it,
 * and kept until the connection's removal. The concurrent connects of one legacy connection through one forward were
 * held in tunnel-factory-share.test.ts over PostgreSQL's legacy provider, which left that file with its move into its
 * provider package (#3177): no networked legacy engine is left free to stand in.
 *
 * The planted package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), granted the tunnel by its register row; its `open` records the context
 * it is handed. Every order is set by signals, never by a clock: the fake bastion answers only when a test tells it
 * to, and the factory's calls into the pool are announced as they happen. No platform behaviour is relied on, and
 * every secret is generated at run time.
 */

class MockDuplexStream extends EventEmitter {
  pipe() {
    return this;
  }
}

class MockSSHClient extends EventEmitter {
  ended = false;

  /** The bastion answers when the test calls `bastionAnswers`. */
  connect() {}

  forwardOut(
    _bindAddr: string,
    _bindPort: number,
    _host: string,
    _port: number,
    cb: (err: Error | null, stream: unknown) => void,
  ) {
    cb(null, new MockDuplexStream());
  }

  end() {
    this.ended = true;
    if (endFailure !== null) throw endFailure;
  }

  destroy() {
    return this;
  }
}

/** The error the next SSH client's `end` throws once it has ended, when a case sets one. */
let endFailure: Error | null = null;

/** Every SSH client the pool asked for, in order. */
const clients: MockSSHClient[] = [];

mock.module("ssh2", () => ({
  Client: class {
    constructor() {
      const client = new MockSSHClient();
      clients.push(client);
      return client;
    }
  },
}));

/** The bastion of the one dial a test made answers, so the pool opens the forward. */
function bastionAnswers() {
  expect(clients).toHaveLength(1);
  clients[0].emit("ready");
}

let nextLocalPort = 47001;

class MockServer extends EventEmitter {
  closed = false;
  readonly port = nextLocalPort++;

  listen(_port: number, _host: string, cb: () => void) {
    setTimeout(cb, 0);
  }

  address() {
    return { address: "127.0.0.1", family: "IPv4", port: this.port };
  }

  close() {
    this.closed = true;
  }
}

/** Every loopback listener the pool opened, in order. */
const servers: MockServer[] = [];

const realNet = { ...(await import("net")) } as Record<string, unknown>;
const createServer = () => {
  const server = new MockServer();
  servers.push(server);
  return server;
};
mock.module("net", () => ({ ...realNet, default: { ...(realNet.default as object), createServer }, createServer }));

/**
 * The real pool, with each call the factory makes for a forward announced once the pool has counted it (as the
 * dialler, a joiner of the dial under way, or a caller served the pooled forward).
 */
const realTunnel = await import("@/lib/ssh/tunnel");
// Taken before the mock below, which replaces the module's live binding of the same name.
const realCreateSSHTunnel = realTunnel.createSSHTunnel;
let asked = 0;
const askWaiters: { count: number; resolve: () => void }[] = [];
mock.module("@/lib/ssh/tunnel", () => ({
  ...realTunnel,
  createSSHTunnel: (...args: Parameters<typeof realCreateSSHTunnel>) => {
    const forward = realCreateSSHTunnel(...args);
    asked += 1;
    for (const waiter of askWaiters.filter((pending) => pending.count <= asked)) {
      askWaiters.splice(askWaiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    return forward;
  },
}));

/** Resolves once the factory has asked the pool for a forward `count` times in this test. */
function askedFor(count: number): Promise<void> {
  if (asked >= count) return Promise.resolve();
  return new Promise((resolve) => askWaiters.push({ count, resolve }));
}

const { clearProviderCache, getOrCreateEditorSession, getOrCreateMetadataSession, removeProvider, withOneShotTunnel } =
  await import("@/lib/db/factory");
const { logger } = await import("@/lib/logger");
const { withheldErrorMessage } = await import("@/lib/db/operations/provider-text");
const { forgetServerCatalog } = await import("@/lib/db/server-catalog");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { installHostCore } = await import("@/lib/provider-host/instance");
const { admitSessionPackages, setHooks } = await import("../../../helpers/package-session-fixture");
const { withHostEndpoint } = await import("../../../helpers/package-catalog");
const { removeScratch, scratchDirectory } = await import("../../../helpers/provider-artifacts");

/** A package granted the tunnel by its register row. */
const ENGINE = "acmepkgforward";
/** A package granted the tunnel by its register row, whose host is an endpoint URL of `acme.tcp`, default port 4840. */
const ENDPOINT_ENGINE = "acmepkgendpoint";

const providers = scratchDirectory("studio-tunnel-package-session-");
let engine: EngineRecord;
let endpointEngine: EngineRecord;
/** The contexts the package's opens were handed, and the error the next open fails with, when a case sets one. */
const contexts: OpenContext[] = [];
let failure: Error | null = null;

beforeAll(async () => {
  const engines = await admitSessionPackages(
    providers,
    [
      { name: "acme-pkg-forward", engine: ENGINE },
      { name: "acme-pkg-endpoint", engine: ENDPOINT_ENGINE, edit: withHostEndpoint() },
    ],
    { [ENGINE]: { sshTunnel: null }, [ENDPOINT_ENGINE]: { sshTunnel: null } },
  );
  engine = engines.get(ENGINE) as EngineRecord;
  endpointEngine = engines.get(ENDPOINT_ENGINE) as EngineRecord;
  installHostCore(createHostCore(), "test");
  for (const id of [ENGINE, ENDPOINT_ENGINE]) {
    setHooks(id, {
      open: (ctx: unknown) => {
        contexts.push(ctx as OpenContext);
        if (failure !== null) return Promise.reject(failure);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
      close: () => Promise.resolve(),
    });
  }
});
afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  removeScratch(providers);
});

let connectionId = "";

afterEach(async () => {
  await removeProvider(connectionId);
  clients.length = 0;
  servers.length = 0;
  contexts.length = 0;
  asked = 0;
  askWaiters.length = 0;
  failure = null;
  endFailure = null;
});

/** The connection under test, at `db.internal:5432` through `bastion.example.com`, with generated secrets. */
function record(): EngineConnection {
  return {
    id: connectionId,
    name: "package forward",
    type: ENGINE,
    host: "db.internal",
    port: 5432,
    password: randomUUID(),
    sshTunnel: {
      enabled: true,
      host: "bastion.example.com",
      port: 22,
      username: "studio",
      authMethod: "password",
      password: randomUUID(),
    },
  } as unknown as EngineConnection;
}

const ADMIN = Object.freeze({ allowExternalFileAccess: true });

describe("a package session's forward", () => {
  test("a package session's forward is the pool's: dialled once, closed by a failed open and by the session's removal", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    const connection = record();

    // The editor's session dials one SSH client and one forward; the metadata session's concurrent open joins it.
    const editor = getOrCreateEditorSession(connection, engine, ADMIN);
    await askedFor(1);
    const metadata = getOrCreateMetadataSession(connection, engine, ADMIN);
    await askedFor(2);
    bastionAnswers();
    const [editorEntry, metadataEntry] = await Promise.all([editor, metadata]);
    expect(editorEntry).not.toBe(metadataEntry);
    expect(clients).toHaveLength(1);
    expect(servers).toHaveLength(1);
    const [forward] = servers;
    // Each open is handed the forward's local end and the address it reaches.
    expect(contexts.map((ctx) => [ctx.connection.host, ctx.connection.port, ctx.tunnelFarEnd])).toEqual([
      ["127.0.0.1", forward?.port, { host: "db.internal", port: 5432 }],
      ["127.0.0.1", forward?.port, { host: "db.internal", port: 5432 }],
    ]);

    // A session that opened keeps the forward until the connection's removal closes it.
    expect(forward?.closed).toBe(false);
    await removeProvider(connectionId);
    expect(forward?.closed).toBe(true);
    expect(clients[0]?.ended).toBe(true);
  });

  test("an open the package fails, with no other caller on the forward, closes it", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    failure = new Error(randomUUID());

    const failed = getOrCreateEditorSession(record(), engine, ADMIN).then(
      () => "opened",
      () => "failed",
    );
    await askedFor(1);
    bastionAnswers();
    expect(await failed).toBe("failed");
    expect(contexts).toHaveLength(1);
    expect(servers).toHaveLength(1);
    expect(servers[0]?.closed).toBe(true);
    expect(clients[0]?.ended).toBe(true);
  });
});

/**
 * A forward whose close fails: the SSH client's `end` throws. Each teardown logs the failure and goes on, so the error a
 * caller is answered is the one that says why its session did not open, or what its work answered.
 */
describe("a package session's forward whose close fails", () => {
  /** The warnings logged while `run` ran, as message and context. */
  async function warned(run: () => Promise<unknown>): Promise<unknown[][]> {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      await run();
      return warn.mock.calls.map((call) => [...call]);
    } finally {
      warn.mockRestore();
    }
  }

  test("an open the package fails is answered its own failure, and the forward's failed close is logged", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    failure = new Error(randomUUID());
    endFailure = new Error(randomUUID());
    let answered: unknown;

    const logged = await warned(async () => {
      const opened = getOrCreateEditorSession(record(), engine, ADMIN).catch((error: unknown) => error);
      await askedFor(1);
      bastionAnswers();
      answered = await opened;
    });

    expect((answered as Error).message).toContain(failure.message);
    expect(clients[0]?.ended).toBe(true);
    expect(logged).toEqual([
      [
        "[DB] Error closing the SSH tunnel of a provider that did not open",
        { connectionId, error: expect.any(String) },
      ],
    ]);
  });

  test("a forward's failed close whose text holds the connection's password is logged withheld", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    const connection = { ...record(), agentPassword: randomUUID() };
    failure = new Error(randomUUID());
    endFailure = new Error(`close failed: ${connection.password}`);

    const logged = await warned(async () => {
      const opened = getOrCreateEditorSession(connection, engine, ADMIN).catch((error: unknown) => error);
      await askedFor(1);
      bastionAnswers();
      await opened;
    });

    expect(logged).toEqual([
      [
        "[DB] Error closing the SSH tunnel of a provider that did not open",
        { connectionId, error: `ProviderTextWithheldError: ${withheldErrorMessage("Error")}` },
      ],
    ]);
    expect(JSON.stringify(logged)).not.toContain(connection.password as string);
  });

  test("a forward's failed close whose text holds the SSH tunnel's password is logged as written", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    const connection = record();
    failure = new Error(randomUUID());
    endFailure = new Error(`close failed: ${connection.sshTunnel?.password}`);

    const logged = await warned(async () => {
      const opened = getOrCreateEditorSession(connection, engine, ADMIN).catch((error: unknown) => error);
      await askedFor(1);
      bastionAnswers();
      await opened;
    });

    // The scrub holds only the values a provider receives, and core keeps the tunnel's secrets (`providerReceives`).
    expect(logged).toEqual([
      [
        "[DB] Error closing the SSH tunnel of a provider that did not open",
        { connectionId, error: String(endFailure) },
      ],
    ]);
  });

  test("a removal whose forward fails to close logs the failure and settles", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    const opened = getOrCreateEditorSession(record(), engine, ADMIN);
    await askedFor(1);
    bastionAnswers();
    await opened;
    endFailure = new Error(randomUUID());

    const logged = await warned(() => removeProvider(connectionId));

    expect(clients[0]?.ended).toBe(true);
    expect(logged).toEqual([
      [
        `Error closing SSH tunnel for ${connectionId}`,
        { connectionId, error: expect.stringContaining("AggregateError") },
      ],
    ]);
  });

  test("a one-shot forward that fails to close leaves the work's answer, and its error, as they were", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    const answer = randomUUID();
    const thrown = new Error(randomUUID());
    const results: unknown[] = [];
    /** `work` in a one-shot scope whose forward fails to close, its answer or its error pushed to `results`. */
    const scoped = async (work: () => Promise<unknown>) => {
      clients.length = 0;
      endFailure = new Error(randomUUID());
      const answered = withOneShotTunnel(record(), work).catch((error: unknown) => error);
      await new Promise((resolve) => setImmediate(resolve));
      bastionAnswers();
      results.push(await answered);
    };

    const logged = await warned(async () => {
      await scoped(() => Promise.resolve(answer));
      await scoped(() => Promise.reject(thrown));
    });

    expect(results).toEqual([answer, thrown]);
    expect(logged).toEqual([
      ["[DB] Error closing a one-shot SSH tunnel", { connectionId, error: expect.any(String) }],
      ["[DB] Error closing a one-shot SSH tunnel", { connectionId, error: expect.any(String) }],
    ]);
  });

  test("a one-shot forward's failed close whose text holds the connection's password is logged withheld", async () => {
    connectionId = `package-forward-${randomUUID()}`;
    const connection = { ...record(), agentPassword: randomUUID() };
    endFailure = new Error(`close failed: ${connection.password}`);

    const logged = await warned(async () => {
      const answered = withOneShotTunnel(connection, () => Promise.resolve(randomUUID()));
      await askedFor(1);
      bastionAnswers();
      await answered;
    });

    expect(logged).toEqual([
      [
        "[DB] Error closing a one-shot SSH tunnel",
        { connectionId, error: `ProviderTextWithheldError: ${withheldErrorMessage("Error")}` },
      ],
    ]);
    expect(JSON.stringify(logged)).not.toContain(connection.password as string);
  });
});

describe("a package session's forward for an engine whose host is an endpoint URL", () => {
  /** A connection of the endpoint engine whose host is `host`, through `bastion.example.com`, with generated secrets. */
  function endpointRecord(host: string): EngineConnection {
    const connection: Record<string, unknown> = { ...record(), type: ENDPOINT_ENGINE, host };
    delete connection.port;
    return connection as unknown as EngineConnection;
  }

  test("a cached session of an engine whose host is an endpoint URL dials the tunnel's local end with the path kept", async () => {
    connectionId = `package-endpoint-${randomUUID()}`;

    const opened = getOrCreateEditorSession(endpointRecord("acme.tcp://PLC.example.net/milo/a"), endpointEngine, ADMIN);
    await askedFor(1);
    bastionAnswers();
    await opened;
    const [forward] = servers;
    expect(contexts.map((ctx) => [ctx.connection.host, ctx.connection.port, ctx.tunnelFarEnd])).toEqual([
      [`acme.tcp://127.0.0.1:${forward?.port}/milo/a`, forward?.port, { host: "plc.example.net", port: 4840 }],
    ]);
  });

  test("a URL the reader refuses, with the tunnel on, is refused before the pool is asked for a forward", async () => {
    connectionId = `package-endpoint-${randomUUID()}`;

    const refused = await getOrCreateEditorSession(
      endpointRecord("acme.tcp://plc.example.net:0/milo"),
      endpointEngine,
      ADMIN,
    ).catch((error: unknown) => error);
    expect((refused as Error).message).toBe("Invalid port: expected an integer from 1 to 65535");
    expect([asked, clients.length, servers.length, contexts.length]).toEqual([0, 0, 0, 0]);
  });
});
