import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as manifest from "@/lib/agent/agent-manifest";
import { namedList } from "@/lib/agent/engine-support";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { MODULE_CLIENT_PACKS } from "@/lib/agent/languages/client";
import {
  agentExecutionEngineNames,
  agentRailOf,
  noAdapterSentence,
  railLanguageOf,
  startRefusalSentence,
} from "@/lib/agent/posture";
import type { AgentRunWorkflowType } from "@/lib/agent/types";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import {
  CLOSED_ENGINE,
  CLOSED_LABEL,
  closedAgentEngine,
  closedClientCatalog,
} from "../../../helpers/closed-agent-engine";
import {
  plantedClientCatalog,
  publishedClientCatalog,
  withAgentRail,
  withGrants,
} from "../../../helpers/planted-client-catalog";
import {
  agentRailOfRecords,
  DECLARED_AGENT_LANGUAGES,
  languageClientPack as bundledClientPack,
  projectClientPacks as projectBundledPacks,
  registryOf,
} from "../../../helpers/bundled-agent-registry";
import { AGENT_PACKAGE_LANGUAGE, agentPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { randomUUID } from "node:crypto";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

/**
 * What an engine's grants let the agent do there: the panel's reading of an engine's statement language, the words a
 * declared language carries to the catalog, and the start route's refusals. Every engine name and every number in them
 * is derived, from the engines the catalog grants agent execution and from the policy rows; the block "the engine names
 * follow the catalog" reads a catalog with other executing engines and fails if the copy does not follow.
 */

/** LibreDB's entry as the published catalog serves it, from its provider package since #3182. */
const LIBREDB_ENTRY = (() => {
  const libredb = publishedClientCatalog().engines.find(({ id }) => id === "libredb");
  if (libredb === undefined) throw new Error("the published catalog serves no LibreDB");
  return libredb;
})();
/**
 * The browser's copy of the catalog Studio's own engine and the closed engine make: LibreDB's published entry, then
 * the closed engine, granted every reading, as the bundled catalog held LibreDB before its move into its package.
 */
const CATALOG: ClientCatalog = (() => {
  const closed = closedClientCatalog();
  return { engines: [LIBREDB_ENTRY, ...closed.engines], unavailable: closed.unavailable };
})();
/**
 * The engines of `CATALOG` whose package row grants agent execution, in catalog order, read from each package's
 * committed manifest rather than from the catalog a refusal is handed.
 */
const AGENT_EXECUTION = CATALOG.engines
  .map(({ id }) => id)
  .filter((id) => shippedEngines().some((engine) => engine.id === id && engine.grants.agentExecution === true));
/** The same engines' display names, as a refusal names them. */
const EXECUTION_ENGINE_LABELS: readonly string[] = AGENT_EXECUTION.map((id) => {
  const label = CATALOG.engines.find((engine) => engine.id === id)?.client.displayName;
  if (label === undefined) throw new Error(`the catalog serves no ${id}`);
  return label;
});
/**
 * The same join the copy uses, and it is `namedList` rather than a local `join(" and ")`:
 * a local copy would have gone on asserting "PostgreSQL and SQLite and DuckDB" - the
 * sentence a three-engine list produced before the shared helper existed.
 */
const EXECUTION_ENGINE_NAMES = namedList(EXECUTION_ENGINE_LABELS);
/** `catalog` with LibreDB's published entry first, as the bundled catalog's own engine came before a planted one. */
const besideLibredb = (catalog: ClientCatalog): ClientCatalog => ({
  engines: [LIBREDB_ENTRY, ...catalog.engines],
  unavailable: catalog.unavailable,
});
/**
 * The closed catalog with PostgreSQL's entry as the published catalog serves it, from its provider package since #3177:
 * an engine that speaks a module language, after Studio's own engines.
 */
const SQL_CATALOG: ClientCatalog = (() => {
  const postgres = publishedClientCatalog().engines.find(({ id }) => id === "postgres");
  if (postgres === undefined) throw new Error("the published catalog serves no PostgreSQL");
  return { engines: [...CATALOG.engines, postgres], unavailable: CATALOG.unavailable };
})();
const WORKFLOW_TYPES = Object.keys(AGENT_WORKFLOW_BUDGETS) as AgentRunWorkflowType[];
const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("the sentence a refused start is answered with", () => {
  test("the no-adapter sentence reads with no engine the agent executes on, with one and with two", () => {
    const opening = (names: readonly string[]) =>
      noAdapterSentence("Acme Store", false, names).split(" On Acme Store")[0];
    expect(opening([])).toBe(
      "The agent runs queries only where the provider implements a read-only path under a boundary it declares, and no engine in use on this server has one.",
    );
    const boundary =
      "The agent runs queries only where the provider implements a read-only path under a boundary it declares";
    expect(opening(["Acme One"])).toBe(`${boundary}: Acme One.`);
    expect(opening(["Acme One", "Acme Two"])).toBe(`${boundary}: Acme One and Acme Two.`);
  });

  test("the start refusal names the engine by its label and the operations workflow only where it opens", () => {
    const closed = { ...closedAgentEngine(), displayName: CLOSED_LABEL };
    const unread = { ...closed, grants: { ...closed.grants, agentReadings: [] } };
    const noAdapter = { open: false, cause: "no-adapter" } as const;
    expect(startRefusalSentence(noAdapter, closed, CATALOG)).toBe(
      noAdapterSentence("Acme Store", true, EXECUTION_ENGINE_LABELS),
    );
    expect(startRefusalSentence(noAdapter, unread, CATALOG)).toBe(
      `The agent runs queries only where the provider implements a read-only path under a boundary it declares: ${EXECUTION_ENGINE_NAMES}. On Acme Store a question that reads data is refused before anything is sent. "Only suggests queries" works on every engine.`,
    );
    for (const engine of [closed, unread]) {
      const opens = manifest.operationsWorkflowOpens(engine);
      expect(startRefusalSentence({ open: false, cause: "not-reviewed" }, engine, CATALOG)).toBe(
        manifest.notReviewedSentence("Acme Store", opens),
      );
      expect(startRefusalSentence({ open: false, cause: "no-statement-session" }, engine, CATALOG)).toBe(
        manifest.noStatementSessionSentence("Acme Store"),
      );
    }
    for (const cause of ["no-variant", "requirement-unmet"] as const) {
      expect(
        startRefusalSentence({ open: false, cause, sentence: "The manifest's own sentence." }, closed, CATALOG),
      ).toBe("The manifest's own sentence.");
    }
  });
});

describe("the bounds a declared language's words are filled with", () => {
  /**
   * The words are composed with no workflow, so they can only state one pair of figures. That is honest exactly while
   * every row states the same pair. If a row ever varies them this fails, and the fix is to compose the words for a
   * workflow rather than to edit a digit.
   */
  test("every workflow row agrees on the per-statement bounds", () => {
    for (const workflowType of WORKFLOW_TYPES) {
      const budgets = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;
      expect(budgets.maxResultRows).toBe(STATEMENT_BUDGETS.maxResultRows);
      expect(budgets.statementTimeoutMs).toBe(STATEMENT_BUDGETS.statementTimeoutMs);
    }
  });
});

const LANGUAGES = Object.keys(projectBundledPacks((pack) => pack)) as manifest.AgentStatementLanguageId[];
const LANGUAGES_DIR = join(import.meta.dir, "..", "..", "..", "..", "src", "lib", "agent", "languages");

/**
 * A language pack supplies words and no claim of its own above them. The compiler holds the shape (`posture-copy-types.test.ts`); these hold what each shipped pack answers and
 * what each client pack module is written as.
 */
describe("what a language pack supplies to the posture", () => {
  test.each(LANGUAGES)(
    "%s supplies the qualifier, the title and the body of each arm, and nothing else",
    (language) => {
      const posture = bundledClientPack(language).posture;
      for (const workflowType of WORKFLOW_TYPES) {
        const bounds = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;
        const copies = [posture.reads(bounds), posture.plan?.()];
        for (const copy of copies.filter((each) => each !== undefined)) {
          expect(Object.keys(copy).sort(), `${language} ${workflowType}`).toEqual(["body", "qualifier", "title"]);
        }
      }
    },
  );

  test("no client pack module names the posture module or writes a tone or a headline", () => {
    const modules = readdirSync(LANGUAGES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "engines")
      .map((entry) => entry.name);
    // Every language of the default registry has a pack module: it states no language as data, every language stated
    // as data being its provider package's.
    expect(DECLARED_AGENT_LANGUAGES).toEqual([]);
    expect([...modules].sort()).toEqual([...LANGUAGES].sort());
    for (const language of modules) {
      const source = readFileSync(join(LANGUAGES_DIR, language, "client.ts"), "utf8");
      expect(source, language).not.toMatch(/from "(?:\.\.\/\.\.\/|@\/lib\/agent\/)posture"/);
      expect(source, language).not.toMatch(/\btone:\s*"(safe|reads|blocked)"/);
      // Nothing in a client pack module writes a headline: one would rank the pack's own claim.
      const headlines = source.match(/\bheadline:/g)?.length ?? 0;
      expect(headlines, language).toBe(0);
    }
  });
});

/**
 * A language declared as data reaches the browser in its engine's catalog entry: the server composes the reads arm's words
 * from its registry (`agentRailOf`), and the browser reads them from the entry (`railLanguageOf`), with no registry of
 * declared languages of its own.
 */
describe("the agent rail's words of a language declared as data", () => {
  /**
   * The planted package engine granted its own language declared as data, the language it is granted, and the registry
   * the server would compose over its catalog.
   */
  const plantedGrant = () => {
    const planted = agentPackageLanguageCatalog();
    const record = planted.engines.get(AGENT_PACKAGE_LANGUAGE);
    if (record === undefined) throw new Error(`the planted catalog serves no ${AGENT_PACKAGE_LANGUAGE}`);
    const granted = record.grants.statementLanguage as manifest.AgentStatementLanguageId;
    // Premise: the planted engine is granted its own declared language, no module language.
    expect<readonly unknown[]>([granted, Object.hasOwn(MODULE_CLIENT_PACKS, granted)]).toEqual(["acmeread", false]);
    return { record, granted, packs: registryOf(planted.engines) };
  };
  const marked = (label: string) => `${label} ${randomUUID()}`;
  const markedWords = () => ({ qualifier: marked("qualifier"), title: marked("title"), body: marked("body") });

  test("agentRailOf composes a declared language's reads words from the registry it is handed, and null for a module language or none", () => {
    const { record: declared, granted: language, packs } = plantedGrant();
    const rail = agentRailOf(declared, packs);
    expect(rail).toEqual({ reads: packs[language].posture.reads(STATEMENT_BUDGETS) });
    expect([Object.isFrozen(rail), Object.isFrozen(rail?.reads)]).toEqual([true, true]);
    // A language that states no plan posture carries none, so its entry is the one it was before a language could.
    expect(rail !== null && "plan" in rail).toBe(false);
    // One that states one carries it beside its reads words, frozen.
    const plan = markedWords();
    const planned = agentRailOf(declared, {
      ...packs,
      [language]: {
        ...packs[language],
        // The three members are read by name, so a copy cast past the compiler carries nothing else to the entry.
        posture: { ...packs[language].posture, plan: () => ({ ...plan, tone: "safe" }) as never },
      },
    });
    expect(planned).toEqual({ reads: packs[language].posture.reads(STATEMENT_BUDGETS), plan });
    expect(Object.isFrozen(planned?.plan)).toBe(true);
  });

  test("agentRailOf refuses a grant its registry holds no facet for, by name", () => {
    const { record, granted } = plantedGrant();
    // A registry with no facet for the granted language: `agentLanguageOfGrant`'s sentence.
    expect(() => agentRailOf(record, MODULE_CLIENT_PACKS as never)).toThrow(
      `${record.id} is granted the statement language ${JSON.stringify(granted)}, for which agent mode holds no pack`,
    );
  });

  test("railLanguageOf reads a declared language with the words its entry carries, a module language by its id, and null for none", () => {
    const language = marked("acmelang");
    const words = markedWords();
    const plan = markedWords();
    const entryOf = (catalog: ClientCatalog, id: string) => {
      const entry = catalog.engines.find((engine) => engine.id === id);
      if (entry === undefined) throw new Error(`the catalog serves no ${id}`);
      return entry;
    };
    const readOf = (rail: Parameters<typeof withAgentRail>[3]) =>
      railLanguageOf(entryOf(withAgentRail(CATALOG, "libredb", language, rail), "libredb"));
    expect(readOf({ reads: words })).toEqual({ module: null, id: language, reads: words });
    expect(readOf({ reads: words, plan })).toEqual({ module: null, id: language, reads: words, plan });
    expect(railLanguageOf(entryOf(SQL_CATALOG, "postgres"))).toEqual({ module: "sql" });
    expect(railLanguageOf(entryOf(CATALOG, CLOSED_ENGINE))).toBeNull();
  });

  test("an entry granted a language that is no module language and carries no rail words is refused by name", () => {
    const language = marked("acmelang");
    const catalog = withAgentRail(CATALOG, "libredb", language, null);
    const entry = catalog.engines.find(({ id }) => id === "libredb");
    if (entry === undefined) throw new Error("the catalog serves no libredb");
    expect(() => railLanguageOf(entry)).toThrow(
      `libredb is granted the statement language ${JSON.stringify(language)}, which is no module language, and its engine catalog entry carries no agent rail words: a host defect of the catalog's composition.`,
    );
  });
});

describe("the engine names follow the catalog", () => {
  test("the executing engines a refusal names are the catalog's, in its order", () => {
    expect(agentExecutionEngineNames(CATALOG)).toEqual(EXECUTION_ENGINE_LABELS);
    // A catalog granting agent execution on exactly two engines names those two, in the catalog's order: the two legacy
    // engines left since DuckDB's move into its provider package.
    const three = {
      ...SQL_CATALOG,
      engines: SQL_CATALOG.engines.map((engine) => ({
        ...engine,
        grants: { ...engine.grants, agentExecution: ["postgres", "libredb"].includes(engine.id) },
      })),
    };
    // The two entries' display names, in the catalog's order: read from the entries, not written.
    const names = three.engines
      .filter((engine) => ["postgres", "libredb"].includes(engine.id))
      .map((engine) => engine.client.displayName);
    expect(names).toHaveLength(2);
    expect(agentExecutionEngineNames(three)).toEqual(names);
    const closed = { ...closedAgentEngine(), displayName: CLOSED_LABEL };
    expect(startRefusalSentence({ open: false, cause: "no-adapter" }, closed, three)).toContain(
      `boundary it declares: ${namedList(names)}.`,
    );
  });

  test("the start refusal names the executing engines of the catalog it is given", () => {
    const closed = { ...closedAgentEngine(), displayName: CLOSED_LABEL };
    const noAdapter = { open: false, cause: "no-adapter" } as const;
    // With nothing installed, today's sentence, byte for byte.
    expect(startRefusalSentence(noAdapter, closed, CATALOG)).toBe(
      `The agent runs queries only where the provider implements a read-only path under a boundary it declares: ${EXECUTION_ENGINE_NAMES}. On Acme Store a question that reads data is refused before anything is sent. "Reads server activity" still works here, because it sends no query: it takes the operational readings this engine offers the agent. "Only suggests queries" works on every engine.`,
    );
    // An admitted package engine whose grants hold agent execution is named, in the catalog's order.
    const planted = withGrants(besideLibredb(plantedClientCatalog(["acmestoreone"]).client), "acmestoreone", {
      agentExecution: true,
    });
    const name = planted.engines.find((engine) => engine.id === "acmestoreone")?.client.displayName as string;
    expect(startRefusalSentence(noAdapter, closed, planted)).toContain(
      `boundary it declares: ${namedList([...EXECUTION_ENGINE_LABELS, name])}.`,
    );
  });
});
