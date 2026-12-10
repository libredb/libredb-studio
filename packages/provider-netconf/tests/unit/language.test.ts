/**
 * netconfrpc as data: the manifest's `statementLanguageData`, its JSON object request form and the package's reader at
 * the function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitNetconfrpcStatement` with the legacy
 * reader, at the base of the port, afbd39ad6) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted request with its
 * legacy repair fingerprint text, each refused one with its legacy code, and "threw" where the legacy admission threw
 * instead of answering. tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server,
 * definitions and adapter facets of Studio's src/lib/agent/languages/netconfrpc, the confirmation vocabulary of
 * src/lib/languages/netconfrpc and the provider's statement language label, at the base of the port), rendered for the
 * fixed values it names. Both were written by the lane's generators from Studio's tree, never typed.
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
import { NETCONF_AGENT_SENTENCES, readNetconfAgentStatement } from "../../src/agent-statement";
import { NETCONF_WITHHELD_TEXT } from "../../src/agent-withheld";
import record from "../../src/index";
import { readNetconfAgentRequest } from "../../src/language";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const data = manifest.engines[0]?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data.agent;
if (agent === null) throw new Error("The language data states no agent leg.");
const form = agent.request as Extract<AgentRequestForm, { kind: "json-object" }>;
if (form.reader === undefined || form.readerRefusals === undefined)
  throw new Error("The request form names no reader or no reader refusals.");
const reader = form.reader;
const readerRefusals = form.readerRefusals;
const text = agent.text;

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
function admit(request: string): RequestReading {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const read = record.functions?.netconf?.[reader] as (request: string) => RequestReading;
  return read(request);
}

/** The sentence Studio answers a refused request with: the form's refusal, or the reader's declared one. */
function declaredSentence(request: string): string {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return refused.message;
  const reading = readNetconfAgentRequest(request);
  if (reading.admitted) throw new Error(`admitted: ${request}`);
  const declared = readerRefusals.answered.find(({ code }) => code === reading.refusal);
  if (declared === undefined) throw new Error(`the reader answered the undeclared code ${reading.refusal}`);
  return declared.sentence;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** Agent mode's list of reads and "Nothing was sent.", which every refusal but the length's ends with. */
const ENDING = ` ${NETCONF_AGENT_SENTENCES.reads} Nothing was sent.`;

describe("the request form and its reader", () => {
  test("a request is read by the package's reader after the form, and an operation outside the four reads is refused before anything is sent", () => {
    expect(form.kind).toBe("json-object");
    expect(form.maxCharacters).toBe(4096);
    // Q6: the form states the closed keys alone, and every rule of a key is the reader's.
    expect(form.keys).toEqual(["datastore", "path", "limit", "schema"]);
    expect(form.selector).toBeNull();
    expect(form.common).toEqual([]);
    expect(form.reads).toEqual([]);
    expect(readFunctionSlots(manifest.engines[0]).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: reader,
    });
    expect(record.functions?.netconf?.[reader]).toBe(readNetconfAgentRequest);
    expect(admit('{"datastore": "running", "path": "ietf-interfaces:interfaces/interface=ge-0%2F0%2F1"}')).toEqual({
      admitted: true,
      identity:
        '{"kind":"read","datastore":"running","path":[{"module":"ietf-interfaces","name":"interfaces"},{"name":"interface","keys":["ge-0/0/1"]}]}',
    });
    expect(admit('{"schema": "ietf-interfaces"}')).toEqual({
      admitted: true,
      identity: '{"kind":"schema","module":"ietf-interfaces"}',
    });
    // An edit-config, a raw rpc and an operation field are refused before the record opens a session for them.
    expect(admit('{"operation": "edit-config"}')).toEqual({ admitted: false, refusal: "unknown-field" });
    expect(admit('{"rpc": "<edit-config/>"}')).toEqual({ admitted: false, refusal: "unknown-field" });
    expect(admit("<rpc><edit-config/></rpc>")).toEqual({ admitted: false, refusal: "not-an-object" });
    expect(admit('{"datastore": "running", "path": "ietf-keystore:keystore"}')).toEqual({
      admitted: false,
      refusal: "withheld-module",
    });
  });

  test("every request is admitted or refused as the legacy admission did, but a key written twice", () => {
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      return reading.admitted === (verdict[0] === 1) ? [] : [{ request, legacy: verdict, reading }];
    });
    // A10: the SDK's form refuses a key written twice, which the legacy reader read as its last value.
    expect(differing.length).toBeGreaterThan(0);
    for (const row of differing) {
      expect(row.legacy[0]).toBe(1);
      expect(row.reading).toEqual({ admitted: false, refusal: form.refusals.repeatedKey.code });
    }
    expect(differing.map((row) => row.request)).toContain(
      '{"datastore": "running", "datastore": "running", "path": "m:n"}',
    );
    // The legacy admission refused past the bound as agent-too-large and ended every other refusal with agent mode's
    // list of reads and "Nothing was sent."; the form's and the reader's declared sentences do too.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty.sentence).toBe(legacy.admission.empty.message);
    const refusals = [
      form.refusals.empty,
      form.refusals.notAnObject,
      form.refusals.repeatedKey,
      form.refusals.unknownKey,
      readerRefusals.failed,
      ...readerRefusals.answered,
    ];
    for (const refusal of refusals) expect(refusal.sentence).toEndWith(ENDING);
  });

  test("a malformed percent escape the legacy admission threw on is refused by its own code", () => {
    // A2: the legacy reader decoded a list key with decodeURIComponent and threw URIError out of the admission.
    let threw = 0;
    corpus.forEach((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      if (verdict[1] !== "threw") return;
      threw += 1;
      const reading = admit(request);
      expect({ request, reading }).toEqual({ request, reading: { admitted: false, refusal: expect.any(String) } });
    });
    expect(threw).toBeGreaterThan(5);
    for (const key of ["%", "%2", "%ZZ", "%E0%A4%A", "%C0", "%FF"]) {
      const request = JSON.stringify({ datastore: "running", path: `m:a/l=${key}` });
      expect({ key, reading: admit(request) }).toEqual({
        key,
        reading: { admitted: false, refusal: "malformed-escape" },
      });
    }
  });

  test("an admitted request's identity is the legacy fingerprint's text", () => {
    let admitted = 0;
    corpus.forEach((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      if (verdict[0] !== 1 || !reading.admitted) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(`${data.name}:${reading.identity}`).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(200);
    // One read written two ways is one identity, and two reads are two (the legacy fingerprint's cases).
    const identity = (request: string) => {
      const reading = admit(request);
      return reading.admitted ? reading.identity : `refused:${reading.refusal}`;
    };
    const one = identity('{"datastore": "running", "path": "m:a/l=ge-0%2F0%2F1", "limit": 5}');
    expect(identity('{"limit":5,"path":"m:a/l=ge-0%2f0%2f1","datastore":"running"}')).toBe(one);
    expect(identity('{"datastore": "running", "path": "m:a/l=ge-0%2F0%2F1"}')).not.toBe(one);
    expect(identity('{"datastore": "candidate", "path": "m:a/l=ge-0%2F0%2F1", "limit": 5}')).not.toBe(one);
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    for (const request of corpus) {
      if (request.length > form.maxCharacters) continue;
      const reading = readNetconfAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).not.toContain(readerRefusals.failed.code);
    expect(declared).toHaveLength(15);
  });

  test("the reader's repeated-key refusal is the form's: one code and one sentence", () => {
    // A10: the record reads a request with the same reader before it sends anything, so it refuses on its own a key
    // written twice, which the form's own step refuses on the tool path.
    const declared = readerRefusals.answered.find((refusal) => refusal.code === "repeated-key");
    expect(declared).toEqual(form.refusals.repeatedKey);
    expect(readNetconfAgentRequest('{"schema": "a", "schema": "b"}')).toEqual({
      admitted: false,
      refusal: "repeated-key",
    });
  });

  test("every refusal the reader answers starts with a capital, declared or the record's own", () => {
    // A sentence that opens with a module's name keeps the name's own spelling, as YANG writes it.
    const startsWell = (sentence: string) =>
      /^[A-Z]/.test(sentence) || ["ietf-keystore ", "ietf-netconf-acm "].some((name) => sentence.startsWith(name));
    const declaredSentences = [
      ...Object.values(form.refusals).map((refusal) => refusal.sentence),
      readerRefusals.failed.sentence,
      ...readerRefusals.answered.map((refusal) => refusal.sentence),
    ];
    for (const sentence of declaredSentences)
      expect({ sentence, starts: startsWell(sentence) }).toEqual({ sentence, starts: true });
    let refused = 0;
    for (const request of corpus) {
      const reading = readNetconfAgentStatement(request);
      if (reading.ok) continue;
      refused += 1;
      expect({ request, starts: startsWell(reading.message) }).toEqual({ request, starts: true });
    }
    expect(refused).toBeGreaterThan(1000);
  });

  test("a declared sentence quotes no part of the request", () => {
    // A1: the legacy sentences quoted the datastore, the extra fields, a path segment and a withheld module's name as
    // the request wrote them; each declared sentence is the same for every request that breaks its rule.
    const quoted = [
      '{"datastore": "secrets", "path": "m:n"}',
      '{"datastore": "running", "path": "m:n", "filter": "<x/>"}',
      '{"datastore": "running", "path": "m:a b"}',
      '{"schema": "a><b"}',
      '{"datastore": "running", "path": "ietf-keystore:keystore"}',
    ];
    for (const request of quoted) {
      const sentence = declaredSentence(request);
      for (const written of ["secrets", "filter", "a b", "a><b", "ietf-keystore is withheld"])
        expect({ request, quotes: sentence.includes(written) }).toEqual({ request, quotes: false });
    }
    const sentence = (code: string) => readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence;
    expect(sentence("malformed-escape")).toBe(`A key path segment holds a percent escape that is not valid.${ENDING}`);
    expect(sentence("unknown-datastore")).toBe(`NETCONF has no datastore by that name.${ENDING}`);
    expect(sentence("withheld-module")).toStartWith(
      "ietf-keystore and ietf-netconf-acm are withheld from agent mode whole",
    );
    // The record keeps the console's own sentence, which names what the request wrote, to the person who typed it.
    const reading = readNetconfAgentRequest('{"datastore": "secrets", "path": "m:n"}');
    expect(reading).toEqual({ admitted: false, refusal: "unknown-datastore" });
  });
});

describe("the language's words", () => {
  test("the language's words are the legacy pack's words, filled as legacy filled them", () => {
    expect(data.name).toBe("netconfrpc");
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
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(text.writtenIn).toBe(legacy.writtenIn);
    // NETCONF is not exposable, so the language states no MCP tool, as the legacy leg had none.
    expect(agent.mcp).toBeUndefined();
  });

  test("the confirmation names no operation, decides alone and runs no safety analysis, as the legacy vocabulary did", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: legacy.confirmation.operations,
      reader: "names-no-operation",
      decidesAlone: legacy.confirmation.decidesAlone,
      safetyAnalysis: legacy.confirmation.safetyAnalysis,
      maxTextBytes: null,
    });
    expect(legacy.confirmation.reads).toEqual([]);
  });
});

describe("the prompt texts", () => {
  test("the tool description, the rule and the grounding name every withheld kind before anything counts them", () => {
    expect(filled(text.investigation.toolDescription)).toContain(NETCONF_WITHHELD_TEXT);
    expect(filled(text.investigation.toolDescription)).toContain("refused rather than cut");
    expect(filled(text.investigation.toolRule)).toContain(NETCONF_WITHHELD_TEXT);
    expect(filled(text.grounding.omissionAdvice)).toContain(NETCONF_WITHHELD_TEXT);
    expect(filled(text.grounding.ungrounded, { noun: "node" })).toContain(NETCONF_WITHHELD_TEXT);
    expect(text.writtenIn).toContain(NETCONF_WITHHELD_TEXT);
  });

  test("plan mode drafts the console's JSON read request, which names no XML and no operation", () => {
    expect(text.writtenIn).toStartWith("one NETCONF read request this editor runs, a JSON object");
    expect(text.writtenIn).toContain("There is no XML, no edit-config or other operation, and no RESTCONF URL.");
  });
});
