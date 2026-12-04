/**
 * No provider dials past an SSH tunnel it was not given (FND-2 slice 5, docs/SECURITY.md control 3.46).
 *
 * Core opens a connection's tunnel before it builds the provider, and hands the provider the tunnel's far end under
 * `TUNNEL_FAR_END`, which only core sets. A connection whose tunnel is on and which carries no far end therefore had no
 * tunnel opened for it, and `host` and `port` are the database's own: a provider built from it would reach its server
 * past the tunnel the connection asked for. Before this slice, 16 engines did exactly that when an embedder of
 * `@libredb/studio/providers` built and connected one with `createDatabaseProvider`.
 *
 * This census builds every shipped type-id through the real `createDatabaseProvider` from such a record, pointed at a
 * local TCP listener, and holds that each is refused at build, before any provider exists: the listener counts no
 * connection. Every expected sentence is written out by hand.
 *
 * A provider package's engine granted a tunnel is opened through it as a legacy engine is: core decides the tunnel,
 * dials it through the pool, hands the package the local end and the far end, keys the session by the tunnel's route,
 * releases a tunnel whose session did not open and closes it with the session. Its dial through the egress service at
 * the local forward meets DB_HTTP_BLOCK_PRIVATE_HOSTS exactly as a tunnelled legacy socket dialer's dial does; a far
 * end the egress policy refuses always is refused, for either, before the pool is asked to dial, with the sentence a
 * direct dial's refusal uses. The legacy socket dialer is planted on the stand-in engine's provider module
 * (tests/helpers/fake-legacy-provider.ts), the local end being a TCP listener on 127.0.0.1, the same step on every
 * platform. The SSH tunnel module is stood in for the whole file, recording each call the factory makes into the pool;
 * the census above never reaches it, since `createDatabaseProvider` opens no tunnel. The planted packages are written
 * into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); every order is set by a promise a hook resolves, never a timer, and every
 * secret is generated at run time. No platform behaviour is relied on.
 */
// oxlint-disable no-await-in-loop -- each opener runs after the one before, so its dials are read after each.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type AddressInfo, connect, createServer, type LookupFunction, type Server, type Socket } from "node:net";
import type { OpenContext, SocketEgress } from "@libredb/provider-sdk/calls";
import { UNGRANTED_SSH_TUNNEL_SENTENCE } from "@/lib/db/claim-grants";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { ConnectionError, DatabaseConfigError, StudioProfileRefusal } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import { BLOCKED_HOST, LINK_LOCAL_HOST, requireEgressDecision, socketEgress } from "@/lib/db/http/egress-policy";
import {
  clearProviderCache,
  createDatabaseProvider,
  evictIdleProviders,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateProvider,
  getOrCreateReadOnlyMetadataSession,
  getOrCreateReadOnlyStatementSession,
  removeProvider,
} from "@/lib/db/factory";
import { type EngineConnection, type EngineRecord, forgetServerCatalog } from "@/lib/db/server-catalog";
import type { DatabaseConnection, ProviderBuildContext } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { TUNNEL_FAR_END, type DatabaseType, type SSHTunnelConfig, type WithTunnelFarEnd } from "@/lib/types";
import { CENSUS_CONNECTION, censusConnection } from "../helpers/census-connection";
import { FakeLegacyProvider, LEGACY_STAND_IN } from "../helpers/fake-legacy-provider";
import { legacyRegisterTable } from "../helpers/legacy-register";
import { withEgressFlag } from "../helpers/egress-flag";
import { admitSessionPackages, setHooks } from "../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { shippedEngines } from "../helpers/shipped-engines";

/** Every call the factory made into the stood-in tunnel pool, and every close of a package's session, in order. */
const events: string[] = [];
/** Every dial the factory asked the pool for: the connection id, the tunnel, the far end and the options. */
const dials: { id: string; tunnel: SSHTunnelConfig; host: string; port: number; options: unknown }[] = [];
let nextLocalPort = 41_000;

mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: async (id: string, tunnel: SSHTunnelConfig, host: string, port: number, options?: unknown) => {
    const localPort = nextLocalPort++;
    dials.push({ id, tunnel, host, port, options });
    events.push(`dial ${localPort}`);
    return {
      localHost: "127.0.0.1",
      localPort,
      remoteHost: host,
      remotePort: port,
      close: async () => {
        events.push(`close ${localPort}`);
      },
    };
  },
  closeSSHTunnel: async (id: string) => {
    events.push(`closeSSHTunnel ${id}`);
  },
  releaseUnopenedTunnel: async (tunnel: { localPort: number }) => {
    events.push(`release ${tunnel.localPort}`);
  },
  tunnelProviderOpened: (tunnel: { localPort: number }) => {
    events.push(`opened ${tunnel.localPort}`);
  },
  getTunnelInfo: () => undefined,
}));

/**
 * A legacy socket dialer, planted on the stand-in engine's provider module: its connect dials the connection's host and
 * port through core's socket egress rule (`socketEgress` in src/lib/db/http/egress-policy.ts) with the decision the
 * factory built it with, and keeps the socket until disconnect, an error after connect left to its close. Its record
 * and its tunnel grant stay the stand-in engine's own. The mount holds for the whole file, so the census row of the
 * stand-in engine builds this class too; that row holds what the factory decides (built, not refused, nothing
 * connected), which this class does not change.
 */
class SocketDiallingLegacy extends FakeLegacyProvider {
  private socket: Socket | undefined;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly context: ProviderBuildContext,
  ) {
    super(connection);
  }

  override async connect(): Promise<void> {
    const host = this.connection.host as string;
    const lookup = socketEgress(host, { refusesLinkLocal: true }, requireEgressDecision(this.context.egress));
    this.socket = await new Promise<Socket>((resolve, reject) => {
      const socket = connect({ host, port: this.connection.port as number, lookup });
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.removeListener("error", reject);
        socket.on("error", () => undefined);
        resolve(socket);
      });
    });
    await super.connect();
  }

  override async disconnect(): Promise<void> {
    this.socket?.destroy();
    await super.disconnect();
  }
}

mock.module(LEGACY_STAND_IN.module, () => ({
  [LEGACY_STAND_IN.exportName]: SocketDiallingLegacy,
  [LEGACY_STAND_IN.buildName]: (connection: DatabaseConnection, _options: unknown, context: ProviderBuildContext) =>
    new SocketDiallingLegacy(connection, context),
}));

const sshTunnel = legacyRegisterTable("sshTunnel");

const NOT_OPENED =
  "This connection's SSH tunnel is on and no tunnel was opened for it, so no provider was built and nothing was sent: build the provider inside withOneShotTunnel, or get it from getOrCreateProvider, which open the tunnel first.";
const FAR_END_WITHOUT_TUNNEL =
  "A tunnel's far end was handed over for a connection whose SSH tunnel is not on, so no provider was built.";

/** The legacy engines whose declaration offers no SSH tunnel, read from the committed JSON. */
const REFUSED_ENGINES: readonly DatabaseType[] = shippedEngines()
  .filter(({ layout, declaration }) => layout === "legacy" && !declaration.connection.sshTunnel.offered)
  .map(({ id }) => id as DatabaseType);

let listener: Server;
let listenerPort = 0;
let connectionsSeen = 0;

beforeAll(async () => {
  listener = createServer((socket) => {
    connectionsSeen += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  listenerPort = (listener.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => listener.close(() => resolve()));
});

function tunnel(enabled: boolean): SSHTunnelConfig {
  return {
    enabled,
    host: "bastion.example",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: crypto.randomUUID(),
  };
}

/** A record whose tunnel is on and was not opened: `host` and `port` are the database's own, here the listener. */
function unopened(type: DatabaseType): DatabaseConnection {
  return { ...censusConnection(type), host: "127.0.0.1", port: listenerPort, sshTunnel: tunnel(true) };
}

/** The record as `tunnelledConnection` hands it on once core opened the tunnel. */
function opened(type: DatabaseType): DatabaseConnection & WithTunnelFarEnd {
  return {
    ...censusConnection(type),
    host: "127.0.0.1",
    port: listenerPort,
    sshTunnel: tunnel(true),
    [TUNNEL_FAR_END]: { host: "db.internal", port: 5432 },
  };
}

/** The `DatabaseConfigError` `createDatabaseProvider` refuses `record` with. */
async function buildRefusal(record: DatabaseConnection): Promise<DatabaseConfigError> {
  let refusal: unknown;
  try {
    await createDatabaseProvider(record);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toBeInstanceOf(DatabaseConfigError);
  return refusal as DatabaseConfigError;
}

describe("no provider dials past an SSH tunnel it was not given (FND-2 slice 5)", () => {
  test.each([...SHIPPED_DATABASE_TYPES])(
    "%s: createDatabaseProvider refuses a tunnel that is on and was not opened, and nothing reaches the database",
    async (type) => {
      const refusal = await buildRefusal(unopened(type));
      expect(refusal.message).toBe(REFUSED_ENGINES.includes(type) ? (sshTunnel[type] as string) : NOT_OPENED);
      expect(refusal.provider).toBe(type);
      expect(connectionsSeen).toBe(0);
    },
  );

  test.each([...SHIPPED_DATABASE_TYPES])("%s: a provider is built when core opened the tunnel", async (type) => {
    if (REFUSED_ENGINES.includes(type)) {
      expect((await buildRefusal(opened(type))).message).toBe(sshTunnel[type] as string);
      return;
    }
    const provider = await createDatabaseProvider(opened(type));
    expect(provider.isConnected()).toBe(false);
    expect(connectionsSeen).toBe(0);
  });

  test.each([...SHIPPED_DATABASE_TYPES])("%s: a far end without a tunnel is refused", async (type) => {
    const off: DatabaseConnection & WithTunnelFarEnd = {
      ...CENSUS_CONNECTION[type],
      sshTunnel: tunnel(false),
      [TUNNEL_FAR_END]: { host: "db.internal", port: 5432 },
    };
    expect((await buildRefusal(off)).message).toBe(FAR_END_WITHOUT_TUNNEL);
    const absent: DatabaseConnection & WithTunnelFarEnd = { ...off, sshTunnel: undefined };
    expect((await buildRefusal(absent)).message).toBe(FAR_END_WITHOUT_TUNNEL);
  });

  test("the census refuses the engines the row refuses, the legacy declarations that offer no tunnel", () => {
    expect<readonly string[]>(SHIPPED_DATABASE_TYPES.filter((type) => sshTunnel[type] !== null).sort()).toEqual(
      [...REFUSED_ENGINES].sort(),
    );
    expect(connectionsSeen).toBe(0);
  });
});

/** A package granted the tunnel, agent execution and no read roots, whose console execute honours readOnly. */
const TUNNELLED = "acmepkgtunnel";
/** A package with no tunnel grant, under the same row otherwise. */
const UNTUNNELLED = "acmepkgnotunnel";

describe("a provider package engine's SSH tunnel (docs/providers/CONTRACT.md, clause C-109)", () => {
  const providers = scratchDirectory("studio-provider-package-tunnel-");
  let engines: Map<string, EngineRecord>;

  beforeAll(async () => {
    engines = await admitSessionPackages(
      providers,
      [
        { name: "acme-pkg-tunnel", engine: TUNNELLED, honours: ["readOnly"] },
        { name: "acme-pkg-notunnel", engine: UNTUNNELLED, honours: ["readOnly"] },
      ],
      {
        [TUNNELLED]: { sshTunnel: null, agentExecution: true, readRootsRequired: false },
        [UNTUNNELLED]: { agentExecution: true, readRootsRequired: false },
      },
    );
    installHostCore(createHostCore(), "test");
  });
  afterAll(async () => {
    await clearProviderCache();
    forgetServerCatalog();
    removeScratch(providers);
  });

  /** An admin's execution context: full file access, no owner. */
  const ADMIN = Object.freeze({ allowExternalFileAccess: true });

  /** A connection of `engine` at `db.internal:5432` whose tunnel through `bastion` is on, with generated secrets. */
  function tunnelledConnection(engine: string, id = `conn-${randomUUID()}`, bastion = "bastion.example") {
    return {
      id,
      name: "Tunnelled",
      type: engine,
      host: "db.internal",
      port: 5432,
      password: randomUUID(),
      sshTunnel: {
        enabled: true,
        host: bastion,
        port: 22,
        username: "jump",
        authMethod: "password",
        password: randomUUID(),
      },
    } as unknown as EngineConnection;
  }

  /** The open contexts the package's opens were handed, recorded by hooks that open, close and answer health. */
  function hooks(options: { fails?: Error; hold?: boolean } = {}) {
    const contexts: OpenContext[] = [];
    const opened = Promise.withResolvers<void>();
    let answer: (value: unknown) => void = () => undefined;
    let held = options.hold === true;
    setHooks(TUNNELLED, {
      open: (ctx: unknown) => {
        contexts.push(ctx as OpenContext);
        opened.resolve();
        if (options.fails !== undefined) return Promise.reject(options.fails);
        if (!held) return Promise.resolve({ handle: { session: randomUUID() } });
        held = false;
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
      close: () => {
        events.push("session close");
        return Promise.resolve();
      },
      health: () => Promise.resolve({ databaseSize: "1", cacheHitRatio: "1", slowQueries: [], activeSessions: [] }),
      execute: () => Promise.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }),
    });
    return { contexts, opened: opened.promise, answer: (value: unknown) => answer(value) };
  }

  /** What `work` rejected with. */
  async function rejection(work: Promise<unknown>): Promise<unknown> {
    return work.then(
      () => {
        throw new Error("expected a rejection");
      },
      (error: unknown) => error,
    );
  }

  /** Forgets every recorded call. */
  function reset(): void {
    events.length = 0;
    dials.length = 0;
  }

  test("a package engine's tunnel is opened, keyed, released and closed by core as a legacy engine's is", async () => {
    await clearProviderCache();
    const engine = engines.get(TUNNELLED) as EngineRecord;
    expect(engine.offers.sshTunnel).toBe(true);
    const openers = [
      getOrCreateEditorSession,
      getOrCreateMetadataSession,
      getOrCreateReadOnlyStatementSession,
      getOrCreateReadOnlyMetadataSession,
    ] as const;

    // Each opener dials the record's tunnel once, pooled, reports the open once and hands the open the local end and
    // the far end; a second call is served the cached session with no second dial.
    for (const opener of openers) {
      reset();
      const recorded = hooks();
      const connection = tunnelledConnection(TUNNELLED);
      const entry = await opener(connection, engine, ADMIN);
      expect(dials).toHaveLength(1);
      const [dial] = dials;
      expect(dial?.id).toBe(connection.id);
      expect(dial?.tunnel).toEqual(connection.sshTunnel as SSHTunnelConfig);
      expect([dial?.host, dial?.port, dial?.options]).toEqual(["db.internal", 5432, undefined]);
      const local = nextLocalPort - 1;
      expect(events).toEqual([`dial ${local}`, `opened ${local}`]);
      const [ctx] = recorded.contexts;
      expect([ctx?.connection.host, ctx?.connection.port]).toEqual(["127.0.0.1", local]);
      expect(ctx?.tunnelFarEnd).toEqual({ host: "db.internal", port: 5432 });
      expect(await opener(connection, engine, ADMIN)).toBe(entry);
      expect(dials).toHaveLength(1);
      expect(recorded.contexts).toHaveLength(1);
    }

    // Two connections of one id that differ only in their bastion open two sessions under two keys with two dials.
    await clearProviderCache();
    reset();
    hooks();
    const id = `conn-${randomUUID()}`;
    const first = await getOrCreateEditorSession(
      tunnelledConnection(TUNNELLED, id, "bastion-a.example"),
      engine,
      ADMIN,
    );
    const second = await getOrCreateEditorSession(
      tunnelledConnection(TUNNELLED, id, "bastion-b.example"),
      engine,
      ADMIN,
    );
    expect(second).not.toBe(first);
    expect(second.frame).not.toBe(first.frame);
    expect(dials.map(({ tunnel }) => tunnel.host)).toEqual(["bastion-a.example", "bastion-b.example"]);

    // The connection's removal closes its sessions, then its tunnel.
    reset();
    await removeProvider(id);
    expect(events).toEqual(["session close", "session close", `closeSSHTunnel ${id}`]);

    // The idle sweep does too.
    reset();
    const swept = tunnelledConnection(TUNNELLED);
    await getOrCreateEditorSession(swept, engine, ADMIN);
    reset();
    expect(await evictIdleProviders(0)).toBe(1);
    expect(events).toEqual(["session close", `closeSSHTunnel ${swept.id}`]);

    // An open the package fails releases the tunnel once and reports no open.
    reset();
    const failure = new Error(randomUUID());
    hooks({ fails: failure });
    await rejection(getOrCreateEditorSession(tunnelledConnection(TUNNELLED), engine, ADMIN));
    const local = nextLocalPort - 1;
    expect(events).toEqual([`dial ${local}`, `release ${local}`]);

    // A connection whose engine is not granted the tunnel is refused with the grant's sentence, before any dial or open.
    reset();
    const ungranted = engines.get(UNTUNNELLED) as EngineRecord;
    expect(ungranted.offers.sshTunnel).toBe(false);
    let opens = 0;
    setHooks(UNTUNNELLED, {
      open: () => {
        opens += 1;
        return Promise.resolve({ handle: {} });
      },
    });
    for (const opener of openers) {
      const refused = await rejection(opener(tunnelledConnection(UNTUNNELLED), ungranted, ADMIN));
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as Error).message).toBe(UNGRANTED_SSH_TUNNEL_SENTENCE);
      expect(errorOutcome(refused)).toBe("not-sent");
    }
    expect([dials.length, events.length, opens]).toEqual([0, 0, 0]);
    await clearProviderCache();
  });

  test("a tunnel whose far end the egress policy refuses is refused before it forwards", async () => {
    await clearProviderCache();
    const engine = engines.get(TUNNELLED) as EngineRecord;
    const openers = [
      getOrCreateEditorSession,
      getOrCreateMetadataSession,
      getOrCreateReadOnlyStatementSession,
      getOrCreateReadOnlyMetadataSession,
    ] as const;
    const at = (connection: EngineConnection, host: string) => ({ ...connection, host }) as EngineConnection;

    // Each cached opener refuses the far end with the direct dial's sentence, not-sent, before any dial or open, and
    // caches nothing: the same connection with a far end the rule admits then dials once, to that far end.
    for (const opener of openers) {
      for (const farEnd of ["169.254.169.254", "fe80::1"]) {
        reset();
        const recorded = hooks();
        const connection = tunnelledConnection(TUNNELLED);
        const refused = await rejection(opener(at(connection, farEnd), engine, ADMIN));
        expect(refused).toBeInstanceOf(DatabaseConfigError);
        expect((refused as DatabaseConfigError).message).toBe(LINK_LOCAL_HOST);
        expect((refused as DatabaseConfigError).provider).toBeUndefined();
        expect(errorOutcome(refused)).toBe("not-sent");
        expect([dials.length, events.length, recorded.contexts.length]).toEqual([0, 0, 0]);

        await opener(at(connection, "10.0.0.5"), engine, ADMIN);
        expect(dials.map(({ host, port }) => [host, port])).toEqual([["10.0.0.5", 5432]]);
        expect(recorded.contexts.map(({ tunnelFarEnd }) => tunnelFarEnd)).toEqual([{ host: "10.0.0.5", port: 5432 }]);
      }
    }

    // The planted legacy engine is refused the same way by the factory, naming its engine, before any dial; the same
    // connection with a far end the rule admits dials once, to that far end.
    reset();
    const legacy = tunnelledConnection(LEGACY_STAND_IN.type) as unknown as DatabaseConnection;
    const legacyRefusal = await rejection(getOrCreateProvider({ ...legacy, host: "169.254.169.254" }));
    expect(legacyRefusal).toBeInstanceOf(DatabaseConfigError);
    expect((legacyRefusal as DatabaseConfigError).message).toBe(LINK_LOCAL_HOST);
    expect((legacyRefusal as DatabaseConfigError).provider).toBe(LEGACY_STAND_IN.type);
    expect([dials.length, events.length]).toEqual([0, 0]);
    nextLocalPort = listenerPort;
    await getOrCreateProvider({ ...legacy, host: "10.0.0.5" });
    expect(dials.map(({ host, port }) => [host, port])).toEqual([["10.0.0.5", 5432]]);
    await clearProviderCache();
  });

  test("a package's open that a removal overtook, or whose refinement withdrew readOnly, releases its tunnel once", async () => {
    await clearProviderCache();
    const engine = engines.get(TUNNELLED) as EngineRecord;

    // Overtaken by the connection's removal while the package's open is held: closed, released once, nothing cached.
    reset();
    const held = hooks({ hold: true });
    const overtaken = tunnelledConnection(TUNNELLED);
    const opening = getOrCreateEditorSession(overtaken, engine, ADMIN);
    await held.opened;
    const removal = removeProvider(overtaken.id);
    held.answer({ handle: { session: randomUUID() } });
    const error = await rejection(opening);
    await removal;
    expect(error).toBeInstanceOf(ConnectionError);
    expect(errorOutcome(error)).toBe("not-sent");
    const local = nextLocalPort - 1;
    expect(events.filter((event) => event.endsWith(` ${local}`))).toEqual([`dial ${local}`, `release ${local}`]);
    expect(events).toContain("session close");

    // A read-only statement session whose open withdrew readOnly: closed, refused, released once.
    reset();
    setHooks(TUNNELLED, {
      open: () =>
        Promise.resolve({
          handle: { session: randomUUID() },
          refine: { calls: { console: { execute: { honours: [] } } } },
        }),
      close: () => {
        events.push("session close");
        return Promise.resolve();
      },
    });
    const refused = await rejection(getOrCreateReadOnlyStatementSession(tunnelledConnection(TUNNELLED), engine, ADMIN));
    expect(refused).toBeInstanceOf(StudioProfileRefusal);
    expect(errorOutcome(refused)).toBe("not-sent");
    const withdrawn = nextLocalPort - 1;
    expect(events).toEqual([`dial ${withdrawn}`, "session close", `release ${withdrawn}`]);
    await clearProviderCache();
  });

  test("a tunnelled package's dial through the egress service meets the egress rule at the local forward exactly as a tunnelled legacy socket dialer's", async () => {
    await clearProviderCache();
    const engine = engines.get(TUNNELLED) as EngineRecord;
    // A TCP listener on 127.0.0.1 standing in for the tunnel's local forward, recording every connection it accepts by
    // the dialling socket's port. A client's connect can be reported before the listener's accept (macOS), so a dial
    // that connected is counted only once its accept was seen: `acceptedWhere` answers the first accept whose port
    // meets `wanted`, once the listener has accepted it, with no timer, so a missing accept times the test out.
    const accepted: number[] = [];
    const waiting: { wanted: (peerPort: number) => boolean; resolve: (peerPort: number) => void }[] = [];
    const accepting = createServer((socket) => {
      const peerPort = socket.remotePort as number;
      accepted.push(peerPort);
      socket.destroy();
      for (const waiter of waiting.filter(({ wanted }) => wanted(peerPort))) {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.resolve(peerPort);
      }
    });
    const acceptedWhere = (wanted: (peerPort: number) => boolean) => {
      const seen = accepted.find(wanted);
      if (seen !== undefined) return Promise.resolve(seen);
      return new Promise<number>((resolve) => waiting.push({ wanted, resolve }));
    };
    /** The port the packaged dial's socket connected from, by which the listener's accept of it is found. */
    let packagedPort: number | undefined;
    await new Promise<void>((resolve) => accepting.listen(0, "127.0.0.1", resolve));
    const forward = (accepting.address() as AddressInfo).port;

    /**
     * Hooks whose open dials `ctx.connection`'s host and port as a conforming package does: `net.connect` with the
     * lookup the context's egress service answers for the host, rejecting with the service's refusal where it throws
     * for a literal, or with the socket's error.
     */
    const dialling = () =>
      setHooks(TUNNELLED, {
        open: (ctx: unknown) => {
          const { connection, socketEgress } = ctx as OpenContext;
          return new Promise((resolve, reject) => {
            let lookup: LookupFunction;
            try {
              lookup = (socketEgress as SocketEgress).lookup(connection.host as string);
            } catch (refusal) {
              reject(refusal);
              return;
            }
            const socket = connect({ host: connection.host as string, port: connection.port as number, lookup });
            socket.once("error", reject);
            socket.once("connect", () => {
              packagedPort = socket.localPort;
              resolve({ handle: { socket } });
            });
          });
        },
        close: (handle: unknown) => {
          (handle as { socket: Socket }).socket.destroy();
          return Promise.resolve();
        },
      });
    /** A record of the planted legacy socket dialer's engine at `db.internal:5432` with its tunnel on. */
    const legacy = () => tunnelledConnection(LEGACY_STAND_IN.type) as unknown as DatabaseConnection;
    /** What `open` settled with, the stood-in tunnel's local end being the listener. */
    const throughForward = async (open: () => Promise<unknown>) => {
      reset();
      nextLocalPort = forward;
      const settled = await open().then(
        () => null,
        (error: unknown) => error,
      );
      expect(dials).toHaveLength(1);
      expect([dials[0]?.host, dials[0]?.port]).toEqual(["db.internal", 5432]);
      return settled;
    };

    try {
      // Flag on: both dials are refused at the local forward with core's sentence, not-sent, and nothing reaches it.
      await withEgressFlag("true", async () => {
        dialling();
        const packaged = await throughForward(() =>
          getOrCreateEditorSession(tunnelledConnection(TUNNELLED), engine, ADMIN),
        );
        const legacyRefusal = await throughForward(() => getOrCreateProvider(legacy()));
        for (const refusal of [packaged, legacyRefusal]) {
          expect(refusal).toBeInstanceOf(DatabaseConfigError);
          expect((refusal as Error).message).toBe(BLOCKED_HOST);
          expect(errorOutcome(refusal)).toBe("not-sent");
        }
        expect(accepted).toEqual([]);
      });

      // Flag unset: both dials reach the local forward, so each is let through as the other is.
      await withEgressFlag(undefined, async () => {
        dialling();
        expect(
          await throughForward(() => getOrCreateEditorSession(tunnelledConnection(TUNNELLED), engine, ADMIN)),
        ).toBeNull();
        const packaged = packagedPort as number;
        expect(await acceptedWhere((peerPort) => peerPort === packaged)).toBe(packaged);
        expect(accepted).toEqual([packaged]);
        // The legacy dialer's socket is the provider's own, so its accept is the one from any port but the packaged
        // dial's.
        expect(await throughForward(() => getOrCreateProvider(legacy()))).not.toBeInstanceOf(DatabaseConfigError);
        const legacyPort = await acceptedWhere((peerPort) => peerPort !== packaged);
        expect(accepted).toEqual([packaged, legacyPort]);
      });
    } finally {
      await clearProviderCache();
      await new Promise<void>((resolve, reject) => accepting.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
