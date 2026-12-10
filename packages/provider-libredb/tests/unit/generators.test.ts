/**
 * What a tree click and Generate Command write for a LibreDB key grouping or key: the dialect's request functions
 * (`libredbTableQuery` and `libredbSelectQuery` in ../../src/generators). Ported from the LibreDB cases of Studio's
 * generator tests (tests/unit/lib/query-generators.test.ts at 1689df5c3, "LibreDB dialect" and "generateSelectQuery,
 * LibreDB dialect"), each called as Studio's host calls a request function: the object's path, its columns as
 * `{ name, type }` records, and the request's scope.
 */
import { describe, expect, test } from "bun:test";
import type { DialectRequestColumn, DialectRequestScope } from "@libredb/provider-sdk/calls";
import { libredbSelectQuery, libredbTableQuery } from "../../src/generators";

const SCOPE: DialectRequestScope = { namesKey: false, readOnly: false };

const table = (path: readonly string[]) => libredbTableQuery(path, [], SCOPE);
const select = (path: readonly string[], columns: readonly DialectRequestColumn[]) =>
  libredbSelectQuery(path, columns, SCOPE);

/** The runnable command lines of a text: the use-case comments and blank lines dropped. */
const commandLines = (out: string | null): string[] =>
  (out ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

const HEADER_DASH = "\u2014";
const LINE_BREAK_NOTE =
  "# This key's name contains a line break. LibreDB commands are line-oriented, so no generated line can address it.";

const kvColumns: DialectRequestColumn[] = [
  { name: "key", type: "string" },
  { name: "value", type: "string" },
];
const relationalColumns: DialectRequestColumn[] = [
  { name: "id", type: "string" },
  { name: "age", type: "number" },
  { name: "active", type: "boolean" },
];

describe("libredbTableQuery", () => {
  test('a ":*" prefix group scans with prefix', () => {
    expect(table(["users:*"])).toBe("prefix users:");
  });

  test("a bare (no-colon) group reads with get", () => {
    expect(table(["orphan"])).toBe("get orphan");
  });

  test("takes the last segment of the path, and refuses an empty path", () => {
    expect(table(["ignored", "users:*"])).toBe("prefix users:");
    expect(() => table([])).toThrow("Cannot generate a query: the object address has no segments.");
  });

  // A tree click runs what it writes, and a key name is server data interpolated raw into a line-oriented grammar: for
  // a key named `x\ndelete billing:2024` the click used to write `get x\ndelete billing:2024`, a runnable delete on its
  // second line one Run Selected away. So it writes the note and no command (U11).
  test("a newline-bearing key name emits the note and NO command", () => {
    const out = table(["x\ndelete billing:2024"]);
    expect(commandLines(out)).toEqual([]);
    expect(out).toBe(LINE_BREAK_NOTE);
  });

  test("a bare CR in a key name refuses the same way (U11)", () => {
    expect(table(["x\rdelete billing:2024"])).toBe(LINE_BREAK_NOTE);
  });

  test("a newline-bearing PREFIX GROUP refuses too (U11)", () => {
    expect(table(["x\ndelete billing:2024:*"])).toBe(LINE_BREAK_NOTE);
  });

  test("Scan Keys and the cheatsheet share one refusal note (U11)", () => {
    const note = table(["x\ndelete billing:2024"]);
    expect(note).not.toBeNull();
    expect(select(["x\ndelete billing:2024"], [])).toContain(note as string);
  });

  // The SDK refuses a request holding a control character other than a line feed, a format character or a line or
  // paragraph separator, so a key holding one is answered with a note as a line break is, and never with a command
  // the host would refuse.
  test.each(["a\tb", "a\u200bb", "a\u2028b", "a\u0085b", "a\u007fb"])(
    "a key holding %p, which no request may hold, gets the note and no command",
    (name) => {
      const out = table([name]);
      expect(commandLines(out)).toEqual([]);
      expect(out).toBe(
        "# This key's name holds a character a request cannot hold, so no generated line can address it.",
      );
    },
  );
});

describe("libredbSelectQuery", () => {
  test("output carries explanatory # comments", () => {
    const out = select(["users:*"], kvColumns);
    expect((out ?? "").split("\n").some((line) => line.trim().startsWith("#"))).toBe(true);
  });

  test("a node name containing a newline emits a note and NO command line (#427)", () => {
    const out = select(["x\ndelete billing:2024"], kvColumns);
    expect((out ?? "").split("\n")[0]).toBe(
      `# LibreDB commands for "x\\ndelete billing:2024" ${HEADER_DASH} select a line and Run Selected.`,
    );
    expect(commandLines(out)).toEqual([]);
    expect(out).toContain(LINE_BREAK_NOTE);
    expect(out).not.toContain("delete billing:2024\n");
  });

  test("a node name containing a bare CR emits the same note (#427)", () => {
    expect(commandLines(select(["x\rdelete billing:2024"], kvColumns))).toEqual([]);
  });

  test("a PREFIX GROUP whose name contains a newline emits the same note (#427)", () => {
    expect(commandLines(select(["x\ndelete billing:2024:*"], kvColumns))).toEqual([]);
  });

  test("an ordinary node name still renders unescaped in the header (#427)", () => {
    expect((select(["users:*"], kvColumns) ?? "").split("\n")[0]).toBe(
      `# LibreDB commands for "users:*" ${HEADER_DASH} select a line and Run Selected.`,
    );
  });

  test("a name holding a format character is named by its escape in the header, and gets the note", () => {
    const out = select(["a\u200bb:*"], kvColumns);
    expect((out ?? "").split("\n")[0]).toBe(
      `# LibreDB commands for "a\\u200bb:*" ${HEADER_DASH} select a line and Run Selected.`,
    );
    expect(commandLines(out)).toEqual([]);
    expect(out).toContain("# This key's name holds a character a request cannot hold");
  });

  test("relational group: put example is a concrete JSON object from the columns", () => {
    expect(commandLines(select(["users:*"], relationalColumns))).toEqual([
      "prefix users:",
      "get users:1",
      `put users:1 '{"id":"example","age":1,"active":true}'`,
      "delete users:1",
    ]);
  });

  test("raw kv group (key/value columns): put example uses a plain value", () => {
    expect(commandLines(select(["config:*"], kvColumns))).toEqual([
      "prefix config:",
      "get config:1",
      "put config:1 example",
      "delete config:1",
    ]);
  });

  test("bare (no-colon) group: get/put/delete on the key itself, no prefix scan", () => {
    expect(commandLines(select(["orphan"], kvColumns))).toEqual(["get orphan", "put orphan example", "delete orphan"]);
  });

  test("relational group: object and unknown column types map to example JSON values", () => {
    const exoticColumns: DialectRequestColumn[] = [
      { name: "id", type: "string" },
      { name: "meta", type: "object" },
      { name: "notes", type: "text" },
    ];
    expect(commandLines(select(["things:*"], exoticColumns))).toContain(
      `put things:1 '{"id":"example","meta":{},"notes":"example"}'`,
    );
  });

  test("document collection (id/document columns): put example is a small JSON object", () => {
    const docColumns: DialectRequestColumn[] = [
      { name: "id", type: "string" },
      { name: "document", type: "object" },
    ];
    expect(commandLines(select(["articles:*"], docColumns))).toContain(`put articles:1 '{"name":"example"}'`);
  });

  test("every command line is a concrete, directly-runnable verb (no placeholders)", () => {
    for (const line of commandLines(select(["people:*"], kvColumns))) {
      expect(["prefix", "get", "put", "delete"]).toContain(line.split(" ")[0]);
      expect(line).not.toContain("<");
    }
  });
});
