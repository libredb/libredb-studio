/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. LibreDB's one
 * engine exports libredbkv's two readers under the names its statement language data states, the confirmation reader
 * under `libredbConfirmation` and the agent request reader under `libredbAgentRequest`, and the dialect's request
 * functions under the names its `editor.dialect.requestFunctions` states, the tree click under `libredbTableQuery` and
 * Generate Command under `libredbSelectQuery`. Its redaction is `none`, so it exports no redaction reader.
 */
import { describe, expect, test } from "bun:test";
import { readLibreDBAgentRequest } from "../../src/agent-request";
import { libredbConfirmation } from "../../src/confirmation";
import { LIBREDB_FUNCTIONS } from "../../src/functions";
import { libredbSelectQuery, libredbTableQuery } from "../../src/generators";

describe("the function table", () => {
  test("holds LibreDB's four functions under their stated names, frozen", () => {
    expect(Object.keys(LIBREDB_FUNCTIONS)).toEqual(["libredb"]);
    expect(Object.keys(LIBREDB_FUNCTIONS.libredb).sort()).toEqual([
      "libredbAgentRequest",
      "libredbConfirmation",
      "libredbSelectQuery",
      "libredbTableQuery",
    ]);
    expect(LIBREDB_FUNCTIONS.libredb.libredbConfirmation).toBe(libredbConfirmation);
    expect(LIBREDB_FUNCTIONS.libredb.libredbAgentRequest).toBe(readLibreDBAgentRequest);
    expect(LIBREDB_FUNCTIONS.libredb.libredbTableQuery).toBe(libredbTableQuery);
    expect(LIBREDB_FUNCTIONS.libredb.libredbSelectQuery).toBe(libredbSelectQuery);
    expect(Object.isFrozen(LIBREDB_FUNCTIONS) && Object.isFrozen(LIBREDB_FUNCTIONS.libredb)).toBe(true);
  });
});
