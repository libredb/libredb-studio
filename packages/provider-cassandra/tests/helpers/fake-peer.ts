/**
 * A fake Apache Cassandra node on 127.0.0.1 that speaks just enough of the native protocol (v4) for
 * `cassandra-driver` to connect, and that sends one malformed frame, or resets one connection, where a case asks for
 * it.
 * Nothing under src/ imports this file.
 *
 * The healthy part answers what the driver and the provider send on connect: a STARTUP at a version above v4 is
 * refused the way a v4-only node refuses it, so the driver negotiates down; OPTIONS is answered with no options,
 * STARTUP and REGISTER are READY; a query
 * that reads `system.local` gets one row of text columns; every other query gets an empty set of rows.
 *
 * Each case replaces one answer with a frame the driver cannot parse, or resets a connection:
 * - `truncated-error`: the answer to the first STARTUP is an ERROR frame whose 2-byte body cannot hold its error code.
 * - `truncated-auth`: the answer to the first STARTUP is an AUTHENTICATE frame whose string length runs past the body.
 * - `header-mismatch`: the answer to the first STARTUP is a v1 READY header (8 bytes) followed by a v4 header cut
 *   to 8 bytes, so the driver, which sizes every later header from the first byte it read, reads past it.
 * - `negotiation-cut`: the refusal of the first STARTUP, at a version above v4, is followed in the same write by the
 *   `truncated-error` frame, so the driver meets the unreadable frame while it is negotiating its version down.
 * - `unknown-stream`: the answer to the first STARTUP is a READY at stream id 32512, which the driver never allocated.
 * - `malformed-answer`: the node is healthy until a query whose text holds {@link MALFORMED_MARKER}, which gets the
 *   `truncated-error` frame; the queries after it are answered normally.
 * - `malformed-event`: the node is healthy until the case asks it to push a STATUS_CHANGE EVENT on the connection that
 *   registered for events, while no request is pending there; the event's address says 4 bytes and carries 2.
 * - `lost-connection`: the node is healthy until a query whose text holds {@link LOST_MARKER}, whose connection it
 *   resets instead of answering; it is the only connection the one-node cluster has open, so the driver's control
 *   connection opens a new one, and the case then watches for any other connection the driver opens.
 * - `lost-connection-repeated`: as `lost-connection`, three times on the same session, each after the driver has
 *   recovered from the one before.
 * - `lost-connection-disconnect`: as `lost-connection`, but every connection accepted after the reset gets each of its
 *   answers {@link SLOW_ANSWER_MS} late, and the provider is disconnected while the driver is still reconnecting.
 * - `lost-connection-in-connect`: the node resets the connection that carries the provider's identity read, the first
 *   statement `connect()` sends once the driver is connected, so `connect()` fails while the driver reconnects.
 * - `lost-connection-reinit-error`: as `lost-connection`, but the first `system.peers` read after the reset gets a
 *   server ERROR, so the driver's first attempt to reconnect fails and its scheduled retry succeeds.
 *
 * `runCassandraFrameCases` drives the package's real session through each case and returns what a caller saw, so the
 * same run can be made under Bun in the test process and under Node from a bundle of this file.
 */
import { type AddressInfo, createServer, type Socket } from "node:net";
import { CassandraSession } from "../../src/session";
import { openContext } from "./session";

const MALFORMED_MARKER = "malformed_frame_marker";
const LOST_MARKER = "lost_connection_marker";
/** A column only the provider's identity read selects (`CASSANDRA_IDENTITY_CQL`). */
const IDENTITY_MARKER = "gossip_generation";
const PEERS_QUERY = "SELECT * FROM system.peers";
/** How late `lost-connection-disconnect` answers on a connection accepted after the reset. */
const SLOW_ANSWER_MS = 300;
/** The console's call with no page bound, as every query of a case is sent. */
const EVERY_ROW = { unlimited: true } as const;

export const CASSANDRA_FRAME_CASES = [
  "truncated-error",
  "truncated-auth",
  "header-mismatch",
  "negotiation-cut",
  "unknown-stream",
  "malformed-answer",
  "malformed-event",
  "lost-connection",
  "lost-connection-repeated",
  "lost-connection-disconnect",
  "lost-connection-in-connect",
  "lost-connection-reinit-error",
] as const;
export type CassandraFrameCase = (typeof CASSANDRA_FRAME_CASES)[number];

const OPCODE = {
  error: 0x00,
  startup: 0x01,
  ready: 0x02,
  authenticate: 0x03,
  options: 0x05,
  supported: 0x06,
  query: 0x07,
  result: 0x08,
  register: 0x0b,
  event: 0x0c,
} as const;
const SERVER_ERROR = 0x0000;
const PROTOCOL_ERROR = 0x000a;
const VARCHAR = 0x000d;
const LOCAL_ROW: ReadonlyArray<readonly [string, string]> = [
  ["key", "local"],
  ["cluster_name", "fake cluster"],
  ["data_center", "datacenter1"],
  ["rack", "rack1"],
  ["release_version", "4.1.0"],
  ["partitioner", "org.apache.cassandra.dht.Murmur3Partitioner"],
];

function frame(version: number, streamId: number, opcode: number, body: Buffer): Buffer {
  const head = Buffer.alloc(9);
  head[0] = 0x80 | version;
  head.writeInt16BE(streamId, 2);
  head[4] = opcode;
  head.writeUInt32BE(body.length, 5);
  return Buffer.concat([head, body]);
}

function cqlString(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function int(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
}

/** A RESULT of kind Rows, every column text, under one global table spec. */
function rows(columns: readonly string[], values: ReadonlyArray<readonly string[]>): Buffer {
  const parts = [int(2), int(columns.length === 0 ? 0 : 0x0001), int(columns.length)];
  if (columns.length > 0) parts.push(cqlString("system"), cqlString("local"));
  for (const column of columns) parts.push(cqlString(column), Buffer.from([0x00, VARCHAR]));
  parts.push(int(values.length));
  for (const row of values) {
    for (const value of row) {
      const bytes = Buffer.from(value, "utf8");
      parts.push(int(bytes.length), bytes);
    }
  }
  return Buffer.concat(parts);
}

/** The frame a case sends instead of a parseable answer, at the version and stream of the frame it answers. */
function truncatedError(version: number, streamId: number): Buffer {
  return frame(version, streamId, OPCODE.error, Buffer.from([0x00, 0x00]));
}

/** A STATUS_CHANGE EVENT whose [inet] address says 4 bytes and carries 2, on the stream id the protocol gives events. */
function malformedEvent(version: number): Buffer {
  const cutAddress = Buffer.from([0x04, 127, 0]);
  return frame(version, -1, OPCODE.event, Buffer.concat([cqlString("STATUS_CHANGE"), cqlString("UP"), cutAddress]));
}

/** What the peer saw: every connection it accepted, and how many of them have closed. */
interface FakePeerLog {
  accepted: number;
  closed: number;
  queries: string[];
}

interface FakeCassandraPeer {
  readonly port: number;
  readonly log: FakePeerLog;
  /** Sends {@link malformedEvent} on the connection that registered for events. */
  pushMalformedEvent(): void;
  close(): Promise<void>;
}

async function startFakeCassandraPeer(mode: CassandraFrameCase): Promise<FakeCassandraPeer> {
  const log: FakePeerLog = { accepted: 0, closed: 0, queries: [] };
  const sockets = new Set<Socket>();
  let startupsAnswered = 0;
  let registered: Socket | null = null;
  /** Set once the node has reset a connection; the sockets accepted after it. */
  let reset = false;
  const acceptedAfterReset = new Set<Socket>();
  let peersErrorSent = false;

  const answer = (socket: Socket, version: number, streamId: number, opcode: number, body: Buffer): void => {
    if (opcode === OPCODE.startup && version > 4) {
      const message = `Invalid or unsupported protocol version (${version}); supported versions are (3/v3, 4/v4)`;
      const refusal = frame(4, streamId, OPCODE.error, Buffer.concat([int(PROTOCOL_ERROR), cqlString(message)]));
      socket.write(mode === "negotiation-cut" ? Buffer.concat([refusal, truncatedError(4, streamId)]) : refusal);
      return;
    }
    if (opcode === OPCODE.startup) {
      startupsAnswered += 1;
      if (startupsAnswered === 1 && mode === "truncated-error") {
        socket.write(truncatedError(version, streamId));
        return;
      }
      if (startupsAnswered === 1 && mode === "truncated-auth") {
        // AUTHENTICATE with a [string] whose 2-byte length says 4000 bytes, in a 3-byte body.
        socket.write(frame(version, streamId, OPCODE.authenticate, Buffer.from([0x0f, 0xa0, 0x41])));
        return;
      }
      if (startupsAnswered === 1 && mode === "header-mismatch") {
        const v1Ready = Buffer.from([0x81, 0x00, 0x00, OPCODE.ready, 0, 0, 0, 0]);
        const v4Cut = Buffer.from([0x84, 0x00, 0x00, 0x00, OPCODE.ready, 0, 0, 0]);
        socket.write(Buffer.concat([v1Ready, v4Cut]));
        return;
      }
      if (startupsAnswered === 1 && mode === "unknown-stream") {
        socket.write(frame(version, 32512, OPCODE.ready, Buffer.alloc(0)));
        return;
      }
      socket.write(frame(version, streamId, OPCODE.ready, Buffer.alloc(0)));
      return;
    }
    if (opcode === OPCODE.options) {
      // An empty [string multimap]: no options to advertise.
      socket.write(frame(version, streamId, OPCODE.supported, Buffer.from([0x00, 0x00])));
      return;
    }
    if (opcode === OPCODE.register) {
      registered = socket;
      socket.write(frame(version, streamId, OPCODE.ready, Buffer.alloc(0)));
      return;
    }
    if (opcode === OPCODE.query) {
      const text = body.subarray(4, 4 + body.readInt32BE(0)).toString("utf8");
      log.queries.push(text);
      if (text.includes(MALFORMED_MARKER)) {
        socket.write(truncatedError(version, streamId));
        return;
      }
      if (
        text.includes(LOST_MARKER) ||
        (mode === "lost-connection-in-connect" && !reset && text.includes(IDENTITY_MARKER))
      ) {
        reset = true;
        socket.resetAndDestroy();
        return;
      }
      if (mode === "lost-connection-reinit-error" && reset && !peersErrorSent && text === PEERS_QUERY) {
        peersErrorSent = true;
        const message = "The fake peer fails this read of system.peers";
        socket.write(frame(version, streamId, OPCODE.error, Buffer.concat([int(SERVER_ERROR), cqlString(message)])));
        return;
      }
      const result = text.includes("system.local")
        ? rows(
            LOCAL_ROW.map(([name]) => name),
            [LOCAL_ROW.map(([, value]) => value)],
          )
        : rows([], []);
      socket.write(frame(version, streamId, OPCODE.result, result));
      return;
    }
    const message = `The fake peer does not answer opcode ${opcode}`;
    socket.write(frame(version, streamId, OPCODE.error, Buffer.concat([int(PROTOCOL_ERROR), cqlString(message)])));
  };

  const server = createServer((socket) => {
    log.accepted += 1;
    sockets.add(socket);
    if (reset) acceptedAfterReset.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => {
      log.closed += 1;
      sockets.delete(socket);
    });
    let buffered = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 9) {
        const version = buffered[0] & 0x7f;
        const length = buffered.readUInt32BE(5);
        if (buffered.length < 9 + length) return;
        const streamId = buffered.readInt16BE(2);
        const opcode = buffered[4];
        const body = buffered.subarray(9, 9 + length);
        buffered = buffered.subarray(9 + length);
        if (mode === "lost-connection-disconnect" && acceptedAfterReset.has(socket)) {
          setTimeout(() => {
            if (!socket.destroyed) answer(socket, version, streamId, opcode, body);
          }, SLOW_ANSWER_MS);
          continue;
        }
        answer(socket, version, streamId, opcode, body);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    port: (server.address() as AddressInfo).port,
    log,
    pushMalformedEvent: () => {
      if (registered === null) throw new Error("No connection has registered for events on the fake peer");
      registered.write(malformedEvent(4));
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** How one case ended for its caller. */
export interface CassandraFrameOutcome {
  readonly name: CassandraFrameCase;
  /** The connect's outcome: "resolved", or the error's class name and message. */
  readonly connect: string;
  /** The outcome of the query that meets the case's failure, for `malformed-answer` and `lost-connection` only. */
  readonly malformedQuery: string | null;
  /**
   * The next query's outcome on the same provider, for `malformed-answer`, `malformed-event`, `lost-connection` and
   * `lost-connection-reinit-error`.
   */
  readonly nextQuery: string | null;
  /** For `lost-connection-repeated`: each lost query's outcome and the next query's, in order. */
  readonly losses: ReadonlyArray<{ readonly lost: string; readonly next: string }>;
  /**
   * Wall time from the start of the call that met the malformed frame to its settling; for `malformed-event`, from
   * the push of the event to the close of the connection that received it.
   */
  readonly settledMs: number;
  /** Connections the peer had accepted and seen closed when the call that meets the malformed frame started. */
  readonly acceptedBefore: number;
  readonly closedBefore: number;
  /** Connections the peer accepted and saw closed before the provider was disconnected. */
  readonly accepted: number;
  readonly closedBeforeDisconnect: number;
  /** Connections the peer accepted and saw closed a moment after the provider was disconnected. */
  readonly acceptedAfterDisconnect: number;
  readonly closedAfterDisconnect: number;
  /** Errors that reached the process instead of a caller while this case ran. */
  readonly uncaught: readonly string[];
}

/** The provider's read timeout in every case: what a frame the driver never finishes reading costs the caller. */
export const FAKE_PEER_READ_TIMEOUT_MS = 6_000;

async function settle(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
    return "resolved";
  } catch (error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : `thrown: ${String(error)}`;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * How long a case watches the peer after the provider is disconnected: a connection the driver dialled and no
 * longer owns would be accepted inside it, since the driver dials as soon as its version negotiation resumes.
 */
const AFTER_DISCONNECT_MS = 300;

/**
 * How long `lost-connection` waits, with the provider still connected, after the next query: past the driver's first
 * reconnection delay for a host whose connections were lost (1 s plus up to 15% jitter, `defaultReconnectionPolicy`),
 * so a reconnection still scheduled for that host would have dialled the peer inside it.
 */
const RECONNECTION_WATCH_MS = 1_500;

/**
 * How long `lost-connection-disconnect` watches the peer after the provider is disconnected: past the reconnection's
 * slowed answers (the version refusal, STARTUP, OPTIONS, the two topology reads and REGISTER, {@link SLOW_ANSWER_MS}
 * each), so a connection the reconnection would keep is open inside it.
 */
const SLOW_RECONNECTION_WATCH_MS = 2_500;

/** How many times `lost-connection-repeated` loses the session's connection. */
const REPEATED_LOSSES = 3;

/** Waits for a condition the peer can observe, up to a bound; the caller's assertions say what was not reached. */
async function waitFor(condition: () => boolean, boundMs: number): Promise<void> {
  const deadline = Date.now() + boundMs;
  while (!condition() && Date.now() < deadline) await sleep(10);
}

/** How long a case watches the peer after the provider is disconnected. */
function afterDisconnectMs(name: CassandraFrameCase): number {
  if (name === "lost-connection-disconnect") return SLOW_RECONNECTION_WATCH_MS;
  if (name === "malformed-answer" || name === "malformed-event") return 50;
  return AFTER_DISCONNECT_MS;
}

async function runCase(name: CassandraFrameCase): Promise<CassandraFrameOutcome> {
  const uncaught: string[] = [];
  const record = (error: unknown): void => {
    uncaught.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  };
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  const peer = await startFakeCassandraPeer(name);
  const provider = new CassandraSession(
    openContext(
      { host: "127.0.0.1", port: peer.port, localDataCenter: "datacenter1" },
      {},
      { statementTimeoutMs: FAKE_PEER_READ_TIMEOUT_MS },
    ),
  );
  try {
    let started = Date.now();
    const connect = await settle(() => provider.connect());
    let malformedQuery: string | null = null;
    let nextQuery: string | null = null;
    let acceptedBefore = 0;
    let closedBefore = 0;
    const midSession =
      name === "malformed-answer" ||
      name === "malformed-event" ||
      name === "lost-connection" ||
      name === "lost-connection-repeated" ||
      name === "lost-connection-disconnect" ||
      name === "lost-connection-reinit-error";
    const losses: { lost: string; next: string }[] = [];
    let queriesBefore = 0;
    if (midSession) {
      acceptedBefore = peer.log.accepted;
      closedBefore = peer.log.closed;
      queriesBefore = peer.log.queries.length;
      started = Date.now();
    }
    if (name === "malformed-answer") {
      malformedQuery = await settle(() => provider.query(`SELECT ${MALFORMED_MARKER} FROM system.local`, EVERY_ROW));
    }
    if (
      name === "lost-connection" ||
      name === "lost-connection-disconnect" ||
      name === "lost-connection-reinit-error"
    ) {
      malformedQuery = await settle(() => provider.query(`SELECT ${LOST_MARKER} FROM system.local`, EVERY_ROW));
    }
    if (name === "lost-connection-repeated") {
      for (let round = 0; round < REPEATED_LOSSES; round += 1) {
        const peersBefore = peer.log.queries.filter((query) => query === PEERS_QUERY).length;
        const lost = await settle(() => provider.query(`SELECT ${LOST_MARKER} FROM system.local`, EVERY_ROW));
        await waitFor(() => peer.log.queries.filter((query) => query === PEERS_QUERY).length > peersBefore, 3_000);
        await sleep(100);
        losses.push({ lost, next: await settle(() => provider.query("SELECT key FROM system.local", EVERY_ROW)) });
      }
    }
    if (name === "malformed-event") {
      // Nothing is pending on the connection that receives the event, so only its close shows the failure.
      peer.pushMalformedEvent();
      await waitFor(() => peer.log.closed > closedBefore, 3_000);
    }
    const settledMs = Date.now() - started;
    if (name === "lost-connection-disconnect") {
      // The control connection is still reconnecting through the slowed answers.
      await sleep(100);
    } else if (name === "lost-connection-reinit-error") {
      // The first reconnection fails on its system.peers read; the control connection's retry, about a second later
      // on the default reconnection policy, reads it again.
      await waitFor(
        () => peer.log.queries.slice(queriesBefore).filter((query) => query === PEERS_QUERY).length >= 2,
        3_000,
      );
      await sleep(100);
      nextQuery = await settle(() => provider.query("SELECT key FROM system.local", EVERY_ROW));
    } else if (!midSession) {
      // A closed connection reaches the peer as a close event a moment after the client closed it.
      await waitFor(() => peer.log.closed === peer.log.accepted, 2_000);
    } else if (name !== "lost-connection-repeated") {
      // (Each round of `lost-connection-repeated` has waited for this already.)
      // The driver's control connection reconnects as soon as its connection closes and reads the topology again
      // on the new one; the next query goes out once that read is answered and the host is back up.
      await waitFor(() => peer.log.queries.slice(queriesBefore).includes(PEERS_QUERY), 3_000);
      await sleep(100);
      nextQuery = await settle(() => provider.query("SELECT key FROM system.local", EVERY_ROW));
      if (name === "lost-connection") await sleep(RECONNECTION_WATCH_MS);
    }
    const accepted = peer.log.accepted;
    const closedBeforeDisconnect = peer.log.closed;
    await provider.disconnect();
    // Long enough for an error raised while the connections close to be counted against this case and, after a
    // failed connect or a lost connection, for a connection dialled after it to reach the peer.
    await sleep(afterDisconnectMs(name));
    return {
      name,
      connect,
      malformedQuery,
      nextQuery,
      losses,
      settledMs,
      acceptedBefore,
      closedBefore,
      accepted,
      closedBeforeDisconnect,
      acceptedAfterDisconnect: peer.log.accepted,
      closedAfterDisconnect: peer.log.closed,
      uncaught,
    };
  } finally {
    await peer.close();
    process.off("uncaughtException", record);
    process.off("unhandledRejection", record);
  }
}

/** Every case in order, one at a time, so an error that escapes is counted against the case that raised it. */
export async function runCassandraFrameCases(): Promise<CassandraFrameOutcome[]> {
  const outcomes: CassandraFrameOutcome[] = [];
  for (const name of CASSANDRA_FRAME_CASES) outcomes.push(await runCase(name));
  return outcomes;
}
