/**
 * Cypher as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces (Studio's src/lib/agent/languages/cypher,
 * src/lib/db/operations/cypher-admission.ts and src/lib/db/graph/cypher/destructive.ts at 99045ca7a).
 *
 * tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server, adapter and MCP facets and the
 * confirmation vocabulary), rendered for the fixed values it names, the legacy admission's code and sentence over one
 * text per refusal, and its code and repair fingerprint over every seed of tests/helpers/reader-corpus.ts. It was
 * written by the lane's generator from Studio's tree, never typed.
 *
 * Studio composes a declared language's facets from this data: it fixes the read operation `cypher.query.read`, the
 * statement argument, no advice keys, the repair fingerprint (the SHA-256 of `cypher:` and the reader's identity, or of
 * `cypher-raw:` and the text where the admission refuses it), and the workflow rules (the investigation rule stated
 * here, its own operations rule, and the data analysis rule stated here closed by its own presentation contract and
 * report rules, one space apart). What the package holds is held here.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { RequestReading } from "@libredb/provider-sdk/calls";
import {
  type AgentRequestForm,
  admitDeclaredRequest,
  type ProviderManifest,
  type StatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { NEO4J_FUNCTIONS } from "../../src/functions";
import { neo4jLabels } from "../../src/labels";
import { readCypherAgentRequest } from "../../src/language";
import legacy from "../fixtures/legacy-language.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null) throw new Error("The language data states no agent leg.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;
const mcp = agent.mcp;
if (mcp == null) throw new Error("The language data states no MCP tool.");

type Part = string | { readonly fill: string };

/** A text of the data, its fills filled from `values`; a fill with no value fails the case by name. */
function filled(parts: string | readonly Part[] | undefined, values: Readonly<Record<string, string>> = {}): string {
  if (parts === undefined) throw new Error("the data states no such text");
  if (typeof parts === "string") return parts;
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      const value = values[part.fill];
      if (value === undefined) throw new Error(`no value for the fill ${part.fill}`);
      return value;
    })
    .join("");
}

/** What an agent request meets: the form's steps, then the package's reader through the function table. */
function admit(request: string): RequestReading {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = NEO4J_FUNCTIONS.neo4j[form.reader as keyof typeof NEO4J_FUNCTIONS.neo4j] as (
    request: string,
  ) => RequestReading;
  return reader(request);
}

/** The SHA-256 of the text Studio's repair fingerprint hashes for a request: its identity, or its raw text. */
function fingerprint(request: string): string {
  const reading = admit(request);
  const canonical = reading.admitted ? `${data.name}:${reading.identity}` : `${data.name}-raw:${request}`;
  return createHash("sha256").update(canonical).digest("hex");
}

describe("the confirmation gate's reading", () => {
  test("the gate names no operation of a Cypher text and decides alone, as the legacy vocabulary did, so no text asks", () => {
    // The legacy row's set was empty, its reader named nothing and it decided alone; it stated no safety analysis
    // refusal and no text bound, which the gate read as sent and unbounded.
    expect(legacy.confirmation).toEqual({
      operations: [],
      decidesAlone: true,
      safetyAnalysis: true,
      maxTextBytes: null,
    });
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "names-no-operation",
      decidesAlone: legacy.confirmation.decidesAlone,
      safetyAnalysis: legacy.confirmation.safetyAnalysis,
      maxTextBytes: legacy.confirmation.maxTextBytes,
    });
    expect(data.confirmation.function).toBeUndefined();
  });
});

describe("the request form and its reader", () => {
  test("a request is one statement read by the package's reader, within the legacy admission's bound", () => {
    expect(data.name).toBe("cypher");
    expect(engine?.agent?.statementLanguage).toBe(data.name);
    expect(legacy.readOperation).toBe(`${data.name}.query.read`);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(form.reader).toBe("cypherAgentRequest");
    expect(NEO4J_FUNCTIONS.neo4j.cypherAgentRequest).toBe(readCypherAgentRequest);
  });

  test("the form's two steps answer the legacy admission's codes and sentences", () => {
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty).toEqual({
      code: legacy.admission.blank.code,
      sentence: legacy.admission.blank.message,
    });
    expect(admit("x".repeat(form.maxCharacters + 1))).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(admit("   ")).toEqual({ admitted: false, refusal: "empty" });
  });

  test("each seed is admitted or refused by the legacy admission's code, and its repair fingerprint is the legacy one", () => {
    // The reader answers the legacy code for every rule, so a refusal is named as it was; Studio's fingerprint of an
    // admitted read hashes the reader's identity, byte for byte the legacy fingerprint's text.
    const differing = legacy.admission.seeds.flatMap((seed) => {
      const reading = admit(seed.text);
      const code = reading.admitted ? null : reading.refusal;
      return code === seed.code && fingerprint(seed.text) === seed.fingerprint ? [] : [{ seed, reading }];
    });
    expect(differing).toEqual([]);
    expect(legacy.admission.seeds.filter((seed) => seed.code === null).length).toBeGreaterThan(10);
  });

  test("every code the reader answers is declared, with a sentence cut from the legacy one that quotes nothing of the request", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const legacyCodes = Object.keys(legacy.admission.refusals);
    expect([...declared].sort()).toEqual([...legacyCodes].sort());
    for (const [code, refusal] of Object.entries(legacy.admission.refusals)) {
      expect({ code, reading: admit(refusal.text) }).toEqual({ code, reading: { admitted: false, refusal: code } });
      const sentence = form.readerRefusals.answered.find((answered) => answered.code === code)?.sentence ?? "";
      expect(sentence.endsWith(" Nothing was sent.")).toBe(true);
      expect(refusal.sentence.endsWith(" Nothing was sent.")).toBe(true);
      // A legacy sentence that quotes nothing of the request is kept byte for byte; every other one is cut where it
      // quoted the request, a word, a name, a count or a position.
      const kept = ["agent-carriage-return", "agent-comment", "empty"].includes(code);
      expect({ code, kept: sentence === refusal.sentence }).toEqual({ code, kept });
      if (!kept) expect(sentence).not.toContain(refusal.text);
    }
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: "The statement could not be read. Nothing was sent.",
    });
  });
});

describe("the agent's words", () => {
  test("the copy, the investigation and the data analysis words are the legacy pack's", () => {
    expect(legacy.copy.argument).toBe("statement");
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(text.copy).toEqual({
      subject: legacy.copy.subject,
      noun: legacy.copy.noun,
      writes: legacy.copy.writes,
      reached: legacy.copy.reached,
      defect: legacy.copy.defect,
    });
    expect(legacy.variants).toEqual(["data-analysis", "investigation", "operations"]);
    expect(text.investigation).toEqual({
      classifierDescription: legacy.investigation.classifierDescription,
      objective: legacy.investigation.objective,
      toolDescription: legacy.investigation.toolDescription,
      toolRule: legacy.investigation.toolRule,
      planDeliverable: "inherits",
    });
    expect(legacy.investigation.canAutoExecute).toBe(false);
    const analysis = text.dataAnalysis;
    if (analysis === undefined) throw new Error("The data states no data analysis group.");
    expect(analysis.classifierDescription).toBe(legacy.dataAnalysis.classifierDescription);
    expect(analysis.objective).toBe(legacy.dataAnalysis.objective);
    // Studio closes a declared data analysis rule with its own presentation contract and report rules, one space apart.
    expect(`${filled(analysis.toolRule)} ${legacy.dataAnalysis.close}`).toBe(legacy.dataAnalysis.toolRule);
    expect(analysis.planStatement).toBe(legacy.dataAnalysis.planDeliverable.noun);
    expect(legacy.dataAnalysis.tools).toEqual(["run_read_query", "present_answer", "compose_report"]);
    expect(legacy.dataAnalysis.canAutoExecute).toBe(false);
  });

  test("the posture filled with the legacy budget is the legacy posture", () => {
    const values = {
      rows: String(legacy.posture.budget.maxResultRows),
      seconds: String(legacy.posture.budget.statementTimeoutMs / 1000),
    };
    expect({
      qualifier: filled(text.posture.qualifier, values),
      title: filled(text.posture.title, values),
      body: filled(text.posture.body, values),
      handover: filled(text.posture.handover),
    }).toEqual({
      qualifier: legacy.posture.qualifier,
      title: legacy.posture.title,
      body: legacy.posture.body,
      handover: legacy.posture.handover,
    });
    expect(text.posture.plan).toBeUndefined();
  });

  test("the grounding and the advice are the legacy server's, filled", () => {
    expect(legacy.grounding.relations).toBe(false);
    expect(text.grounding.omissionAdvice).toBe(legacy.grounding.omissionAdvice);
    // Studio joins the reason a run is ungrounded and the declared text with a newline.
    expect(
      `${legacy.grounding.ungrounded.detail}\n${filled(text.grounding.ungrounded, { noun: legacy.grounding.ungrounded.noun })}`,
    ).toBe(legacy.grounding.ungrounded.text);
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(text.advice.shape).toBe(legacy.advice.shape);
  });

  test("written in is the legacy provider's statement language label", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toBe(neo4jLabels().statementLanguage);
  });

  test("the MCP tool run_cypher_read states the legacy facet's name, title and words, filled", () => {
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
    expect(legacy.mcp.takesDatabase).toBe(false);
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(
      filled(mcp.text.description, { engines: legacy.mcp.description.engines, limits: legacy.mcp.description.limits }),
    ).toBe(legacy.mcp.description.text);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.readPast, { shown: String(legacy.mcp.readPast.shown) })).toBe(legacy.mcp.readPast.text);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused request never reached is the copy's own word.
    expect(filled(text.copy.reached)).toBe(legacy.mcp.reached);
    expect(mcp.leastTimeout).toBeUndefined();
  });
});
