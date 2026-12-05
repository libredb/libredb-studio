import { describe, expect, test } from "bun:test";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { DEFAULT_STATEMENT_LANGUAGE, statementFamilyOf } from "@/lib/agent/languages/client";
import { engineFamily } from "@/lib/agent/languages/engines/client";
import { engineServerDialect, engineServerOverlay, runServerPack } from "@/lib/agent/languages/engines/server";
import { MONGO_SERVER_PACK } from "@/lib/agent/languages/mongo/server";
import { CURATED_CALL_LANGUAGE, languageServerPack } from "@/lib/agent/languages/server";
import { SQL_SERVER_PACK } from "@/lib/agent/languages/sql/server";
import { AGENT_WORKFLOW_PRESENTS_ANSWER } from "@/lib/agent/types";
import { UnknownProviderError } from "@/lib/db/errors";
import { typeIdRefusal } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import { AGENT_WORKFLOW_VARIANTS, BUNDLED_CLIENT_PACKS } from "../../../helpers/bundled-agent-registry";

const statementLanguage = legacyStatementLanguageTable();

/**
 * The run resolver (#1821): the server facet one run reads, from its persisted statement language and its connection
 * type. Held member for member against the family pack, so a reader moved onto `runServerPack` reads what it read
 * before, on every engine and every language a record may persist, an absent one included.
 */

const ALL_TYPES = SHIPPED_DATABASE_TYPES;
const LANGUAGES = [undefined, "sql", "mongo", "libredbkv"] as const;

describe("statementFamilyOf", () => {
  test("an absent language reads as the default, and a present one as itself", () => {
    expect(DEFAULT_STATEMENT_LANGUAGE).toBe("sql");
    expect(statementFamilyOf(undefined)).toBe(DEFAULT_STATEMENT_LANGUAGE);
    expect(statementFamilyOf("mongo")).toBe("mongo");
    expect(statementFamilyOf("libredbkv")).toBe("libredbkv");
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

describe("engineFamily", () => {
  test("an engine's family is the language the manifest maps it onto", () => {
    for (const type of ALL_TYPES)
      expect(engineFamily(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS)).toBe(statementLanguage[type]);
  });

  test("a name that is no own key has no family", () => {
    expect(engineFamily({ id: "toString", grants: { statementLanguage: null } }, BUNDLED_CLIENT_PACKS)).toBeNull();
  });
});

describe("runServerPack", () => {
  test("every member but the dialect and the overlay's own overrides is the family pack's, for every language and engine", () => {
    for (const language of LANGUAGES) {
      const family = languageServerPack(statementFamilyOf(language));
      for (const type of ALL_TYPES) {
        const run = runServerPack(language, type);
        // An engine of the run's family keeps the members its overlay overrides; held in engine-overlays.test.ts.
        const overridden =
          engineFamily(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS) === statementFamilyOf(language)
            ? Object.keys(engineServerOverlay(type)).filter((key) => key !== "dialect")
            : [];
        for (const member of Object.keys(family) as (keyof typeof family)[]) {
          if (overridden.includes(member)) expect(run[member]).not.toBe(family[member]);
          else expect(run[member]).toBe(family[member]);
        }
        expect(Object.keys(run).filter((key) => !Object.hasOwn(family, key))).toEqual(
          "dialect" in run ? ["dialect"] : [],
        );
      }
    }
  });

  test("an engine with no family reads the family pack itself", () => {
    // Read at run time: the first shipped type no bundled pack gives a family, throwing when none is left.
    const familyless = SHIPPED_DATABASE_TYPES.find(
      (type) => engineFamily(legacyAgentEngine(type), BUNDLED_CLIENT_PACKS) === null,
    );
    if (familyless === undefined) throw new Error("every shipped type has an agent family");
    expect(runServerPack(undefined, familyless)).toBe(SQL_SERVER_PACK);
  });

  test("an engine whose family is not the run's reads the run's family pack itself", () => {
    expect(runServerPack("mongo", "postgres")).toBe(MONGO_SERVER_PACK);
  });

  test("an engine of the run's family carries its own dialect", () => {
    expect((runServerPack(undefined, "postgres") as { dialect?: unknown }).dialect).toBe(
      engineServerDialect("postgres"),
    );
  });

  // Before the persisted language is read, so neither the SQL default nor another family's pack answers for a type
  // that names no provider (FND-1).
  test("runServerPack refuses a connection type that is no type id before it reads the run's language", () => {
    for (const type of ["acmefoo", "constructor", undefined, 5] as unknown[]) {
      for (const language of [undefined, "mongo", "cobol"] as const) {
        let thrown: unknown;
        try {
          runServerPack(language as never, type as DatabaseType);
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
