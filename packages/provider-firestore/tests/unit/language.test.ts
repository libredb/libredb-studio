/**
 * fsquery as data: the manifest's `statementLanguageData`, its text request form, the package's request reader and its
 * confirmation reader at the function table, held to the legacy language leg it replaces (Studio's
 * src/lib/agent/languages/fsquery, src/lib/db/operations/fsquery-admission.ts and the Firestore row of the confirmation
 * vocabulary, src/lib/db/providers/document/firestore/destructive.ts, at e2f35740b).
 *
 * tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server and adapter facets, the tool
 * definition, the confirmation row and the statement-language label), rendered for the fixed values it names, and the
 * legacy admission's and confirmation row's verdict over a list of samples: each admitted statement with the text its
 * legacy repair fingerprint hashed, each refused one with its legacy code and sentence. It was written once by the
 * lane's generator from Studio's tree at that commit, never typed; every character past ASCII is written as an escape.
 *
 * Studio composes a declared language's facets from this data: it fixes the read operation `fsquery.query.read`, the
 * statement argument, no advice keys, the repair fingerprint (the SHA-256 of `fsquery:` and the reader's identity, or
 * of `fsquery-raw:` and the text where the admission refuses it), the investigation's tools, that nothing
 * auto-executes, and the operations workflow with its own rule. What the package holds is held here.
 *
 * One answer changes on this path, an S8 parity row: a statement the console's parser cannot read is refused by the
 * declared `statement` code with a fixed sentence, where legacy quoted the parser's sentence with the line, column and
 * excerpt it names; every other refusal keeps its legacy sentence, now under its own code.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  type ConfirmationReading,
  checkFunctionAnswer,
  REQUEST_IDENTITY_MAX_CHARACTERS,
  type RequestReading,
  readFunctionSlots,
} from "@libredb/provider-sdk/calls";
import {
  AGENT_WORKFLOW_TOOLS,
  type AgentRequestForm,
  admitDeclaredRequest,
  type ProviderManifest,
  type StatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { FIRESTORE_AGENT_SENTENCES } from "../../src/agent-statement";
import { LIMITS } from "../../src/constants";
import { firestoreRefusal } from "../../src/console/guard";
import record from "../../src/index";
import { fsqueryConfirmation, readFsqueryAgentRequest } from "../../src/language";
import legacy from "../fixtures/legacy-language.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
if (engine === undefined) throw new Error("The manifest declares no engine.");
const data = engine.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null) throw new Error("The language data states no agent leg.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;
const CONFIRMATION_SLOT = "/statementLanguageData/confirmation/function";
const NOTHING_SENT = "Nothing was sent.";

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
  const reader = record.functions?.firestore?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The sentence a refusal of `code` answers: the form's own step's, else the reader's declared one. */
function sentenceOf(code: string): string {
  const declared = [form.refusals.tooLong, form.refusals.empty, ...form.readerRefusals.answered].find(
    (refusal) => refusal.code === code,
  );
  if (declared === undefined) throw new Error(`no declared refusal for ${code}`);
  return declared.sentence;
}

type Sample = (typeof legacy.admission.samples)[number];
const samples = legacy.admission.samples as readonly Sample[];

describe("the confirmation gate's reading", () => {
  test("is the package's own function at the confirmation slot, deciding alone, and no operation asks", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "package-function",
      function: "fsqueryConfirmation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: LIMITS.maxConsoleBytes,
    });
    // Each member is the legacy row's: no operation, deciding alone, no statement posted for an AI analysis, since a
    // statement names collections, ids and values, and the console's 64 KiB bound.
    expect(legacy.confirmation).toMatchObject({
      operations: [],
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: 65_536,
    });
    expect(readFunctionSlots(engine).names).toContainEqual({ slot: CONFIRMATION_SLOT, name: "fsqueryConfirmation" });
    expect(record.functions?.firestore?.fsqueryConfirmation).toBe(fsqueryConfirmation);
  });

  test("answers the legacy row's reading: no operation for a statement the guard lets run, the guard's sentence for one it refuses", () => {
    const differing = samples.flatMap((sample, index) => {
      if (Buffer.byteLength(sample.statement, "utf8") > LIMITS.maxConsoleBytes) return [];
      const refusal = legacy.confirmation.refusalsOf[index] ?? null;
      const expected: ConfirmationReading =
        refusal === null ? { kind: "operations", operations: [] } : { kind: "refusal", sentence: refusal };
      const reading = fsqueryConfirmation(sample.statement);
      return JSON.stringify(reading) === JSON.stringify(expected) ? [] : [{ statement: sample.statement, reading }];
    });
    expect(differing).toEqual([]);
    expect(legacy.confirmation.readsOf.every((operations) => operations.length === 0)).toBe(true);
    // Non-vacuous: the samples hold statements the guard runs and statements it refuses.
    expect(legacy.confirmation.refusalsOf.filter((refusal) => refusal === null).length).toBeGreaterThan(10);
    expect(legacy.confirmation.refusalsOf.filter((refusal) => refusal !== null).length).toBeGreaterThan(5);
  });

  test("a write, a second statement and the modular API are refused with the guard's sentence", () => {
    for (const statement of [
      'db.collection("users").add({})',
      'db.doc("a/b").get(); db.doc("a/c").get()',
      "const x = 1",
    ]) {
      const sentence = firestoreRefusal(statement);
      expect(sentence).not.toBeNull();
      expect(fsqueryConfirmation(statement)).toEqual({ kind: "refusal", sentence: sentence as string });
    }
    expect(fsqueryConfirmation('db.collection("users").where("age", ">=", 21)')).toEqual({
      kind: "operations",
      operations: [],
    });
  });

  test("a refusal quoting a character no confirmation sentence may show, or too long to show, is placed by its line and column", () => {
    // The guard's sentence quotes the excerpt at the refused position, here a zero width space and a right-to-left
    // override, or the whole operator written: the SDK refuses such an answer, so the reader names the place instead.
    const placed = (line: number, column: number) =>
      `Studio refuses this statement at line ${line}, column ${column}; the reason quotes what the statement wrote there, which holds a character a refusal cannot show or is longer than one can show. Nothing was sent.`;
    const unshowable = 'db.collection("u\u200bsers").add({})\u202e';
    expect(firestoreRefusal(unshowable)).toMatch(/[\u200b\u202e]/);
    expect(fsqueryConfirmation(unshowable)).toEqual({ kind: "refusal", sentence: placed(1, 32) });
    const long = `db.collection("u").where("a", "${"x".repeat(5000)}", 1)`;
    expect((firestoreRefusal(long) as string).length).toBeGreaterThan(2000);
    expect(fsqueryConfirmation(`\n${long}`)).toEqual({ kind: "refusal", sentence: placed(2, 31) });
    for (const statement of [unshowable, long]) {
      expect(checkFunctionAnswer(CONFIRMATION_SLOT, fsqueryConfirmation(statement), [statement]).kind).toBe("read");
    }
  });

  test("every answer of the samples passes the SDK's check at the confirmation slot", () => {
    const refused = samples.flatMap((sample) => {
      const held = checkFunctionAnswer(CONFIRMATION_SLOT, fsqueryConfirmation(sample.statement), [sample.statement]);
      return held.kind === "read" ? [] : [{ statement: sample.statement, refusal: held.refusal }];
    });
    expect(refused).toEqual([]);
  });
});

describe("the request form and its reader", () => {
  test("a request is read by the package's reader, within the legacy 4,096-character bound", () => {
    expect(data.name).toBe("fsquery");
    expect(engine.agent?.statementLanguage).toBe(data.name);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(form.maxCharacters).toBe(4096);
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(form.reader).toBe("fsqueryAgentRequest");
    expect(record.functions?.firestore?.[form.reader]).toBe(readFsqueryAgentRequest);
  });

  test("every sample is admitted or refused as the legacy admission did", () => {
    const differing = samples.flatMap((sample) => {
      const reading = admit(sample.statement);
      return reading.admitted === sample.admitted ? [] : [{ statement: sample.statement, reading }];
    });
    expect(differing).toEqual([]);
    expect(samples.filter((sample) => sample.admitted).length).toBeGreaterThan(10);
    expect(samples.filter((sample) => !sample.admitted).length).toBeGreaterThan(10);
  });

  test("an admitted request's identity is the text the legacy fingerprint hashed, less its language prefix", () => {
    for (const sample of samples) {
      if (!sample.admitted) continue;
      const reading = admit(sample.statement);
      if (!reading.admitted) throw new Error(`refused an admitted request: ${sample.statement}`);
      // Studio's repair fingerprint hashes `fsquery:` and the identity, as the legacy one hashed its text.
      expect(`${data.name}:${reading.identity}`).toBe(sample.fingerprintText as string);
      expect(createHash("sha256").update(`${data.name}:${reading.identity}`).digest("hex")).toBe(
        sample.fingerprint as string,
      );
      expect(reading.identity.length).toBeLessThanOrEqual(REQUEST_IDENTITY_MAX_CHARACTERS);
    }
  });

  test("one read written with await, .get() or through doc() is one identity, and two paths are two", () => {
    const one = admit('db.collection("users").count()');
    expect(admit('await db.collection("users").count().get()')).toEqual(one);
    expect(admit('db.collection("orders").count()')).not.toEqual(one);
    expect(admit('db.collection("users").doc("alice").get()')).toEqual(admit('db.doc("users/alice").get()'));
  });

  test("each refusal keeps its legacy sentence under a code of its own, but the parser's, which no longer quotes the request", () => {
    type Differing = { statement: string; reading: RequestReading; sentence?: string };
    const differing = samples.flatMap((sample): Differing[] => {
      if (sample.admitted) return [];
      const reading = admit(sample.statement);
      if (reading.admitted) return [{ statement: sample.statement, reading }];
      const sentence = sentenceOf(reading.refusal);
      // The legacy sentence of a parser refusal is the parser's own, which quotes the request: the `statement` code
      // answers a fixed one; every other legacy sentence is the declared one, word for word.
      if (reading.refusal === "statement") {
        return sample.message?.endsWith(` ${FIRESTORE_AGENT_SENTENCES.reads} ${NOTHING_SENT}`)
          ? []
          : [{ statement: sample.statement, reading }];
      }
      return sentence === sample.message ? [] : [{ statement: sample.statement, reading, sentence }];
    });
    expect(differing).toEqual([]);
    expect(admit("db.collection('never closed")).toEqual({ admitted: false, refusal: "statement" });
    expect(admit('db.collection("users").add({})')).toEqual({ admitted: false, refusal: "statement" });
  });

  test("the declared refusals are the reader's sentences, each fixed and ending with the agent's reads", () => {
    const S = FIRESTORE_AGENT_SENTENCES;
    const byCode = Object.fromEntries(form.readerRefusals.answered.map((refusal) => [refusal.code, refusal.sentence]));
    expect(byCode).toEqual({
      empty: S.empty,
      narrowed: S.narrowed,
      "one-count": S.oneCount,
      "value-oracle": S.valueOracle,
      documents: S.documents,
      "document-ids": S.documentIds,
      explain: S.explain,
      colon: S.colon,
      control: S.control,
      statement: sentenceOf("statement"),
    });
    for (const refusal of [form.refusals.empty, form.readerRefusals.failed, ...form.readerRefusals.answered]) {
      expect(refusal.sentence).toEndWith(` ${S.reads} ${NOTHING_SENT}`);
      expect(refusal.sentence).not.toMatch(/line \d+, column \d+/);
    }
    expect(form.refusals.empty).toEqual({ code: "empty", sentence: S.empty });
    expect(form.readerRefusals.failed.code).not.toBe("statement");
    expect(sentenceOf("statement")).toStartWith("Studio's console cannot read this as one statement");
  });

  test("past the bound, the legacy agent-too-large refusal with its sentence", () => {
    const long = samples.find((sample) => sample.statement.length > form.maxCharacters);
    if (long === undefined) throw new Error("the fixture holds no statement past the bound");
    expect(admit(long.statement)).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(form.refusals.tooLong).toEqual({ code: long.code as string, sentence: long.message as string });
  });

  test("a throw other than the reader's own refusal stays a throw", () => {
    // A blank text is the form's to refuse; the reader answers it too, by its own empty rule.
    expect(readFsqueryAgentRequest("   ")).toEqual({ admitted: false, refusal: "empty" });
    expect(() => readFsqueryAgentRequest(undefined as unknown as string)).toThrow();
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
    // Studio fixes the argument a declared language's tool takes and its advice keys: the legacy pack's.
    expect(legacy.copy.argument).toBe("statement");
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect({
      classifierDescription: filled(text.investigation.classifierDescription),
      objective: filled(text.investigation.objective),
      toolDescription: filled(text.investigation.toolDescription),
      toolRule: filled(text.investigation.toolRule),
      planDeliverable: text.investigation.planDeliverable as string | undefined,
    }).toEqual({
      classifierDescription: legacy.investigation.classifierDescription,
      objective: legacy.investigation.objective,
      toolDescription: legacy.investigation.toolDescription,
      toolRule: legacy.investigation.toolRule,
      planDeliverable: legacy.investigation.planDeliverable,
    });
    expect(filled(text.posture.qualifier, POSTURE_VALUES)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, POSTURE_VALUES)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, POSTURE_VALUES)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover)).toBe(legacy.posture.handover);
    expect(text.posture.plan).toBeUndefined();
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    expect(legacy.grounding.relations).toBe(false);
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(text.writtenIn).toBe(legacy.writtenIn);
    // Studio names a declared language's read `<language>.query.read`, the legacy operation's name.
    expect(`${data.name}.query.read`).toBe(legacy.readOperation);
    expect(legacy.planEstimateOperation).toBeNull();
  });

  test("the investigation and the operations workflow are offered, never the data analysis, and nothing auto-executes", () => {
    // The SDK's vocabulary is the workflows Studio offers a declared language: each, less `data-analysis` where the
    // text states no data analysis group, which fsquery never did: no Firestore answer carries a stored value.
    expect(text.dataAnalysis).toBeUndefined();
    const offered = Object.keys(AGENT_WORKFLOW_TOOLS).filter((workflow) => workflow !== "data-analysis");
    expect(offered.sort()).toEqual(legacy.variants);
    expect(legacy.investigation.canAutoExecute).toBe(false);
    expect(legacy.investigation.tools).toEqual([...AGENT_WORKFLOW_TOOLS.investigation]);
    expect(legacy.investigation.narrowedExtras).toEqual([]);
    expect(legacy.investigation.requires).toEqual([]);
  });

  test("Firestore is not served over MCP", () => {
    expect(agent.mcp).toBeUndefined();
    // Both claims are left out, each read at its restrictive value, false (#3252).
    expect(engine.mcp.statementRead).toBeUndefined();
    expect(engine.mcp.exposable).toBeUndefined();
  });
});
