import { describe, expect, test } from "bun:test";
import { parseGrantRegister } from "@libredb/grant-register";
import {
  AGENT_REQUIREMENT_ENGINES,
  type AgentAvailabilityTables,
  type AgentDeclaredLanguageId,
  type AgentEngine,
  type AgentStatementArgument,
  type AgentWorkflowAvailability,
  type AgentStatementLanguageId,
  agentVariant,
  noStatementSessionSentence,
  notReviewedSentence,
  operationsWorkflowOpens,
  persistedRunFacts,
  PLAN_ESTIMATE_OPERATIONS,
  planDeliverableOf,
  planObjectiveOf,
  requiredVariant,
} from "@/lib/agent/agent-manifest";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { CLOSED_ENGINE, closedAgentEngine } from "../../../helpers/closed-agent-engine";
import { composeDeclaredClientPack } from "@/lib/agent/languages/declared-client";
import { servedAvailabilityTables, servedClientPacks } from "@/lib/agent/languages/server";
import { composesCatalogFor, composesEstimatingExplainFor } from "@/lib/agent/composed-sql";
import { AGENT_WORKFLOW_GOALS } from "@/lib/agent/goal-verifier";
import { agentToolDefinition } from "@/lib/agent/tools";
import { AGENT_WORKFLOW_PRESENTS_ANSWER, type AgentRunWorkflowType } from "@/lib/agent/types";
import { OPERATIONS_VARIANT } from "@/lib/agent/workflow-tool-sets";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import {
  forgetServerCatalog,
  installServerCatalog,
  serverCatalogInstalled,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { AGENT_PACKAGE_LANGUAGE, agentPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { CENSUS_CONNECTION } from "../../../helpers/census-connection";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../../helpers/served-subjects";
import { acmereadText } from "../../../helpers/declared-agent-language";
import { admittedFor, admittedManifest, packageRow, withLoosestClaims } from "../../../helpers/package-catalog";
import { legacyRegisterEngines, legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import {
  AGENT_LANGUAGE_COPY,
  AGENT_PLAN_ESTIMATE_OPERATION,
  AGENT_WORKFLOW_VARIANTS,
  BUNDLED_AVAILABILITY_TABLES,
  BUNDLED_CLIENT_PACKS,
  openWorkflows,
  workflowAvailability,
} from "../../../helpers/bundled-agent-registry";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { legacyRows } from "../../../helpers/legacy-rows";

/** The published server catalog: every engine its listed provider packages serve. */
const PUBLISHED = publishedServerCatalog();

/** The published engines, by id, in the catalog's order. */
const PUBLISHED_IDS = nonEmptySubjects("the published catalog's engines", [...PUBLISHED.engines.keys()]);

/** The published engines whose records grant agent execution and no operational reading, in the catalog's order. */
const WITHOUT_READINGS = nonEmptySubjects(
  "the published engines granted agent execution and no reading",
  [...PUBLISHED.engines.values()]
    .filter(({ grants }) => grants.agentExecution && grants.agentReadings.length === 0)
    .map(({ id }) => id),
);

/** Published engine `id` as availability reads it: its id, grants and offers from its record in `PUBLISHED`. */
function publishedAgentEngine(id: string): AgentEngine {
  const record = PUBLISHED.engines.get(id);
  if (record === undefined) throw new Error(`the published catalog holds no record of ${id}`);
  return Object.freeze({ id: record.id, grants: record.grants, offers: record.offers });
}

/** The availability tables the server reads with `PUBLISHED` installed. */
function publishedTables(): AgentAvailabilityTables {
  installServerCatalog(PUBLISHED);
  try {
    return servedAvailabilityTables();
  } finally {
    forgetServerCatalog();
  }
}

/** The engines whose legacy row of the grant register grants agent execution, in catalog order. */
const AGENT_EXECUTION = legacyRegisterEngines("agentExecution");

const statementLanguage = legacyStatementLanguageTable();

/**
 * The planted declared language `acmeread` (tests/helpers/declared-agent-language.ts), composed into a client facet
 * beside the bundled ones: a language other than SQL that no module of Studio's states, for the cases that need one.
 */
const ACMEREAD = "acmeread" as AgentDeclaredLanguageId;
const DECLARED_TEXT = acmereadText();
const DECLARED_PACKS = { ...BUNDLED_CLIENT_PACKS, acmeread: composeDeclaredClientPack(DECLARED_TEXT) };

/**
 * The manifest against what each provider declares, as `engine-support.test.ts` holds each legacy row's agent
 * execution grant to the drivers: the record is the list, so it must answer exactly where a provider has a read-only statement path.
 */
describe("the statement language review rows", () => {
  test.each([...SHIPPED_DATABASE_TYPES])(
    "%s has a language exactly when its provider has queryReadOnly",
    async (type) => {
      const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
      const hasPath = typeof (provider as { queryReadOnly?: unknown }).queryReadOnly === "function";
      expect(statementLanguage[type] !== null).toBe(hasPath);
    },
  );

  test.each([...SHIPPED_DATABASE_TYPES])(
    "%s: an sql language is a provider that declares queryLanguage sql",
    async (type) => {
      const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
      if (statementLanguage[type] === "sql") expect(provider.getCapabilities().queryLanguage).toBe("sql");
    },
  );

  // The start route reads the language and then the review record, so the two agree on every shipped engine and the
  // record's own refusal there is reached only by an engine a later build drops from it.
  test("an engine has a language exactly when the review record lists it", () => {
    const withLanguage = SHIPPED_DATABASE_TYPES.filter((type) => statementLanguage[type] !== null);
    expect<readonly string[]>([...withLanguage].sort()).toEqual([...AGENT_EXECUTION].sort());
  });
});

describe("the requirement mirrors", () => {
  test("sql-composers names exactly the engines the composer registries serve", () => {
    const measured = SHIPPED_DATABASE_TYPES.filter(
      (type) => composesCatalogFor(type) && composesEstimatingExplainFor(type),
    );
    expect([...AGENT_REQUIREMENT_ENGINES["sql-composers"]].sort()).toEqual([...measured].sort());
  });

  test("sql-composers is frozen, and names the engines whose census states a catalog read and a plan estimate", () => {
    const stated = legacyEngineIds().filter((type) => {
      const dialect = censusOf(type).agentDialect;
      return dialect !== null && dialect.planEstimate !== "unsupported";
    });
    // No legacy census states a plan estimate since PostgreSQL's and DuckDB's moves into their provider packages
    // (#3177), so both sides are empty until the legacy census leaves in M18a (backlog PP398).
    expect(stated).toEqual([]);
    expect([...AGENT_REQUIREMENT_ENGINES["sql-composers"]].sort()).toEqual([...stated].sort());
    expect(Object.isFrozen(AGENT_REQUIREMENT_ENGINES["sql-composers"])).toBe(true);
  });

  test("sql-catalog names exactly the engines whose catalog read composes", () => {
    const measured = SHIPPED_DATABASE_TYPES.filter((type) => composesCatalogFor(type));
    expect([...AGENT_REQUIREMENT_ENGINES["sql-catalog"]].sort()).toEqual([...measured].sort());
  });
});

describe("AGENT_LANGUAGE_COPY", () => {
  test("the SQL copy is the words the agent rules have always used", () => {
    expect(AGENT_LANGUAGE_COPY.sql).toMatchObject({
      noun: "statement",
      argument: "sql",
      writes: "writes and DDL",
      reached: "the database",
      defect: "your SQL",
      subject: "a database",
    });
  });

  test("AgentStatementArgument is exactly the arguments the languages name", () => {
    // `satisfies` fails to compile when the union gains or loses a member this record does not name.
    const everyArgument = { sql: true, statement: true } satisfies Record<AgentStatementArgument, true>;
    // The module languages name SQL's alone since LibreDB's libredbkv became its provider package's data (#3182); a
    // declared language names the other, as the planted one does.
    const named = new Set<string>(
      [...Object.values(AGENT_LANGUAGE_COPY), DECLARED_PACKS.acmeread.copy].map((copy) => copy.argument),
    );
    expect([...named].sort()).toEqual(Object.keys(everyArgument).sort());
  });
});

describe("the plan-estimate operation of each language", () => {
  test("names each language's plan operation, and null where a language has no plan", () => {
    expect<Readonly<Record<string, unknown>>>(AGENT_PLAN_ESTIMATE_OPERATION).toEqual({
      sql: "sql.explain.estimate",
    });
    expect(Object.isFrozen(AGENT_PLAN_ESTIMATE_OPERATION)).toBe(true);
  });

  test("PLAN_ESTIMATE_OPERATIONS is the record's non-null values", () => {
    expect([...PLAN_ESTIMATE_OPERATIONS].sort()).toEqual(["sql.explain.estimate"]);
  });

  // The mirror the record is held to: what inspect_plan actually drives on each language, read off the definitions
  // the run is offered. A language with no plan operation offers inspect_plan on no workflow.
  test.each(Object.keys(AGENT_WORKFLOW_VARIANTS) as AgentStatementLanguageId[])(
    "%s: every variant offering inspect_plan drives the language's plan-estimate operation",
    (language) => {
      const offering = Object.entries(AGENT_WORKFLOW_VARIANTS[language])
        .filter(([, variant]) => variant.tools.includes("inspect_plan"))
        .map(([workflow]) => workflow as AgentRunWorkflowType);
      const operation = AGENT_PLAN_ESTIMATE_OPERATION[language];
      if (operation === null) {
        expect(offering).toEqual([]);
        return;
      }
      expect(offering.length).toBeGreaterThan(0);
      for (const workflow of offering) {
        expect(agentToolDefinition(language, workflow, "inspect_plan").operationId, workflow).toBe(operation);
      }
    },
  );
});

const WORKFLOWS = [
  "investigation",
  "query-optimization",
  "database-assessment",
  "operations",
  "data-analysis",
] as const;

describe("the SQL variants", () => {
  test.each([...WORKFLOWS])("%s exists, and its verifier is the workflow's goal", (workflow) => {
    expect(AGENT_WORKFLOW_VARIANTS.sql[workflow]?.verifier).toBe(AGENT_WORKFLOW_GOALS[workflow].verifier);
  });

  test.each([...WORKFLOWS])("%s may auto-execute exactly where it presents an answer", (workflow) => {
    expect(AGENT_WORKFLOW_VARIANTS.sql[workflow]?.canAutoExecute).toBe(AGENT_WORKFLOW_PRESENTS_ANSWER[workflow]);
  });

  /*
    What each statement workflow needs of the dialect, measured from its verdict rather than from its offer. Only the
    optimization verdict cites an estimating plan (a plan comparison, or an index recommendation resting on a plan), so
    only that workflow is held to an engine that estimates one. The other three are offered `inspect_plan` and
    `profile_table` too, and each of those refuses on its own with `UNSUPPORTED_DIALECT` where the dialect has no
    composition, so neither holds the workflow out. The assessment verdict needs a table profile as well, and that
    need is deliberately not held, so assessment stays open on the engines with no profile composition.
  */
  test.each([
    ["investigation", ["sql-catalog"]],
    ["query-optimization", ["sql-composers"]],
    ["database-assessment", ["sql-catalog"]],
    ["operations", ["agent-readings"]],
    ["data-analysis", ["sql-catalog"]],
  ] as const)("%s requires exactly %p", (workflow, requires) => {
    expect(AGENT_WORKFLOW_VARIANTS.sql[workflow]?.requires).toEqual(requires);
  });

  test("an absent language reads as sql", () => {
    expect(agentVariant(undefined, "investigation", BUNDLED_CLIENT_PACKS)).toBe(
      AGENT_WORKFLOW_VARIANTS.sql.investigation,
    );
  });

  test("an unknown language is a named error, not an absent variant", () => {
    const read = () => agentVariant("cobol" as AgentStatementLanguageId, "investigation", BUNDLED_CLIENT_PACKS);
    expect(read).toThrow("unknown statement language cobol");
    try {
      read();
    } catch (error) {
      expect((error as Error).name).toBe("AgentManifestError");
    }
  });

  test("operations is one variant for every language", () => {
    expect(DECLARED_PACKS.acmeread.variants.operations).toBe(AGENT_WORKFLOW_VARIANTS.sql.operations);
  });

  test("an inherited plan deliverable is the SQL one", () => {
    expect(planDeliverableOf(undefined, "query-optimization", BUNDLED_CLIENT_PACKS)).toEqual({
      kind: "statement",
      noun: "the rewritten statement",
    });
  });

  test("an absent language plans with the SQL objective, and a language with a variant plans with its own", () => {
    expect(planObjectiveOf(undefined, "database-assessment", BUNDLED_CLIENT_PACKS)).toBe(
      requiredVariant("sql", "database-assessment", BUNDLED_CLIENT_PACKS).objective,
    );
    expect(planObjectiveOf(ACMEREAD, "operations", DECLARED_PACKS)).toBe(
      requiredVariant(ACMEREAD, "operations", DECLARED_PACKS).objective,
    );
    expect(planObjectiveOf(ACMEREAD, "investigation", DECLARED_PACKS)).toBe(
      DECLARED_TEXT.investigation.objective as string,
    );
  });

  test("a workflow naming an inherited property is a missing variant, not a function", () => {
    const workflow = "toString" as AgentRunWorkflowType;
    expect(agentVariant("sql", workflow, BUNDLED_CLIENT_PACKS)).toBeUndefined();
    let caught: unknown;
    try {
      requiredVariant(undefined, workflow, BUNDLED_CLIENT_PACKS);
    } catch (error) {
      caught = error;
    }
    expect((caught as Error | undefined)?.name).toBe("AgentManifestError");
    expect((caught as Error).message).toBe("no toString variant for sql");
  });

  test("operations plans in prose", () => {
    expect(planDeliverableOf(ACMEREAD, "operations", DECLARED_PACKS)).toEqual({ kind: "prose" });
  });

  test("the variants are frozen", () => {
    expect(Object.isFrozen(AGENT_WORKFLOW_VARIANTS)).toBe(true);
    expect(Object.isFrozen(AGENT_WORKFLOW_VARIANTS.sql)).toBe(true);
    for (const workflow of WORKFLOWS) {
      expect(Object.isFrozen(AGENT_WORKFLOW_VARIANTS.sql[workflow]?.tools), workflow).toBe(true);
    }
  });
});

/** The catalog serving PostgreSQL's provider package (#3177) beside Studio's own engines, as boot admits it. */
const SERVING_POSTGRES = servingCommittedPackages("provider-postgres");

/** PostgreSQL's engine as availability reads it: its id, grants and offers from its record in `SERVING_POSTGRES`. */
function servedPostgres(): AgentEngine {
  const record = SERVING_POSTGRES.engines.get("postgres");
  if (record === undefined) throw new Error("the catalog serving PostgreSQL's package holds no record of postgres");
  return Object.freeze({ id: record.id, grants: record.grants, offers: record.offers });
}

/**
 * The availability tables the server reads with `SERVING_POSTGRES` installed: a package engine's requirements are read
 * from its record, so the bundled tables list none of them.
 */
function servedTables(): AgentAvailabilityTables {
  installServerCatalog(SERVING_POSTGRES);
  try {
    return servedAvailabilityTables();
  } finally {
    forgetServerCatalog();
  }
}

describe("workflowAvailability", () => {
  const statementWorkflows = ["investigation", "query-optimization", "database-assessment", "data-analysis"] as const;

  // The workflow classifier is offered exactly these (F2), so a run is never classified into one Start refuses.
  test.each([...PUBLISHED_IDS])("openWorkflows lists exactly the workflows %s opens, in each mode", (id) => {
    const tables = publishedTables();
    for (const mode of ["agent", "planning"] as const) {
      const expected = WORKFLOWS.filter(
        (workflow) => workflowAvailability(mode, workflow, publishedAgentEngine(id), tables).open,
      );
      const listed = openWorkflows(mode, publishedAgentEngine(id), tables);
      expect([...listed]).toEqual(expected);
      expect(Object.isFrozen(listed)).toBe(true);
    }
  });

  test("agent mode opens no operations workflow on an engine whose grant states no agent reading, and plan mode opens all five there", () => {
    const tables = publishedTables();
    for (const id of WITHOUT_READINGS) {
      expect(openWorkflows("agent", publishedAgentEngine(id), tables)).not.toContain("operations");
      expect([...openWorkflows("planning", publishedAgentEngine(id), tables)]).toEqual([...WORKFLOWS]);
    }
  });

  test("every engine opens at least one workflow in agent mode", () => {
    const tables = publishedTables();
    const none = PUBLISHED_IDS.filter((id) => openWorkflows("agent", publishedAgentEngine(id), tables).length === 0);
    expect(none).toEqual([]);
  });

  test("every legacy engine's availability engine offers a read-only statement session exactly as its record does", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect(legacyAgentEngine(type).offers.readOnlyStatements, type).toBe(
        servedEngineRecord(type).offers.readOnlyStatements,
      );
    }
  });

  test.each([["postgres", servedPostgres(), servedTables()]] as const)(
    "%s opens every workflow in both modes",
    (_type, engine, tables) => {
      for (const workflow of [...statementWorkflows, "operations"] as const) {
        expect(workflowAvailability("agent", workflow, engine, tables).open).toBe(true);
        expect(workflowAvailability("planning", workflow, engine, tables).open).toBe(true);
      }
    },
  );

  test("the closed engine opens operations and planning, and refuses a statement workflow in agent mode", () => {
    const closed = closedAgentEngine();
    expect(workflowAvailability("agent", "operations", closed).open).toBe(true);
    for (const workflow of statementWorkflows) {
      expect(workflowAvailability("planning", workflow, closed).open).toBe(true);
      expect(workflowAvailability("agent", workflow, closed)).toEqual({ open: false, cause: "no-adapter" });
    }
  });

  test("an SQL run opens under its SQL variant and its language", () => {
    expect(workflowAvailability("agent", "data-analysis", servedPostgres(), servedTables())).toEqual({
      open: true,
      statementLanguage: "sql",
      variant: requiredVariant("sql", "data-analysis", BUNDLED_CLIENT_PACKS),
    });
  });

  test("operations on an engine with no language opens under the one operations variant", () => {
    expect(workflowAvailability("agent", "operations", closedAgentEngine())).toEqual({
      open: true,
      statementLanguage: null,
      variant: requiredVariant("sql", "operations", BUNDLED_CLIENT_PACKS),
    });
  });

  test("a plan on an engine with no language opens under no variant", () => {
    expect(workflowAvailability("planning", "investigation", closedAgentEngine())).toEqual({
      open: true,
      statementLanguage: null,
      variant: null,
    });
  });

  /*
    The two refusals the manifest cannot produce today: every SQL variant is total and every SQL engine holds its one
    requirement. So they are driven through tables naming a language whose variants are partial, which is what a
    language is while its variants are being filled in, and what the manifest may hold again for the next language.
  */
  const sqlInvestigation = requiredVariant("sql", "investigation", BUNDLED_CLIENT_PACKS);
  // The planted declared language, its variants partial, on an engine granted it with agent execution, a read-only
  // statement session and one reading.
  const declaredEngine: AgentEngine = {
    id: AGENT_PACKAGE_LANGUAGE,
    grants: {
      statementLanguage: ACMEREAD,
      requestsStatementLanguage: true,
      agentExecution: true,
      agentReadings: ["health"],
    },
    offers: { readOnlyStatements: true },
  };
  const partialLanguage = {
    packs: {
      ...DECLARED_PACKS,
      acmeread: {
        ...DECLARED_PACKS.acmeread,
        variants: {
          operations: requiredVariant(ACMEREAD, "operations", DECLARED_PACKS),
          investigation: { ...sqlInvestigation, requires: ["sql-catalog"] },
        },
      },
    },
    // Held empty here whatever the live mirror says, so the refusal is driven by the table and not by the census.
    requirementEngines: { ...AGENT_REQUIREMENT_ENGINES, "sql-catalog": [] },
  } as const;

  const AGENT_READINGS_SENTENCE =
    "Agent mode takes no operational reading on this engine: it offers agent mode none of the session, slow-query, table, index, storage or health readings, so the operations workflow's reading tool could only refuse. Plan mode drafts here.";
  test.each(WITHOUT_READINGS)(
    "operations does not open in agent mode on %s, which offers agent mode no reading",
    (id) => {
      const tables = publishedTables();
      expect(workflowAvailability("agent", "operations", publishedAgentEngine(id), tables)).toEqual({
        open: false,
        cause: "requirement-unmet",
        sentence: AGENT_READINGS_SENTENCE,
      });
      expect(workflowAvailability("planning", "operations", publishedAgentEngine(id), tables).open).toBe(true);
    },
  );

  test("operations still opens in agent mode on the closed engine, which offers a reading", () => {
    expect(workflowAvailability("agent", "operations", closedAgentEngine())).toMatchObject({
      open: true,
      variant: { requires: ["agent-readings"] },
    });
  });

  test("the operations arm refuses an engine whose grants hold no agent reading", () => {
    const closed = closedAgentEngine();
    const unread = { id: closed.id, grants: { ...closed.grants, agentReadings: [] }, offers: closed.offers };
    expect(workflowAvailability("agent", "operations", unread)).toEqual({
      open: false,
      cause: "requirement-unmet",
      sentence: AGENT_READINGS_SENTENCE,
    });
    expect(workflowAvailability("planning", "operations", unread).open).toBe(true);
    expect(workflowAvailability("agent", "operations", closed).open).toBe(true);
  });

  test("a workflow with no variant on an engine without a reading names only plan mode as the way forward", () => {
    // The first engine of the published catalog granted agent execution and a read-only statement session, its grants
    // here holding the planted declared language, which has no query-optimization variant, and no agent reading. A
    // legacy engine stood here until LibreDB, the last, moved into its provider package (#3182).
    const engine = [...publishedServerCatalog().engines.values()].find(
      ({ grants, offers }) => grants.agentExecution && offers.readOnlyStatements,
    );
    if (engine === undefined) throw new Error("no published engine runs agent statements");
    expect(Object.hasOwn(DECLARED_PACKS.acmeread.variants, "query-optimization")).toBe(false);
    const unread = {
      id: engine.id,
      grants: { ...engine.grants, statementLanguage: "acmeread", agentReadings: [] },
      offers: engine.offers,
    };
    const tables = { ...BUNDLED_AVAILABILITY_TABLES, packs: DECLARED_PACKS };
    expect(workflowAvailability("agent", "query-optimization", unread, tables)).toEqual({
      open: false,
      cause: "no-variant",
      sentence: "Agent mode does not offer this workflow on this engine. Plan mode drafts here.",
    });
  });

  test("no availability refusal on an engine without a reading says the operations workflow runs there", () => {
    const tables = publishedTables();
    const claims: string[] = [];
    for (const type of WITHOUT_READINGS) {
      for (const mode of ["agent", "planning"] as const) {
        for (const workflow of Object.keys(AGENT_WORKFLOW_PRESENTS_ANSWER) as AgentRunWorkflowType[]) {
          const availability = workflowAvailability(mode, workflow, publishedAgentEngine(type), tables);
          if (availability.open) continue;
          // `not-reviewed` and `no-statement-session` are answered with sentences that name the operations workflow as a
          // way forward where it opens.
          if (
            availability.cause === "not-reviewed" ||
            availability.cause === "no-adapter" ||
            availability.cause === "no-statement-session"
          ) {
            claims.push(`${type} ${mode} ${workflow}: ${availability.cause}`);
          } else if (
            /operations workflow/.test(availability.sentence) &&
            availability.sentence !== AGENT_READINGS_SENTENCE
          ) {
            claims.push(`${type} ${mode} ${workflow}: ${availability.sentence}`);
          }
        }
      }
    }
    expect(claims).toEqual([]);
  });

  test("a workflow the language has no variant of is refused with the no-variant sentence", () => {
    expect(workflowAvailability("agent", "query-optimization", declaredEngine, partialLanguage)).toEqual({
      open: false,
      cause: "no-variant",
      sentence:
        "Agent mode does not offer this workflow on this engine. The operations workflow runs here, and plan mode drafts here.",
    });
  });

  test("a variant whose requirement the engine does not hold is refused with that requirement's sentence", () => {
    expect(workflowAvailability("agent", "investigation", declaredEngine, partialLanguage)).toEqual({
      open: false,
      cause: "requirement-unmet",
      sentence:
        "Agent mode has no verified catalog composition for this engine, so this workflow's tools could only refuse. The operations workflow runs here, and plan mode drafts here.",
    });
  });

  test("a variant that requires a curated reading holds it on the engine's own grants", () => {
    const readingInvestigation = {
      ...partialLanguage,
      packs: {
        ...partialLanguage.packs,
        acmeread: {
          ...partialLanguage.packs.acmeread,
          variants: {
            ...partialLanguage.packs.acmeread.variants,
            investigation: { ...sqlInvestigation, requires: ["agent-readings"] },
          },
        },
      },
    } as const;
    const unread = {
      id: declaredEngine.id,
      grants: { ...declaredEngine.grants, agentReadings: [] },
      offers: declaredEngine.offers,
    };
    expect(workflowAvailability("agent", "investigation", declaredEngine, readingInvestigation)).toEqual({
      open: true,
      statementLanguage: ACMEREAD,
      variant: readingInvestigation.packs.acmeread.variants.investigation,
    });
    expect(workflowAvailability("agent", "investigation", unread, readingInvestigation)).toEqual({
      open: false,
      cause: "requirement-unmet",
      sentence: AGENT_READINGS_SENTENCE,
    });
  });

  test("the same variant opens once the engine holds the requirement, and plan mode is never refused", () => {
    const held = {
      ...partialLanguage,
      requirementEngines: { ...AGENT_REQUIREMENT_ENGINES, "sql-catalog": [declaredEngine.id] },
    } as const;
    expect(workflowAvailability("agent", "investigation", declaredEngine, held)).toEqual({
      open: true,
      statementLanguage: ACMEREAD,
      variant: partialLanguage.packs.acmeread.variants.investigation,
    });
    expect(workflowAvailability("planning", "query-optimization", declaredEngine, partialLanguage)).toEqual({
      open: true,
      statementLanguage: ACMEREAD,
      variant: null,
    });
  });

  /*
    An engine whose dialect composes a catalog read and no estimating plan: driven through tables that hold PostgreSQL in
    `sql-catalog` and out of `sql-composers`, so the case holds whichever shipped engines are in it.
  */
  const catalogOnly = {
    packs: BUNDLED_CLIENT_PACKS,
    requirementEngines: { ...AGENT_REQUIREMENT_ENGINES, "sql-catalog": ["postgres"], "sql-composers": [] },
  } as const;

  test.each(["investigation", "database-assessment", "data-analysis"] as const)(
    "%s opens on an engine that composes a catalog read and no estimating plan",
    (workflow) => {
      expect(workflowAvailability("agent", workflow, servedPostgres(), catalogOnly)).toEqual({
        open: true,
        statementLanguage: "sql",
        variant: requiredVariant("sql", workflow, BUNDLED_CLIENT_PACKS),
      });
    },
  );

  test("query-optimization stays refused there, with the sentence that says it needs an estimating plan", () => {
    expect(workflowAvailability("agent", "query-optimization", servedPostgres(), catalogOnly)).toEqual({
      open: false,
      cause: "requirement-unmet",
      sentence:
        "This workflow needs both a catalog read and an estimating plan, and agent mode has no verified composition of both for this engine, so this workflow's tools could only refuse. Workflows that need less still run here, the operations workflow among them, and plan mode drafts here.",
    });
  });

  // The same refusal on a shipped engine with a catalog read and no estimating plan was Db2's; its move into its
  // provider package took the last such legacy engine, so the tables above plant one.

  test("a statement workflow on an engine that composes no catalog read names what it lacks", () => {
    const neither = { ...catalogOnly, requirementEngines: { ...catalogOnly.requirementEngines, "sql-catalog": [] } };
    expect(workflowAvailability("agent", "investigation", servedPostgres(), neither)).toEqual({
      open: false,
      cause: "requirement-unmet",
      sentence:
        "Agent mode has no verified catalog composition for this engine, so this workflow's tools could only refuse. The operations workflow runs here, and plan mode drafts here.",
    });
  });

  /*
    An engine whose language would open a statement workflow but whose grants hold no agent execution: driven through
    PostgreSQL's served grants with agent execution taken away, since no shipped engine has a language and no review.
  */
  const postgres = servedPostgres();
  const unreviewedPostgres = {
    id: postgres.id,
    grants: { ...postgres.grants, agentExecution: false },
    offers: postgres.offers,
  };

  test("a statement workflow in agent mode on an engine the review record does not list is refused as not reviewed, though its language would open it", () => {
    for (const workflow of statementWorkflows) {
      expect(workflowAvailability("agent", workflow, unreviewedPostgres)).toEqual({
        open: false,
        cause: "not-reviewed",
      });
    }
  });

  test("plan mode and the operations workflow still open on such an engine", () => {
    expect(workflowAvailability("agent", "operations", unreviewedPostgres).open).toBe(true);
    for (const workflow of [...statementWorkflows, "operations"] as const) {
      expect(workflowAvailability("planning", workflow, unreviewedPostgres).open).toBe(true);
    }
  });

  test("notReviewedSentence names the engine and the ways forward that remain", () => {
    expect(notReviewedSentence("PostgreSQL", true)).toBe(
      "Agent mode runs statements only on the engines whose read-only statement path Studio has reviewed, and PostgreSQL is not one of them, so a run whose workflow sends a statement is not opened on it. The operations workflow runs here, and plan mode drafts here.",
    );
  });

  test("an SQL run persists only its engine, since sql and the SQL verifier are what absence reads as", () => {
    const open = workflowAvailability("agent", "query-optimization", servedPostgres(), servedTables());
    if (!open.open) throw new Error("refused");
    expect(persistedRunFacts("agent", "query-optimization", "postgres", open)).toEqual({ engine: "postgres" });
  });

  test("a run on an engine with no language persists only its engine", () => {
    for (const mode of ["agent", "planning"] as const) {
      const open = workflowAvailability(mode, "operations", closedAgentEngine());
      if (!open.open) throw new Error("refused");
      expect(persistedRunFacts(mode, "operations", CLOSED_ENGINE, open), mode).toEqual({ engine: CLOSED_ENGINE });
    }
  });

  test("another language persists itself, and an agent run its own verifier where it is not the SQL one", () => {
    const variant = { ...sqlInvestigation, verifier: "agent-database-assessment.1" } as const;
    const open = { open: true, statementLanguage: ACMEREAD, variant } as const;
    const engine = AGENT_PACKAGE_LANGUAGE;
    expect(persistedRunFacts("agent", "investigation", engine, open)).toEqual({
      engine,
      statementLanguage: ACMEREAD,
      verifier: "agent-database-assessment.1",
    });
    // A plan is judged by the planning rule whatever the variant says, so no verifier is written for it.
    expect(persistedRunFacts("planning", "investigation", engine, open)).toEqual({
      engine,
      statementLanguage: ACMEREAD,
    });
    // The SQL verifier is what an absent field reads as, so it is not written either.
    expect(persistedRunFacts("agent", "investigation", engine, { ...open, variant: sqlInvestigation })).toEqual({
      engine,
      statementLanguage: ACMEREAD,
    });
  });
});

describe("workflow availability on a package engine's record", () => {
  /**
   * The records of four admitted package engines: two with no register row, one requesting a statement language and
   * one requesting none, one whose row grants one reading and no language, and one whose row grants a language and no
   * agent execution.
   */
  function packageRecords() {
    const requesting = admittedFor("acme-requesting", admittedManifest("acmerequesting", withLoosestClaims));
    const silent = admittedFor("acme-silent", admittedManifest("acmesilent"));
    const reading = admittedFor("acme-reading", admittedManifest("acmereading", withLoosestClaims));
    const language = admittedFor("acme-language", admittedManifest("acmelanguage", withLoosestClaims));
    const register = parseGrantRegister(
      [
        packageRow(reading, "acmereading", { agentReadings: Object.freeze(["sessions"] as const) }),
        packageRow(language, "acmelanguage", { statementLanguage: "sql", agentExecution: false }),
      ],
      LEGACY_ENGINE_IDS,
    );
    const { engines } = composeServerCatalog([requesting, silent, reading, language], [], register);
    const record = (id: string) => {
      const engine = engines.get(id);
      if (engine === undefined) throw new Error(`the catalog holds no record of ${id}`);
      return engine;
    };
    return {
      requesting: record("acmerequesting"),
      silent: record("acmesilent"),
      reading: record("acmereading"),
      language: record("acmelanguage"),
    };
  }

  const AGENT_READINGS_REFUSAL: AgentWorkflowAvailability = {
    open: false,
    cause: "requirement-unmet",
    sentence:
      "Agent mode takes no operational reading on this engine: it offers agent mode none of the session, slow-query, table, index, storage or health readings, so the operations workflow's reading tool could only refuse. Plan mode drafts here.",
  };

  test("a package record's availability reads its grants: a language it requests and no row grants is not reviewed, one it requests none of has no adapter, and the operations workflow opens only on a granted reading", () => {
    const { requesting, silent, reading, language } = packageRecords();
    const statementWorkflows = ["investigation", "query-optimization", "database-assessment", "data-analysis"] as const;

    // Plan mode opens every workflow on every engine, under no variant where no language is granted.
    for (const engine of [requesting, silent, reading]) {
      for (const workflow of WORKFLOWS) {
        expect(workflowAvailability("planning", workflow, engine)).toEqual({
          open: true,
          statementLanguage: null,
          variant: null,
        });
      }
    }
    expect(workflowAvailability("planning", "investigation", language)).toEqual({
      open: true,
      statementLanguage: "sql",
      variant: requiredVariant("sql", "investigation", BUNDLED_CLIENT_PACKS),
    });

    for (const workflow of statementWorkflows) {
      expect(workflowAvailability("agent", workflow, requesting)).toEqual({ open: false, cause: "not-reviewed" });
      expect(workflowAvailability("agent", workflow, silent)).toEqual({ open: false, cause: "no-adapter" });
      expect(workflowAvailability("agent", workflow, reading)).toEqual({ open: false, cause: "not-reviewed" });
      expect(workflowAvailability("agent", workflow, language)).toEqual({ open: false, cause: "not-reviewed" });
    }
    for (const engine of [requesting, silent]) {
      expect(workflowAvailability("agent", "operations", engine)).toEqual(AGENT_READINGS_REFUSAL);
      expect(openWorkflows("agent", engine)).toEqual([]);
      expect(operationsWorkflowOpens(engine)).toBe(false);
    }
    expect(workflowAvailability("agent", "operations", reading)).toEqual({
      open: true,
      statementLanguage: null,
      variant: OPERATIONS_VARIANT,
    });
    expect(openWorkflows("agent", reading)).toEqual(["operations"]);
    expect(operationsWorkflowOpens(reading)).toBe(true);
    expect([...openWorkflows("planning", silent)]).toEqual([...WORKFLOWS]);
  });

  test("a package record granted agent execution opens no statement workflow in agent mode where its package takes no read-only execute, and its declared language's investigation where it does", () => {
    const executing = admittedFor("acme-executing", admittedManifest("acmeexecuting", withLoosestClaims));
    const unread = admittedFor("acme-executing-unread", admittedManifest("acmeexecutingunread", withLoosestClaims));
    // Granted sql and agent execution, its package honouring readOnly.
    const sqlRead = admittedFor(
      "acme-executing-read",
      admittedManifest("acmeexecutingread", withLoosestClaims, ["readOnly"]),
    );
    const register = parseGrantRegister(
      [
        packageRow(executing, "acmeexecuting", {
          statementLanguage: "sql",
          agentExecution: true,
          agentReadings: Object.freeze(["health"] as const),
        }),
        packageRow(unread, "acmeexecutingunread", { statementLanguage: "sql", agentExecution: true }),
        packageRow(sqlRead, "acmeexecutingread", {
          statementLanguage: "sql",
          agentExecution: true,
          readRootsRequired: false,
        }),
      ],
      LEGACY_ENGINE_IDS,
    );
    const { engines } = composeServerCatalog([executing, unread, sqlRead], [], register);
    const reading = engines.get("acmeexecuting");
    const silent = engines.get("acmeexecutingunread");
    if (reading === undefined || silent === undefined) throw new Error("the catalog holds no record of the packages");
    const statementWorkflows = ["investigation", "query-optimization", "database-assessment", "data-analysis"] as const;
    for (const engine of [reading, silent]) {
      // Vacuity: the row grants the language and agent execution, and the record offers no read-only statement session.
      expect(engine.grants).toMatchObject({ statementLanguage: "sql", agentExecution: true });
      expect(engine.offers.readOnlyStatements).toBe(false);
      for (const workflow of WORKFLOWS) {
        expect(workflowAvailability("planning", workflow, engine)).toEqual({
          open: true,
          statementLanguage: "sql",
          variant: requiredVariant("sql", workflow, BUNDLED_CLIENT_PACKS),
        });
      }
      for (const workflow of statementWorkflows) {
        expect(workflowAvailability("agent", workflow, engine)).toEqual({ open: false, cause: "no-statement-session" });
      }
    }
    expect(workflowAvailability("agent", "operations", reading)).toEqual({
      open: true,
      statementLanguage: "sql",
      variant: OPERATIONS_VARIANT,
    });
    expect(openWorkflows("agent", reading)).toEqual(["operations"]);
    expect(workflowAvailability("agent", "operations", silent)).toEqual(AGENT_READINGS_REFUSAL);
    expect(openWorkflows("agent", silent)).toEqual([]);

    // A package granted sql that takes a read-only execute meets the SQL variants' requirements, which hold on legacy
    // engines alone: every statement workflow is refused by the requirement it lacks.
    const read = engines.get("acmeexecutingread");
    if (read === undefined) throw new Error("the catalog holds no record of the package");
    expect(read.offers.readOnlyStatements).toBe(true);
    const unmet = new Set([
      "Agent mode has no verified catalog composition for this engine, so this workflow's tools could only refuse. The operations workflow runs here, and plan mode drafts here.",
      "This workflow needs both a catalog read and an estimating plan, and agent mode has no verified composition of both for this engine, so this workflow's tools could only refuse. Workflows that need less still run here, the operations workflow among them, and plan mode drafts here.",
    ]);
    for (const workflow of statementWorkflows) {
      const answer = workflowAvailability("agent", workflow, read);
      expect([workflow, answer.open, "cause" in answer && answer.cause]).toEqual([
        workflow,
        false,
        "requirement-unmet",
      ]);
      expect(unmet.has("sentence" in answer ? answer.sentence : ""), workflow).toBe(true);
    }

    // A package granted its own declared language: its investigation opens where its package takes a read-only
    // execute, under the declared variant of the language the installed catalog composes, and no other statement
    // workflow, which its language has no variant of; where its package takes none, none opens.
    expect(serverCatalogInstalled()).toBe(false);
    for (const honours of [["readOnly"], []]) {
      installServerCatalog(agentPackageLanguageCatalog({ honours }));
      try {
        const spoken = servedEngineRecord(AGENT_PACKAGE_LANGUAGE);
        const tables = servedAvailabilityTables();
        expect(spoken.offers.readOnlyStatements).toBe(honours.length > 0);
        if (honours.length === 0) {
          for (const workflow of statementWorkflows) {
            expect(workflowAvailability("agent", workflow, spoken, tables)).toEqual({
              open: false,
              cause: "no-statement-session",
            });
          }
          continue;
        }
        const acmeread = "acmeread" as AgentDeclaredLanguageId;
        expect(workflowAvailability("agent", "investigation", spoken, tables)).toEqual({
          open: true,
          statementLanguage: acmeread,
          variant: servedClientPacks()[acmeread].variants.investigation ?? null,
        });
        for (const workflow of ["query-optimization", "database-assessment", "data-analysis"] as const) {
          expect(workflowAvailability("agent", workflow, spoken, tables)).toMatchObject({
            open: false,
            cause: "no-variant",
          });
        }
      } finally {
        forgetServerCatalog();
      }
    }
  });

  test("the no-statement-session refusal names the engine and the operations workflow only where it opens", () => {
    const refusal =
      "Agent mode sends statements only through a read-only statement session, and the provider package of Acme takes no read-only execute, so Studio opens none on it.";
    expect(noStatementSessionSentence("Acme", true)).toBe(
      `${refusal} So a run whose workflow sends a statement is not opened on it. The operations workflow runs here, and plan mode drafts here.`,
    );
    expect(noStatementSessionSentence("Acme", false)).toBe(
      `${refusal} So a run whose workflow sends a statement is not opened on it. Plan mode drafts here.`,
    );
  });

  test("the not-reviewed refusal names the operations workflow only where it opens", () => {
    const { requesting, reading } = packageRecords();

    expect(notReviewedSentence("Acme", operationsWorkflowOpens(reading))).toBe(
      "Agent mode runs statements only on the engines whose read-only statement path Studio has reviewed, and Acme is not one of them, so a run whose workflow sends a statement is not opened on it. The operations workflow runs here, and plan mode drafts here.",
    );
    expect(notReviewedSentence("Acme", operationsWorkflowOpens(requesting))).toBe(
      "Agent mode runs statements only on the engines whose read-only statement path Studio has reviewed, and Acme is not one of them, so a run whose workflow sends a statement is not opened on it. Plan mode drafts here.",
    );
  });
});
