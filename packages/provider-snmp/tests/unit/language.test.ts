/**
 * snmpget as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitSnmpgetStatement` with the legacy
 * reader, at the parent of the move, d2654e78b) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted command with its
 * legacy repair fingerprint text, each refused one with its legacy code. tests/fixtures/legacy-language.json holds the
 * legacy pack's texts (the client, server, MCP and adapter facets of Studio's src/lib/agent/languages/snmpget and the
 * provider's statement language label, at the parent of the move), rendered for the fixed values it names. Both were
 * written by the lane's generators from Studio's tree, never typed.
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
import { SNMP_AGENT_SENTENCES, SNMP_WITHHELD_MODULES_TEXT, SNMP_WITHHELD_SUBTREES } from "../../src/agent-statement";
import record from "../../src/index";
import { readSnmpAgentRequest } from "../../src/language";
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
  const reader = record.functions?.snmp?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** Agent mode's list of commands and "Nothing was sent.", which every refusal but the length's ends with. */
const ENDING = ` ${SNMP_AGENT_SENTENCES.reads} Nothing was sent.`;

describe("the request form and its reader", () => {
  test("a text request is read by the package's reader and a PDU outside Get, GetNext and GetBulk is refused before any datagram", () => {
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(4096);
    expect(readFunctionSlots(manifest.engines[0]).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.snmp?.[form.reader]).toBe(readSnmpAgentRequest);
    expect(admit("get sysDescr.0")).toEqual({
      admitted: true,
      identity: '{"command":"get","oids":[[1,3,6,1,2,1,1,1,0]]}',
    });
    // A Set, a trap and an inform are refused by the reader, before the record opens a socket for them.
    expect(admit("set sysName.0 s x")).toEqual({ admitted: false, refusal: "write-command" });
    expect(admit("trap 1.3.6.1.6.3.1.1.5.1")).toEqual({ admitted: false, refusal: "write-command" });
    expect(admit("inform 1.3.6.1.2.1.1.5.0")).toEqual({ admitted: false, refusal: "write-command" });
    expect(admit("bulkwalk 1.3.6.1.2.1")).toEqual({ admitted: false, refusal: "bulkwalk" });
  });

  test("every command is admitted or refused as the legacy admission did", () => {
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      return reading.admitted === (verdict[0] === 1) ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The legacy admission refused past the bound as agent-too-large and ended every other refusal with agent mode's
    // list of commands and "Nothing was sent."; the form's and the reader's declared sentences do too.
    const refusals = [form.refusals.empty, form.readerRefusals.failed, ...form.readerRefusals.answered];
    for (const refusal of refusals) expect(refusal.sentence).toEndWith(ENDING);
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty).toEqual({
      code: legacy.admission.empty.code,
      sentence: legacy.admission.empty.message,
    });
  });

  test("an admitted command's identity is the legacy fingerprint's text", () => {
    let admitted = 0;
    corpus.forEach((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      const reading = admit(request);
      if (!reading.admitted) throw new Error(`refused an admitted command: ${request}`);
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(`${data.name}:${reading.identity}`).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(200);
    // One read written two ways is one identity, and two reads are two (the legacy fingerprint's cases).
    const identity = (request: string) => {
      const reading = admit(request);
      return reading.admitted ? reading.identity : `refused:${reading.refusal}`;
    };
    const one = identity("get sysDescr.0");
    expect(identity("  get   .1.3.6.1.2.1.1.1.0 ")).toBe(one);
    expect(identity("get sysName.0")).not.toBe(one);
    expect(identity("next sysDescr.0")).not.toBe(one);
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    for (const request of corpus) {
      if (request.length > form.maxCharacters) continue;
      const reading = readSnmpAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).not.toContain(form.readerRefusals.failed.code);
    // A declared sentence quotes no part of the command (answer change A4): it is the same for every command, so it
    // never carries text a model wrote, nor a figure computed from it.
    for (const refusal of form.readerRefusals.answered) {
      for (const written of ["noSuchObjectName", "has_underscore", "4294967296", "1.3.6.1.6.3.18.1", "delete"])
        expect(refusal.sentence).not.toContain(written);
    }
  });

  test("a refusal the record answers keeps the console's own sentence, and the declared one names the same rule", () => {
    // The record's sentence is the console's, which quotes the command to the person who typed it; the agent's tool
    // path answers the rule's declared sentence instead.
    const sentence = (code: string) => form.readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence;
    expect(sentence("bad-limit")).toBe(`\`limit\` takes a whole number of rows, one or more.${ENDING}`);
    expect(sentence("walk-withheld")).toStartWith(
      "a walk or a table of that subtree would read inside a module withheld",
    );
    expect(sentence("empty")).toBe(SNMP_AGENT_SENTENCES.empty);
    expect(sentence("unknown-name")).toStartWith("a name is not in any module this build carries. The bundled set is ");
    expect(sentence("module-not-carried")).toStartWith(
      "a name is defined in IANAifType-MIB, IANA-ENTITY-MIB or ENTITY-MIB, which this build does not carry",
    );
  });
});

describe("the language's words", () => {
  test("the language's words are the legacy pack's words, filled as legacy filled them", () => {
    expect(data.name).toBe("snmpget");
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
    expect(text.posture.plan ?? null).toBeNull();
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    // A5: the advice names "rows" whatever the figure, where the legacy adapter wrote "1 row" for a budget of one.
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
    expect(mcp.answersWarnings ?? false).toBe(legacy.mcp.answersWarnings);
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.description, legacy.mcp.description)).toBe(legacy.mcp.description.text);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    expect(filled(text.copy.reached)).toBe(legacy.mcp.reached);
  });

  test("SNMP's read-past text offers raising max_rows only where max_rows made the cut, and names one row as 1 row", () => {
    // The legacy words for each cut and count, byte for byte: readPast in src/lib/agent/languages/snmpget/mcp.ts at
    // 91593a3d5 chose raise max_rows (at most 500) for a cut by rows alone, and row in the singular for one row.
    const byCut = mcp.text.readPastByCut;
    if (byCut === undefined) throw new Error("The language data states no read-past text by cut.");
    expect(mcp.text).not.toHaveProperty("readPast");
    const shown = String(legacy.mcp.readPast.shown);
    expect(filled(byCut.maxRows.many, { shown })).toBe(legacy.mcp.readPast.maxRows);
    expect(filled(byCut.resultBytes.many, { shown })).toBe(legacy.mcp.readPast.resultBytes);
    expect(filled(byCut.maxRows.one)).toBe(legacy.mcp.readPast.oneRowMaxRows);
    expect(filled(byCut.resultBytes.one)).toBe(legacy.mcp.readPast.oneRowResultBytes);
    // A cut by bytes never offers max_rows, which cannot help there.
    expect(legacy.mcp.readPast.resultBytes).not.toContain("max_rows");
    expect(legacy.mcp.readPast.oneRowResultBytes).not.toContain("max_rows");
  });
});

describe("the prompt texts", () => {
  test("the tool description, the rule and the grounding name every withheld module before anything counts them", () => {
    const description = filled(text.investigation.toolDescription);
    expect(description).toContain(SNMP_WITHHELD_MODULES_TEXT);
    expect(description).toContain("refused rather than cut");
    const withheld = `${SNMP_WITHHELD_MODULES_TEXT} Nothing of a withheld module is read or answered.`;
    expect(filled(text.investigation.toolRule)).toContain(withheld);
    expect(filled(text.investigation.toolRule)).toContain(
      "a walk or table covering one, such as walk mib-2 (1.3.6.1.2.1) or walk 1.3.6.1.4.1, steps over it",
    );
    expect(filled(text.grounding.omissionAdvice)).toContain(withheld);
    expect(filled(text.grounding.omissionAdvice)).toContain(
      "Object groups are listed from the bundled MIB modules with their declared columns, never with a value.",
    );
    for (const entry of SNMP_WITHHELD_SUBTREES) expect(text.writtenIn).toContain(entry.module);
  });

  test("plan mode drafts from the console's four commands, which name no set", () => {
    expect(text.writtenIn).toStartWith("one SNMP console command this editor runs");
    expect(text.writtenIn).toContain("there is no set and no Net-SNMP tool syntax");
  });
});
