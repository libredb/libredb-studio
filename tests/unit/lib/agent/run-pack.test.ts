import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DEFAULT_STATEMENT_LANGUAGE, statementFamilyOf } from "@/lib/agent/languages/client";
import { CURATED_CALL_LANGUAGE, languageServerPack, runServerPack } from "@/lib/agent/languages/server";
import { AGENT_WORKFLOW_PRESENTS_ANSWER } from "@/lib/agent/types";
import { UnknownProviderError } from "@/lib/db/errors";
import { typeIdRefusal } from "@/lib/db/type-id";
import { AGENT_WORKFLOW_VARIANTS } from "../../../helpers/bundled-agent-registry";
import { forgetServerCatalog, installServerCatalog, servedEngines } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import { nonEmptySubjects } from "../../../helpers/served-subjects";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

/**
 * The run resolver (#1821): the server facet one run reads, from its persisted statement language and its connection
 * type. Held member for member against the family pack, so a reader moved onto `runServerPack` reads what it read
 * before, on every engine and every language a record may persist, an absent one included.
 */

const LANGUAGES = [undefined, "sql"] as const;

describe("statementFamilyOf", () => {
  test("an absent language reads as the default, and a present one as itself", () => {
    expect(DEFAULT_STATEMENT_LANGUAGE).toBe("sql");
    expect(statementFamilyOf(undefined)).toBe(DEFAULT_STATEMENT_LANGUAGE);
    expect(statementFamilyOf("sql")).toBe("sql");
  });

  test("the default language's variant record is total over the workflows", () => {
    expect(Object.keys(AGENT_WORKFLOW_VARIANTS[DEFAULT_STATEMENT_LANGUAGE]).sort()).toEqual(
      Object.keys(AGENT_WORKFLOW_PRESENTS_ANSWER).sort(),
    );
  });
});

describe("CURATED_CALL_LANGUAGE", () => {
  test("a curated call is fingerprinted and refused as SQL", () => {
    expect(CURATED_CALL_LANGUAGE).toBe("sql");
  });
});

describe("runServerPack", () => {
  test("every member but the grounding a package's planning derives is the family pack's, for every language and served engine", () => {
    const engines = nonEmptySubjects("the served engines", [...servedEngines().keys()]);
    for (const language of LANGUAGES) {
      const family = languageServerPack(statementFamilyOf(language));
      for (const type of engines) {
        const run = runServerPack(language, type);
        // The grounding of an engine whose overlay states planning is derived from the family's; held in
        // package-sql-overlay.test.ts.
        for (const member of Object.keys(family) as (keyof typeof family)[]) {
          if (member !== "grounding") expect(run[member]).toBe(family[member]);
        }
        expect(Object.keys(run).sort()).toEqual(Object.keys(family).sort());
      }
    }
  });

  // Before the persisted language is read, so neither the SQL default nor another family's pack answers for a type
  // that names no provider (FND-1).
  test("runServerPack refuses a connection type that is no type id before it reads the run's language", () => {
    for (const type of ["acmefoo", "constructor", undefined, 5] as unknown[]) {
      for (const language of [undefined, "sql", "cobol"] as const) {
        let thrown: unknown;
        try {
          runServerPack(language as never, type as string);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(UnknownProviderError);
        expect((thrown as UnknownProviderError).message).toBe(typeIdRefusal(type)?.sentence as string);
      }
    }
  });

  test("a language this server does not know is the named error", () => {
    expect(() => runServerPack("cobol" as never, "postgres")).toThrow("no server adapter for cobol");
  });
});
