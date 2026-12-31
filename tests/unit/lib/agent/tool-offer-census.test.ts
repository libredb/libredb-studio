/**
 * What a run is offered against what it is held to, over every statement language at once.
 *
 * Each language registers its own records (its pack's server adapter, tool overrides and tool arms, under
 * `src/lib/agent/languages/`, and the tool rules), and nothing in any one of them can see the others. So the agreements
 * between them are asserted here, as censuses over the language ids rather than as cases per language: a language added
 * later joins every one of these by being registered, and fails the one it does not keep.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
  AGENT_RESERVED_TOOL_NAMES,
  AGENT_STUDIO_CARD_CHANGES,
  AGENT_STUDIO_EVENT_KINDS,
  AGENT_STUDIO_READING_REFUSAL_CODES,
  AGENT_STUDIO_SHORTFALLS,
  AGENT_STUDIO_TOOL_NAMES,
  AGENT_READING_WORKFLOW_TOOLS,
  AGENT_TOOL_NAMES,
  AGENT_WORKFLOW_TOOLS,
  type AgentCuratedReading,
} from "@libredb/provider-sdk/manifest";
import { type AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import { composeDeclaredLanguages, declaredClientPack } from "@/lib/agent/languages/declared-registry";
import { composeDeclaredClientPack, offeredDeclaredReadings } from "@/lib/agent/languages/declared-client";
import { fillAgentText } from "@/lib/agent/languages/declared-words";
import { composeDeclaredServerPack } from "@/lib/agent/languages/declared-server";
import { composeDeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import { AGENT_PACK_SHORTFALL_SENTENCES } from "@/lib/agent/languages/client";
import type { AgentDeclaredShortfall, AgentGoalShortfall } from "@/lib/agent/goal-verifier";
import { languageToolArms } from "@/lib/agent/languages/index";
import type { AgentLanguageClientPack, AgentPackShortfall } from "@/lib/agent/languages/pack";
import { LANGUAGE_READING_REFUSAL_TEXT } from "@/lib/agent/languages/refusals";
import { SQL_STATEMENT_CARD } from "@/lib/agent/languages/sql/recommendation";
import { LANGUAGE_BASE_DEFINITIONS, languageServer, workflowToolRules } from "@/lib/agent/languages/server";
import { DATA_ANALYSIS_REPORT_RULE, OPERATIONS_TOOL_RULE } from "@/lib/agent/languages/shared";
import { AGENT_ANSWER_CONTRACT, READING_REFUSAL_TEXT } from "@/lib/agent/tool-contracts";
import {
  AGENT_TOOL_DEFINITIONS,
  type AgentDeclaredToolName,
  type AgentToolName,
  offeredTools,
  selectAgentTools,
} from "@/lib/agent/tools";
import { SCHEMA_TOOLS_RULE, STUDIO_OFFERED_TOOL_NAMES } from "@/lib/agent/schema-tools";
import type { AgentContextSnapshot, AgentRunEvent, AgentRunWorkflowType } from "@/lib/agent/types";
import { createCanonicalOperationRegistry, isStatementReadOperation } from "@/lib/db/operations/descriptors";
import {
  forgetServerCatalog,
  installServerCatalog,
  servedEngines,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import { toolsNamedIn } from "../../../helpers/agent-tool-rules";
import {
  acmeanalysisData,
  acmereadData,
  acmereadReadingData,
  composedAgentOf,
} from "../../../helpers/declared-agent-language";
import { AGENT_LANGUAGE_COPY, AGENT_WORKFLOW_VARIANTS } from "../../../helpers/bundled-agent-registry";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/** The tools Studio's agent defines, less the ones the installed SDK does not know yet. */
const definedForTheSdk = (): string[] => {
  const beside = new Set<string>(STUDIO_OFFERED_TOOL_NAMES);
  return Object.keys(AGENT_TOOL_DEFINITIONS).filter((tool) => !beside.has(tool));
};

const LANGUAGES = Object.keys(AGENT_LANGUAGE_COPY) as AgentStatementLanguageId[];

/** Every workflow a language has a variant of, with that variant. */
const variantsOf = (language: AgentStatementLanguageId) =>
  Object.entries(AGENT_WORKFLOW_VARIANTS[language]).flatMap(([workflow, variant]) =>
    variant === undefined ? [] : [{ workflow: workflow as AgentRunWorkflowType, variant }],
  );

describe("the tools a run is offered", () => {
  test("are parsed by the very schema they are offered with, on every language that has an arm for them", () => {
    // An arm that parsed a schema of its own would refuse what the model was offered, or accept what it was not:
    // MongoDB's profile was offered `fromColumn` and `distribution` and refused both.
    let checked = 0;
    for (const language of LANGUAGES) {
      const arms: Partial<Record<Exclude<AgentToolName, AgentDeclaredToolName>, { readonly inputSchema: unknown }>> =
        languageToolArms()[language];
      for (const { workflow } of variantsOf(language)) {
        for (const { name: tool, inputSchema } of selectAgentTools({
          mode: "agent",
          workflowType: workflow,
          statementLanguage: language,
        })) {
          // A declared reading's tool has no arm: it is executed by declared-execution.ts.
          const arm = Object.hasOwn(arms, tool) ? arms[tool as keyof typeof arms] : undefined;
          if (arm === undefined) continue;
          checked += 1;
          expect(arm.inputSchema, `${language} ${workflow} ${tool}`).toBe(inputSchema);
        }
      }
    }
    // The census is not vacuous: the SQL and MongoDB arms are all offered somewhere.
    expect(checked).toBeGreaterThan(0);
  });

  test("an offered tool with an arm in one language has one wherever it is offered in that language", () => {
    for (const language of LANGUAGES) {
      const arms: Partial<Record<Exclude<AgentToolName, AgentDeclaredToolName>, unknown>> =
        languageToolArms()[language];
      for (const { workflow, variant } of variantsOf(language)) {
        for (const tool of ["inspect_plan", "profile_table"] as const) {
          if (!variant.tools.includes(tool)) continue;
          expect(arms[tool], `${language} ${workflow} offers ${tool}`).toBeDefined();
        }
      }
    }
  });
});

const inventoryOf = (names: readonly string[]): AgentContextSnapshot => ({
  connectionId: "conn_census",
  capturedAtMs: 1,
  fingerprint: "ctx_census",
  objects: names.map((name) => ({ name, columns: [], indexes: [] })),
});
const namesOf = (tools: readonly { readonly name: string }[]): string[] => tools.map(({ name }) => name);

describe("what Studio offers beside a workflow's own list", () => {
  const schemaTools = ["search_schema", "describe_tables"];

  test("the SDK keeps a package from taking exactly these names", () => {
    expect([...STUDIO_OFFERED_TOOL_NAMES]).toEqual([...AGENT_RESERVED_TOOL_NAMES]);
  });

  test("the schema tools go to every agent run that holds an inventory, and to no operations run, and read_result to every agent run", () => {
    for (const language of LANGUAGES) {
      for (const { workflow } of variantsOf(language)) {
        const run = { mode: "agent", workflowType: workflow, statementLanguage: language } as const;
        const own = namesOf(selectAgentTools(run)).filter((tool) => tool !== "inspect_schema");
        const offered = namesOf(offeredTools(run, inventoryOf(["orders"])));
        expect(offered, `${language} ${workflow}`).toEqual([
          ...own,
          ...(workflow === "operations" ? [] : schemaTools),
          "read_result",
        ]);
        // Nothing to search: no inventory was captured, or the engine lists no name to the agent.
        for (const nothing of [null, inventoryOf([])]) {
          expect(namesOf(offeredTools(run, nothing)), `${language} ${workflow}`).toEqual([...own, "read_result"]);
        }
        expect(offeredTools({ ...run, mode: "planning" }, inventoryOf(["orders"]))).toEqual([]);
      }
    }
  });

  test("a question that may read data is offered every reading of its language and engine, and no tool of a verdict", () => {
    installServerCatalog(publishedServerCatalog());
    try {
      let curated = 0;
      let withoutOperations = 0;
      for (const { id: engine, grants } of servedEngines().values()) {
        if (!grants.agentExecution || grants.statementLanguage === null) continue;
        const statementLanguage = grants.statementLanguage as AgentStatementLanguageId;
        const run = { mode: "agent", workflowType: "investigation", statementLanguage, engine } as const;
        const base = namesOf(offeredTools(run, inventoryOf(["orders"])));
        const offer = offeredTools({ ...run, permission: "read-data" }, inventoryOf(["orders"]));
        const agent = servedLanguageData().find(({ name }) => name === statementLanguage)?.agent ?? null;
        const readings = agent === null ? [] : offeredDeclaredReadings(agent).map(({ tool }) => tool);
        curated += readings.length;
        if (grants.agentReadings.length === 0) withoutOperations += 1;

        expect(namesOf(offer).toSorted(), engine).toEqual(
          [
            ...base,
            ...(statementLanguage === "sql" ? ["profile_table"] : []),
            ...readings.map(({ name }) => name),
            ...(grants.agentReadings.length === 0 ? [] : ["inspect_operations"]),
          ].toSorted(),
        );
        expect(new Set(namesOf(offer)).size, engine).toBe(offer.length);
        for (const { name, description } of readings) {
          expect(offer.find((tool) => tool.name === name)?.description, `${engine} ${name}`).toBe(
            fillAgentText(description, {}),
          );
        }
        // Without the permission the run is one a mode and a workflow opened, and its list is what it was.
        expect(namesOf(offeredTools({ ...run, permission: "suggest-only", mode: "planning" }, null))).toEqual([]);
      }
      // The census reads both: a language that declares readings, and an engine that offers none of its own.
      expect(curated).toBeGreaterThan(0);
      expect(withoutOperations).toBeGreaterThan(0);
    } finally {
      forgetServerCatalog();
    }
  });

  test("the rule about them names those two tools and no other", () => {
    expect(toolsNamedIn(SCHEMA_TOOLS_RULE)).toEqual(schemaTools as ReturnType<typeof toolsNamedIn>);
  });

  test("a rule text that names one of them is read, except as an absence", () => {
    // The census below rests on this reading: the SDK's own does not know these names.
    for (const name of STUDIO_OFFERED_TOOL_NAMES) {
      expect(toolsNamedIn(`Call ${name} first.`)).toEqual([name]);
      expect(toolsNamedIn(`There is no ${name} here.`)).toEqual([]);
      expect(toolsNamedIn(`my_${name}`)).toEqual([]);
    }
  });
});

describe("the tool rules a run is told", () => {
  test("name only tools the run is offered, on every language and workflow", () => {
    // A rule naming a tool the run does not hold is answered "there is no tool called ..." and costs the run a turn
    // (#350): measured on a MongoDB optimization run told to compare_plans, which its variant does not offer.
    for (const language of LANGUAGES) {
      const rules: Partial<Record<AgentRunWorkflowType, string>> = workflowToolRules()[language];
      for (const { workflow } of variantsOf(language)) {
        const text = rules[workflow];
        if (text === undefined) throw new Error(`${language} has a ${workflow} variant and no rules for it`);
        const run = { mode: "agent", workflowType: workflow, statementLanguage: language } as const;
        // The offer and not the variant's list, which still holds the withdrawn inspect_schema. A rule is said with an
        // inventory and without one, so it may name only what both runs hold.
        for (const inventory of [inventoryOf(["orders"]), null]) {
          const offered = namesOf(offeredTools(run, inventory));
          for (const tool of toolsNamedIn(text)) {
            expect(offered, `${language} ${workflow} names ${tool}`).toContain(tool);
          }
        }
      }
    }
  });
});

describe("the SDK's vocabulary of each workflow's tools", () => {
  test("Studio's offered tools of each workflow equal the SDK's vocabulary", () => {
    // The SDK refuses a declared tool rule naming a tool outside its workflow's list, so the lists are Studio's own
    // offer, and the names a rule text is read against are every tool Studio's agent defines.
    const vocabulary: readonly string[] = AGENT_TOOL_NAMES;
    expect([...vocabulary]).toEqual(definedForTheSdk());
    expect(new Set(AGENT_TOOL_NAMES).size).toBe(AGENT_TOOL_NAMES.length);

    /**
     * A declared language's offer and rules, held to the SDK's list of each workflow's tools: every workflow of the
     * vocabulary, less `data-analysis` where its text states no data analysis group, each narrowed to the tools its
     * verdict requires, `present_answer` for `data-analysis` and none elsewhere; then the workflow of each reading it
     * offers, offered the SDK's reading workflow tools and the reading's own tool, narrowed to the reading's tool, and
     * the reading `carded`, the language's recommendation card, names offered and narrowed to recommend_change too.
     */
    const holds = (
      client: AgentLanguageClientPack,
      rules: Readonly<Partial<Record<AgentRunWorkflowType, string>>>,
      analyses: boolean,
      readings: readonly AgentCuratedReading[],
      label: string,
      carded?: string,
    ) => {
      expect(Object.hasOwn(client.variants, "data-analysis"), label).toBe(analyses);
      const shared = Object.keys(AGENT_WORKFLOW_TOOLS).filter((workflow) => analyses || workflow !== "data-analysis");
      const offered = [...shared, ...readings.map((reading) => reading.workflow.type)];
      expect(Object.keys(client.variants), label).toEqual(offered);
      expect(Object.keys(rules), label).toEqual(offered);
      for (const workflow of shared as AgentRunWorkflowType[]) {
        const tools: readonly string[] = AGENT_WORKFLOW_TOOLS[workflow as keyof typeof AGENT_WORKFLOW_TOOLS];
        const variant = client.variants[workflow];
        expect<readonly string[] | undefined>(variant?.tools, `${label} ${workflow}`).toEqual(tools);
        expect(variant?.narrowedExtras, `${label} ${workflow}`).toEqual(
          workflow === "data-analysis" ? ["present_answer"] : [],
        );
        for (const tool of toolsNamedIn(rules[workflow] as string)) {
          expect(tools, `${label} ${workflow} names ${tool}`).toContain(tool);
        }
      }
      for (const reading of readings) {
        const workflow = reading.workflow.type;
        const variant = client.variants[workflow];
        const card = reading.id === carded ? ["recommend_change"] : [];
        const tools: readonly string[] = [...AGENT_READING_WORKFLOW_TOOLS, reading.tool.name, ...card];
        expect(new Set<string>(variant?.tools), `${label} ${workflow}`).toEqual(new Set(tools));
        expect<readonly string[] | undefined>(variant?.narrowedExtras, `${label} ${workflow}`).toEqual([
          reading.tool.name,
          ...card,
        ]);
        for (const tool of toolsNamedIn(rules[workflow] as string)) {
          expect(tools, `${label} ${workflow} names ${tool}`).toContain(tool);
        }
      }
    };

    // A language Studio's composers compose from generated data: its text stating no data analysis group, one, and
    // a curated reading.
    for (const shape of ["plain", "analysis", "reading"] as const) {
      const name = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const data =
        shape === "analysis"
          ? acmeanalysisData(name, "run_acme_read")
          : shape === "reading"
            ? acmereadReadingData(name)
            : acmereadData(name);
      const agent = composedAgentOf(data);
      const readings = offeredDeclaredReadings(agent);
      expect(readings.length > 0, name).toBe(shape === "reading");
      holds(
        composeDeclaredClientPack(agent.text, readings),
        composeDeclaredServerPack(
          name,
          agent,
          "not a data read",
          AGENT_ANSWER_CONTRACT,
          composeDeclaredAdmission(agent.request, null),
        ).workflowToolRules,
        shape === "analysis",
        readings,
        name,
      );
    }
    // Every declared language the server composes from the published catalog, installed here as boot installs it and
    // forgotten after, so the bundled packages' own data is read: none is served in a process with no catalog. Some
    // served language states a data analysis group, so both arms of the offer are read on real data.
    expect(serverCatalogInstalled()).toBe(false);
    installServerCatalog(publishedServerCatalog());
    try {
      const served = composeDeclaredLanguages(servedLanguageData());
      expect(served.length).toBeGreaterThan(0);
      expect(served.some((language) => language.agent.text.dataAnalysis !== undefined)).toBe(true);
      // And some served language offers a curated reading, so the reading workflow's arm is read on real data too.
      expect(served.some((language) => offeredDeclaredReadings(language.agent).length > 0)).toBe(true);
      for (const language of served) {
        const analyses = language.agent.text.dataAnalysis !== undefined;
        holds(
          declaredClientPack(language),
          workflowToolRules()[language.id],
          analyses,
          offeredDeclaredReadings(language.agent),
          language.id,
          language.agent.card?.reading,
        );
      }
    } finally {
      forgetServerCatalog();
    }
    // The operations rule is Studio's, one text for every language.
    for (const tool of toolsNamedIn(OPERATIONS_TOOL_RULE)) {
      expect(AGENT_WORKFLOW_TOOLS.operations as readonly string[], `operations names ${tool}`).toContain(tool);
    }
  });
});

/** Whether two unions of names are one: true exactly when each is assignable to the other. */
type SameNames<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

describe("the SDK's names of Studio's own agent", () => {
  test("the SDK's lists of Studio's own tools, event kinds, reading refusal codes and shortfalls equal core's", () => {
    // The SDK refuses a curated reading that takes one of these names, so each list is what Studio's agent defines
    // less what a language pack defines: a name Studio adds is refused for a reading, and one a pack adds is not.
    const packTools = new Set(Object.keys(LANGUAGE_BASE_DEFINITIONS));
    expect<readonly string[]>([...AGENT_STUDIO_TOOL_NAMES]).toEqual(
      definedForTheSdk().filter((tool) => !packTools.has(tool)),
    );
    const packCodes = new Set(Object.keys(LANGUAGE_READING_REFUSAL_TEXT));
    expect<readonly string[]>([...AGENT_STUDIO_READING_REFUSAL_CODES]).toEqual(
      Object.keys(READING_REFUSAL_TEXT).filter((code) => !packCodes.has(code)),
    );
    // Core keeps no list of its own event kinds or shortfalls at run time, only their unions: the unions are held
    // equal here at typecheck, and at run time each SDK name is none of a pack's and named once.
    const eventKinds: SameNames<(typeof AGENT_STUDIO_EVENT_KINDS)[number], AgentRunEvent["kind"]> = true;
    const shortfalls: SameNames<
      (typeof AGENT_STUDIO_SHORTFALLS)[number],
      Exclude<AgentGoalShortfall, AgentPackShortfall | AgentDeclaredShortfall>
    > = true;
    expect([eventKinds, shortfalls]).toEqual([true, true]);
    for (const id of AGENT_STUDIO_SHORTFALLS) expect(Object.hasOwn(AGENT_PACK_SHORTFALL_SENTENCES, id), id).toBe(false);
    for (const list of [
      AGENT_STUDIO_TOOL_NAMES,
      AGENT_STUDIO_EVENT_KINDS,
      AGENT_STUDIO_READING_REFUSAL_CODES,
      AGENT_STUDIO_SHORTFALLS,
    ]) {
      expect(new Set<string>(list).size).toBe(list.length);
      expect(Object.isFrozen(list)).toBe(true);
    }
  });

  test("the SDK's list of Studio's own recommendation changes equals core's", () => {
    // The SDK refuses a declared card whose change word is one of Studio's own card's, the reference statement card
    // every workflow that offers recommend_change reads by default: its words are read from that card's schema, so a
    // word Studio's card gains is refused for a declared card, and a language pack's own word is not.
    const schema = SQL_STATEMENT_CARD.inputSchema as unknown as z.ZodObject<{ change: z.ZodEnum }>;
    expect<readonly unknown[]>([...AGENT_STUDIO_CARD_CHANGES]).toEqual(schema.shape.change.options);
    expect(new Set<string>(AGENT_STUDIO_CARD_CHANGES).size).toBe(AGENT_STUDIO_CARD_CHANGES.length);
    expect(Object.isFrozen(AGENT_STUDIO_CARD_CHANGES)).toBe(true);
  });
});

describe("the data-analysis rules", () => {
  test("every data-analysis rule closes with the presentation contract and the report rules", () => {
    // A declared language's rule is its declared head and this close, which Studio appends (`declared-server.ts`), so
    // the close is the one every module language's rule ends with, word for word. Read over the registry, no language
    // named: SQL keeps the census from being vacuous.
    const close = ` ${AGENT_ANSWER_CONTRACT} ${DATA_ANALYSIS_REPORT_RULE}`;
    let checked = 0;
    for (const language of LANGUAGES) {
      if (AGENT_WORKFLOW_VARIANTS[language]["data-analysis"] === undefined) continue;
      const rule = workflowToolRules()[language]["data-analysis"];
      expect({ language, closes: rule?.endsWith(close) }).toEqual({ language, closes: true });
      expect((rule as string).length, language).toBeGreaterThan(close.length);
      checked += 1;
    }
    expect(AGENT_WORKFLOW_VARIANTS.sql["data-analysis"]).toBeDefined();
    expect(checked).toBeGreaterThan(0);
  });
});

describe("the statement reads", () => {
  test("are exactly the read operation each language's model-written statements are evaluated under", () => {
    // `present_answer` counts a result as the model's own read by this one predicate, so a
    // plan or a profile that answered true here would be presentable as an answer (#373).
    const registered = createCanonicalOperationRegistry().registeredIds().filter(isStatementReadOperation);
    const languages = LANGUAGES.map((language) => languageServer(language).readOperation);
    expect(new Set(registered)).toEqual(new Set(languages));
    expect(registered).toHaveLength(languages.length);
  });
});
