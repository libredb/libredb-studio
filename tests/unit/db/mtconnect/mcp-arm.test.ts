/**
 * MTConnect's MCP arm: the describe "the mtconnectread arm" of the shared test tests/unit/mcp/statement-arms.test.ts,
 * moved here with its titles, describe path, inputs and assertions kept, and the arm and input schema that file reads
 * (`RUN_MTCONNECT_READ_ARM`, `RunMtconnectReadInputSchema`) copied. The rules over every MCP statement arm (its input,
 * its fence quoting the agent's admission, its row advice and its description naming its engines) stay in that file,
 * on the other arms. MTConnect's switch ports or retires tests/unit/db/mtconnect/ whole and names each title here in
 * its case table.
 */
import { describe, expect, test } from "bun:test";
import { languageServer } from "@/lib/agent/languages/server";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_MTCONNECT_READ_ARM = mcpStatementArm("run_mtconnect_read");
const RunMtconnectReadInputSchema = RUN_MTCONNECT_READ_ARM.inputSchema;

describe("the mtconnectread arm", () => {
  const server = languageServer("mtconnectread");

  test("takes one request line, no offset and no database, and sends it as written", () => {
    expect(RUN_MTCONNECT_READ_ARM.title).toBe("Run a read-only MTConnect read");
    expect(RUN_MTCONNECT_READ_ARM.argument).toBe("statement");
    expect(RUN_MTCONNECT_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_MTCONNECT_READ_ARM.types).toEqual(["mtconnect"]);
    expect(RUN_MTCONNECT_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_MTCONNECT_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "LATHE" }, { sql: "SELECT 1" }]) {
      expect(
        RunMtconnectReadInputSchema.safeParse({ connection_id: "seed:m", statement: "/current", ...extra }).success,
      ).toBe(false);
    }
    expect(RunMtconnectReadInputSchema.safeParse({ connection_id: "seed:m", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_MTCONNECT_READ_ARM.canonicalize("/current")).toBe(server.canonicalize("/current"));
    expect(RUN_MTCONNECT_READ_ARM.canonicalize({ statement: "/current" })).toBeNull();
  });

  test.each([
    ["a PUT", "PUT /probe"],
    ["a POST", "POST /LATHE?x=1"],
    ["/cancel", "/cancel/id=1"],
    ["a streaming parameter", "/sample?interval=1000"],
    ["a second request line", "/current\n/sample"],
    ["a path outside agent mode's subset", '/current?path=//DataItem[starts-with(@id,"_")]'],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_MTCONNECT_READ_ARM.fence(line, "mtconnect")).toBe(
      `The request was refused before it reached the agent (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a read of each route", () => {
    for (const line of ["/probe", "/LATHE/current", "/sample?count=-5", "/assets", "/asset/TOOL-1"]) {
      expect(RUN_MTCONNECT_READ_ARM.fence(line, "mtconnect")).toBeNull();
    }
  });

  test("answers a row refusal with the request language's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_MTCONNECT_READ_ARM.tooLarge("/current", "mtconnect"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("/current", "1000")}`,
    });
  });

  test("names neither a MongoDB stage nor a SQL clause where more rows exist, and says a read is never paged", () => {
    const hint = RUN_MTCONNECT_READ_ARM.moreRows("/current", "mtconnect", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("/current", "100")} To read past the 100 rows returned, read /sample from the sequence after the last one returned, or split the read by device or path, since an MTConnect read is never paged.`,
    );
    const bytes = RUN_MTCONNECT_READ_ARM.moreRows("/assets", "mtconnect", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Name one device, narrow the path or give /sample or /assets a smaller count to fit more rows, and to read past the 4 rows returned, read the assets by type with /assets?type=..., by device with /{device}/assets or by id with /asset/{assetIds}, since an MTConnect read is never paged.",
    );
    // An asset row carries no sequence, so an asset read is never pointed at /sample; every other read is.
    for (const line of ["/assets", "/LATHE/assets?type=CuttingTool", "/asset/TOOL-1;TOOL-2"]) {
      for (const cut of ["max_rows", "result_bytes"] as const) {
        const text = RUN_MTCONNECT_READ_ARM.moreRows(line, "mtconnect", { maxRows: 100, shown: 4, cut });
        expect(text).toContain(
          "read the assets by type with /assets?type=..., by device with /{device}/assets or by id with /asset/{assetIds}",
        );
        expect(text).not.toContain("/sample from");
      }
    }
    for (const line of ["/current", "/sample?count=-5", "/probe", "/assets/TOOL-1"]) {
      const text = RUN_MTCONNECT_READ_ARM.moreRows(line, "mtconnect", { maxRows: 100, shown: 4, cut: "result_bytes" });
      expect(text).toContain("read /sample from the sequence after the last one returned");
    }
    for (const text of [hint, bytes, RUN_MTCONNECT_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_MTCONNECT_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit, as an asset with a long document can be, and a row is never cut. Read other rows, with a narrower path or other asset ids, and run it again.",
    );
  });

  test("describes the routes it takes, the refusals, what is withheld and its engine", () => {
    const description = RUN_MTCONNECT_READ_ARM.description;
    expect(description.startsWith("Run one read-only MTConnect read")).toBe(true);
    expect(description).toContain("Runs on MTConnect; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("/cancel");
    expect(description).toContain("adapter connections");
    expect(description).toContain(
      "after a URL's start (a scheme and its colon in any case, or two slashes or backslashes) and the slashes or backslashes that follow, up to the last @ in the value",
    );
    expect(description).toContain("its user name, password, query string and fragment never reach the answer");
    expect(description).toContain(
      "Values are read after NFKC and percent-decoding: a word with a : before an @ is withheld from its start, past a scheme and //, to its last @",
    );
    expect(description).toContain("asset ids in observations alike");
  });
});
