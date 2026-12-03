/**
 * The run_redis_read description: Redis's case moved out of the shared test tests/unit/mcp/descriptions.test.ts, under
 * its describe path "the tool descriptions", with its title and assertions kept and the arm read at module level as
 * there. The arm resolves from the statement arm record alone, so none of that file's MCP test environment is copied
 * (measured: the case passes without it). The rules over every arm's description stay in that file on the other arms.
 * Redis's switch removes tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_REDIS_READ_ARM = mcpStatementArm("run_redis_read");

describe("the tool descriptions", () => {
  test("run_redis_read names Redis, the one engine its handler gates on, and says its answer never repeats the key", () => {
    expect(RUN_REDIS_READ_ARM.description).toContain("Runs on Redis; other engines refuse it.");
    expect(RUN_REDIS_READ_ARM.description).toContain(
      "Key names count as stored values, so the answer is one row of counts, types and sizes that never repeats the key",
    );
    expect(RUN_REDIS_READ_ARM.description).toContain("this tool takes no offset");
  });
});
