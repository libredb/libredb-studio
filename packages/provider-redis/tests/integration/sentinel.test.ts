/**
 * A Sentinel connection (#2314) over the real ioredis from the workspace install and in-process RESP peers on loopback
 * (tests/helpers/resp-peer.ts): one peer stands for a sentinel and answers `SENTINEL get-master-addr-by-name` with
 * another peer's address, which stands for the master. What the stand-in driver cannot show is held here, because the
 * real driver's SentinelConnector decides whom it dials and what it sends: the master the sentinel names answers the
 * console, the sentinels' own login reaches the sentinel and the master's never does, a sentinel a sentinel reports is
 * never dialled, every sentinel down is the open's failure, and after a failover the session's next command reaches the
 * master the sentinel names then.
 *
 * Every wait is on a reply a peer gives or on the driver's own reconnect, never a timer of the test's.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { ConnectionError, toThrown } from "../../src/kinds";
import { closeRedisSession, executeRedis, openRedisSession, type RedisSession } from "../../src/session";
import { ioredisDriver } from "../../src/wire";
import { answerRows } from "../helpers/answer-rows";
import { testCall } from "../helpers/call";
import { carries } from "../helpers/carried-text";
import { redisInput, type RedisOverrides } from "../helpers/connection";
import { type RespHandler, RespPeer } from "../helpers/resp-peer";

const MASTER_GROUP = "mymaster";

let peers: RespPeer[] = [];
let session: RedisSession | undefined;

afterEach(async () => {
  if (session !== undefined) await closeRedisSession(session);
  session = undefined;
  await Promise.all(peers.map((peer) => peer.close()));
  peers = [];
});

async function peer(handler: RespHandler): Promise<RespPeer> {
  const started = await RespPeer.start(handler);
  peers.push(started);
  return started;
}

/** A master peer that answers `GET <key>` with its own name and the key. */
function master(name: string): Promise<RespPeer> {
  return peer((words) => (words[0]?.toUpperCase() === "GET" ? `${name}:${words[1]}` : undefined));
}

/**
 * A sentinel peer naming the master at the port `masterPort` answers when asked, `SENTINEL sentinels` naming
 * `reported` where given, and `AUTH` answered by `auth` where given.
 */
function sentinel(
  masterPort: () => number,
  options: { readonly reported?: number; readonly auth?: RespHandler } = {},
): Promise<RespPeer> {
  return peer((words) => {
    const command = words[0]?.toUpperCase();
    if (command === "AUTH" && options.auth !== undefined) return options.auth(words);
    if (command !== "SENTINEL") return undefined;
    const subcommand = words[1]?.toLowerCase();
    if (subcommand === "get-master-addr-by-name") {
      // The peer reads an undefined or null answer as its own, so the nil reply is held in a promise.
      return words[2] === MASTER_GROUP ? ["127.0.0.1", String(masterPort())] : Promise.resolve(null);
    }
    if (subcommand === "sentinels" && options.reported !== undefined) {
      return [["name", "reported", "ip", "127.0.0.1", "port", String(options.reported), "flags", "sentinel"]];
    }
    return undefined;
  });
}

/** The options of a Sentinel connection asking `sentinels` for the master group, with `overrides`. */
function sentinelOptions(sentinels: readonly RespPeer[], overrides: RedisOverrides = {}) {
  return buildRedisConnectionOptions(
    redisInput({
      host: undefined,
      port: undefined,
      topology: "sentinel",
      masterName: MASTER_GROUP,
      sentinelNodes: sentinels.map(({ port }) => `127.0.0.1:${port}`).join(","),
      ...overrides,
    }),
  );
}

async function get(on: RedisSession, key: string): Promise<unknown> {
  return (await answerRows(await executeRedis(on, `GET ${key}`, testCall()))).rows;
}

describe("a Sentinel connection over the real driver (#2314)", () => {
  test("the console runs on the master the sentinel names, and the sentinel is asked for the configured group", async () => {
    const primary = await master("primary");
    const watcher = await sentinel(() => primary.port);
    session = await openRedisSession(ioredisDriver, sentinelOptions([watcher]), false, testCall());
    expect(await get(session, "k")).toEqual([{ result: "primary:k" }]);
    expect(watcher.sent("SENTINEL")).toContainEqual(["sentinel", "get-master-addr-by-name", MASTER_GROUP]);
    expect(primary.sent("GET")).toEqual([["GET", "k"]]);
  });

  test("the sentinels sign in with their own login, the master with its own, and neither password reaches the other", async () => {
    const password = randomUUID();
    const sentinelPassword = randomUUID();
    const user = "app";
    const sentinelUser = "watcher";
    const primary = await master("primary");
    const watcher = await sentinel(() => primary.port);
    session = await openRedisSession(
      ioredisDriver,
      sentinelOptions([watcher], { user, password, sentinelUser, sentinelPassword }),
      false,
      testCall(),
    );
    expect(await get(session, "k")).toEqual([{ result: "primary:k" }]);
    expect(watcher.sent("AUTH")).not.toHaveLength(0);
    for (const auth of watcher.sent("AUTH")) expect(auth).toEqual(["auth", "watcher", sentinelPassword]);
    expect(primary.sent("AUTH")).toEqual([["auth", "app", password]]);
    expect(watcher.commands.flat()).not.toContain(password);
    expect(primary.commands.flat()).not.toContain(sentinelPassword);
  });

  test("a connection that sets no Sentinel password sends the sentinels no AUTH, not the master's password", async () => {
    const password = randomUUID();
    const primary = await master("primary");
    const watcher = await sentinel(() => primary.port);
    session = await openRedisSession(ioredisDriver, sentinelOptions([watcher], { password }), false, testCall());
    expect(await get(session, "k")).toEqual([{ result: "primary:k" }]);
    expect(watcher.sent("AUTH")).toEqual([]);
    expect(watcher.commands.flat()).not.toContain(password);
  });

  test("a sentinel the listed sentinel reports is never dialled", async () => {
    const primary = await master("primary");
    const unlisted = await peer(() => undefined);
    const watcher = await sentinel(() => primary.port, { reported: unlisted.port });
    session = await openRedisSession(ioredisDriver, sentinelOptions([watcher]), false, testCall());
    expect(await get(session, "k")).toEqual([{ result: "primary:k" }]);
    expect(watcher.sent("SENTINEL").filter(([, subcommand]) => subcommand === "sentinels")).toEqual([]);
    expect(unlisted.commands).toEqual([]);
  });

  test("every sentinel down is the open's failure, naming the master group, within the call", async () => {
    const gone = await peer(() => undefined);
    const options = sentinelOptions([gone]);
    await gone.close();
    peers = peers.filter((started) => started !== gone);
    const error = await openRedisSession(ioredisDriver, options, false, testCall()).then(
      () => new Error("the open resolved"),
      (failure: Error) => failure,
    );
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toStartWith(
      `Failed to connect to the Redis master "${MASTER_GROUP}" through its sentinels: All sentinels are unreachable and retry is disabled.`,
    );
  });

  test("a first sentinel that takes the connection and never answers holds the open only its share, and the second names the master", async () => {
    const primary = await master("primary");
    const hung = await peer((words) =>
      words[0]?.toUpperCase() === "SENTINEL" ? new Promise<never>(() => undefined) : undefined,
    );
    const watcher = await sentinel(() => primary.port);
    const started = performance.now();
    // Three seconds to the deadline: two sentinels and the master share it five ways, 600 ms each.
    session = await openRedisSession(
      ioredisDriver,
      sentinelOptions([hung, watcher]),
      false,
      testCall({ deadline: 3000 }),
    );
    expect(performance.now() - started).toBeLessThan(3000);
    expect(hung.sent("SENTINEL")).toEqual([["sentinel", "get-master-addr-by-name", MASTER_GROUP]]);
    expect(await get(session, "k")).toEqual([{ result: "primary:k" }]);
  });

  test("a master name no listed sentinel monitors is the open's failure, naming the group, while every sentinel answers", async () => {
    const primary = await master("primary");
    const first = await sentinel(() => primary.port);
    const second = await sentinel(() => primary.port);
    const error = await openRedisSession(
      ioredisDriver,
      sentinelOptions([first, second], { masterName: "mymastr" }),
      false,
      testCall(),
    ).then(
      () => new Error("the open resolved"),
      (failure: Error) => failure,
    );
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(
      'Failed to connect to the Redis master "mymastr" through its sentinels: no listed sentinel names a master for the group "mymastr".',
    );
    expect(primary.sent("GET")).toEqual([]);
  });

  test("a wrong Sentinel password fails the open, and no failure carries either password", async () => {
    const sentinelUser = "watcher";
    const password = randomUUID();
    const sentinelPassword = randomUUID();
    const primary = await master("primary");
    const watcher = await sentinel(() => primary.port, {
      auth: () => ({ error: "WRONGPASS invalid username-password pair or user is disabled." }),
    });
    const error = await openRedisSession(
      ioredisDriver,
      sentinelOptions([watcher], { password, sentinelUser, sentinelPassword }),
      false,
      testCall(),
    ).then(
      () => new Error("the open resolved"),
      (failure: Error) => failure,
    );
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toContain("WRONGPASS");
    // The sentinel read the password, so the test reached the driver's error that carries the AUTH command.
    expect(watcher.sent("AUTH")).toContainEqual(["auth", "watcher", sentinelPassword]);
    for (const secret of [password, sentinelPassword]) {
      expect(carries(error, secret)).toBe(false);
      expect(carries(toThrown(error), secret)).toBe(false);
    }
    expect(primary.commands).toEqual([]);
  });

  test("after a failover the session's next command reaches the master the sentinel names then", async () => {
    const primary = await master("primary");
    const promoted = await master("promoted");
    let current = primary;
    const watcher = await sentinel(() => current.port);
    session = await openRedisSession(ioredisDriver, sentinelOptions([watcher]), false, testCall());
    expect(await get(session, "before")).toEqual([{ result: "primary:before" }]);
    current = promoted;
    // Measured on ioredis 5.11.1: the driver's own reconnect gives up at once, since its sentinel list is not rewound
    // after the connect that succeeded and the retry strategy takes no second pass, so the client ends. The session's
    // next call then opens a client of its own (src/session.ts), which asks the sentinel again.
    const { client } = session.hold;
    const ended = new Promise<void>((resolve) => client.once("end", () => resolve()));
    await primary.close();
    peers = peers.filter((started) => started !== primary);
    await ended;
    expect(await get(session, "after")).toEqual([{ result: "promoted:after" }]);
    expect(promoted.sent("GET")).toEqual([["GET", "after"]]);
  });
});
