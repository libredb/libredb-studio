/**
 * InfluxQL as data: the influxdb engine's `statementLanguageData`, its text request form and the package's request
 * reader at the function table, held to the legacy language leg it replaces (Studio's src/lib/agent/languages/influxql,
 * src/lib/db/operations/influxql-admission.ts and src/lib/languages/influxql/destructive.ts at the parent of the move).
 *
 * tests/fixtures/legacy-fingerprints.json is the legacy admission's verdict (`admitInfluxqlStatement` with the legacy
 * reader) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts, plus the form's own steps
 * (past the bound, empty, blank): each admitted request with the first 16 hex characters of its legacy repair
 * fingerprint, each refused one with its legacy code and its rule (the read policy's reason where the code was
 * `policy`). tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server and adapter facets
 * and the confirmation row), rendered for the fixed values it names. Both were written by the lane's generators from
 * Studio's tree, never typed; every character past ASCII is written as an escape.
 *
 * Studio composes a declared language's facets from this data: it fixes the read operation `influxql.query.read`, the
 * statement argument, no advice keys, the repair fingerprint (the SHA-256 of `influxql:` and the reader's identity, or
 * of `influxql-raw:` and the text where the admission refuses it) and the workflow rules (the investigation rule stated
 * here, its own operations rule, and the data analysis rule stated here closed by its own presentation contract and
 * report rules, one space apart). It also fixes the data analysis workflow's tools, its narrowed extra, its verifier and
 * that nothing auto-executes, and offers that workflow because the data states its group. What the package holds is
 * held here; the confirmation reader is confirmation.test's.
 *
 * Answer changes on this path, each a stage 3 parity row: A4, a refusal answers its rule's code with a fixed sentence
 * where legacy named a keyword or a position; A5, one row-cap advice for SELECT and SHOW.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { REQUEST_IDENTITY_MAX_CHARACTERS, type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import {
  AGENT_WORKFLOW_TOOLS,
  type AgentRequestForm,
  admitDeclaredRequest,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INFLUXQL_AGENT_SENTENCES, readInfluxqlAgentStatement } from "../../src/agent-statement";
import record from "../../src/index";
import { readInfluxqlAgentRequest } from "../../src/language";
import { INFLUXQL_POLICY_SENTENCES } from "../../src/policy";
import legacyCapabilities from "../fixtures/legacy-capabilities-influxdb.json" with { type: "json" };
import fingerprints from "../fixtures/legacy-fingerprints.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const engine = manifest.engines.find((declared) => declared.id === "influxdb");
if (engine === undefined) throw new Error("The manifest declares no influxdb engine.");
const data = engine.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null) throw new Error("The language data states no agent leg.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;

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
  const reader = record.functions?.influxdb?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The first 16 hex characters of Studio's repair fingerprint of an admitted request. */
function fingerprint(request: string): string {
  const reading = admit(request);
  if (!reading.admitted) throw new Error(`refused an admitted request: ${JSON.stringify(request)}`);
  return createHash("sha256").update(`${data.name}:${reading.identity}`).digest("hex").slice(0, 16);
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
const corpus = [...requestReaderCorpus(READER_CORPUS), ...fingerprints.extra];
const verdicts = fingerprints.verdicts as readonly (readonly (string | number)[])[];

describe("the request form and its reader", () => {
  test("a statement is read by the package's reader at the function table's slot", () => {
    expect(data.name).toBe("influxql");
    expect(engine.agent?.statementLanguage).toBe(data.name);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(form.maxCharacters).toBe(4096);
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(form.reader).toBe("influxqlAgentRequest");
    expect(record.functions?.influxdb?.[form.reader]).toBe(readInfluxqlAgentRequest);
    expect(admit('SELECT * FROM "home"')).toEqual({
      admitted: true,
      identity: '[["keyword","SELECT"],["operator","*"],["keyword","FROM"],["quoted-identifier","home"]]',
    });
    expect(admit("SHOW QUERIES")).toEqual({ admitted: false, refusal: "show-kind" });
  });

  test("every request is admitted or refused as the legacy admission did", () => {
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(fingerprints.corpusSha256);
    expect(verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((request, index) => {
      const verdict = verdicts[index] as readonly (string | number)[];
      const reading = admit(request);
      return reading.admitted === (verdict[0] === 1) ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // Non-vacuous: the corpus holds admitted requests and refusals of every rule but the policy's byte bound.
    expect(verdicts.filter((verdict) => verdict[0] === 1).length).toBeGreaterThan(300);
    expect(new Set(verdicts.filter((verdict) => verdict[0] === 0).map((verdict) => verdict[2])).size).toBe(13);
  });

  test("an admitted request's identity is the legacy fingerprint's text", () => {
    // Studio's repair fingerprint hashes `influxql:` and the identity, as the legacy one hashed `influxql:` and the
    // JSON of the statement's tokens less its whitespace, so one read written with other spacing or keyword case is
    // one read, and two names are two.
    let admitted = 0;
    corpus.forEach((request, index) => {
      const verdict = verdicts[index] as readonly (string | number)[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      expect({ request, fingerprint: fingerprint(request) }).toEqual({ request, fingerprint: verdict[1] as string });
    });
    expect(admitted).toBeGreaterThan(300);
    expect(fingerprint('select *  from "home"')).toBe(fingerprint('SELECT * FROM "home"'));
    expect(fingerprint('SELECT * FROM "home2"')).not.toBe(fingerprint('SELECT * FROM "home"'));
  });

  test("each refusal answers the rule the legacy reader refused by, by its own declared code", () => {
    // A4: the legacy admission answered `policy` for every rule of the read policy and `agent-too-large` past the
    // bound; the package answers each rule by its own code. The form's own steps come first: past the bound, and
    // blank, which the form reads as whitespace alone, so a blank text holding a carriage return, which legacy refused
    // by that rule, is refused as `empty`: refused in both, by another rule.
    const blankRules = new Set<string>();
    const differing = corpus.flatMap((request, index) => {
      const verdict = verdicts[index] as readonly (string | number)[];
      if (verdict[0] === 1) return [];
      const reading = admit(request);
      const formStep = admitDeclaredRequest(form, request)?.code;
      if (formStep === "empty") blankRules.add(verdict[2] as string);
      const expected = formStep ?? verdict[2];
      return !reading.admitted && reading.refusal === expected ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    expect([...blankRules].sort()).toEqual(["carriage-return", "empty"]);
    // The same holds for a text of white space past ASCII alone, which the form blanks and the reader refuses as a
    // character InfluxQL does not read.
    for (const blank of ["\u00a0", "\u2028", " \ufeff "]) {
      expect(admit(blank)).toEqual({ admitted: false, refusal: "empty" });
      expect(readInfluxqlAgentRequest(blank)).toEqual({ admitted: false, refusal: "lexical" });
    }
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    for (const request of corpus) {
      if (admitDeclaredRequest(form, request) !== null) continue;
      const reading = readInfluxqlAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    // The read policy's byte bound is past the form's: 4,096 code units are at most 12,288 UTF-8 bytes, so only a text
    // the form never hands the reader meets it. The reader answers it all the same, so its every rule has a code.
    const tooLong = `SELECT * FROM "${"\u00e9".repeat(40_000)}"`;
    expect(admitDeclaredRequest(form, tooLong)?.code).toBe("agent-too-large");
    expect(readInfluxqlAgentRequest(tooLong)).toEqual({ admitted: false, refusal: "too-long" });
    answered.add("too-long");
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).not.toContain(form.readerRefusals.failed.code);
    expect(new Set(declared).size).toBe(declared.length);
  });

  test("an identity past the SDK's bound is the statement's own text, so a long admitted read is still admitted", () => {
    // A statement of 4,096 code units can hold over 2,000 tokens, whose JSON is past the most an identity holds. Its
    // identity is then the text itself after a mark no JSON identity starts with, so it is admitted as legacy admitted
    // it, one text is one read, and its fingerprint is no legacy one (a stage 3 parity row).
    const long = `SELECT ${"a,".repeat(2000)}a FROM "home"`;
    expect(long.length).toBeLessThanOrEqual(form.maxCharacters);
    expect(readInfluxqlAgentStatement(long).ok).toBe(true);
    const reading = admit(long);
    expect(reading).toEqual({ admitted: true, identity: `text:${long}` });
    const short = admit('SELECT a FROM "home"');
    expect(short.admitted && short.identity.startsWith("[")).toBe(true);
    if (reading.admitted) expect(reading.identity.length).toBeLessThanOrEqual(REQUEST_IDENTITY_MAX_CHARACTERS);
  });

  test("a declared sentence quotes no keyword and no position, and a legacy sentence that quoted neither is kept", () => {
    const refusals = [form.refusals.empty, form.readerRefusals.failed, ...form.readerRefusals.answered];
    for (const refusal of refusals) {
      expect(refusal.sentence).not.toMatch(/line \d|column \d/);
      expect(refusal.sentence).not.toContain("begins with");
      expect(refusal.sentence).not.toContain("followed by");
    }
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong?.code,
      sentence: legacy.admission.tooLong?.message,
    });
    // The blank form's sentence is the legacy one, which quotes nothing; only its code is the rule's own.
    expect(form.refusals.empty).toEqual({ code: "empty", sentence: legacy.admission.empty?.message });
    expect(legacy.admission.empty?.code).toBe("policy");
    // Kept byte for byte: the policy's and the agent reader's fixed sentences.
    expect(sentenceOf("empty")).toBe(INFLUXQL_POLICY_SENTENCES.empty);
    expect(sentenceOf("flux")).toBe(INFLUXQL_POLICY_SENTENCES.flux);
    expect(sentenceOf("bound-parameter")).toBe(INFLUXQL_POLICY_SENTENCES.boundParameter);
    expect(sentenceOf("into")).toBe(INFLUXQL_POLICY_SENTENCES.into);
    expect(sentenceOf("carriage-return")).toBe(INFLUXQL_AGENT_SENTENCES.carriageReturn);
    expect(sentenceOf("comment")).toBe(INFLUXQL_AGENT_SENTENCES.comment);
    expect(sentenceOf("show-database")).toBe(INFLUXQL_AGENT_SENTENCES.showDatabase);
    // Cut where the legacy sentence quoted a keyword, a count or a position.
    expect(sentenceOf("show-kind")).toBe(
      INFLUXQL_AGENT_SENTENCES.showKind("QUERIES").replace("SHOW QUERIES", "that SHOW"),
    );
    expect(sentenceOf("explain-target")).toBe("An agent EXPLAIN explains a SELECT only. Nothing was sent.");
    expect(sentenceOf("multiple-statements")).toBe(
      "InfluxQL runs one statement at a time here; remove the text after the first statement.",
    );
    expect(sentenceOf("too-long")).toBe(
      "This statement is too long: an InfluxDB connection in Studio sends at most 65,536 bytes.",
    );
    expect(sentenceOf("not-a-read")).toStartWith(
      "Only SELECT, SHOW and EXPLAIN statements run on an InfluxDB connection in Studio. EXPLAIN runs here only before SELECT or SHOW.",
    );
    expect(sentenceOf("lexical")).toStartWith("InfluxQL cannot read this statement:");
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: "The statement could not be read. Nothing was sent.",
    });
  });
});

describe("the server adapter", () => {
  test("the row-cap advice names both statement forms in one sentence, never a cut", () => {
    // A5: the legacy advice was one sentence per statement kind (`copy.adviceKeys` SELECT and SHOW); a declared
    // language states one, which names both kinds' own words, joined.
    expect(legacy.copy.adviceKeys).toEqual(["SELECT", "SHOW"]);
    const { allowed, select, show } = legacy.advice.rowCap;
    const advice = filled(text.advice.rowCap, { allowed });
    const clause = (legacyAdvice: string) =>
      legacyAdvice.slice(`Ask for at most ${allowed} rows: `.length, -", and run it again.".length);
    expect(advice).toBe(
      `Ask for at most ${allowed} rows: for a SELECT, ${clause(select)}; for a SHOW, ${clause(show)}; and run it again.`,
    );
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    // Studio names a declared language's read `<language>.query.read`, the legacy operation's name.
    expect(`${data.name}.query.read`).toBe(legacy.readOperation);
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
    // The legacy pack stated no plan posture, so the shared one holds.
    expect(text.posture.plan).toBeUndefined();
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    expect(legacy.grounding.relations).toBe(false);
    expect(text.grounding.ungroundedPlanning).toBeUndefined();
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(text.writtenIn).toBe(legacyCapabilities.labels.statementLanguage);
    expect(agent.mcp).toBeUndefined();
    // The claim is left out, read at its restrictive value, false (#3252).
    expect(engine.mcp.statementRead).toBeUndefined();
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
