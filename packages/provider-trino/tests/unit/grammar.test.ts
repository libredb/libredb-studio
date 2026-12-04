/**
 * Trino's SQL grammar as the package states and compiles it: the grammar facts of its manifest are the grammar the grant
 * register reviewed Trino's SQL text claims with, and the package reads a statement with that grammar compiled by the
 * SDK's `grammarFromFacts`.
 *
 * The digest is the SHA-256 of the grammar's canonical text (the SDK's `canonicalJsonText`), the form the register
 * row's `grammarSha256` states; `legacy-register-row.json` under tests/fixtures is Studio's legacy row for the engine
 * before the move, so a changed fact here is a grammar the register never reviewed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { TRINO_SQL_GRAMMAR } from "../../src/grammar";
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const [engine] = manifestJson.engines;

describe("Trino's SQL grammar", () => {
  test("the manifest's grammar is the one the register row reviewed, digest for digest", () => {
    const digest = createHash("sha256").update(canonicalJsonText(engine.sqlText.grammar, "grammar")).digest("hex");
    expect(digest).toBe("785de0c50e7f795f39d4bddd06e5d75345de2408f7656547459cf92b95c75133");
    expect(digest).toBe(legacyRow.grants.grammarSha256);
    expect(digest).toBe(engine.grants.grants.grammarSha256);
  });

  test("the compiled grammar reads a hash and two slashes as code, and a double-quoted name as a name", () => {
    expect(TRINO_SQL_GRAMMAR.hash).toBe("code");
    expect(TRINO_SQL_GRAMMAR.doubleSlashComment).toBe(false);
    expect(TRINO_SQL_GRAMMAR.alternateQuoting).toBe(false);
  });
});
