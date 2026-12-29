import { describe, expect, test } from "bun:test";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { committedPackageGrammar } from "../../helpers/committed-package-catalog";
import { batchScriptGrammar, plantedSqlGrammar } from "../../helpers/planted-sql-grammar";
import {
  cursorTarget,
  RunTargetRangeError,
  runnableTarget,
  runTarget,
  selectionTarget,
  type RunTargetInput,
} from "@/lib/sql/run-target";

const PLANTED = plantedSqlGrammar();
const BATCHES = batchScriptGrammar();
const DUCKDB = committedPackageGrammar("provider-duckdb", "duckdb");
const POSTGRES = committedPackageGrammar("provider-postgres", "postgres");
const TWO = "SELECT 1;\n\nSELECT 2;"; // targets [0, 8) and [11, 19); length 20
/** A rule that holds a grammar, as `runnableTarget` takes it. */
type GrammarInput = RunTargetInput & { readonly grammar: SqlGrammar };
const sqlAt = (text: string, cursor: number, over: Partial<GrammarInput> = {}): GrammarInput => ({
  text,
  selection: { start: cursor, end: cursor },
  cursor,
  editorLanguage: "sql",
  statementTerminator: undefined,
  grammar: PLANTED,
  ...over,
});

describe("a selection", () => {
  test("is sent as selected, its `;` kept", () => {
    expect(runTarget(sqlAt(TWO, 20, { selection: { start: 11, end: 20 } }))).toEqual({
      statement: "SELECT 2;",
      range: { start: 11, end: 20 },
    });
  });

  test("a blank selection falls through to the cursor", () => {
    expect(runTarget(sqlAt(TWO, 11, { selection: { start: 9, end: 11 } }))).toEqual({
      statement: "SELECT 2",
      range: { start: 11, end: 19 },
    });
    expect(
      selectionTarget("   \n  ", { editorLanguage: "sql", statementTerminator: undefined, grammar: PLANTED }),
    ).toBeNull();
  });

  test("one statement under a terminator-less engine is read through the splitter (#1414)", () => {
    expect(
      runTarget(
        sqlAt("SELECT a FROM t LIMIT 2;", 24, {
          selection: { start: 0, end: 24 },
          statementTerminator: "none",
          grammar: DUCKDB,
        }),
      ),
    ).toEqual({ statement: "SELECT a FROM t LIMIT 2", range: { start: 0, end: 24 } });
  });

  test("several statements under a terminator-less engine are sent as selected", () => {
    expect(
      runTarget(
        sqlAt("SELECT 1; SELECT 2;", 19, {
          selection: { start: 0, end: 19 },
          statementTerminator: "none",
          grammar: DUCKDB,
        }),
      ),
    ).toEqual({ statement: "SELECT 1; SELECT 2;", range: { start: 0, end: 19 } });
  });

  test("one statement on an engine with a terminator keeps its `;`", () => {
    expect(
      runTarget(sqlAt("SELECT a FROM t LIMIT 2;", 24, { selection: { start: 0, end: 24 }, grammar: DUCKDB })),
    ).toEqual({ statement: "SELECT a FROM t LIMIT 2;", range: { start: 0, end: 24 } });
  });

  test("the terminator exception applies to the sql editor language only", () => {
    expect(selectionTarget("SELECT 1;", { editorLanguage: "json", statementTerminator: "none", grammar: DUCKDB })).toBe(
      "SELECT 1;",
    );
  });
});

describe("the cursor", () => {
  const FIRST = { statement: "SELECT 1", range: { start: 0, end: 8 } };
  const SECOND = { statement: "SELECT 2", range: { start: 11, end: 19 } };

  test("inside the first statement", () => {
    expect(runTarget(sqlAt(TWO, 4))).toEqual(FIRST);
  });

  test("at the first statement's end, before and after its `;`", () => {
    expect(runTarget(sqlAt(TWO, 8))).toEqual(FIRST);
    expect(runTarget(sqlAt(TWO, 9))).toEqual(FIRST);
  });

  test("between statements, the last one starting at or before the cursor", () => {
    expect(runTarget(sqlAt(TWO, 10))).toEqual(FIRST);
  });

  test("at the second statement's start and at the end of the text", () => {
    expect(runTarget(sqlAt(TWO, 11))).toEqual(SECOND);
    expect(runTarget(sqlAt(TWO, 20))).toEqual(SECOND);
  });

  test("before the first statement, the first one", () => {
    expect(runTarget(sqlAt("\n\nSELECT 1;", 0))).toEqual({ statement: "SELECT 1", range: { start: 2, end: 10 } });
  });

  test("a procedural body is one target", () => {
    const FN = "CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$;\nSELECT 2;";
    expect(runTarget(sqlAt(FN, 60))).toEqual({
      statement: "CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$",
      range: { start: 0, end: 77 },
    });
  });

  test("a batch offers its statements one by one, under a batch script grammar (#1312)", () => {
    const BATCH = "SELECT 1; DELETE FROM t\nGO\nSELECT 2";
    expect(runTarget(sqlAt(BATCH, 3, { grammar: BATCHES }))).toEqual({
      statement: "SELECT 1",
      range: { start: 0, end: 8 },
    });
    expect(runTarget(sqlAt(BATCH, 15, { grammar: BATCHES }))).toEqual({
      statement: "DELETE FROM t",
      range: { start: 10, end: 23 },
    });
  });

  test("a procedure batch is one target, under a batch script grammar (#1312)", () => {
    const PROC = "CREATE PROCEDURE p AS BEGIN SET NOCOUNT ON; SELECT 1; END\nGO\nSELECT 2";
    expect(runTarget(sqlAt(PROC, 50, { grammar: BATCHES }))).toEqual({
      statement: "CREATE PROCEDURE p AS BEGIN SET NOCOUNT ON; SELECT 1; END",
      range: { start: 0, end: 57 },
    });
  });

  test("cursorTarget answers the split statement, or null outside the sql language", () => {
    const current = cursorTarget(TWO, 4, { editorLanguage: "sql", grammar: PLANTED });
    expect(current?.sql).toBe("SELECT 1");
    expect(current?.start).toBe(0);
    expect(current?.end).toBe(8);
    expect(cursorTarget(TWO, 4, { editorLanguage: "json", grammar: PLANTED })).toBeNull();
  });
});

describe("no grammar", () => {
  test("with no grammar the rule finds no statement at the cursor, and sends a selection as written", () => {
    const rule = { editorLanguage: "sql" as const, statementTerminator: "none" as const, grammar: null };
    // Under a terminator-less engine a one-statement selection is read through the splitter; with no grammar it is
    // sent exactly as selected.
    expect(selectionTarget("SELECT 1;", rule)).toBe("SELECT 1;");
    expect(selectionTarget("SELECT 1;", { ...rule, grammar: DUCKDB })).toBe("SELECT 1");
    expect(selectionTarget("   ", rule)).toBeNull();
    expect(cursorTarget(TWO, 12, rule)).toBeNull();
    // So the whole rule sends the selection, or else the whole text with no range.
    expect(runTarget({ ...sqlAt(TWO, 12), grammar: null })).toEqual({ statement: TWO });
    expect(runTarget({ ...sqlAt(TWO, 12, { selection: { start: 11, end: 20 } }), grammar: null })).toEqual({
      statement: "SELECT 2;",
      range: { start: 11, end: 20 },
    });
  });
});

describe("the whole text", () => {
  test("another editor language sends the whole text, with no range", () => {
    const answer = runTarget(sqlAt('{"find":"users"}', 3, { editorLanguage: "json" }));
    expect(answer).toEqual({ statement: '{"find":"users"}' });
    expect("range" in answer).toBe(false);
  });

  test("a text with no statement is sent whole, with no range", () => {
    const empty = runTarget(sqlAt("", 0));
    const blank = runTarget(sqlAt("   \n", 2));
    expect(empty).toEqual({ statement: "" });
    expect(blank).toEqual({ statement: "   \n" });
    expect("range" in empty).toBe(false);
    expect("range" in blank).toBe(false);
  });

  test("a text of only comments is one target", () => {
    expect(runTarget(sqlAt("-- only a comment\n", 0))).toEqual({
      statement: "-- only a comment",
      range: { start: 0, end: 17 },
    });
  });
});

describe("offsets it cannot honour", () => {
  test("a selection out of order or out of the text, or a cursor past the text, throws RangeError", () => {
    expect(() => runTarget(sqlAt(TWO, 5, { selection: { start: 5, end: 2 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 5, { selection: { start: -1, end: 0 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 5, { selection: { start: 0, end: 21 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 21))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 21, { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, -1, { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
  });

  test("an offset that is not an integer throws RangeError, never a coerced slice", () => {
    const loose = (value: unknown) => value as number;
    expect(() => runTarget(sqlAt(TWO, 0, { selection: { start: 0.5, end: 8.5 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 4.7, { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 5, { selection: { start: loose("2"), end: loose("9") } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, loose("5"), { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 5, { selection: { start: loose([2]), end: loose([9]) } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, loose([5]), { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, 0, { selection: { start: loose(null), end: loose(null) } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, loose(null), { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
    expect(() => runTarget(sqlAt(TWO, Number.NaN, { selection: { start: 0, end: 0 } }))).toThrow(RangeError);
  });

  // A caller answers this error as its caller's fault, so it must tell it from a RangeError the runtime raises, a
  // stack overflow among them, which is a server defect (#2204).
  test("the error is the rule's own RangeError subclass, named after it, so a caller can tell it from the runtime's", () => {
    const thrown = (() => {
      try {
        runTarget(sqlAt(TWO, 21, { selection: { start: 0, end: 0 } }));
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(thrown).toBeInstanceOf(RunTargetRangeError);
    expect(thrown).toBeInstanceOf(RangeError);
    expect((thrown as Error).name).toBe("RunTargetRangeError");
    expect((thrown as Error).message).toBe("run target: cursor 21 is not within a text of length 20");
    expect(() => runTarget(sqlAt(TWO, 0, { selection: { start: 0.5, end: 8.5 } }))).toThrow(RunTargetRangeError);
    expect(() => runTarget(sqlAt(TWO, 4.7, { selection: { start: 0, end: 0 } }))).toThrow(RunTargetRangeError);
    expect(() => runTarget(sqlAt(TWO, 5, { selection: { start: 5, end: 2 } }))).toThrow(RunTargetRangeError);
    expect(new RangeError("Maximum call stack size exceeded.")).not.toBeInstanceOf(RunTargetRangeError);
  });
});

// PostgreSQL's grammar holds a routine's `BEGIN ATOMIC ... END` body as one statement, and reads `BEGIN` alone as the
// name it may be. Read as the start of a body wherever it stood, a routine that only named `begin` held the rest of
// the editor's text, so the statement under the caret was that routine and every statement after it.
describe("the cursor on PostgreSQL, around a routine", () => {
  const routines = [
    "CREATE FUNCTION spans() RETURNS TABLE (begin timestamptz, finish timestamptz) AS $$ SELECT now(), now() $$ LANGUAGE sql",
    "CREATE FUNCTION f(begin int) RETURNS int LANGUAGE sql RETURN 1",
    "CREATE FUNCTION g(begin int) RETURNS int LANGUAGE sql RETURN begin",
    "CREATE FUNCTION h(x int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT x + 1; SELECT x + 2; END",
  ];

  test("in the routine, the routine alone; in a statement after it, that statement alone", () => {
    for (const routine of routines) {
      const text = `${routine};\nDELETE FROM t;\nCOMMIT;`;
      const afterRoutine = routine.length + 2;

      expect(runTarget(sqlAt(text, 4, { grammar: POSTGRES }))).toEqual({
        statement: routine,
        range: { start: 0, end: routine.length },
      });
      expect(runTarget(sqlAt(text, afterRoutine + 3, { grammar: POSTGRES }))).toEqual({
        statement: "DELETE FROM t",
        range: { start: afterRoutine, end: afterRoutine + "DELETE FROM t".length },
      });
    }
  });

  test("anywhere inside an atomic body, the whole routine", () => {
    const routine = routines[3];
    const inBody = routine.indexOf("SELECT x + 2");

    expect(runTarget(sqlAt(`${routine};\nSELECT 1;`, inBody + 2, { grammar: POSTGRES })).statement).toBe(routine);
  });
});

describe("runnableTarget", () => {
  test("answers an empty statement with no range for a target that holds no code under the sql editor language", () => {
    const noCode = [
      sqlAt("-- only a comment\n", 0),
      // The caret after the note, which is a statement of comments only.
      sqlAt("SELECT 1;\n-- note", 17),
      // A selection of the note alone.
      sqlAt("SELECT 1;\n-- note", 17, { selection: { start: 10, end: 17 } }),
      sqlAt("", 0),
      sqlAt("   \n", 2),
    ];
    for (const input of noCode) {
      const answer = runnableTarget(input);
      expect(answer).toEqual({ statement: "" });
      expect("range" in answer).toBe(false);
    }
  });

  test("answers runTarget's target when it holds code", () => {
    expect(runnableTarget(sqlAt(TWO, 4))).toEqual({ statement: "SELECT 1", range: { start: 0, end: 8 } });
    expect(runnableTarget(sqlAt(TWO, 20, { selection: { start: 11, end: 20 } }))).toEqual({
      statement: "SELECT 2;",
      range: { start: 11, end: 20 },
    });
    // A selection of code and a note keeps the note: the script route keeps it too.
    expect(runnableTarget(sqlAt("SELECT 1;\n-- note", 17, { selection: { start: 0, end: 17 } }))).toEqual({
      statement: "SELECT 1;\n-- note",
      range: { start: 0, end: 17 },
    });
    expect(
      runnableTarget(
        sqlAt("SELECT a FROM t LIMIT 2;", 24, {
          selection: { start: 0, end: 24 },
          statementTerminator: "none",
          grammar: DUCKDB,
        }),
      ),
    ).toEqual({ statement: "SELECT a FROM t LIMIT 2", range: { start: 0, end: 24 } });
  });

  test("answers the whole text as written in an editor language other than sql, a comment included", () => {
    // A package engine's own language, cast as the editor's prop is: LibreDB's was this case's until its move (#3182).
    expect(runnableTarget(sqlAt("# note", 6, { editorLanguage: "acme-commands" as "sql" }))).toEqual({
      statement: "# note",
    });
    expect(runnableTarget(sqlAt("-- note", 0, { editorLanguage: "json" }))).toEqual({ statement: "-- note" });
  });

  test("throws runTarget's RangeError with its sentence", () => {
    const pastTheEnd = sqlAt(TWO, 21, { selection: { start: 0, end: 0 } });
    expect(() => runnableTarget(pastTheEnd)).toThrow(RangeError);
    expect(() => runnableTarget(pastTheEnd)).toThrow("run target: cursor 21 is not within a text of length 20");
    expect(() => runnableTarget(sqlAt(TWO, 5, { selection: { start: 5, end: 2 } }))).toThrow(
      "run target: selection [5, 2) is not within a text of length 20",
    );
  });
});
