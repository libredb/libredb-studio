/**
 * The grant register's legacy rows (packages/grant-register/src/register.json): one legacy row for every engine the
 * legacy adapter serves, each row's own words equal to the legacy adapter's offer, and the register's forms equal to
 * Studio's.
 *
 * The rows were written once from Studio's hand-written records and are hand-reviewed data from then on, never a
 * projection of a declaration. Every record has left core, so the register is the only copy of every grant member, the
 * redaction and the confirmation gate's claims included, and its review notes are the register's own. Each row's
 * confirmation claims are compared here with the ones its engine's shipped rows make, its declaration and its
 * statement vocabulary row, each with its review note, and each row's reviewed grammar digest with the SHA-256 of its
 * declaration's grammar, and each row's reviewed language data digest with the digest of its declaration's statement
 * language data, null for null, so a changed legacy grammar, changed language data or a new loosening claim fails here
 * until its row is reviewed again. It lives in core, not in the package's tests, because a package imports nothing of
 * Studio's.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { LEGACY_KEY, type RegisterRow, readGrantRegister } from "@libredb/grant-register";
import registerSchema from "@libredb/grant-register/register.schema.json";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import manifestSchema from "@libredb/provider-sdk/manifest.schema.json";
import {
  AGENT_READING_NAMES,
  HOST_PATH_FIELD_NAME_FORM,
  SQL_NAME_QUOTES,
  STATEMENT_LANGUAGE_NAME_FORM,
} from "@/lib/db/claim-grants";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { type DigestedEngine, engineLanguageSha256 } from "@/lib/db/language-digest";
import {
  DIGEST_FORM,
  ENGINE_ID_FORM,
  PACKAGE_NAME_FORM,
  PACKAGE_VERSION_FORM,
} from "@/lib/provider-host/providers-lock-format";
import { LEGACY_ENGINE_IDS, LEGACY_SOURCE_NAME } from "@/lib/provider-host/legacy-adapter/identity";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { namingPattern } from "../../../scripts/isolation-ratchet";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds, shippedEngines } from "../../helpers/shipped-engines";

const ROOT = path.resolve(import.meta.dir, "../../..");
const REGISTER_PACKAGE = "packages/grant-register";

/** Every legacy row, in the legacy adapter's order, refusing by name an engine the register holds no row for. */
function legacyRows(): RegisterRow[] {
  const register = readGrantRegister(LEGACY_ENGINE_IDS);
  return LEGACY_ENGINE_IDS.map((engine) => {
    const row = register.rowFor({ legacy: LEGACY_KEY, engine });
    if (row === null) throw new Error(`the grant register holds no legacy row for ${engine}`);
    return row;
  });
}

describe("the legacy rows", () => {
  test("the committed register holds legacy rows only", () => {
    // A package engine's grant is its manifest's or its lock entry's (M-84), never in Studio's register.
    expect(readGrantRegister(LEGACY_ENGINE_IDS).packageRows()).toEqual([]);
  });

  test("every engine the legacy adapter serves has a legacy row, and its record grants its row's own words", () => {
    const rows = legacyRows();

    expect(rows.map((row) => row.engine)).toEqual([...LEGACY_ENGINE_IDS]);
    for (const row of rows) {
      expect({ engine: row.engine, ownWords: LEGACY_ENGINES.get(row.engine)?.grants.ownWords }).toEqual({
        engine: row.engine,
        ownWords: row.grants.ownWords,
      });
      // Every legacy engine's words reach the client through core's scrub, as they did before the register held them.
      expect({ engine: row.engine, ownWords: row.grants.ownWords }).toEqual({
        engine: row.engine,
        ownWords: "scrubbed",
      });
    }
  });
});

/** The SQL text members of `engine`'s declaration (src/lib/db/engine-declarations/<engine>.json). */
function declaredSqlText(engine: string): {
  readsSqlText: boolean;
  grammar: { confirmExemptForms?: string[][] } & Record<string, unknown>;
} {
  const declaration = JSON.parse(
    readFileSync(path.join(ROOT, "src/lib/db/engine-declarations", `${engine}.json`), "utf8"),
  ) as { sqlText: ReturnType<typeof declaredSqlText> };
  return declaration.sqlText;
}

/** Legacy engine `engine`'s committed declaration, read for its statement language data and its console. */
function digestedDeclaration(engine: string): DigestedEngine {
  return JSON.parse(
    readFileSync(path.join(ROOT, "src/lib/db/engine-declarations", `${engine}.json`), "utf8"),
  ) as DigestedEngine;
}

/** The statement language data legacy engine `engine`'s committed declaration states, or null. */
function declaredLanguageData(engine: string): NonNullable<StatementLanguageData> | null {
  return digestedDeclaration(engine).statementLanguageData;
}

/** Whether `note` is one sentence: a capital first, one full stop, at the end. */
const oneSentence = (note: string | undefined): boolean =>
  note !== undefined && /^[A-Z][^\n]*\.$/.test(note) && note.split(/\.\s/).length === 1;

/**
 * What is wrong with `row`'s confirmation claims: each must be the one its engine's shipped rows make, text-not-SQL
 * exactly where its declaration states `readsSqlText: false`, its declaration's exempt forms, and decides-alone exactly
 * where its statement language row decides alone, the row compiled from its declared data or its code row; and each claim it makes carries a one-sentence review note, which
 * a member it does not claim lacks.
 */
function confirmationClaimProblems(row: RegisterRow): string[] {
  const { engine, grants, reasons = {} } = row;
  const declared = declaredSqlText(engine);
  const vocabulary = LEGACY_ENGINES.get(engine)?.statementLanguageRow ?? null;
  const claims = [
    ["readsSqlText", !grants.readsSqlText, !declared.readsSqlText],
    ["decidesAlone", grants.decidesAlone, vocabulary?.decidesAlone === true],
    [
      "confirmExemptForms",
      grants.confirmExemptForms.length > 0,
      JSON.stringify(grants.confirmExemptForms) === JSON.stringify(declared.grammar.confirmExemptForms ?? []),
    ],
  ] as const;
  const problems: string[] = [];
  for (const [member, claimed, made] of claims) {
    const note = reasons[member];
    if (member === "confirmExemptForms" ? !made : claimed !== made) {
      problems.push(`${engine}: ${member} is not the claim its shipped rows make`);
    }
    if (claimed ? !oneSentence(note) : note !== undefined) {
      problems.push(`${engine}: ${member} ${claimed ? "has no one-sentence review note" : "has a note but no claim"}`);
    }
  }
  return problems;
}

describe("the legacy rows' SQL text members", () => {
  test("each legacy row's confirmation claims are the ones its engine's shipped rows make: text-not-SQL exactly where its declaration states readsSqlText false, its declaration's exempt forms, and decides-alone exactly where its statement vocabulary row decides alone, each with a one-sentence review note", () => {
    const rows = legacyRows();

    expect(rows.flatMap(confirmationClaimProblems)).toEqual([]);
    // Vacuity over every shipped engine's grants: some read no SQL text and some do, and some rows decide alone and
    // some do not. No legacy row exempts a form since Snowflake's move (backlog PP392).
    const granted = shippedEngines().map(({ grants }) => grants);
    for (const claims of [granted.map((g) => !g.readsSqlText), granted.map((g) => g.decidesAlone)]) {
      expect(claims.filter(Boolean).length).toBeGreaterThan(0);
      expect(claims.filter(Boolean).length).toBeLessThan(granted.length);
    }
    // Vacuity: a planted row whose exempt form its declaration does not state, or whose claim no shipped row makes,
    // fails by name. No legacy row makes a claim that needs a review note since Snowflake's move, so the unnoted plant
    // has no subject (backlog PP392).
    const postgres = rows.find((row) => row.engine === "postgres") as RegisterRow;
    const undeclared = {
      ...postgres,
      grants: { ...postgres.grants, confirmExemptForms: [["ALTER", "SESSION", "SET"]] },
    };
    expect(confirmationClaimProblems(undeclared)).toEqual([
      "postgres: confirmExemptForms is not the claim its shipped rows make",
      "postgres: confirmExemptForms has no one-sentence review note",
    ]);
    const unmade = { ...postgres, grants: { ...postgres.grants, decidesAlone: true } };
    expect(confirmationClaimProblems(unmade)).toEqual([
      "postgres: decidesAlone is not the claim its shipped rows make",
      "postgres: decidesAlone has no one-sentence review note",
    ]);
  });

  test("each legacy row's redaction carries a review note where it keeps a name quote or reads a command, and its grammar digest is the SHA-256 of its declaration's grammar", () => {
    const rows = legacyRows();

    for (const row of rows) {
      const { engine, grants, reasons = {} } = row;
      const declaration = { sqlText: declaredSqlText(engine) };
      // A redaction keeping a name quote or reading a command carries the record's comment as its review note.
      const kept =
        grants.redaction.kind === "command" || (grants.redaction.kind === "sql" && grants.redaction.nameQuote !== null);
      expect({ engine, noted: reasons.redaction !== undefined }).toEqual({ engine, noted: kept });
      expect({ engine, grammarSha256: grants.grammarSha256 }).toEqual({
        engine,
        grammarSha256: grammarSha256(declaration.sqlText.grammar),
      });
    }
    // Vacuity: the shipped engines' grants hold every kind of redaction, so the review note check reads both of its
    // answers.
    const kinds = shippedEngines().map(({ grants }) => grants.redaction.kind);
    for (const kind of ["sql", "command", "none"])
      expect(kinds.filter((each) => each === kind).length).toBeGreaterThan(0);
  });

  test("every legacy row's language digest equals the digest of its declaration's statement language data, null for null", () => {
    const rows = legacyRows();

    for (const { engine, grants } of rows) {
      expect({ engine, languageSha256: grants.languageSha256 }).toEqual({
        engine,
        languageSha256: engineLanguageSha256(digestedDeclaration(engine)),
      });
    }
    // Vacuity: the walk read every engine the legacy adapter serves.
    expect(rows).toHaveLength(LEGACY_ENGINE_IDS.length);
    expect(rows).toHaveLength(legacyEngineIds().length);
  });

  test("a legacy row whose declaration states statement language data grants that language with a review note on its digest, and every other row states neither", () => {
    const rows = legacyRows();
    const stating = rows.filter(({ engine }) => declaredLanguageData(engine) !== null);

    // The engines whose declaration or manifest states statement language data, over every shipped engine: the legacy
    // rows stating it are exactly the union's legacy part, and the loop holds the rule for each row.
    const shippedStating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
    expect(shippedStating.length).toBeGreaterThan(0);
    expect(stating.map(({ engine }) => engine)).toEqual(
      shippedStating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
    );
    for (const { engine, grants, reasons } of rows) {
      const data = declaredLanguageData(engine);
      expect({ engine, noted: reasons?.languageSha256 !== undefined }).toEqual({ engine, noted: data !== null });
      if (data !== null) {
        expect({ engine, statementLanguage: grants.statementLanguage }).toEqual({
          engine,
          statementLanguage: data.name,
        });
        expect({ engine, note: (reasons?.languageSha256 ?? "").length > 0 }).toEqual({ engine, note: true });
      }
    }
  });
});

/**
 * What is wrong with `row`'s review of the agent overlay's command-shaped catalog read: a row granting it carries a
 * one-sentence review note, and a row not granting it carries none.
 */
function catalogReadCommandProblems(row: RegisterRow): string[] {
  const { engine, grants, reasons = {} } = row;
  const note = reasons.catalogReadCommandShaped;
  if (grants.catalogReadCommandShaped) {
    return oneSentence(note) ? [] : [`${engine}: catalogReadCommandShaped has no one-sentence review note`];
  }
  return note === undefined ? [] : [`${engine}: catalogReadCommandShaped has a note but no grant`];
}

describe("the legacy rows' agent overlay claim", () => {
  test("a legacy row grants the command-shaped catalog read only with a review note", () => {
    const rows = legacyRows();

    expect(rows.flatMap(catalogReadCommandProblems)).toEqual([]);
    // No legacy row grants it since Elasticsearch and OpenSearch, the two that did, moved into their provider package,
    // whose manifest requests it and whose register row reviews it.
    expect(rows.filter((row) => row.grants.catalogReadCommandShaped).map((row) => row.engine)).toEqual([]);
    // Vacuity: a planted row granting the claim with no note, and one with a note but no grant, fail by name, each
    // crafted from the first legacy row.
    const [first] = rows;
    const granted = { ...first, grants: { ...first.grants, catalogReadCommandShaped: true }, reasons: {} };
    expect(catalogReadCommandProblems(granted)).toEqual([
      `${first.engine}: catalogReadCommandShaped has no one-sentence review note`,
    ]);
    const noted = { ...first, reasons: { ...first.reasons, catalogReadCommandShaped: "Reviewed: planted." } };
    expect(catalogReadCommandProblems(noted)).toEqual([
      `${first.engine}: catalogReadCommandShaped has a note but no grant`,
    ]);
  });
});

describe("the legacy rows' connection field classes", () => {
  test("the rows of the engines that declare a field grant their declared fields their class", () => {
    const rows = legacyRows();
    const granting = rows.filter((row) => row.grants.connectionFieldClasses.length > 0);
    // The class each grants is the one the base stored the field at, so every stored record keeps its envelope digest;
    // each engine's census states the fields its declaration declares for itself and their classes, in declaration
    // order. RabbitMQ's AMQP port and Oxia's data servers are their packages' grants now.
    const stated = rows
      .map((row) => row.engine)
      .filter((engine) => censusOf(engine).declaredFields.length > 0)
      .map((engine) => [
        engine,
        censusOf(engine).declaredFields.map(({ field, class: fieldClass }) => ({ field, class: fieldClass })),
      ]);
    expect<unknown>(granting.map((row) => [row.engine, row.grants.connectionFieldClasses])).toEqual(stated);
    // Each with a one-sentence review note, and each field one its engine's declaration declares for itself at that
    // class, which the record then grants.
    for (const row of granting) {
      expect([row.engine, oneSentence(row.reasons?.connectionFieldClasses)]).toEqual([row.engine, true]);
      const record = LEGACY_ENGINES.get(row.engine) as NonNullable<ReturnType<typeof LEGACY_ENGINES.get>>;
      expect([row.engine, record.grants.connectionFieldClasses]).toEqual([
        row.engine,
        row.grants.connectionFieldClasses,
      ]);
    }
  });
});

describe("the register's forms", () => {
  const defs = registerSchema.$defs;

  test("the register's legacy key is the legacy adapter's source name, and its key patterns are the lock's", () => {
    expect(LEGACY_KEY).toBe(LEGACY_SOURCE_NAME);
    expect(defs.row.properties.legacy.const).toBe(LEGACY_SOURCE_NAME);
    const forms = [
      [defs.packageKey.properties.name, PACKAGE_NAME_FORM],
      [defs.packageKey.properties.version, PACKAGE_VERSION_FORM],
      [defs.packageKey.properties.digest, DIGEST_FORM],
      [defs.row.properties.engine, ENGINE_ID_FORM],
    ] as const;
    for (const [property, form] of forms) {
      expect({ pattern: property.pattern, maxLength: property.maxLength }).toEqual({
        pattern: form.pattern.source,
        maxLength: form.maxLength,
      });
    }
  });

  test("the register's vocabularies are the grant reader's", () => {
    // A language the register grants is null or a name of the form the grant reader and the SDK read a request in.
    const language = defs.grants.properties.statementLanguage as { type: unknown; pattern: string };
    expect(language.type).toEqual(["string", "null"]);
    expect(language.pattern).toBe(STATEMENT_LANGUAGE_NAME_FORM.source);
    expect(language.pattern).toBe(manifestSchema.$defs.statementLanguage.pattern);
    // A host path field is a name of the form the SDK declares a field in: the field the engine declares for itself.
    expect(defs.grants.properties.hostPathFields.items.pattern).toBe(HOST_PATH_FIELD_NAME_FORM.source);
    expect(defs.grants.properties.hostPathFields.items.pattern).toBe(manifestSchema.$defs.declaredFieldName.pattern);
    expect(defs.grants.properties.agentReadings.items.enum).toEqual([...AGENT_READING_NAMES]);
    const redactions = defs.grants.properties.redaction.enum;
    expect(redactions.flatMap((redaction) => (redaction.kind === "sql" ? [redaction.nameQuote] : []))).toEqual([
      ...SQL_NAME_QUOTES,
    ]);
    // A form's word is the SDK's SQL keyword, so a declared exempt form and a row's are written alike.
    expect(defs.keyword.pattern).toBe(manifestSchema.$defs.sqlKeyword.pattern);
  });

  test("the register package names an engine only on a legacy row's engine line or in a row's review note", () => {
    const declared = readdirSync(path.join(ROOT, "src/lib/db/engine-declarations"))
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -".json".length));
    const pattern = namingPattern(declared);
    const directory = path.join(ROOT, REGISTER_PACKAGE);
    const files = readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
      .filter((file) => !file.startsWith("tests/"))
      .sort();
    const naming: string[] = [];
    for (const file of files) {
      for (const line of readFileSync(path.join(directory, file), "utf8").split("\n")) {
        pattern.lastIndex = 0;
        if (pattern.test(line)) naming.push(`${file}: ${line.trim()}`);
      }
    }

    // A review note is the register's own, so it may name another engine; no grant value, schema line or reader line
    // does.
    const notes = new Set(
      legacyRows().flatMap((row) =>
        Object.entries(row.reasons ?? {}).flatMap(([member, note]) => {
          const line = `src/register.json: ${JSON.stringify(member)}: ${JSON.stringify(note)}`;
          return [line, `${line},`];
        }),
      ),
    );

    expect(naming.filter((line) => !notes.has(line))).toEqual(
      LEGACY_ENGINE_IDS.map((engine) => `src/register.json: "engine": "${engine}",`),
    );
  });
});
