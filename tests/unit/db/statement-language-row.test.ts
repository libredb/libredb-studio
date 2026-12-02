import { describe, expect, test } from "bun:test";
import { CONFIRMATION_TEXT_MAX_BYTES, type ConfirmationReading } from "@libredb/provider-sdk/calls";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LEGACY_KEY, readGrantRegister } from "@libredb/grant-register";
import { grantEngineClaims, legacyEngineGrants } from "@/lib/db/claim-grants";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { codeStatementLanguageRow } from "@/lib/db/destructive-commands";
import { BUNDLED_CLAIM_REQUESTS } from "@/lib/db/engine-catalog/claims.generated";
import { BUNDLED_SQL_TEXT } from "@/lib/db/engine-catalog/sql-text.generated";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { SEED_ONLY_FIELDS } from "@/lib/db/connection-fields";
import { languageDataSha256 } from "@/lib/db/language-digest";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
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
import type { DatabaseType } from "@/lib/types";
import { type ConfirmationVerdict, confirmationVerdict } from "@/lib/editor/statement-analysis";
import { readingOfRecord, type StatementReading } from "@/lib/sql/dangerous-query";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import type { GrammarFacts, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { ACME_LANGUAGE_DATA, admittedManifest } from "../../helpers/package-catalog";
import { READER_ENROLLMENTS } from "../../helpers/declared-language-census";
import { shippedEngines } from "../../helpers/shipped-engines";

/** The engine whose reading the gate is handed, by its id: no engine Studio ships, so no type is ever read for it. */
const ENGINE = "acmerow";

/** The grammar the minimal manifest declares, composed as the server catalog composes a package engine's. */
const grammar = grammarFromFacts(
  (admittedManifest(ENGINE).engines[0] as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar,
);

/** A row whose reader answers `names` for every text, asking about `asked`, with `fields` beside them. */
function row(
  names: readonly string[] | undefined,
  asked: readonly string[],
  fields: Partial<DestructiveVocabulary> = {},
): DestructiveVocabulary {
  return { operations: new Set(asked), read: () => names, decidesAlone: false, ...fields };
}

describe("a statement language row's readers", () => {
  test("an engine's statement language row is its declared data where it declares some, Studio's code row for a legacy engine otherwise, and none for SQL", () => {
    // Declared data compiles to a frozen row of core's reader kind: its operations, a reader that names none for any
    // text, its claim that it is the gate's whole answer, and the bound and the safety analysis it states.
    const compiled = statementLanguageRow(ENGINE, ACME_LANGUAGE_DATA, null, null, null);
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
    const listed: NonNullable<StatementLanguageData> = {
      name: "acmeql",
      confirmation: { ...ACME_LANGUAGE_DATA.confirmation, operations: ["drop", "put"] },
      agent: null,
    };
    const named = statementLanguageRow(ENGINE, listed, null, null, null);
    expect([...(named?.operations ?? [])]).toEqual(["drop", "put"]);
    expect(rowNamesAsked(named, "drop")).toBe(false);

    // A row that sends to the safety analysis and bounds no text states neither key, as the row's shape reads
    // absence; a claim the data does not make is false.
    const open: NonNullable<StatementLanguageData> = {
      name: "acmeql",
      confirmation: {
        ...ACME_LANGUAGE_DATA.confirmation,
        decidesAlone: false,
        safetyAnalysis: true,
        maxTextBytes: null,
      },
      agent: null,
    };
    const sends = statementLanguageRow(ENGINE, open, null, null, null);
    expect(Object.keys(sends ?? {}).sort()).toEqual(["decidesAlone", "operations", "read"]);
    expect(sends?.decidesAlone).toBe(false);
    expect(rowTextByteLimit(sends)).toBeUndefined();

    // No data: Studio's code row of a legacy engine, by identity, and none where the engine's statements are SQL.
    // The example is the first shipped type-id Studio holds a code row for, read at run time.
    const coded = SHIPPED_DATABASE_TYPES.find((type) => codeStatementLanguageRow(type) !== null);
    if (coded === undefined) throw new Error("Studio holds a code row for no shipped type-id");
    const code = codeStatementLanguageRow(coded);
    expect(code).not.toBeNull();
    expect(statementLanguageRow(coded, null, null, code, null)).toBe(code);
    expect(statementLanguageRow("postgres", null, null, null, null)).toBeNull();
    expect(rowTextByteLimit(null)).toBeUndefined();

    // Data beside a code row is a host defect: Studio holds a code row only for an engine that declares none.
    expect(() => statementLanguageRow(coded, ACME_LANGUAGE_DATA, null, code, null)).toThrow(
      `The engine "${coded}" declares its statement language as data and Studio also holds a code row for it`,
    );
    // A reader kind core does not hold is refused by name, never read as some other kind.
    const unknownKind = {
      name: "acmeql",
      confirmation: { ...ACME_LANGUAGE_DATA.confirmation, reader: "nonesuch" },
    } as unknown as NonNullable<StatementLanguageData>;
    expect(() => statementLanguageRow(ENGINE, unknownKind, null, null, null)).toThrow(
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
    // A row shaped as M-86's one reader kind compiles: no operation, a reader that names none, and the claim that it
    // is the gate's whole answer.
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
    const compiled = statementLanguageRow(ENGINE, ACME_LANGUAGE_DATA, null, null, null);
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

  test("a legacy engine's statement language row is its declared data, granted under its register row's language digest", () => {
    const declaredData = (type: DatabaseType) =>
      JSON.parse(
        readFileSync(path.resolve(import.meta.dir, `../../../src/lib/db/engine-declarations/${type}.json`), "utf8"),
      ).statementLanguageData as StatementLanguageData;
    const stating = SHIPPED_DATABASE_TYPES.filter((type) => declaredData(type) !== null);
    // The engines whose declaration or manifest states statement language data, over every shipped engine: the legacy
    // declarations read here state exactly the union's legacy part, and the loop holds the rule for each of them.
    const shippedStating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(shippedStating.length).toBeGreaterThan(0);
    expect<readonly string[]>(stating).toEqual(
      shippedStating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
    );

    let ran = 0;
    for (const type of stating) {
      const declared = declaredData(type) as NonNullable<StatementLanguageData>;
      // Studio holds no code row for the engine: its legacy record's row is compiled from its declaration's data, once,
      // when the record is composed, and frozen.
      expect(codeStatementLanguageRow(type)).toBeNull();
      const record = LEGACY_ENGINES.get(type);
      if (record === undefined) throw new Error(`the legacy adapter serves no ${type}`);
      const compiled = record.statementLanguageRow;
      if (compiled === null) throw new Error(`${type} has no statement language row`);
      expect(LEGACY_ENGINES.get(type)?.statementLanguageRow).toBe(compiled);
      expect(Object.isFrozen(compiled)).toBe(true);
      // The row holds its operations, its reader and its claim, and a bound or a safety analysis opt-out only where the
      // data states one: never a typed confirmation and no refusal, which only the console-route reader and a package's
      // own reader state, and no legacy declaration names either.
      expect([type, Object.keys(compiled).sort()]).toEqual([
        type,
        [
          "decidesAlone",
          ...(declared.confirmation.maxTextBytes === null ? [] : ["maxTextBytes"]),
          "operations",
          "read",
          ...(declared.confirmation.safetyAnalysis ? [] : ["safetyAnalysis"]),
        ],
      ]);
      expect([...compiled.operations]).toEqual([...declared.confirmation.operations]);
      expect(compiled.decidesAlone).toBe(declared.confirmation.decidesAlone);
      expect(rowTextByteLimit(compiled)).toBe(declared.confirmation.maxTextBytes ?? undefined);
      expect(JSON.stringify(statementLanguageRow(type, declared, null, null, null))).toBe(JSON.stringify(compiled));

      // Its register row reviewed the digest of exactly this data, so the claims count: the text is not SQL, agent
      // mode sends the language, and the row is the gate's whole answer where the data says it decides alone.
      const grants = legacyEngineGrants(type);
      expect([grants.readsSqlText, grants.statementLanguage]).toEqual([false, declared.name]);
      expect(rowDecidesAlone(compiled, grants)).toBe(declared.confirmation.decidesAlone);
      // A read names no operation, and runs where the row decides alone. The reads are chosen by the language's own
      // census corpus, each a request its provider's reader admits, never by what the row's reader answers.
      const enrollment = READER_ENROLLMENTS.get(declared.name);
      if (declared.agent !== null && enrollment === undefined) {
        throw new Error(`the language ${declared.name} states an agent part and no census enrollment`);
      }
      const reads = enrollment === undefined ? [] : enrollment.corpus.filter((text) => enrollment.reader(text).ok);
      for (const text of reads) {
        expect([type, text, compiled.read(text)]).toEqual([type, text, []]);
        if (!declared.confirmation.decidesAlone) continue;
        expect([type, text, confirmationVerdict(text, readingOfRecord(record), "Keys")]).toStrictEqual([
          type,
          text,
          { decision: "run" },
        ]);
        ran += 1;
      }

      // The same data a byte changed is not what the row reviewed: no statement language, no decides-alone and no
      // text-not-SQL, the restrictive values, so the gate reads every statement as SQL in front of the row, a write or
      // a run it cannot read asking, and agent mode sends the engine no statement language.
      const row = readGrantRegister(LEGACY_ENGINE_IDS).rowFor({ legacy: LEGACY_KEY, engine: type });
      if (row === null) throw new Error(`the grant register holds no legacy ${type} row`);
      const sqlText = {
        readsSqlText: BUNDLED_SQL_TEXT[type].readsSqlText,
        confirmExemptForms: BUNDLED_SQL_TEXT[type].grammar.confirmExemptForms,
        redaction: row.grants.redaction,
        grammarSha256: row.grants.grammarSha256,
      };
      const grantFor = (data: NonNullable<StatementLanguageData>) =>
        grantEngineClaims(
          type,
          BUNDLED_CLAIM_REQUESTS[type],
          sqlText,
          { languageSha256: languageDataSha256(data) },
          { declaredFields: [] },
          row,
          SEED_ONLY_FIELDS,
          { stated: false, shipped: true },
        );
      // Vacuity: the committed data grants exactly the legacy record's grants.
      expect(grantFor(declared)).toEqual(grants);
      const last = declared.name.at(-1) === "a" ? "b" : "a";
      const changed = { ...declared, name: `${declared.name.slice(0, -1)}${last}` };
      expect(languageDataSha256(changed)).not.toBe(languageDataSha256(declared));
      const planted = grantFor(changed);
      expect([planted.decidesAlone, planted.readsSqlText, planted.statementLanguage]).toEqual([false, true, null]);
      expect(rowDecidesAlone(compiled, planted)).toBe(false);
      for (const text of ["DELETE FROM t", "SELECT 'a"]) {
        const verdict = confirmationVerdict(text, { ...readingOfRecord(record), grants: planted }, "Keys");
        expect([type, text, verdict.decision]).toEqual([type, text, "confirm"]);
      }
    }
    // Vacuity: some row decided alone on a read of its language, so the run half reads a verdict, wherever a row exists.
    expect(ran > 0).toBe(stating.length > 0);
  });
});

/** The confirmation part of a language whose reader is its package's, naming `drop`, deciding alone, bounding `max`. */
function packageFunctionData(maxTextBytes: number | null = null): NonNullable<StatementLanguageData> {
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
    const compiled = statementLanguageRow(ENGINE, packageFunctionData(), null, null, reader);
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
    const bounded = statementLanguageRow(ENGINE, packageFunctionData(8), null, null, reader);
    expect(bounded?.read("drop 123")).toEqual(["drop"]);
    expect(calls).toHaveLength(2);
    expect(bounded?.read("drop 1234")).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(rowRefusal(bounded ?? null, "drop 1234")).toBe(
      "The statement is 9 bytes in UTF-8, over the 8-byte limit for this connection type. Shorten it to run it.",
    );
    // A declared bound above the ceiling is held to the ceiling.
    const loose = statementLanguageRow(ENGINE, packageFunctionData(16_777_216), null, null, reader);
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
    const compiled = statementLanguageRow(ENGINE, packageFunctionData(), null, null, reader);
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
    expect(() => statementLanguageRow(ENGINE, ACME_LANGUAGE_DATA, null, null, reader)).toThrow(
      /The engine "acmerow" is handed a package confirmation reader for the operation reader kind "names-no-operation"/,
    );
  });

  test("with no reader the package-function row cannot tell what any text runs", () => {
    const compiled = statementLanguageRow(ENGINE, packageFunctionData(4096), null, null, null);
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
