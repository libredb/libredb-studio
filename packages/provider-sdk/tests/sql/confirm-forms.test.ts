import { describe, expect, test } from "bun:test";
import {
  type CodeWordIndex,
  compileConfirmForms,
  type FormTree,
  formInCode,
  formOperates,
  hasConfirmCodeForm,
  indexCodeWords,
  readSqlWord,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import { plantedGrammar } from "../helpers/planted-row-grammars";

/**
 * The confirmation forms reader: a grammar's forms compiled into one record (`compileConfirmForms`), and where they are
 * found in a statement's code. Each grammar here is the planted manifest's grammar with one confirmation fact stated,
 * admitted by the manifest validator and composed with `grammarFromFacts`, as a package engine's grammar is. Every form
 * is held both ways: found in code, and not found in a string, a comment or a longer word.
 */

/** The planted grammar with `facts` stated beside its own. */
function grammarWith(facts: Record<string, unknown>): SqlGrammar {
  return plantedGrammar((grammar) => Object.assign(grammar, facts));
}

/** The code words of `text` a grammar's forms are found by. */
function codeOf(text: string, grammar: SqlGrammar): CodeWordIndex {
  return indexCodeWords(text, compileConfirmForms(grammar).query, grammar);
}

/** Whether a form of `tree` operates at the code word `text` starts with. */
function operatesAtStart(tree: FormTree, text: string, grammar: SqlGrammar): boolean {
  const first = readSqlWord(text, 0);
  if (first === null) return false;
  return formOperates(tree, first.text, text, first.end, grammar);
}

describe("compileConfirmForms with formOperates and formInCode", () => {
  test("a word sequence operates where its words follow, and is found in code but not in a string, a comment or a longer word", () => {
    const grammar = grammarWith({ confirmForms: [["DROP", "STAGE"]] });
    const { operating } = compileConfirmForms(grammar);
    expect(operatesAtStart(operating, "drop /* c */ stage s", grammar)).toBe(true);
    expect(operatesAtStart(operating, "DROP TABLE t", grammar)).toBe(false);

    const found = (text: string) => formInCode(operating, text, grammar, codeOf(text, grammar));
    expect(found("SELECT 1; DROP STAGE s")).toBe(true);
    expect(found("SELECT 'DROP STAGE s'")).toBe(false);
    expect(found("SELECT 1 -- DROP STAGE s")).toBe(false);
    expect(found("SELECT 1 /* DROP STAGE s */")).toBe(false);
    expect(found("SELECT DROPS STAGE")).toBe(false);
  });

  test("a sequence with its `when` word operates only where the word follows it in code", () => {
    const grammar = grammarWith({ confirmFormsWhen: [{ form: ["CREATE", "STAGE"], when: "URL" }] });
    const { operating } = compileConfirmForms(grammar);
    expect(operatesAtStart(operating, "CREATE STAGE s URL = 'x'", grammar)).toBe(true);
    expect(operatesAtStart(operating, "CREATE STAGE s", grammar)).toBe(false);
    expect(operatesAtStart(operating, "CREATE STAGE s COMMENT = 'URL'", grammar)).toBe(false);
    expect(operatesAtStart(operating, "CREATE STAGE s /* URL */", grammar)).toBe(false);

    const found = (text: string) => formInCode(operating, text, grammar, codeOf(text, grammar));
    expect(found("SELECT 1; CREATE STAGE s URL = 'x'")).toBe(true);
    expect(found("SELECT 1; CREATE STAGE s")).toBe(false);
    expect(found("SELECT 'CREATE STAGE s URL'")).toBe(false);
  });

  test("an exempt form is its own tree, apart from the forms that ask", () => {
    const grammar = grammarWith({ confirmExemptForms: [["ALTER", "SESSION"]] });
    const { exempt, operating } = compileConfirmForms(grammar);
    expect(operatesAtStart(exempt, "ALTER SESSION SET x = 1", grammar)).toBe(true);
    expect(operatesAtStart(exempt, "ALTER TABLE t", grammar)).toBe(false);
    expect(operatesAtStart(operating, "ALTER SESSION SET x = 1", grammar)).toBe(false);
    expect([...operating.next.keys()]).toEqual([]);
  });
});

describe("hasConfirmCodeForm", () => {
  const cases: readonly {
    readonly kind: string;
    readonly form: unknown;
    readonly found: readonly string[];
    readonly notFound: readonly string[];
  }[] = [
    {
      kind: "a word sequence in code",
      form: ["EXECUTE", "IMMEDIATE"],
      found: ["BEGIN execute immediate 'x'; END", "BEGIN EXECUTE /* c */ IMMEDIATE 'x'; END"],
      notFound: ["SELECT 'EXECUTE IMMEDIATE'", "SELECT 1 -- EXECUTE IMMEDIATE", "SELECT EXECUTED IMMEDIATE"],
    },
    {
      kind: "a prefix",
      form: { prefix: "SYSTEM$" },
      found: ["SELECT system$wait(1)", 'SELECT "SYSTEM$WAIT"(1)'],
      notFound: [
        "SELECT 'SYSTEM$WAIT(1)'",
        "SELECT 1 /* SYSTEM$WAIT(1) */",
        "SELECT MY_SYSTEM$WAIT(1)",
        'SELECT "system$wait"(1)',
      ],
    },
    {
      kind: "a word then a literal",
      form: { wordThenLiteral: "EXECUTE" },
      found: ["EXECUTE 'DROP TABLE t'", "EXECUTE /* c */ 'x'"],
      notFound: ["EXECUTE stmt", "SELECT 'EXECUTE ''x'''", "SELECT 1 -- EXECUTE 'x'", "EXECUTED 'x'"],
    },
    {
      kind: "a word then a body",
      form: { wordThenBody: "DO" },
      found: ["DO 'BEGIN END'", "DO $$ BEGIN END $$"],
      notFound: ["DO something", "SELECT 'DO ''x'''", "SELECT 1 -- DO 'x'", "UNDO 'x'"],
    },
    {
      kind: "a quoted call",
      form: { quotedCall: "REFLECT" },
      found: ['SELECT "Reflect"(1)', 'SELECT "REFLECT" /* c */ (1)'],
      notFound: [
        'SELECT "Reflect" FROM t',
        "SELECT '\"Reflect\"(1)'",
        'SELECT 1 -- "Reflect"(1)',
        'SELECT "Reflects"(1)',
      ],
    },
    {
      kind: "a computed call",
      form: { computedCall: "IDENTIFIER" },
      found: ["SELECT identifier('f')(1)", "SELECT IDENTIFIER(')' || (x))(1)"],
      notFound: [
        "SELECT IDENTIFIER('f')",
        "SELECT 'IDENTIFIER(f)(1)'",
        "SELECT 1 -- IDENTIFIER('f')(1)",
        "SELECT MYIDENTIFIER('f')(1)",
      ],
    },
    {
      kind: "a dollar-quoted run",
      form: { dollarQuoted: true },
      found: ["SELECT $$x$$", "SELECT $tag$x$tag$", "SELECT $$never closed"],
      notFound: ["SELECT '$$x$$'", "SELECT 1 -- $$x$$", "SELECT 1 /* $$x$$ */"],
    },
  ];

  for (const { kind, form, found, notFound } of cases) {
    test(`${kind} is found in code and not in a string, a comment or a longer word`, () => {
      const grammar = grammarWith({ confirmCodeForms: [form] });
      for (const text of found)
        expect({ text, found: hasConfirmCodeForm(text, grammar) }).toEqual({ text, found: true });
      for (const text of notFound)
        expect({ text, found: hasConfirmCodeForm(text, grammar) }).toEqual({ text, found: false });
    });
  }

  test("a grammar that states no form compiles to forms that find nothing", () => {
    const grammar = plantedGrammar();
    const forms = compileConfirmForms(grammar);
    expect({
      operating: [...forms.operating.next.keys()],
      exempt: [...forms.exempt.next.keys()],
      codeSequences: [...forms.codeSequences.next.keys()],
      quotedCalls: [...forms.quotedCalls],
      codeForms: forms.codeForms,
      query: { words: [...forms.query.words], prefixes: forms.query.prefixes, quoted: forms.query.quotedIdentifiers },
    }).toEqual({
      operating: [],
      exempt: [],
      codeSequences: [],
      quotedCalls: [],
      codeForms: [],
      query: { words: [], prefixes: [], quoted: false },
    });
    for (const text of ["DROP TABLE t", "SELECT $$x$$", "EXECUTE 'x'", 'SELECT "f"(1)']) {
      expect({ text, found: hasConfirmCodeForm(text, grammar) }).toEqual({ text, found: false });
    }
  });

  test("two compiles of one grammar answer equal records that share no list", () => {
    const grammar = grammarWith({
      confirmForms: [["DROP", "STAGE"]],
      confirmFormsWhen: [{ form: ["CREATE", "STAGE"], when: "URL" }],
      confirmExemptForms: [["ALTER", "SESSION"]],
      confirmCodeForms: [
        ["EXECUTE", "IMMEDIATE"],
        { prefix: "SYSTEM$" },
        { quotedCall: "REFLECT" },
        { dollarQuoted: true },
      ],
    });
    const first = compileConfirmForms(grammar);
    const second = compileConfirmForms(grammar);
    expect(second).toEqual(first);
    expect({
      operating: first.operating === second.operating,
      exempt: first.exempt === second.exempt,
      codeSequences: first.codeSequences === second.codeSequences,
      quotedCalls: first.quotedCalls === second.quotedCalls,
      codeForms: first.codeForms === second.codeForms,
      words: first.query.words === second.query.words,
      prefixes: first.query.prefixes === second.query.prefixes,
    }).toEqual({
      operating: false,
      exempt: false,
      codeSequences: false,
      quotedCalls: false,
      codeForms: false,
      words: false,
      prefixes: false,
    });
  });

  test("answers the same with the forms and the code words handed and left out", () => {
    const grammar = grammarWith({
      confirmCodeForms: [["EXECUTE", "IMMEDIATE"], { prefix: "SYSTEM$" }, { wordThenBody: "DO" }],
    });
    const forms = compileConfirmForms(grammar);
    const texts = [
      "SELECT 1",
      "SELECT SYSTEM$WAIT(1)",
      "DO 'x'",
      "SELECT 'DO ''x'''",
      "BEGIN EXECUTE IMMEDIATE 'x'; END",
    ];
    for (const text of texts) {
      const code = indexCodeWords(text, forms.query, grammar);
      const answers = [
        hasConfirmCodeForm(text, grammar),
        hasConfirmCodeForm(text, grammar, forms),
        hasConfirmCodeForm(text, grammar, forms, code),
      ];
      expect({ text, answers }).toEqual({ text, answers: Array(3).fill(answers[0]) });
    }
    expect(texts.map((text) => hasConfirmCodeForm(text, grammar))).toEqual([false, true, true, false, true]);
  });
});
