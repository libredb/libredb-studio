/**
 * oxiacli as data: the manifest's `statementLanguageData`, its text request form and the package's request reader at
 * the function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitOxiacliStatement` with the legacy
 * reader, on the branch's base tree) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts,
 * plus the form's own steps (past the bound, blank): each admitted command with its legacy repair fingerprint text, each
 * refused one with its legacy code. tests/fixtures/legacy-language.json holds the legacy pack's texts (the client,
 * server and adapter facets of Studio's oxiacli language, the admission's refusals and the legacy provider's statement
 * language label), rendered for the fixed values it names. Both were written by the lane's generators from Studio's
 * tree, never typed.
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
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { OXIA_AGENT_SENTENCES, readOxiaAgentStatement } from "../../src/cli/agent-statement";
import record from "../../src/index";
import { oxiaStatementLanguage } from "../../src/labels";
import { readOxiaAgentRequest } from "../../src/language";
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
  const reader = record.functions?.oxia?.[form.reader] as (command: string) => RequestReading;
  return reader(command);
}

/** The repair identity Studio hashes for a command: `oxiacli:` and the reader's identity, or the refusal. */
function identity(command: string): string {
  const reading = admit(command);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** One command for each code the reader declares, read straight by the reader. */
const RULE_EXAMPLES: readonly (readonly [string, string])[] = [
  ["empty", "# a comment only"],
  ["metadata-only", "put /a b"],
  ["range-count", "list --prefix /a/"],
  ["flags", "get -p tenant /a"],
  ["shards-arguments", "shards now"],
  ["unclosed-quote", "get 'open"],
  ["trailing-backslash", "get /a\\"],
  ["shell-expansion", "get $HOME"],
  ["shell-operator", "get /a | get /b"],
  ["not-text", "get /a\ud800"],
  ["second-command", "get /a\nget /b"],
  ["bad-argument", "get /a /b"],
  ["internal-key", "get __oxia/term"],
  ["nul-character", "get /a\u0000b"],
];

/** Which of the package's codes each legacy code became: the legacy request named a parser refusal or a blank command. */
const LEGACY_CODE: Readonly<Record<string, string>> = {
  empty: "request",
  "metadata-only": "metadata-only",
  "range-count": "metadata-only",
  flags: "arguments",
  "shards-arguments": "arguments",
  "agent-too-large": "agent-too-large",
};
const legacyCode = (code: string): string => LEGACY_CODE[code] ?? "request";

describe("the request form and its reader", () => {
  test("a command is read by the package's reader", () => {
    expect(data.name).toBe("oxiacli");
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.oxia?.[form.reader]).toBe(readOxiaAgentRequest);
    expect(admit("shards")).toEqual({ admitted: true, identity: '{"op":"shards"}' });
    expect(admit("get /admin/policies/public")).toEqual({
      admitted: true,
      identity: '{"op":"key metadata","key":"/admin/policies/public"}',
    });
    expect(admit("list")).toEqual({ admitted: true, identity: '{"op":"key count"}' });
    expect(admit("range-scan --prefix /a/")).toEqual({ admitted: false, refusal: "metadata-only" });
  });

  test("the admission is the provider's reader, plus a length the agent's contract names", () => {
    // Every command is admitted or refused as the legacy admission did, by the legacy code, except that each rule
    // answers its own code where the legacy admission answered request, metadata-only or arguments for several.
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((command, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(command);
      const same = reading.admitted ? verdict[0] === 1 : verdict[0] === 0 && verdict[1] === legacyCode(reading.refusal);
      return same ? [] : [{ command, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The form's own steps: past the bound keeps the legacy code and sentence; blank text answers the code and the
    // sentence the reader declares for a command with no words, where the legacy admission answered `request`.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(legacy.admission.empty.code).toBe("request");
    expect(form.refusals.empty).toEqual({ code: "empty", sentence: legacy.admission.empty.message });
    expect(form.refusals.empty).toEqual(form.readerRefusals?.answered.find(({ code }) => code === "empty") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
    expect(admit(`get /${"a".repeat(form.maxCharacters)}`)).toEqual({ admitted: false, refusal: "agent-too-large" });
  });

  test("the fingerprint is the command as the reader reads it, so one read written three ways is one identity", () => {
    let admitted = 0;
    corpus.forEach((command, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(identity(command)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(10);
    const one = identity("get '/odd/with space'");
    expect(identity('get "/odd/with space"')).toBe(one);
    expect(identity("oxia client get '/odd/with space'")).toBe(one);
    expect(identity("get /odd/with\\ space")).toBe(one);
    expect(identity("get /odd/other")).not.toBe(one);
    expect(identity("list")).toBe(identity("ls"));
    expect(identity("list")).not.toBe(identity("shards"));
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    // The corpus through the form's steps, then each rule's command straight to the reader.
    const read = [
      ...corpus.filter((command) => admitDeclaredRequest(form, command) === null),
      ...RULE_EXAMPLES.map(([, command]) => command),
    ];
    for (const command of read) {
      const reading = readOxiaAgentRequest(command);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).toEqual(RULE_EXAMPLES.map(([code]) => code));
  });

  test("each rule the reader reads by answers its own code, and the record keeps the rule's own sentence", () => {
    for (const [code, command] of RULE_EXAMPLES) {
      expect([code, readOxiaAgentRequest(command)]).toEqual([code, { admitted: false, refusal: code }]);
      expect([code, admit(command)]).toEqual([code, { admitted: false, refusal: code }]);
    }
    // The record reads the same command with the same reader and refuses it with the parser's own sentence, which
    // names the place it refuses, and then the agent's reads.
    expect(readOxiaAgentStatement("get /a /b")).toMatchObject({
      code: "bad-argument",
      message: expect.stringContaining("get takes one key, and 1 more word follows it"),
    });
  });

  test("a declared sentence quotes no part of the command and ends as the legacy refusals of agent mode did", () => {
    const sentence = (code: string): string =>
      form.readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence ?? "";
    const OPEN = "The request holds no command. ";
    const reads = OXIA_AGENT_SENTENCES.empty.slice(OPEN.length, -" Nothing was sent.".length);
    // The table's own rules keep the legacy sentences, which quote nothing of a command.
    expect(sentence("empty")).toBe(OXIA_AGENT_SENTENCES.empty);
    expect(sentence("metadata-only")).toBe(OXIA_AGENT_SENTENCES.metadataOnly);
    expect(sentence("range-count")).toBe(OXIA_AGENT_SENTENCES.rangeCount);
    expect(sentence("flags")).toBe(OXIA_AGENT_SENTENCES.flags);
    expect(sentence("shards-arguments")).toBe(OXIA_AGENT_SENTENCES.shards);
    // A parser rule's sentence names no place and no word, and ends with the reads as the legacy refusal did.
    for (const [code] of RULE_EXAMPLES.slice(5)) {
      expect([code, sentence(code)]).toEqual([code, expect.stringMatching(/\S/)]);
      expect([code, sentence(code).endsWith(` ${reads} Nothing was sent.`)]).toEqual([code, true]);
      expect([code, /line \d|column \d/.test(sentence(code))]).toEqual([code, false]);
    }
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The command could not be read. ${reads} Nothing was sent.`,
    });
    // No sentence carries a key, a flag value or a word of the commands that are refused by its code.
    for (const refusal of form.readerRefusals.answered) {
      for (const part of ["tenant", "open", "HOME", "term", "/a", "/b", "now"]) {
        expect([refusal.code, refusal.sentence.includes(part)]).toEqual([refusal.code, false]);
      }
    }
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
    // The argument Studio fixes for a declared language is the legacy one, and the legacy pack named no advice key.
    expect(legacy.copy.argument).toBe("statement");
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(text.investigation).toEqual(legacy.investigation as never);
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    expect(filled(text.posture.qualifier, values)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, values)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, values)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover, values)).toBe(legacy.posture.handover);
    // The shared plan posture holds, as the legacy pack stated no plan arm.
    expect(text.posture.plan ?? null).toBeNull();
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    // The grant keeps Oxia off MCP, and the legacy language had no MCP facet.
    expect(agent.mcp).toBeUndefined();
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.exposable).toBe(false);
  });

  test("an ungrounded run is sent to a read it holds", () => {
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(legacy.grounding.ungrounded.text).toContain("starting with shards.");
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("every read gets the one row-cap advice, which reads no command", () => {
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(legacy.advice.rowCap.text).toStartWith("Ask for at most 200 rows: shards, get and list each answer one row");
  });

  test("the language is written in the package's statement language sentence, the legacy label's", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toBe(oxiaStatementLanguage());
  });
});
