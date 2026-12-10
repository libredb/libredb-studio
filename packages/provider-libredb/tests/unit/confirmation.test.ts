/**
 * libredbkv's confirmation reader (`libredbConfirmation` in ../../src/confirmation): Studio calls it on its server with
 * the statement alone, and its answer decides alone. It names `delete`, the one declared operation, exactly when the
 * command the console runs is a delete: the console runs the first line that is neither blank nor a `#` comment, so a
 * delete on a later line is never sent and is not named. A first command line with an unmatched quote is the console's
 * own refusal, answered before anything is sent.
 *
 * Measured on Studio's legacy gate at 1689df5c3 (the SQL keyword reading over the bundled client catalog): `delete
 * users:1`, `DELETE users:1` and `# c\ndelete a` asked; `get`, `put`, `prefix`, `range`, `get a\ndelete b` and an
 * empty text did not.
 */
import { describe, expect, test } from "bun:test";
import { LIBREDB_CONFIRMATION, libredbConfirmation } from "../../src/confirmation";

describe("libredbConfirmation", () => {
  test("declares delete as its one operation, deciding alone", () => {
    expect(LIBREDB_CONFIRMATION).toEqual({ operations: ["delete"], decidesAlone: true, maxTextBytes: null });
    expect(Object.isFrozen(LIBREDB_CONFIRMATION) && Object.isFrozen(LIBREDB_CONFIRMATION.operations)).toBe(true);
  });

  test.each([
    "delete users:1",
    "DELETE users:1",
    "Delete users:1",
    "'delete' users:1",
    "# c\ndelete users:1",
    "\n\n   delete users:1  \nget users:1",
    "delete users:1\r\n",
    "delete",
  ])("names delete for %p", (text) => {
    expect(libredbConfirmation(text)).toEqual({ kind: "operations", operations: ["delete"] });
  });

  test.each([
    "get users:1",
    "put users:1 x",
    "put 'a b' \"c\"",
    "prefix users:",
    "range a b",
    "get a\ndelete b",
    "get delete",
    "deletex users:1",
    "",
    "   \n\t",
    "# delete users:1",
    "# only a comment\n# and another",
  ])("names nothing for %p", (text) => {
    expect(libredbConfirmation(text)).toEqual({ kind: "operations", operations: [] });
  });

  test.each(['delete "users:1', "# c\nget 'a", 'get "a\ndelete b'])(
    "refuses %p, whose command line has an unmatched quote, with the console's sentence",
    (text) => {
      expect(libredbConfirmation(text)).toEqual({ kind: "refusal", sentence: "Unmatched quote in command" });
    },
  );

  test("a quote left open on a later line is not read: that line is never sent", () => {
    expect(libredbConfirmation('get a\ndelete "b')).toEqual({ kind: "operations", operations: [] });
  });
});
