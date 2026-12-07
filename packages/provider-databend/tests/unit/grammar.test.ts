import { describe, expect, test } from "bun:test";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { DATABEND_SQL_GRAMMAR } from "../../src/sql-text";
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

/** The grammar the package's statement guard reads with: the manifest's grammar facts compiled by the SDK. */
const grammar = DATABEND_SQL_GRAMMAR;

describe("the Databend grammar", () => {
  test("declares REPLACE, which its ON clause always follows, as a confirmation form", () => {
    // REPLACE [INTO] t ON (key) deletes the row a new one collides with on that key (Databend reference, "REPLACE"),
    // and Databend refuses a REPLACE without ON, so the form asks when ON follows: a replace() call without one does not.
    expect(grammar.confirmFormsWhen).toEqual([{ form: ["REPLACE"], when: "ON" }]);
    expect(grammar.confirmForms).toBeUndefined();
  });

  test("the manifest's grammar is the one its register row reviews, by its digest", () => {
    // The digest is the SHA-256 of the grammar's canonical text, as Studio's grant reader and its providers:key command
    // hash an engine's declared grammar. The legacy row's digest was taken over the text before #3253 left its none
    // members out.
    const [engine] = manifest.engines;
    const { grammarSha256: digest } = engineDigests(engine as never);
    expect(digest).toBe(engine?.grants.grants.grammarSha256 as string);
    expect(digest).not.toBe(legacyRow.grants.grammarSha256);
  });
});
