import { describe, expect, test } from "bun:test";
import { CONFIRMATION_TEXT_MAX_BYTES, type ConfirmationReading } from "@libredb/provider-sdk/calls";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import {
  type GateGrants,
  rowDecidesAlone,
  rowNamesAsked,
  rowRefusal,
  rowTextByteLimit,
  rowTypedAsk,
  statementLanguageRow,
} from "@/lib/db/statement-language-row";
import type { TypedConfirmationAsk } from "@/lib/db/types";
import { type ConfirmationVerdict, confirmationVerdict } from "@/lib/editor/statement-analysis";
import { type StatementReading } from "@/lib/sql/dangerous-query";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import {
  type ComposedStatementLanguageData,
  composeStatementLanguageData,
  type GrammarFacts,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { ACME_LANGUAGE_DATA, admittedManifest } from "../../helpers/package-catalog";

/** The engine whose reading the gate is handed, by its id: no engine Studio ships, so no type is ever read for it. */
const ENGINE = "acmerow";

/** The grammar the minimal manifest declares, composed as the server catalog composes a package engine's. */
const grammar = grammarFromFacts(
  (admittedManifest(ENGINE).engines[0] as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar,
);

/** The fixture package's statement language data (`ACME_LANGUAGE_DATA`) as the server catalog composes it. */
const ACME = composeStatementLanguageData(ACME_LANGUAGE_DATA);

/** A row whose reader answers `names` for every text, asking about `asked`, with `fields` beside them. */
function row(
  names: readonly string[] | undefined,
  asked: readonly string[],
  fields: Partial<DestructiveVocabulary> = {},
): DestructiveVocabulary {
  return { operations: new Set(asked), read: () => names, decidesAlone: false, ...fields };
}

describe("a statement language row's readers", () => {
  test("an engine's statement language row is its declared data where it declares some, and none otherwise", () => {
    // Declared data compiles to a frozen row of core's reader kind: its operations, a reader that names none for any
    // text, its claim that it is the gate's whole answer, and the bound and the safety analysis it states.
    const compiled = statementLanguageRow(ENGINE, ACME, null, null);
    if (compiled === null) throw new Error("declared data compiled to no row");
    expect(Object.isFrozen(compiled)).toBe(true);
    expect(Object.isFrozen(compiled.operations)).toBe(true);
    expect([...compiled.operations]).toEqual([]);
    for (const text of ["", "DELETE FROM t", "GET /a", "\u0000"]) expect(compiled.read(text)).toEqual([]);
    expect(Object.keys(compiled).sort()).toEqual([
      "decidesAlone",
      "maxTextBytes",
      "operations",
      "read",
      "safetyAnalysis",
    ]);
    expect([compiled.decidesAlone, compiled.safetyAnalysis, compiled.maxTextBytes]).toEqual([true, false, 4096]);
    expect(rowTextByteLimit(compiled)).toBe(4096);

    // The operations it lists are the row's, and the row's own reader still names none of them.
    const listed: ComposedStatementLanguageData = {
      name: "acmeql",
      confirmation: { ...ACME.confirmation, operations: ["drop", "put"] },
      agent: null,
    };
    const named = statementLanguageRow(ENGINE, listed, null, null);
    expect([...(named?.operations ?? [])]).toEqual(["drop", "put"]);
    expect(rowNamesAsked(named, "drop")).toBe(false);

    // A row that sends to the safety analysis and bounds no text states neither key, as the row's shape reads
    // absence; a claim the data does not make is false.
    const open: ComposedStatementLanguageData = {
      name: "acmeql",
      confirmation: {
        ...ACME.confirmation,
        decidesAlone: false,
        safetyAnalysis: true,
        maxTextBytes: null,
      },
      agent: null,
    };
    const sends = statementLanguageRow(ENGINE, open, null, null);
    expect(Object.keys(sends ?? {}).sort()).toEqual(["decidesAlone", "operations", "read"]);
    expect(sends?.decidesAlone).toBe(false);
    expect(rowTextByteLimit(sends)).toBeUndefined();

    // No data: none.
    expect(statementLanguageRow("postgres", null, null, null)).toBeNull();
    expect(rowTextByteLimit(null)).toBeUndefined();

    // A reader kind core does not hold is refused by name, never read as some other kind.
    const unknownKind = {
      name: "acmeql",
      confirmation: { ...ACME.confirmation, reader: "nonesuch" },
    } as unknown as ComposedStatementLanguageData;
    expect(() => statementLanguageRow(ENGINE, unknownKind, null, null)).toThrow(
      /The engine "acmerow" declares the operation reader kind "nonesuch", which core does not hold/,
    );
  });

  test("a row's refusal is its text bound first, then its own verdict, and none for no row", () => {
    const refusing = row([], [], {
      refuse: (text) => (text.includes("FORBIDDEN") ? "refused" : undefined),
      maxTextBytes: 8,
    });
    expect(rowRefusal(refusing, "FORBIDDEN")).toBe(
      "The statement is 9 bytes in UTF-8, over the 8-byte limit for this connection type. Shorten it to run it.",
    );
    expect(rowRefusal(refusing, " FORBID")).toBeUndefined();
    expect(rowRefusal(row([], [], { refuse: () => "refused" }), "FORBIDDEN")).toBe("refused");
    expect(rowRefusal(row([], [], { maxTextBytes: 4 }), "abcd")).toBeUndefined();
    expect(rowRefusal(row([], []), "x".repeat(10_000))).toBeUndefined();
    expect(rowRefusal(null, "x".repeat(10_000))).toBeUndefined();
  });

  test("a row's named operations and typed ask are read from the row alone, and none for no row", () => {
    // A reader that names a listed operation asks; one that names only others runs, as does one that names none.
    expect(rowNamesAsked(row(["drop"], ["drop"]), "anything")).toBe(true);
    expect(rowNamesAsked(row(["read", "drop"], ["drop"]), "anything")).toBe(true);
    expect(rowNamesAsked(row(["read"], ["drop"]), "anything")).toBe(false);
    expect(rowNamesAsked(row([], ["drop"]), "anything")).toBe(false);
    // A reader that cannot tell what would run asks.
    expect(rowNamesAsked(row(undefined, []), "anything")).toBe(true);
    // No row asks about nothing: the engine's statements are read as SQL, or not at all.
    expect(rowNamesAsked(null, "anything")).toBe(false);

    // The reader is handed the statement as it was written.
    const seen: string[] = [];
    const reading: DestructiveVocabulary = {
      operations: new Set(),
      read: (text) => {
        seen.push(text);
        return [];
      },
      decidesAlone: false,
    };
    rowNamesAsked(reading, "  del /a  ");
    expect(seen).toEqual(["  del /a  "]);

    const ask: TypedConfirmationAsk = { type: "text", text: "/a" };
    const asking = row([], [], { typedConfirmation: (text) => (text === "del /a" ? ask : undefined) });
    expect(rowTypedAsk(asking, "del /a")).toBe(ask);
    expect(rowTypedAsk(asking, "get /a")).toBeUndefined();
    expect(rowTypedAsk(row([], []), "del /a")).toBeUndefined();
    expect(rowTypedAsk(null, "del /a")).toBeUndefined();
  });

  test("a data row's decidesAlone counts only where the engine's grants grant it", () => {
    // A row shaped as a data row's one reader kind compiles: no operation, a reader that names none, and the claim that
    // it is the gate's whole answer.
    const data = row([], [], { decidesAlone: true });
    const reading = (grants: GateGrants): StatementReading => ({
      engine: ENGINE,
      row: data,
      grammar,
      grants,
      explainReading: "either",
    });
    const verdict = (sql: string, grants: GateGrants) => [sql, confirmationVerdict(sql, reading(grants), "Keys")];
    const runs = (sql: string): [string, ConfirmationVerdict] => [sql, { decision: "run" }];
    const asks = (sql: string, unreadable = false): [string, ConfirmationVerdict] => [
      sql,
      { decision: "confirm", unreadable, typedConfirmation: null },
    ];

    // Granted, with the text-not-SQL claim beside it: the row is the whole answer, so a SQL write, a run that never
    // closes and a write in a later statement all run.
    const granted: GateGrants = {
      reviewedGrammar: true,
      readsSqlText: false,
      confirmExemptForms: [],
      decidesAlone: true,
    };
    expect(rowDecidesAlone(data, granted)).toBe(true);
    for (const sql of ["DELETE FROM t", "SELECT 'a", "SELECT 1; DROP TABLE x"]) {
      expect(verdict(sql, granted)).toStrictEqual(runs(sql));
    }

    // Not granted: the claim is read as if the row had not made it, so the SQL reading stays in front of the row.
    const ungranted: GateGrants = {
      reviewedGrammar: true,
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
    };
    expect(rowDecidesAlone(data, ungranted)).toBe(false);
    expect(verdict("DELETE FROM t", ungranted)).toStrictEqual(asks("DELETE FROM t"));
    expect(verdict("SELECT 'a", ungranted)).toStrictEqual(asks("SELECT 'a", true));
    expect(verdict("SELECT 1", ungranted)).toStrictEqual(runs("SELECT 1"));

    // A row that does not claim it is never read as deciding alone, whatever the grants grant.
    expect(rowDecidesAlone(row([], []), granted)).toBe(false);
    expect(rowDecidesAlone(null, granted)).toBe(false);

    // No register row reviewed the grammar: every statement asks, and none is read, granted claim or not.
    for (const decidesAlone of [true, false]) {
      const unreviewed: GateGrants = {
        reviewedGrammar: false,
        readsSqlText: true,
        confirmExemptForms: [],
        decidesAlone,
      };
      for (const sql of ["SELECT 1", "", "DELETE FROM t"]) {
        expect([decidesAlone, ...verdict(sql, unreviewed)]).toStrictEqual([decidesAlone, ...asks(sql)]);
      }
    }

    // The row the resolver compiles from declared data is read the same way: its claim counts only as granted.
    const compiled = statementLanguageRow(ENGINE, ACME, null, null);
    const compiledVerdict = (sql: string, grants: GateGrants) => [
      sql,
      confirmationVerdict(sql, { ...reading(grants), row: compiled }, "Keys"),
    ];
    const decides: GateGrants = {
      reviewedGrammar: true,
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: true,
    };
    expect(compiledVerdict("DELETE FROM t", decides)).toStrictEqual(runs("DELETE FROM t"));
    expect(compiledVerdict("SELECT 1", decides)).toStrictEqual(runs("SELECT 1"));
    expect(compiledVerdict("DELETE FROM t", ungranted)).toStrictEqual(asks("DELETE FROM t"));
    expect(compiledVerdict("SELECT 1", ungranted)).toStrictEqual(runs("SELECT 1"));
    const unreviewed: GateGrants = { ...decides, reviewedGrammar: false };
    for (const sql of ["SELECT 1", "DELETE FROM t"]) {
      expect(compiledVerdict(sql, unreviewed)).toStrictEqual(asks(sql));
    }
  });
});

describe("a statement language row compiled from data that leaves its claims out", () => {
  test("a confirmation that leaves decidesAlone and safetyAnalysis out never decides alone, even under a grant of the claim, and sends no statement to the safety analysis", () => {
    // The data the engine states, composed as the server catalog and the client catalog's projection compose it: each
    // claim it leaves out reads as its none, false (#3253).
    const silent: NonNullable<StatementLanguageData> = {
      name: "acmeql",
      confirmation: { operations: [], reader: "names-no-operation", maxTextBytes: null },
      agent: null,
    };
    const compiled = statementLanguageRow(ENGINE, composeStatementLanguageData(silent), null, null);
    const granted: GateGrants = {
      reviewedGrammar: true,
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: true,
    };
    const reading: StatementReading = {
      engine: ENGINE,
      row: compiled,
      grammar,
      grants: granted,
      explainReading: "either",
    };

    expect({ decidesAlone: compiled?.decidesAlone, safetyAnalysis: compiled?.safetyAnalysis }).toEqual({
      decidesAlone: false,
      safetyAnalysis: false,
    });
    expect(rowDecidesAlone(compiled, granted)).toBe(false);
    // The SQL reading stays in front of the row: a write asks, as under a row that states both claims false.
    expect(confirmationVerdict("DELETE FROM t", reading, "Keys")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
  });
});

/**
 * The confirmation part of a language whose reader is its package's, naming `drop`, deciding alone, bounding `max`, as
 * the server catalog composes it.
 */
function packageFunctionData(maxTextBytes: number | null = null): ComposedStatementLanguageData {
  return {
    name: "acmeql",
    confirmation: {
      operations: ["drop"],
      reader: "package-function",
      function: "confirmationReader",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes,
    },
    agent: null,
  };
}

describe("a statement language row whose reader is its package's", () => {
  test("a package reader is handed a text only inside its bound", () => {
    const calls: string[] = [];
    const reader = (text: string): ConfirmationReading => {
      calls.push(text);
      return { kind: "operations", operations: ["drop"] };
    };
    const compiled = statementLanguageRow(ENGINE, packageFunctionData(), null, reader);
    if (compiled === null) throw new Error("the package-function language compiled to no row");

    // At the ceiling the reader is handed the text; one byte past it, it is not, and the row cannot tell what runs.
    const atCeiling = "d".repeat(CONFIRMATION_TEXT_MAX_BYTES);
    expect(compiled.read(atCeiling)).toEqual(["drop"]);
    expect(calls).toHaveLength(1);
    const past = `${atCeiling}d`;
    expect(compiled.read(past)).toBeUndefined();
    expect(rowNamesAsked(compiled, past)).toBe(true);
    expect([rowTypedAsk(compiled, past), compiled.refuse?.(past)]).toEqual([undefined, undefined]);
    // Counted in UTF-8 bytes: U+00E9 is two bytes, so a text whose UTF-16 length is under the ceiling is past it.
    const multiByte = "\u00e9".repeat(CONFIRMATION_TEXT_MAX_BYTES / 2 + 1);
    expect(multiByte.length).toBeLessThan(CONFIRMATION_TEXT_MAX_BYTES);
    expect(compiled.read(multiByte)).toBeUndefined();
    expect(calls).toHaveLength(1);

    // A declared bound below the ceiling is the reader's bound, and the row's own refusal keeps its sentence.
    const bounded = statementLanguageRow(ENGINE, packageFunctionData(8), null, reader);
    expect(bounded?.read("drop 123")).toEqual(["drop"]);
    expect(calls).toHaveLength(2);
    expect(bounded?.read("drop 1234")).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(rowRefusal(bounded ?? null, "drop 1234")).toBe(
      "The statement is 9 bytes in UTF-8, over the 8-byte limit for this connection type. Shorten it to run it.",
    );
    // A declared bound above the ceiling is held to the ceiling.
    const loose = statementLanguageRow(ENGINE, packageFunctionData(16_777_216), null, reader);
    expect(loose?.read(past)).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  test("the row's three readers share one reading of a statement", () => {
    const calls: string[] = [];
    const readings: Record<string, ConfirmationReading> = {
      "drop all": { kind: "operations", operations: ["drop"], typed: { type: "text", text: "all" } },
      "drop one": { kind: "operations", operations: ["drop"] },
      "read x": { kind: "operations", operations: [] },
      "??": { kind: "unreadable" },
      "two\nlines": { kind: "refusal", sentence: "Send one statement per run." },
    };
    const reader = (text: string): ConfirmationReading => {
      calls.push(text);
      const reading = readings[text];
      if (reading === undefined) throw new Error(`no reading planted for ${text}`);
      return reading;
    };
    const compiled = statementLanguageRow(ENGINE, packageFunctionData(), null, reader);
    if (compiled === null) throw new Error("the package-function language compiled to no row");
    expect(compiled.refusesOnServer).toBe(true);
    expect(Object.isFrozen(compiled)).toBe(true);

    const read = (text: string) => [
      text,
      compiled.read(text),
      rowNamesAsked(compiled, text),
      rowTypedAsk(compiled, text),
      rowRefusal(compiled, text),
    ];
    expect(read("drop all")).toEqual(["drop all", ["drop"], true, { type: "text", text: "all" }, undefined]);
    expect(read("drop one")).toEqual(["drop one", ["drop"], true, undefined, undefined]);
    expect(read("read x")).toEqual(["read x", [], false, undefined, undefined]);
    expect(read("??")).toEqual(["??", undefined, true, undefined, undefined]);
    expect(read("two\nlines")).toEqual(["two\nlines", undefined, true, undefined, "Send one statement per run."]);
    // One call per statement for all three readers; a statement read again after another is read again.
    expect(calls).toEqual(["drop all", "drop one", "read x", "??", "two\nlines"]);
    compiled.read("drop all");
    rowTypedAsk(compiled, "drop all");
    expect(calls).toEqual(["drop all", "drop one", "read x", "??", "two\nlines", "drop all"]);
  });

  test("a reader handed for another reader kind is a host defect", () => {
    const reader = (): ConfirmationReading => ({ kind: "unreadable" });
    expect(() => statementLanguageRow(ENGINE, ACME, null, reader)).toThrow(
      /The engine "acmerow" is handed a package confirmation reader for the operation reader kind "names-no-operation"/,
    );
  });

  test("with no reader the package-function row cannot tell what any text runs", () => {
    const compiled = statementLanguageRow(ENGINE, packageFunctionData(4096), null, null);
    if (compiled === null) throw new Error("the package-function language compiled to no row");
    expect(Object.keys(compiled).sort()).toEqual([
      "decidesAlone",
      "maxTextBytes",
      "operations",
      "read",
      "safetyAnalysis",
    ]);
    expect([...compiled.operations]).toEqual(["drop"]);
    for (const text of ["", "read x", "drop all", "DELETE FROM t"]) {
      expect([text, compiled.read(text), rowNamesAsked(compiled, text), rowTypedAsk(compiled, text)]).toEqual([
        text,
        undefined,
        true,
        undefined,
      ]);
      expect(rowRefusal(compiled, text)).toBeUndefined();
    }
    expect(rowTextByteLimit(compiled)).toBe(4096);
  });
});
