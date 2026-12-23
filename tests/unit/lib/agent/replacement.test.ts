import { describe, expect, test } from "bun:test";
import { attachEditorText, attachFailedQuery, attachObject, attachResult, type Attaching } from "@/lib/agent/attach";
import type { AgentAttachment } from "@/lib/agent/attachments";
import { type AnswerLanguage, replacementOf } from "@/lib/agent/replacement";
import { offsetsOf, rangeBetween, wholeRange } from "@/lib/editor/text-range";

const TEXT = "SELECT 1;\nSELECT id, nme\nFROM users;\nSELECT 3;\n";
const TAB = { id: "tab-1", name: "Query 1", text: TEXT };
const OTHER = { id: "tab-2", name: "Query 2", text: "SELECT 2" };

/** What the SQL engines of the catalog give. */
const SQL: AnswerLanguage = { fenceTags: new Map([["acmesql", "acmesql"]]), commentMarks: ["--", "#", "//"] };

const taken = (attaching: Attaching): AgentAttachment => {
  if (attaching === null || !("attachment" in attaching)) throw new Error("not attached");
  return attaching.attachment;
};
const selected = (part: string, tab = TAB): AgentAttachment => {
  const start = tab.text.indexOf(part);
  return taken(attachEditorText(tab, { text: part, range: rangeBetween(tab.text, start, start + part.length) }));
};
const fenced = (sql: string, tag = "sql") => `Here it is:\n\n\`\`\`${tag}\n${sql}\n\`\`\`\n\nIt reads one column.`;

/** The tab's text after the replacement, as the editor writes it. */
function written(attachments: readonly AgentAttachment[], answer: string, tab = TAB): string | null {
  const replacement = replacementOf(attachments, answer, [OTHER, tab], SQL);
  if (replacement === null) return null;
  const { start, end } = offsetsOf(tab.text, replacement.range)!;
  return tab.text.slice(0, start) + replacement.text + tab.text.slice(end);
}

describe("what an answer can replace", () => {
  test("a part of a line, with everything around it as it was", () => {
    const attachments = [selected("id, nme")];
    expect(replacementOf(attachments, fenced("id, name"), [TAB], SQL)).toEqual({
      button: "Replace selection",
      query: "id, name",
      tab: { id: "tab-1", name: "Query 1" },
      range: { startLine: 2, startColumn: 8, endLine: 2, endColumn: 15 },
      text: "id, name",
    });
    expect(written(attachments, fenced("id, name"))).toBe(TEXT.replace("nme", "name"));
  });

  test("whole lines keep the line break that was selected with them", () => {
    expect(written([selected("SELECT id, nme\nFROM users;\n")], fenced("SELECT name\nFROM users;"))).toBe(
      "SELECT 1;\nSELECT name\nFROM users;\nSELECT 3;\n",
    );
    expect(written([selected("\nSELECT 3;")], fenced("SELECT 4;"))).toBe(TEXT.replace("3", "4"));
  });

  test("a whole tab", () => {
    const attachments = [taken(attachEditorText(TAB, null))];
    expect(replacementOf(attachments, fenced("SELECT 7;"), [TAB], SQL)).toEqual({
      button: "Replace my query",
      query: "SELECT 7;",
      tab: { id: "tab-1", name: "Query 1" },
      range: wholeRange(TEXT),
      text: "SELECT 7;\n",
    });
  });

  test("the failed query of several, and the semicolon after it is not doubled", () => {
    const statement = "SELECT id, nme\nFROM users";
    const attachments = [taken(attachFailedQuery(TAB, { statement, message: "no column", text: TEXT }))];
    expect(replacementOf(attachments, fenced("SELECT id FROM users;"), [TAB], SQL)?.button).toBe("Replace my query");
    expect(written(attachments, fenced("SELECT id FROM users;"))).toBe("SELECT 1;\nSELECT id FROM users;\nSELECT 3;\n");
    expect(written(attachments, fenced("SELECT id FROM users"))).toBe("SELECT 1;\nSELECT id FROM users;\nSELECT 3;\n");
  });

  test("a query that changes data is written like any other", () => {
    expect(written([selected("SELECT 3")], fenced("DELETE FROM users"))).toBe(
      TEXT.replace("SELECT 3", "DELETE FROM users"),
    );
  });

  test("a fence the model indented is read without that indentation, and lines may end in CRLF", () => {
    const answer = "- this:\r\n\r\n  ```sql\r\n  SELECT 4\r\n    , 5\r\n  ```\r\n";
    expect(written([selected("SELECT 3")], answer)).toBe(TEXT.replace("SELECT 3", "SELECT 4\n  , 5"));
  });
});

describe("what follows the replaced text stays code", () => {
  const tabOf = (text: string) => ({ id: "tab-1", name: "Query 1", text });
  const replaced = (text: string, part: string, block: string) => {
    const tab = tabOf(text);
    return written([selected(part, tab)], fenced(block), tab);
  };

  test.each([
    [
      "DELETE FROM a WHERE id = 5;",
      "DELETE FROM a",
      "DELETE FROM b -- renamed",
      "DELETE FROM b -- renamed\n WHERE id = 5;",
    ],
    [
      "DELETE FROM a WHERE id = 5;",
      "DELETE FROM a",
      "DELETE FROM b # renamed",
      "DELETE FROM b # renamed\n WHERE id = 5;",
    ],
    [
      "DELETE FROM a WHERE id = 5;",
      "DELETE FROM a",
      "DELETE FROM b // renamed",
      "DELETE FROM b // renamed\n WHERE id = 5;",
    ],
    ["SELECT a;\nSELECT 2;", "SELECT a", "SELECT b -- only b", "SELECT b -- only b\n;\nSELECT 2;"],
    // Only the last line can reach what follows.
    ["SELECT a FROM t;", "a", "b, -- first\nc", "SELECT b, -- first\nc FROM t;"],
    // The line ends with the selection: nothing is added.
    ["SELECT a\nFROM t;", "SELECT a", "SELECT b -- only b", "SELECT b -- only b\nFROM t;"],
    // Some dialects carry a line comment over a break behind a backslash.
    ["SELECT a FROM t;", "SELECT a", "SELECT b -- c:\\", "SELECT b -- c:\\\n\n FROM t;"],
    ["SELECT a\nFROM t;", "SELECT a", "SELECT b -- c:\\", "SELECT b -- c:\\\n\nFROM t;"],
  ])("%j with %j replaced by %j", (text, part, block, want) => {
    expect(replaced(text, part, block)).toBe(want);
  });

  test("a comment counts by the marks of the conversation's own language", () => {
    const tab = tabOf("GET key now");
    const attachments = [selected("key", tab)];
    const textIn = (commentMarks: AnswerLanguage["commentMarks"]) =>
      replacementOf(attachments, fenced("key ~ old"), [tab], { ...SQL, commentMarks })?.text;
    expect(textIn(["~"])).toBe("key ~ old\n");
    expect(textIn(["#"])).toBe("key ~ old");
  });

  test.each([
    ["SELECT * FROM a;\nSELECT 2;", "SELECT * FROM a;", "SELECT id FROM b", "SELECT id FROM b;\nSELECT 2;"],
    ["SELECT * FROM a;\nSELECT 2;", "SELECT * FROM a;\n", "SELECT id FROM b", "SELECT id FROM b;\nSELECT 2;"],
    [
      "SELECT * FROM a; -- all\nSELECT 2;",
      "SELECT * FROM a; -- all",
      "SELECT id FROM b",
      "SELECT id FROM b;\nSELECT 2;",
    ],
    [
      "SELECT * FROM a;\nSELECT 2;",
      "SELECT * FROM a;",
      "SELECT id FROM b -- one",
      "SELECT id FROM b -- one\n;\nSELECT 2;",
    ],
    [
      "SELECT * FROM a;\nSELECT 2;",
      "SELECT * FROM a;",
      "SELECT id FROM b; -- one",
      "SELECT id FROM b; -- one\nSELECT 2;",
    ],
    [
      "SELECT * FROM a;\nSELECT 2;",
      "SELECT * FROM a",
      "SELECT id FROM b; -- one",
      "SELECT id FROM b -- one\n;\nSELECT 2;",
    ],
  ])("one semicolon stands between the statements: %j with %j replaced by %j", (text, part, block, want) => {
    expect(replaced(text, part, block)).toBe(want);
  });

  test("the failed query keeps a semicolon that belongs to its place", () => {
    const text = "SELECT 1;\nSELECT * FROM a;\nSELECT 3;";
    const tab = tabOf(text);
    const attachments = [taken(attachFailedQuery(tab, { statement: "SELECT * FROM a;", message: "no", text }))];
    expect(written(attachments, fenced("SELECT * FROM b"), tab)).toBe(text.replace("FROM a", "FROM b"));
  });

  test("blank lines at the ends of the block are not written into the line", () => {
    expect(replaced("SELECT id FROM t;", "id", "\n  \nid, name\n\n")).toBe("SELECT id, name FROM t;");
  });
});

describe("which block is a query", () => {
  test.each([
    ["SQL", true],
    ["", true],
    ["acmesql", true],
    ["text", false],
    ["json", false],
  ])("a block tagged %j: %p", (tag, isQuery) => {
    expect(replacementOf([selected("SELECT 3")], fenced("SELECT 4", tag), [TAB], SQL) !== null).toBe(isQuery);
  });

  test("a query beside another block is still two blocks", () => {
    const answer = `${fenced("no column", "text")}\n${fenced("SELECT 4")}`;
    expect(replacementOf([selected("SELECT 3")], answer, [TAB], SQL)).toBeNull();
  });
});

describe("where nothing can be replaced", () => {
  const selection = selected("SELECT 3");
  test.each<[string, readonly AgentAttachment[], string]>([
    ["the answer has no block", [selection], "SELECT 4"],
    ["it has two", [selection], `${fenced("SELECT 4")}\n${fenced("SELECT 5")}`],
    ["its block was cut", [selection], "```sql\nSELECT 4"],
    ["its block is empty", [selection], fenced(" ")],
    ["nothing was attached", [], fenced("SELECT 4")],
    [
      "what was attached is no text of a tab",
      [taken(attachResult(TAB, "SELECT 3")), taken(attachObject(["users"], "table"))],
      fenced("SELECT 4"),
    ],
    [
      "two texts were attached, and the block is for one of them",
      [selection, selected("SELECT 2", OTHER)],
      fenced("x"),
    ],
    [
      "nobody knows where the failed query stands",
      [taken(attachFailedQuery(TAB, { statement: "SELECT 9", message: "no", text: TEXT }))],
      fenced("SELECT 4"),
    ],
  ])("%s", (_name, attachments, answer) => {
    expect(replacementOf(attachments, answer, [TAB, OTHER], SQL)).toBeNull();
  });

  test("the tab is closed, or changed by one character, and it is back once that is undone", () => {
    expect(replacementOf([selection], fenced("SELECT 4"), [OTHER], SQL)).toBeNull();
    expect(replacementOf([selection], fenced("SELECT 4"), [{ ...TAB, text: `${TEXT} ` }], SQL)).toBeNull();
    expect(replacementOf([selection], fenced("SELECT 4"), [TAB], SQL)).not.toBeNull();
  });

  test("a renamed tab is the same tab, under its new name", () => {
    expect(replacementOf([selection], fenced("SELECT 4"), [{ ...TAB, name: "Report" }], SQL)?.tab.name).toBe("Report");
  });

  test("a stored place the text does not have is not written to", () => {
    const outside = { ...selection, range: { startLine: 90, startColumn: 1, endLine: 91, endColumn: 1 } };
    expect(replacementOf([outside as AgentAttachment], fenced("SELECT 4"), [TAB], SQL)).toBeNull();
  });
});
