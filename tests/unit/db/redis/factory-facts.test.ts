/**
 * Redis's legacy provider as the factory builds it: Redis's cases moved out of the shared test
 * tests/isolated/factory.test.ts, each with its inputs and assertions kept, and the file-local `makeConnection` (the
 * password generated at run time) and the `ioredis` mock they read copied. "creates provider for type \"redis\"" keeps
 * its title and describe path; the operations profile case is split: the rule over every engine, that the profile
 * that sends no statement serves the engine the read-only profile refuses, stays in that file under its title, held on
 * a crafted grant of its PostgreSQL stand-in, and Redis's own proof (a connection naming no ACL user is refused under
 * the read-only profile, and the operations handle answers no read-only statement) is here under a title naming
 * Redis. Redis's switch removes tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ExecutionProfileError } from "@/lib/db/errors";
import {
  acquireExecutionProfileProvider,
  clearProviderCache,
  createDatabaseProvider,
  getExecutionProfileCacheStats,
} from "@/lib/db/factory";
import type { DatabaseConnection } from "@/lib/types";

function makeConnection(type: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: `test-${type}`,
    name: `Test ${type}`,
    type,
    host: "localhost",
    port: 5432,
    database: "testdb",
    user: "test",
    password: randomUUID(),
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

mock.module("ioredis", () => ({
  default: class {
    status = "ready";
    async connect() {}
    async quit() {}
    async ping() {
      return "PONG";
    }
    async info() {
      return "redis_version:7.0.0\r\nconnected_clients:1\r\nused_memory_human:1M\r\n";
    }
    async dbsize() {
      return 0;
    }
    async scan() {
      return ["0", []];
    }
    async get() {
      return null;
    }
    async set() {
      return "OK";
    }
    async del() {
      return 1;
    }
    on() {
      return this;
    }
  },
}));

afterEach(async () => {
  await clearProviderCache();
});

describe("createDatabaseProvider", () => {
  test('creates provider for type "redis"', async () => {
    const conn = makeConnection("redis");
    const provider = await createDatabaseProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.type).toBe("redis");
  });
});

describe("acquireExecutionProfileProvider", () => {
  test("Redis serves the SAME engine under the operations profile on a connection naming no ACL user, whose open proves nothing", async () => {
    // Both directions of the workflow-aware engine gate, on one connection. The
    // restriction is a property of the PROFILE, not of the factory: `agent-read-only`
    // sends model-authored statements and is served only where the engine can bound
    // one, while `agent-operations` sends none and calls the curated reporting methods
    // every provider implements. Asserting them together is what keeps a later
    // simplification from collapsing the two. Redis proves an ACL user of the agent's own
    // only for an acquisition that sends statements, so a connection naming none is refused
    // there and still grounds a plan under the operations profile.
    // A Redis database is a number: the shared fixture's "testdb" is refused at connect.
    const connection = makeConnection("redis", { id: "redis-operations", database: "0", user: "" });

    const refused: unknown = await acquireExecutionProfileProvider(connection, "agent-read-only").catch(
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(ExecutionProfileError);
    expect((refused as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");

    const provider = await acquireExecutionProfileProvider(connection, "agent-operations");

    expect(provider.isConnected()).toBe(true);
    await expect(
      provider.queryReadOnly?.("DBSIZE", { maxResultRows: 1, maxResultBytes: 1024, statementTimeoutMs: 1000 }),
    ).rejects.toThrow("Read-only execution requires a provider opened under the agent read-only profile");
    // It is still a PROFILED acquisition: the operations path may not be handed the
    // editor's writable pool, which is the invariant the profiled cache carries.
    expect(getExecutionProfileCacheStats().size).toBe(1);
  });
});
