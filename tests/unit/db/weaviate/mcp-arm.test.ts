/**
 * The MCP statement arm of the weaviateapi language, Weaviate's read: the describe moved whole out of the shared test
 * tests/unit/mcp/statement-arms.test.ts, with its title, its tests' titles, inputs and assertions kept, and the arm and
 * language server it reads. Weaviate's line of that file's "the arms whose engines hold no table" title is split out
 * here under a new title naming Weaviate; the rules over every arm stay in that file. Weaviate's switch removes
 * tests/unit/db/weaviate/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { languageServer } from "@/lib/agent/languages/server";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_WEAVIATE_READ_ARM = mcpStatementArm("run_weaviate_read");

describe("the Weaviate arm", () => {
  const server = languageServer("weaviateapi");
  const Input = RUN_WEAVIATE_READ_ARM.inputSchema;

  test("takes one request, no offset and no database, and sends it as written", () => {
    expect(RUN_WEAVIATE_READ_ARM.title).toBe("Run a read-only Weaviate metadata read");
    expect(RUN_WEAVIATE_READ_ARM.argument).toBe("statement");
    expect(RUN_WEAVIATE_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_WEAVIATE_READ_ARM.types).toEqual(["weaviate"]);
    expect(RUN_WEAVIATE_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_WEAVIATE_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "Note" }, { sql: "SELECT 1" }]) {
      expect(Input.safeParse({ connection_id: "seed:w", statement: "GET /v1/meta", ...extra }).success).toBe(false);
    }
    expect(Input.safeParse({ connection_id: "seed:w", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_WEAVIATE_READ_ARM.canonicalize("GET /v1/schema")).toBe(server.canonicalize("GET /v1/schema"));
    expect(RUN_WEAVIATE_READ_ARM.canonicalize({ statement: "GET /v1/schema" })).toBeNull();
  });

  test.each([
    ["an object read", "GET /v1/objects?class=Note"],
    ["a search", 'POST /v1/search/Note/bm25 {"query": "x"}'],
    ["an aggregate's groupBy", 'POST /v1/aggregate/Note {"groupBy": ["body"]}'],
    ["a write", "DELETE /v1/schema/Note"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, statement) => {
    const refusal = server.admit?.(statement);
    expect(refusal).not.toBeNull();
    expect(RUN_WEAVIATE_READ_ARM.fence(statement, "weaviate")).toBe(
      `The request was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each metadata read", () => {
    for (const statement of [
      "GET /v1/meta",
      "GET /v1/schema/Note",
      "GET /v1/schema/Tenanted/tenants",
      "GET /v1/aliases",
      "GET /v1/nodes?output=verbose",
      'POST /v1/aggregate/Tenanted {"tenant": "hot"}',
    ]) {
      expect(RUN_WEAVIATE_READ_ARM.fence(statement, "weaviate")).toBeNull();
    }
  });

  test("answers a row refusal with the request's own row-cap advice", () => {
    const statement = "GET /v1/schema/Tenanted/tenants";
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_WEAVIATE_READ_ARM.tooLarge(statement, "weaviate"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice(statement, "1000")}`,
    });
  });

  test("says how to narrow a cut result in Weaviate's words, never with a stage, a clause or an offset", () => {
    const statement = "GET /v1/schema/Tenanted/tenants";
    const hint = RUN_WEAVIATE_READ_ARM.moreRows(statement, "weaviate", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice(statement, "100")} To read past the 100 rows returned, read one collection, tenant or alias at a time, since a Weaviate read is never paged.`,
    );
    const bytes = RUN_WEAVIATE_READ_ARM.moreRows("GET /v1/schema", "weaviate", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Read one collection's schema, tenants or nodes rather than the whole server's to fit more rows, and to read past the 4 rows returned, read one collection, tenant or alias at a time, since a Weaviate read is never paged.",
    );
    for (const text of [hint, bytes, RUN_WEAVIATE_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_WEAVIATE_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one collection, tenant or alias instead, and run it again.",
    );
  });

  test("describes the reads it takes, the refusals, what an answer carries, the key and its engine", () => {
    const description = RUN_WEAVIATE_READ_ARM.description;
    expect(description.startsWith("Run one read-only Weaviate metadata read")).toBe(true);
    expect(description).toContain("Runs on Weaviate; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a stored object, property or vector");
    expect(description).toContain("viewer");
    expect(description).toContain("more than 1000 tenants");
  });
});

describe("the arms whose engines hold no table", () => {
  test("the Weaviate arm holds tables, so inspect_schema lists them", () => {
    expect(RUN_WEAVIATE_READ_ARM.holdsNoTables).toBe(false);
  });
});
