/**
 * Facts SQLite's register row and declaration state, read through the readers core composes from them: the MCP tool
 * that reads a connection, the file-access posture its row reads with the sentence it refuses a denied handle with, its
 * wire relatives, its SQL grammar and its fence tags. Each was an expectation of a shared test that used SQLite as its
 * in-process SQL engine or held its row in a per-engine list.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { compatibleEnginesFor } from "@/lib/db/compatibility";
import { SQL_GRAMMAR } from "@/lib/db/sql-grammar";
import { mcpStatementToolFor } from "@/lib/mcp/tools/statement-arms";
import { fenceTagEngine } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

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

  test("SQLite has no wire-compatible engine", () => {
    // sqlite has no wire protocol at all, so it can never gain an entry here.
    expect(compatibleEnginesFor("sqlite")).toEqual([]);
  });

  test("sqlite states its grammar, with the confirmation forms of the INSERTs that replace rows", () => {
    expect(SQL_GRAMMAR.sqlite.grammar.hash).toBe("code");
    expect(SQL_GRAMMAR.sqlite.grammar.bracket).toBe("quoted-identifier");
    expect(SQL_GRAMMAR.sqlite.grammar.script.blocks).toBe("trigger-body");
    // OR REPLACE is the one conflict algorithm that deletes a row already there; OR ROLLBACK, OR ABORT, OR FAIL and OR
    // IGNORE leave it (SQLite reference, "The ON CONFLICT Clause").
    expect(SQL_GRAMMAR.sqlite.grammar.confirmForms).toEqual([
      ["REPLACE", "INTO"],
      ["INSERT", "OR", "REPLACE"],
    ]);
    expect(SQL_GRAMMAR.sqlite.grammar.confirmCodeForms).toBeUndefined();
  });

  test("the fence tag sqlite names SQLite", () => {
    expect(fenceTagEngine("sqlite", BUNDLED_FENCE_TAGS)).toBe("sqlite");
  });

  test("the alias sqlite3 names SQLite", () => {
    expect(fenceTagEngine("sqlite3", BUNDLED_FENCE_TAGS)).toBe("sqlite");
  });
});
