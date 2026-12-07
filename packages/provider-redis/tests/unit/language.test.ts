/**
 * rediscli as data: the manifest's `statementLanguageData`, its text request form, the package's request reader and
 * its confirmation reader at the function table, and its MCP tool, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitRediscliStatement` with the legacy
 * reader, on the branch's base tree ee6a8a52f) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted command with its
 * legacy repair fingerprint text, each refused one with its legacy code and sentence (by its place in `sentences`).
 * tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server, MCP and adapter facets of
 * Studio's rediscli language, the admission's refusals and the legacy provider's statement language label), rendered
 * for the fixed values it names. Both were written by the lane's generators from Studio's tree, never typed.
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
import { REDIS_AGENT_COMMANDS, REDIS_AGENT_SENTENCES, type RedisAgentOperation } from "../../src/agent-statement";
import { REDIS_CONFIRMATION, redisConfirmation } from "../../src/confirmation";
import record from "../../src/index";
import { readRedisAgentRequest } from "../../src/language";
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
  const reader = record.functions?.redis?.[form.reader as "redisAgentRequest"] as (command: string) => RequestReading;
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

/** The repair identity Studio hashes for a command: `rediscli:` and the reader's identity, or the refusal. */
function identity(command: string): string {
  const reading = admit(command);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** The legacy code each of the package's codes was: the legacy reader answered request, metadata-only or arguments. */
function legacyCode(code: string): string {
  if (code === "agent-too-large" || code === "metadata-only") return code;
  return code.endsWith("-arguments") ? "arguments" : "request";
}

/** The code of a row's arguments refusal: its command words, lower-cased and joined by hyphens. */
const argumentsCode = (op: RedisAgentOperation): string => `${op.toLowerCase().replace(" ", "-")}-arguments`;

/** One command for each code the reader declares, read straight by the reader. */
const RULE_EXAMPLES: readonly (readonly [string, string])[] = [
  ["empty", "   "],
  ["control", "TYPE a\tb"],
  ["quoting", 'TYPE "open'],
  ["metadata-only", "GET session:42"],
  ...(Object.keys(REDIS_AGENT_COMMANDS) as RedisAgentOperation[]).map(
    (op) => [argumentsCode(op), REDIS_AGENT_COMMANDS[op].takesKey ? op : `${op} now`] as const,
  ),
];

describe("the request form and its reader", () => {
  test("a command is read by the package's reader", () => {
    expect(data.name).toBe("rediscli");
    expect(engine?.agent?.statementLanguage).toBe(data.name);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.redis?.[form.reader as "redisAgentRequest"]).toBe(readRedisAgentRequest);
    expect(admit("DBSIZE")).toEqual({ admitted: true, identity: '["DBSIZE"]' });
    expect(admit("memory usage user:1 samples 5")).toEqual({
      admitted: true,
      identity: '["MEMORY","USAGE","user:1","SAMPLES","5"]',
    });
    expect(admit("GET session:42")).toEqual({ admitted: false, refusal: "metadata-only" });
  });

  test("the admission is the provider's reader, plus a length the agent's contract names", () => {
    // Every command is admitted or refused as the legacy admission did, by the legacy code and with the legacy
    // sentence, except that each sentence answers its own code where the legacy admission answered request or
    // arguments for several.
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((command, index) => {
      const verdict = admission.verdicts[index] as readonly (string | number)[];
      const reading = admit(command);
      const same = reading.admitted
        ? verdict[0] === 1
        : verdict[0] === 0 &&
          verdict[1] === legacyCode(reading.refusal) &&
          admission.sentences[verdict[2] as number] === sentence(reading.refusal);
      return same ? [] : [{ command, legacy: verdict, reading }];
    });
    // The one difference: a blank text holding a line break or a tab, which the legacy reader refused for its control
    // character, is refused by the form's blank step with the sentence for a request holding no command, before the
    // reader reads it. Both answer the legacy code request.
    for (const { command, legacy: verdict, reading } of differing) {
      expect([command, command.trim()]).toEqual([command, ""]);
      expect(admission.sentences[verdict[2] as number]).toBe(REDIS_AGENT_SENTENCES.control);
      expect(reading).toEqual({ admitted: false, refusal: "empty" });
    }
    expect(differing.length).toBeGreaterThan(0);
    // The form's own steps: past the bound keeps the legacy code and sentence; blank text answers the code and the
    // sentence the reader declares for a command with no words, where the legacy admission answered `request`.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(legacy.admission.empty.code).toBe("request");
    expect(form.refusals.empty).toEqual({ code: "empty", sentence: legacy.admission.empty.message });
    expect(form.refusals.empty).toEqual(form.readerRefusals.answered.find(({ code }) => code === "empty") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
    expect(admit(`TYPE ${"k".repeat(form.maxCharacters)}`)).toEqual({ admitted: false, refusal: "agent-too-large" });
  });

  test("the fingerprint is the argv the reader sends, so one read written three ways is one identity", () => {
    let admitted = 0;
    corpus.forEach((command, index) => {
      const verdict = admission.verdicts[index] as readonly (string | number)[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(identity(command)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(10);
    const one = identity("TYPE session:42");
    expect(identity("type   session:42")).toBe(one);
    expect(identity('TYPE "session:42"')).toBe(one);
    expect(identity("TYPE session:43")).not.toBe(one);
    expect(identity("TTL session:42")).not.toBe(one);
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
      const reading = readRedisAgentRequest(command);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    for (const [code, command] of RULE_EXAMPLES) {
      expect([command, readRedisAgentRequest(command)]).toEqual([command, { admitted: false, refusal: code }]);
    }
  });

  test("each refusal is the legacy reader's sentence under a code of its own, and the failed one names the reads", () => {
    // The four rules of a command, then each row's arguments in the table's order, and nothing else.
    expect(form.readerRefusals.answered.map(({ code }) => code)).toEqual(RULE_EXAMPLES.map(([code]) => code));
    expect(sentence("empty")).toBe(REDIS_AGENT_SENTENCES.empty);
    expect(sentence("control")).toBe(REDIS_AGENT_SENTENCES.control);
    expect(sentence("quoting")).toBe(REDIS_AGENT_SENTENCES.quoting);
    expect(sentence("metadata-only")).toBe(REDIS_AGENT_SENTENCES.metadataOnly);
    for (const op of Object.keys(REDIS_AGENT_COMMANDS) as RedisAgentOperation[]) {
      expect(sentence(argumentsCode(op))).toBe(REDIS_AGENT_SENTENCES.arguments(op));
    }
    // Every legacy sentence the corpus met is stated, under one code each.
    const stated = [form.refusals.tooLong, ...form.readerRefusals.answered].map((refusal) => refusal.sentence);
    expect(admission.sentences.filter((legacySentence) => !stated.includes(legacySentence))).toEqual([]);
    expect(new Set(stated).size).toBe(stated.length);
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    const reads = REDIS_AGENT_SENTENCES.empty.slice("The request holds no command. ".length);
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The command could not be read. ${reads}`,
    });
  });
});

describe("the confirmation part", () => {
  test("the confirmation is the package's reader over the legacy row's operations, and does not decide alone", () => {
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [...REDIS_CONFIRMATION.operations],
      reader: "package-function",
      function: "redisConfirmation",
      decidesAlone: false,
      safetyAnalysis: true,
      maxTextBytes: null,
    });
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/confirmation/function",
      name: "redisConfirmation",
    });
    expect(record.functions?.redis?.redisConfirmation).toBe(redisConfirmation);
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
    // The argument Studio fixes for a declared language is the legacy one.
    expect(legacy.copy.argument).toBe("statement");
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
    expect(text.advice.shape).toContain("a valid Redis command");
  });

  test("every read answers one row, so the copy names no advice key and the advice names no narrower read", () => {
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(filled(text.advice.rowCap, { allowed: "0" })).toBe(
      "Ask for at most 0 rows: every Redis read agent mode runs answers one row, about the database or one key, so read one key at a time.",
    );
  });

  test("an ungrounded run is sent to a read it holds, and plan mode is told none of the reader's rules", () => {
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(legacy.grounding.ungrounded.text).toBe(
      "The capture failed.\nSo nothing about this database has been established for you: not one key name, and none will be, since key names are withheld from agent mode. Read what you need with run_read_query, starting with DBSIZE.",
    );
    // The data holds no planning rules, as the legacy grounding held none, and draws no relation.
    expect(legacy.grounding.planningRules).toBeNull();
    expect(legacy.grounding.relations).toBe(false);
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("the language is written in the legacy provider's statement language sentence", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toBe(legacyCapabilities.labels.statementLanguage);
  });
});

describe("the MCP tool", () => {
  test("run_redis_read is the legacy MCP facet's tool, title and words", () => {
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.exposable).toBe(true);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementRead).toBe(true);
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.tool).toBe("run_redis_read");
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.description, legacy.mcp.description)).toBe(legacy.mcp.description.text);
    const shown = String(legacy.mcp.readPast.shown);
    expect(filled(mcp.text.readPast!, { shown })).toBe(legacy.mcp.readPast.rows);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused request never reached is the copy's, the legacy facet's word too.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
    expect(mcp.answersWarnings ?? false).toBe(false);
    expect(mcp.withholdsDatabase ?? false).toBe(false);
    expect(mcp.leastTimeout ?? null).toBeNull();
  });

  test("the rest of the tool is what Studio fixes for every tool stated as data, as the legacy facet stated it", () => {
    // Studio's tool takes the request under statement, no database key and no offset, refuses an input key it does
    // not name, and fences the request with the language's request form, as the legacy facet's members said.
    expect(legacy.mcp.takesDatabase).toBe(false);
    expect(legacy.mcp.strictInput).toBe(true);
    expect(legacy.mcp.paging).toBe("none");
    expect(legacy.mcp.fence).toBe("language-admission");
    expect(legacy.admission.readOperation).toBe("rediscli.query.read");
  });
});
