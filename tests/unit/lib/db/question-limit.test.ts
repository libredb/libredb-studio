/**
 * What a question can be limited to on an engine (src/lib/db/question-limit.ts), over planted records: the levels of
 * its object model where Studio can tell the tables a request names, and otherwise the reason it cannot be limited.
 */
import { describe, expect, test } from "bun:test";
import {
  composeStatementLanguageData,
  type ObjectModel,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { type QuestionLimitRecord, questionLimitOf } from "@/lib/db/question-limit";
import { acmecheckData, acmereadData, acmetextData } from "../../../helpers/declared-agent-language";
import { ACME_LANGUAGE_DATA } from "../../../helpers/package-catalog";
import { SCHEMA_MODEL } from "../../../helpers/server-level-package";

const LEVELS = [
  { id: "catalog", label: "Database", labelPlural: "Databases" },
  { id: "schema", label: "Schema", labelPlural: "Schemas" },
];

/** The record of an engine that speaks SQL and has two levels, with `model` over its object model. */
function sqlEngine(model: Record<string, unknown> = {}): QuestionLimitRecord {
  return {
    declaration: {
      objects: { ...SCHEMA_MODEL, containerLevels: LEVELS, ...model } as ObjectModel,
      editor: { language: { queryLanguage: "sql" } } as QuestionLimitRecord["declaration"]["editor"],
    },
    grants: { statementLanguage: "sql" },
    statementLanguageData: null,
  };
}

/** The same engine with the declared language `data`, granted unless said otherwise. */
function declaredEngine(data: NonNullable<StatementLanguageData>, granted = true): QuestionLimitRecord {
  const engine = sqlEngine();
  return {
    declaration: {
      ...engine.declaration,
      editor: { language: { queryLanguage: "json" } } as QuestionLimitRecord["declaration"]["editor"],
    },
    grants: { statementLanguage: granted ? data.name : null },
    statementLanguageData: composeStatementLanguageData(data),
  };
}

const none = (why: string) => ({ kind: "none", why }) as never;

describe("what a question can be limited to", () => {
  test("SQL: the levels of the engine, outermost first", () => {
    const limit = questionLimitOf(sqlEngine());
    expect(limit).toMatchObject({ kind: "levels", levels: LEVELS, reads: "all" });
  });

  test("SQL whose runs no review grants: what a question suggests is still read", () => {
    expect(questionLimitOf({ ...sqlEngine(), grants: { statementLanguage: null } }).kind).toBe("levels");
  });

  test("an engine whose agent reads the session's own part only says so", () => {
    expect(questionLimitOf(sqlEngine({ agentWalkScope: { mode: "session-default" } }))).toMatchObject({
      kind: "levels",
      reads: "default",
    });
  });

  test("a declared language whose package reads the names of a request", () => {
    expect(questionLimitOf(declaredEngine(acmecheckData("acmecheck", "run_acmecheck_read")))).toMatchObject({
      kind: "levels",
      levels: LEVELS,
      reads: "all",
    });
  });
});

describe("why it cannot be limited", () => {
  test("no level, and no object model at all", () => {
    expect(questionLimitOf(sqlEngine({ containerLevels: [] }))).toEqual(none("no-levels"));
    const engine = sqlEngine();
    expect(questionLimitOf({ ...engine, declaration: { editor: engine.declaration.editor } })).toEqual(
      none("no-levels"),
    );
  });

  test("nothing is listed for the agent", () => {
    expect(questionLimitOf(sqlEngine({ agentWalkScope: { mode: "none" } }))).toEqual(none("not-listed"));
  });

  test.each([
    ["a text request without the check", declaredEngine(acmetextData("acmetext", "run_acmetext_read"))],
    ["an object request", declaredEngine(acmereadData())],
    ["a language no run speaks", declaredEngine(ACME_LANGUAGE_DATA)],
    ["a check no review grants", declaredEngine(acmecheckData("acmecheck", "run_acmecheck_read"), false)],
  ])("Studio cannot tell the names of a request: %s", (_, engine) => {
    expect(questionLimitOf(engine)).toEqual(none("names-not-read"));
  });
});
