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
import { AGENT_TOOL_NAMES, AGENT_WORKFLOW_TOOLS } from "@libredb/provider-sdk/manifest";
import { type AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import { composeDeclaredLanguages, declaredClientPack } from "@/lib/agent/languages/declared-registry";
import { composeDeclaredClientPack } from "@/lib/agent/languages/declared-client";
import { composeDeclaredServerPack } from "@/lib/agent/languages/declared-server";
import { composeDeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import { languageToolArms } from "@/lib/agent/languages/index";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";
import { languageServer, workflowToolRules } from "@/lib/agent/languages/server";
import { DATA_ANALYSIS_REPORT_RULE, OPERATIONS_TOOL_RULE } from "@/lib/agent/languages/shared";
import { AGENT_ANSWER_CONTRACT } from "@/lib/agent/tool-contracts";
import { AGENT_TOOL_DEFINITIONS, type AgentToolName, agentToolDefinition } from "@/lib/agent/tools";
import type { AgentRunWorkflowType } from "@/lib/agent/types";
import { createCanonicalOperationRegistry, isStatementReadOperation } from "@/lib/db/operations/descriptors";
import { forgetServerCatalog, installServerCatalog, serverCatalogInstalled } from "@/lib/db/server-catalog";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import { toolsNamedIn } from "../../../helpers/agent-tool-rules";
import { acmeanalysisData, acmereadData } from "../../../helpers/declared-agent-language";
import { AGENT_LANGUAGE_COPY, AGENT_WORKFLOW_VARIANTS } from "../../../helpers/bundled-agent-registry";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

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
      const arms: Partial<Record<AgentToolName, { readonly inputSchema: unknown }>> = languageToolArms()[language];
      for (const { workflow, variant } of variantsOf(language)) {
        for (const tool of variant.tools) {
          const arm = arms[tool];
          if (arm === undefined) continue;
          checked += 1;
          expect(arm.inputSchema, `${language} ${workflow} ${tool}`).toBe(
            agentToolDefinition(language, workflow, tool).inputSchema,
          );
        }
      }
    }
    // The census is not vacuous: the SQL and MongoDB arms are all offered somewhere.
    expect(checked).toBeGreaterThan(0);
  });

  test("an offered tool with an arm in one language has one wherever it is offered in that language", () => {
    for (const language of LANGUAGES) {
      const arms: Partial<Record<AgentToolName, unknown>> = languageToolArms()[language];
      for (const { workflow, variant } of variantsOf(language)) {
        for (const tool of ["inspect_schema", "inspect_plan", "profile_table"] as const) {
          if (!variant.tools.includes(tool)) continue;
          expect(arms[tool], `${language} ${workflow} offers ${tool}`).toBeDefined();
        }
      }
    }
  });
});

describe("the tool rules a run is told", () => {
  test("name only tools the run's own variant offers, on every language and workflow", () => {
    // A rule naming a tool the run does not hold is answered "there is no tool called ..." and costs the run a turn
    // (#350): measured on a MongoDB optimization run told to compare_plans, which its variant does not offer.
    for (const language of LANGUAGES) {
      const rules: Partial<Record<AgentRunWorkflowType, string>> = workflowToolRules()[language];
      for (const { workflow, variant } of variantsOf(language)) {
        const text = rules[workflow];
        if (text === undefined) throw new Error(`${language} has a ${workflow} variant and no rules for it`);
        for (const tool of toolsNamedIn(text)) {
          expect(variant.tools, `${language} ${workflow} names ${tool}`).toContain(tool);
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
    expect([...vocabulary]).toEqual(Object.keys(AGENT_TOOL_DEFINITIONS));
    expect(new Set(AGENT_TOOL_NAMES).size).toBe(AGENT_TOOL_NAMES.length);

    /**
     * A declared language's offer and rules, held to the SDK's list of each workflow's tools: every workflow of the
     * vocabulary, less `data-analysis` where its text states no data analysis group, each narrowed to the tools its
     * verdict requires, `present_answer` for `data-analysis` and none elsewhere.
     */
    const holds = (
      client: AgentLanguageClientPack,
      rules: Readonly<Partial<Record<AgentRunWorkflowType, string>>>,
      analyses: boolean,
      label: string,
    ) => {
      expect(Object.hasOwn(client.variants, "data-analysis"), label).toBe(analyses);
      const offered = Object.keys(AGENT_WORKFLOW_TOOLS).filter((workflow) => analyses || workflow !== "data-analysis");
      expect(Object.keys(client.variants), label).toEqual(offered);
      expect(Object.keys(rules), label).toEqual(offered);
      for (const workflow of offered as AgentRunWorkflowType[]) {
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
    };

    // A language Studio's composers compose from generated data, its text stating no data analysis group and one.
    for (const analyses of [false, true]) {
      const name = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const data = analyses ? acmeanalysisData(name, "run_acme_read") : acmereadData(name);
      const agent = data.agent as NonNullable<typeof data.agent>;
      holds(
        composeDeclaredClientPack(agent.text),
        composeDeclaredServerPack(
          name,
          agent,
          "not a data read",
          AGENT_ANSWER_CONTRACT,
          composeDeclaredAdmission(agent.request, null),
        ).workflowToolRules,
        analyses,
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
      for (const language of served) {
        const analyses = language.agent.text.dataAnalysis !== undefined;
        holds(declaredClientPack(language), workflowToolRules()[language.id], analyses, language.id);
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
    // `present_answer` and the auto-execute gate count a result as the model's own read by this one predicate, so a
    // plan or a profile that answered true here would be presentable as an answer (#373).
    const registered = createCanonicalOperationRegistry().registeredIds().filter(isStatementReadOperation);
    const languages = LANGUAGES.map((language) => languageServer(language).readOperation);
    expect(new Set(registered)).toEqual(new Set(languages));
    expect(registered).toHaveLength(languages.length);
  });
});
