/**
 * promql as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces (Studio's src/lib/agent/languages/promql,
 * src/lib/db/operations/promql-admission.ts and src/lib/languages/promql/destructive.ts at 177f9e83a and at
 * f9642db38, whose texts are equal). The legacy agent test's titles (tests/unit/lib/agent/promql-language.test.ts) are kept where the package
 * holds what they assert, its data analysis title among them: the data states the data analysis group, which is what
 * offers that workflow.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitPromqlStatement` with the legacy
 * reader) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts, plus the form's own steps
 * (past the bound, blank): each admitted request with its legacy repair fingerprint's text, each refused one with its
 * legacy code and the rule its legacy sentence named; and the legacy confirmation gate's reading of every request,
 * which named no operation. tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server and
 * adapter facets and the confirmation vocabulary), rendered for the fixed values it names. Both were written by the
 * lane's generators from Studio's tree, never typed; every character past ASCII is written as an escape.
 *
 * Studio composes a declared language's facets from this data: it fixes the read operation `promql.query.read`, the
 * statement argument, no advice keys, the repair fingerprint (the SHA-256 of `promql:` and the reader's identity, or of
 * `promql-raw:` and the text where the admission refuses it), and the workflow rules (the investigation rule stated
 * here, its own operations rule, and the data analysis rule stated here closed by its own presentation contract and
 * report rules, one space apart). It also fixes the data analysis workflow's tools, its narrowed extra, its verifier and
 * that nothing auto-executes, and offers that workflow because the data states its group. What the package holds is
 * held here.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import {
  AGENT_WORKFLOW_TOOLS,
  type AgentRequestForm,
  admitDeclaredRequest,
  type ProviderManifest,
  type StatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { PROMETHEUS_AGENT_PROJECTION } from "../../src/agent-projection";
import { PROMETHEUS_AGENT_READS } from "../../src/agent-statement";
import record from "../../src/index";
import { readPrometheusAgentRequest } from "../../src/language";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null) throw new Error("The language data states no agent leg.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;

/** What the legacy rules, grounding advice and ungrounded note say of each withheld item, in the projection's words. */
const WITHHELD = `${PROMETHEUS_AGENT_PROJECTION.flags} ${PROMETHEUS_AGENT_PROJECTION.urls} ${PROMETHEUS_AGENT_PROJECTION.residual}`;

/** The legacy budgets the fixture renders the posture for. */
const BUDGET = legacy.posture.budget;
const POSTURE_VALUES = { rows: String(BUDGET.maxResultRows), seconds: String(BUDGET.statementTimeoutMs / 1000) };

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

/** What an agent request meets: the form's steps, then the package's reader through the entry's function table. */
function admit(request: string): RequestReading {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.prometheus?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The text Studio's repair fingerprint hashes for an admitted request: the language's name and the identity. */
function fingerprintText(request: string): string {
  const reading = admit(request);
  if (!reading.admitted) throw new Error(`refused an admitted request: ${JSON.stringify(request)}`);
  return `${data.name}:${reading.identity}`;
}

/** The sentence a refusal of `code` answers: the form's own step's, else the reader's declared one. */
function sentenceOf(code: string): string {
  const declared = [form.refusals.tooLong, form.refusals.empty, ...form.readerRefusals.answered].find(
    (refusal) => refusal.code === code,
  );
  if (declared === undefined) throw new Error(`no declared refusal for ${code}`);
  return declared.sentence;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];
const verdicts = admission.verdicts as readonly (readonly (string | number)[])[];

describe("the confirmation gate's reading", () => {
  test("the gate names no operation of a PromQL text and decides alone, as the legacy vocabulary did, so no text asks", () => {
    // names-no-operation names no operation for any text, and operations lists none that asks: the legacy row's read
    // answered no operation for every request of the corpus, its operation set was empty and it decided alone, so
    // neither a one-click nor a typed confirmation is ever asked, as before.
    expect(legacy.confirmation.operations).toEqual([]);
    expect(admission.confirmation).toEqual({ operationsNamed: [], read: corpus.length });
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "names-no-operation",
      decidesAlone: legacy.confirmation.decidesAlone,
      safetyAnalysis: legacy.confirmation.safetyAnalysis,
      maxTextBytes: null,
    });
    expect(data.confirmation.decidesAlone).toBe(true);
    // The legacy row declared no `safetyAnalysis: false`, so the gate would have sent a text it asked about; it asks
    // about none, and the data states the legacy row's value.
    expect(data.confirmation.safetyAnalysis).toBe(true);
    expect(data.confirmation.function).toBeUndefined();
  });
});

describe("the request form and its reader", () => {
  test("a request line is read by the package's reader", () => {
    expect(data.name).toBe("promql");
    expect(engine?.agent?.statementLanguage).toBe(data.name);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(4096);
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(form.reader).toBe("promqlAgentRequest");
    expect(record.functions?.prometheus?.[form.reader]).toBe(readPrometheusAgentRequest);
    expect(admit('sum by (job) (up{job="prometheus"})')).toEqual({
      admitted: true,
      identity: 'sum by (job) (up{job="prometheus"})',
    });
    expect(admit("up&time=0")).toEqual({ admitted: false, refusal: "character" });
  });

  test("every request is admitted or refused as the legacy admission did", () => {
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((request, index) => {
      const verdict = verdicts[index] as readonly (string | number)[];
      const reading = admit(request);
      return reading.admitted === (verdict[0] === 1) ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // Non-vacuous: the corpus holds admitted requests and refusals of every rule.
    expect(verdicts.filter((verdict) => verdict[0] === 1).length).toBeGreaterThan(1000);
    expect(new Set(verdicts.filter((verdict) => verdict[0] === 0).map((verdict) => verdict[2])).size).toBe(9);
  });

  test("an admitted request's identity is the legacy fingerprint's text", () => {
    let admitted = 0;
    corpus.forEach((request, index) => {
      const verdict = verdicts[index] as readonly (string | number)[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `promql:` and the identity, as the legacy one hashed its text.
      expect(fingerprintText(request)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(1000);
  });

  test("each refusal answers the rule the legacy sentence named, by its own declared code", () => {
    // A7: the legacy admission answered `statement` for every rule of the reader and `agent-too-large` past the bound;
    // the package answers each rule by its own code, the form's blank step answering the reader's own `empty`.
    type Differing = { request: string; legacy: readonly (string | number)[]; reading: RequestReading };
    const differing = corpus.flatMap((request, index): Differing[] => {
      const verdict = verdicts[index] as readonly (string | number)[];
      if (verdict[0] === 1) return [];
      const reading = admit(request);
      if (reading.admitted) return [{ request, legacy: verdict, reading }];
      const expected =
        verdict[2] === "too-long" ? "agent-too-large" : request.trim() === "" ? "empty" : (verdict[2] as string);
      return reading.refusal === expected ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    expect(
      verdicts.every(
        (verdict) => verdict[0] === 1 || verdict[1] === (verdict[2] === "too-long" ? "agent-too-large" : "statement"),
      ),
    ).toBe(true);
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    for (const request of corpus) {
      if (admitDeclaredRequest(form, request) !== null) continue;
      const reading = readPrometheusAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).not.toContain(form.readerRefusals.failed.code);
    expect(new Set(declared).size).toBe(declared.length);
  });

  test("a declared sentence quotes no part of the request and ends as the legacy refusals did", () => {
    // Every sentence is fixed data, the same for every request of its code, so none can carry a character of the
    // request or its position; each ends, as every legacy refusal of the reader did, with the list of reads and
    // "Nothing was sent.".
    const refusals = [form.refusals.empty, form.readerRefusals.failed, ...form.readerRefusals.answered];
    for (const refusal of refusals) {
      expect(refusal.sentence).toEndWith(` ${PROMETHEUS_AGENT_READS} Nothing was sent.`);
      expect(refusal.sentence).not.toMatch(/character \d|at character|U\+[0-9A-F]{4}/);
    }
    expect(PROMETHEUS_AGENT_READS).toBe(legacy.reads);
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    // The blank form's sentence is the legacy one, which quotes nothing; only its code is the rule's own.
    expect(form.refusals.empty).toEqual({ code: "empty", sentence: legacy.admission.empty.message });
    expect(legacy.admission.empty.code).toBe("statement");
    expect(sentenceOf("empty")).toBe(legacy.admission.empty.message);
    // Each rule's words, its legacy sentence less the character and the position it quoted.
    const lead = (code: string) => sentenceOf(code).slice(0, -` ${PROMETHEUS_AGENT_READS} Nothing was sent.`.length);
    expect(lead("unclosed-string")).toStartWith("A string is not closed");
    expect(lead("dashboard-variable")).toStartWith("$ is not PromQL: a dashboard variable");
    expect(lead("character-in-braces")).toContain("cannot stand there");
    expect(lead("character")).toContain("not PromQL");
    expect(lead("lone-exclamation")).toBe('"!" stands only in "!=" and "!~".');
    expect(lead("unmatched-closer")).toContain("closes nothing that is open");
    expect(lead("unclosed-bracket")).toStartWith("A bracket is not closed");
  });
});

describe("the server adapter", () => {
  test("the fingerprint is the expression the reader admits, outer whitespace aside", () => {
    const one = fingerprintText("up");
    expect(fingerprintText("  up\n")).toBe(one);
    expect(fingerprintText("up[5m]")).not.toBe(one);
    expect(one).toBe("promql:up");
  });

  test("the fingerprint is total: a refused read is identified by its raw text, so it is refused again", () => {
    // A refused read has no identity: Studio's fingerprint of it is `promql-raw:` and the text as written, so two
    // texts that differ by a space are two, and each is refused again by the same rule.
    for (const request of ["up&time=0", "up&time=0 "]) {
      expect(admit(request)).toEqual({ admitted: false, refusal: "character" });
    }
  });

  test("the row-cap advice names fewer series or samples, never a cut", () => {
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(filled(text.advice.rowCap, { allowed: "2" })).toBe(
      "Ask for at most 2 rows: a vector answers one row per series and a matrix one per sample, so aggregate (sum by (job) (...)), narrow the selector with label matchers, or shorten a range vector or widen a subquery's step, and run it again.",
    );
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(filled(text.advice.shape)).toContain("a valid PromQL expression");
    // Studio names a declared language's read `<language>.query.read`, the legacy operation's name.
    expect(`${data.name}.query.read`).toBe(legacy.readOperation);
  });
});

describe("the admission", () => {
  test("is the provider's reader, plus a length the agent's contract names", () => {
    expect(admit("sum by (job) (up)")).toEqual({ admitted: true, identity: "sum by (job) (up)" });
    expect(admit("up&time=0")).toEqual({ admitted: false, refusal: "character" });
    expect(sentenceOf("character")).toContain(PROMETHEUS_AGENT_READS);
    const long = `up${" + up".repeat(1000)}`;
    expect(long.length).toBeGreaterThan(form.maxCharacters);
    expect(admit(long)).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(form.refusals.tooLong.sentence).toBe(
      `The expression is longer than ${form.maxCharacters} characters, the most an agent read takes: shorten it. Nothing was sent.`,
    );
  });

  test("the descriptor's input is strict, carries the statement, and refuses what the admission refuses", () => {
    // Studio's one generic descriptor reads a declared language's input as a strict object of the statement; what it
    // refuses is the admission's answer, the dashboard variable's rule here.
    expect(admit("up")).toEqual({ admitted: true, identity: "up" });
    expect(admit("up[$__range]")).toEqual({ admitted: false, refusal: "dashboard-variable" });
    expect(sentenceOf("dashboard-variable")).toStartWith("$ is not PromQL");
  });
});

describe("the language's words", () => {
  test("the language's words are the legacy pack's words, filled as legacy filled them", () => {
    expect(text.copy).toEqual({
      subject: legacy.copy.subject,
      noun: legacy.copy.noun,
      writes: legacy.copy.writes,
      reached: legacy.copy.reached,
      defect: legacy.copy.defect,
    });
    // Studio fixes the argument a declared language's tool takes: `statement`, the legacy pack's.
    expect(legacy.copy.argument).toBe("statement");
    const { canAutoExecute, ...investigation } = legacy.investigation;
    expect(text.investigation).toEqual(investigation as never);
    expect(canAutoExecute).toBe(false);
    expect(filled(text.posture.qualifier, POSTURE_VALUES)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, POSTURE_VALUES)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, POSTURE_VALUES)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover)).toBe(legacy.posture.handover);
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    expect(legacy.grounding.relations).toBe(false);
    expect(text.grounding.ungroundedPlanning).toBeUndefined();
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(text.writtenIn).toBe(legacyCapabilities.labels.statementLanguage);
    expect(agent.mcp).toBeUndefined();
    // The claim is left out, read at its restrictive value, false (#3252).
    expect(engine?.mcp.statementRead).toBeUndefined();
  });
});

describe("the prompt texts", () => {
  test("the tool description names one instant expression, the counting and the refusals", () => {
    const description = filled(text.investigation.toolDescription);
    expect(description).toContain("evaluated as an instant query at the server's own now");
    expect(description).toContain("one row per series");
    expect(description).toContain("every sample counted as a row");
    expect(description).toContain("no time, range, step, limit or other request parameter can be written");
    expect(description).toContain("refused rather than cut");
  });

  test("the rules, the grounding advice and the ungrounded note carry every withheld item's reason", () => {
    expect(filled(text.investigation.toolRule)).toContain(WITHHELD);
    const omissionAdvice = filled(text.grounding.omissionAdvice);
    expect(omissionAdvice).toStartWith(
      "Metrics are listed with their label names, and rules, scrape pools and targets by name, never with a value.",
    );
    expect(omissionAdvice).toContain(WITHHELD);
    expect(`The capture failed.\n${filled(text.grounding.ungrounded, { noun: "metric" })}`).toBe(
      `The capture failed.\nSo nothing about this server has been established for you: not one metric name. ${WITHHELD} Read what you need with run_read_query, starting with up.`,
    );
  });

  test("the withheld text says the projection goes by shape and names the two reads it cannot reach", () => {
    expect(PROMETHEUS_AGENT_PROJECTION.residual).toStartWith("The projection goes by a value's shape");
    expect(PROMETHEUS_AGENT_PROJECTION.residual).toContain("label_replace");
    expect(PROMETHEUS_AGENT_PROJECTION.residual).toContain("a label matcher selects on the value the server stores");
    expect(filled(text.investigation.toolRule)).toContain(PROMETHEUS_AGENT_PROJECTION.residual);
    expect(filled(text.grounding.omissionAdvice)).toContain(PROMETHEUS_AGENT_PROJECTION.residual);
  });
});

describe("the data analysis workflow", () => {
  /** The data's data analysis group; a data that states none fails the case by name. */
  function analysis(): NonNullable<typeof text.dataAnalysis> {
    if (text.dataAnalysis === undefined) throw new Error("The language data states no data analysis group.");
    return text.dataAnalysis;
  }

  test("the investigation, the data analysis and the operations workflow are offered, and nothing auto-executes", () => {
    // The SDK's vocabulary is the workflows Studio offers a declared language: each, less `data-analysis` where the
    // text states no data analysis group.
    const offered = Object.keys(AGENT_WORKFLOW_TOOLS).filter(
      (workflow) => workflow !== "data-analysis" || text.dataAnalysis !== undefined,
    );
    expect(offered.sort()).toEqual(legacy.variants);
    expect(legacy.variants).toEqual(["data-analysis", "investigation", "operations"]);
    expect(legacy.investigation.canAutoExecute).toBe(false);
    expect(legacy.dataAnalysis.canAutoExecute).toBe(false);
    // What Studio fixes for the workflow is what the legacy variant held.
    expect(legacy.dataAnalysis.tools).toEqual([...AGENT_WORKFLOW_TOOLS["data-analysis"]]);
    expect(legacy.dataAnalysis.narrowedExtras).toEqual(["present_answer"]);
    expect(legacy.dataAnalysis.requires).toEqual([]);
    expect(legacy.dataAnalysis.verifier).toBe("agent-data-analysis.1");
    // One run_read_query for both workflows, described by the investigation's tool description.
    expect(legacy.dataAnalysis.readToolIsInvestigations).toBe(true);
  });

  test("the classifier reads the legacy data analysis description", () => {
    expect(filled(analysis().classifierDescription)).toBe(legacy.dataAnalysis.classifierDescription);
  });

  test("the run's objective is the legacy data analysis objective", () => {
    expect(filled(analysis().objective)).toBe(legacy.dataAnalysis.objective);
  });

  test("the data analysis rule, closed as Studio closes it, is the legacy rule", () => {
    // Studio appends its presentation contract and report rules after the declared rule, one space apart.
    expect(`${filled(analysis().toolRule)} ${legacy.dataAnalysis.close}`).toBe(legacy.dataAnalysis.toolRule);
    expect(filled(analysis().toolRule)).toContain(
      "call present_answer with the artifact id of the read that IS the answer",
    );
  });

  test("a plan of the workflow hands back the legacy plan's statement", () => {
    expect({ kind: "statement", noun: analysis().planStatement }).toEqual(legacy.dataAnalysis.planDeliverable as never);
  });
});

describe("the posture on Prometheus", () => {
  test("names what the agent reads, what is withheld and that it cannot write, and counts nothing it never named", () => {
    expect(filled(text.posture.qualifier, POSTURE_VALUES)).toBe(
      `${BUDGET.maxResultRows} rows and ${BUDGET.statementTimeoutMs / 1000} s per read, over a transport whose only POST is the instant query`,
    );
    const body = filled(text.posture.body, POSTURE_VALUES);
    expect(body).toContain("a vector one row per series, a matrix one row per sample");
    expect(body).toContain(
      "Its inventory names the metrics and their label names, the rule groups and rules, and the scrape pools and targets.",
    );
    expect(body).toContain("Withheld are the server's command-line flags");
    expect(body).toContain("no admin, remote-write, OTLP or lifecycle call can be sent");
    expect(body).not.toMatch(/metadata only|annotation|scrape health/);
    expect(body).toContain(
      "The projection goes by a value's shape, so two reads reach what the server stores: a label value a read rewrites with label_replace so that it no longer reads as a URL or an address is answered as the read wrote it, and a label matcher selects on the value the server stores, so a read can test a value the projection withholds.",
    );
    // The hand-over is never offered: a declared language's posture has no widened arm, and its terms say so.
    expect(filled(text.posture.handover)).toContain("the hand-over is not offered on this engine");
  });

  test("plan mode reads its own strip, since the grounding is several read endpoints", () => {
    const plan = text.posture.plan;
    if (plan == null) throw new Error("The language data states no plan posture.");
    expect({
      qualifier: filled(plan.qualifier),
      title: filled(plan.title),
      body: filled(plan.body),
    }).toEqual(legacy.posture.plan);
    expect(filled(plan.qualifier)).toBe("the server's read endpoints ground it, and no PromQL it drafted is evaluated");
    expect(filled(plan.body)).toContain("Plan mode never sends the PromQL it wrote.");
    expect(filled(plan.body)).toContain("the server's flags are not read");
  });
});
