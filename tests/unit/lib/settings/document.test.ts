/**
 * The document of a settings version (src/lib/settings/document.ts): what this Studio reads of one, what it takes for a
 * newer Studio's, and what it shows of one that nobody vouches for.
 */
import { describe, expect, test } from "bun:test";
import { readDocument, SETTING_TEXT_MAX, type SettingsDocument, shownValues } from "@/lib/settings/document";

const DOCUMENT: SettingsDocument = {
  v: 1,
  version: 7,
  at: "2026-12-24T11:02:41.518Z",
  by: "ada@example.com",
  action: "save",
  changed: ["OBJECT_UPLOAD_MAX_BYTES"],
  values: { OBJECT_UPLOAD_MAX_BYTES: "5" },
  secrets: { SOME_NAME: "digest" },
};

/** The text of `DOCUMENT` with `change` over its members; a member that is undefined is left out. */
const textWith = (change: object): string => JSON.stringify({ ...DOCUMENT, ...change });

describe("the document of a version", () => {
  test("a document reads back", () => {
    expect(readDocument(JSON.stringify(DOCUMENT))).toEqual({ kind: "document", document: DOCUMENT });
  });

  test("an unknown member and an unknown action are ignored", () => {
    expect(readDocument(textWith({ note: "later", action: "merge" }))).toEqual({
      kind: "document",
      document: { ...DOCUMENT, action: "merge" },
    });
  });

  test("a version says which one it went back to, and every other document is read without the member", () => {
    expect(readDocument(textWith({ action: "revert", wentBackTo: 3 }))).toEqual({
      kind: "document",
      document: { ...DOCUMENT, action: "revert", wentBackTo: 3 },
    });
    const read = readDocument(JSON.stringify(DOCUMENT));
    expect(read.kind === "document" && Object.hasOwn(read.document, "wentBackTo")).toBe(false);
  });

  test("another v is newer, whatever else the document holds", () => {
    for (const v of [2, 0, "1", null]) expect(readDocument(textWith({ v }))).toEqual({ kind: "newer" });
    expect(readDocument('{"v":2}')).toEqual({ kind: "newer" });
  });

  test.each([
    ["no JSON", "{"],
    ["an array", "[]"],
    ["a text", '"v"'],
    ["null", "null"],
    ["no v", textWith({ v: undefined })],
    ["a version that is no whole number", textWith({ version: 1.5 })],
    ["a version of zero", textWith({ version: 0 })],
    ["a version in text", textWith({ version: "7" })],
    ["a time that is no date", textWith({ at: "yesterday" })],
    ["a time in another form", textWith({ at: "2026-12-24T11:02:41Z" })],
    ["a time that is no text", textWith({ at: 1 })],
    ["no author", textWith({ by: undefined })],
    ["an action that is no text", textWith({ action: 1 })],
    ["changed names that are no list", textWith({ changed: "OBJECT_UPLOAD_MAX_BYTES" })],
    ["a changed name that is no text", textWith({ changed: [1] })],
    ["a value that is a number", textWith({ values: { OBJECT_UPLOAD_MAX_BYTES: 5 } })],
    ["values in a list", textWith({ values: ["5"] })],
    ["no values", textWith({ values: undefined })],
    ["a version of zero gone back to", textWith({ wentBackTo: 0 })],
    ["a part of a version gone back to", textWith({ wentBackTo: 1.5 })],
    ["a version gone back to in text", textWith({ wentBackTo: "3" })],
    ["no version gone back to", textWith({ wentBackTo: null })],
    ["a digest that is no text", textWith({ secrets: { SOME_NAME: null } })],
  ])("a shape that does not fit is unreadable: %s", (_what, text) => {
    expect(readDocument(text)).toEqual({ kind: "unreadable" });
  });
});

describe("the values shown of a document nobody vouches for", () => {
  test("are only the names and texts Studio can show", () => {
    const values = {
      OBJECT_UPLOAD_MAX_BYTES: "5",
      X: 7,
      Y: "y".repeat(SETTING_TEXT_MAX + 1),
      "lower case": "a",
      [`A${"B".repeat(64)}`]: "a",
    };
    expect(shownValues(JSON.stringify({ values }))).toEqual({ OBJECT_UPLOAD_MAX_BYTES: "5" });
    const longest = { [`A${"B".repeat(63)}`]: "y".repeat(SETTING_TEXT_MAX) };
    expect(shownValues(JSON.stringify({ v: 9, values: longest }))).toEqual(longest);
  });

  test("are none where there are more than Studio has settings", () => {
    const named = (count: number) =>
      JSON.stringify({ values: Object.fromEntries(Array.from({ length: count }, (_, at) => [`A_${at}`, "1"])) });
    expect(Object.keys(shownValues(named(1000)) ?? {})).toHaveLength(1000);
    expect(shownValues(named(1001))).toBeNull();
  });

  test("are none where the text holds no values to read", () => {
    for (const text of ["{", "[]", "null", "{}", '{"values":[]}', '{"values":"a"}']) {
      expect(shownValues(text)).toBeNull();
    }
  });
});
