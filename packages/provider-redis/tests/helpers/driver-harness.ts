/**
 * The runtime harness of tests/integration/driver.test.ts: the package's BUILT bundle, its patched ioredis included,
 * against a local peer that speaks enough RESP for a connect and then answers as each case says. Ported from Studio's
 * legacy tests/integration/db/redis-driver-harness.ts at ee6a8a52f, its cases kept, through the record the bundle's
 * entry exports rather than Studio's provider class.
 *
 * The failures driven through it:
 *  - a reply the parser cannot hold: an array header no JS array can take (`*4294967296`), or arrays nested deeper
 *    than the stack, answered to a command, to the first command of a connect, or to the `SELECT` or the agent
 *    read-only proof an open sends after it;
 *  - on a TLS connection, one record the client cannot decrypt written under the TLS layer: in place of the answer to a
 *    command, to a connect or to a reconnect, with the socket kept open, or on an idle connection, then a reset or one
 *    more command;
 *  - a reset in place of the answer to a command, or on an idle connection before a command is sent;
 *  - on an object read's own connection, the same header answering its `SELECT` or its read, or a reset in place of
 *    the answer to its read;
 *  - in a numbered database, a reset or the same header in place of the answer to the `SELECT` ioredis sends itself
 *    to select that database again on the connection that follows a reset;
 *  - in a numbered database, a command sent after the connection that follows a reset opens and before it is ready,
 *    and that connection's `SELECT` of the database refused by the server, for good or only while the server is busy.
 *
 * Each case records what the call settled with, what the next command settled with, and every error that escaped a
 * call instead of reaching its caller (uncaughtException, unhandledRejection). The package logs nothing for an error
 * after the connect (its answer change A3), so a case that waited for the legacy provider's `[Redis]` warning waits
 * for what the warning announced instead: the peer's next connection, which is the client reconnecting.
 *
 * A call's failure is reported as `<kind>: <message>`, the kind the record's error carries for the host. The bundle's
 * entry comes as the first argument, `with-nested-reply` or `without-nested-reply` as the second, and the peer's
 * certificate and key in the environment (REDIS_HARNESS_TLS_CERT, REDIS_HARNESS_TLS_KEY). The nested reply cases
 * reproduce, without the patch, an allocation that does not stop growing, so they run only in a child its runtime
 * bounds in memory: the test runs them in the Node child under `--max-old-space-size=256` and leaves them out of the
 * Bun child, whose runtime takes no heap ceiling. The harness runs under Node, bundled for it, and under Bun; it prints
 * one JSON report on stdout.
 */
import net from "node:net";
import tls from "node:tls";
import { pathToFileURL } from "node:url";

/** The record as the bundle's entry exports it: the part of the provider record this harness calls. */
interface ProviderRecord {
  readonly impl: {
    open(ctx: object): Promise<{ handle: unknown }>;
    close(handle: unknown, ctx: object): Promise<void>;
    readonly console: { execute(handle: unknown, request: object, ctx: object): Promise<ExecuteAnswer> };
    readonly objects: { tree(handle: unknown, request: object, ctx: object): Promise<object> };
  };
}

interface ExecuteAnswer {
  readonly results: readonly {
    readonly columns: readonly { readonly name: string }[];
    next(limit: object): Promise<{ readonly rows: readonly (readonly unknown[])[] }>;
    close(): Promise<void>;
  }[];
}

const [, , entry, nestedReplyArgument] = process.argv;
if (
  entry === undefined ||
  (nestedReplyArgument !== "with-nested-reply" && nestedReplyArgument !== "without-nested-reply")
) {
  throw new Error("usage: driver-harness <the built bundle's entry> with-nested-reply|without-nested-reply");
}
/** Whether this child runs the nested reply cases: only a child bounded in memory does. */
const withNestedReply = nestedReplyArgument === "with-nested-reply";
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = (await import(pathToFileURL(entry).href)) as { default: ProviderRecord };

/** Every error that escaped a call instead of reaching its caller, in order. */
const escaped: string[] = [];
process.on("uncaughtException", (error) => escaped.push(`uncaughtException: ${error.message}`));
process.on("unhandledRejection", (reason) =>
  escaped.push(`unhandledRejection: ${reason instanceof Error ? reason.message : String(reason)}`),
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A TLS 1.2/1.3 application-data record of 16 bytes that no session key decrypts. */
const UNREADABLE_TLS_RECORD = Buffer.from("170303001000112233445566778899aabbccddeeff", "hex");
/** An array header for 2^32 elements: one more than a JS array can hold. */
const OVERSIZED_ARRAY_HEADER = "*4294967296\r\n";
/** 200000 arrays of one element, nested, around one integer: deeper than either runtime's stack. */
const DEEP_REPLY = Buffer.concat([Buffer.from("*1\r\n".repeat(200_000)), Buffer.from(":1\r\n")]);

/** The key the record's errors carry their kind under, the SDK's `PROVIDER_ERROR_KEY`. */
const PROVIDER_ERROR_KEY = Symbol.for("libredb.provider-error");

const POLICY = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** A call's context with `ms` left, its signal aborting then, as Studio's host builds it. */
function context(ms = 30_000): object {
  return { deadline: Date.now() + ms, signal: AbortSignal.timeout(ms), env: { get: () => undefined } };
}

interface PeerConnection {
  /** The socket RESP is spoken on: the TLS socket, or the TCP one for a plaintext peer. */
  readonly socket: net.Socket;
  /** The TCP socket under it, where a record can be written past the TLS layer. */
  readonly raw: net.Socket;
}

/** What the peer answers to one command: a reply, `silence`, or `undefined` for its default answer. */
type Answer = (command: string[], connection: PeerConnection) => string | Buffer | "silence" | undefined;

interface Peer {
  readonly port: number;
  readonly connections: PeerConnection[];
  answer: Answer;
  /** Resolves once the peer has accepted `count` connections in all, or after `ms`. */
  untilConnections(count: number, ms: number): Promise<void>;
  close(): void;
}

/** The complete RESP commands at the front of `buffer`, and the bytes after them. */
function readCommands(buffer: Buffer): [string[][], Buffer] {
  const commands: string[][] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const headerEnd = buffer.indexOf("\r\n", offset);
    if (headerEnd < 0) break;
    const count = Number(buffer.subarray(offset + 1, headerEnd).toString());
    let cursor = headerEnd + 2;
    const args: string[] = [];
    for (let i = 0; i < count; i++) {
      const lengthEnd = buffer.indexOf("\r\n", cursor);
      if (lengthEnd < 0) return [commands, buffer.subarray(offset)];
      const length = Number(buffer.subarray(cursor + 1, lengthEnd).toString());
      if (lengthEnd + 2 + length + 2 > buffer.length) return [commands, buffer.subarray(offset)];
      args.push(buffer.subarray(lengthEnd + 2, lengthEnd + 2 + length).toString());
      cursor = lengthEnd + 2 + length + 2;
    }
    commands.push(args);
    offset = cursor;
  }
  return [commands, buffer.subarray(offset)];
}

const bulk = (text: string) => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;

function defaultAnswer(command: string[]): string {
  const name = (command[0] ?? "").toUpperCase();
  if (name === "INFO") return bulk("# Server\r\nredis_version:8.10.2\r\nloading:0\r\n");
  if (name === "PING") return "+PONG\r\n";
  if (name === "GET") return bulk("value");
  if (name === "SCAN") return `*2\r\n${bulk("0")}*0\r\n`;
  if (name === "DBSIZE") return ":0\r\n";
  return "+OK\r\n";
}

/**
 * A local RESP peer. With `halfOpen`, it keeps its side of a connection open after the client ends its own, as a server
 * may, so the client's socket stays open until ioredis's disconnect timeout destroys it.
 */
async function startPeer(secure: boolean, halfOpen: boolean): Promise<Peer> {
  const connections: PeerConnection[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  const peer: Peer = {
    port: 0,
    connections,
    answer: () => undefined,
    untilConnections: async (count, ms) => {
      if (connections.length >= count) return;
      await Promise.race([new Promise<void>((resolve) => waiters.push({ count, resolve })), sleep(ms)]);
    },
    close: () => undefined,
  };
  const server = net.createServer({ allowHalfOpen: halfOpen }, (raw) => {
    const socket = secure
      ? new tls.TLSSocket(raw, {
          isServer: true,
          cert: process.env.REDIS_HARNESS_TLS_CERT,
          key: process.env.REDIS_HARNESS_TLS_KEY,
        })
      : raw;
    const connection = { socket, raw };
    connections.push(connection);
    for (const waiter of waiters.filter((entry) => connections.length >= entry.count)) waiter.resolve();
    // The peer's own sockets fail on purpose in these cases; their errors are the peer's, not the client's.
    socket.on("error", () => undefined);
    raw.on("error", () => undefined);
    let pending: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      let commands: string[][];
      [commands, pending] = readCommands(Buffer.concat([pending, chunk]));
      for (const command of commands) {
        const scripted = peer.answer(command, connection);
        if (scripted === "silence") continue;
        socket.write(scripted ?? defaultAnswer(command));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(peer, {
    port: (server.address() as net.AddressInfo).port,
    close: () => {
      for (const { raw } of connections) raw.destroy();
      server.close();
    },
  });
}

/** How a failure reads in the report: the kind the record's error carries for the host, and its message. */
function failureOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const carried = (error as unknown as Record<symbol, { kind?: unknown } | undefined>)[PROVIDER_ERROR_KEY];
  return `${carried?.kind === undefined ? error.constructor.name : String(carried.kind)}: ${error.message}`;
}

/** How a call settled: `ok <first row>`, `ok`, `<kind>: <message>`, or `pending` after `ms`. */
async function settle(ms: number, run: () => Promise<{ rows: unknown[] } | void>): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(`pending after ${ms} ms`), ms);
  });
  try {
    return await Promise.race([
      run().then((answer) => (answer ? `ok ${JSON.stringify(answer.rows[0])}` : "ok")),
      pending,
    ]);
  } catch (error) {
    return failureOf(error);
  } finally {
    clearTimeout(timer);
  }
}

/** One session of the record, opened on the peer, and the calls a case makes on it. */
class Session {
  private handle: unknown;

  constructor(
    private readonly connection: object,
    private readonly tls: object | undefined,
    private readonly policy: object,
  ) {}

  /** Opens the session; the record answers no connected flag, so an open is the call a case settles. */
  async open(): Promise<void> {
    const opened = await record.impl.open({
      ...context(5_000),
      engine: "redis",
      connectionId: "redis-driver-harness",
      connection: this.connection,
      ...(this.tls === undefined ? {} : { tls: this.tls }),
      egress: { blocksPrivateHosts: false, source: "default" },
      trust: { certificates: [] },
      policy: this.policy,
    });
    this.handle = opened.handle;
  }

  /** One console command, its first row keyed by its columns. */
  async query(statement: string): Promise<{ rows: unknown[] }> {
    const answer = await record.impl.console.execute(this.handle, { statement, page: { unlimited: true } }, context());
    const [result] = answer.results;
    if (result === undefined) return { rows: [] };
    const batch = await result.next({
      maxRows: 10,
      maxBytes: 65_536,
      measure: (row: unknown) => JSON.stringify(row).length,
    });
    await result.close();
    const names = result.columns.map((column) => column.name);
    return { rows: batch.rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]]))) };
  }

  /** One tree request, answered as one row. */
  async tree(request: object): Promise<{ rows: unknown[] }> {
    return { rows: [await record.impl.objects.tree(this.handle, request, context())] };
  }

  async close(): Promise<void> {
    if (this.handle !== undefined) await record.impl.close(this.handle, context());
  }
}

/** One case's outcome, as the report carries it. */
export interface CaseReport {
  readonly name: string;
  /** What the call the fault answered settled with (the command, or the open). */
  readonly call: string;
  /** What the next command on the same session settled with, when the case sends one. */
  readonly next?: string;
  /** How many times the peer received the command the fault answered, when the case counts it. */
  readonly delivered?: number;
  /** The database the next command ran in, by the last `SELECT` its connection received, when the case reads it. */
  readonly database?: string;
  readonly escaped: string[];
}

/** What a case changes on the session it opens: connection fields, the open's policy, and a half-open peer. */
interface Opening {
  readonly fields?: object;
  readonly policy?: object;
  readonly halfOpen?: boolean;
}

async function runCase(
  name: string,
  secure: boolean,
  body: (session: Session, peer: Peer) => Promise<Omit<CaseReport, "name" | "escaped">>,
  opening: Opening = {},
): Promise<CaseReport> {
  escaped.length = 0;
  const peer = await startPeer(secure, opening.halfOpen ?? false);
  // `require` encrypts without checking the peer's certificate, which names no host of this machine.
  const session = new Session(
    { host: "127.0.0.1", port: peer.port, ...opening.fields },
    secure ? { mode: "require" } : undefined,
    opening.policy ?? POLICY,
  );
  try {
    const outcome = await body(session, peer);
    // A second socket error lands after the call settles, so the case waits before it reads the record.
    await sleep(300);
    return { name, ...outcome, escaped: [...escaped] };
  } finally {
    // Bounded: a connection left waiting never answers the QUIT a close sends.
    await settle(2_000, () => session.close());
    peer.close();
  }
}

/** Answers the first command named `name` with `reply`, once, and every other command with the default answer. */
function onFirst(name: string, reply: string | Buffer): Answer {
  let sent = false;
  return (command) => {
    if (sent || (command[0] ?? "").toUpperCase() !== name) return undefined;
    sent = true;
    return reply;
  };
}

async function replyCase(name: string, reply: string | Buffer): Promise<CaseReport> {
  return runCase(name, false, async (session, peer) => {
    await session.open();
    peer.answer = onFirst("GET", reply);
    const call = await settle(4_000, () => session.query("GET k"));
    const next = await settle(4_000, () => session.query("PING"));
    return { call, next };
  });
}

/**
 * The opening under which an open sends `step` after the sign-in: the `SELECT` of numbered database 1, or the
 * `HELLO 2` that opens the agent read-only profile's proof.
 */
function stepOpening(step: "SELECT" | "HELLO"): Opening {
  return step === "SELECT"
    ? { fields: { database: "1" } }
    : { fields: { user: "agent" }, policy: { ...POLICY, readOnly: true, sendsStatements: true } };
}

/** Answers a command an open sends after the sign-in with `reply`. */
async function connectStepCase(name: string, step: "SELECT" | "HELLO", reply: string | Buffer): Promise<CaseReport> {
  return runCase(
    name,
    false,
    async (session, peer) => {
      peer.answer = onFirst(step, reply);
      return { call: await settle(4_000, () => session.open()) };
    },
    stepOpening(step),
  );
}

/**
 * Writes the unreadable record where an answer to `name` belongs, once, and keeps the socket open: nothing but the
 * record tells the client that this connection cannot answer the command any more.
 */
function recordFor(name: string): Answer {
  let sent = false;
  return (command, { raw }) => {
    if (sent || (command[0] ?? "").toUpperCase() !== name) return undefined;
    sent = true;
    raw.write(UNREADABLE_TLS_RECORD);
    return "silence";
  };
}

/** Writes the unreadable record in place of the answer to a command an open sends after the sign-in. */
async function recordStepCase(name: string, step: "SELECT" | "HELLO"): Promise<CaseReport> {
  return runCase(
    name,
    true,
    async (session, peer) => {
      peer.answer = recordFor(step);
      return { call: await settle(4_000, () => session.open()) };
    },
    stepOpening(step),
  );
}

/** Writes the unreadable record on the session's idle connection, then `then` follows it. */
async function idleRecordCase(name: string, then: "reset" | "command"): Promise<CaseReport> {
  return runCase(name, true, async (session, peer) => {
    await session.open();
    const { raw } = peer.connections[peer.connections.length - 1];
    raw.write(UNREADABLE_TLS_RECORD);
    await sleep(150);
    if (then === "reset") {
      raw.resetAndDestroy();
      await sleep(300);
      return { call: "ok", next: await settle(4_000, () => session.query("PING")) };
    }
    return { call: await settle(4_000, () => session.query("PING")) };
  });
}

/** Counts the `name` commands the peer receives, and answers each as `answer` says. */
function counting(name: string, answer: Answer): { answer: Answer; count: () => number } {
  let count = 0;
  return {
    answer: (command, connection) => {
      if ((command[0] ?? "").toUpperCase() === name) count++;
      return answer(command, connection);
    },
    count: () => count,
  };
}

/** The one JSON line the harness prints: the runtime it ran under, and every case in order. */
export interface DriverReport {
  readonly runtime: "bun" | "node";
  readonly cases: CaseReport[];
}

const cases: CaseReport[] = [];
cases.push(await replyCase("oversized array header", OVERSIZED_ARRAY_HEADER));
if (withNestedReply) cases.push(await replyCase("deeply nested reply", DEEP_REPLY));
cases.push(
  await runCase("oversized array header while connecting", false, async (session, peer) => {
    peer.answer = () => OVERSIZED_ARRAY_HEADER;
    return { call: await settle(4_000, () => session.open()) };
  }),
);
cases.push(await connectStepCase("oversized array header answering SELECT", "SELECT", OVERSIZED_ARRAY_HEADER));
if (withNestedReply) cases.push(await connectStepCase("deeply nested reply answering SELECT", "SELECT", DEEP_REPLY));
cases.push(
  await connectStepCase("oversized array header answering the read-only proof", "HELLO", OVERSIZED_ARRAY_HEADER),
);
if (withNestedReply) {
  cases.push(await connectStepCase("deeply nested reply answering the read-only proof", "HELLO", DEEP_REPLY));
}
cases.push(await idleRecordCase("unreadable TLS record then reset", "reset"));
cases.push(await idleRecordCase("unreadable TLS record then a command", "command"));
cases.push(
  await runCase("unreadable TLS record while connecting, then reset", true, async (session, peer) => {
    peer.answer = (_command, { raw }) => {
      raw.write(UNREADABLE_TLS_RECORD);
      setTimeout(() => raw.resetAndDestroy(), 150);
      return "silence";
    };
    return { call: await settle(4_000, () => session.open()) };
  }),
);
cases.push(
  await runCase("unreadable TLS record while a command waits", true, async (session, peer) => {
    await session.open();
    const get = counting("GET", recordFor("GET"));
    peer.answer = get.answer;
    const call = await settle(4_000, () => session.query("GET k"));
    const next = await settle(4_000, () => session.query("PING"));
    return { call, next, delivered: get.count() };
  }),
);
cases.push(
  await runCase("unreadable TLS record while connecting", true, async (session, peer) => {
    peer.answer = recordFor("INFO");
    return { call: await settle(4_000, () => session.open()) };
  }),
);
cases.push(await recordStepCase("unreadable TLS record answering SELECT", "SELECT"));
cases.push(await recordStepCase("unreadable TLS record answering the read-only proof", "HELLO"));

cases.push(
  await runCase(
    "unreadable TLS record then reset while the connection closes",
    true,
    async (session, peer) => {
      await session.open();
      const { raw } = peer.connections[peer.connections.length - 1];
      raw.write(UNREADABLE_TLS_RECORD);
      // The record closes the connection: the client ends its side, and the peer keeps its own open, then resets it.
      await sleep(300);
      raw.resetAndDestroy();
      await sleep(300);
      return { call: "ok", next: await settle(8_000, () => session.query("PING")) };
    },
    { halfOpen: true },
  ),
);
cases.push(
  await runCase(
    "unreadable TLS record, then a command sent while the client reconnects",
    true,
    async (session, peer) => {
      await session.open();
      const get = counting("GET", () => undefined);
      // The next connection's first CLIENT SETINFO is answered by the record too, so it closes before it is ready.
      const recordOnClient = recordFor("CLIENT");
      peer.answer = (command, connection) => recordOnClient(command, connection) ?? get.answer(command, connection);
      peer.connections[peer.connections.length - 1].raw.write(UNREADABLE_TLS_RECORD);
      // The client reconnecting is the sign that it read the record.
      await peer.untilConnections(2, 4_000);
      const call = await settle(8_000, () => session.query("GET k"));
      return { call, delivered: get.count() };
    },
  ),
);
cases.push(
  await runCase("reset while a command waits", true, async (session, peer) => {
    await session.open();
    let sent = false;
    const get = counting("GET", (command, { raw }) => {
      if (sent || (command[0] ?? "").toUpperCase() !== "GET") return undefined;
      sent = true;
      raw.resetAndDestroy();
      return "silence";
    });
    peer.answer = get.answer;
    const call = await settle(4_000, () => session.query("GET k"));
    const next = await settle(4_000, () => session.query("PING"));
    return { call, next, delivered: get.count() };
  }),
);

cases.push(
  await runCase("reset, then a command sent while the client reconnects", true, async (session, peer) => {
    await session.open();
    const get = counting("GET", () => undefined);
    peer.answer = get.answer;
    peer.connections[peer.connections.length - 1].raw.resetAndDestroy();
    // The client reconnecting is the sign that it read the reset, so the command is not written to that connection.
    await peer.untilConnections(2, 4_000);
    const call = await settle(8_000, () => session.query("GET k"));
    return { call, delivered: get.count() };
  }),
);

/** The key groupings of one database, read on an object read's connection of its own. */
function listKeys(session: Session, database: string): Promise<{ rows: unknown[] }> {
  return session.tree({ action: "list", container: [database], kind: "keyspace" });
}

cases.push(
  await runCase("oversized array header answering an object read's SELECT", false, async (session, peer) => {
    await session.open();
    peer.answer = onFirst("SELECT", OVERSIZED_ARRAY_HEADER);
    return { call: await settle(4_000, () => listKeys(session, "1")) };
  }),
);
cases.push(
  await runCase("oversized array header answering an object read", false, async (session, peer) => {
    await session.open();
    peer.answer = onFirst("SCAN", OVERSIZED_ARRAY_HEADER);
    return { call: await settle(4_000, () => listKeys(session, "0")) };
  }),
);
cases.push(
  await runCase("reset while an object read waits", false, async (session, peer) => {
    await session.open();
    let sent = false;
    const scan = counting("SCAN", (command, { raw }) => {
      if (sent || (command[0] ?? "").toUpperCase() !== "SCAN") return undefined;
      sent = true;
      raw.resetAndDestroy();
      return "silence";
    });
    peer.answer = scan.answer;
    return { call: await settle(4_000, () => listKeys(session, "0")), delivered: scan.count() };
  }),
);

/**
 * In database 1, resets the session's idle connection; on the connection that follows, answers the first `SELECT`
 * with `reply` (or resets the connection when `reply` is `reset`), then reads which database the next `GET` ran in.
 * The `SELECT` it answers is one ioredis sends itself for its `db` option, with no caller awaiting it, as each
 * connection opens and before its ready check.
 */
async function reselectCase(name: string, reply: string | "reset"): Promise<CaseReport> {
  return runCase(
    name,
    false,
    async (session, peer) => {
      await session.open();
      const selected = new Map<PeerConnection, string>();
      let faulted = false;
      let database: string | undefined;
      let reachedNext: () => void = () => undefined;
      const next = new Promise<void>((resolve) => (reachedNext = resolve));
      peer.answer = (command, connection) => {
        const verb = (command[0] ?? "").toUpperCase();
        const index = peer.connections.indexOf(connection);
        if (verb === "SELECT" && index === 1 && !faulted) {
          faulted = true;
          if (reply !== "reset") return reply;
          connection.raw.resetAndDestroy();
          return "silence";
        }
        if (verb === "SELECT") selected.set(connection, command[1] ?? "");
        // The SELECT that puts the connection after the faulted one back in database 1, sent before its ready check:
        // the escape, if any, has been recorded, and a command sent now waits for that connection to be ready.
        if (verb === "SELECT" && index > 1) reachedNext();
        if (verb === "GET") database = selected.get(connection) ?? "0";
        return undefined;
      };
      peer.connections[0].raw.resetAndDestroy();
      await Promise.race([next, sleep(8_000)]);
      const call = await settle(4_000, () => session.query("GET k"));
      return { call, ...(database === undefined ? {} : { database }) };
    },
    { fields: { database: "1" } },
  );
}

cases.push(await reselectCase("reset while the reconnect's own SELECT of database 1 waits", "reset"));
cases.push(
  await reselectCase(
    "oversized array header answering the reconnect's own SELECT of database 1",
    OVERSIZED_ARRAY_HEADER,
  ),
);
cases.push(
  await runCase("reset while an object read selects its database again after a reset", false, async (session, peer) => {
    await session.open();
    let scanReset = false;
    let selectReset = false;
    peer.answer = (command, connection) => {
      const verb = (command[0] ?? "").toUpperCase();
      const index = peer.connections.indexOf(connection);
      // The object read's own connection, in database 1: its SCAN is reset, and the SELECT ioredis then sends itself
      // as the next connection opens is reset too, while the read's next command waits for a connection that is ready.
      if (verb === "SCAN" && index === 1 && !scanReset) {
        scanReset = true;
        connection.raw.resetAndDestroy();
        return "silence";
      }
      if (verb === "SELECT" && index === 2 && !selectReset) {
        selectReset = true;
        connection.raw.resetAndDestroy();
        return "silence";
      }
      return undefined;
    };
    const call = await settle(8_000, async () => {
      const { rows } = await session.tree({ action: "count", container: ["1"] });
      return { rows: [(rows[0] as { counts: unknown }).counts] };
    });
    const next = await settle(4_000, () => session.query("PING"));
    return { call, next };
  }),
);

cases.push(
  await runCase(
    "a command sent after the reconnect opens and before it is ready, in database 1",
    false,
    async (session, peer) => {
      await session.open();
      const selected = new Map<PeerConnection, string>();
      let database: string | undefined;
      let answerReadyCheck: () => void = () => undefined;
      let reachedReadyCheck: () => void = () => undefined;
      const readyCheck = new Promise<void>((resolve) => (reachedReadyCheck = resolve));
      peer.answer = (command, connection) => {
        const verb = (command[0] ?? "").toUpperCase();
        if (verb === "SELECT") selected.set(connection, command[1] ?? "");
        // The ready check of the connection after the reset is held: the client is connected and not yet ready.
        if (verb === "INFO" && peer.connections.indexOf(connection) === 1) {
          answerReadyCheck = () => connection.socket.write(defaultAnswer(command));
          reachedReadyCheck();
          return "silence";
        }
        if (verb === "GET") database = selected.get(connection) ?? "0";
        return undefined;
      };
      peer.connections[0].raw.resetAndDestroy();
      await Promise.race([readyCheck, sleep(4_000)]);
      const call = settle(4_000, () => session.query("GET k"));
      // The command reaches the driver's offline queue without any I/O, so it is queued once a timer fires.
      await sleep(20);
      answerReadyCheck();
      return { call: await call, ...(database === undefined ? {} : { database }) };
    },
    { fields: { database: "1" } },
  ),
);

/**
 * In database 1, resets the session's idle connection; the server answers the `SELECT` ioredis sends itself on the
 * connection that follows with `reply` once a `GET` waits for that connection to be ready, and every later connection's
 * `SELECT` with `later`. Then sends the next `GET`, which opens the session's client again within its own call.
 */
async function refusedReselectCase(name: string, reply: string, later: string | undefined): Promise<CaseReport> {
  return runCase(
    name,
    false,
    async (session, peer) => {
      await session.open();
      const selected = new Map<PeerConnection, string>();
      let database: string | undefined;
      // Every GET after the first connection that ran in database 0, or anywhere before the refusal was answered.
      let ran = 0;
      // The answers of the connection after the reset are held from its SELECT on, the ready check's with them, so the
      // client is connected and not yet ready; `refuse` writes them in order, the SELECT's first.
      let held: string[] | undefined;
      let refuse: () => void = () => undefined;
      let reachedSelect: () => void = () => undefined;
      const select = new Promise<void>((resolve) => (reachedSelect = resolve));
      peer.answer = (command, connection) => {
        const index = peer.connections.indexOf(connection);
        if (index === 0) return undefined;
        const verb = (command[0] ?? "").toUpperCase();
        if (index === 1 && held !== undefined) {
          held.push(defaultAnswer(command));
          return "silence";
        }
        if (verb === "SELECT" && index === 1) {
          held = [reply];
          refuse = () => connection.socket.write((held ?? []).join(""));
          reachedSelect();
          return "silence";
        }
        if (verb === "SELECT" && later !== undefined) return later;
        if (verb === "SELECT") selected.set(connection, command[1] ?? "");
        if (verb === "GET") {
          ran += 1;
          database = selected.get(connection) ?? "0";
        }
        return undefined;
      };
      peer.connections[0].raw.resetAndDestroy();
      await Promise.race([select, sleep(4_000)]);
      const call = settle(4_000, () => session.query("GET k"));
      // The command reaches the driver's offline queue without any I/O, so it is queued once a timer fires.
      await sleep(20);
      refuse();
      const settled = await call;
      const delivered = ran;
      const next = await settle(4_000, () => session.query("GET k"));
      return { call: settled, next, delivered, ...(database === undefined ? {} : { database }) };
    },
    { fields: { database: "1" } },
  );
}

cases.push(
  await refusedReselectCase(
    "the server refuses the reconnect's SELECT of database 1",
    "-ERR DB index is out of range\r\n",
    "-ERR DB index is out of range\r\n",
  ),
);
cases.push(
  await refusedReselectCase(
    "the server answers the reconnect's SELECT of database 1 with BUSY, then selects it again",
    "-BUSY Redis is busy running a script. You can only call SCRIPT KILL or SHUTDOWN NOSAVE.\r\n",
    undefined,
  ),
);

const report: DriverReport = { runtime: typeof Bun === "undefined" ? "node" : "bun", cases };
console.log(JSON.stringify(report));
process.exit(0);
