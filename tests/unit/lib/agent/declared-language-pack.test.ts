/**
 * A statement language an engine declares as data is composed from its data alone: one engine-neutral composer builds
 * its client facet (src/lib/agent/languages/declared-client.ts), its server facet
 * (src/lib/agent/languages/declared-server.ts) and its MCP facet (src/lib/agent/languages/declared-mcp.ts) from the
 * language's declared text, request form and MCP statement tool, byte for byte as declared, with the members Studio
 * fixes for every declared request language. Read here on the crafted `acmeread`
 * (tests/helpers/declared-agent-language.ts), whose every text carries a marker generated at run time.
 */
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  AGENT_MCP_TEXT_FILLS,
  AGENT_TEXT_FILLS,
  type AgentLanguageText,
  type AgentMcpText,
  type AgentText,
  compileManifestValidator,
} from "@libredb/provider-sdk/manifest";
import type { z } from "zod";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type AgentDeclaredLanguageId, planDeliverableOf } from "@/lib/agent/agent-manifest";
import {
  composeDeclaredClientPack,
  type DeclaredAgentLanguage,
  offeredDeclaredReadings,
} from "@/lib/agent/languages/declared-client";
import { fillAgentText } from "@/lib/agent/languages/declared-words";
import { declaredReadingInput } from "@/lib/db/operations/declared-reading";
import { composeDeclaredMcpFacet, declaredMcpFacets } from "@/lib/agent/languages/declared-mcp";
import { composeDeclaredCard } from "@/lib/agent/languages/declared-card";
import { composeDeclaredInventoryCheck } from "@/lib/agent/languages/declared-inventory-check";
import { composeDeclaredServerPack } from "@/lib/agent/languages/declared-server";
import { composeDeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import { agentLanguageMcpFacets, type AgentLanguageMcpFacet, MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { servedClientPacks } from "@/lib/agent/languages/server";
import { canonicalText, DATA_ANALYSIS_REPORT_RULE, OPERATIONS_TOOL_RULE } from "@/lib/agent/languages/shared";
import { AGENT_ANSWER_CONTRACT } from "@/lib/agent/tool-contracts";
import { OPERATIONS_VARIANT } from "@/lib/agent/workflow-tool-sets";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import { admitDeclaredRequest, declaredRequestIdentity } from "@libredb/provider-sdk/manifest";
import {
  acmecheckData,
  acmereadCardData,
  acmereadData,
  acmereadDataAnalysis,
  acmereadForm,
  acmereadMcp,
  acmereadReadingData,
  acmereadText,
} from "../../../helpers/declared-agent-language";
import { shippedStatementLanguages } from "../../../helpers/declared-language-census";
import { AGENT_LANGUAGE_COPY, DECLARED_AGENT_LANGUAGES } from "../../../helpers/bundled-agent-registry";
import { mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { withCatalog } from "../../../helpers/package-catalog";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { legacyRows } from "../../../helpers/legacy-rows";

const BOUNDS = Object.freeze({ maxResultRows: 7, statementTimeoutMs: 2500 });
const NOUN = Object.freeze({ singular: "topic", plural: "topics" });

/** A text's string parts and fills, written out with `values` in place of each fill. */
function written(text: AgentText, values: Readonly<Record<string, string>>): string {
  return typeof text === "string"
    ? text
    : text.map((part) => (typeof part === "string" ? part : (values[part.fill] as string))).join("");
}

/** The requests the admission and the repair identity are read over: admitted and refused, in several spellings. */
const CORPUS = [
  '{"read":"topics"}',
  '{ "read" : "topics" }',
  '{"limit":50,"read":"topics"}',
  '{"read":"topics","limit":49}',
  '{"read":"topics","limit":5.0}',
  '{"read":"topics","limit":5}',
  '{"read":"offsets","topic":"orders"}',
  '{"topic":"orders","read":"offsets","limit":500}',
  '{"read":"offsets"}',
  '{"read":"offsets","topic":"Orders"}',
  '{"read":"topics","topic":"orders"}',
  '{"read":"nope"}',
  '{ "read":"nope"}',
  '{"read":"topics","read":"topics"}',
  '{"read":"topics","sql":"select 1"}',
  '{"read":"topics","limit":0}',
  '{"read":"topics","limit":null}',
  "[]",
  "not json",
  "   ",
  "x".repeat(257),
];

describe("the composer of a data-declared language", () => {
  test("a data-declared language's client, server and MCP facets are composed from its data, with no module of its own", () => {
    const data = acmereadData();
    const agent = data.agent as NonNullable<typeof data.agent>;
    const { text } = agent;
    const answerNotADataRead = `Not a data read ${randomUUID()}.`;
    const client = composeDeclaredClientPack(text);
    const server = composeDeclaredServerPack(
      "acmeread",
      agent,
      answerNotADataRead,
      AGENT_ANSWER_CONTRACT,
      composeDeclaredAdmission(agent.request, null),
    );
    const budget = { rows: "7", seconds: "2.5" };

    expect(client.copy).toEqual({
      subject: text.copy.subject as string,
      noun: text.copy.noun as string,
      argument: "statement",
      writes: text.copy.writes as string,
      reached: text.copy.reached as string,
      defect: text.copy.defect as string,
      adviceKeys: [],
    });
    expect(Object.keys(client.variants)).toEqual(["investigation", "operations"]);
    expect(client.variants.investigation).toEqual({
      tools: ["run_read_query", "compose_report"],
      narrowedExtras: [],
      classifierDescription: text.investigation.classifierDescription as string,
      objective: text.investigation.objective as string,
      planDeliverable: "inherits",
      canAutoExecute: false,
      requires: [],
      verifier: "agent-investigation.1",
    });
    expect(client.variants.operations).toBe(OPERATIONS_VARIANT);
    expect(client.planEstimateOperation).toBeNull();
    for (const member of ["evidenceEvents", "shortfallSentences", "readingRefusalHeadlines", "requirements"] as const) {
      expect(client[member]).toEqual({});
    }
    expect(client.posture.reads(BOUNDS)).toEqual({
      qualifier: written(text.posture.qualifier, budget),
      title: written(text.posture.title, budget),
      body: written(text.posture.body, budget),
    });
    expect(client.posture.reads(BOUNDS).qualifier).toContain(" 7 rows, 2.5 s");
    expect(client.posture.handoverTerms(BOUNDS)).toBe(written(text.posture.handover, budget));
    expect(client.posture.widened).toBeUndefined();
    expect(client.posture.plan).toBeUndefined();

    const { adapter } = server;
    expect<string>(adapter.readOperation).toBe("acmeread.query.read");
    expect(adapter.canonicalize).toBe(canonicalText);
    expect(adapter.rowCapAdvice(`any ${randomUUID()}`, "12")).toBe(written(text.advice.rowCap, { allowed: "12" }));
    expect(adapter.shapeAdvice).toBe(text.advice.shape as string);
    expect(adapter.inventoryProblem).toBeUndefined();
    expect(adapter.planDraftIdentifiers).toBeUndefined();
    for (const request of CORPUS)
      expect(adapter.admit?.(request)).toEqual(admitDeclaredRequest(agent.request, request));

    expect(Object.keys(server.toolOverrides)).toEqual(["investigation"]);
    const definition = server.toolOverrides.investigation?.run_read_query;
    expect(definition?.name).toBe("run_read_query");
    expect(definition?.description).toBe(text.investigation.toolDescription as string);
    expect<string | undefined>(definition?.operationId).toBe("acmeread.query.read");
    expect(definition?.inputSchema.safeParse({ statement: '{"read":"topics"}', rationale: "why" }).success).toBe(true);
    for (const refused of [{ statement: "" }, { sql: '{"read":"topics"}' }, { statement: "{}", sql: "x" }, {}]) {
      expect(definition?.inputSchema.safeParse(refused).success).toBe(false);
    }
    expect(server.baseDefinitions).toEqual({});
    expect(server.answerNotADataRead).toBe(answerNotADataRead);
    expect(server.grounding.omissionAdvice).toBe(text.grounding.omissionAdvice as string);
    expect(server.grounding.relations).toBe(false);
    expect(server.grounding.ungrounded?.("d", NOUN)).toBe(
      `d\n${written(text.grounding.ungrounded, { noun: "topic" })}`,
    );
    expect(server.grounding.sampledFields).toBeUndefined();
    expect(server.grounding.planningRules).toBeUndefined();
    // A text that states no ungrounded planning sentences composes a grounding with no such member at all.
    expect(text.grounding.ungroundedPlanning).toBeUndefined();
    expect(Object.hasOwn(server.grounding, "ungroundedPlanning")).toBe(false);
    expect(server.workflowToolRules).toEqual({
      investigation: text.investigation.toolRule as string,
      operations: OPERATIONS_TOOL_RULE,
    });
    expect(server.shortfallNotices).toEqual({});
    expect(server.catalogAdvice).toBeUndefined();
    expect(server.recommendationCard).toBeUndefined();

    for (const composed of [
      client,
      client.copy,
      client.variants,
      client.variants.investigation,
      client.posture,
      server,
      adapter,
      server.toolOverrides,
      server.toolOverrides.investigation,
      definition,
      server.grounding,
      server.workflowToolRules,
    ]) {
      expect(Object.isFrozen(composed)).toBe(true);
    }

    // The MCP facet: the declared tool, flag and words, and the members Studio fixes.
    const mcp = agent.mcp as NonNullable<typeof agent.mcp>;
    const facet = composeDeclaredMcpFacet(agent);
    if (facet?.fence !== "language-admission") throw new Error("acmeread states a tool fenced by its request form");
    expect<string>(facet.tool).toBe("run_acme_read");
    expect(facet.title).toBe(mcp.text.title as string);
    expect(facet.holdsNoTables).toBe(true);
    expect(facet.describe({ engines: "E", limits: "L" })).toBe(
      written(mcp.text.description, { engines: "E", limits: "L" }),
    );
    expect(facet.describe({ engines: "E", limits: "L" })).toEndWith(" Runs on E. L.");
    expect(facet.words.fewerFields).toBe(mcp.text.fewerFields as string);
    expect(facet.words.rowOverCap).toBe(mcp.text.rowOverCap as string);
    expect(facet.words.readPast(12, "max_rows", "x")).toBe(written(mcp.text.readPast as AgentText, { shown: "12" }));
    expect(facet.words.readPast(12, "result_bytes", "y")).toBe(
      written(mcp.text.readPast as AgentText, { shown: "12" }),
    );
    // What a refused request never reached is said once, in the text's copy.
    expect(facet.words.reached).toBe(client.copy.reached);
    expect(issuesOf(facet.statementInput, "")).toEqual([["too_small", "statement cannot be empty"]]);
    expect(issuesOf(facet.statementInput, '{"read":"topics"}')).toEqual([]);
    // Each member Studio fixes is what every module language's facet holds that is fenced by its admission, takes its
    // statement as text, as a declared language's does, and states no optional member; and what the facet composed from
    // another language's declared data holds, member for member: the out-of-tree fixture's listget, read from its
    // manifest.
    const fixture = JSON.parse(
      readFileSync(path.join(import.meta.dir, "../../../fixtures/out-of-tree-provider/libredb-provider.json"), "utf8"),
    );
    const listget = composeDeclaredMcpFacet(fixture.engines[0].statementLanguageData.agent);
    if (listget === null) throw new Error("the fixture's listget states no MCP statement tool");
    const plainModuleFacets = Object.values(agentLanguageMcpFacets()).filter(
      (moduleFacet) =>
        moduleFacet !== null &&
        MODULE_MCP_TOOLS.includes(moduleFacet.tool) &&
        moduleFacet.fence === "language-admission" &&
        moduleFacet.statementInput.safeParse("x").success &&
        !["leastTimeout", "answersWarnings", "withholdsDatabase"].some((member) => member in moduleFacet),
    );
    // SQL's facet states optional members, so no module language's facet is plain since LibreDB's libredbkv became its
    // provider package's data (#3182): the out-of-tree fixture's listget holds the comparison.
    for (const moduleFacet of [listget, ...plainModuleFacets] as readonly AgentLanguageMcpFacet[]) {
      for (const member of ["takesDatabase", "strictInput", "paging", "fence"] as const) {
        expect<{ member: string; value: unknown }>({ member, value: facet[member] }).toEqual({
          member,
          value: moduleFacet[member],
        });
      }
      for (const member of ["leastTimeout", "answersWarnings", "withholdsDatabase"]) {
        expect({ member, stated: member in facet }).toEqual({ member, stated: member in moduleFacet });
      }
      for (const value of ["", "x", 5, null]) {
        expect(issuesOf(facet.statementInput, value)).toEqual(issuesOf(moduleFacet.statementInput, value));
      }
    }
    for (const composed of [facet, facet.words]) expect(Object.isFrozen(composed)).toBe(true);
    expect(composeDeclaredMcpFacet({ ...agent, mcp: null })).toBeNull();

    // Every module tool fenced by its language's admission says what a refused statement never reached as its
    // language's copy does, so the composed facet's single source is the one every module language keeps.
    for (const [language, moduleFacet] of Object.entries(agentLanguageMcpFacets())) {
      if (moduleFacet?.fence !== "language-admission") continue;
      const copy = AGENT_LANGUAGE_COPY[language as keyof typeof AGENT_LANGUAGE_COPY];
      expect({ language, reached: moduleFacet.words.reached }).toEqual({ language, reached: copy.reached });
    }
  });

  test("a declared language that states a data-analysis group offers the data-analysis variant", () => {
    const planStatement = `the read that answers ${randomUUID()}`;
    for (const stated of [undefined, planStatement]) {
      const group = acmereadDataAnalysis(stated);
      const client = composeDeclaredClientPack({ ...acmereadText(), dataAnalysis: group });

      expect(Object.keys(client.variants)).toEqual(["investigation", "operations", "data-analysis"]);
      const variant = client.variants["data-analysis"];
      expect(variant).toEqual({
        tools: ["run_read_query", "present_answer", "compose_report"],
        narrowedExtras: ["present_answer"],
        classifierDescription: group.classifierDescription as string,
        objective: group.objective as string,
        planDeliverable: stated === undefined ? "inherits" : { kind: "statement", noun: planStatement },
        canAutoExecute: false,
        requires: [],
        verifier: "agent-data-analysis.1",
      });
      for (const member of [variant, variant?.tools, variant?.narrowedExtras, variant?.requires]) {
        expect(Object.isFrozen(member)).toBe(true);
      }
      if (stated !== undefined) expect(Object.isFrozen(variant?.planDeliverable)).toBe(true);
    }
    // Texts written as parts are written out, each filled with no value.
    const parts = { ...acmereadDataAnalysis(), classifierDescription: ["a ", "b"], objective: ["c", "d"] };
    const fromParts = composeDeclaredClientPack({ ...acmereadText(), dataAnalysis: parts }).variants["data-analysis"];
    expect([fromParts?.classifierDescription, fromParts?.objective]).toEqual(["a b", "cd"]);
  });

  test("a declared language that states readings has a variant per reading's workflow with its tools, rule and verifier", () => {
    const data = acmereadReadingData("acmeread");
    const agent = data.agent as NonNullable<typeof data.agent>;
    const [reading] = agent.readings as NonNullable<typeof agent.readings>;
    if (reading === undefined) throw new Error("the planted language states no reading");
    const planStatement = `the sample that answers ${randomUUID()}`;
    const planned = { ...reading, workflow: { ...reading.workflow, planStatement } };

    for (const stated of [reading, planned]) {
      const client = composeDeclaredClientPack(agent.text, [stated]);
      expect(Object.keys(client.variants)).toEqual(["investigation", "operations", "database-assessment"]);
      const variant = client.variants["database-assessment"];
      expect<unknown>(variant).toEqual({
        tools: ["run_read_query", "sample_widgets", "compose_report"],
        narrowedExtras: ["sample_widgets"],
        classifierDescription: reading.workflow.classifierDescription as string,
        objective: reading.workflow.objective as string,
        planDeliverable: stated === reading ? "inherits" : { kind: "statement", noun: planStatement },
        canAutoExecute: false,
        requires: [],
        verifier: reading.goal.verifier,
      });
      for (const member of [variant, variant?.tools, variant?.narrowedExtras, variant?.requires]) {
        expect(Object.isFrozen(member)).toBe(true);
      }
    }

    // The server facet: the workflow reads the declared run_read_query and the reading's own tool, and its rule is the
    // reading's declared rule.
    const admission = composeDeclaredAdmission(agent.request, null);
    const server = composeDeclaredServerPack("acmeread", agent, "x", AGENT_ANSWER_CONTRACT, admission);
    expect(Object.keys(server.toolOverrides)).toEqual(["investigation", "database-assessment"]);
    const overrides = server.toolOverrides["database-assessment"] ?? {};
    expect(Object.keys(overrides)).toEqual(["run_read_query", "sample_widgets"]);
    expect(overrides.run_read_query).toBe(server.toolOverrides.investigation?.run_read_query);
    const tool = (
      overrides as Record<string, { name: string; description: string; operationId?: string; inputSchema: unknown }>
    ).sample_widgets;
    expect(tool?.name).toBe("sample_widgets");
    expect(tool?.description).toBe(reading.tool.description as string);
    expect(tool?.operationId).toBe("acmeread.sample.read");
    expect(tool?.inputSchema).toBe(declaredReadingInput(reading, admission));
    expect(server.workflowToolRules["database-assessment"]).toBe(reading.workflow.toolRule as string);

    // A reading the language's recommendation card names is offered with the card: its workflow is offered
    // recommend_change, overridden by the card's definition, and the card reads a call of it.
    const carded = acmereadCardData("acmecarded", "run_acmecarded_read");
    const cardedAgent = carded.agent as NonNullable<typeof carded.agent>;
    const cardedClient = composeDeclaredClientPack(
      cardedAgent.text,
      offeredDeclaredReadings(cardedAgent),
      cardedAgent.readings,
      cardedAgent.card,
    );
    expect(Object.keys(cardedClient.variants)).toEqual(["investigation", "operations", "query-optimization"]);
    expect<readonly string[] | undefined>(cardedClient.variants["query-optimization"]?.tools).toEqual([
      "run_read_query",
      "gauge_widgets",
      "recommend_change",
      "compose_report",
    ]);
    const card = composeDeclaredCard(cardedAgent.card as NonNullable<typeof cardedAgent.card>);
    const cardedServer = composeDeclaredServerPack(
      "acmecarded",
      cardedAgent,
      "x",
      AGENT_ANSWER_CONTRACT,
      composeDeclaredAdmission(cardedAgent.request, null),
      card,
    );
    expect(Object.keys(cardedServer.toolOverrides)).toEqual(["investigation", "query-optimization"]);
    expect(cardedServer.toolOverrides["query-optimization"]?.recommend_change).toBe(card.definition);
    expect(cardedServer.recommendationCard).toBe(card.card as never);
    expect(Object.keys(cardedServer.workflowToolRules)).toEqual(["investigation", "operations", "query-optimization"]);
    // The card is handed in exactly where the language states one: either way round is a host defect, by name.
    expect(() =>
      composeDeclaredServerPack(
        "acmecarded",
        cardedAgent,
        "x",
        AGENT_ANSWER_CONTRACT,
        composeDeclaredAdmission(cardedAgent.request, null),
      ),
    ).toThrow('The statement language "acmecarded" states a recommendation card and was handed none: a host defect.');
    expect(() =>
      composeDeclaredServerPack(
        "acmeread",
        agent,
        "x",
        AGENT_ANSWER_CONTRACT,
        composeDeclaredAdmission(agent.request, null),
        card,
      ),
    ).toThrow('The statement language "acmeread" states no recommendation card and was handed one: a host defect.');
    expect(offeredDeclaredReadings(agent)).toEqual([reading]);
    expect(offeredDeclaredReadings({ ...agent, readings: undefined })).toEqual([]);
  });

  test("a language whose request form states an inventory check composes both adapter functions, and one composed without its check fails by name", () => {
    const checked = acmecheckData("acmechecked", "run_acmechecked_read");
    const checkedAgent = checked.agent as NonNullable<typeof checked.agent>;
    const admission = composeDeclaredAdmission(checkedAgent.request, () => ({ admitted: true, identity: "get:x" }));
    const check = composeDeclaredInventoryCheck(() => ({ kind: "answered", answer: { kind: "unread" } }));
    const server = composeDeclaredServerPack(
      "acmechecked",
      checkedAgent,
      "x",
      AGENT_ANSWER_CONTRACT,
      admission,
      undefined,
      check,
    );
    expect(server.adapter.inventoryProblem).toBe(check.inventoryProblem);
    expect(server.adapter.planDraftIdentifiers).toBe(check.planDraftIdentifiers);
    // The check is handed in exactly where the language's request form states one: either way round is a host defect.
    expect(() => composeDeclaredServerPack("acmechecked", checkedAgent, "x", AGENT_ANSWER_CONTRACT, admission)).toThrow(
      'The statement language "acmechecked" states an inventory check and was handed none: a host defect.',
    );
    const plain = acmereadData().agent as NonNullable<ReturnType<typeof acmereadData>["agent"]>;
    expect(() =>
      composeDeclaredServerPack(
        "acmeread",
        plain,
        "x",
        AGENT_ANSWER_CONTRACT,
        composeDeclaredAdmission(plain.request, null),
        undefined,
        check,
      ),
    ).toThrow('The statement language "acmeread" states no inventory check and was handed one: a host defect.');
  });

  test("a declared data-analysis rule is the declared rule, then Studio's presentation contract and report rules", () => {
    const group = { ...acmereadDataAnalysis(), toolRule: [`Head ${randomUUID()} `, "with present_answer."] };
    const text: AgentLanguageText = { ...acmereadText(), dataAnalysis: group };
    const server = serverOf(text);

    expect(server.workflowToolRules).toEqual({
      investigation: text.investigation.toolRule as string,
      operations: OPERATIONS_TOOL_RULE,
      "data-analysis": `${written(group.toolRule, {})} ${AGENT_ANSWER_CONTRACT} ${DATA_ANALYSIS_REPORT_RULE}`,
    });
    // The workflow reads with the investigation's own definition: one object for both workflows.
    expect(Object.keys(server.toolOverrides)).toEqual(["investigation", "data-analysis"]);
    expect(server.toolOverrides["data-analysis"]).toBe(server.toolOverrides.investigation);
    expect(Object.keys(server.toolOverrides["data-analysis"] ?? {})).toEqual(["run_read_query"]);
    expect(Object.isFrozen(server.workflowToolRules)).toBe(true);
    // The contract is the one the caller hands in (the served registry hands in `AGENT_ANSWER_CONTRACT`), so the
    // composer imports nothing of the tool layer.
    const contract = `Contract ${randomUUID()}.`;
    expect(serverOf(text, contract).workflowToolRules["data-analysis"]).toBe(
      `${written(group.toolRule, {})} ${contract} ${DATA_ANALYSIS_REPORT_RULE}`,
    );
    // Studio's closing is its own two sentences: the report rule and the citation the verdict requires.
    expect(DATA_ANALYSIS_REPORT_RULE).toBe(
      "Then call compose_report. The presentation shows the result; the claims are what say what it means. At least one of those claims must cite the artifact you presented: a report about other evidence entirely is prose beside a picture, and the run is scored as not having answered.",
    );
  });

  test("a data-analysis group changes nothing but the data-analysis variant, its tool override and its rule", () => {
    const data = acmereadData();
    const agent = data.agent as NonNullable<typeof data.agent>;
    const stated: AgentLanguageText = { ...agent.text, dataAnalysis: acmereadDataAnalysis("the read") };
    const facets = (text: AgentLanguageText) => ({
      client: composeDeclaredClientPack(text),
      server: composeDeclaredServerPack(
        "acmeread",
        { ...agent, text },
        "x",
        AGENT_ANSWER_CONTRACT,
        composeDeclaredAdmission(agent.request, null),
      ),
      mcp: composeDeclaredMcpFacet({ ...agent, text }) as AgentLanguageMcpFacet,
    });
    const withGroup = facets(stated);
    const without = facets(agent.text);

    expect(servedShape(withGroup.mcp)).toEqual(servedShape(without.mcp));
    expect(withGroup.client.copy).toEqual(without.client.copy);
    expect(withGroup.client.variants.investigation).toEqual(without.client.variants.investigation);
    expect(withGroup.client.variants.operations).toBe(without.client.variants.operations);
    for (const member of [
      "planEstimateOperation",
      "evidenceEvents",
      "shortfallSentences",
      "readingRefusalHeadlines",
      "requirements",
    ] as const) {
      expect(withGroup.client[member]).toEqual(without.client[member]);
    }
    expect(withGroup.client.posture.reads(BOUNDS)).toEqual(without.client.posture.reads(BOUNDS));
    expect(withGroup.client.posture.handoverTerms(BOUNDS)).toBe(without.client.posture.handoverTerms(BOUNDS));
    expect("plan" in withGroup.client.posture).toBe("plan" in without.client.posture);

    const { adapter, toolOverrides, workflowToolRules, grounding, ...rest } = withGroup.server;
    const other = without.server;
    expect(rest).toEqual({
      baseDefinitions: other.baseDefinitions,
      answerNotADataRead: other.answerNotADataRead,
      shortfallNotices: other.shortfallNotices,
    });
    expect(adapter.readOperation).toBe(other.adapter.readOperation);
    expect(adapter.shapeAdvice).toBe(other.adapter.shapeAdvice as string);
    expect(adapter.rowCapAdvice("", "12")).toBe(other.adapter.rowCapAdvice("", "12"));
    for (const request of CORPUS) {
      expect(adapter.fingerprint(request)).toBe(other.adapter.fingerprint(request));
      expect(adapter.admit?.(request)).toEqual(other.adapter.admit?.(request));
    }
    expect(grounding.omissionAdvice).toBe(other.grounding.omissionAdvice);
    expect(grounding.ungrounded?.("d", NOUN)).toBe(other.grounding.ungrounded?.("d", NOUN));
    expect(toolOverrides.investigation?.run_read_query?.description).toBe(
      other.toolOverrides.investigation?.run_read_query?.description as string,
    );
    expect(workflowToolRules.investigation).toBe(other.workflowToolRules.investigation as string);
    expect(workflowToolRules.operations).toBe(other.workflowToolRules.operations as string);
    // Without the group, no member of the workflow at all.
    for (const member of [without.client.variants, other.toolOverrides, other.workflowToolRules]) {
      expect(Object.hasOwn(member, "data-analysis")).toBe(false);
    }
  });

  test("a declared language's ungrounded planning sentences reach its server pack's grounding as a frozen list, and a language stating none carries no such member", () => {
    const sentences = [`Draft ${randomUUID()}.`, `Name ${randomUUID()}.`, `Say ${randomUUID()}.`];
    const text = acmereadText();
    const stated: AgentLanguageText = { ...text, grounding: { ...text.grounding, ungroundedPlanning: sentences } };
    const server = serverOf(stated);

    expect(server.grounding.ungroundedPlanning).toEqual(sentences);
    expect(Object.isFrozen(server.grounding.ungroundedPlanning)).toBe(true);
    // A copy: the composed list is not the declaration's own array, so nothing the manifest holds is handed out.
    expect(server.grounding.ungroundedPlanning).not.toBe(sentences);
    // The other grounding members are the ones a language stating none composes.
    const plain = serverOf(text);
    expect(server.grounding.omissionAdvice).toBe(plain.grounding.omissionAdvice);
    expect(server.grounding.ungrounded?.("d", NOUN)).toBe(plain.grounding.ungrounded?.("d", NOUN));
    expect(Object.hasOwn(plain.grounding, "ungroundedPlanning")).toBe(false);
  });

  test("a declared language's plan may be prose with its own plan posture", async () => {
    const data = acmereadData();
    const agent = data.agent as NonNullable<typeof data.agent>;
    const { text } = agent;
    const plan = {
      qualifier: `plans only ${randomUUID()}`,
      title: [`Plan mode ${randomUUID()}`, " reads nothing"],
      body: `A plan is prose ${randomUUID()}.`,
    };
    const stated: AgentLanguageText = {
      ...text,
      investigation: { ...text.investigation, planDeliverable: "prose" },
      posture: { ...text.posture, plan },
    };
    const client = composeDeclaredClientPack(stated);
    expect(client.variants.investigation?.planDeliverable).toEqual({ kind: "prose" });
    expect(Object.isFrozen(client.variants.investigation?.planDeliverable)).toBe(true);
    expect(client.posture.plan?.()).toEqual({
      qualifier: plan.qualifier,
      title: written(plan.title, {}),
      body: plan.body,
    });
    // Every other member is the one the language composes with neither stated.
    const today = composeDeclaredClientPack(text);
    expect(client.copy).toEqual(today.copy);
    expect<unknown>({ ...client.variants.investigation, planDeliverable: "inherits" }).toEqual(
      today.variants.investigation,
    );
    expect(client.posture.reads(BOUNDS)).toEqual(today.posture.reads(BOUNDS));
    expect(client.posture.handoverTerms(BOUNDS)).toBe(today.posture.handoverTerms(BOUNDS));

    // Each absent, or at the value it reads as, composes today's facet: the shared plan and no plan arm.
    for (const unstated of [
      text,
      {
        ...text,
        investigation: { ...text.investigation, planDeliverable: "inherits" },
        posture: { ...text.posture, plan: null },
      },
    ] as const satisfies readonly AgentLanguageText[]) {
      const composed = composeDeclaredClientPack(unstated);
      expect(composed.variants.investigation?.planDeliverable).toBe("inherits");
      expect("plan" in composed.posture).toBe(false);
    }

    // The served registry reads the declared deliverable: a plan of the language's investigation is prose.
    const served = { ...data, agent: { ...agent, text: stated } };
    await withCatalog(mcpPackageLanguageCatalog({ id: "acmeplanprose", data: served }), () => {
      expect(planDeliverableOf(data.name as AgentDeclaredLanguageId, "investigation", servedClientPacks())).toEqual({
        kind: "prose",
      });
    });
  });

  test("a declared read-past text follows why the result was cut and reads one row in the singular", () => {
    const agent = acmereadData().agent as NonNullable<ReturnType<typeof acmereadData>["agent"]>;
    const mcp = agent.mcp as NonNullable<typeof agent.mcp>;
    // Words generated at run time, so no other text of the fixture can answer them.
    const rowsWay = `raise max_rows ${randomUUID()}`;
    const bytesWay = `read less ${randomUUID()}`;
    const { title, description, fewerFields, rowOverCap } = mcp.text;
    const facet = composeDeclaredMcpFacet({
      ...agent,
      mcp: {
        ...mcp,
        text: {
          title,
          description,
          fewerFields,
          rowOverCap,
          readPastByCut: {
            maxRows: {
              one: `read past the 1 row returned, ${rowsWay}.`,
              many: ["read past the ", { fill: "shown" }, ` rows returned, ${rowsWay}.`],
            },
            resultBytes: {
              one: `read past the 1 row returned, ${bytesWay}.`,
              many: ["read past the ", { fill: "shown" }, ` rows returned, ${bytesWay}.`],
            },
          },
        },
      },
    });
    if (facet?.fence !== "language-admission") throw new Error("acmeread states a tool fenced by its request form");

    expect(facet.words.readPast(12, "max_rows", "x")).toBe(`read past the 12 rows returned, ${rowsWay}.`);
    expect(facet.words.readPast(12, "result_bytes", "x")).toBe(`read past the 12 rows returned, ${bytesWay}.`);
    expect(facet.words.readPast(1, "max_rows", "x")).toBe(`read past the 1 row returned, ${rowsWay}.`);
    expect(facet.words.readPast(1, "result_bytes", "x")).toBe(`read past the 1 row returned, ${bytesWay}.`);
    // A manifest that states one text for both cuts answers it for each cut and count, as before.
    const one = composeDeclaredMcpFacet(agent);
    if (one?.fence !== "language-admission") throw new Error("acmeread states a tool fenced by its request form");
    const text = mcp.text.readPast as AgentText;
    expect(one.words.readPast(1, "max_rows", "x")).toBe(written(text, { shown: "1" }));
    expect(one.words.readPast(12, "result_bytes", "x")).toBe(written(text, { shown: "12" }));
  });

  test("a declared MCP tool states its least timeout, whether its answers carry warnings and whether it withholds the database setting, and each member absent or at its fixed value composes today's facet", () => {
    const agent = acmereadData().agent as NonNullable<ReturnType<typeof acmereadData>["agent"]>;
    const mcp = agent.mcp as NonNullable<typeof agent.mcp>;
    const why = `Each read waits for its window ${randomUUID()}`;
    const stated = composeDeclaredMcpFacet({
      ...agent,
      mcp: { ...mcp, leastTimeout: { ms: 5000, why: [why, "."] }, answersWarnings: true, withholdsDatabase: true },
    });
    expect(stated?.leastTimeout).toEqual({ ms: 5000, why: `${why}.` });
    expect(stated?.answersWarnings).toBe(true);
    expect(stated?.withholdsDatabase).toBe(true);

    // Absent, or at the value an absent member reads as, each composes no member at all, as today.
    const today = servedShape(composeDeclaredMcpFacet(agent) as AgentLanguageMcpFacet);
    for (const fixed of [
      mcp,
      { ...mcp, leastTimeout: null, answersWarnings: false, withholdsDatabase: false },
    ] as const satisfies readonly NonNullable<typeof agent.mcp>[]) {
      const facet = composeDeclaredMcpFacet({ ...agent, mcp: fixed }) as AgentLanguageMcpFacet;
      for (const member of ["leastTimeout", "answersWarnings", "withholdsDatabase"]) {
        expect({ member, stated: member in facet }).toEqual({ member, stated: false });
      }
      expect(servedShape(facet)).toEqual(today);
    }
  });

  test("a declared text naming a placeholder Studio does not fill is refused by name", () => {
    // What each text is composed into: one accessor for every text the SDK names, each handed `text`.
    const accessors: Readonly<Record<string, Readonly<Record<string, (text: AgentLanguageText) => string>>>> = {
      copy: {
        subject: (t) => composeDeclaredClientPack(t).copy.subject,
        noun: (t) => composeDeclaredClientPack(t).copy.noun,
        writes: (t) => composeDeclaredClientPack(t).copy.writes,
        reached: (t) => composeDeclaredClientPack(t).copy.reached,
        defect: (t) => composeDeclaredClientPack(t).copy.defect,
      },
      investigation: {
        classifierDescription: (t) =>
          composeDeclaredClientPack(t).variants.investigation?.classifierDescription as string,
        objective: (t) => composeDeclaredClientPack(t).variants.investigation?.objective as string,
        toolDescription: (t) => serverOf(t).toolOverrides.investigation?.run_read_query?.description as string,
        toolRule: (t) => serverOf(t).workflowToolRules.investigation as string,
      },
      dataAnalysis: {
        classifierDescription: (t) =>
          composeDeclaredClientPack(t).variants["data-analysis"]?.classifierDescription as string,
        objective: (t) => composeDeclaredClientPack(t).variants["data-analysis"]?.objective as string,
        // The declared rule, read before the closing Studio appends after one space.
        toolRule: (t) =>
          (serverOf(t).workflowToolRules["data-analysis"] as string).slice(
            0,
            -` ${AGENT_ANSWER_CONTRACT} ${DATA_ANALYSIS_REPORT_RULE}`.length,
          ),
      },
      posture: {
        qualifier: (t) => composeDeclaredClientPack(t).posture.reads(BOUNDS).qualifier,
        title: (t) => composeDeclaredClientPack(t).posture.reads(BOUNDS).title,
        body: (t) => composeDeclaredClientPack(t).posture.reads(BOUNDS).body,
        handover: (t) => composeDeclaredClientPack(t).posture.handoverTerms(BOUNDS),
      },
      grounding: {
        omissionAdvice: (t) => serverOf(t).grounding.omissionAdvice,
        ungrounded: (t) => serverOf(t).grounding.ungrounded?.("", NOUN).slice(1) as string,
      },
      advice: {
        rowCap: (t) => serverOf(t).adapter.rowCapAdvice("", "12"),
        shape: (t) => serverOf(t).adapter.shapeAdvice as string,
      },
    };
    const studioValues: Readonly<Record<string, string>> = { rows: "7", seconds: "2.5", noun: "topic", allowed: "12" };
    const every = Object.keys(studioValues);

    // The composer fills each text with exactly the values the SDK's table lists for it, and no other.
    expect(Object.keys(accessors)).toEqual(Object.keys(AGENT_TEXT_FILLS));
    for (const [group, texts] of Object.entries(AGENT_TEXT_FILLS)) {
      const fills = texts as Readonly<Record<string, readonly string[]>>;
      expect(Object.keys(accessors[group] as object)).toEqual(Object.keys(fills));
      for (const [name, names] of Object.entries(fills)) {
        const read = (accessors[group] as Record<string, (text: AgentLanguageText) => string>)[name] as (
          text: AgentLanguageText,
        ) => string;
        const marker = randomUUID();
        const filled = withText(group, name, [marker, ...names.flatMap((fill) => ["|", { fill }])]);
        expect(read(filled)).toBe([marker, ...names.map((fill) => `|${studioValues[fill]}`)].join(""));
        for (const other of every.filter((fill) => !names.includes(fill))) {
          expect(() => read(withText(group, name, [marker, { fill: other }]))).toThrow(
            `The agent text names the fill "${other}", which Studio was not handed for it.`,
          );
        }
      }
    }

    // The data such a composer would read is refused before it is composed, by name at the fill's pointer.
    const validator = compileManifestValidator(
      readFileSync(path.join(import.meta.dir, "../../../../packages/provider-sdk/src/manifest/manifest.schema.json")),
    );
    const engine = JSON.parse(
      readFileSync(
        path.join(import.meta.dir, "../../../../packages/provider-sdk/tests/fixtures/minimal-manifest.json"),
        "utf8",
      ),
    ).engines[0];
    engine.agent = { statementLanguage: "acmeread", overlay: { dialect: null, grounding: null } };
    engine.statementLanguageData = acmereadData();
    expect(validator.validateEngine(engine).admitted).toBe(true);
    engine.statementLanguageData.agent.text.posture.title = ["Bounded to ", { fill: "allowed" }];
    expect(validator.validateEngine(engine)).toEqual({
      admitted: false,
      refusals: [
        {
          code: "PROVIDER_SCHEMA_INVALID",
          rule: "agent-text-fill-unknown",
          pointer: "/statementLanguageData/agent/text/posture/title/1/fill",
        },
      ],
    });

    // The MCP statement tool's texts, by the same rule: each filled with exactly its own values, and the data naming
    // any other refused at the fill's pointer.
    const mcpAccessors: Readonly<Record<string, (text: AgentMcpText) => string>> = {
      title: (t) => mcpFacetOf(t).title,
      description: (t) => mcpFacetOf(t).describe({ engines: "E", limits: "L" }),
      fewerFields: (t) => mcpWordsOf(t).fewerFields,
      readPast: (t) => mcpWordsOf(t).readPast(12, "max_rows", "x"),
      rowOverCap: (t) => mcpWordsOf(t).rowOverCap,
    };
    const mcpValues: Readonly<Record<string, string>> = { engines: "E", limits: "L", shown: "12" };
    const everyValue = [...every, ...Object.keys(mcpValues)];
    expect(Object.keys(mcpAccessors)).toEqual(Object.keys(AGENT_MCP_TEXT_FILLS));
    for (const [name, names] of Object.entries(AGENT_MCP_TEXT_FILLS)) {
      const read = mcpAccessors[name] as (text: AgentMcpText) => string;
      const marker = randomUUID();
      const filled = withMcpText(name, [marker, ...names.flatMap((fill) => ["|", { fill }])]);
      expect(read(filled)).toBe([marker, ...names.map((fill) => `|${mcpValues[fill]}`)].join(""));
      for (const other of everyValue.filter((fill) => !(names as readonly string[]).includes(fill))) {
        expect(() => read(withMcpText(name, [marker, { fill: other }]))).toThrow(
          `The agent text names the fill "${other}", which Studio was not handed for it.`,
        );
      }
    }
    engine.statementLanguageData = acmereadData();
    engine.statementLanguageData.agent.mcp.text.readPast = ["read past ", { fill: "rows" }];
    expect(validator.validateEngine(engine)).toEqual({
      admitted: false,
      refusals: [
        {
          code: "PROVIDER_SCHEMA_INVALID",
          rule: "agent-text-fill-unknown",
          pointer: "/statementLanguageData/agent/mcp/text/readPast/1/fill",
        },
      ],
    });
  });

  test("a declared MCP tool whose name a module language's tool or another declared language's tool holds is refused by name when the registries are composed", () => {
    const moduleTools = Object.values(agentLanguageMcpFacets()).flatMap((facet) =>
      facet === null ? [] : [facet.tool],
    );
    // SQL's statement tool, the one module language's tool since LibreDB's libredbkv became its provider package's data
    // (#3182).
    expect(moduleTools).toContain("run_read_query");
    const declaring = (id: string, tool: string | null): DeclaredAgentLanguage => {
      const agent = acmereadData().agent as NonNullable<ReturnType<typeof acmereadData>["agent"]>;
      return {
        id: id as AgentDeclaredLanguageId,
        agent: { ...agent, mcp: tool === null ? null : { ...acmereadMcp(), tool } },
      };
    };

    const facets = declaredMcpFacets(
      [declaring("acmeread", "run_acme_read"), declaring("acmeplain", null)],
      moduleTools,
    );
    expect(Object.keys(facets)).toEqual(["acmeread", "acmeplain"]);
    expect<string | undefined>(facets.acmeread?.tool).toBe("run_acme_read");
    expect(facets.acmeplain).toBeNull();
    expect(Object.isFrozen(facets)).toBe(true);
    // Two languages with no tool clash on nothing.
    expect(declaredMcpFacets([declaring("acmeone", null), declaring("acmetwo", null)], moduleTools)).toEqual({
      acmeone: null,
      acmetwo: null,
    });

    for (const tool of ["run_read_query"]) {
      expect(() => declaredMcpFacets([declaring("acmeread", tool)], moduleTools)).toThrow(
        `The MCP statement tool "${tool}" is declared as data and is also a module language's tool of this build.`,
      );
    }
    expect(() =>
      declaredMcpFacets([declaring("acmeread", "run_acme_read"), declaring("acmeother", "run_acme_read")], moduleTools),
    ).toThrow('The MCP statement tool "run_acme_read" is declared as data twice.');
  });

  test("fillAgentText writes a text's parts as declared, each fill replaced by its value", () => {
    expect(fillAgentText("As written {rows}.", { rows: "7" })).toBe("As written {rows}.");
    expect(fillAgentText(["a", { fill: "rows" }, "b", { fill: "rows" }], { rows: "7" })).toBe("a7b7");
    expect(() => fillAgentText(["a", { fill: "rows" }], {})).toThrow(
      'The agent text names the fill "rows", which Studio was not handed for it.',
    );
    expect(() => fillAgentText([{ fill: "toString" }], {})).toThrow('"toString"');
  });

  test("a declared read's repair identity is one for one read however it is written, and a refused request is identified by its text", () => {
    const form = acmereadForm();
    const { fingerprint } = composeDeclaredServerPack(
      "acmeread",
      { request: form, text: acmereadText(), mcp: null },
      "x",
      "x",
      composeDeclaredAdmission(form, null),
    ).adapter;
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");

    for (const request of CORPUS) {
      const refused = admitDeclaredRequest(form, request) !== null;
      expect({ request, identity: declaredRequestIdentity(form, request) === null }).toEqual({
        request,
        identity: refused,
      });
    }
    expect(declaredRequestIdentity(form, '{"read":"topics"}')).toBe('{"read":"topics","limit":50}');
    expect(declaredRequestIdentity(form, '{"topic":"orders","read":"offsets"}')).toBe(
      '{"read":"offsets","topic":"orders","limit":50}',
    );
    expect(fingerprint('{"read":"topics"}')).toBe(sha('acmeread:{"read":"topics","limit":50}'));

    const alike = [
      ['{"read":"topics"}', '{ "read" : "topics" }'],
      ['{"read":"topics"}', '{"limit":50,"read":"topics"}'],
      ['{"read":"topics","limit":5.0}', '{"read":"topics","limit":5}'],
    ];
    for (const [first, second] of alike) expect(fingerprint(first as string)).toBe(fingerprint(second as string));
    expect(fingerprint('{"read":"topics","limit":49}')).not.toBe(fingerprint('{"read":"topics"}'));

    // Negative zero and zero are one read where the range admits them.
    const signed = acmereadForm();
    const limit = signed.common[0] as (typeof signed.common)[number];
    const widened = { ...signed, common: [{ ...limit, rule: { ...limit.rule, minimum: -5 } }] } as typeof signed;
    expect(declaredRequestIdentity(widened, '{"read":"topics","limit":-0}')).toBe(
      declaredRequestIdentity(widened, '{"read":"topics","limit":0}'),
    );

    // A refused request is identified by its raw text: stable for one text, different for two spellings.
    expect(fingerprint('{"read":"nope"}')).toBe(sha('acmeread-raw:{"read":"nope"}'));
    expect(fingerprint('{"read":"nope"}')).toBe(fingerprint('{"read":"nope"}'));
    expect(fingerprint('{"read":"nope"}')).not.toBe(fingerprint('{ "read":"nope"}'));
    // The language's name is part of the identity.
    const other = composeDeclaredServerPack(
      "acmereadtwo",
      { request: form, text: acmereadText(), mcp: null },
      "x",
      "x",
      composeDeclaredAdmission(form, null),
    ).adapter;
    expect(other.fingerprint('{"read":"topics"}')).not.toBe(fingerprint('{"read":"topics"}'));
  });

  test("the MCP facet the served registry serves for a granted declared language is the one composed from its declaration", async () => {
    // A planted package engine granted its own declared language, which MCP serves on its own tool.
    const data = acmereadData();
    if (data.agent === null) throw new Error("the planted language data states no agent part");
    const composed = composeDeclaredMcpFacet(data.agent);
    if (composed === null) throw new Error("the planted language data states no MCP part");
    await withCatalog(mcpPackageLanguageCatalog({ id: "acmemcpfacet", data }), () => {
      const facet = agentLanguageMcpFacets()[data.name as AgentDeclaredLanguageId];
      expect(facet === null || facet === undefined ? facet : servedShape(facet)).toEqual(servedShape(composed));
    });
  });

  test("the declared statement languages are the projection's data, equal to the committed declarations'", () => {
    const projected = Object.values(legacyRows(BUNDLED_STATEMENT_LANGUAGE_DATA)).filter((data) => data !== null);
    // The projection is built from the committed declarations alone, so a provider package's language is not in it.
    expect(projected).toEqual(
      shippedStatementLanguages()
        .filter(({ source }) => source === "declaration")
        .map(({ data }) => data),
    );
    // The languages every shipped engine's declaration or manifest states as data: the projection holds exactly the
    // legacy engines' part of them.
    const stated = shippedEngines().flatMap(({ layout, declaration }) =>
      declaration.statementLanguageData === null ? [] : [{ layout, name: declaration.statementLanguageData.name }],
    );
    expect(stated.length).toBeGreaterThan(0);
    expect(projected.map(({ name }) => name)).toEqual(
      stated.filter(({ layout }) => layout === "legacy").map(({ name }) => name),
    );
    // The bundled registry composes exactly the projection's languages that state an agent part, in its order.
    expect<readonly string[]>(DECLARED_AGENT_LANGUAGES.map(({ id }) => id)).toEqual(
      projected.filter((data) => data.agent !== null).map(({ name }) => name),
    );
    expect(Object.isFrozen(BUNDLED_STATEMENT_LANGUAGE_DATA)).toBe(true);
  });
});

/** The server facet composed from `text` and the crafted form, a data analysis rule closed with `answerContract`. */
function serverOf(text: AgentLanguageText, answerContract: string = AGENT_ANSWER_CONTRACT) {
  const form = acmereadForm();
  return composeDeclaredServerPack(
    "acmeread",
    { request: form, text, mcp: null },
    "x",
    answerContract,
    composeDeclaredAdmission(form, null),
  );
}

/** The `[code, message]` of each issue `schema` finds in `value`, none where it admits the value. */
function issuesOf(schema: z.ZodType, value: unknown): readonly (readonly [string, string])[] {
  return (schema.safeParse(value).error?.issues ?? []).map((issue) => [issue.code, issue.message] as const);
}

/**
 * What an MCP facet serves, written out as data: its members by name, each function member read on fixed values, and
 * its statement input's issues on a few values, so two facets compare member for member.
 */
function servedShape(facet: AgentLanguageMcpFacet) {
  const { describe, statementInput, ...members } = facet;
  const words =
    facet.fence === "language-admission"
      ? {
          ...facet.words,
          readPast: [facet.words.readPast(12, "max_rows", "x"), facet.words.readPast(12, "result_bytes", "y")],
        }
      : null;
  return {
    ...members,
    members: Object.keys(facet).sort(),
    describe: describe({ engines: "E", limits: "L" }),
    statementInput: ["", "x", 5, null].map((value) => issuesOf(statementInput, value)),
    words,
  };
}

/** The MCP facet composed from the crafted agent part with its MCP texts `text`. */
function mcpFacetOf(text: AgentMcpText) {
  const agent = acmereadData().agent as NonNullable<ReturnType<typeof acmereadData>["agent"]>;
  const facet = composeDeclaredMcpFacet({ ...agent, mcp: { ...acmereadMcp(), text } });
  if (facet === null) throw new Error("the crafted agent part states an MCP statement tool");
  return facet;
}

/** The words of the MCP facet composed from the crafted agent part with its MCP texts `text`. */
function mcpWordsOf(text: AgentMcpText) {
  const facet = mcpFacetOf(text);
  if (facet.fence !== "language-admission") throw new Error("a declared tool is fenced by its request form");
  return facet.words;
}

/** The crafted MCP texts with the text `name` replaced by `parts`. */
function withMcpText(name: string, parts: AgentText): AgentMcpText {
  const text = { ...acmereadMcp().text } as unknown as Record<string, AgentText>;
  text[name] = parts;
  return text as unknown as AgentMcpText;
}

/** The crafted text, stating a data analysis group, with its text `group`.`name` replaced by `parts`. */
function withText(group: string, name: string, parts: AgentText): AgentLanguageText {
  const text = { ...acmereadText(), dataAnalysis: acmereadDataAnalysis() } as unknown as Record<
    string,
    Record<string, AgentText>
  >;
  (text[group] as Record<string, AgentText>)[name] = parts;
  return text as unknown as AgentLanguageText;
}
