/**
 * A stand-in for ioredis, handed to the package as its driver (`RedisDriver`), never put in place of the module: the
 * legacy provider suite replaced `ioredis` with `mock.module`, and this is that double as a class over the same reply
 * tables, one server per test.
 *
 * `FakeRedisServer` is the server and the record of what reached it: the options each client was made with, the
 * database each client is in and whether it was closed, every command a client sent, and each client's `error`
 * listeners. Its members a test sets stand for a server or a driver that fails a certain way, each named for the
 * measured shape it reproduces. `driver` makes a client over it.
 *
 * A client models what the package reads of ioredis 5.11.1: `status` ("wait" until `connect`, "ready" after it, "end"
 * once closed), the `error` event, `connect` (the `db` option's own `SELECT`, whose refusal is only an event, and
 * `READONLY` under the `readOnly` option, whose refusal it swallows), `select`, `call` (a reply decoded) and
 * `callBuffer` (bulk and status strings as Buffers, an integer as its digits under `stringNumbers`), the monitoring
 * reads' `info`, `dbsize` and `client`, each recorded with the commands, `quit` and `disconnect`.
 */
import type Redis from "ioredis";
import type { RedisOptions } from "ioredis";
import type { RedisDriver } from "../../src/client";

/** A server error reply, shaped as ioredis 5.11.1 delivers one: `redis-errors` names it on its prototype. */
export function replyError(message: string): Error {
  const error = new Error(message);
  error.name = "ReplyError";
  return error;
}

/** The legacy suite's `INFO`: what `info()` and a typed `INFO` answer unless a test replaces `replies.INFO`. */
export const LEGACY_INFO = [
  "# Server",
  "redis_version:7.2.4",
  "uptime_in_seconds:86400",
  "maxclients:10000",
  "",
  "# Clients",
  "connected_clients:12",
  "",
  "# Memory",
  "used_memory:2048000",
  "used_memory_human:1.95MB",
  "maxmemory:0",
  "",
  "# Stats",
  "instantaneous_ops_per_sec:42",
  "keyspace_hits:900",
  "keyspace_misses:100",
  "",
].join("\n");

/**
 * The legacy suite's `CLIENT LIST`. `name=` is the connection name (empty until a client calls CLIENT SETNAME) and is
 * left blank on purpose, distinct from `user=`, the authenticated ACL user.
 */
const LEGACY_CLIENT_LIST =
  "id=1 addr=127.0.0.1:6379 name= db=0 flags=N cmd=get idle=5 user=studio\nid=2 addr=127.0.0.1:6380 name= db=0 flags=N cmd=set idle=10 user=default";

/**
 * The legacy suite's `SLOWLOG GET` entries: [id, timestamp, duration in microseconds, args, client address, client
 * name]. The second carries args that are not a list, which the reader writes as they are.
 */
const LEGACY_SLOWLOG: readonly unknown[] = Object.freeze([
  [1, 1700000000, 1500, ["GET", "user:1"], "127.0.0.1:6379", "app1"],
  [2, 1700000001, 2500, "HGETALL user:2", "127.0.0.1:6380", "app2"],
]);

/** The replies the legacy suite's double answered, by command. */
const DEFAULT_REPLIES: Readonly<Record<string, unknown>> = Object.freeze({
  GET: "hello-world",
  SET: "OK",
  KEYS: ["user:1", "user:2", "session:abc"],
  HGETALL: ["field1", "value1", "field2", "value2"],
  INFO: LEGACY_INFO,
  DEL: 1,
  PING: "PONG",
  DBSIZE: 42,
  SCAN: ["0", ["user:1", "user:2"]],
  TYPE: "string",
  ZRANGE: ["alice", "2500", "bob", "1200"],
  ZREVRANGE: ["bob", "1200"],
  ZRANGEBYSCORE: ["alice", "2500"],
  XRANGE: [
    ["1700000000000-0", ["type", "signup", "user", "alice"]],
    ["1700000000001-0", ["type", "login"]],
  ],
  XREVRANGE: [["1700000000001-0", ["type", "login"]]],
  HSCAN: ["0", ["field1", "value1", "field2", "value2"]],
  SSCAN: ["0", ["one", "two"]],
  ZSCAN: ["0", ["alice", "2500", "bob", "1200"]],
});

/** One client's state as the server sees it: the database it is in, and whether it was closed. */
export interface FakeClientState {
  database: number;
  disconnected: boolean;
}

/** The fake server every client of one test reaches. */
export class FakeRedisServer {
  /** What each command answers, a bigint standing for an integer past 2^53; a test replaces an entry. */
  readonly replies: Record<string, unknown> = { ...DEFAULT_REPLIES };
  /** Every (command, args) a client sent through `call` or `callBuffer`, upper-cased. */
  readonly calls: Array<{ command: string; args: string[] }> = [];
  /** Every options object a client was made with. */
  readonly options: RedisOptions[] = [];
  /** Each client's database and whether it was closed, in the order the clients were made. */
  readonly clients: FakeClientState[] = [];
  /** Each client's `error` listeners, in the order the clients connected. */
  readonly errorListeners: Array<Array<(error: Error) => void>> = [];
  /** The databases the server has: a `SELECT` past them is refused "ERR DB index is out of range". */
  databases = 16;

  /**
   * When set, `connect()` fails the way ioredis 5.11.1 fails it: every error in the list is emitted as an `error`
   * event, in order, and the promise then rejects with the plain "Connection is closed." (#1356).
   */
  connectFailure: Error[] | null = null;
  /** When set, `connect()` emits these as `error` events and then resolves, as a timed-out sign-in does. */
  connectEvents: Error[] = [];
  /** When set, `connect()` waits for this promise before it settles. */
  connectGate: Promise<void> | null = null;
  /** Server error replies to `SELECT`, and a driver error `SELECT` rejects with instead (a reply it could not read). */
  selectRefusal: string | null = null;
  selectFailure: Error | null = null;
  /** When set, `READONLY` is refused with this sentence, as a non-cluster server refuses it (#2031). */
  readonlyRefusal: string | null = null;
  /** When set, `DISCARD` and `PING` reject with these errors instead of answering (D75). */
  discardFailure: Error | null = null;
  pingFailure: Error | null = null;
  /** When set, called as a command reaches the server, before it answers: a test's way to act while it waits. */
  beforeCommand: ((command: string) => void | Promise<void>) | null = null;
  /** When set, `info()` rejects with a plain error of this message, as it does for an ACL user without `+info`. */
  infoRefusal: string | null = null;
  /** When set, called as `info()` reaches the server, before it answers, as `beforeCommand` is for a command. */
  beforeInfo: (() => void | Promise<void>) | null = null;
  /**
   * What `dbsize()` answers: an integer reply of 42 by default, handed over as the driver hands it (its digits under
   * `stringNumbers`); anything a test sets is handed over as it is.
   */
  dbsizeReply: unknown = undefined;
  /** What `CLIENT LIST` answers; null refuses it, as for an ACL user without `+client|list`. */
  clientList: string | null = LEGACY_CLIENT_LIST;
  /** The slow log `SLOWLOG GET <count>` answers the first `count` entries of, newest first. */
  slowlog: readonly unknown[] = LEGACY_SLOWLOG;
  /** When set, `SLOWLOG` is refused with this sentence, as for an ACL user without `+slowlog`. */
  slowlogRefusal: string | null = null;

  /** Makes a client over this server: the package's `RedisDriver`. */
  readonly driver: RedisDriver = (options) => new FakeRedis(this, options) as unknown as Redis;
}

/** One client of the fake server. */
class FakeRedis {
  status: "wait" | "ready" | "end" = "wait";
  /** Whether this connection has an open `MULTI`: per connection, as a real server tracks it (D75). */
  private inMulti = false;
  private readonly state: FakeClientState = { database: 0, disconnected: false };
  private readonly listeners: Array<(error: Error) => void> = [];

  constructor(
    private readonly server: FakeRedisServer,
    private readonly options: RedisOptions,
  ) {
    server.options.push(options);
    server.clients.push(this.state);
  }

  on(event: string, listener: (error: Error) => void): this {
    if (event === "error") this.listeners.push(listener);
    return this;
  }

  private emit(error: Error): void {
    for (const listener of this.listeners) listener(error);
  }

  async connect(): Promise<void> {
    this.server.errorListeners.push(this.listeners);
    if (this.server.connectGate !== null) await this.server.connectGate;
    if (this.server.connectFailure !== null) {
      for (const error of this.server.connectFailure) this.emit(error);
      this.status = "end";
      throw new Error("Connection is closed.");
    }
    for (const error of this.server.connectEvents) this.emit(error);
    // The real driver's connect handler: with the `db` option set, it sends a `SELECT` no caller awaits, and a refusal
    // of it is only an `error` event, the connection staying in database 0.
    const db = typeof this.options.db === "number" ? this.options.db : 0;
    if (db !== 0) await this.select(db).catch((error: Error) => this.emit(error));
    // The real driver's `ready` handler: with the `readOnly` option set, it sends `READONLY` on every (re)connect and
    // swallows a refusal itself (#2031).
    if (this.options.readOnly === true) await this.answer("READONLY").catch(() => undefined);
    this.status = "ready";
  }

  disconnect(): void {
    this.state.disconnected = true;
    this.status = "end";
  }

  async quit(): Promise<"OK"> {
    if (this.state.disconnected) throw new Error("Connection is closed.");
    this.disconnect();
    return "OK";
  }

  /** A server's `SELECT`: refused past the server's databases, in redis 8.10.0's words for `SELECT 99`. */
  async select(db: number): Promise<"OK"> {
    if (this.server.selectRefusal !== null) throw replyError(this.server.selectRefusal);
    if (this.server.selectFailure !== null) throw this.server.selectFailure;
    if (db >= this.server.databases) throw replyError("ERR DB index is out of range");
    this.state.database = db;
    return "OK";
  }

  /** An integer reply as ioredis hands it over: its digits under `stringNumbers`, a JS number otherwise. */
  private integerReply(value: number | bigint): number | string {
    return this.options.stringNumbers === true ? String(value) : Number(value);
  }

  private encodeReply(value: unknown, asBuffers: boolean): unknown {
    if (typeof value === "string") return asBuffers ? Buffer.from(value) : value;
    if (typeof value === "number" || typeof value === "bigint") return this.integerReply(value);
    if (Array.isArray(value)) return value.map((item) => this.encodeReply(item, asBuffers));
    return value;
  }

  async callBuffer(command: string, ...args: string[]): Promise<unknown> {
    return this.encodeReply(await this.answer(command, ...args), true);
  }

  async call(command: string, ...args: string[]): Promise<unknown> {
    return this.encodeReply(await this.answer(command, ...args), false);
  }

  /** ioredis's `info([section])`: the INFO text, decoded. */
  async info(section?: string): Promise<unknown> {
    if (this.state.disconnected) throw new Error("Connection is closed.");
    this.server.calls.push({ command: "INFO", args: section === undefined ? [] : [section] });
    await this.server.beforeInfo?.();
    if (this.state.disconnected) throw new Error("Connection is closed.");
    if (this.server.infoRefusal !== null) throw new Error(this.server.infoRefusal);
    return this.server.replies.INFO;
  }

  /** ioredis's `dbsize()`. */
  async dbsize(): Promise<unknown> {
    if (this.state.disconnected) throw new Error("Connection is closed.");
    this.server.calls.push({ command: "DBSIZE", args: [] });
    await this.server.beforeCommand?.("DBSIZE");
    return this.server.dbsizeReply === undefined ? this.integerReply(42) : this.server.dbsizeReply;
  }

  /** ioredis's `client(subcommand)`: `CLIENT LIST` answers the server's list, or its refusal. */
  async client(subcommand: string): Promise<unknown> {
    if (this.state.disconnected) throw new Error("Connection is closed.");
    this.server.calls.push({ command: "CLIENT", args: [subcommand] });
    await this.server.beforeCommand?.("CLIENT");
    if (subcommand !== "LIST") return "OK";
    if (this.server.clientList === null) {
      throw replyError("NOPERM User probe has no permissions to run the 'client|list' command");
    }
    return this.server.clientList;
  }

  /** The server's canned answer to one command, before the driver decodes it. */
  private async answer(command: string, ...args: string[]): Promise<unknown> {
    // A closed client fails every command without sending it, with ioredis's own sentence.
    if (this.state.disconnected) throw new Error("Connection is closed.");
    const cmd = command.toUpperCase();
    this.server.calls.push({ command: cmd, args });
    await this.server.beforeCommand?.(cmd);
    if (this.state.disconnected) throw new Error("Connection is closed.");
    if (cmd === "BOGUS") throw new Error("ERR unknown command 'BOGUS'");
    if (cmd === "MULTI") {
      this.inMulti = true;
      return "OK";
    }
    if (cmd === "DISCARD") {
      if (this.server.discardFailure !== null) throw this.server.discardFailure;
      if (!this.inMulti) throw replyError("ERR DISCARD without MULTI");
      this.inMulti = false;
      return "OK";
    }
    if (cmd === "SELECT" && !this.inMulti) return this.select(Number(args[0]));
    if (cmd === "READONLY") {
      if (this.server.readonlyRefusal !== null) throw new Error(this.server.readonlyRefusal);
      return "OK";
    }
    if (cmd === "PING" && this.server.pingFailure !== null) throw this.server.pingFailure;
    // Inside a `MULTI` the server answers "QUEUED" instead of the command's own reply and runs nothing.
    if (this.inMulti) return "QUEUED";
    if (cmd === "CONFIG") return ["databases", String(this.server.databases)];
    if (cmd === "SLOWLOG") {
      if (this.server.slowlogRefusal !== null) throw replyError(this.server.slowlogRefusal);
      return this.server.slowlog.slice(0, Number(args[1]));
    }
    if (cmd in this.server.replies) return this.server.replies[cmd];
    return null;
  }
}
