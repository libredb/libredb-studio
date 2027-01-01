import { describe, expect, test } from "bun:test";
import { parseGrantRegister } from "@/lib/grant-register";
import {
  type AgentAvailabilityTables,
  type AgentModuleLanguageId,
  persistedRunFacts,
} from "@/lib/agent/agent-manifest";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import {
  type AgentGoalVerifierId,
  hasGoalRule,
  RETIRED_GOAL_VERIFIERS,
  withheldGoalRule,
} from "@/lib/agent/goal-verifier";
import { RETIRED_STATEMENT_LANGUAGES } from "@/lib/agent/languages/client";
import {
  type AgentRunHeaderRefusal,
  type AgentRunHeaderVocabulary,
  RUN_HEADER_REASON_VERB,
  RUN_HEADER_VOCABULARY,
  runHeaderRefusal,
} from "@/lib/agent/run-ledger-ids";
import { AGENT_WORKFLOW_PRESENTS_ANSWER, type AgentRunMode, type AgentRunWorkflowType } from "@/lib/agent/types";
import { forgetServerCatalog, installServerCatalog, serverCatalogInstalled } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { acmereadData, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { publishedPackageAgentLanguages, publishedPackageGoalVerifiers } from "../../../helpers/published-engines";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  declaredLanguageSha256,
  packageRow,
  withCatalog,
  withLoosestClaims,
  withStatementLanguageData,
} from "../../../helpers/package-catalog";
import {
  BUNDLED_CLIENT_PACKS,
  DECLARED_AGENT_LANGUAGES,
  workflowAvailability,
} from "../../../helpers/bundled-agent-registry";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../../helpers/served-subjects";

/** The published server catalog: every engine its listed provider packages serve. */
const PUBLISHED = publishedServerCatalog();

/** The published engines whose records grant agent execution and no operational reading, in the catalog's order. */
const WITHOUT_READINGS = nonEmptySubjects(
  "the published engines granted agent execution and no reading",
  [...PUBLISHED.engines.values()]
    .filter(({ grants }) => grants.agentExecution && grants.agentReadings.length === 0)
    .map(({ id }) => id),
);

/**
 * A run header persists three ids this build resolves (FND-1): the statement language the run is written in, the
 * workflow it was opened for, and the goal rule it is judged by. An agent-mode header also needs its workflow's variant
 * on its language, so the pair of the two is resolved too. These tests pin the one check of all of them, and the census
 * that keeps every language and verifier a header can carry either live or retired by name, and every agent-mode
 * language and workflow pair a header can carry still resolvable.
 */

/* Total over the module language ids, so the compiler fails here when a module language is added without a row. */
const LIVE_MODULE_LANGUAGES: Readonly<Record<AgentModuleLanguageId, true>> = {
  sql: true,
};

/**
 * The catalog serving a planted package engine of the declared language `acmeread`, which holds no variant of the query
 * optimization or the database assessment workflow: no module language but SQL is left since LibreDB's libredbkv became
 * its provider package's data (#3182), so the headers of a language without a variant are read under it.
 */
const withoutVariants = () => mcpPackageLanguageCatalog({ id: "acmeledger", data: acmereadData() });

/** Every language this build holds: the module languages, then each one a shipped declaration states as data. */
const LIVE_LANGUAGES: Readonly<Record<string, true>> = {
  ...LIVE_MODULE_LANGUAGES,
  ...Object.fromEntries(DECLARED_AGENT_LANGUAGES.map(({ id }) => [id, true])),
};

/** The verifiers a run can still be judged by: every id with a rule. */
const JUDGED_VERIFIERS: readonly AgentGoalVerifierId[] = [
  "agent-investigation.1",
  "agent-investigation.2",
  "agent-query-optimization.3",
  "agent-database-assessment.1",
  "agent-operations.2",
  "agent-data-analysis.1",
];

const RETIRED_VERIFIERS: readonly AgentGoalVerifierId[] = [
  "agent-query-optimization.1",
  "agent-query-optimization.2",
  "agent-operations.1",
];

/**
 * Every statement language a header has ever been able to carry, measured from the history of `persistedRunFacts`
 * (every live id but `sql`, which is persisted as absence). Frozen on purpose: an id leaves this list never, and an id
 * that leaves the live set has to move to `RETIRED_STATEMENT_LANGUAGES`, or ledgers that carry it would read as unknown.
 */
const PERSISTED_STATEMENT_LANGUAGES: readonly string[] = [
  "kubectl",
  "mongo",
  "libredbkv",
  "influxql",
  "weaviateapi",
  "qdrantapi",
  "cypher",
  "milvusrpc",
  "rediscli",
  "etcdctl",
  "oxiacli",
  "rabbitread",
  "kafkaread",
  "s3api",
  "fsquery",
  "snmpget",
  "netconfrpc",
  "modbusread",
  "promql",
  "opcuaread",
  "mtconnectread",
  "mqttread",
  "sparkplugread",
];

/**
 * Every goal verifier a header has ever been able to carry, measured the same way. Every agent run's is written
 * since #3889; before it, a rule the workflow's SQL variant named was left out. Frozen for the same reason: a persisted verifier keeps its rule, and a changed rule takes a
 * new id, appended here.
 */
const PERSISTED_GOAL_VERIFIERS: readonly string[] = [
  "agent-query-optimization-kubectl.1",
  "agent-database-assessment-kubectl.1",
  "agent-query-optimization-mongo.1",
  "agent-query-optimization-mongo.2",
  "agent-database-assessment-mongo.1",
  "agent-investigation.1",
  "agent-investigation.2",
  "agent-query-optimization.3",
  "agent-database-assessment.1",
  "agent-operations.2",
  "agent-data-analysis.1",
];

/**
 * Every agent-mode pair of statement language and workflow a header has ever been able to carry, measured the same way
 * (`sql` stands for the absent language). Frozen and append-only for the same reason: a header that names a pair is
 * read only while the pair has a variant, so a variant a header can name is never dropped.
 */
const PERSISTED_AGENT_PAIRS: readonly (readonly [language: string, workflow: string])[] = [
  ["cypher", "data-analysis"],
  ["cypher", "investigation"],
  ["cypher", "operations"],
  ["etcdctl", "investigation"],
  ["etcdctl", "operations"],
  ["fsquery", "investigation"],
  ["fsquery", "operations"],
  ["influxql", "data-analysis"],
  ["influxql", "investigation"],
  ["influxql", "operations"],
  ["kafkaread", "investigation"],
  ["kafkaread", "operations"],
  ["kubectl", "data-analysis"],
  ["kubectl", "database-assessment"],
  ["kubectl", "investigation"],
  ["kubectl", "operations"],
  ["kubectl", "query-optimization"],
  ["libredbkv", "data-analysis"],
  ["libredbkv", "investigation"],
  ["libredbkv", "operations"],
  ["milvusrpc", "investigation"],
  ["milvusrpc", "operations"],
  ["modbusread", "investigation"],
  ["modbusread", "operations"],
  ["mongo", "data-analysis"],
  ["mongo", "database-assessment"],
  ["mongo", "investigation"],
  ["mongo", "operations"],
  ["mongo", "query-optimization"],
  ["mqttread", "investigation"],
  ["mqttread", "operations"],
  ["mtconnectread", "investigation"],
  ["mtconnectread", "operations"],
  ["netconfrpc", "investigation"],
  ["netconfrpc", "operations"],
  ["opcuaread", "investigation"],
  ["opcuaread", "operations"],
  ["oxiacli", "investigation"],
  ["oxiacli", "operations"],
  ["promql", "data-analysis"],
  ["promql", "investigation"],
  ["promql", "operations"],
  ["qdrantapi", "investigation"],
  ["qdrantapi", "operations"],
  ["rabbitread", "investigation"],
  ["rabbitread", "operations"],
  ["rediscli", "investigation"],
  ["rediscli", "operations"],
  ["s3api", "investigation"],
  ["s3api", "operations"],
  ["snmpget", "investigation"],
  ["snmpget", "operations"],
  ["sparkplugread", "investigation"],
  ["sparkplugread", "operations"],
  ["sql", "data-analysis"],
  ["sql", "database-assessment"],
  ["sql", "investigation"],
  ["sql", "operations"],
  ["sql", "query-optimization"],
  ["weaviateapi", "investigation"],
  ["weaviateapi", "operations"],
];

function pairKey(language: string, workflow: string): string {
  return `${language}/${workflow}`;
}

/**
 * What `persistedRunFacts` can write today, through the availability production opens a run under: every published
 * engine's record with the availability tables the server reads under the published catalog, every workflow, both
 * modes, keeping only the availabilities that open.
 */
function persistableIds(): {
  readonly languages: ReadonlySet<string>;
  readonly verifiers: ReadonlySet<string>;
  readonly agentPairs: ReadonlySet<string>;
} {
  const languages = new Set<string>();
  const verifiers = new Set<string>();
  const agentPairs = new Set<string>();
  const workflows = Object.keys(AGENT_WORKFLOW_PRESENTS_ANSWER) as AgentRunWorkflowType[];
  installServerCatalog(PUBLISHED);
  let tables: AgentAvailabilityTables;
  try {
    tables = servedAvailabilityTables();
  } finally {
    forgetServerCatalog();
  }
  for (const record of nonEmptySubjects("the published catalog's engines", [...PUBLISHED.engines.values()])) {
    const engine = Object.freeze({ id: record.id, grants: record.grants, offers: record.offers });
    for (const mode of ["agent", "planning"] as const satisfies readonly AgentRunMode[]) {
      for (const workflow of workflows) {
        const availability = workflowAvailability(mode, workflow, engine, tables);
        if (!availability.open) continue;
        const facts = persistedRunFacts(mode, record.id, availability);
        if (facts.statementLanguage !== undefined) languages.add(facts.statementLanguage);
        if (facts.verifier !== undefined) verifiers.add(facts.verifier);
        if (mode === "agent") agentPairs.add(pairKey(facts.statementLanguage ?? "sql", workflow));
      }
    }
  }
  return { languages, verifiers, agentPairs };
}

const AGENT = { mode: "agent" } as const;

/**
 * The first shipped engine whose grants hold an agent reading and a statement language, with that language, read at run
 * time: the engine the operations header cases read a reading on, under the published catalog, and craft one without. A
 * legacy engine stood here until LibreDB, the last, moved into its provider package (#3182).
 */
const READING_ENGINE: { readonly id: string; readonly language: string } = (() => {
  const engine = shippedEngines().find(
    ({ grants }) => grants.agentReadings.length > 0 && grants.statementLanguage !== null,
  );
  if (engine === undefined || engine.grants.statementLanguage === null) {
    throw new Error("no shipped engine's grants hold an agent reading and a statement language");
  }
  return { id: engine.id, language: engine.grants.statementLanguage };
})();

describe("runHeaderRefusal", () => {
  test("a header that names neither id is readable", () => {
    expect(runHeaderRefusal(AGENT)).toBeNull();
  });

  test.each(Object.keys(LIVE_LANGUAGES))("every statement language this build holds is readable (%s)", (id) => {
    expect(runHeaderRefusal({ ...AGENT, statementLanguage: id })).toBeNull();
  });

  test.each(JUDGED_VERIFIERS)("every verifier goalOf judges is readable (%s)", (id) => {
    expect(runHeaderRefusal({ ...AGENT, verifier: id })).toBeNull();
  });

  test.each([
    ["cobol", '"cobol"'],
    ["Mongo", '"Mongo"'],
    [" mongo", '" mongo"'],
    ["", '""'],
    ["constructor", '"constructor"'],
    ["__proto__", '"__proto__"'],
    ["toString", '"toString"'],
  ])("a statement language this build does not hold is refused as unknown, by its quoted id (%p)", (id, quoted) => {
    expect(runHeaderRefusal({ ...AGENT, statementLanguage: id })).toEqual({
      field: "statementLanguage",
      reason: "unknown",
      id,
      named: `the statement language ${quoted}`,
      sentence: `This answer was written in the query language ${quoted}, which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
    });
  });

  test("a statement language the vocabulary holds as retired is refused as retired", () => {
    const vocabulary: AgentRunHeaderVocabulary = {
      ...RUN_HEADER_VOCABULARY,
      isLanguage: (id) => id !== "kubectl" && RUN_HEADER_VOCABULARY.isLanguage(id),
      retiredLanguages: new Set(["kubectl"]),
    };
    expect(runHeaderRefusal({ ...AGENT, statementLanguage: "kubectl" }, vocabulary)).toEqual({
      field: "statementLanguage",
      reason: "retired",
      id: "kubectl",
      named: 'the statement language "kubectl"',
      sentence:
        'This answer was written in the query language "kubectl", which this LibreDB Studio has retired. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.',
    });
  });

  test.each(RETIRED_VERIFIERS)("each retired verifier is refused as retired (%s)", (id) => {
    expect(runHeaderRefusal({ ...AGENT, verifier: id })).toEqual({
      field: "verifier",
      reason: "retired",
      id,
      named: `the goal rule "${id}"`,
      sentence: `This answer is checked by the rule "${id}", which this LibreDB Studio has retired. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
    });
  });

  test.each(["agent-nonexistent.1", "agent-planning.1", "toString"])(
    "a verifier no rule judges is refused as unknown on an agent-mode header (%s)",
    (id) => {
      expect(runHeaderRefusal({ ...AGENT, verifier: id })).toEqual({
        field: "verifier",
        reason: "unknown",
        id,
        named: `the goal rule "${id}"`,
        sentence: `This answer is checked by the rule "${id}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
      });
    },
  );

  test.each(["agent-planning.1", "agent-planning.2", "agent-nonexistent.1"])(
    "a planning header's verifier is not checked, because a plan is judged by the planning rule whatever it names (%s)",
    (id) => {
      expect(runHeaderRefusal({ mode: "planning", verifier: id })).toBeNull();
    },
  );

  test.each([
    ["agent", "acmeread", "query-optimization"],
    ["agent", "acmeread", "database-assessment"],
  ] as const)(
    "in %s mode, a header whose workflow this build holds no variant of for its language is refused as unknown (%s, %s)",
    async (mode, language, workflow) => {
      const refusal = await withCatalog(withoutVariants(), () =>
        runHeaderRefusal({ mode, statementLanguage: language, workflowType: workflow }),
      );
      expect(refusal).toEqual({
        field: "workflowType",
        reason: "unknown",
        id: workflow,
        named: `the workflow "${workflow}" in the statement language "${language}"`,
        sentence: `This question is of the kind "${workflow}" in the query language "${language}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
      });
    },
  );

  test.each(["agent", "planning"] as const)(
    "in %s mode, a header whose workflow this build does not hold is refused as unknown, whatever its language",
    (mode) => {
      expect(runHeaderRefusal({ mode, workflowType: "schema-review" })).toEqual({
        field: "workflowType",
        reason: "unknown",
        id: "schema-review",
        named: 'the workflow "schema-review"',
        sentence:
          'This question is of the kind "schema-review", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.',
      });
    },
  );

  test.each(["toString", "constructor", ""])("a workflow that is a prototype key or empty is unknown (%p)", (id) => {
    expect(runHeaderRefusal({ ...AGENT, workflowType: id })?.field).toBe("workflowType");
  });

  test("a planning header whose language has no variant of a workflow this build holds is readable", async () => {
    const refusal = await withCatalog(withoutVariants(), () =>
      runHeaderRefusal({ mode: "planning", statementLanguage: "acmeread", workflowType: "query-optimization" }),
    );
    expect(refusal).toBeNull();
  });

  test("an agent-mode header with no workflow reads as the default workflow, which every language holds", async () => {
    const refusal = await withCatalog(withoutVariants(), () =>
      runHeaderRefusal({ ...AGENT, statementLanguage: "acmeread" }),
    );
    expect(refusal).toBeNull();
  });

  test("an agent-mode header whose verifier is present still needs its variant", async () => {
    const refusal = await withCatalog(withoutVariants(), () =>
      runHeaderRefusal({
        ...AGENT,
        statementLanguage: "acmeread",
        workflowType: "query-optimization",
        verifier: "agent-query-optimization.3",
      }),
    );
    expect(refusal?.field).toBe("workflowType");
  });

  test("the language is named before the workflow, and the workflow before the verifier", () => {
    expect(runHeaderRefusal({ ...AGENT, statementLanguage: "cobol", workflowType: "schema-review" })?.field).toBe(
      "statementLanguage",
    );
    expect(runHeaderRefusal({ ...AGENT, workflowType: "schema-review", verifier: "agent-nonexistent.1" })?.field).toBe(
      "workflowType",
    );
  });

  test("the language is named first when both are refused", () => {
    expect(runHeaderRefusal({ ...AGENT, statementLanguage: "cobol", verifier: "agent-nonexistent.1" })).toMatchObject({
      field: "statementLanguage",
      id: "cobol",
    });
  });

  test.each([
    ["agent", "acmefoo", '"acmefoo"'],
    ["planning", "acmefoo", '"acmefoo"'],
    ["agent", "constructor", '"constructor"'],
    ["planning", "Postgres", '"Postgres"'],
  ] as const)(
    "a header naming an engine that is not a type id is refused by name in every mode (%s, %s)",
    (mode, engine, quoted) => {
      expect(runHeaderRefusal({ mode, engine })).toEqual({
        field: "engine",
        reason: "unknown",
        id: engine,
        named: `the engine ${quoted}`,
        sentence: `This answer was read from the engine ${quoted}, which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
      });
    },
  );

  test.each([...WITHOUT_READINGS])(
    "an agent-mode operations header on an engine that offers no reading is refused by name (%s)",
    async (engine) => {
      await withCatalog(PUBLISHED, () => {
        expect(runHeaderRefusal({ ...AGENT, workflowType: "operations", engine })).toEqual({
          field: "workflowType",
          reason: "unknown",
          id: "operations",
          named: `the workflow "operations" on the engine "${engine}"`,
          sentence: `This question is of the kind "operations" on the engine "${engine}", and this LibreDB Studio has no reading of that engine for the agent. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
        });
      });
    },
  );

  test("a planning operations header on such an engine is read", async () => {
    // The reading engine's record, crafted to offer agent mode no reading.
    const { id } = READING_ENGINE;
    await withCatalog(craftedCatalog({ [id]: { agentReadings: [] } }), () => {
      expect(runHeaderRefusal({ ...AGENT, workflowType: "operations", engine: id })?.field).toBe("workflowType");
      expect(runHeaderRefusal({ mode: "planning", workflowType: "operations", engine: id })).toBeNull();
    });
  });

  test("an agent-mode header on an engine that offers no reading is read for a workflow other than operations", async () => {
    // The reading engine's record, crafted to offer agent mode no reading.
    const { id, language } = READING_ENGINE;
    await withCatalog(craftedCatalog({ [id]: { agentReadings: [] } }), () => {
      expect(runHeaderRefusal({ ...AGENT, workflowType: "operations", engine: id })?.field).toBe("workflowType");
      expect(runHeaderRefusal({ ...AGENT, statementLanguage: language, engine: id })).toBeNull();
    });
  });

  test("an agent-mode operations header on an engine that offers a reading is read", async () => {
    const { id, language } = READING_ENGINE;
    await withCatalog(publishedServerCatalog(), () => {
      expect(
        runHeaderRefusal({ ...AGENT, statementLanguage: language, workflowType: "operations", engine: id }),
      ).toBeNull();
    });
  });

  test.each([
    ["a newline", "co\nbol", '"co\\nbol"'],
    ["U+2028", "co\u2028bol", '"co\\u2028bol"'],
  ])("the sentence quotes %s escaped, on one line", (_name, id, quoted) => {
    const refusal = runHeaderRefusal({ ...AGENT, statementLanguage: id });
    expect(refusal?.id).toBe(id);
    expect(refusal?.sentence).toContain(`query language ${quoted}, which`);
    expect(refusal?.sentence).not.toMatch(/[\n\u2028]/);
  });
});

describe("the ids a run header can carry", () => {
  const persistable = persistableIds();

  test("every statement language persistedRunFacts can write is on the persisted list", () => {
    const missing = [...persistable.languages].filter((id) => !PERSISTED_STATEMENT_LANGUAGES.includes(id));
    // A new statement language is appended to PERSISTED_STATEMENT_LANGUAGES, so the day it is removed the census
    // asks for its tombstone in RETIRED_STATEMENT_LANGUAGES.
    expect(missing).toEqual([]);
  });

  test("every persisted statement language is live or retired", () => {
    // Live is bundled, or stated by a package Studio ships in its bundled providers directory, which the server
    // composes when it admits the package.
    const published = publishedPackageAgentLanguages();
    const lost = PERSISTED_STATEMENT_LANGUAGES.filter(
      (id) =>
        !Object.hasOwn(BUNDLED_CLIENT_PACKS, id) && !published.includes(id) && !RETIRED_STATEMENT_LANGUAGES.has(id),
    );
    // A language whose pack is removed keeps its id in RETIRED_STATEMENT_LANGUAGES, so its ledgers are named as retired.
    expect(lost).toEqual([]);
  });

  test("every verifier persistedRunFacts can write is on the persisted list", () => {
    const missing = [...persistable.verifiers].filter((id) => !PERSISTED_GOAL_VERIFIERS.includes(id));
    // A new family verifier is appended to PERSISTED_GOAL_VERIFIERS, which then holds it to its rule.
    expect(missing).toEqual([]);
  });

  test("a persisted verifier keeps its rule and is never retired, but a module language's that left with its move", () => {
    // A rule a bundled package's curated reading states resolves once the server admits that package, so the rules of
    // this process, which admits none, are asked only of the verifiers no listed package states.
    // MongoDB's optimization verifier left with the mongo language's module when MongoDB moved into its provider
    // package, which states the language as data and no reading: a stored run that names it is read with its goal
    // verdict withheld (`withheldGoalRule`), as a run of a withdrawn reading is. Its language is a published package's.
    const leftWithAMove = ["agent-query-optimization-mongo.1"];
    expect(leftWithAMove.filter((id) => hasGoalRule(id))).toEqual([]);
    expect(publishedPackageAgentLanguages()).toContain("mongo");
    const published = publishedPackageGoalVerifiers();
    const lost = PERSISTED_GOAL_VERIFIERS.filter(
      (id) =>
        !published.includes(id) &&
        ((!hasGoalRule(id) && !leftWithAMove.includes(id)) || RETIRED_GOAL_VERIFIERS.has(id as never)),
    );
    // A verifier a header can carry keeps its rule; a changed rule takes a new id.
    expect(lost).toEqual([]);
  });

  test("the retired verifiers are the three retired before any header carried a verifier, and none has a rule", () => {
    expect([...RETIRED_GOAL_VERIFIERS].sort()).toEqual([...RETIRED_VERIFIERS].sort());
    expect(RETIRED_VERIFIERS.filter((id) => hasGoalRule(id))).toEqual([]);
  });

  test("every agent-mode pair persistedRunFacts can write is on the persisted list", () => {
    const listed = new Set(PERSISTED_AGENT_PAIRS.map(([language, workflow]) => pairKey(language, workflow)));
    const missing = [...persistable.agentPairs].filter((pair) => !listed.has(pair));
    // A new variant is appended to PERSISTED_AGENT_PAIRS, which then holds the header that names it readable.
    expect(missing).toEqual([]);
  });

  test("every persisted agent-mode pair is still read by the header check", () => {
    // A pair whose language a bundled package states is read only once the server admits that package, so the header
    // check of this process, which admits none, is asked only of the bundled languages' pairs. A package's pairs are
    // measured at its switch: MongoDB's database-assessment pair is refused since its move, a recorded gap.
    const published = publishedPackageAgentLanguages();
    const lost = PERSISTED_AGENT_PAIRS.filter(
      ([language, workflow]) =>
        !published.includes(language) &&
        runHeaderRefusal({
          mode: "agent",
          ...(language === "sql" ? {} : { statementLanguage: language }),
          workflowType: workflow,
        }) !== null,
    ).map(([language, workflow]) => pairKey(language, workflow));
    // A variant a header can name keeps existing; dropping it would refuse every ledger that names the pair.
    expect(lost).toEqual([]);
  });

  test("no id is both live and retired", () => {
    expect([...RETIRED_STATEMENT_LANGUAGES].filter((id) => Object.hasOwn(BUNDLED_CLIENT_PACKS, id))).toEqual([]);
    expect([...RETIRED_GOAL_VERIFIERS].filter((id) => hasGoalRule(id))).toEqual([]);
  });

  test("no statement language has been retired yet", () => {
    // Pins today's set, so the first retirement is a visible change here; a PR that retires a language updates this.
    expect(RETIRED_STATEMENT_LANGUAGES.size).toBe(0);
  });

  test("the verifier rule check holds no prototype key", () => {
    for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(hasGoalRule(id)).toBe(false);
    }
  });
});

describe("the engine a run header names, read against the installed catalog", () => {
  /** The refusal of a header naming `engine`, which this build's installed catalog does not serve. */
  const unknownEngine = (engine: string): AgentRunHeaderRefusal => ({
    field: "engine",
    reason: "unknown",
    id: engine,
    named: `the engine "${engine}"`,
    sentence: `This answer was read from the engine "${engine}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
  });

  test("a run header naming an engine the installed catalog serves is read; one naming an engine it no longer serves is history, refused for a new step by name", async () => {
    const rowed = admittedFor("acme-rowed", admittedManifest("acmerowed", withLoosestClaims));
    const bare = admittedFor("acme-bare", admittedManifest("acmebare"));
    const register = parseGrantRegister(
      [packageRow(rowed, "acmerowed", { agentReadings: Object.freeze(["sessions"] as const) })],
      [],
    );
    const operations = { mode: "agent", workflowType: "operations" } as const;

    // With nothing installed, no engine is served since LibreDB, the last legacy engine, moved into its provider package
    // (#3182): its id and a package's engine are unknown alike.
    expect(runHeaderRefusal({ ...operations, engine: "libredb" })).toEqual(unknownEngine("libredb"));
    expect(runHeaderRefusal({ mode: "planning", engine: "acmerowed" })).toEqual(unknownEngine("acmerowed"));

    await withCatalog(composeServerCatalog([rowed, bare], [], register), () => {
      expect(runHeaderRefusal({ mode: "planning", engine: "acmerowed" })).toBeNull();
      expect(runHeaderRefusal({ mode: "planning", workflowType: "operations", engine: "acmebare" })).toBeNull();
      // An agent-mode operations header is read only where the engine's row grants a reading.
      expect(runHeaderRefusal({ ...operations, engine: "acmerowed" })).toBeNull();
      expect(runHeaderRefusal({ ...operations, engine: "acmebare" })).toEqual({
        field: "workflowType",
        reason: "unknown",
        id: "operations",
        named: 'the workflow "operations" on the engine "acmebare"',
        sentence:
          'This question is of the kind "operations" on the engine "acmebare", and this LibreDB Studio has no reading of that engine for the agent. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.',
      });
      // A legacy engine was served beside the packages until LibreDB's move: no catalog serves one since (backlog PP398).
    });

    // A catalog that no longer serves the engine: its package removed, or refused when the server started.
    const refused = [
      { name: "acme-rowed", version: "1.0.0", engines: ["acmerowed"], code: "PROVIDER_DIGEST_MISMATCH" },
    ];
    for (const catalog of [
      composeServerCatalog([bare], [], register),
      composeServerCatalog([bare], refused, register),
    ]) {
      await withCatalog(catalog, () => {
        expect(runHeaderRefusal({ mode: "planning", engine: "acmerowed" })).toEqual(unknownEngine("acmerowed"));
        expect(runHeaderRefusal({ ...operations, engine: "acmerowed" })).toEqual(unknownEngine("acmerowed"));
        expect(runHeaderRefusal({ mode: "planning", engine: "acmebare" })).toBeNull();
      });
    }
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("a run of an engine that is not in use says so, also where its statement language left with the engine", async () => {
    const data = acmereadData();
    const manifest = admittedManifest("acmespoken", (declared) => {
      declared.agent = { statementLanguage: data.name };
      withStatementLanguageData(declared, data);
    });
    const spoken = admittedFor("acme-spoken", manifest);
    const notInUse: AgentRunHeaderRefusal = {
      field: "engine",
      reason: "not-in-use",
      id: "acmespoken",
      named: 'the engine "acmespoken"',
      sentence:
        'This answer was read from the engine "acmespoken", which this LibreDB Studio does not have in use. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.',
    };
    expect(RUN_HEADER_REASON_VERB["not-in-use"]).toBe("does not have in use");
    await withCatalog(
      composeServerCatalog([spoken], [], parseGrantRegister([], []), [], () => false),
      () => {
        expect(runHeaderRefusal({ mode: "planning", engine: "acmespoken" })).toEqual(notInUse);
        for (const mode of ["planning", "agent"]) {
          expect(
            runHeaderRefusal({
              mode,
              engine: "acmespoken",
              statementLanguage: data.name,
              workflowType: "investigation",
            }),
          ).toEqual(notInUse);
        }
      },
    );
  });

  test("a run header naming a package language the installed catalog composes is read; one it no longer composes is history, refused for a new step by name", async () => {
    const data = acmereadData();
    const manifest = admittedManifest("acmespoken", (declared) => {
      declared.agent = { statementLanguage: data.name };
      withStatementLanguageData(declared, data);
    });
    const spoken = admittedFor("acme-spoken", manifest);
    const granted = parseGrantRegister(
      [
        packageRow(spoken, "acmespoken", {
          statementLanguage: data.name,
          languageSha256: declaredLanguageSha256(manifest),
          agentExecution: true,
        }),
      ],
      [],
    );
    const header = { statementLanguage: data.name, workflowType: "investigation", engine: "acmespoken" } as const;
    const unknownLanguage: AgentRunHeaderRefusal = {
      field: "statementLanguage",
      reason: "unknown",
      id: data.name,
      named: `the statement language "${data.name}"`,
      sentence: `This answer was written in the query language "${data.name}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
    };

    await withCatalog(composeServerCatalog([spoken], [], granted), () => {
      expect(runHeaderRefusal({ mode: "planning", ...header })).toBeNull();
      expect(runHeaderRefusal({ mode: "agent", ...header })).toBeNull();
      // A workflow the language has no variant of is read in plan mode and refused, by the pair, in agent mode.
      expect(runHeaderRefusal({ mode: "planning", ...header, workflowType: "query-optimization" })).toBeNull();
      expect(runHeaderRefusal({ mode: "agent", ...header, workflowType: "query-optimization" })).toEqual({
        field: "workflowType",
        reason: "unknown",
        id: "query-optimization",
        named: `the workflow "query-optimization" in the statement language "${data.name}"`,
        sentence: `This question is of the kind "query-optimization" in the query language "${data.name}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
      });
    });

    // The catalog no longer composes the language: nothing installed, or the same package with no row granting it.
    expect(runHeaderRefusal({ mode: "planning", ...header })).toEqual(unknownLanguage);
    await withCatalog(composeServerCatalog([spoken], [], parseGrantRegister([], [])), () => {
      expect(runHeaderRefusal({ mode: "planning", ...header })).toEqual(unknownLanguage);
      expect(runHeaderRefusal({ mode: "agent", ...header })).toEqual(unknownLanguage);
    });
    expect(serverCatalogInstalled()).toBe(false);
  });
});

describe("the goal rule a run header names, stated by a provider package's curated reading", () => {
  const LANGUAGE = "acmeread";
  const ENGINE = "acmejudged";
  const HELD = `agent-database-assessment-${LANGUAGE}.1`;
  const header = {
    mode: "agent",
    statementLanguage: LANGUAGE,
    workflowType: "database-assessment",
    verifier: HELD,
    engine: ENGINE,
  } as const;
  /**
   * This build's vocabulary with every agent-mode workflow given a variant on every language, so the cases that read
   * it are about the verifier alone, whether or not the served language states the reading whose workflow it is.
   */
  const VARIANTS: AgentRunHeaderVocabulary = { ...RUN_HEADER_VOCABULARY, hasVariant: () => true };
  const stating = (reading: boolean) =>
    mcpPackageLanguageCatalog({
      id: ENGINE,
      data: reading
        ? acmereadReadingData(LANGUAGE, "run_acmejudged_read")
        : acmereadData(LANGUAGE, "run_acmejudged_read"),
    });
  const unknownVerifier = (id: string): AgentRunHeaderRefusal => ({
    field: "verifier",
    reason: "unknown",
    id,
    named: `the goal rule "${id}"`,
    sentence: `This answer is checked by the rule "${id}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
  });

  test("a header naming a declared verifier resolves while its language is served and is refused by name when it is not", async () => {
    await withCatalog(stating(true), () => {
      expect(RUN_HEADER_VOCABULARY.isVerifier(HELD)).toBe(true);
      expect(runHeaderRefusal(header, VARIANTS)).toBeNull();
    });
    // Nothing installed: no served record grants the language, so the header is refused by its language, first.
    expect(runHeaderRefusal(header, VARIANTS)).toEqual({
      field: "statementLanguage",
      reason: "unknown",
      id: LANGUAGE,
      named: `the statement language "${LANGUAGE}"`,
      sentence: `This answer was written in the query language "${LANGUAGE}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
    });
  });

  test("a stored run whose provider package no longer states its declared verifier is read, its goal verdict withheld", async () => {
    // The package's language is still served and states no reading, so no rule resolves the verifier its run stored,
    // and the reading's workflow has no variant on the language: this build's own vocabulary, no variant stub.
    await withCatalog(stating(false), () => {
      expect(RUN_HEADER_VOCABULARY.isVerifier(HELD)).toBe(false);
      expect(RUN_HEADER_VOCABULARY.hasVariant(LANGUAGE, header.workflowType)).toBe(false);
      expect(runHeaderRefusal(header)).toBeNull();
      expect(runHeaderRefusal(header, VARIANTS)).toBeNull();
      const run = { ...header, statementLanguage: LANGUAGE as never, verifier: HELD as AgentGoalVerifierId };
      expect(withheldGoalRule(run)).toBe(HELD as AgentGoalVerifierId);
      // Plan mode judges a run by the planning rule whatever its header names, so nothing is withheld there.
      expect(withheldGoalRule({ ...run, mode: "planning" })).toBeNull();
    });
    await withCatalog(stating(true), () => {
      expect(withheldGoalRule({ ...header, statementLanguage: LANGUAGE as never, verifier: HELD as never })).toBeNull();
    });
  });

  test("a reading's workflow with no variant on its language is refused by the pair unless its verifier is a withdrawn reading's rule", async () => {
    const unknownPair: AgentRunHeaderRefusal = {
      field: "workflowType",
      reason: "unknown",
      id: header.workflowType,
      named: `the workflow "${header.workflowType}" in the statement language "${LANGUAGE}"`,
      sentence: `This question is of the kind "${header.workflowType}" in the query language "${LANGUAGE}", which this LibreDB Studio does not have. It is kept as it was, and this LibreDB Studio does not open, continue or stop it.`,
    };
    await withCatalog(stating(false), () => {
      const { verifier: _verifier, ...unjudged } = header;
      expect(runHeaderRefusal(unjudged)).toEqual(unknownPair);
      for (const verifier of [
        "agent-database-assessment-acmeother.1",
        `agent-query-optimization-${LANGUAGE}.1`,
        `agent-database-assessment-${LANGUAGE}.0`,
        "agent-investigation.9",
      ]) {
        expect(runHeaderRefusal({ ...header, verifier }), verifier).toEqual(unknownPair);
      }
      // Plan mode reads no variant, so the pair is never asked of a plan.
      expect(runHeaderRefusal({ ...header, mode: "planning" })).toBeNull();
    });
    // The reading is stated, so its rule resolves: no rule is withdrawn, and a run of a workflow with no variant on
    // the language is refused by the pair as before.
    await withCatalog(stating(true), () => {
      expect(RUN_HEADER_VOCABULARY.isVerifier(HELD)).toBe(true);
      expect(runHeaderRefusal(header, { ...RUN_HEADER_VOCABULARY, hasVariant: () => false })).toEqual(unknownPair);
    });
  });

  test("a stored run of a workflow a served declared language states through a reading is read back", async () => {
    // A run stored before its language moved into a package: agent mode, the reading's workflow, judged by Studio's
    // own rule of that workflow, its events Studio's kinds. Once the served language states a reading of the
    // workflow, the workflow has its variant on the language again, so the run is read and judged as it was.
    const stored = { ...header, verifier: "agent-database-assessment.1" } as const;
    await withCatalog(stating(true), () => {
      expect(RUN_HEADER_VOCABULARY.hasVariant(LANGUAGE, "database-assessment")).toBe(true);
      expect(runHeaderRefusal(stored)).toBeNull();
      expect(hasGoalRule(stored.verifier)).toBe(true);
      expect(withheldGoalRule({ ...stored, statementLanguage: LANGUAGE as never })).toBeNull();
    });
    // Without the reading the workflow has no variant on the language, and the stored run is refused by the pair.
    await withCatalog(stating(false), () => {
      expect(runHeaderRefusal(stored)).toMatchObject({ field: "workflowType", reason: "unknown" });
    });
  });

  test("a header naming an unknown verifier in any other form is refused by name as before", async () => {
    await withCatalog(stating(false), () => {
      for (const verifier of [
        "agent-investigation.9",
        "agent-database-assessment-acmeother.1",
        `agent-query-optimization-${LANGUAGE}.1`,
        `agent-database-assessment-${LANGUAGE}.0`,
        `agent-database-assessment-${LANGUAGE}.1.1`,
        `agent-database-assessment-${LANGUAGE}`,
      ]) {
        expect(runHeaderRefusal({ ...header, verifier }, VARIANTS), verifier).toEqual(unknownVerifier(verifier));
      }
      // A workflow no curated reading may state is no reading's form, though the verifier names it and the language.
      const investigation = `agent-investigation-${LANGUAGE}.1`;
      expect(runHeaderRefusal({ ...header, workflowType: "investigation", verifier: investigation }, VARIANTS)).toEqual(
        unknownVerifier(investigation),
      );
      // A module language states no rule as data, so an unknown verifier in its form is unknown too: SQL's, the
      // module language an absent one reads as.
      const sql = "agent-database-assessment-sql.2";
      expect(runHeaderRefusal({ mode: "agent", workflowType: "database-assessment", verifier: sql })).toEqual(
        unknownVerifier(sql),
      );
    });
  });
});
