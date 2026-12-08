/**
 * mongo as data: the manifest's `statementLanguageData`, its text request form, the package's request reader and its
 * confirmation reader at the function table, and its MCP tool, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitMongoStatement`, on the branch's base
 * tree 99045ca7a) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts, plus the form's own
 * steps (past the bound, blank): each admitted command with its legacy repair fingerprint text, each refused one with
 * its legacy code and sentence (by its place in `sentences`). tests/fixtures/legacy-language.json holds the legacy
 * pack's texts (the client, server, MCP and adapter facets of Studio's mongo language, the admission's refusals and the
 * legacy provider's statement language label), rendered for the fixed values it names. Both were written by the lane's
 * generators from Studio's tree, never typed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  type AgentRequestForm,
  admitDeclaredRequest,
  type EngineGrant,
  type ProviderManifest,
  type StatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { readMongoAgentRequest } from "../../src/agent-request";
import { MONGO_CONFIRMATION, mongoConfirmation } from "../../src/confirmation";
import { READ_PIPELINE_STAGES, readMongoCommand } from "../../src/envelope";
import record from "../../src/index";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null || agent.mcp === undefined) throw new Error("The language data states no agent leg or no MCP tool.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;
const mcp = agent.mcp;

type Part = string | { readonly fill: string };

/** A text of the data, its fills filled from `values`; a fill with no value fails the case by name. */
function filled(parts: string | readonly Part[], values: Readonly<Record<string, string>> = {}): string {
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

/** What an agent command meets: the form's steps, then the package's reader through the entry's function table. */
function admit(command: string): RequestReading {
  const refused = admitDeclaredRequest(form, command);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.mongodb?.[form.reader as "mongoAgentRequest"] as (command: string) => RequestReading;
  return reader(command);
}

/** The sentence the language states for a refusal code, the form's or the reader's. */
function sentence(code: string): string {
  const declared = [form.refusals.tooLong, form.refusals.empty, ...form.readerRefusals.answered].find(
    (refusal) => refusal.code === code,
  );
  if (declared === undefined) throw new Error(`the language declares no refusal ${code}`);
  return declared.sentence;
}

/** The repair identity Studio hashes for a command: `mongo:` and the reader's identity, or the refusal. */
function identity(command: string): string {
  const reading = admit(command);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/**
 * The codes whose legacy sentences quoted nothing of the command, so the language states the legacy sentence itself.
 * Every other code's legacy sentences named a key, an operation, an operator, a stage or a path the command wrote, and
 * a declared refusal is one sentence per code, so those codes state one sentence of the legacy words, said in general.
 */
const LEGACY_SENTENCE_CODES: readonly string[] = [
  "not-json",
  "not-one-command",
  "missing-collection",
  "missing-operation",
  "write-payload",
  "bad-database",
  "missing-field",
];

/** The codes the legacy reader refuses by, in the order the language states them. */
const READER_CODES: readonly string[] = [
  "not-json",
  "not-one-command",
  "missing-collection",
  "missing-operation",
  "non-read-operation",
  "write-payload",
  "unknown-key",
  "bad-database",
  "bad-pipeline",
  "pipeline-writes",
  "pipeline-stage",
  "server-side-javascript",
  "internal-operator",
  "bad-filter",
  "bad-extended-json",
  "missing-field",
  "bad-options",
];

describe("the request form and its reader", () => {
  test("a command is read by the package's reader", () => {
    expect(data.name).toBe("mongo");
    expect(engine?.agent?.statementLanguage).toBe(data.name);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.mongodb?.[form.reader as "mongoAgentRequest"]).toBe(readMongoAgentRequest);
    expect(admit('{"collection": "orders", "operation": "count"}')).toEqual({
      admitted: true,
      identity: '{"collection":"orders","operation":"count"}',
    });
    expect(admit('{"collection": "orders", "operation": "deleteMany", "filter": {}}')).toEqual({
      admitted: false,
      refusal: "non-read-operation",
    });
  });

  test("the admission is the legacy admission: every command is admitted or refused by the legacy code", () => {
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((command, index) => {
      const verdict = admission.verdicts[index] as readonly (string | number)[];
      const reading = admit(command);
      const same = reading.admitted ? verdict[0] === 1 : verdict[0] === 0 && verdict[1] === reading.refusal;
      return same ? [] : [{ command: command.slice(0, 200), legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The corpus reaches every code the reader refuses by, the form's two steps besides.
    const reached = new Set(admission.verdicts.filter((verdict) => verdict[0] === 0).map((verdict) => verdict[1]));
    expect([...reached].sort()).toEqual([...READER_CODES, "agent-too-large"].sort());
  });

  test("a code whose legacy sentence quoted nothing of the command keeps it, and every other code states one", () => {
    const met = new Map<string, Set<string>>();
    admission.verdicts.forEach((verdict) => {
      if (verdict[0] !== 0) return;
      const set = met.get(verdict[1] as string) ?? new Set<string>();
      set.add(admission.sentences[verdict[2] as number] as string);
      met.set(verdict[1] as string, set);
    });
    for (const code of LEGACY_SENTENCE_CODES) {
      expect([code, [...(met.get(code) ?? [])]]).toEqual([code, [sentence(code)]]);
    }
    // The other codes met several legacy sentences, or one quoting the command, and state their own.
    for (const code of READER_CODES.filter((one) => !LEGACY_SENTENCE_CODES.includes(one))) {
      expect([code, sentence(code).endsWith("Nothing was sent.")]).toEqual([code, true]);
    }
    expect(sentence("pipeline-stage")).toContain([...READ_PIPELINE_STAGES].join(", "));
    // Past the bound keeps the legacy code and sentence; a blank command is refused by the form as the legacy
    // admission refused it, as no JSON, by that code and sentence.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty).toEqual({
      code: legacy.admission.blank.code,
      sentence: legacy.admission.blank.message,
    });
    expect(form.refusals.empty).toEqual(form.readerRefusals.answered.find(({ code }) => code === "not-json") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "not-json" });
    expect(admit(`{"pad": "${"x".repeat(form.maxCharacters)}"}`)).toEqual({
      admitted: false,
      refusal: "agent-too-large",
    });
  });

  test("the fingerprint is the command in written order, so whitespace is not part of it and key order is", () => {
    let admitted = 0;
    corpus.forEach((command, index) => {
      const verdict = admission.verdicts[index] as readonly (string | number)[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(identity(command)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(50);
    const one = identity('{"collection": "orders", "operation": "find", "filter": {"a": 1, "b": 1}}');
    expect(identity('  {"collection":"orders","operation":"find","filter":{"a":1,"b":1}}  ')).toBe(one);
    expect(identity('{"collection": "orders", "operation": "find", "filter": {"b": 1, "a": 1}}')).not.toBe(one);
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    expect(form.readerRefusals.answered.map(({ code }) => code)).toEqual([...READER_CODES]);
    const answered = new Set<string>();
    for (const command of corpus.filter((one) => admitDeclaredRequest(form, one) === null)) {
      const reading = readMongoAgentRequest(command);
      if (!reading.admitted) answered.add(reading.refusal);
      // The reader is the provider's command reader, answering the same verdict and code.
      const provider = readMongoCommand(command);
      expect(reading.admitted ? true : reading.refusal).toBe(provider.ok ? true : provider.code);
    }
    expect([...answered].sort()).toEqual([...READER_CODES].sort());
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(form.readerRefusals.failed.code).toBe("unreadable");
    expect(READER_CODES).not.toContain(form.readerRefusals.failed.code);
    expect(new Set([form.refusals.tooLong, ...form.readerRefusals.answered].map(({ sentence }) => sentence)).size).toBe(
      READER_CODES.length + 1,
    );
  });
});

describe("the confirmation part", () => {
  test("the confirmation is the package's reader over the legacy row's operations, and does not decide alone", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [...MONGO_CONFIRMATION.operations],
      reader: "package-function",
      function: "mongoConfirmation",
      decidesAlone: false,
      safetyAnalysis: true,
      maxTextBytes: null,
    });
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/confirmation/function",
      name: "mongoConfirmation",
    });
    expect(record.functions?.mongodb?.mongoConfirmation).toBe(mongoConfirmation);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.decidesAlone).toBe(
      composeStatementLanguageData(data).confirmation.decidesAlone,
    );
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
    // The argument Studio fixes for a declared language is statement, where the legacy tool took an object under
    // command: the request is its JSON text now.
    expect(legacy.copy.argument).toBe("command");
    expect(text.investigation).toEqual(legacy.investigation as never);
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    expect(filled(text.posture.qualifier, values)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, values)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, values)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover, values)).toBe(legacy.posture.handover);
    // The shared plan posture holds, as the legacy pack stated no plan arm.
    expect(text.posture.plan ?? null).toBeNull();
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
  });

  test("the data analysis words are the legacy variant's, less the two sentences that named a profile", () => {
    const analysis = text.dataAnalysis;
    if (analysis === undefined) throw new Error("The language states no data analysis group.");
    expect(analysis.classifierDescription).toBe(legacy.dataAnalysis.classifierDescription);
    expect(analysis.objective).toBe(legacy.dataAnalysis.objective);
    expect(analysis.planStatement).toBe(legacy.dataAnalysis.planDeliverable.noun);
    // Studio appends its answer contract and its report rule to a declared rule, so the rule is the legacy rule up to
    // them, with the profile's sentence and the sentence that a plan or a profile is no answer left out: a declared
    // language is offered neither tool.
    let rule = legacy.dataAnalysis.toolRule.slice(0, -legacy.dataAnalysis.close.length);
    for (const dropped of legacy.dataAnalysis.dropped) rule = rule.replace(` ${dropped}`, "");
    expect(filled(analysis.toolRule)).toBe(rule);
    expect(legacy.dataAnalysis.dropped.join(" ")).toContain("profile_table");
  });

  test("an ungrounded or partly grounded run is sent to a read it holds, where legacy sent it to inspect_schema", () => {
    // The legacy omission advice named inspect_schema, which a declared language is not offered; the advice names the
    // read that lists a collection's fields instead.
    expect(legacy.grounding.omissionAdvice).toBe("Ask inspect_schema for the collection to list its fields.");
    expect(filled(text.grounding.omissionAdvice)).toContain("run_read_query");
    expect(filled(text.grounding.omissionAdvice)).not.toContain("inspect_schema");
    // The legacy pack stated no ungrounded text, so the capture's own advice was forwarded; it named inspect_schema.
    expect(legacy.grounding.ungrounded).toBeNull();
    expect(filled(text.grounding.ungrounded, { noun: "collection" })).toBe(
      'So nothing about this database has been established for you: not one collection name, and the command envelope lists none. Read a collection the question names with run_read_query, for example {"collection": "orders", "operation": "findOne"}.',
    );
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("a read refused past the row budget is told every operation's narrowing in one sentence", () => {
    // The legacy advice was one sentence per operation; the declared advice is one sentence for every read, naming
    // what each operation narrows with in the legacy words.
    expect(legacy.copy.adviceKeys).toEqual(["find", "aggregate", "count", "distinct"]);
    const advice = filled(text.advice.rowCap, { allowed: "200" });
    expect(advice).toBe(
      'Ask for at most 200 rows: narrow a find\'s filter or set "options": {"limit": 200}, add a $match stage before the $group or a $limit stage to an aggregate, or narrow a count\'s or a distinct\'s filter, and run it again.',
    );
    expect(legacy.advice.rowCap.find).toContain('set "options": {"limit": 200}');
    expect(legacy.advice.rowCap.aggregate).toContain("add a $match stage before the $group, or a $limit stage");
  });

  test("the language is written in the legacy provider's statement language sentence", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toBe(legacyCapabilities.labels.statementLanguage);
  });
});

describe("the MCP tool", () => {
  test("run_mongo_command is the legacy MCP facet's tool, title and words, its request now the envelope's JSON text", () => {
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.exposable).toBe(true);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementRead).toBe(true);
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.tool).toBe("run_mongo_command");
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    const { engines, limits, clause, restated } = legacy.mcp.description;
    expect(filled(mcp.text.description, { engines, limits })).toBe(
      legacy.mcp.description.text.replace(clause, restated),
    );
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused request never reached is the copy's, the legacy facet's word too.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
    expect(mcp.answersWarnings ?? false).toBe(false);
    expect(mcp.withholdsDatabase ?? false).toBe(false);
    expect(mcp.leastTimeout ?? null).toBeNull();
  });

  test("MongoDB's read-past text names one row as 1 row and skips it, not them", () => {
    // The legacy words for each count, byte for byte: readPast in src/lib/agent/languages/mongo/mcp.ts at 99045ca7a
    // wrote row and it for one row returned, rows and them for more, whichever cap cut the result.
    const byCount = mcp.text.readPastByCount;
    if (byCount === undefined) throw new Error("The language data states no read-past text by count.");
    expect(mcp.text).not.toHaveProperty("readPast");
    expect(filled(byCount.many, { shown: String(legacy.mcp.readPast.shown) })).toBe(legacy.mcp.readPast.rows);
    expect(filled(byCount.one)).toBe(legacy.mcp.readPast.oneRow);
    expect(legacy.mcp.readPast.oneRow).toContain("skip it with");
  });

  test("the rest of the tool is what Studio fixes for every tool stated as data, as the legacy facet stated it", () => {
    // Studio's tool takes the request under statement, no database key and no offset, refuses an input key it does
    // not name, and fences the request with the language's request form, as the legacy facet's members said.
    expect(legacy.mcp.takesDatabase).toBe(false);
    expect(legacy.mcp.strictInput).toBe(true);
    expect(legacy.mcp.paging).toBe("none");
    expect(legacy.mcp.fence).toBe("language-admission");
    expect(legacy.admission.readOperation).toBe("mongo.query.read");
  });
});
