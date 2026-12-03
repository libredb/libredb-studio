/**
 * The Redis MCP statement arm: Redis's describe moved out of the shared test tests/unit/mcp/statement-arms.test.ts,
 * with its describe path, titles, inputs and assertions kept and the arm read at module level as there. Redis's line
 * of "kubectl and S3 declare it, SQL, MongoDB, libredbkv, etcd, rabbitread, Cypher and Redis do not" moved too, as "the
 * Redis arm holds tables: a key grouping is a keyspace relation, which inspect_schema lists" under the describe "the
 * arms whose engines hold no table"; the shared title dropped Redis. The rules over every arm stay in that file.
 * Redis's switch removes tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { languageServer } from "@/lib/agent/languages/server";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_REDIS_READ_ARM = mcpStatementArm("run_redis_read");
const RunRedisReadInputSchema = RUN_REDIS_READ_ARM.inputSchema;

describe("the Redis arm", () => {
  const server = languageServer("rediscli");

  test("states the two effects a read has on the server, within 2,048 characters", () => {
    const description = RUN_REDIS_READ_ARM.description;
    expect(description).toContain("a read of a key whose time to live has passed deletes it");
    expect(description).toContain("notify-keyspace-events");
    expect(description).toContain("publishes a keymiss event");
    expect(description.length).toBeLessThanOrEqual(2_048);
    // docs/MCP.md's run_redis_read bullet says the same thing.
    const guide = readFileSync(join(import.meta.dir, "..", "..", "..", "..", "docs", "MCP.md"), "utf8");
    expect(guide).toContain("a read of a key whose time to live has passed deletes it");
  });

  test("takes one command line, no offset and no database, and sends it as written", () => {
    expect(RUN_REDIS_READ_ARM.title).toBe("Run a read-only Redis metadata read");
    expect(RUN_REDIS_READ_ARM.argument).toBe("statement");
    expect(RUN_REDIS_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_REDIS_READ_ARM.types).toEqual(["redis"]);
    expect(RUN_REDIS_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_REDIS_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "1" }, { sql: "SELECT 1" }]) {
      expect(
        RunRedisReadInputSchema.safeParse({ connection_id: "seed:r", statement: "DBSIZE", ...extra }).success,
      ).toBe(false);
    }
    const empty = RunRedisReadInputSchema.safeParse({ connection_id: "seed:r", statement: "" });
    expect(empty.error?.issues.map((issue) => issue.message)).toEqual(["statement cannot be empty"]);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_REDIS_READ_ARM.canonicalize("TYPE user:42")).toBe(server.canonicalize("TYPE user:42"));
    expect(RUN_REDIS_READ_ARM.canonicalize({ statement: "DBSIZE" })).toBeNull();
  });

  test.each([
    ["a write", "SET user:42 x"],
    ["a key listing", "SCAN 0"],
    ["a value read", "GET user:42"],
    ["INFO", "INFO keyspace"],
    ["a second command", "DBSIZE\nDEL user:42"],
    ["MEMORY USAGE sampling every nested value", "MEMORY USAGE user:42 SAMPLES 0"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_REDIS_READ_ARM.fence(line, "redis")).toBe(
      `The command was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
    // The refusal never repeats the key the command named.
    expect(RUN_REDIS_READ_ARM.fence(line, "redis")).not.toContain("user:42");
  });

  test("admits each read of the closed table", () => {
    for (const line of [
      "DBSIZE",
      "TYPE user:42",
      "EXISTS user:42",
      "TTL user:42",
      "PTTL user:42",
      "STRLEN user:42",
      "LLEN user:42",
      "HLEN user:42",
      "SCARD user:42",
      "ZCARD user:42",
      "XLEN user:42",
      "OBJECT ENCODING user:42",
      "MEMORY USAGE user:42 SAMPLES 5",
    ]) {
      expect({ line, fence: RUN_REDIS_READ_ARM.fence(line, "redis") }).toEqual({ line, fence: null });
    }
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 2 rows > 1 allowed"),
      1,
      2,
      RUN_REDIS_READ_ARM.tooLarge("DBSIZE", "redis"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("DBSIZE", "1000")}`,
    });
  });

  test("says a Redis read answers one row and is never paged, naming no SQL clause or MongoDB stage", () => {
    const hint = RUN_REDIS_READ_ARM.moreRows("DBSIZE", "redis", { maxRows: 1, shown: 1, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("DBSIZE", "1")} To read past the 1 rows returned, read one key at a time, since a Redis read answers one row and is never paged.`,
    );
    const bytes = RUN_REDIS_READ_ARM.moreRows("DBSIZE", "redis", { maxRows: 100, shown: 0, cut: "result_bytes" });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 0 of them fitted; this tool does not page with offset. Read one key at a time to fit more rows, and to read past the 0 rows returned, read one key at a time, since a Redis read answers one row and is never paged.",
    );
    for (const text of [hint, bytes, RUN_REDIS_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_REDIS_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one key at a time, and run it again.",
    );
  });

  test("describes the reads it takes, what an answer withholds, the proof and its engine", () => {
    const description = RUN_REDIS_READ_ARM.description;
    expect(description.startsWith("Run one read-only Redis metadata read")).toBe(true);
    expect(description).toContain("Runs on Redis; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    for (const word of ["DBSIZE", "MEMORY USAGE", "SCAN", "KEYS", "INFO", "never repeats the key"]) {
      expect(description).toContain(word);
    }
    // The data-scope promise: what a call reads is bounded by the ACL user's key patterns, enforced by the server.
    expect(description).toContain(
      "The connection's ACL user is proved read-only by the server before every command, and a key outside that user's key patterns is refused by the server.",
    );
  });
});

describe("the arms whose engines hold no table", () => {
  test("the Redis arm holds tables: a key grouping is a keyspace relation, which inspect_schema lists", () => {
    // A Redis key grouping is a `keyspace` relation, which inspect_schema lists.
    expect(RUN_REDIS_READ_ARM.holdsNoTables).toBe(false);
  });
});
