/**
 * opcuaread as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitOpcuareadStatement` with the legacy
 * reader, at the parent of the move, 56e22a764) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted request with its
 * legacy repair fingerprint text, each refused one with its legacy code. tests/fixtures/legacy-language.json holds the
 * legacy pack's texts (the client, server, MCP and adapter facets of Studio's src/lib/agent/languages/opcuaread and
 * the provider's statement language label, at the parent of the move), rendered for the fixed values it names. Both
 * were written by the lane's generators from Studio's tree, never typed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import {
  type AgentRequestForm,
  admitDeclaredRequest,
  type ProviderManifest,
  type StatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { OPCUA_AGENT_READS, OPCUA_AGENT_REFUSALS } from "../../src/agent-statement";
import record from "../../src/index";
import { readOpcuaAgentRequest } from "../../src/language";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const data = manifest.engines[0]?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data.agent;
if (agent === null || agent.mcp === undefined) throw new Error("The language data states no agent leg or no MCP tool.");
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

/** What an agent request meets: the form's steps, then the package's reader through the entry's function table. */
function admit(request: string): RequestReading | { readonly admitted: false; readonly refusal: string } {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.opcua?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

describe("the request form and its reader", () => {
  test("a request is read by the package's reader", () => {
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(4096);
    expect(readFunctionSlots(manifest.engines[0]).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.opcua?.[form.reader]).toBe(readOpcuaAgentRequest);
    expect(admit('{"read": ["ns=0;i=2256"]}')).toEqual({
      admitted: true,
      identity: '{"kind":"read","nodeIds":["i=2256"]}',
    });
    expect(admit('{"write": "ns=3;s=SlowUInt1", "value": 1}')).toEqual({ admitted: false, refusal: "unknown-read" });
  });

  test("every request is admitted or refused as the legacy admission did", () => {
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      return reading.admitted === (verdict[0] === 1) ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The legacy admission refused past the bound as agent-too-large and ended every other refusal with the list of
    // reads and "Nothing was sent."; the form's and the reader's declared sentences do too.
    const refusals = [form.refusals.empty, form.readerRefusals.failed, ...form.readerRefusals.answered];
    for (const refusal of refusals) expect(refusal.sentence).toEndWith(` ${OPCUA_AGENT_READS} Nothing was sent.`);
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    // A5: blank text answers its own code, and the legacy sentence less the runtime's own parse message, which Bun and
    // Node word differently.
    expect(form.refusals.empty.code).toBe("empty");
    expect(legacy.admission.empty.message).toStartWith("A read request is JSON, and this did not parse: ");
    expect(form.refusals.empty.sentence).toBe(OPCUA_AGENT_REFUSALS["not-json"]);
    expect(
      admission.verdicts.every((verdict) => verdict[0] === 1 || verdict[1] === "agent-too-large" || verdict[2] === 1),
    ).toBe(true);
  });

  test("an admitted request's identity is the legacy fingerprint's text", () => {
    let admitted = 0;
    corpus.forEach((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      const reading = admit(request);
      if (!reading.admitted) throw new Error(`refused an admitted request: ${request}`);
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(`${data.name}:${reading.identity}`).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(200);
    // One request written two ways is one identity, and two reads are two (the legacy fingerprint's cases).
    const identity = (request: string) => {
      const reading = admit(request);
      return reading.admitted ? reading.identity : `refused:${reading.refusal}`;
    };
    const one = identity('{"history": "ns=3;s=HistorianInt32", "limit": 50}');
    expect(identity('{ "limit" : 50, "history" : "ns=3;s=HistorianInt32" }')).toBe(one);
    expect(identity('{"history": "ns=3;s=HistorianInt32", "limit": 51}')).not.toBe(one);
    expect(identity('{"browse": "nsu=http://opcfoundation.org/UA/;i=85"}')).toBe(identity('{"browse": "i=85"}'));
  });

  /**
   * One code per rule (answer change A5); `withheld` is declared as the legacy admission declared it, and no request is
   * refused by it before anything is sent: which nodes a read may answer is decided on the read's own session.
   */
  test("every code the reader answers is declared, and every declared code but withheld is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    for (const request of corpus) {
      if (admitDeclaredRequest(form, request) !== null) continue;
      const reading = readOpcuaAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual(declared.filter((code) => code !== "withheld").sort());
    expect(declared).toContain("withheld");
    expect(declared).not.toContain(form.readerRefusals.failed.code);
    // The declared refusals are the package's own table, each the rule in words that quote no part of the request.
    expect(Object.fromEntries(form.readerRefusals.answered.map(({ code, sentence }) => [code, sentence]))).toEqual(
      OPCUA_AGENT_REFUSALS,
    );
  });
});

describe("the language's words", () => {
  test("the language's words are the legacy pack's words, filled as legacy filled them", () => {
    expect(data.name).toBe("opcuaread");
    // The legacy confirmation row: no destructive verb to find, since the seam names eight read services.
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: null,
    });
    expect(text.copy).toEqual(legacy.copy);
    expect(text.investigation).toEqual(legacy.investigation as never);
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    expect(filled(text.posture.qualifier, values)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, values)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, values)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover)).toBe(legacy.posture.handover);
    // Plan mode reads nothing from the server, so the legacy pack's own plan posture is stated, not the shared one.
    expect(text.posture.plan).toEqual(legacy.posture.plan);
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
    expect<boolean | undefined>(mcp.answersWarnings).toBe(legacy.mcp.answersWarnings);
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.description, legacy.mcp.description)).toBe(legacy.mcp.description.text);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
  });

  test("a plan with no inventory is told the legacy pack's own sentences, each as it was written", () => {
    // OPC UA's engine is never listed, so the legacy server pack told an ungrounded plan to draft from the node ids
    // the question names, in place of the shared no-inventory refusal; the data states the same sentences.
    expect(text.grounding.ungroundedPlanning).toEqual(legacy.grounding.ungroundedPlanning);
    expect(legacy.grounding.ungroundedPlanning).toHaveLength(3);
  });

  test("OPC UA's read-past text offers raising max_rows only where max_rows made the cut, and names one row as 1 row", () => {
    // The legacy words for each cut and count, byte for byte: readPast in src/lib/agent/languages/opcuaread/mcp.ts at
    // afbd39ad6 chose raise max_rows (at most 500) for a cut by rows alone, and row in the singular for one row.
    const byCut = mcp.text.readPastByCut;
    if (byCut === undefined) throw new Error("The language data states no read-past text by cut.");
    expect(mcp.text).not.toHaveProperty("readPast");
    const shown = String(legacy.mcp.readPast.shown);
    expect(filled(byCut.maxRows.many, { shown })).toBe(legacy.mcp.readPast.rows);
    expect(filled(byCut.resultBytes.many, { shown })).toBe(legacy.mcp.readPast.bytes);
    expect(filled(byCut.maxRows.one)).toBe(legacy.mcp.readPast.oneRow);
    expect(filled(byCut.resultBytes.one)).toBe(legacy.mcp.readPast.oneRowBytes);
    // A cut by bytes never offers max_rows, which cannot help there.
    expect(legacy.mcp.readPast.bytes).not.toContain("max_rows");
    expect(legacy.mcp.readPast.oneRowBytes).not.toContain("max_rows");
  });
});
