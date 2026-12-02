/**
 * The MCP statement arm of the milvusrpc language, Milvus's read: the describe moved whole out of the shared test
 * tests/unit/mcp/statement-arms.test.ts, with its title, its tests' titles, inputs and assertions kept, and the arm and
 * language server it reads; and the description title moved out of tests/unit/mcp/descriptions.test.ts under the same
 * describe path. Milvus's line of the "the arms whose engines hold no table" title is split out here under a new title
 * naming Milvus; the rules over every arm stay in those files, on the other arms. Milvus's switch removes
 * tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { languageServer } from "@/lib/agent/languages/server";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_MILVUS_READ_ARM = mcpStatementArm("run_milvus_read");

describe("the Milvus arm", () => {
  const server = languageServer("milvusrpc");
  const collections = "POST /v2/vectordb/collections/list";

  test("takes one request, no offset and no database, and sends it as written", () => {
    expect(RUN_MILVUS_READ_ARM.title).toBe("Run a read-only Milvus metadata read");
    expect(RUN_MILVUS_READ_ARM.argument).toBe("statement");
    expect(RUN_MILVUS_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_MILVUS_READ_ARM.types).toEqual(["milvus"]);
    expect(RUN_MILVUS_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_MILVUS_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "default" }, { sql: "SELECT 1" }]) {
      expect(
        RUN_MILVUS_READ_ARM.inputSchema.safeParse({ connection_id: "seed:m", statement: collections, ...extra })
          .success,
      ).toBe(false);
    }
    expect(RUN_MILVUS_READ_ARM.inputSchema.safeParse({ connection_id: "seed:m", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_MILVUS_READ_ARM.canonicalize(collections)).toBe(server.canonicalize(collections));
    expect(RUN_MILVUS_READ_ARM.canonicalize({ route: "collections/list" })).toBeNull();
  });

  test.each([
    ["a query of stored values", 'POST /v2/vectordb/entities/query\n{"collectionName": "docs", "filter": "id > 0"}'],
    ["a search", 'POST /v2/vectordb/entities/search\n{"collectionName": "docs", "annsField": "vec", "data": [[0.1]]}'],
    ["a write", 'POST /v2/vectordb/collections/drop\n{"collectionName": "docs"}'],
    ["a Load", 'POST /v2/vectordb/collections/load\n{"collectionName": "docs"}'],
    ["every alias of the database", "POST /v2/vectordb/aliases/list"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, request) => {
    const refusal = server.admit?.(request);
    expect(refusal).not.toBeNull();
    expect(RUN_MILVUS_READ_ARM.fence(request, "milvus")).toBe(
      `The request was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each metadata read", () => {
    for (const request of [
      collections,
      "POST /v2/vectordb/databases/list",
      'POST /v2/vectordb/collections/describe\n{"collectionName": "docs"}',
      'POST /v2/vectordb/aliases/list\n{"collectionName": "docs"}',
      'POST /v2/vectordb/aliases/describe\n{"aliasName": "docs_alias"}',
    ]) {
      expect(RUN_MILVUS_READ_ARM.fence(request, "milvus")).toBeNull();
    }
  });

  test("answers a row refusal with the read's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_MILVUS_READ_ARM.tooLarge(collections, "milvus"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(collections, "1000")}`,
    });
  });

  test("reads past a cut with a narrower route, never an offset, a SQL clause or a MongoDB stage", () => {
    const hint = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(collections, "100")} To read past the 100 rows returned, read a narrower route, one collection instead of a whole list, since a Milvus read is never paged.`,
    );
    const bytes = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 100, shown: 40, cut: "result_bytes" });
    expect(bytes).toContain("40 of them fitted; this tool does not page with offset.");
    for (const text of [hint, bytes, RUN_MILVUS_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
  });

  test("a cut at one row names one row", () => {
    const hint = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 1, shown: 1, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(collections, "1")} To read past the 1 row returned, read a narrower route, one collection instead of a whole list, since a Milvus read is never paged.`,
    );
    const bytes = RUN_MILVUS_READ_ARM.moreRows(collections, "milvus", { maxRows: 100, shown: 1, cut: "result_bytes" });
    expect(bytes).toContain("to read past the 1 row returned,");
  });

  test("describes the reads, what is never read, the data scope, the proof and its engine", () => {
    const description = RUN_MILVUS_READ_ARM.description;
    expect(description.startsWith("Run one read-only Milvus metadata read")).toBe(true);
    expect(description).toContain("Runs on Milvus; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    for (const route of ["databases/list", "collections/list", "collections/describe", "aliases/describe"]) {
      expect(description).toContain(route);
    }
    expect(description).toContain("never a stored field value or vector");
    expect(description).toContain("only of the collections collections/list lists the connection's user");
    expect(description).toContain("before every read the server must prove the user read-only");
  });
});

describe("the arms whose engines hold no table", () => {
  test("the Milvus arm holds tables, so inspect_schema lists them", () => {
    expect(RUN_MILVUS_READ_ARM.holdsNoTables).toBe(false);
  });
});

describe("the tool descriptions", () => {
  test("run_milvus_read names Milvus, the one engine its handler gates on, says what it never reads, and takes no offset", () => {
    expect(RUN_MILVUS_READ_ARM.description).toContain("Runs on Milvus; other engines refuse it.");
    expect(RUN_MILVUS_READ_ARM.description).toContain("never a stored field value or vector");
    expect(RUN_MILVUS_READ_ARM.description).toContain("this tool takes no offset");
  });
});
