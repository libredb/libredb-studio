import { describe, test, expect } from "bun:test";
import {
  consoleTextByteLimit,
  statementRefusal,
  typeStatementLanguageRow,
  vocabularySendsToModel,
  vocabularyTypedConfirmation,
} from "../../helpers/browser-gate-by-type";
import { consoleTextOverLimit, rowDecidesAlone, rowNamesAsked } from "@/lib/db/statement-language-row";
import type { DatabaseType } from "@/lib/types";
import * as browserGate from "@/lib/db/destructive-commands";
import { servedEngine } from "@/lib/catalog/client-catalog";
import {
  hasUnreadableRun as entryHasUnreadableRun,
  isDangerousQuery as entryIsDangerousQuery,
  readingOfEngine,
  readingOfRecord,
  statementAsks,
  unreadableRun,
} from "@/lib/sql/dangerous-query";
import { rowRefusal, rowTextByteLimit } from "@/lib/db/statement-language-row";
import { plantedGateCatalog } from "../../helpers/planted-gate-catalog";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../helpers/outside-the-union";
import { STAND_IN_TYPE, standInCatalog, standInEntry } from "../../helpers/stand-in-vocabulary";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

// The facts behind the confirmation gate for the engines whose query text is not
// SQL. The gate itself (`isDangerousQuery`) is tested in
// tests/components/QuerySafetyDialog.test.tsx; this file pins the vocabulary and the
// readers it is driven from, because they are what decides whether an operator is
// asked before a FLUSHALL or a deleteMany runs.

describe("a row's named operations (rowNamesAsked)", () => {
  // ── The entry decides which types this reader answers about ───────────────

  // PostgreSQL alone: the other legacy SQL engine left with DuckDB's move into its provider package (backlog PP398).
  test.each<["postgres"]>([["postgres"]])("answers false for %s, whose text a SQL reader reads", (type) => {
    // Not "safe": these types carry no confirmation part, because their statements are
    // read by the SQL half of the gate. A row here would be a second, weaker opinion.
    expect(rowAsks("DROP TABLE users", type)).toBe(false);
  });

  test("answers false with no type at all", () => {
    expect(rowAsks("FLUSHALL")).toBe(false);
  });

  // ── A row that names no operation ────────────────────────────────────────

  test("names nothing on a row that names no operation, whatever the text", () => {
    // The stand-in's part names no operation and reads none from any text: a text that names a SQL write, one that
    // never closes and none at all are each a run the row has nothing to ask about.
    const row = browserGate.engineStatementLanguageRow(standInEntry());
    expect(row?.operations.size).toBe(0);
    for (const query of ["update", "DELETE", "# nightly\nalter", "DROP TABLE users", "sum((", ""]) {
      expect({ query, asks: rowNamesAsked(row, query) }).toEqual({ query, asks: false });
    }
  });
});

describe("a row deciding alone (rowDecidesAlone)", () => {
  // The rows the gate reads without its SQL keyword test in front. A row that does not decide alone keeps
  // that test as a backstop; a type with no row is read by the SQL half entirely.
  test("is true exactly for the published engines whose record grants decidesAlone", () => {
    const records = [...publishedServerCatalog().engines.values()];
    // Vacuity over every published engine's grants: some rows decide alone, and not every one.
    const granted = nonEmptySubjects(
      "the published engines granted decidesAlone",
      records.filter(({ grants }) => grants.decidesAlone).map(({ id }) => id),
    );
    expect(granted.length).toBeLessThan(records.length);
    const deciding = records.filter(({ id, grants }) => rowDecidesAlone(typeStatementLanguageRow(id), grants));
    expect(deciding.map(({ id }) => id)).toEqual([...granted]);
  });

  test("is false with no type at all", () => {
    for (const { grants } of publishedServerCatalog().engines.values()) {
      expect(rowDecidesAlone(typeStatementLanguageRow(), grants)).toBe(false);
    }
  });

  // The row is the gate's whole answer only where the engine's register row grants its claim: the planted stand-in's
  // grants are its record's, its package engine's row granting no decides-alone claim.
  test("is false for a row whose claim the review record does not list", () => {
    const row = browserGate.engineStatementLanguageRow(standInEntry());
    expect(row?.decidesAlone).toBe(true);
    const record = standInCatalog().server.engines.get(STAND_IN_TYPE);
    if (record === undefined) throw new Error(`the stand-in's catalog serves no ${STAND_IN_TYPE}`);
    expect(record.grants.decidesAlone).toBe(false);
    expect(rowDecidesAlone(row, record.grants)).toBe(false);
  });
});

// The two fields a row declares for the dialog rather than for the gate's yes or no (#1089, section 5.5 and E10).
// These tests read the stand-in's entry carrying a confirmation part of their own (`standInEntry`), so each rule is
// pinned apart from any engine's own language. A package's typed confirmation is its own reader's, which runs on the
// server and never in the browser, so the row the browser compiles states none; the server's reading of a typed ask is
// held by the server readers' tests over the stand-in's record (tests/helpers/stand-in-record.ts).

describe("vocabularyTypedConfirmation", () => {
  test.each<[DatabaseType, string]>([["libredb", "DROP TABLE users"]])(
    "asks for nothing to be typed on %s, whose row declares no typed confirmation or which has no row",
    (type, text) => {
      expect(vocabularyTypedConfirmation(type, text)).toBeUndefined();
    },
  );

  test("asks for nothing to be typed with no type at all", () => {
    expect(vocabularyTypedConfirmation(undefined, "FLUSHALL")).toBeUndefined();
  });

  test("asks for nothing to be typed on a row whose reader is its package's own, which the browser does not hold", () => {
    const entry = standInEntry({ reader: "package-function", function: "confirmationReader" });
    expect(browserGate.engineStatementLanguageRow(entry)?.typedConfirmation).toBeUndefined();
    expect(browserGate.vocabularyTypedConfirmation(entry, "wipe-all")).toBeUndefined();
  });
});

describe("vocabularySendsToModel", () => {
  // What the dialog did for every engine before the field existed, but for the engines whose census module states
  // `sendsStatementsToModel: false`, whose rows keep their statements, values included, on this deployment (#1089 E10).

  test("sends with no type at all", () => {
    expect(vocabularySendsToModel()).toBe(true);
  });

  test("keeps a row's statements on this device where it declares safetyAnalysis: false, and only there", () => {
    expect(browserGate.vocabularySendsToModel(standInEntry({ safetyAnalysis: false }))).toBe(false);
    expect(browserGate.vocabularySendsToModel(standInEntry())).toBe(true);
  });
});

/**
 * The editor's refusal: a statement a row's `refuse` or `maxTextBytes` refuses is never sent and never stored. The
 * browser compiles a row's bound from the confirmation part its entry carries, read here on the stand-in's entry
 * (`standInEntry`), so the rule is pinned apart from any engine's own language; a refusal of the row's own is a console
 * route reader's, pinned beside that reader (tests/unit/db/console-route-reader.test.ts), or a package's own reader's,
 * which runs on the server.
 */
describe("statementRefusal and the console text bound", () => {
  test("refuses nothing and reads no bound with no type at all, or on a row that states no bound", () => {
    expect(consoleTextByteLimit()).toBeUndefined();
    expect(statementRefusal("FLUSHALL")).toBeUndefined();
    const entry = standInEntry();
    expect(browserGate.consoleTextByteLimit(entry)).toBeUndefined();
    expect(browserGate.statementRefusal("x".repeat(10_000), entry)).toBeUndefined();
  });

  test("refuses a text over the row's bound by its size, and sends every text within it", () => {
    const entry = standInEntry({ maxTextBytes: 8 });
    expect(browserGate.consoleTextByteLimit(entry)).toBe(8);
    expect(browserGate.statementRefusal("123456789", entry)).toBe(
      "The statement is 9 bytes in UTF-8, over the 8-byte limit for this connection type. Shorten it to run it.",
    );
    expect(browserGate.statementRefusal("12345678", entry)).toBeUndefined();
    expect(browserGate.statementRefusal("abcd", standInEntry({ maxTextBytes: 4 }))).toBeUndefined();
  });

  test("counts UTF-8 bytes: an accent is two, an emoji four, a lone surrogate three", () => {
    expect(consoleTextOverLimit("é".repeat(4), 7)).toBe(
      "The statement is 8 bytes in UTF-8, over the 7-byte limit for this connection type. Shorten it to run it.",
    );
    expect(consoleTextOverLimit("é".repeat(4), 8)).toBeUndefined();
    expect(consoleTextOverLimit("\u{1F600}\u{1F600}", 8)).toBeUndefined();
    expect(consoleTextOverLimit("\u{1F600}\u{1F600}", 7)).toContain("8 bytes");
    expect(consoleTextOverLimit("\ud800", 2)).toContain("3 bytes");
    expect(consoleTextOverLimit("€", 2)).toContain("3 bytes");
  });

  test("counts what Buffer.byteLength counts", () => {
    for (const text of ["", "ascii", "çğış", "日本語", "\u{1F600} ok", "\ud800x", "x\udc00", "a߿bࠀc"]) {
      const bytes = Buffer.byteLength(text, "utf8");
      expect(consoleTextOverLimit(text, bytes)).toBeUndefined();
      if (bytes > 0) expect(consoleTextOverLimit(text, bytes - 1)).toContain(`${bytes} bytes`);
    }
  });

  test("never quotes the text it refuses", () => {
    expect(consoleTextOverLimit("SECRET-TEXT", 3)).not.toContain("SECRET");
  });
});

describe("a type outside the union (FND-1)", () => {
  // Each reader reads the row through the type-id check: `undefined` keeps the no-connection reading its docblock
  // states, a type id reads its row or none, and anything else is refused by name, so a prototype key never reaches an
  // `Object.prototype` member and a value that only spells a type id through coercion never reads that type's row.
  const READERS: readonly (readonly [string, (databaseType: DatabaseType | undefined) => unknown])[] = [
    ["typeStatementLanguageRow", (type) => typeStatementLanguageRow(type)],
    ["vocabularyTypedConfirmation", (type) => vocabularyTypedConfirmation(type, "del /App/ --prefix")],
    ["vocabularySendsToModel", (type) => vocabularySendsToModel(type)],
    ["consoleTextByteLimit", (type) => consoleTextByteLimit(type)],
    ["statementRefusal", (type) => statementRefusal("FLUSHALL", type)],
  ];
  const ROWS = READERS.flatMap(([reader, read]) =>
    OUTSIDE_THE_UNION.map(([label, value]) => [reader, label, read, value] as const),
  );

  test.each(ROWS)("%s refuses %s by name", (_reader, _label, read, value) => {
    expect(refusalThrownBy(() => read(value as DatabaseType))).toEqual(refusalOf(value));
  });

  test("with no type at all, each keeps the no-connection reading", () => {
    expect(READERS.map(([reader, read]) => [reader, read(undefined)])).toEqual([
      ["typeStatementLanguageRow", null],
      ["vocabularyTypedConfirmation", undefined],
      ["vocabularySendsToModel", true],
      ["consoleTextByteLimit", undefined],
      ["statementRefusal", undefined],
    ]);
  });

  test("a type id with no row reads none, and one with a row reads it", () => {
    // PostgreSQL's package engine reads SQL and states no statement language row; LibreDB, read here before its move
    // into its provider package (#3182), states one as data now.
    expect(READERS.map(([reader, read]) => [reader, read("postgres")])).toEqual([
      ["typeStatementLanguageRow", null],
      ["vocabularyTypedConfirmation", undefined],
      ["vocabularySendsToModel", true],
      ["consoleTextByteLimit", undefined],
      ["statementRefusal", undefined],
    ]);
    // A row whose reader cannot read the text, which the gate asks about: a package's own reader, which the browser
    // does not hold.
    const row = browserGate.engineStatementLanguageRow(
      standInEntry({ reader: "package-function", function: "confirmationReader" }),
    );
    expect(rowNamesAsked(row, "SELECT 1")).toBe(true);
  });
});

describe("the browser's gate on an engine's catalog entry", () => {
  test("the browser's gate compiles a package engine's row from its entry's confirmation part", () => {
    const planted = plantedGateCatalog();
    const entry = planted.entry("language");
    const server = readingOfRecord(planted.record("language"));
    // The row's loosening claims count as the entry's grants grant them: the register row reviewed the language data.
    expect([entry.grants.decidesAlone, entry.grants.readsSqlText]).toEqual([true, false]);

    const row = browserGate.engineStatementLanguageRow(entry);
    if (row === null) throw new Error("a package engine whose entry carries a confirmation part has no row");
    expect(Object.isFrozen(row)).toBe(true);
    expect(browserGate.engineStatementLanguageRow(entry)).toBe(row);
    expect([row.operations.size, row.decidesAlone, row.safetyAnalysis, rowTextByteLimit(row)]).toEqual([
      0,
      true,
      false,
      4096,
    ]);

    const over = "x".repeat(4097);
    for (const statement of ["SELECT 1", "DELETE FROM t", "", "x".repeat(4096), over]) {
      const at = statement.slice(0, 20);
      expect([at, row.read(statement)]).toEqual([at, []]);
      expect([at, entryIsDangerousQuery(statement, entry)]).toEqual([at, statementAsks(statement, server)]);
      expect([at, entryHasUnreadableRun(statement, entry)]).toEqual([at, unreadableRun(statement, server)]);
      expect([at, browserGate.statementRefusal(statement, entry)]).toEqual([at, rowRefusal(server.row, statement)]);
      expect([at, browserGate.vocabularyTypedConfirmation(entry, statement)]).toEqual([at, undefined]);
    }
    // Every statement within the bound runs, as the server's verdict says, and the bound refuses past it.
    expect(["SELECT 1", "DELETE FROM t", ""].map((statement) => entryIsDangerousQuery(statement, entry))).toEqual([
      false,
      false,
      false,
    ]);
    expect(browserGate.statementRefusal(over, entry)).toBe(consoleTextOverLimit(over, 4096));
    expect(browserGate.consoleTextByteLimit(entry)).toBe(rowTextByteLimit(server.row));
    expect(browserGate.vocabularySendsToModel(entry)).toBe(false);
    expect(server.row?.safetyAnalysis).toBe(false);
  });

  test("an engine with no granted language is read by Studio's default", () => {
    const planted = plantedGateCatalog();
    for (const role of ["languageNoRow", "sql"] as const) {
      const entry = planted.entry(role);
      const server = readingOfRecord(planted.record(role));
      const reading = readingOfEngine(entry);
      expect([role, reading.grammar, reading.grants.reviewedGrammar]).toEqual([role, null, false]);
      for (const statement of ["SELECT 1", "DELETE FROM t", "", "SELECT 'abc"]) {
        const at = [role, statement];
        expect([...at, entryIsDangerousQuery(statement, entry)]).toEqual([...at, true]);
        expect([...at, entryIsDangerousQuery(statement, entry)]).toEqual([...at, statementAsks(statement, server)]);
        expect([...at, entryHasUnreadableRun(statement, entry)]).toEqual([...at, false]);
        expect([...at, entryHasUnreadableRun(statement, entry)]).toEqual([...at, unreadableRun(statement, server)]);
      }
    }
    // The language engine's row is still read for what restricts: its bound refuses past 4,096 bytes, as on the server.
    const languageNoRow = planted.entry("languageNoRow");
    const over = "x".repeat(4097);
    expect(browserGate.statementRefusal(over, languageNoRow)).toBe(consoleTextOverLimit(over, 4096));
    expect(browserGate.statementRefusal(over, languageNoRow)).toBe(
      rowRefusal(planted.record("languageNoRow").statementLanguageRow, over),
    );
    expect(browserGate.engineStatementLanguageRow(planted.entry("sql"))).toBeNull();
  });

  test("a row is compiled from an entry once per entry object, and an entry carrying no confirmation part has none", () => {
    expect(browserGate.engineStatementLanguageRow(servedEngine(standInCatalog().client, STAND_IN_TYPE))).toBeNull();

    // A planted package engine's entry carrying a confirmation part: compiled once per entry object.
    const entry = plantedGateCatalog().entry("language");
    const row = browserGate.engineStatementLanguageRow(entry);
    expect(row).not.toBeNull();
    expect(browserGate.engineStatementLanguageRow(entry)).toBe(row);
    const again = plantedGateCatalog().entry("language");
    const other = browserGate.engineStatementLanguageRow(again);
    expect(other).not.toBe(row);
    expect([other?.decidesAlone, rowTextByteLimit(other ?? null)]).toEqual([row?.decidesAlone, rowTextByteLimit(row)]);
  });
});
