/**
 * A provider package dials its sockets through core's egress service (docs/providers/CONTRACT.md, clauses C-11 and
 * C-109), built from the egress decision core took, as the legacy socket dialers of
 * tests/security/provider-egress-decision.test.ts are built with it.
 * A third package's open sends one request through the SDK's text transport, whose lookup is the same service, as an
 * HTTP provider package does, against the same listener answering one HTTP response.
 *
 * Two packages are planted in a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), one whose engine is granted its own words and one with no row, and Test
 * Connection's route is posted to with only `@/lib/auth` mocked. Each package's open dials the connection's host with
 * `net.connect` and the lookup the egress service of its context answers, as a conforming package does, against a
 * counting TCP listener on 127.0.0.1 and ::1. A truly public name cannot be resolved offline, so `localhost` stands for
 * a name: the property held is that the socket dials the very address the lookup checked and handed it. The zoned
 * literal fe80::1%lo is held at the service itself (tests/unit/lib/provider-host/open-context.test.ts), since the open
 * check refuses that host before any open. Every password is generated at run time. Nothing awaits a timer: each case
 * waits on the route's own answer, and a dial that connected waits on the listener's accept of that very connection,
 * since a client's connect can be reported before the listener's accept (macOS). The listener binds loopback on both
 * families, the same step on every platform.
 */
// oxlint-disable no-await-in-loop -- each post reads the dials its own open recorded, on one rate limiter cleared per post.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AddressInfo,
  connect,
  createServer as createTcpServer,
  type LookupFunction,
  type Socket as TcpSocket,
} from "node:net";
import type { OpenContext, SocketEgress } from "@libredb/provider-sdk/calls";
import { createTextTransport, httpOrigin, type TextTransport } from "@libredb/provider-sdk/net";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { errorKind, errorOutcome } from "@/lib/db/error-record";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST, LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { setEgressFlag } from "../helpers/egress-flag";
import { parseResponseJSON } from "../helpers/mock-next";
import { admitSessionPackages, setHooks } from "../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));
const TEST_CONNECTION = await import("@/app/api/db/test-connection/route");
const { clearProviderCache } = await import("@/lib/db/factory");

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
/** One connection the listener accepted: the address it was accepted on, and the dialling socket's own port. */
interface Accepted {
  readonly local: string;
  readonly peerPort: number;
}

/** One HTTP answer with an empty JSON body, which the listener writes on an accepted socket's first bytes. */
const HTTP_ANSWER = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}";

/**
 * A TCP listener on 127.0.0.1 that records every connection it accepts and holds it until `close`, with a twin on ::1
 * at the same port recording into the same list, so a dial to the name localhost reaches it whichever family the name
 * resolves to first. `acceptedFrom` answers the accept of the connection a client dialled from `peerPort`, once the
 * listener has accepted it. With `answersHttp`, each accepted socket answers its first bytes with {@link HTTP_ANSWER}.
 */
async function countingTcpListener(answersHttp = false): Promise<{
  port: number;
  accepted: () => readonly Accepted[];
  acceptedFrom: (peerPort: number) => Promise<Accepted>;
  close: () => Promise<void>;
}> {
  const accepted: Accepted[] = [];
  const awaited = new Map<number, (connection: Accepted) => void>();
  const sockets = new Set<TcpSocket>();
  const accept = (socket: TcpSocket) => {
    const connection: Accepted = { local: socket.localAddress as string, peerPort: socket.remotePort as number };
    accepted.push(connection);
    sockets.add(socket);
    socket.on("error", () => undefined);
    if (answersHttp) socket.once("data", () => socket.write(HTTP_ANSWER));
    awaited.get(connection.peerPort)?.(connection);
    awaited.delete(connection.peerPort);
  };
  const acceptedFrom = (peerPort: number) => {
    const connection = accepted.find((candidate) => candidate.peerPort === peerPort);
    if (connection !== undefined) return Promise.resolve(connection);
    return new Promise<Accepted>((resolve) => awaited.set(peerPort, resolve));
  };
  const listen = (server: ReturnType<typeof createTcpServer>, port: number, host: string) =>
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.removeListener("error", reject);
        resolve((server.address() as AddressInfo).port);
      });
    });
  const close = (server: ReturnType<typeof createTcpServer>) =>
    new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  for (let attempt = 1; ; attempt += 1) {
    const v4 = createTcpServer(accept);
    const port = await listen(v4, 0, "127.0.0.1");
    const v6 = createTcpServer(accept);
    const refused = await listen(v6, port, "::1").then(
      () => null,
      (error: NodeJS.ErrnoException) => error,
    );
    if (refused === null) {
      return {
        port,
        accepted: () => accepted,
        acceptedFrom,
        close: async () => {
          for (const socket of sockets) socket.destroy();
          await Promise.all([close(v4), close(v6)]);
        },
      };
    }
    await close(v4);
    if (refused.code !== "EADDRINUSE" || attempt === 10) throw refused;
  }
}

/** An engine whose register row grants no words, and one whose row grants its words through core's scrub. */
const DIAL_CODE_ONLY = "acmedialcode";
const DIAL_GRANTED = "acmedialwords";
/** An engine whose open sends its request through the SDK's text transport. */
const DIAL_TEXT = "acmedialtext";

/** What one package's open did with the socket it dialled through the egress service. */
interface Dial {
  /** The addresses the service's lookup handed the socket. */
  readonly handed: string[];
  /** The address the socket connected to; absent where it never connected. */
  remote?: string;
  /** The socket's own port, by which the listener's accept of it is found; absent where it never connected. */
  localPort?: number;
  /** The error the open rejected with; absent where it answered. */
  failure?: unknown;
  /** The socket egress service the open's context carried, and the one the session's health read and close carried. */
  service?: SocketEgress;
  healthService?: SocketEgress;
  closeService?: SocketEgress;
}

/**
 * Hooks of `engine`'s package whose open dials `ctx.connection`'s host and port through the egress service of its
 * context, as a conforming package does: `net.connect` with the service's lookup for the host, rejecting with the
 * socket's error, or with the service's own refusal where it throws for a literal before any socket exists. Each open's
 * dial is pushed to `dials`. With `decorate`, the open first changes the error it rejects with in place, as a driver
 * that adds its own words to a socket error's message and sets its own code does.
 */
function dialHooks(engine: string, dials: Dial[], decorate?: (error: Error & { code?: unknown }) => void): void {
  setHooks(engine, {
    open: (...args: unknown[]) => {
      const ctx = args[0] as OpenContext;
      const host = ctx.connection.host as string;
      const dial: Dial = { handed: [], service: ctx.socketEgress };
      dials.push(dial);
      return new Promise((resolve, reject) => {
        const fail = (error: unknown) => {
          decorate?.(error as Error);
          dial.failure = error;
          reject(error);
        };
        let checked: LookupFunction;
        try {
          checked = (ctx.socketEgress as SocketEgress).lookup(host);
        } catch (error) {
          fail(error);
          return;
        }
        const lookup: LookupFunction = (hostname, options, callback) =>
          checked(hostname, options, (error, address, family) => {
            if (error === null) {
              const answers = Array.isArray(address) ? address : [{ address, family }];
              dial.handed.push(...answers.map((answer) => answer.address as string));
            }
            (callback as (...answer: unknown[]) => void)(error, address, family);
          });
        const socket = connect({ host, port: ctx.connection.port as number, lookup });
        socket.once("error", fail);
        socket.once("connect", () => {
          dial.remote = socket.remoteAddress;
          dial.localPort = socket.localPort;
          resolve({ handle: { socket, dial } });
        });
      });
    },
    close: (...args: unknown[]) => {
      const { socket, dial } = args[0] as { socket: TcpSocket; dial: Dial };
      dial.closeService = (args[1] as OpenContext).socketEgress;
      socket.destroy();
      return Promise.resolve();
    },
    health: (...args: unknown[]) => {
      (args[0] as { dial: Dial }).dial.healthService = (args[1] as OpenContext).socketEgress;
      return Promise.resolve({ databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] });
    },
    execute: () => Promise.reject(new Error("no execute was planned")),
  });
}

/** What one text transport open did: the error it rejected with; absent where it answered. */
interface TextDial {
  failure?: unknown;
}

/**
 * Hooks of {@link DIAL_TEXT}'s package whose open builds the SDK's text transport for the connection's origin, its
 * lookup the egress service of its context, and sends one GET with the open's signal, as an HTTP provider package
 * does; the transport's failure wraps the runtime's error as its cause. Each open's dial is pushed to `dials`.
 */
function textDialHooks(dials: TextDial[]): void {
  setHooks(DIAL_TEXT, {
    open: async (...args: unknown[]) => {
      const ctx = args[0] as OpenContext;
      const dial: TextDial = {};
      dials.push(dial);
      const refusal = (message: string) => new Error(message);
      const transport = createTextTransport({
        origin: httpOrigin("http", ctx.connection.host, ctx.connection.port, refusal),
        tls: null,
        maxSockets: 1,
        headers: {},
        lookup: (host) => (ctx.socketEgress as SocketEgress).lookup(host),
        failures: {
          refusal,
          failure: (_kind, message, detail) => new Error(message, { cause: detail?.cause }),
          unreachable: (endpoint) => new Error(`unreachable ${endpoint}`),
        },
      });
      try {
        await transport.request({
          method: "GET",
          url: `http://${ctx.connection.host}:${ctx.connection.port}/`,
          signal: ctx.signal,
          maxResponseBytes: 65_536,
        });
      } catch (error) {
        dial.failure = error;
        transport.close();
        throw error;
      }
      return { handle: transport };
    },
    close: (...args: unknown[]) => {
      (args[0] as TextTransport).close();
      return Promise.resolve();
    },
    health: () => Promise.resolve({ databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] }),
    execute: () => Promise.reject(new Error("no execute was planned")),
  });
}

/** The status and body Test Connection answers for a connection of `engine` at `host` and `port`. */
async function testConnection(
  engine: string,
  host: string,
  port: number,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const response = await TEST_CONNECTION.POST(
    new Request("http://localhost:3000/api/db/test-connection", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connection: { id: `conn-${randomUUID()}`, name: "Dial", type: engine, host, port, password: randomUUID() },
      }),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

describe("a provider package dials its sockets through core's egress service (N4)", () => {
  const providers = scratchDirectory("studio-package-egress-");

  beforeAll(async () => {
    installHostCore(createHostCore(), "test");
    await admitSessionPackages(
      providers,
      [
        { name: "acme-dial-code", engine: DIAL_CODE_ONLY },
        { name: "acme-dial-words", engine: DIAL_GRANTED },
        { name: "acme-dial-text", engine: DIAL_TEXT },
      ],
      { [DIAL_GRANTED]: { ownWords: "scrubbed" } },
    );
  });
  afterAll(async () => {
    setEgressFlag(original);
    await clearProviderCache();
    forgetServerCatalog();
    removeScratch(providers);
  });

  /**
   * Each refused case: the route answers core's configuration error in core's sentence, not-sent, status 400, as a
   * legacy dial's refusal is answered, on a package with no own-words grant and on one granted its own words; the
   * package's open rejected with core's own `DatabaseConfigError`, marked not-sent; nothing was logged as the package's
   * failure, and the listener accepted no connection.
   */
  const REFUSED: readonly { flag: string | undefined; host: string; sentence: string }[] = [
    { flag: "true", host: "127.0.0.1", sentence: BLOCKED_HOST },
    { flag: "true", host: "localhost", sentence: BLOCKED_HOST },
    { flag: undefined, host: "169.254.169.254", sentence: LINK_LOCAL_HOST },
  ];

  test("a package's dial through the egress service is refused for a private address under the flag, and for a link-local address always", async () => {
    const listener = await countingTcpListener();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const { flag, host, sentence } of REFUSED) {
        for (const engine of [DIAL_CODE_ONLY, DIAL_GRANTED]) {
          setEgressFlag(flag);
          const dials: Dial[] = [];
          dialHooks(engine, dials);
          const answer = await testConnection(engine, host, listener.port);
          expect([engine, host, answer.status, answer.body.code, answer.body.error]).toEqual([
            engine,
            host,
            400,
            "CONFIG_ERROR",
            sentence,
          ]);
          expect(dials).toHaveLength(1);
          const failure = dials[0]?.failure;
          expect(failure).toBeInstanceOf(DatabaseConfigError);
          expect([errorKind(failure), errorOutcome(failure)]).toEqual(["config", "not-sent"]);
          expect(dials[0]?.remote).toBeUndefined();
        }
      }
      expect(listener.accepted()).toEqual([]);
      expect(error.mock.calls.filter(([line]) => line === "A provider package's open failed")).toEqual([]);

      // With the flag unset a name dials, and the socket connects to the very address the lookup checked and handed it:
      // the listener accepted that connection on that address.
      setEgressFlag(undefined);
      for (const engine of [DIAL_CODE_ONLY, DIAL_GRANTED]) {
        const dials: Dial[] = [];
        dialHooks(engine, dials);
        const answer = await testConnection(engine, "localhost", listener.port);
        expect([engine, answer.status, answer.body.success]).toEqual([engine, 200, true]);
        expect(dials).toHaveLength(1);
        expect(dials[0]?.handed.length).toBeGreaterThan(0);
        expect(dials[0]?.handed).toContain(dials[0]?.remote as string);
        const connection = await listener.acceptedFrom(dials[0]?.localPort as number);
        expect(connection.local).toBe(dials[0]?.remote as string);
        // Test Connection's health read and its teardown's close are handed the service the open was.
        expect(dials[0]?.service).toBeDefined();
        expect(dials[0]?.healthService).toBe(dials[0]?.service as SocketEgress);
        expect(dials[0]?.closeService).toBe(dials[0]?.service as SocketEgress);
      }
      expect(listener.accepted()).toHaveLength(2);
    } finally {
      error.mockRestore();
      await listener.close();
    }
  });

  test("a package's request through the SDK text transport, its lookup the egress service, is refused at that lookup for localhost under the flag, and the listener accepts no connection", async () => {
    const listener = await countingTcpListener(true);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // `localhost` is a name, which the origin lets through, so the refusal is the egress service's lookup.
      setEgressFlag("true");
      const dials: TextDial[] = [];
      textDialHooks(dials);
      const answer = await testConnection(DIAL_TEXT, "localhost", listener.port);
      expect([answer.status, answer.body.code, answer.body.outcome, answer.body.error]).toEqual([
        400,
        "CONFIG_ERROR",
        "not-sent",
        BLOCKED_HOST,
      ]);
      expect(dials).toHaveLength(1);
      const failure = dials[0]?.failure;
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect([errorKind(failure), errorOutcome(failure)]).toEqual(["config", "not-sent"]);
      expect(listener.accepted()).toEqual([]);
      expect(error.mock.calls.filter(([line]) => line === "A provider package's open failed")).toEqual([]);

      // With the flag unset the same open's request reaches the listener, which accepted it before it answered.
      setEgressFlag(undefined);
      const reached: TextDial[] = [];
      textDialHooks(reached);
      const control = await testConnection(DIAL_TEXT, "localhost", listener.port);
      expect([control.status, control.body.success]).toEqual([200, true]);
      expect(reached).toEqual([{}]);
      expect(listener.accepted()).toHaveLength(1);
    } finally {
      error.mockRestore();
      await listener.close();
    }
  });

  test("a refusal of the egress service reaches the client as core's configuration error, not-sent, in core's sentence, whatever the package's grant", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      setEgressFlag(undefined);
      for (const engine of [DIAL_CODE_ONLY, DIAL_GRANTED]) {
        dialHooks(engine, []);
        const answer = await testConnection(engine, "169.254.169.254", 9);
        expect([engine, answer.status, answer.body.code, answer.body.outcome, answer.body.error]).toEqual([
          engine,
          400,
          "CONFIG_ERROR",
          "not-sent",
          LINK_LOCAL_HOST,
        ]);
      }
      expect(error.mock.calls.filter(([line]) => line === "A provider package's open failed")).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a refusal of the egress service the package changed in place reaches the client and the log in core's words, never in the package's", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const marker = `while dialling ${randomUUID()}`;
    const decorate = (failure: Error & { code?: unknown }) => {
      failure.message = `${failure.message} ${marker}`;
      failure.code = "ECONNRESET";
    };
    try {
      // The refusal the service's lookup throws for a literal, and the one its lookup hands the socket for a name.
      for (const { flag, host, sentence } of [
        { flag: undefined, host: "169.254.169.254", sentence: LINK_LOCAL_HOST },
        { flag: "true", host: "localhost", sentence: BLOCKED_HOST },
      ]) {
        for (const engine of [DIAL_CODE_ONLY, DIAL_GRANTED]) {
          setEgressFlag(flag);
          const dials: Dial[] = [];
          dialHooks(engine, dials, decorate);
          const answer = await testConnection(engine, host, 9);
          expect(String(dials[0]?.failure)).toContain(marker);
          expect([engine, host, answer.status, answer.body.code, answer.body.outcome, answer.body.error]).toEqual([
            engine,
            host,
            400,
            "CONFIG_ERROR",
            "not-sent",
            sentence,
          ]);
          expect(JSON.stringify(answer.body)).not.toContain(marker);
        }
      }

      // A health read that rejects with a refusal the service raised, changed in place.
      setEgressFlag(undefined);
      for (const engine of [DIAL_CODE_ONLY, DIAL_GRANTED]) {
        setHooks(engine, {
          open: () => Promise.resolve({ handle: {} }),
          close: () => Promise.resolve(),
          health: (...args: unknown[]) => {
            try {
              ((args[1] as OpenContext).socketEgress as SocketEgress).lookup("169.254.169.254");
            } catch (refusal) {
              decorate(refusal as Error);
              return Promise.reject(refusal);
            }
            return Promise.reject(new Error("the service answered a lookup for a link-local literal"));
          },
          execute: () => Promise.reject(new Error("no execute was planned")),
        });
        const answer = await testConnection(engine, "localhost", 9);
        expect(JSON.stringify(answer.body)).not.toContain(marker);
        expect(JSON.stringify(answer.body)).toContain(LINK_LOCAL_HOST);
      }
      expect(JSON.stringify([...error.mock.calls, ...warn.mock.calls])).not.toContain(marker);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });
});
