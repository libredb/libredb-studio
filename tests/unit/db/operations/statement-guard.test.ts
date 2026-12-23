import { describe, test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import * as ts from "typescript/ast";
import {
  admitComposedStatement,
  agentPlanExecutionSqlInput,
  agentQueryReadSqlInput,
  agentReadSqlInput,
  inspectAgentStatement,
} from "@/lib/db/operations/statement-guard";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

/**
 * The guard is defense in depth, so both directions matter and neither is a
 * "nice to have": a miss lets hostile text reach the database-native boundary
 * (which is what actually refuses it), while a false positive refuses a
 * legitimate agent read. The cases below are therefore chosen to be
 * unanswerable by substring matching in EITHER direction — every legitimate
 * fixture mentions a write keyword somewhere the statement does not execute it.
 */

describe("inspectAgentStatement — legitimate bounded reads", () => {
  test.each([
    ["a plain select", "SELECT 1"],
    ["lowercase and unaligned whitespace", "  select\n\tid\nfrom t\nwhere id = 1  "],
    ["a read-only CTE", "WITH recent AS (SELECT id FROM t) SELECT * FROM recent"],
    ["a recursive CTE", "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 5) SELECT * FROM c"],
    ["a VALUES list", "VALUES (1), (2)"],
    ["PostgreSQL TABLE shorthand", "TABLE inventory"],
    ["plan inspection", "EXPLAIN SELECT 1"],
    ["a leading block comment", "/* daily report */ SELECT 1"],
    ["a leading line comment", "-- daily report\nSELECT 1"],
    ["a trailing terminator", "SELECT 1;"],
    ["repeated trailing terminators and trivia", "SELECT 1 ; ; -- done\n"],
  ])("allows %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBeNull();
  });

  test.each([
    ["a write keyword inside a string literal", "SELECT 'insert into t values (1)' AS note"],
    ["a write keyword inside a quoted identifier", 'SELECT "delete" FROM audit'],
    ["a write keyword as part of a longer identifier", "SELECT insert_count, updated_at FROM insert_log"],
    ["a write keyword inside a line comment", "SELECT id FROM t -- delete from t\n"],
    ["a write keyword inside a block comment", "SELECT id FROM t /* update t set x = 1 */"],
    ["a semicolon inside a string literal", "SELECT ';' AS semi, 'a;b' AS pair"],
  ])("allows a read that merely mentions %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBeNull();
  });
});

describe("inspectAgentStatement — text the engines read differently", () => {
  test.each([
    // `$tag$…$tag$` is a literal in PostgreSQL and a BIND PARAMETER followed by
    // ordinary code in SQLite, so a `;` written inside one really terminates the
    // statement there. Reading it as a literal would admit a second statement.
    ["a dollar-quoted body", "SELECT $tag$ drop table t $tag$ AS body"],
    ["a semicolon inside a dollar-quoted body", "SELECT $x$ ; ATTACH DATABASE '/tmp/x.db' AS y $x$"],
    // `#` starts a comment in MySQL/ClickHouse, is an operator in PostgreSQL and
    // prefixes a bind variable in SQLite — the same disagreement about where the
    // statement ends.
    ["a hash run", "SELECT 1 #; DROP TABLE t"],
    ["a hash operator", "SELECT flags # 5 AS x FROM t"],
    ["a dollar-quoted code block", "DO $$ BEGIN PERFORM 1; END $$"],
  ])("denies %s rather than picking a dialect", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBe("DIALECT_AMBIGUOUS_TEXT");
  });

  // An executable comment is read as the code it is: a comment here and on most engines, and code on the servers
  // that run it, so the engines disagree about what the statement does. Both spellings, on every dialect.
  test.each([
    ["SELECT 1 /*! ; DROP TABLE t */"],
    ["SELECT 1 /*!80000 ; DELETE FROM t */"],
    ["SELECT 1 /*M! ; DELETE FROM t */"],
    ["SELECT * FROM t /*! INTO OUTFILE '/tmp/x' */"],
    ["/*! CREATE TABLE x AS */ SELECT 1"],
    ["SELECT 1 --/*! 1 INTO OUTFILE '/tmp/x' */"],
    ["SELECT 1 --/*! ; DELETE FROM t */"],
    ["SELECT $a$ /*! INTO OUTFILE '/tmp/x' */ FROM t WHERE $a$ = 1"],
    ["SELECT 1 /*T! , sleep(1) */"],
    ["SELECT 1 /*T![auto_rand] , sleep(1) */"],
  ])("denies the executable comment in %s", (sql) => {
    expect(inspectAgentStatement(sql)).toBe("DIALECT_AMBIGUOUS_TEXT");
  });

  test.each([
    ["a lowercase m spelling, which is a plain comment", "SELECT 1 /*m! ; DELETE FROM t */"],
    ["an optimizer hint", "SELECT /*+ SET_VAR(x=1) */ 1"],
    ["a plain block comment", "SELECT 1 /* x */"],
    ["a lowercase t spelling, which is a plain comment", "SELECT 1 /*t! , sleep(1) */"],
    ["a line comment whose dashes a space follows", "SELECT 1 -- /*! DROP TABLE t */"],
  ])("still allows %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBeNull();
  });
});

describe("inspectAgentStatement — multi-statement input", () => {
  test.each([
    ["a smuggled write", "SELECT 1; INSERT INTO t VALUES (1)"],
    ["no whitespace after the terminator", "SELECT 1;SELECT 2"],
    ["transaction control between reads", "SELECT 1; COMMIT; SELECT 2"],
    ["a literal after the terminator", "SELECT 1; 'tail'"],
    // A quoted name after the terminator is a token too, and it is the only
    // other span kind this walk can reach: `scanStatementShape` reads with
    // `DEFAULT_SQL_GRAMMAR`, whose brackets are quoted names rather than
    // subscripts, and a dollar-quoted run is refused a step earlier as text the
    // engines read differently. Measured 2026-08-27: without the
    // `quoted-identifier` reading these two answer `null` - the guard's own
    // one-statement rule bypassed by a quote.
    ["a quoted name after the terminator", 'SELECT 1; "tail"'],
    ["a backtick name after the terminator", "SELECT 1; `tail`"],
    ["a bracketed name after the terminator", "SELECT 1; [tail]"],
    ["a leading terminator", "; SELECT 1"],
    ["a comment hiding the terminator's tail", "SELECT 1; -- x\nDROP TABLE t"],
  ])("denies %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBe("MULTIPLE_STATEMENTS");
  });
});

describe("inspectAgentStatement — statements that are not bounded reads", () => {
  test.each([
    ["a bare write", "INSERT INTO t VALUES (1)"],
    ["a schema change", "CREATE TABLE injected (id INTEGER)"],
    ["a mutating pragma", "PRAGMA journal_mode = WAL"],
    ["a pragma read (still not a read statement)", "PRAGMA query_only"],
    ["an attach", "ATTACH DATABASE '/etc/passwd' AS stolen"],
    ["a detach", "DETACH DATABASE stolen"],
    ["a vacuum that writes elsewhere", "VACUUM INTO '/tmp/copy.db'"],
    ["a server-side file write", "COPY (SELECT 1) TO '/tmp/copy.txt'"],
    ["a server-side program execution", "COPY (SELECT 1) TO PROGRAM 'sh -c id'"],
    ["a write hidden behind a block comment", "/* SELECT */ INSERT INTO t VALUES (1)"],
    ["a write hidden behind a line comment", "-- SELECT 1\nDROP TABLE t"],
    // The string-bodied form: the dollar-quoted one is refused a step earlier,
    // as text the engines read differently (see the dialect group).
    ["an anonymous code block", "DO 'BEGIN PERFORM 1; END'"],
    // A CTE list is a preamble: `readOperativeKeyword` walks it and answers the
    // keyword that actually operates the statement, so a write AFTER the list is
    // reported here rather than as a keyword hidden inside a read.
    ["a write after the CTE list", "WITH src AS (SELECT 1 AS id) UPDATE t SET id = src.id FROM src"],
  ])("denies %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBe("NON_READ_STATEMENT");
  });
});

describe("inspectAgentStatement — side effects hidden inside a read-shaped statement", () => {
  test.each([
    [
      "a data-modifying CTE",
      "WITH moved AS (INSERT INTO archive SELECT * FROM t RETURNING id) SELECT count(*) FROM moved",
    ],
    [
      "a data-modifying CTE behind a read-only one",
      "WITH a AS (SELECT 1 AS x), b AS (DELETE FROM t RETURNING id) SELECT * FROM a JOIN b ON true",
    ],
    ["SQLite extension loading through a function call", "SELECT load_extension('/tmp/evil.so')"],
    ["a pragma function used as a setter", "SELECT * FROM pragma_query_only(0)"],
    ["a locking read that takes row locks", "SELECT id FROM t FOR UPDATE"],
    ["a merge inside a CTE", "WITH m AS (MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE) SELECT 1"],
    // A SELECT-headed statement that WRITES: PostgreSQL's SELECT INTO creates a
    // table, and MySQL's INTO OUTFILE writes a server-side file.
    ["a table-creating SELECT INTO", "SELECT * INTO stolen FROM t"],
    ["a file-writing SELECT", "SELECT v FROM t INTO OUTFILE '/tmp/stolen.csv'"],
  ])("denies %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBe("SIDE_EFFECT_KEYWORD");
  });
});

/**
 * The T-SQL locking table hints, which with the dirty-read hints below are the entries in
 * `SIDE_EFFECT_WORDS` that NOTHING else can refuse.
 *
 * Every other word there rides beside a control that also sees it: a data-modifying CTE
 * is a write the database-native profile refuses on its own, and a second statement is
 * refused by the shape scan above. A table hint is not. Measured on SQL Server 2022 CU26,
 * `SELECT TOP 1 … FROM Person.Person WITH (TABLOCKX, HOLDLOCK)` compiles to ONE root
 * statement of class `SELECT`, so the provider's admission step, which asks the optimizer
 * what the batch compiles to, admits it, and executing it took twenty `X` object locks
 * and blocked an independent writer for the life of the agent's transaction. No isolation
 * level refuses it either. This guard is therefore the whole boundary for these seven
 * words, and an entry silently dropped from the set would cost the only layer that says
 * no, so all seven are pinned one by one rather than by a representative.
 */
describe("inspectAgentStatement — T-SQL locking table hints", () => {
  test.each([["TABLOCK"], ["TABLOCKX"], ["XLOCK"], ["UPDLOCK"], ["HOLDLOCK"], ["REPEATABLEREAD"], ["SERIALIZABLE"]])(
    "denies a SELECT carrying the %s hint",
    (hint) => {
      expect(inspectAgentStatement(`SELECT TOP 1 BusinessEntityID FROM Person.Person WITH (${hint})`)).toBe(
        "SIDE_EFFECT_KEYWORD",
      );
    },
  );

  /**
   * The control that keeps the rule above honest, and the reason the guard reads spans
   * instead of matching text: a hint word the statement merely CONTAINS, inside a string
   * literal or a quoted identifier, is not the statement taking a lock. Asserted as the
   * guard actually behaves, measured: each of these is admitted.
   */
  test.each([
    ["a hint word inside a string literal", "SELECT 'holdlock' AS note FROM Person.Person"],
    ["a hint word as a bracketed identifier", "SELECT [XLOCK] FROM Person.Person"],
    ["a hint word as a double-quoted identifier", 'SELECT "UPDLOCK" FROM Person.Person'],
    ["a hint word inside a line comment", "SELECT 1 -- TABLOCKX\n"],
  ])("admits %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBeNull();
  });
});

/**
 * The T-SQL table hints that leave the ANSWER not a fact about the committed database.
 *
 * The opposite kind of hint to the seven above, refused for the opposite reason: these
 * take FEWER locks, so they harm no other session, and what they cost is the number the
 * run reports. Measured on SQL Server 2022 CU26 as the least-privilege agent principal,
 * against a second session holding an uncommitted UPDATE: `WITH (NOLOCK)` and
 * `WITH (READUNCOMMITTED)` both returned the value of a transaction that then ROLLED
 * BACK, and `WITH (READPAST)` answered `count(*) = 2` over three committed rows. A run's
 * claims cite the result they came from, and no citation can show that the result was
 * dirty, so the hint is refused here rather than reported on afterwards.
 *
 * Pinned word by word for the same reason the seven are: nothing else in the stack sees
 * them, so an entry silently dropped from the set costs the only layer that says no.
 */
describe("inspectAgentStatement, T-SQL dirty-read table hints", () => {
  test.each([["NOLOCK"], ["READUNCOMMITTED"], ["READPAST"]])("denies a SELECT carrying the %s hint", (hint) => {
    expect(inspectAgentStatement(`SELECT count(*) AS n FROM Person.Person WITH (${hint})`)).toBe("SIDE_EFFECT_KEYWORD");
  });

  /**
   * The control that keeps the rule above from being vacuous: the same read, minus the
   * hint, is admitted. So what is refused is the hint and not the statement around it.
   */
  test("the same read without the hint is admitted", () => {
    expect(inspectAgentStatement("SELECT count(*) AS n FROM Person.Person")).toBeNull();
  });

  test.each([
    ["a hint word inside a string literal", "SELECT 'nolock' AS note FROM Person.Person"],
    ["a hint word as a bracketed identifier", "SELECT [READPAST] FROM Person.Person"],
  ])("admits %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBeNull();
  });
});

describe("inspectAgentStatement — text with no readable statement", () => {
  test.each([
    ["only a line comment", "-- nothing here\n"],
    ["only a block comment", "/* nothing here */"],
    ["only whitespace", "   \n\t"],
    ["a CTE list that cannot be read", "WITH t AS NOT LAZY (SELECT 1) SELECT 2"],
  ])("denies %s", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBe("NO_STATEMENT");
  });

  test.each([
    ["an unterminated string literal", "SELECT 'oops"],
    ["an unterminated block comment", "SELECT 1 /* oops"],
  ])("denies %s as undeterminable text", (_label, sql) => {
    expect(inspectAgentStatement(sql)).toBe("UNDETERMINABLE_TEXT");
  });
});

describe("inspectAgentStatement — plan inspection versus plan execution", () => {
  test("refuses EXPLAIN ANALYZE unless plan execution is explicitly permitted", () => {
    expect(inspectAgentStatement("EXPLAIN ANALYZE SELECT 1")).toBe("SIDE_EFFECT_KEYWORD");
    expect(inspectAgentStatement("EXPLAIN (ANALYZE, BUFFERS) SELECT 1")).toBe("SIDE_EFFECT_KEYWORD");
    // Obfuscation of the same request must not slip past the inspect variant.
    expect(inspectAgentStatement("EXPLAIN /* plan */ ANALYZE SELECT 1")).toBe("SIDE_EFFECT_KEYWORD");
  });

  test("refuses the British spelling too — PostgreSQL accepts ANALYSE and it executes", () => {
    // One spelling is not the keyword: `EXPLAIN ANALYSE` runs the statement on
    // PostgreSQL exactly as ANALYZE does, so a guard that knew only one spelling
    // would launder plan EXECUTION through the risk-class-0, approval-free
    // plan-INSPECTION descriptor.
    expect(inspectAgentStatement("EXPLAIN ANALYSE SELECT 1")).toBe("SIDE_EFFECT_KEYWORD");
    expect(inspectAgentStatement("EXPLAIN (ANALYSE, BUFFERS) SELECT 1")).toBe("SIDE_EFFECT_KEYWORD");
    expect(inspectAgentStatement("EXPLAIN ANALYSE SELECT 1", { allowPlanExecution: true })).toBeNull();
  });

  test("permits ANALYZE only for the plan-execution variant, and still refuses a write it carries", () => {
    expect(inspectAgentStatement("EXPLAIN ANALYZE SELECT 1", { allowPlanExecution: true })).toBeNull();
    expect(
      inspectAgentStatement("EXPLAIN ANALYZE WITH w AS (INSERT INTO t VALUES (1) RETURNING id) SELECT * FROM w", {
        allowPlanExecution: true,
      }),
    ).toBe("SIDE_EFFECT_KEYWORD");
    // A bare ANALYZE is a statistics write in both engines, not a plan read.
    expect(inspectAgentStatement("ANALYZE t", { allowPlanExecution: true })).toBe("NON_READ_STATEMENT");
  });
});

describe("agent SQL input schemas", () => {
  test("the read schema accepts exactly one non-empty bounded read and nothing else", () => {
    expect(agentReadSqlInput.safeParse({ sql: "SELECT 1" }).success).toBe(true);
    for (const input of [{}, { sql: "" }, { sql: 1 }, { sql: "SELECT 1", extra: true }, null, "SELECT 1", []]) {
      expect(agentReadSqlInput.safeParse(input).success).toBe(false);
    }
  });

  test("the read schema reports the violation as the issue message, keyed to the sql field", () => {
    const parsed = agentReadSqlInput.safeParse({ sql: "SELECT 1; DROP TABLE t" });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toContain("MULTIPLE_STATEMENTS");
      expect(parsed.error.issues[0]?.path).toEqual(["sql"]);
    }
  });

  test("only the plan-execution schema admits EXPLAIN ANALYZE", () => {
    expect(agentReadSqlInput.safeParse({ sql: "EXPLAIN ANALYZE SELECT 1" }).success).toBe(false);
    expect(agentPlanExecutionSqlInput.safeParse({ sql: "EXPLAIN ANALYZE SELECT 1" }).success).toBe(true);
    expect(agentPlanExecutionSqlInput.safeParse({ sql: "DROP TABLE t" }).success).toBe(false);
  });
});

describe("a composed statement admitted by identity", () => {
  const COMPOSED = 'SHOW COLUMNS FROM "orders"';

  test("the query read admits the statement the server composed, though its verb is no read", () => {
    expect(inspectAgentStatement(COMPOSED)).toBe("NON_READ_STATEMENT");
    expect(
      agentQueryReadSqlInput.safeParse({ sql: COMPOSED, composed: admitComposedStatement(COMPOSED) }).success,
    ).toBe(true);
  });

  test("the same text with no admission is refused as it always was", () => {
    const parsed = agentQueryReadSqlInput.safeParse({ sql: COMPOSED });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.message).toContain("NON_READ_STATEMENT");
  });

  test("an admission a caller wrote itself is refused, as any text a model sends would be", () => {
    expect(agentQueryReadSqlInput.safeParse({ sql: COMPOSED, composed: { sql: COMPOSED } }).success).toBe(false);
    expect(
      agentQueryReadSqlInput.safeParse(
        JSON.parse(JSON.stringify({ sql: COMPOSED, composed: admitComposedStatement(COMPOSED) })),
      ).success,
    ).toBe(false);
  });

  test.each([
    ["one character altered", 'SHOW COLUMNS FROM "orderz"'],
    ["a second statement appended", `${COMPOSED}; DROP TABLE "orders"`],
    ["a trailing comment", `${COMPOSED} -- note`],
  ])("a statement other than the composed one is refused: %s", (_label, sql) => {
    expect(agentQueryReadSqlInput.safeParse({ sql, composed: admitComposedStatement(COMPOSED) }).success).toBe(false);
  });

  test.each([
    ["a second statement", `${COMPOSED}; SHOW TABLES`],
    ["a block comment", `SHOW /* note */ TABLES`],
    ["a line comment", "SHOW TABLES -- note\n"],
    ["a side-effect word", 'DROP TABLE "orders"'],
    ["plan execution", "ANALYZE orders"],
    ["text no single reading settles", "SHOW TABLES LIKE $x$a$x$"],
    ["no statement", ";"],
  ])("a composed statement carrying %s is refused, admission or not", (_label, sql) => {
    expect(agentQueryReadSqlInput.safeParse({ sql, composed: admitComposedStatement(sql) }).success).toBe(false);
  });

  test("an admitted SELECT reads as it would without one", () => {
    expect(
      agentQueryReadSqlInput.safeParse({ sql: "SELECT 1", composed: admitComposedStatement("SELECT 1") }).success,
    ).toBe(true);
    expect(agentQueryReadSqlInput.safeParse({ sql: "SELECT 1" }).success).toBe(true);
  });

  test.each([
    ["a forged admission", { sql: "SELECT 1", composed: { sql: "SELECT 1" } }],
    ["an admission minted for another statement", { sql: "SELECT 1", composed: admitComposedStatement("SELECT 2") }],
    ["an admission decoded from JSON", JSON.parse(JSON.stringify({ sql: "SELECT 1", composed: { sql: "SELECT 1" } }))],
    ["a string", { sql: "SELECT 1", composed: "SELECT 1" }],
    ["true", { sql: "SELECT 1", composed: true }],
    ["null", { sql: "SELECT 1", composed: null }],
    ["undefined", { sql: "SELECT 1", composed: undefined }],
  ])("a read carrying %s under composed is refused, not read as if the key were absent", (_label, input) => {
    const parsed = agentQueryReadSqlInput.safeParse(input);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toBe("agent statement refused: COMPOSED_ADMISSION_MISMATCH");
      expect(parsed.error.issues[0]?.path).toEqual(["composed"]);
    }
  });

  test("only the query read takes an admission: plan inspection and the profile keep the strict read input", () => {
    expect(agentReadSqlInput.safeParse({ sql: COMPOSED, composed: admitComposedStatement(COMPOSED) }).success).toBe(
      false,
    );
    expect(agentReadSqlInput.safeParse({ sql: "SELECT 1", composed: admitComposedStatement("SELECT 1") }).success).toBe(
      false,
    );
  });
});

/** The innermost named function around every call of `callee` in `file`, read from the syntax tree. */
async function callersOf(file: string, callee: string): Promise<string[]> {
  const [source] = await parseSources([{ path: file, text: readFileSync(file, "utf8") }]);
  const callers: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === callee) {
      let name = "(top level)";
      for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
        if (ts.isFunctionDeclaration(at) && at.name !== undefined) {
          name = at.name.text;
          break;
        }
      }
      callers.push(name);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return callers;
}

test("only the catalog read mints an admission, for the catalog statement itself or for its statistics kind", async () => {
  const minting = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => `src/${file.replaceAll("\\", "/")}`)
    .filter((file) => /\.tsx?$/.test(file) && readFileSync(file, "utf8").includes("admitComposedStatement("))
    .sort();
  expect(minting).toEqual(["src/lib/agent/tools.ts", "src/lib/db/operations/statement-guard.ts"]);
  // One mint site, and the helper holding it is called only where a composed catalog read is sent: `readCatalogForGrounding`, and
  // `readStatisticsForGrounding` for the catalog read's statistics kind. A third caller is a second mint site.
  expect(await callersOf("src/lib/agent/tools.ts", "admitComposedStatement")).toEqual(["catalogReadAdmission"]);
  expect((await callersOf("src/lib/agent/tools.ts", "catalogReadAdmission")).sort()).toEqual([
    "readCatalogForGrounding",
    "readStatisticsForGrounding",
  ]);
});
