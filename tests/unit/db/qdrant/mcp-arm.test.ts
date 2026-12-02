/**
 * The MCP statement arm of the qdrantapi language, Qdrant's read: the describe moved whole out of the shared test
 * tests/unit/mcp/statement-arms.test.ts, with its title, its tests' titles, inputs and assertions kept, and the arm,
 * its input schema and the language server it reads; and the description title moved out of
 * tests/unit/mcp/descriptions.test.ts under the same describe path. Qdrant's line of the "the arms whose engines hold
 * no table" title is split out here under a new title naming Qdrant; the rules over every arm stay in those files, on
 * the other arms. Qdrant's switch removes tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { languageServer } from "@/lib/agent/languages/server";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_QDRANT_READ_ARM = mcpStatementArm("run_qdrant_read");
const RunQdrantReadInputSchema = RUN_QDRANT_READ_ARM.inputSchema;

describe("the qdrantapi arm", () => {
  const server = languageServer("qdrantapi");

  test("takes one request, no offset and no database, and sends it as written", () => {
    expect(RUN_QDRANT_READ_ARM.title).toBe("Run a read-only Qdrant metadata read");
    expect(RUN_QDRANT_READ_ARM.argument).toBe("statement");
    expect(RUN_QDRANT_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_QDRANT_READ_ARM.types).toEqual(["qdrant"]);
    expect(RUN_QDRANT_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_QDRANT_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "plain" }, { sql: "SELECT 1" }]) {
      expect(
        RunQdrantReadInputSchema.safeParse({ connection_id: "seed:q", statement: "GET /collections", ...extra })
          .success,
      ).toBe(false);
    }
    expect(RunQdrantReadInputSchema.safeParse({ connection_id: "seed:q", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_QDRANT_READ_ARM.canonicalize("GET /collections")).toBe(server.canonicalize("GET /collections"));
    expect(RUN_QDRANT_READ_ARM.canonicalize({ statement: "GET /collections" })).toBeNull();
  });

  test.each([
    ["a point read", 'POST /collections/plain/points\n{"ids": [1]}'],
    ["a query", 'POST /collections/plain/points/query\n{"query": [0.1, 0.2]}'],
    ["a count filter", 'POST /collections/plain/points/count\n{"filter": {"must": []}}'],
    ["a write", 'PUT /collections/plain/points\n{"points": []}'],
    ["a request past 4,096 characters", `GET /collections/${"a".repeat(4_100)}`],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, request) => {
    const refusal = server.admit?.(request);
    expect(refusal).not.toBeNull();
    expect(RUN_QDRANT_READ_ARM.fence(request, "qdrant")).toBe(
      `The request was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a metadata read and a bare count", () => {
    expect(RUN_QDRANT_READ_ARM.fence("GET /collections", "qdrant")).toBeNull();
    expect(RUN_QDRANT_READ_ARM.fence('POST /collections/plain/points/count\n{"exact": true}', "qdrant")).toBeNull();
  });

  test("answers a row refusal with the request's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_QDRANT_READ_ARM.tooLarge("GET /aliases", "qdrant"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("GET /aliases", "1000")}`,
    });
  });

  test("names neither a MongoDB stage nor a SQL clause where more rows exist, and says a Qdrant read is not paged", () => {
    const hint = RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", { maxRows: 100, shown: 100, cut: "max_rows" });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("GET /aliases", "100")} To read past the 100 rows returned, raise max_rows (at most 500), or read a narrower route, since a Qdrant read is never paged.`,
    );
    const bytes = RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Read a narrower route, one collection instead of a whole list, or a collection's count, aliases or cluster layout instead of its full description, to fit more rows, and to read past the 4 rows returned, read a narrower route, since a Qdrant read is never paged.",
    );
    expect(bytes).not.toContain("max_rows");
    // A read of one collection is already narrow: its hint must not tell the client to read one collection on its own.
    const one = RUN_QDRANT_READ_ARM.moreRows("GET /collections/plain", "qdrant", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(one).toContain("raise max_rows (at most 500)");
    expect(one).not.toContain("read each collection on its own");
    for (const text of [hint, bytes, RUN_QDRANT_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_QDRANT_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one collection on its own, and run it again.",
    );
  });

  test("a cut at one row names one row, and a byte cut never advises raising max_rows", () => {
    expect(RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", { maxRows: 1, shown: 1, cut: "max_rows" })).toBe(
      "More rows exist than this result holds, and this tool does not page with offset. Ask for at most 1 row: read one collection's aliases with GET /collections/{collection}/aliases instead of every alias, and run it again. To read past the 1 row returned, raise max_rows (at most 500), or read a narrower route, since a Qdrant read is never paged.",
    );
    expect(
      RUN_QDRANT_READ_ARM.moreRows("GET /aliases", "qdrant", { maxRows: 100, shown: 1, cut: "result_bytes" }),
    ).toBe(
      "More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Read a narrower route, one collection instead of a whole list, or a collection's count, aliases or cluster layout instead of its full description, to fit more rows, and to read past the 1 row returned, read a narrower route, since a Qdrant read is never paged.",
    );
  });

  test("describes the reads it takes, the refusals, the proof and its engine", () => {
    const description = RUN_QDRANT_READ_ARM.description;
    expect(description.startsWith("Run one read-only Qdrant metadata read")).toBe(true);
    expect(description).toContain("Runs on Qdrant; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a stored payload or vector");
    expect(description).toContain("an empty alias update and an empty point delete");
  });
});

describe("the arms whose engines hold no table", () => {
  test("the Qdrant arm holds tables, so inspect_schema lists them", () => {
    expect(RUN_QDRANT_READ_ARM.holdsNoTables).toBe(false);
  });
});

describe("the tool descriptions", () => {
  test("run_qdrant_read names Qdrant, the one engine its handler gates on, and says its answers are metadata only", () => {
    expect(RUN_QDRANT_READ_ARM.description).toContain("Runs on Qdrant; other engines refuse it.");
    expect(RUN_QDRANT_READ_ARM.description).toContain("names, counts and flags only, never a stored payload or vector");
    expect(RUN_QDRANT_READ_ARM.description).toContain("this tool takes no offset");
  });
});
