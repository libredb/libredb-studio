/**
 * The ioredis options a connection is handed (src/client.ts, `redisDriverOptions`), beside the connection's own
 * fields that connection-options.test.ts holds: the driver's settings every connection takes, the database a session's
 * connection reconnects into, and the one-command connection that never opens a second.
 */
import { describe, expect, test } from "bun:test";
import { redisDriverOptions } from "../../src/client";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { redisInput } from "../helpers/connection";

describe("the options every connection is handed", () => {
  test("the session's connection opens on its first command, reconnects into its database and resends nothing", () => {
    const options = buildRedisConnectionOptions(redisInput({ database: "4" }));
    expect(redisDriverOptions(options, 4)).toEqual({
      host: "localhost",
      port: 6379,
      connectTimeout: 10_000,
      // Nothing is dialled until the client's own connect, so a refusal of the options never left a socket open.
      lazyConnect: true,
      // ioredis's cluster READONLY mode, not the connection's read-only field: a replica serves a read itself.
      readOnly: true,
      // An integer reply as its digits: INCR on 9223372036854775806 was rounded as a JS number without it.
      stringNumbers: true,
      // A command written to a connection that then closed may have run, so it is not sent again on the next one.
      autoResendUnfulfilledCommands: false,
      db: 4,
    });
  });

  test("a one-command connection takes the time left as every command's timeout, and never a second connection", () => {
    const options = buildRedisConnectionOptions(redisInput({ database: "4" }));
    const handed = redisDriverOptions(options, 4, 2_500) as Record<string, unknown>;
    expect(handed).toMatchObject({ commandTimeout: 2_500, maxRetriesPerRequest: 0, enableOfflineQueue: false });
    expect((handed.retryStrategy as () => unknown)()).toBeNull();
    // It selects its database itself, once, so it is handed no `db` to reconnect into.
    expect("db" in handed).toBe(false);
  });

  test("the agent read-only profile's connection sends no ready check, and no other connection omits it", () => {
    const profile = buildRedisConnectionOptions(redisInput({ readOnlyProfile: true }));
    expect(redisDriverOptions(profile, 0).enableReadyCheck).toBe(false);
    const editor = buildRedisConnectionOptions(redisInput());
    expect("enableReadyCheck" in redisDriverOptions(editor, 0)).toBe(false);
  });

  test("the password travels only when the connection sets one", () => {
    expect("password" in redisDriverOptions(buildRedisConnectionOptions(redisInput()), 0)).toBe(false);
    expect("password" in redisDriverOptions(buildRedisConnectionOptions(redisInput({ password: "" })), 0)).toBe(false);
  });
});
