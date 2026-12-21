import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import {
  isDangerousQuery as gateAsks,
  grantsWithoutGrammarDefect,
  isDangerousQuery as entryIsDangerousQuery,
  readingOfEngine,
  readingOfRecord,
  statementAsks,
  unreadableRun,
} from "@/lib/sql/dangerous-query";
import { sqlTextOf } from "@/lib/db/sql-grammar";
import { findCodeWord } from "@/lib/sql/words";
import { hasUnreadableRun, isDangerousQuery } from "../../helpers/browser-gate-by-type";
import { PLANTED_GATE_IDS, plantedGateCatalog, SQL_REVIEWED_EXEMPT_FORM } from "../../helpers/planted-gate-catalog";
import { committedPackageEngine } from "../../helpers/committed-package-catalog";
import { type PlantedSqlEngine, plantedSqlEngine } from "../../helpers/planted-sql-engine";
import { standInCatalog } from "../../helpers/stand-in-vocabulary";
import { withProceduralScript } from "../../helpers/planted-sql-grammar";

/**
 * The statements the browser's reading of an engine's entry is compared on with the reading of its record: a read,
 * each kind of write, a write after a comment and in a later statement, an unclosed literal, a lone carriage return in
 * a line comment, an empty text, commands and documents of the engines whose text is not SQL, a key spelled like SQL, a
 * text a row asks a typed confirmation of, and a text past every console bound a row states.
 */
const GATE_CORPUS: readonly string[] = [
  "SELECT 1",
  "DELETE FROM t",
  "DROP TABLE t",
  "UPDATE t SET a = 1",
  "-- cleanup\nDELETE FROM t",
  "SELECT 1; DELETE FROM t",
  "EXPLAIN ANALYZE DELETE FROM t",
  "SELECT 'abc",
  "SELECT 1 -- note\rDELETE FROM t",
  "",
  "FLUSHALL",
  "GET delete",
  '{"collection":"users","operation":"deleteMany","filter":{}}',
  '{"name":"delete","limit":50}',
  "del /App/ --prefix",
  "x".repeat(70_000),
];

/**
 * The confirmation gate's own module, `src/lib/sql/dangerous-query.ts`.
 *
 * `hasUnreadableRun` is the one question the gate asks before it reads a keyword, and the safety dialog asks it again
 * to say why it is asking, so both read it here rather than each spelling it out.
 */
// Read on PostgreSQL's entry, served by its provider package: LibreDB's legacy entry read its text as SQL until its move
// into its provider package (#3182), whose reader reads no SQL text.
describe("hasUnreadableRun", () => {
  test("a literal that never closes is unreadable", () => {
    expect(hasUnreadableRun("SELECT 'abc", "postgres")).toBe(true);
  });

  test("a lone carriage return in a line comment is unreadable", () => {
    expect(hasUnreadableRun("SELECT 1 -- note\rDELETE FROM t", "postgres")).toBe(true);
  });

  test("a statement whose runs all close is readable", () => {
    expect(hasUnreadableRun("SELECT 1", "postgres")).toBe(false);
    expect(hasUnreadableRun("SELECT 1 -- note\r\nFROM t", "postgres")).toBe(false);
  });

  test("read as SQL, an escaped quote is a literal that never closes", () => {
    // The case of the same text on an engine whose text is not SQL left: MongoDB's move took the last legacy engine whose text is not SQL (backlog PP383 plants one).
    expect(hasUnreadableRun('MATCH (n {msg: "say \\"hi\\""}) RETURN n', "postgres")).toBe(true);
  });

  test("no type at all reads the text as SQL", () => {
    expect(hasUnreadableRun("SELECT 'abc")).toBe(true);
    expect(hasUnreadableRun("SELECT 1 -- note\rDELETE FROM t")).toBe(true);
    expect(hasUnreadableRun("SELECT 1")).toBe(false);
  });

  test("the gate asks about an unreadable run before it reads a keyword", () => {
    // Neither text names a write the gate could read, so only the unreadable run makes it ask.
    expect(isDangerousQuery("SELECT 'abc", "postgres")).toBe(true);
    expect(isDangerousQuery("SELECT 1 -- note\rFROM t", "postgres")).toBe(true);
    expect(isDangerousQuery("SELECT 1", "postgres")).toBe(false);
  });
});

describe("isDangerousQuery at the analyze route's bound of 1,000,000 units", () => {
  test("follows an EXPLAIN chain to the statement it executes", () => {
    // Read one call deeper per EXPLAIN, V8 ran out of stack a few thousand in. Bun's engine does not show that, so the
    // VS Code extension's query/target suite, which runs under Node, pins it too.
    // A planted engine whose reviewed grammar states that EXPLAIN ANALYZE executes the statement it explains.
    const analyzing = plantedSqlEngine({
      reviewed: true,
      edit: (engine) => {
        (engine.sqlText as { grammar: Record<string, unknown> }).grammar.explainExecutesWithAnalyze = true;
      },
    }).engine;
    expect(entryIsDangerousQuery(`${"EXPLAIN ANALYZE ".repeat(62_500)}DELETE FROM t`, analyzing)).toBe(true);
    expect(entryIsDangerousQuery(`${"EXPLAIN ANALYZE ".repeat(62_500)}SELECT 1`, analyzing)).toBe(false);
  });
});

/**
 * Where both cost guards draw their line. Eight times the text costs about 8 times as much when the gate reads it in
 * linear time and about 64 when it reads it in quadratic time, and the gate costs at most about a dozen walks of a
 * text against the more than 40 it used to walk.
 */
const BOUND = 24;

/** How many rounds `costInRuns` times: odd, so the median is one round's ratio. */
const ROUNDS = 9;

/**
 * Each cost guard's own timeout. Its rounds take a few seconds on a loaded runner, close to bun's default of 5 s, so
 * this gives them room to finish; on Windows it stands in for the runner's 60 s, still far above what they take.
 */
const ROUNDS_TIMEOUT_MS = 30_000;

/**
 * Where the guard of the gate's either reading draws its line: what reading a text under either explain value costs,
 * in readings of it under one. Only the EXPLAIN chain reads the explain value, so a statement whose operative keyword
 * is not EXPLAIN reads the same under both and is read once: measured on a script of short statements, 1.0 to 1.1
 * with each statement read once, and 1.8 to 1.9 where every statement was read under both values (2026-12-06,
 * Linux). The two sides run the same code, so a platform's speed moves both.
 */
const EITHER_READING_BOUND = 1.5;

/** The milliseconds `runs` runs of `probe` take, back to back. */
function elapsed(probe: () => unknown, runs: number): number {
  const started = performance.now();
  for (let run = 0; run < runs; run++) probe();
  return performance.now() - started;
}

/**
 * How many runs of `yardstick` one run of `probe` costs: the median of `ROUNDS` rounds, after one run of each outside
 * the measurement, the cold one, with every round's ratio in order of size for a failure message. A round times
 * `probeRuns` runs of `probe` and `bound` times as many runs of `yardstick` back to back, each side first in turn.
 *
 * Against `bound` times as many runs of the yardstick, the two sides of a round last about as long as each other
 * where the cost meets the bound, and both sides of a round sample the same stretch of time, so a load that outlasts a
 * round slows both, and the median of `ROUNDS` rounds keeps a round that one preemption landed on from deciding. The
 * cheapest of five runs of each side, one side after the other, leaned toward the bound instead: a 1 ms walk often
 * escapes preemption whole while a 12 ms gate run cannot, and a macOS runner read a script of short statements at 34.8
 * walks of the text for a gate that costs about 12. Measured on one CPU shared
 * with two other test processes: the cheapest-of-five reading failed this file in every run, this one stayed under 16
 * on every shape below, and the gate before #2249 still read more than 30 on each of them.
 */
function costInRuns(
  probe: () => unknown,
  yardstick: () => unknown,
  bound: number,
  probeRuns: number,
): { cost: number; rounds: string } {
  probe();
  yardstick();
  const ratios: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const probeFirst = round % 2 === 0;
    const first = probeFirst ? elapsed(probe, probeRuns) : elapsed(yardstick, bound * probeRuns);
    const second = probeFirst ? elapsed(yardstick, bound * probeRuns) : elapsed(probe, probeRuns);
    const [probeMs, yardstickMs] = probeFirst ? [first, second] : [second, first];
    ratios.push((bound * probeMs) / yardstickMs);
  }
  ratios.sort((a, b) => a - b);
  return { cost: ratios[ROUNDS >> 1], rounds: ratios.map((ratio) => ratio.toFixed(1)).join(", ") };
}

/**
 * What the gate costs on the texts `POST /api/db/statement/analyze` hands it, of up to 1,000,000 UTF-16 code units,
 * on the event loop. Each guard is a RATIO of two costs measured on one machine in one process, in rounds that time
 * both sides in turn (`costInRuns`), so a slow or loaded machine slows both sides and moves the ratio little, and
 * neither side is a ceiling in milliseconds.
 */
describe("isDangerousQuery's cost grows with its text and no faster", () => {
  /**
   * A planted package engine whose reviewed grammar asks about many forms that open with CREATE and about CREATE STAGE
   * only where a URL follows it: the forms a gate once walked the text for, once each.
   */
  const STAGED: ClientEngine = plantedSqlEngine({
    reviewed: true,
    edit: (engine) => {
      const grammar = (engine.sqlText as { grammar: Record<string, unknown> }).grammar;
      grammar.confirmForms = [
        ["CREATE", "OR", "REPLACE"],
        ["CREATE", "OR", "ALTER"],
        ["CREATE", "WAREHOUSE"],
        ["CREATE", "SHARE"],
        ["CREATE", "ROLE"],
        ["CREATE", "USER"],
        ["EXECUTE", "IMMEDIATE"],
        ["CALL"],
      ];
      grammar.confirmFormsWhen = [
        { form: ["CREATE", "STAGE"], when: "URL" },
        { form: ["CREATE", "TEMPORARY", "STAGE"], when: "URL" },
      ];
    },
  }).engine;
  /** The gate's answer for `text` on `target`, a bundled engine by its id or a planted engine's catalog entry. */
  const asks = (text: string, target: string | ClientEngine): boolean =>
    typeof target === "string" ? isDangerousQuery(text, target) : entryIsDangerousQuery(text, target);
  const nameOf = (target: string | ClientEngine): string =>
    typeof target === "string" ? target : target === procedural ? "planted procedural engine" : "planted staged engine";

  /**
   * Shapes whose cost grew with the square of the text, each with the verdict it has to keep. Each copy nests in the
   * one before it, or repeats a word whose check read the whole rest of the text: a CTE body that opens with `WITH` had
   * its list read again from that `WITH`, crossing every body nested inside it once per level; a `CREATE STAGE` looked
   * for `URL` to the end of the text, a computed call for the end of its run and a `FOR UPDATE` lock clause matched a
   * pattern against the whole text before it, once per copy. Quadratic, eight times the text costs about 64 times as
   * much; linear, about 8.
   */
  /**
   * The planted package SQL engine whose grammar runs a procedural script, the reading a lock clause in a block is
   * cut under: no engine Studio bundles states one since Oracle moved into its provider package.
   */
  const procedural = plantedSqlEngine({
    edit: (planted) => withProceduralScript(planted.sqlText.grammar as Record<string, unknown>),
  }).engine;
  /** DuckDB's entry as its provider package's catalog composes it (@libredb/provider-duckdb). */
  const duckdb = committedPackageEngine("provider-duckdb", "duckdb").engine;
  // PostgreSQL's entry where LibreDB's legacy entry, which read its text as SQL, stood until its move (#3182).
  const NESTED: readonly [string, string | ClientEngine, number, (copies: number) => string][] = [
    [
      "CTE bodies nested in CTE bodies",
      "postgres",
      180,
      (k) => `SELECT 1 FROM t ${"AS (WITH a ".repeat(k)}SELECT 1${")".repeat(k)}`,
    ],
    ["CTE bodies nested and never closed", "postgres", 180, (k) => `SELECT 1 FROM t ${"AS (WITH a ".repeat(k)}`],
    ["expression elements nested in CTE bodies", "postgres", 180, (k) => `SELECT 1 FROM t ${"AS (WITH (".repeat(k)}`],
    ["column lists nested in CTE bodies", duckdb, 180, (k) => `SELECT 1 FROM t ${"AS (WITH a (".repeat(k)}`],
    [
      "WITH statements nested in CTE bodies",
      duckdb,
      180,
      (k) => `${"WITH a AS (".repeat(k)}SELECT 1${") SELECT 1".repeat(k)}`,
    ],
    ["stages created in a block, none at a URL", STAGED, 180, (k) => `BEGIN ${"CREATE STAGE ".repeat(k)}`],
    // The pattern scanned the text before each copy fast, so the square shows only on a longer text.
    ["cursor lock clauses in a block", procedural, 1_000, (k) => `BEGIN ${"FOR UPDATE ".repeat(k)}`],
  ];

  test.each(NESTED.map(([label, type, copies, textOf]) => [label, nameOf(type), type, copies, textOf] as const))(
    `%s (%s): eight times the text costs less than ${BOUND} times as much`,
    (_label, _name, type, copies, textOf) => {
      const short = textOf(copies);
      const long = textOf(8 * copies);
      // A correct answer AND a bounded one: a fast wrong answer is not a pass.
      expect(asks(short, type)).toBe(false);
      expect(asks(long, type)).toBe(false);
      // Two runs of the long text a round: one lasts a few milliseconds, which a preemption misses whole or doubles.
      const { cost: growth, rounds } = costInRuns(
        () => asks(long, type),
        () => asks(short, type),
        BOUND,
        2,
      );
      expect(
        growth,
        `the text 8 times as long cost ${growth.toFixed(1)} times as much (rounds ${rounds})`,
      ).toBeLessThan(BOUND);
    },
    ROUNDS_TIMEOUT_MS,
  );

  /**
   * Texts the gate read in linear time but walked once for every form and word it asks about: more than 40 walks of
   * each of these, more than 100 of a block of `BEGIN` words and more than 200 of a block of `CREATE` words,
   * which made 1,000,000 units of those cost more than a second. The yardstick is one walk of the same text by
   * `findCodeWord`, the reader every one of those walks was. The gate reads the text, cuts it into its statements and
   * reads each of them, which costs a few walks, and about a dozen for a script of short statements or a run of quoted
   * names, whose own walk is cheap.
   */
  const WALKED: readonly [string, ClientEngine, string][] = [
    ["a block of BEGIN words", STAGED, "BEGIN ".repeat(16_000)],
    ["a block of CREATE words", STAGED, `BEGIN ${"CREATE ".repeat(14_000)}`],
  ];

  test.each(WALKED.map(([label, type, text]) => [label, nameOf(type), type, text] as const))(
    `%s (%s): the gate costs less than ${BOUND} walks of the text`,
    (_label, _name, type, text) => {
      const grammar = readingOfEngine(type).grammar;
      if (grammar === null) throw new Error(`${nameOf(type)} reads no SQL grammar`);
      expect(asks(text, type)).toBe(false);
      const { cost: walks, rounds } = costInRuns(
        () => asks(text, type),
        () => findCodeWord(text, "ABSENT", 0, grammar),
        BOUND,
        1,
      );
      expect(walks, `the gate cost ${walks.toFixed(1)} walks of the text (rounds ${rounds})`).toBeLessThan(BOUND);
    },
    ROUNDS_TIMEOUT_MS,
  );
});

/**
 * The same bounds on a planted engine that declares a form of every kind: raw strings, hints read as code, word forms,
 * code forms of each shape and session keys, so the gate asks about many forms of a text. Its grammar is crafted here
 * and reviewed by its register row, so its entry serves it (tests/helpers/planted-sql-engine.ts).
 */
describe("the gate's cost on an engine that declares a form of every kind", () => {
  const planted = plantedSqlEngine({
    edit: (engine) => {
      Object.assign(engine.sqlText?.grammar as Record<string, unknown>, {
        blockComment: "nesting",
        backslashAlwaysEscapes: true,
        rawStrings: true,
        hintsAreCode: true,
        lineCommentBackslashContinues: true,
        lineCommentEndsAtCarriageReturn: true,
        confirmForms: [["CREATE", "OR", "REPLACE"], ["REPLACE", "TABLE"], ["LOAD", "DATA"], ["CALL"], ["ADD"]],
        confirmCodeForms: [
          ["INSERT", "OVERWRITE"],
          ["REPLACE", "WHERE"],
          ["USING", "JAR"],
          ["DROP", "PARTITIONS"],
          { wordThenLiteral: "USING" },
          ["REFLECT"],
          { quotedCall: "REFLECT" },
          { computedCall: "IDENTIFIER" },
          { dollarQuoted: true },
        ],
        confirmConfigKeys: ["studio.substitute", "studio.catalog."],
      });
    },
  });
  const grammar = planted.record.statementGrammar;
  if (grammar === null) throw new Error("the planted engine's record serves no grammar");
  const asks = (text: string) => gateAsks(text, planted.engine);

  test(
    `computed calls nested in computed calls: eight times the text costs less than ${BOUND} times as much`,
    () => {
      const textOf = (k: number) => `SELECT ${"IDENTIFIER(".repeat(k)}`;
      const short = textOf(180);
      const long = textOf(8 * 180);
      // The control: the entry serves the planted forms, so a computed call that closes asks.
      expect(asks("SELECT IDENTIFIER('f')('a')")).toBe(true);
      expect(asks(short)).toBe(false);
      expect(asks(long)).toBe(false);
      const { cost: growth, rounds } = costInRuns(
        () => asks(long),
        () => asks(short),
        BOUND,
        2,
      );
      expect(
        growth,
        `the text 8 times as long cost ${growth.toFixed(1)} times as much (rounds ${rounds})`,
      ).toBeLessThan(BOUND);
    },
    ROUNDS_TIMEOUT_MS,
  );

  test.each([
    ["one-letter words", "x ".repeat(50_000)],
    ["words that could open a raw string", "r ".repeat(50_000)],
    ["quoted names", `SELECT ${'"x" '.repeat(25_000)}`],
    ["a script of short statements", "SELECT 1;\n".repeat(10_000)],
  ] as const)(
    `%s: the gate costs less than ${BOUND} walks of the text`,
    (_label, text) => {
      expect(asks(text)).toBe(false);
      const { cost: walks, rounds } = costInRuns(
        () => asks(text),
        () => findCodeWord(text, "ABSENT", 0, grammar),
        BOUND,
        1,
      );
      expect(walks, `the gate cost ${walks.toFixed(1)} walks of the text (rounds ${rounds})`).toBeLessThan(BOUND);
    },
    ROUNDS_TIMEOUT_MS,
  );

  // The planted grammar leaves `explainExecutesWithAnalyze` unset, so its declared reading reads it as false.
  const either = readingOfEngine(planted.engine);
  const declared = { ...either, explainReading: "declared" as const };

  test("the either reading asks about an EXPLAIN in a later statement under each explain value", () => {
    expect(either.explainReading).toBe("either");
    const verdicts = (text: string) => [statementAsks(text, either), statementAsks(text, declared)];
    // True asks: ANALYZE executes the DELETE. False reads it as a plan, the control that the case discriminates.
    expect(verdicts("SELECT 1; EXPLAIN ANALYZE DELETE FROM t")).toEqual([true, false]);
    // False asks: the UPDATE ... SET is read in the EXPLAIN's code.
    expect(verdicts("SELECT 1; EXPLAIN UPDATE t SET x = 1")).toEqual([true, true]);
    expect(verdicts("SELECT 1; EXPLAIN SELECT 1")).toEqual([false, false]);
  });

  test(
    `a script of short statements: reading it under either explain value costs less than ${EITHER_READING_BOUND} readings under one`,
    () => {
      const text = "SELECT 1;\n".repeat(10_000);
      expect(statementAsks(text, either)).toBe(false);
      // Equal runs a side, so the cost is the plain ratio of the two readings.
      const { cost, rounds } = costInRuns(
        () => statementAsks(text, either),
        () => statementAsks(text, declared),
        1,
        3,
      );
      expect(cost, `the either reading cost ${cost.toFixed(2)} readings under one (rounds ${rounds})`).toBeLessThan(
        EITHER_READING_BOUND,
      );
    },
    ROUNDS_TIMEOUT_MS,
  );
});

/** A statement of each shared dangerous keyword, and a read. */
const SHARED: readonly (readonly [string, boolean])[] = [
  ["DELETE FROM t", true],
  ["DROP TABLE t", true],
  ["TRUNCATE t", true],
  ["ALTER TABLE t ADD c INT", true],
  ["GRANT SELECT ON t TO u", true],
  ["REVOKE SELECT ON t FROM u", true],
  ["UPDATE t SET a = 1", true],
  ["MERGE INTO t USING s ON TRUE WHEN MATCHED THEN DELETE", true],
  ["SELECT 1", false],
];

describe("a grammar's confirm forms, stated or left out", () => {
  /** Each confirm list, a value stating one form of it, and a statement only that form asks about. */
  const LISTS = [
    ["confirmForms", [["PURGE", "WIDGET"]], "PURGE WIDGET w"],
    ["confirmCodeForms", [["WIDGET_PURGE"]], "SELECT WIDGET_PURGE(1)"],
    ["confirmFormsWhen", [{ form: ["COPY", "WIDGET"], when: "PURGE" }], "COPY WIDGET w PURGE"],
  ] as const;
  /** The verdict of each of `texts` on the planted engine whose grammar states `list` as `value`, or leaves it out. */
  const verdicts = (list: string, value: unknown, texts: readonly string[]) => {
    const planted = plantedSqlEngine({
      edit: (engine) => {
        const grammar = engine.sqlText?.grammar as Record<string, unknown>;
        if (value === undefined) delete grammar[list];
        else grammar[list] = value;
      },
    });
    return texts.map((text): readonly [string, boolean] => [text, gateAsks(text, planted.engine)]);
  };

  for (const [list, value, probe] of LISTS) {
    test(`a stated ${list} form asks where it operates a statement`, () => {
      expect(verdicts(list, value, [probe, "SELECT 1"])).toEqual([
        [probe, true],
        ["SELECT 1", false],
      ]);
    });

    test(`a grammar that leaves its ${list} out asks about every shared dangerous keyword, as one stating none does`, () => {
      // Left out, the list adds no form and removes no shared keyword (#3253): the probe the form would ask about runs.
      expect(verdicts(list, undefined, [...SHARED.map(([text]) => text), probe])).toEqual([...SHARED, [probe, false]]);
    });
  }
});

/**
 * The keywords a grammar states that execute the statement written after them (`executingKeywords`), on a planted
 * engine whose grammar states `ANALYZE` as one and a `REPLACE` confirm form, beside the same engine stating no such
 * keyword. Each verdict is the browser's reading of the engine's entry and the server's reading of its record.
 */
describe("a grammar's executing keywords", () => {
  /** The planted engine whose grammar states `facts` beside its other facts. */
  const plantedStating = (facts: Readonly<Record<string, unknown>>) =>
    plantedSqlEngine({ edit: (engine) => Object.assign(engine.sqlText?.grammar as Record<string, unknown>, facts) });
  const executing = plantedStating({ executingKeywords: ["ANALYZE"], confirmForms: [["REPLACE"]] });
  const stating = plantedStating({ confirmForms: [["REPLACE"]] });
  /** The verdict of each of `texts` on `planted`, read by the browser and by the server alike. */
  const verdicts = (planted: PlantedSqlEngine, texts: readonly string[]) => {
    const server = readingOfRecord(planted.record);
    return texts.map((text) => [text, gateAsks(text, planted.engine), statementAsks(text, server)] as const);
  };
  /** `statement` after the executing keyword, plain, with a setting between, and behind comments around both. */
  const executed = (statement: string): readonly string[] => [
    `ANALYZE ${statement}`,
    `ANALYZE FORMAT=JSON ${statement}`,
    `/* c */ ANALYZE -- c\nFORMAT /* c */ = /* c */ JSON /* c */ ${statement}`,
  ];
  const WRITES = [
    ...[
      "DELETE FROM t",
      "INSERT INTO t VALUES (1)",
      "MERGE INTO t USING s ON TRUE WHEN MATCHED THEN DELETE",
      "UPDATE t SET a = 1",
    ].flatMap(executed),
    "SELECT 1; ANALYZE INSERT INTO t VALUES (1)",
  ];
  const FORMS = executed("REPLACE INTO t VALUES (1)");
  const UNASKED = [
    "ANALYZE SELECT 1",
    "ANALYZE FORMAT=JSON SELECT * FROM t",
    "ANALYZE TABLE t",
    "ANALYZE SELECT REPLACE(a, 'x', 'y') FROM t",
    "ANALYZE SELECT * FROM t FOR UPDATE",
  ];

  test("a statement an executing keyword runs asks where it deletes, inserts, merges or updates, with a setting between and behind comments", () => {
    expect(verdicts(executing, WRITES)).toEqual(WRITES.map((text) => [text, true, true]));
  });

  test("an executing keyword asks about a form of the grammar that operates the statement it runs", () => {
    expect(verdicts(executing, FORMS)).toEqual(FORMS.map((text) => [text, true, true]));
  });

  test("a read and a statement that is no write after an executing keyword do not ask", () => {
    expect(verdicts(executing, UNASKED)).toEqual(UNASKED.map((text) => [text, false, false]));
  });

  test("a grammar that states no executing keyword reads an ANALYZE of a write as the keyword's own statement", () => {
    // Left out, the keyword runs nothing the gate reads: the probe that stating it is what makes these ask.
    const texts = ["ANALYZE DELETE FROM t", "ANALYZE INSERT INTO t VALUES (1)", "ANALYZE REPLACE INTO t VALUES (1)"];
    expect(verdicts(stating, texts)).toEqual(texts.map((text) => [text, false, false]));
  });

  /**
   * Each confirm form the served grammars of `engines` state, written as a statement it operates (its words and a
   * name, and for a conditional form its word after), plain and behind comments between every word, with the texts
   * the gate does not ask about.
   */
  const silentForms = (engines: readonly ClientEngine[]) => {
    let forms = 0;
    const silent: string[] = [];
    for (const engine of engines) {
      const grammar = sqlTextOf(engine)?.grammar;
      if (grammar === undefined) continue;
      const statements = [
        ...(grammar.confirmForms ?? []).map((words) => ({ words, tail: "x" })),
        ...(grammar.confirmFormsWhen ?? []).map(({ form, when }) => ({ words: form, tail: `x ${when}` })),
      ];
      for (const { words, tail } of statements) {
        forms += 1;
        const plain = `${words.join(" ")} ${tail}`;
        const commented = `/* note */ -- note\n${words.join(" /* note */ ")} ${tail}`;
        for (const text of [plain, commented]) if (!gateAsks(text, engine)) silent.push(`${engine.id}: ${text}`);
      }
    }
    return { forms, silent };
  };

  test("every confirm form a published engine states asks where it operates a statement, plain and behind comments", () => {
    const { forms, silent } = silentForms(standInCatalog().client.engines);
    expect(silent).toEqual([]);
    // Vacuity: the published engines state forms to read.
    expect(forms).toBeGreaterThan(0);
  });

  test("a confirm form that operates no statement is reported by the published forms' check", () => {
    const planted = plantedStating({ confirmForms: [["WITH", "X"]] });
    expect(silentForms([planted.engine]).silent).toEqual([
      `${planted.engine.id}: WITH X x`,
      `${planted.engine.id}: /* note */ -- note\nWITH /* note */ X x`,
    ]);
  });

  test("every executing keyword a published engine states asks about a DELETE, an INSERT and an UPDATE after it, with a setting between and behind comments, and not about a SELECT", () => {
    const writes = ["DELETE FROM t", "INSERT INTO t VALUES (1)", "UPDATE t SET a = 1"];
    let keywords = 0;
    const wrong: string[] = [];
    for (const engine of standInCatalog().client.engines) {
      for (const keyword of sqlTextOf(engine)?.grammar?.executingKeywords ?? []) {
        keywords += 1;
        const texts = (statement: string) => [
          `${keyword} ${statement}`,
          `${keyword} FORMAT=JSON ${statement}`,
          `/* c */ ${keyword} -- c\nFORMAT /* c */ = /* c */ JSON /* c */ ${statement}`,
        ];
        for (const text of writes.flatMap(texts)) if (!gateAsks(text, engine)) wrong.push(`${engine.id}: ${text}`);
        for (const text of texts("SELECT * FROM t")) if (gateAsks(text, engine)) wrong.push(`${engine.id}: ${text}`);
      }
    }
    expect(wrong).toEqual([]);
    // Vacuity: a published engine states an executing keyword to read.
    expect(keywords).toBeGreaterThan(0);
  });

  test("stating an executing keyword makes no statement of the gate corpus stop asking", () => {
    const texts = [...GATE_CORPUS, ...SHARED.map(([text]) => text), ...WRITES, ...FORMS, ...UNASKED];
    const without = verdicts(stating, texts);
    const withFact = verdicts(executing, texts);
    const stopped = texts.filter(
      (_, at) => (without[at][1] && !withFact[at][1]) || (without[at][2] && !withFact[at][2]),
    );
    expect(stopped).toEqual([]);
    // Vacuity: the corpus holds statements that ask without the fact.
    expect(without.filter(([, browser]) => browser).length).toBeGreaterThan(0);
  });
});

describe("Firebird's confirm forms", () => {
  /** Firebird's entry as its provider package's catalog composes it (@libredb/provider-firebird). */
  const firebird = committedPackageEngine("provider-firebird", "firebird").engine;

  test("each statement that replaces, runs code or moves a generator asks, and a read and an INSERT do not", () => {
    const texts = [
      "RECREATE TABLE t (id INTEGER)",
      "EXECUTE BLOCK AS BEGIN DELETE FROM t; END",
      "EXECUTE PROCEDURE p(1)",
      "SET GENERATOR g TO 0",
      "SET STATISTICS INDEX i",
      "COMMENT ON TABLE t IS 'x'",
      "SELECT GEN_ID(g, 1) FROM RDB$DATABASE",
      "SELECT NEXT VALUE FOR g FROM RDB$DATABASE",
      "UPDATE OR INSERT INTO t (id) VALUES (1) MATCHING (id)",
      "DELETE FROM MON$ATTACHMENTS",
      "SELECT 1 FROM RDB$DATABASE",
      "INSERT INTO t (id) VALUES (1)",
    ];
    expect(texts.map((text) => [text, gateAsks(text, firebird)])).toEqual([
      ...texts.slice(0, -2).map((text) => [text, true]),
      ["SELECT 1 FROM RDB$DATABASE", false],
      ["INSERT INTO t (id) VALUES (1)", false],
    ]);
  });
});

describe("PostgreSQL's table rewrites", () => {
  /** PostgreSQL's entry as its provider package's catalog composes it (@libredb/provider-postgres). */
  const postgres = committedPackageEngine("provider-postgres", "postgres").engine;

  // REPACK, CLUSTER and VACUUM FULL write a new copy of the table and hold an ACCESS EXCLUSIVE lock on it meanwhile, so
  // every read and write of it waits; they change no row, and each ran from the editor with no confirmation.
  test("a REPACK, a CLUSTER and a VACUUM that names FULL ask, alone and as a later statement of a script", () => {
    const texts = [
      "REPACK t",
      "REPACK (CONCURRENTLY) t",
      "CLUSTER",
      "CLUSTER t USING t_pkey",
      "VACUUM FULL t",
      "VACUUM (FULL) t",
      "VACUUM (ANALYZE, FULL true) t",
      "-- nightly\nVACUUM FULL",
      "SELECT 1; REPACK t",
      "SELECT 1; VACUUM (FULL) t",
    ];
    expect(texts.map((text) => [text, gateAsks(text, postgres)])).toEqual(texts.map((text) => [text, true]));
  });

  test("a VACUUM without FULL, an ANALYZE and a read that names one of the words do not ask", () => {
    const texts = [
      "VACUUM",
      "VACUUM t",
      "VACUUM (ANALYZE) t",
      "VACUUM (VERBOSE, ANALYZE) t",
      "ANALYZE t",
      "SELECT cluster FROM t",
      "SELECT 1 AS repack",
      "SELECT 'VACUUM FULL'",
    ];
    expect(texts.map((text) => [text, gateAsks(text, postgres)])).toEqual(texts.map((text) => [text, false]));
  });

  test("a VACUUM whose FULL is switched off asks too: the form reads the word, not its value", () => {
    expect(gateAsks("VACUUM (FULL false) t", postgres)).toBe(true);
  });
});

// Guards that the gate's answer does not depend on how the engine's grammar cuts a routine: the gate reads a text's
// statements with every body cut open (`writesInLaterStatements`), so each case answers the same whether PostgreSQL's
// manifest states a body form or none. They pin that independence; the cutting itself is the package's script-blocks
// test and the run target's.
describe("PostgreSQL's routines: the gate's answer does not depend on how a body is cut", () => {
  /** PostgreSQL's entry as its provider package's catalog composes it (@libredb/provider-postgres). */
  const postgres = committedPackageEngine("provider-postgres", "postgres").engine;

  // Creating a routine whose body deletes deletes nothing, and a write after the routine asks.
  test("creating a routine whose body writes does not ask, and a write after the routine does", () => {
    const routine = "CREATE PROCEDURE p() LANGUAGE sql BEGIN ATOMIC DELETE FROM t; END";
    expect(gateAsks(routine, postgres)).toBe(false);
    expect(gateAsks(`${routine};\nDELETE FROM t`, postgres)).toBe(true);
    expect(gateAsks(`${routine};\nSELECT 1`, postgres)).toBe(false);
  });

  test("a write after a routine that only names begin asks, and a read after it does not", () => {
    const routine = "CREATE FUNCTION f(begin int) RETURNS int LANGUAGE sql RETURN 1";
    expect(gateAsks(`${routine}; DELETE FROM t`, postgres)).toBe(true);
    expect(gateAsks(`${routine}; SELECT 2`, postgres)).toBe(false);
  });
});

describe("the browser's reading of an engine's catalog entry", () => {
  test("the browser's gate reads a package engine's statements under its served grammar, and asks about every statement where none is served", () => {
    const planted = plantedGateCatalog();
    const roles = ["sql", "sqlReviewed", "sqlLoose", "language", "languageNoRow", "languageSql"] as const;
    // The statements the reviewed engine's verdicts are measured on, beside the file's corpus.
    const corpus = [...GATE_CORPUS, "ALTER SESSION SET x = 1", "ALTER TABLE t ADD c INT", "EXPLAIN UPDATE t SET x = 1"];
    for (const role of roles) {
      const entry = planted.entry(role);
      const browser = readingOfEngine(entry);
      const server = readingOfRecord(planted.record(role));
      // The engine, the four grants and the explain reading are the record's, member by member.
      const { reviewedGrammar, readsSqlText, confirmExemptForms, decidesAlone } = server.grants;
      expect([role, browser.engine, browser.explainReading]).toEqual([role, server.engine, server.explainReading]);
      expect([role, browser.grants]).toEqual([
        role,
        { reviewedGrammar, readsSqlText, confirmExemptForms, decidesAlone },
      ]);
      // A grammar a row reviewed is served and read as the server reads it; one no row reviewed is not served, which
      // changes no verdict, since neither side reads it.
      if (reviewedGrammar) {
        expect(entry.sqlText).not.toBeNull();
        expect([role, browser.grammar]).toEqual([role, server.grammar]);
      } else {
        expect([role, entry.sqlText, browser.grammar]).toEqual([role, null, null]);
      }
      for (const statement of corpus) {
        const at = [role, statement.slice(0, 40)];
        expect([...at, statementAsks(statement, browser)]).toEqual([...at, statementAsks(statement, server)]);
        expect([...at, unreadableRun(statement, browser)]).toEqual([...at, unreadableRun(statement, server)]);
      }
    }
    // Vacuity: the two reviewed roles are served their grammars, and the others none.
    expect(roles.filter((role) => planted.entry(role).sqlText !== null)).toEqual(["sqlReviewed", "languageSql"]);

    // The reviewed engine, as measured on the server's reading: reads and the granted form run, writes ask, both explain
    // values are read, and an unclosed literal asks as unreadable.
    const reviewed = readingOfEngine(planted.entry("sqlReviewed"));
    expect(reviewed.grants.confirmExemptForms).toEqual([SQL_REVIEWED_EXEMPT_FORM]);
    const verdicts = [
      "SELECT 1",
      "",
      "DELETE FROM t",
      "ALTER TABLE t ADD c INT",
      "ALTER SESSION SET x = 1",
      "EXPLAIN ANALYZE DELETE FROM t",
      "EXPLAIN UPDATE t SET x = 1",
      "SELECT 'abc",
    ].map((statement) => [statement, statementAsks(statement, reviewed), unreadableRun(statement, reviewed)]);
    expect(verdicts).toEqual([
      ["SELECT 1", false, false],
      ["", false, false],
      ["DELETE FROM t", true, false],
      ["ALTER TABLE t ADD c INT", true, false],
      ["ALTER SESSION SET x = 1", false, false],
      ["EXPLAIN ANALYZE DELETE FROM t", true, false],
      ["EXPLAIN UPDATE t SET x = 1", true, false],
      ["SELECT 'abc", true, true],
    ]);

    // Where no grammar is served, every statement asks, but where the row's answer is the whole answer.
    for (const role of ["sql", "sqlLoose", "languageNoRow"] as const) {
      const reading = readingOfEngine(planted.entry(role));
      for (const statement of corpus) {
        expect([role, statement.slice(0, 40), statementAsks(statement, reading)]).toEqual([
          role,
          statement.slice(0, 40),
          true,
        ]);
      }
    }
    for (const role of ["language", "languageSql"] as const) {
      const reading = readingOfEngine(planted.entry(role));
      expect([role, reading.grants.readsSqlText, reading.grants.decidesAlone]).toEqual([role, false, true]);
      expect([role, statementAsks("DELETE FROM t", reading), statementAsks("SELECT 1", reading)]).toEqual([
        role,
        false,
        false,
      ]);
    }

    // An entry whose grants say a row reviewed its grammar while it serves none is a host defect, raised by name.
    const crafted = { ...planted.entry("sqlReviewed"), sqlText: null };
    expect(() => statementAsks("SELECT 1", readingOfEngine(crafted))).toThrow(
      grantsWithoutGrammarDefect(PLANTED_GATE_IDS.sqlReviewed),
    );
  });
});

describe("an executable comment is read as the code it is", () => {
  const EXECUTABLE = [
    "SELECT 1 /*! ; DROP TABLE t */",
    "SELECT 1 /*!80000 ; DELETE FROM t */",
    "SELECT 1 /*M! ; DELETE FROM t */",
    "SELECT * FROM t /*! INTO OUTFILE '/tmp/x' */",
    "/*! CREATE TABLE x AS */ SELECT 1",
    "SELECT 1 --/*! 1 INTO OUTFILE '/tmp/x' */",
    "SELECT 1 --/*! ; DELETE FROM t */",
    "SELECT $a$ /*! INTO OUTFILE '/tmp/x' */ FROM t WHERE $a$ = 1",
    "SELECT 1 /*T! , sleep(1) */",
    "SELECT 1 /*T![auto_rand] , sleep(1) */",
  ];

  // Every dialect, the servers that run it and the ones that do not, and no connection.
  const READINGS: readonly [string, string | undefined][] = [
    ["mysql", "mysql"],
    ["postgres", "postgres"],
    ["no connection", undefined],
  ];

  test.each(READINGS)("asks about each on %s", (_label, type) => {
    for (const sql of EXECUTABLE) expect([sql, isDangerousQuery(sql, type)]).toEqual([sql, true]);
  });

  test.each(READINGS)("leaves the comments that are comments alone on %s", (_label, type) => {
    expect(isDangerousQuery("SELECT 1 /*m! ; DELETE FROM t */", type)).toBe(false);
    expect(isDangerousQuery("SELECT /*+ SET_VAR(x=1) */ 1", type)).toBe(false);
    expect(isDangerousQuery("SELECT 1 /* x */", type)).toBe(false);
    expect(isDangerousQuery("SELECT 1 -- /*! ; DELETE FROM t */", type)).toBe(false);
    expect(isDangerousQuery("SELECT 1 /*t! , sleep(1) */", type)).toBe(false);
  });

  // The accepted cost: an opener inside a dollar-quoted body asks on an engine whose body it is, since the same text
  // is code on a server of the type that has no such literal.
  test("asks about a routine body holding an opener on postgres", () => {
    expect(
      isDangerousQuery("CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 /*! x */ $$ LANGUAGE sql", "postgres"),
    ).toBe(true);
    expect(isDangerousQuery("SELECT $$ /*! x */ $$", "postgres")).toBe(true);
    expect(isDangerousQuery("SELECT $$ /* x */ $$", "postgres")).toBe(false);
  });
});

// The browser's gate on the committed packages' entries. A grammar's explain claim is read as declared only where it is
// true, so an engine that leaves it out or states it false still asks about an analyzed write: DuckDB's EXPLAIN ANALYZE
// runs the DELETE it explains.
describe("the explain claim on the committed packages' entries", () => {
  test.each(["duckdb", "mysql"])("asks about an analyzed write on %s", (type) => {
    expect(isDangerousQuery("EXPLAIN ANALYZE DELETE FROM t", type)).toBe(true);
    expect(isDangerousQuery("EXPLAIN UPDATE t SET x = 1", type)).toBe(true);
    expect(isDangerousQuery("EXPLAIN SELECT 1", type)).toBe(false);
  });

  test("reads PostgreSQL's claim as declared: an analyzed write asks and a planned one runs", () => {
    expect(isDangerousQuery("EXPLAIN ANALYZE DELETE FROM t", "postgres")).toBe(true);
    expect(isDangerousQuery("EXPLAIN UPDATE t SET x = 1", "postgres")).toBe(false);
    expect(isDangerousQuery("EXPLAIN (ANALYZE false) UPDATE t SET x = 1", "postgres")).toBe(false);
  });
});
