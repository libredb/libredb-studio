/**
 * Facts SQLite's register row states, read through the readers core composes from it: the MCP tool that reads a
 * connection, and the file-access posture its row reads with the sentence it refuses a denied handle with. Each was an
 * expectation of a shared MCP test that used SQLite as its in-process SQL engine.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { mcpStatementToolFor } from "@/lib/mcp/tools/statement-arms";

describe("SQLite's declared facts", () => {
  test("run_read_query is the tool that reads a SQLite connection", () => {
    expect(mcpStatementToolFor("sqlite")).toBe("run_read_query");
  });

  test("SQLite's row reads the file-access posture and refuses a denied handle with its sentence", () => {
    // The MCP server lists a SQLite seed another role can use as unavailable, and opens it for no caller, by these two
    // grants (src/lib/mcp/availability.ts), as it does for any engine whose record states them.
    const grants = legacyEngineGrants("sqlite");
    expect(grants.readsFileAccessPosture).toBe(true);
    expect(grants.deniedFileAccessRefusal).toBe(
      "SQLite connections require an administrator because this driver cannot confine statement-level file access",
    );
  });
});
