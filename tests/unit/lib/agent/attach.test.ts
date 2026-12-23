import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { describe, expect, test } from "bun:test";
import {
  attachEditorText,
  attachFailedQuery,
  type Attaching,
  attachObject,
  attachPlanned,
  attachResult,
  editorTextPlace,
} from "@/lib/agent/attach";
import { attachmentPlace } from "@/lib/agent/attachments";
import { attachmentsOf } from "@/lib/agent/attachment-request";
import { tabTextHash } from "@/lib/agent/text-hash";
import { offsetsOf, rangeBetween, wholeRange } from "@/lib/editor/text-range";

const TEXT = "SELECT 1;\nSELECT id, nme\nFROM users;\nSELECT 3;\n";
const tab = (text = TEXT) => ({ id: "tab-1", name: "Query 1", text });
const held = (text = TEXT) => ({ id: "tab-1", name: "Query 1", textHash: tabTextHash(text) });

function select(part: string, text = TEXT) {
  const start = text.indexOf(part);
  return { text: part, range: rangeBetween(text, start, start + part.length) };
}

/** The attachment, once the server's own check has taken it. */
function attached(attaching: Attaching) {
  if (attaching === null || !("attachment" in attaching)) throw new Error(`not attached: ${JSON.stringify(attaching)}`);
  expect(attachmentsOf([attaching.attachment])).toEqual({ attachments: [attaching.attachment] });
  return attaching.attachment;
}

describe("text of the editor", () => {
  test.each([
    ["part of a line", "id, nme"],
    ["whole lines", "SELECT id, nme\nFROM users;\n"],
  ])("%s goes with its place and the whole tab around it", (_name, part) => {
    const selection = select(part);
    expect(attached(attachEditorText(tab(), selection))).toEqual({
      kind: "editor-text",
      tab: held(),
      range: selection.range,
      whole: false,
      text: part,
      surrounding: TEXT,
    });
  });

  test.each([
    ["nothing is selected", null],
    ["the selection is empty", { text: "", range: { startLine: 2, startColumn: 3, endLine: 2, endColumn: 3 } }],
    ["only blanks are selected", select("\n")],
    ["the selection reaches across the whole text", select(TEXT)],
  ])("the whole tab goes where %s", (_name, selection) => {
    expect(attached(attachEditorText(tab(), selection))).toEqual({
      kind: "editor-text",
      tab: held(),
      range: wholeRange(TEXT),
      whole: true,
      text: TEXT,
    });
  });

  test("an empty tab attaches nothing", () => {
    expect(attachEditorText(tab(" \n"), null)).toBeNull();
  });

  test("a selection of a tab above the bound goes without the tab around it", () => {
    const long = `${"-- a line\n".repeat(2_000)}SELECT 1`;
    const attachment = attached(attachEditorText(tab(long), select("SELECT 1", long)));
    expect(attachment).not.toHaveProperty("surrounding");
    const atTheBound = `${"x".repeat(15_992)}SELECT 1`;
    expect(attached(attachEditorText(tab(atTheBound), select("SELECT 1", atTheBound)))).toHaveProperty(
      "surrounding",
      atTheBound,
    );
    expect(attachment).toHaveProperty("tab.textHash", tabTextHash(long));
  });

  test("a text above the bound is refused with its size, and 16,000 characters are taken", () => {
    const long = "x".repeat(16_001);
    expect(attachEditorText(tab(long), null)).toEqual({
      refusal:
        "Query 1 has 16,001 characters. At most 16,000 can be attached, so nothing was. Select the part you want to ask about.",
    });
    attached(attachEditorText(tab(long.slice(1)), null));
    expect(attachEditorText(tab(`${long}\n`), select(long, long))).toHaveProperty(
      "refusal",
      "Query 1, line 1 has 16,001 characters. At most 16,000 can be attached, so nothing was. Select the part you want to ask about.",
    );
  });
});

describe("the place of what the editor would attach", () => {
  test.each([
    ["a selection", TEXT, select("id, nme\nFROM users;\n")],
    ["nothing selected", TEXT, null],
    ["blanks selected", TEXT, select("\n")],
    ["everything selected", TEXT, select(TEXT)],
  ])("is the one its attachment has, with %s", (_name, text, selection) => {
    expect(editorTextPlace(tab(text), selection)).toBe(
      attachmentPlace(attached(attachEditorText(tab(text), selection))),
    );
  });

  test("is none for an empty tab", () => {
    expect(editorTextPlace(tab(" \n"), null)).toBeNull();
  });
});

describe("the query of a plan", () => {
  const PLANNED = { statement: "SELECT id, nme\nFROM users", text: TEXT };
  const range = { startLine: 2, startColumn: 1, endLine: 3, endColumn: 11 };

  test("goes as the part of its tab that it is", () => {
    expect(attached(attachPlanned(tab(), PLANNED, DEFAULT_SQL_GRAMMAR))).toMatchObject({
      kind: "editor-text",
      range,
      whole: false,
      text: PLANNED.statement,
      surrounding: TEXT,
    });
  });

  test("is the whole tab where the tab holds nothing else", () => {
    expect(
      attached(attachPlanned(tab("SELECT 1\n"), { statement: "SELECT 1", text: "SELECT 1\n" }, DEFAULT_SQL_GRAMMAR)),
    ).toMatchObject({
      whole: true,
      text: "SELECT 1\n",
    });
  });

  test("has the place the run recorded where the tab holds the text twice", () => {
    const text = "SELECT 1;\nSELECT 1;";
    const second = rangeBetween(text, 10, 18);
    expect(
      attached(attachPlanned(tab(text), { statement: "SELECT 1", text, range: second }, DEFAULT_SQL_GRAMMAR)),
    ).toMatchObject({
      range: second,
    });
  });

  test.each([
    ["was extended", "SELECT 1 WHERE id = 1", "SELECT 1 WHERE id = 10001", DEFAULT_SQL_GRAMMAR],
    ["stands in a comment now", "SELECT 1", "SELECT 2; -- SELECT 1", DEFAULT_SQL_GRAMMAR],
    ["stands there twice now", "SELECT 1", "SELECT 1; SELECT 1", DEFAULT_SQL_GRAMMAR],
    ["is in a language whose queries nobody can tell apart", "SELECT 1", "SELECT 1; SELECT 2", null],
  ])("is refused where it %s", (_name, statement, now, grammar) => {
    expect(attachPlanned(tab(now), { statement, text: statement }, grammar)).toHaveProperty("refusal");
  });

  test("is found where the typing moved it, and refused where it is gone", () => {
    expect(attached(attachPlanned(tab(`-- why\n${TEXT}`), PLANNED, DEFAULT_SQL_GRAMMAR))).toMatchObject({
      range: { ...range, startLine: 3, endLine: 4 },
    });
    expect(attachPlanned(tab("SELECT 5;\nSELECT 6"), PLANNED, DEFAULT_SQL_GRAMMAR)).toEqual({
      refusal: "Query 1 has changed since this plan was read. Explain the query again to ask about it.",
    });
  });
});

describe("a failed query", () => {
  const FAILED = { statement: "SELECT id, nme\nFROM users", message: 'column "nme" does not exist', text: TEXT };

  test("goes with its message and the place where it stands in the tab, not the tab's other queries", () => {
    const attachment = attached(attachFailedQuery(tab(), FAILED));
    expect(attachment).toEqual({
      kind: "query-error",
      tab: held(),
      statement: FAILED.statement,
      message: FAILED.message,
      range: { startLine: 2, startColumn: 1, endLine: 3, endColumn: 11 },
    });
  });

  test.each([
    ["the tab was changed since", { ...FAILED, text: "SELECT id, nme\nFROM users" }],
    ["the tab holds it twice", { ...FAILED, statement: "SELECT " }],
    ["it never stood in the tab", { ...FAILED, statement: "SELECT 9" }],
  ])("has no place where %s", (_name, failed) => {
    expect(attached(attachFailedQuery(tab(), failed))).not.toHaveProperty("range");
  });

  test("has the place the run recorded, also where the tab holds the text twice", () => {
    const text = "SELECT 1;\nSELECT 1;";
    const range = rangeBetween(text, 10, 18);
    const attachment = attached(attachFailedQuery(tab(text), { statement: "SELECT 1", message: "no", text, range }));
    expect(attachment).toHaveProperty("range", range);
    expect(offsetsOf(text, range)).toEqual({ start: 10, end: 18 });
  });

  test("a query and an error that are too long together are refused, and one without a message is none", () => {
    expect(attachFailedQuery(tab(), { ...FAILED, message: "y".repeat(16_000) })).toEqual({
      refusal: "The failed query and its error have 16,025 characters. At most 16,000 can be attached, so nothing was.",
    });
    expect(attachFailedQuery(tab(), { ...FAILED, message: " " })).toBeNull();
    expect(attachFailedQuery(tab(), { ...FAILED, statement: "" })).toBeNull();
  });
});

describe("a result and an object", () => {
  test("a result is the query behind it", () => {
    expect(attached(attachResult(tab(), "SELECT 3"))).toEqual({ kind: "result", tab: held(), statement: "SELECT 3" });
    expect(attachResult(tab(), "")).toBeNull();
    expect(attachResult(tab(), "x".repeat(16_001))).toEqual({
      refusal: "The query of this result has 16,001 characters. At most 16,000 can be attached, so nothing was.",
    });
  });

  test("an object is its address and the engine's own word", () => {
    expect(attached(attachObject(["public", "orders"], "materialized view"))).toEqual({
      kind: "object",
      address: ["public", "orders"],
      objectKind: "materialized view",
    });
  });
});
