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
 * reads' `info`, `dbsize` and `client`, each recorded with the commands, the object reads' `scan` and `type`, `CONFIG`
 * and `FUNCTION` through `call`, the key walk's `pipeline` (its `DBSIZE` and `INFO cluster` batch and its `TYPE`
 * batch, each recorded in `pipelineBatches`), `quit` and `disconnect`.
 */
import type Redis from "ioredis";
import type { RedisOptions } from "ioredis";
import type { RedisDriver } from "../../src/client";

/**
 * `INFO cluster` on a cluster node: `cluster_enabled:1`, with the section's other pairs carried along so the read is
 * held on a real section rather than on one line (the legacy suite's `MOCK_CLUSTER_INFO`).
 */
export const CLUSTER_INFO = [
  "# Cluster",
  "cluster_enabled:1",
  "cluster_state:ok",
  "cluster_slots_assigned:16384",
  "cluster_known_nodes:3",
  "cluster_size:3",
  "",
].join("\n");

/** The same section on an ordinary server, which says `cluster_enabled:0`. */
export const PLAIN_CLUSTER_INFO = ["# Cluster", "cluster_enabled:0", "cluster_state:ok", ""].join("\n");

/** How a pipelined batch answers: each command's reply, each command failed, or no answer at all (a null `exec`). */
export type PipelineMode = "ok" | "error" | "null";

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

/**
 * One `FUNCTION LIST` entry in the flat RESP2 key/value shape ioredis hands back, measured on redis 8.10.0 against the
 * legacy object fixture: the nested `functions` value is the library's registered functions, present so a parser that
 * walks the top-level list two at a time without reading the keys takes it for a library name.
 */
export function libraryEntry(name: string, functions: readonly string[], code?: string): unknown[] {
  return [
    "library_name",
    name,
    "engine",
    "LUA",
    "functions",
    functions.map((registered) => ["name", registered, "description", null, "flags", []]),
    ...(code === undefined ? [] : ["library_code", code]),
  ];
}

/** The legacy fixture's library, byte for byte: what `FUNCTION LIST ... WITHCODE` answers for it. */
export const LEGACY_LIBRARY_CODE = [
  "#!lua name=libredb_probe",
  "local function echo_key(keys, args)",
  "  return redis.call('GET', keys[1])",
  "end",
  "local function ping(keys, args)",
  "  return 'pong'",
  "end",
  "redis.register_function('libredb_echo_key', echo_key)",
  "redis.register_function('libredb_ping', ping)",
].join("\n");

/** The fixture's second library, whose name differs from the first only in case. */
export const LEGACY_UPPER_LIBRARY_CODE = [
  "#!lua name=LIBREDB_PROBE",
  "local function upper_ping(keys, args)",
  "  return 'PONG'",
  "end",
  "redis.register_function('LIBREDB_UPPER_PING', upper_ping)",
].join("\n");

/**
 * What `FUNCTION LIST` answers: the two libraries, in the order redis 8.10.0 answered. The library dictionary is
 * case-sensitive, so `libredb_probe` and `LIBREDB_PROBE` coexist.
 */
const LEGACY_FUNCTION_LIST: unknown[] = [
  libraryEntry("libredb_probe", ["libredb_ping", "libredb_echo_key"]),
  libraryEntry("LIBREDB_PROBE", ["LIBREDB_UPPER_PING"]),
];

/**
 * What `FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE` answers: both libraries, since `LIBRARYNAME` is a
 * case-insensitive glob, and the wrong one first, since reply order is not part of the protocol.
 */
const LEGACY_FUNCTION_WITHCODE: unknown[] = [
  libraryEntry("LIBREDB_PROBE", ["LIBREDB_UPPER_PING"], LEGACY_UPPER_LIBRARY_CODE),
  libraryEntry("libredb_probe", ["libredb_ping", "libredb_echo_key"], LEGACY_LIBRARY_CODE),
];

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

/** The 1,000 keys under one grouping an overflowing `SCAN` adds: the walk's whole budget. */
const OVERFLOW_KEYS: readonly string[] = Array.from({ length: 1000 }, (_, index) => `bulk:${index}`);

/**
 * One page of a cursor walk over `keys`: an offset into the list stands for the hash-table cursor, and `MATCH` is
 * applied to the whole list before the page is cut. `*` is the one metacharacter honoured; every other is escaped.
 */
function scanPage(
  keys: readonly string[],
  cursor: string | number,
  args: readonly (string | number)[],
): [string, string[]] {
  const countIndex = args.indexOf("COUNT");
  const count = countIndex >= 0 ? Number(args[countIndex + 1]) : 10;
  const matchIndex = args.indexOf("MATCH");
  const pattern = matchIndex >= 0 ? String(args[matchIndex + 1]) : null;
  const matching =
    pattern === null
      ? keys
      : keys.filter((key) =>
          new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(key),
        );
  const start = Number(cursor);
  const next = start + count >= matching.length ? "0" : String(start + count);
  return [next, matching.slice(start, start + count)];
}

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

  /**
   * The keys `SCAN` walks in each numbered database, by the database the connection is in. Two databases and not one,
   * so a read of the session's database where the container's was asked is told apart: `report:daily` exists in
   * database 3 and nowhere else.
   */
  keysByDb: Record<number, string[]> = { 0: ["user:1", "user:2", "session:abc"], 3: ["report:daily"] };
  /** The value type of each key, anything absent a string: `session:abc` is a hash, as the legacy fixture writes it. */
  keyTypes: Record<string, string> = { "session:abc": "hash" };
  /** Keys whose `TYPE` the server refuses, as an ACL user without `+type` is refused. */
  readonly typeRefusals = new Set<string>();
  /** When set, `SCAN` rejects with a plain error of this message, whatever database it is in. */
  scanRefusal: string | null = null;
  /** When set, `SCAN` is refused with this server error reply, as an ACL user without `+scan` is refused. */
  scanReplyRefusal: string | null = null;
  /**
   * When true, `SCAN` answers a non-zero cursor and a page of the database's keys and 1,000 more under `bulk:`, a
   * keyspace larger than a 1,000-key walk can reach.
   */
  scanOverflows = false;
  /**
   * When set, `SCAN` walks these keys page by page: `COUNT` bounds a page, `MATCH` filters with `*` as its one
   * metacharacter, and a non-zero cursor (an offset into the list) comes back until the walk is spent.
   */
  scanPages: string[] | null = null;
  /** How many `SCAN` calls reached the server. */
  scanCalls = 0;
  /** The cursor and the arguments after it of every `SCAN` that reached the server, in order. */
  readonly scans: Array<{ cursor: string; args: (string | number)[] }> = [];
  /** When set, called as `SCAN` reaches the server, before it answers. */
  beforeScan: (() => void | Promise<void>) | null = null;
  /** When set, `CONFIG GET` answers this list instead of `databases` and the server's count. */
  configReply: unknown[] | null = null;
  /** When set, `CONFIG` rejects with this value (a server error reply or a driver failure). */
  configFailure: unknown = null;
  /** What `FUNCTION LIST` answers, and what it answers with `WITHCODE`. */
  functionList: unknown[] = LEGACY_FUNCTION_LIST;
  functionWithCode: unknown[] = LEGACY_FUNCTION_WITHCODE;
  /** When set, `FUNCTION` is refused with this sentence, as the relatives without the command refuse it. */
  functionRefusal: string | null = null;
  /** When set, `FUNCTION` rejects with this value as it is, as a driver rejects on a dropped connection. */
  functionFailure: unknown = null;
  /**
   * When set, every `FUNCTION` command is answered by this function of its arguments, or rejected with what it throws:
   * the object edit's reads and its `FUNCTION LOAD`, each a test's own server (the legacy suite's `mockCall`).
   */
  functionCall: ((args: readonly string[]) => unknown) | null = null;

  /** How the key walk's `TYPE` batch answers. */
  typePipeline: PipelineMode = "ok";
  /** How the key walk's `DBSIZE` and `INFO cluster` batch answers. */
  pagePipeline: PipelineMode = "ok";
  /** What that batch's `INFO cluster` answers: a refused section reaches a pipeline as a reply that is not text. */
  clusterInfo: unknown = PLAIN_CLUSTER_INFO;
  /** Every pipelined batch a client sent, by command name, in the order it sent them. */
  readonly pipelineBatches: string[][] = [];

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

  /** ioredis's `scan(cursor, ...args)`: one page of the walk of the database this connection is in. */
  async scan(cursor: string | number, ...args: (string | number)[]): Promise<[string, string[]]> {
    await this.server.beforeScan?.();
    if (this.state.disconnected) throw new Error("Connection is closed.");
    this.server.scanCalls += 1;
    this.server.scans.push({ cursor: String(cursor), args });
    if (this.server.scanRefusal !== null) throw new Error(this.server.scanRefusal);
    if (this.server.scanReplyRefusal !== null) throw replyError(this.server.scanReplyRefusal);
    if (this.server.scanPages !== null) return scanPage(this.server.scanPages, cursor, args);
    const keys = this.server.keysByDb[this.state.database] ?? [];
    if (this.server.scanOverflows) return ["42", [...keys, ...OVERFLOW_KEYS]];
    return ["0", keys];
  }

  /** ioredis's `type(key)`: the key's value type, or the server's refusal of the command. */
  async type(key: string): Promise<string> {
    if (this.state.disconnected) throw new Error("Connection is closed.");
    if (this.server.typeRefusals.has(key)) {
      throw replyError("NOPERM User probe has no permissions to run the 'type' command");
    }
    return this.server.keyTypes[key] ?? "string";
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

  /**
   * ioredis's `pipeline()`, for the two batches the key walk sends: `DBSIZE` with `INFO cluster`, and one `TYPE` per
   * key. Any other command throws, so a batch the package started sending is a red test rather than a page whose
   * replies are quietly absent. A batch holding `DBSIZE` answers by `pagePipeline`, the `TYPE` batch by `typePipeline`.
   */
  pipeline(): unknown {
    const commands: Array<{ name: string; args: string[] }> = [];
    const chain = {
      call: (command: string, ...args: string[]) => {
        if (command.toUpperCase() !== "TYPE") throw new Error(`unexpected pipelined command: ${command}`);
        commands.push({ name: "TYPE", args });
        return chain;
      },
      dbsize: () => {
        commands.push({ name: "DBSIZE", args: [] });
        return chain;
      },
      info: (section?: string) => {
        if (section !== "cluster") throw new Error(`unexpected pipelined INFO section: ${section}`);
        commands.push({ name: "INFO", args: ["cluster"] });
        return chain;
      },
      exec: async (): Promise<Array<[Error | null, unknown]> | null> => {
        if (this.state.disconnected) throw new Error("Connection is closed.");
        this.server.pipelineBatches.push(commands.map(({ name }) => name));
        const page = commands.some(({ name }) => name === "DBSIZE");
        const mode = page ? this.server.pagePipeline : this.server.typePipeline;
        if (mode === "null") return null;
        // A refused `TYPE` is that command's error in the batch, as a pipeline reports one.
        return Promise.all(
          commands.map(async ({ name, args }): Promise<[Error | null, unknown]> => {
            if (mode === "error") return [replyError("ERR pipeline command failed"), null];
            if (name === "DBSIZE") return [null, this.integerReply(42)];
            if (name === "INFO") return [null, this.server.clusterInfo];
            return this.type(args[0] as string).then(
              (type): [null, string] => [null, type],
              (error: Error): [Error, null] => [error, null],
            );
          }),
        );
      },
    };
    return chain;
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
    if (cmd === "CONFIG") {
      if (this.server.configFailure !== null) throw this.server.configFailure;
      return this.server.configReply ?? ["databases", String(this.server.databases)];
    }
    if (cmd === "FUNCTION") {
      if (this.server.functionCall !== null) return this.server.functionCall(args);
      if (this.server.functionFailure !== null) throw this.server.functionFailure;
      if (this.server.functionRefusal !== null) throw replyError(this.server.functionRefusal);
      // WITHCODE is the source read and LIST without it the listing; a real server answers them in different shapes.
      return args.some((arg) => arg.toUpperCase() === "WITHCODE")
        ? this.server.functionWithCode
        : this.server.functionList;
    }
    if (cmd === "SLOWLOG") {
      if (this.server.slowlogRefusal !== null) throw replyError(this.server.slowlogRefusal);
      return this.server.slowlog.slice(0, Number(args[1]));
    }
    if (cmd in this.server.replies) return this.server.replies[cmd];
    return null;
  }
}
