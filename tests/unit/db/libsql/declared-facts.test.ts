/**
 * Facts libSQL's declaration and register row state, read through the registries and readers core composes from them:
 * its SQL grammar, its fence tag alias, its register row's grammar review, and the MCP tool that reads a connection.
 * Each was an expectation of a shared test that listed libSQL beside the engines it held.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { SQL_GRAMMAR } from "@/lib/db/sql-grammar";
import { mcpStatementToolFor } from "@/lib/mcp/tools/statement-arms";
import { fenceTagEngine } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("libSQL's declared facts", () => {
  test("libSQL states SQLite's grammar", () => {
    // libSQL reads SQLite's grammar, so the two declarations state the same facts; SQLite's own are held by
    // tests/unit/db/sql-grammar/census.test.ts and tests/unit/sql/grammar.test.ts, and libSQL's rendering by its golden.
    expect(SQL_GRAMMAR.libsql.grammar).toEqual(SQL_GRAMMAR.sqlite.grammar);
  });

  test("the turso fence tag names libSQL", () => {
    // The product name a model is likelier to write than the protocol's: a block tagged `turso` holds a statement for a
    // libSQL connection.
    expect(fenceTagEngine("turso", BUNDLED_FENCE_TAGS)).toBe("libsql");
  });

  test("libSQL's row reviews its grammar", () => {
    expect(legacyEngineGrants("libsql").reviewedGrammar).toBe(true);
  });

  test("run_read_query is the tool that reads a libSQL connection", () => {
    expect(mcpStatementToolFor("libsql")).toBe("run_read_query");
  });
});
