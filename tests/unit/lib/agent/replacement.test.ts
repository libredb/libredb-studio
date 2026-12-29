import { describe, expect, test } from "bun:test";
import { attachEditorText, attachFailedQuery, attachObject, attachResult, type Attaching } from "@/lib/agent/attach";
import type { AgentAttachment } from "@/lib/agent/attachments";
import { type AnswerLanguage, replacementOf } from "@/lib/agent/replacement";
import { offsetsOf, rangeBetween, wholeRange } from "@/lib/editor/text-range";
import { answerLanguage } from "@/lib/agent/answer-language";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { publishedClientCatalog } from "../../../helpers/planted-client-catalog";

const CATALOG = publishedClientCatalog();

const TEXT = "SELECT 1;\nSELECT id, nme\nFROM users;\nSELECT 3;\n";
const TAB = { id: "tab-1", name: "Query 1", text: TEXT };
const OTHER = { id: "tab-2", name: "Query 2", text: "SELECT 2" };

/** An SQL engine that knows every mark of a line comment. */
const GRAMMAR = { ...DEFAULT_SQL_GRAMMAR, hash: "comment", doubleSlashComment: true } as const;
const SQL: AnswerLanguage = { fenceTags: new Map([["acmesql", "acmesql"]]), grammar: GRAMMAR, commentMarks: ["--"] };
/** What the desk hands over for an engine of the bundled set. */
const languageOf = (id: string) =>
  answerLanguage(
    CATALOG,
    CATALOG.engines.find((engine) => engine.id === id)!,
  );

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
function written(attachments: readonly AgentAttachment[], answer: string, tab = TAB, language = SQL): string | null {
  const replacement = replacementOf(attachments, answer, [OTHER, tab], language);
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
    const tab = { ...TAB, text: "SELECT nme FROM users;\n" };
    const attachments = [taken(attachEditorText(tab, null))];
    expect(replacementOf(attachments, fenced("SELECT 7;"), [tab], SQL)).toEqual({
      button: "Replace my query",
      query: "SELECT 7;",
      tab: { id: "tab-1", name: "Query 1" },
      range: wholeRange(tab.text),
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
  const replaced = (text: string, part: string, block: string, language = SQL) => {
    const tab = tabOf(text);
    return written([selected(part, tab)], fenced(block), tab, language);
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
  ])("%j with %j replaced by %j", (text, part, block, want) => {
    expect(replaced(text, part, block)).toBe(want);
  });

  test.each([
    // The three of the review's F13: the `;` stands in a comment or in a literal.
    [
      "UPDATE t\nSET a = a -- was: b;\nWHERE id = 1",
      "UPDATE t\nSET a = a -- was: b;",
      "UPDATE t\nSET a = 2",
      "UPDATE t\nSET a = 2\nWHERE id = 1",
    ],
    [
      "DELETE FROM t\n-- WHERE a;\nWHERE id = 1",
      "DELETE FROM t\n-- WHERE a;",
      "DELETE FROM u",
      "DELETE FROM u\nWHERE id = 1",
    ],
    ["UPDATE t SET a = 'x; -- old' WHERE id = 7", "'x; -- old'", "'new'", "UPDATE t SET a = 'new' WHERE id = 7"],
    // A mark inside the block's own literal is no comment, and a `;` in it no end.
    ["UPDATE t SET a = 1 WHERE id = 1", "1", "'http://b -- #c'", "UPDATE t SET a = 'http://b -- #c' WHERE id = 1"],
    ["UPDATE t SET a = 'x';", "UPDATE t SET a = 'x'", "UPDATE t SET a = 'a;#b'", "UPDATE t SET a = 'a;#b';"],
    // The statement goes on behind the place, so the block's own end does not cut it.
    ["DELETE FROM a WHERE id = 5", "DELETE FROM a", "DELETE FROM b;", "DELETE FROM b WHERE id = 5"],
    // The blanks at the ends of a selection keep the words apart.
    ["SELECT a FROM t", "SELECT a ", "SELECT b", "SELECT b FROM t"],
    ["SELECT a FROM t", "SELECT a ", "SELECT b -- c", "SELECT b -- c\n FROM t"],
    // A literal, a quoted name or a comment that is selected whole is replaced as any other part.
    ["SELECT 'a' FROM t", "'a'", "b", "SELECT b FROM t"],
    ["SELECT 1 /* a; */ FROM t", "/* a; */", "AS b", "SELECT 1 AS b FROM t"],
  ])("read by the grammar: %j with %j replaced by %j", (text, part, block, want) => {
    expect(replaced(text, part, block)).toBe(want);
  });

  test.each([
    ["inside a literal", "SET a = '#ff0000' WHERE id = 1", "#ff0000", "#0000ff"],
    ["from a literal into the code behind it", "SELECT 'a b', c FROM t", "b', c", "x"],
    ["inside a quoted name", 'SELECT "a b" FROM t', "a", "c"],
    ["inside a comment", "SELECT 1 -- a b\nFROM t", "a", "c"],
    [
      "the block opens a comment that never ends",
      "DELETE FROM t WHERE id = 1",
      "DELETE FROM t",
      "DELETE FROM t /* the",
    ],
    ["the block opens a literal that never ends", "DELETE FROM t WHERE id = 1", "DELETE FROM t", "DELETE FROM 't"],
    ["the block's comment never ends, and nothing follows", "SELECT 1", "SELECT 1", "SELECT 2 /* the"],
    ["servers differ in where the block's comment ends", "SELECT 1", "SELECT 1", "SELECT 2 -- a\r, 3"],
    ["the block has no code", "SELECT 1;", "SELECT 1;", "-- nothing to change"],
    [
      "the block has two statements for a part of one",
      "DELETE FROM a WHERE id = 1",
      "DELETE FROM a",
      "SELECT 1; DELETE FROM a",
    ],
    ["the block and what stands before it make a comment", "SELECT 5 -a FROM t", "a", "-1"],
    ["the block and what follows it make one literal", "SELECT a'b' FROM t", "a", "'c'"],
  ])("no button: %s", (_name, text, part, block) => {
    expect(replaced(text, part, block)).toBeNull();
  });

  test.each([["d"], ["a_much_longer_name + 1"], ["'x' /* y */"]])(
    "literals, quoted names and comments on both sides of the place stay as they were: %j",
    (block) => {
      const before = `SELECT 'a;', "b -- b", /* c; */ `;
      const after = ` /* e; */, "f -- f", 'g;' -- h;\nFROM t`;
      expect(replaced(`${before}place${after}`, "place", block)).toBe(`${before}${block}${after}`);
    },
  );

  test.each([
    // The letter opens the literal only where it does not end a word.
    ["oracle", "SELECT a ||q'[it's]' FROM t", "|| b", "|| 1 ||"],
    ["spark", "SELECT a ||r'\\d' FROM t", "|| b", "|| 1 ||"],
  ])(
    "no button where the end of the block changes the literal behind the place, %s: %j",
    (engine, text, block, fits) => {
      const language = languageOf(engine);
      expect(replaced(text, "||", block, language)).toBeNull();
      expect(replaced(text, "||", fits, language)).toBe(text.replace("||", fits));
    },
  );

  test("a comment that a backslash carries over the line's end is not let near what follows", () => {
    const carries = { ...SQL, grammar: { ...GRAMMAR, lineCommentBackslashContinues: true } };
    expect(replaced("SELECT a FROM t", "SELECT a", "SELECT b -- c:\\")).toBe("SELECT b -- c:\\\n FROM t");
    expect(replaced("SELECT a FROM t", "SELECT a", "SELECT b -- c:\\", carries)).toBeNull();
    expect(replaced("SELECT a\nFROM t", "SELECT a", "SELECT b -- c:\\", carries)).toBeNull();
  });

  test("a line that separates the statements of a script ends the one before it", () => {
    expect(replaced("BEGIN NULL; END\n/\nSELECT 1", "BEGIN NULL; END", "BEGIN f; END;", languageOf("oracle"))).toBe(
      "BEGIN f; END;\n/\nSELECT 1",
    );
    expect(replaced("SELECT 1\nGO\nSELECT 2", "SELECT 1", "USE b; SELECT 3;", languageOf("mssql"))).toBe(
      "USE b; SELECT 3;\nGO\nSELECT 2",
    );
  });

  test.each([
    // A separator line of the block ends its statement, so no `;` is written behind it.
    ["oracle", "BEGIN\n  a;\nEND;", "BEGIN\n  a;\nEND;", "BEGIN\n  b;\nEND;\n/", "BEGIN\n  b;\nEND;\n/"],
    ["mssql", "SELECT 1;\nSELECT 2", "SELECT 1;", "SELECT 9\nGO", "SELECT 9\nGO\nSELECT 2"],
    ["mssql", "SELECT 1; SELECT 2", "SELECT 1;", "SELECT 9\nGO", "SELECT 9\nGO\n SELECT 2"],
    // One at the end of the replaced text stays, and is not written twice.
    [
      "mssql",
      "CREATE PROCEDURE p AS\n  DELETE FROM a\nGO\nDELETE FROM b\nGO",
      "CREATE PROCEDURE p AS\n  DELETE FROM a\nGO",
      "CREATE PROCEDURE p AS\n  DELETE FROM a WHERE c = 1",
      "CREATE PROCEDURE p AS\n  DELETE FROM a WHERE c = 1\nGO\nDELETE FROM b\nGO",
    ],
    ["oracle", "SELECT 2\n/\nSELECT 1", "SELECT 2\n/", "SELECT 9 -- new", "SELECT 9 -- new\n/\nSELECT 1"],
    ["mssql", "SELECT 1;\ngo\nSELECT 2", "SELECT 1;\ngo", "SELECT 9", "SELECT 9;\ngo\nSELECT 2"],
    ["mssql", "SELECT 1\nGO\nSELECT 2", "SELECT 1\nGO", "SELECT 9\nGO", "SELECT 9\nGO\nSELECT 2"],
    ["mssql", "SELECT 1\nGO\nSELECT 2", "SELECT 1", "SELECT 9\nGO", "SELECT 9\nGO\nSELECT 2"],
    ["mssql", "SELECT 1\r\nGO -- a\r\nSELECT 2", "SELECT 1\r\nGO -- a", "SELECT 9", "SELECT 9\nGO\r\nSELECT 2"],
    ["mssql", "SELECT 1;\nGO\nSELECT 2", "SELECT 1;", "SELECT 9\nGO", "SELECT 9;\nGO\nSELECT 2"],
    // Inside a procedure it would end the procedure.
    [
      "mssql",
      "CREATE PROCEDURE p AS\n  SELECT 1;\n  SELECT 2;",
      "SELECT 1;",
      "SELECT 9\nGO",
      "CREATE PROCEDURE p AS\n  SELECT 9;\n  SELECT 2;",
    ],
    // As many inside as before.
    ["mssql", "USE a\nGO\nSELECT 1", "USE a\nGO\nSELECT 1", "USE b\nGO\nSELECT 1", "USE b\nGO\nSELECT 1"],
    ["mssql", "USE a\nGO\nSELECT 1", "USE a\nGO\nSELECT 1", "SELECT 9", null],
    ["mssql", "SELECT 1", "SELECT 1", "USE b\nGO\nSELECT 1", null],
    // The same sign inside an expression is no separator.
    ["oracle", "SELECT a / b FROM t", "/", "/ 2 /", "SELECT a / 2 / b FROM t"],
    // What follows would become the body of the procedure.
    ["mssql", "SELECT 1;\nDELETE FROM b", "SELECT 1", "CREATE PROCEDURE p AS SELECT 9", null],
  ])("a line that separates statements, %s: %j with %j replaced by %j", (engine, text, part, block, want) => {
    expect(replaced(text, part, block, languageOf(engine))).toBe(want);
  });

  test("a condition behind the place does not move to another statement of the block", () => {
    const text = "SELECT 1;\nDELETE FROM a\nWHERE id = 1";
    const part = "SELECT 1;\nDELETE FROM a";
    expect(replaced(text, part, "SELECT 1;\nDELETE FROM a;\nSELECT 3")).toBeNull();
    // Nothing says which statement of the block the condition is for.
    expect(replaced(text, part, "DELETE FROM a;\nSELECT 9")).toBeNull();
    expect(replaced(text, part, "SELECT 2;\nDELETE FROM b;")).toBeNull();
    expect(replaced(text, "1;\nDELETE FROM a", "2;\nDELETE FROM b")).toBe("SELECT 2;\nDELETE FROM b\nWHERE id = 1");
  });

  const THREE = "SELECT 1;\nSELECT nme FROM a;\nSELECT 3;";
  const BODY = "CREATE PROCEDURE p AS\nBEGIN\n  SELECT 1;\n  SELECT 2;\nEND";
  test.each([
    ["a tab of three, answered with one", THREE, THREE, "SELECT name FROM a;", null],
    ["a tab of three, answered with two", THREE, THREE, "SELECT 1;\nSELECT name FROM a;", null],
    ["a tab of three, answered with three", THREE, THREE, THREE.replace("nme", "name"), THREE.replace("nme", "name")],
    ["one of three", THREE, "SELECT nme FROM a;", "SELECT name FROM a;", THREE.replace("nme", "name")],
    ["two of three, answered with one", THREE, "SELECT 1;\nSELECT nme FROM a;", "SELECT name FROM a;", null],
    ["one, answered with two", "SELECT 1", "SELECT 1", "SELECT 1;\nSELECT 2", "SELECT 1;\nSELECT 2"],
    ["one between comments", "-- a;\nSELECT 1; -- b;", "-- a;\nSELECT 1; -- b;", "SELECT 2", "SELECT 2;"],
    ["two of a body, answered with one", BODY, "SELECT 1;\n  SELECT 2;", "SELECT 9;", null],
  ])("the place holds no more statements than the block: %s", (_what, text, part, block, want) => {
    expect(replaced(text, part, block, languageOf("mssql"))).toBe(want);
  });

  test("what a mark means is the engine's own", () => {
    expect(replaced("SELECT a FROM t", "a", "a # b", languageOf("mysql"))).toBe("SELECT a # b\n FROM t");
    expect(replaced("SELECT a FROM t", "a", "a # b", languageOf("postgres"))).toBe("SELECT a # b FROM t");
  });

  test.each([
    // A document: a `;` is an ordinary character, and a mark could begin a comment only where text follows.
    ["mongodb", '{"a": 1}', '{"a": 1}', '{"a": "x;"}', '{"a": "x;"}'],
    ["mongodb", '{"url": "http://a"}', "http://a", "https://b", null],
    ["mongodb", '{\n"url": "http://a"\n}', '"http://a"', '"https://b"', '{\n"url": "https://b"\n}'],
    // A console: its `;` is a part of the command.
    ["redis", "GET a;", "GET a;", "GET b", "GET b"],
    ["redis", "SET a 1\nGET a", "SET a 1", "SET a #b", "SET a #b\nGET a"],
    ["redis", "SET a #ff0000 EX 60", "#ff0000", "#0000ff", null],
    ["redis", "SET a #ff0000 EX 60", "#ff0000", "blue", "SET a blue EX 60"],
  ])("a language that is not SQL, %s: %j with %j replaced by %j", (engine, text, part, block, want) => {
    const tab = tabOf(text);
    expect(written([selected(part, tab)], fenced(block, engine), tab, languageOf(engine))).toBe(want);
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
      "SELECT id FROM b; -- one\nSELECT 2;",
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
    ["a second block was cut", [selection], `${fenced("SELECT 4")}\n\`\`\`sql\nSELECT 5`],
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
