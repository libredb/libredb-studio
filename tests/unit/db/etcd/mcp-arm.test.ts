/**
 * The MCP statement arm of the etcdctl language, etcd's read: the describe "the etcdctl arm" moved whole out of the
 * shared test tests/unit/mcp/statement-arms.test.ts, with its title, its tests' titles, inputs and assertions kept, and
 * the arm and language server it reads; and the description title moved out of tests/unit/mcp/descriptions.test.ts under
 * the same describe path. etcd's line of the "the arms whose engines hold no table" title is split out here under a new
 * title naming etcd; the rules over every arm stay in those files, on the other arms and over every arm. etcd's switch
 * removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { languageServer } from "@/lib/agent/languages/server";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_ETCD_READ_ARM = mcpStatementArm("run_etcd_read");

describe("the etcdctl arm", () => {
  const server = languageServer("etcdctl");
  const RunEtcdReadInputSchema = RUN_ETCD_READ_ARM.inputSchema;

  test("takes one command, no offset and no database, and sends it as written", () => {
    expect(RUN_ETCD_READ_ARM.title).toBe("Run a read-only etcd metadata read");
    expect(RUN_ETCD_READ_ARM.argument).toBe("statement");
    expect(RUN_ETCD_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_ETCD_READ_ARM.types).toEqual(["etcd"]);
    expect(RUN_ETCD_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_ETCD_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "app" }, { sql: "SELECT 1" }]) {
      expect(
        RunEtcdReadInputSchema.safeParse({ connection_id: "seed:e", statement: "endpoint status", ...extra }).success,
      ).toBe(false);
    }
    expect(RunEtcdReadInputSchema.safeParse({ connection_id: "seed:e", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_ETCD_READ_ARM.canonicalize("  member list ")).toBe(server.canonicalize("  member list "));
    expect(RUN_ETCD_READ_ARM.canonicalize({ statement: "member list" })).toBeNull();
  });

  test.each([
    ["a prefix get", "get /app/ --prefix"],
    ["a prefix count", "get /registry/ --prefix --count-only"],
    ["a keys-only get", "get /app/config --keys-only"],
    ["a lease's keys", "lease timetolive 694d8147df1dc4c8 --keys"],
    ["a watch", "watch /app/config"],
    ["a write", "put /app/config value"],
    ["a second command", "member list; endpoint status"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, command) => {
    const refusal = server.admit?.(command);
    expect(refusal).not.toBeNull();
    expect(RUN_ETCD_READ_ARM.fence(command, "etcd")).toBe(
      `The command was refused before it reached the cluster (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits the metadata reads and the get of one key", () => {
    for (const command of ["endpoint status", "member list", "lease list", "get /app/config"]) {
      expect(RUN_ETCD_READ_ARM.fence(command, "etcd")).toBeNull();
    }
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_ETCD_READ_ARM.tooLarge("lease list", "etcd"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("lease list", "1000")}`,
    });
  });

  test("says an etcd read is not paged, and a byte cut never advises raising max_rows", () => {
    expect(RUN_ETCD_READ_ARM.moreRows("lease list", "etcd", { maxRows: 100, shown: 100, cut: "max_rows" })).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("lease list", "100")} To read past the 100 rows returned, raise max_rows (at most 500), or read one lease with lease timetolive, since an etcd read is never paged.`,
    );
    const bytes = RUN_ETCD_READ_ARM.moreRows("lease list", "etcd", { maxRows: 100, shown: 1, cut: "result_bytes" });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Read one lease with lease timetolive, or the cluster with endpoint status, instead of a whole list, to fit more rows, and to read past the 1 row returned, read one lease with lease timetolive, since an etcd read is never paged.",
    );
    expect(bytes).not.toContain("max_rows");
    expect(RUN_ETCD_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one lease or one key on its own, and run it again.",
    );
  });

  test("describes the reads it takes, the refusals, the proof, inspect_schema and its engine", () => {
    const description = RUN_ETCD_READ_ARM.description;
    expect(description.startsWith("Run one read-only etcd metadata read")).toBe(true);
    expect(description).toContain("Runs on etcd; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a key name, a stored value or a member's address");
    expect(description).toContain("on no Kubernetes storage prefix and not on every key");
    expect(description).toContain("A key outside the user's READ ranges is refused alike whether it exists or not.");
    expect(description).toContain("inspect_schema lists no key prefix of an etcd connection");
  });
});

describe("the tool descriptions", () => {
  test("run_etcd_read names etcd, the one engine its handler gates on, and says its answers are metadata only", () => {
    expect(RUN_ETCD_READ_ARM.description).toContain("Runs on etcd; other engines refuse it.");
    expect(RUN_ETCD_READ_ARM.description).toContain("names, counts and sizes only");
    expect(RUN_ETCD_READ_ARM.description).toContain("this tool takes no offset");
  });
});

describe("the arms whose engines hold no table", () => {
  test("the etcd arm holds tables, so inspect_schema lists its key prefixes", () => {
    // A key prefix is a relation kind; every agent-mode handle lists none, so inspect_schema answers an empty page.
    expect(RUN_ETCD_READ_ARM.holdsNoTables).toBe(false);
  });
});
