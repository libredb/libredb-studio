/**
 * Trino's SQL grammar as the package states and compiles it: the grammar facts of its manifest are the grammar the grant
 * register reviewed Trino's SQL text claims with, and the package reads a statement with that grammar compiled by the
 * SDK's `grammarFromFacts`.
 *
 * The digest is the SHA-256 of the grammar's canonical text (the SDK's `canonicalJsonText`), the form the register
 * row's `grammarSha256` states, which `engineDigests` answers; `legacy-register-row.json` under tests/fixtures is
 * Studio's legacy row for the engine before the move, whose digest was taken over the text before #3253 left the
 * grammar's none members out, so a changed fact here is a grammar the register never reviewed.
 */
import { describe, expect, test } from "bun:test";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { TRINO_SQL_GRAMMAR } from "../../src/grammar";
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const [engine] = manifestJson.engines;

describe("Trino's SQL grammar", () => {
  test("the manifest's grammar is the one the register row reviewed, digest for digest", () => {
    const { grammarSha256: digest } = engineDigests(engine as never);
    expect(digest).not.toBe(legacyRow.grants.grammarSha256);
    expect(digest).toBe(engine.grants.grants.grammarSha256);
  });

  test("the compiled grammar reads a hash and two slashes as code, and a double-quoted name as a name", () => {
    expect(TRINO_SQL_GRAMMAR.hash).toBe("code");
    expect(TRINO_SQL_GRAMMAR.doubleSlashComment).toBe(false);
    expect(TRINO_SQL_GRAMMAR.alternateQuoting).toBe(false);
  });
});
