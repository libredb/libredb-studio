/**
 * rabbitread as data: the manifest's `statementLanguageData`, its JSON object request form and the package's reader at
 * the function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitRabbitreadStatement` with the legacy
 * reader, at the base of the capability port, 8997d948a) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted request with its
 * legacy repair fingerprint text, each refused one with its legacy code and the parser's sentence that led its message,
 * by index into one list (the two that quoted a key kept as their rule). tests/fixtures/legacy-language.json holds the
 * legacy pack's texts (the client, server, MCP and adapter facets of src/lib/agent/languages/rabbitread, the
 * provider's statement language label and the confirmation vocabulary), rendered for the fixed values it names. Both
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
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { RABBITMQ_AGENT_SENTENCES } from "../../src/agent-statement";
import record from "../../src/index";
import { readRabbitMQAgentRequest } from "../../src/language";
import { RABBITMQ_READ_DEFAULT_ROWS, RABBITMQ_READ_MAX_ROWS } from "../../src/limits";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const data = manifest.engines[0]?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data.agent;
if (agent === null || agent.mcp === undefined) throw new Error("The language data states no agent leg or no MCP tool.");
const form = agent.request as Extract<AgentRequestForm, { kind: "json-object" }>;
if (form.reader === undefined || form.readerRefusals === undefined)
  throw new Error("The request form names no reader or no reader refusals.");
const reader = form.reader;
const readerRefusals = form.readerRefusals;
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
function admit(request: string): RequestReading {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const read = record.functions?.rabbitmq?.[reader] as (request: string) => RequestReading;
  return read(request);
}

/** The sentence Studio answers a request with: the form's refusal, or the reader's declared one. */
function declaredSentence(request: string): string | null {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return refused.message;
  const reading = readRabbitMQAgentRequest(request);
  if (reading.admitted) return null;
  const declared = readerRefusals.answered.find(({ code }) => code === reading.refusal);
  if (declared === undefined) throw new Error(`the reader answered the undeclared code ${reading.refusal}`);
  return declared.sentence;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** The legacy message of a refused request of the corpus, its key-quoting lead marked by its rule. */
function legacyMessage(index: number): string {
  const verdict = admission.verdicts[index] as unknown as readonly [0, string, number, number];
  const lead = admission.leads[verdict[2]] as string;
  return verdict[3] === 1 ? `${lead} ${admission.agentRead} Nothing was sent.` : lead;
}

const identity = (request: string): string => {
  const reading = admit(request);
  return reading.admitted ? reading.identity : `refused:${reading.refusal}`;
};

const READ = (fields: Record<string, unknown>): string => JSON.stringify({ vhost: "/", stream: "orders", ...fields });

describe("the request form and its reader", () => {
  test("a from value of each form is admitted by the reader, and a byte-long name past 255 bytes is refused", () => {
    expect(form.kind).toBe("json-object");
    expect(form.maxCharacters).toBe(4096);
    expect(readFunctionSlots(manifest.engines[0]).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: reader,
    });
    expect(record.functions?.rabbitmq?.[reader]).toBe(readRabbitMQAgentRequest);
    for (const from of [
      "first",
      "last",
      "next",
      { offset: 5 },
      { offset: "5" },
      { offset: "9223372036854775807" },
      { timestamp: "2026-09-23T03:00:00+03:00" },
      { age: "5m" },
    ]) {
      expect({ from, admitted: admit(READ({ from })).admitted }).toEqual({ from, admitted: true });
    }
    expect(admit(READ({ from: { timestamp: "2026-09-23T03:00:00+03:00" } }))).toEqual({
      admitted: true,
      identity: '{"vhost":"/","stream":"orders","from":"{\\"timestamp\\": \\"2026-09-23T00:00:00.000Z\\"}","limit":50}',
    });
    // 255 UTF-8 bytes is a name; 256 bytes in 128 characters, which the form's character count admits, is not.
    const twoByte = "é";
    expect(admit(READ({ stream: `${twoByte.repeat(127)}a` })).admitted).toBe(true);
    expect(admitDeclaredRequest(form, READ({ stream: twoByte.repeat(128) }))).toBeNull();
    expect(admit(READ({ stream: twoByte.repeat(128) }))).toEqual({ admitted: false, refusal: "names" });
    expect(declaredSentence(READ({ vhost: twoByte.repeat(128) }))).toBe(
      RABBITMQ_AGENT_SENTENCES.request(
        '"vhost" and "stream" are required strings of 1 to 255 bytes, without NUL, and not . or ..',
      ),
    );
  });

  test("the repair identity folds a numeric and a digit-string offset into one read", () => {
    expect(identity(READ({ from: { offset: 5 } }))).toBe(identity(READ({ from: { offset: "5" } })));
    // An absent start is "last", and a default limit written out is the read that leaves it out.
    expect(identity(READ({}))).toBe(identity(READ({ from: "last" })));
    expect(identity(READ({ limit: RABBITMQ_READ_DEFAULT_ROWS }))).toBe(identity(READ({})));
    expect(identity('{"limit": 50, "stream": "orders", "vhost": "/"}')).toBe(identity(READ({})));
    // Two reads are two.
    expect(identity(READ({ from: { offset: 6 } }))).not.toBe(identity(READ({ from: { offset: 5 } })));
    expect(identity(READ({ limit: 49 }))).not.toBe(identity(READ({})));
    expect(identity(READ({ stream: "audit" }))).not.toBe(identity(READ({})));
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
    // The legacy admission refused past the bound as agent-too-large and every other refusal with the code request.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty).toEqual({
      code: legacy.admission.empty.code,
      sentence: legacy.admission.empty.message,
    });
    const refusals = [
      form.refusals.notAnObject,
      form.refusals.repeatedKey,
      form.refusals.unknownKey,
      ...form.common.flatMap((check) => [check.absent, check.rule.refusal]),
    ];
    for (const refusal of refusals) if (refusal !== null) expect(refusal.code).toBe("request");
    for (const refusal of [...refusals, form.refusals.empty, readerRefusals.failed, ...readerRefusals.answered]) {
      if (refusal !== null) expect(refusal.sentence).toEndWith(` ${admission.agentRead} Nothing was sent.`);
    }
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
    expect(admitted).toBeGreaterThan(150);
  });

  test("a refused request's sentence is the legacy sentence, but the two that quoted a key and a request two rules refuse", () => {
    const changed: { readonly request: string; readonly legacy: string; readonly declared: string | null }[] = [];
    corpus.forEach((request, index) => {
      if ((admission.verdicts[index] as readonly unknown[])[0] === 1) return;
      const declared = declaredSentence(request);
      const legacyText = legacyMessage(index);
      if (declared !== legacyText) changed.push({ request, legacy: legacyText, declared });
    });
    const keyQuoting = (row: (typeof changed)[number]) => row.legacy.startsWith("@");
    // A1: the legacy sentences quoted the key; the declared ones name no part of the request.
    const a1 = changed.filter(keyQuoting);
    expect(a1.length).toBeGreaterThan(0);
    for (const row of a1) {
      const rule = row.legacy.slice(1, row.legacy.indexOf(" "));
      expect(row.declared).toBe(
        rule === "repeated-key" ? form.refusals.repeatedKey.sentence : form.refusals.unknownKey.sentence,
      );
    }
    // A4: the form checks the limit before the reader reads the start and a name's bytes, so a request that breaks a
    // reader rule and the limit's answers the limit's sentence, where the legacy parser answered the earlier rule's.
    const limitSentence = form.common.find(({ key }) => key === "limit")?.rule.refusal.sentence;
    const a4 = changed.filter((row) => !keyQuoting(row));
    for (const row of a4) {
      expect(row.declared).toBe(limitSentence as string);
      const reading = readRabbitMQAgentRequest(row.request);
      expect(reading.admitted).toBe(false);
      expect(reading.admitted ? null : reading.refusal).not.toBe("limit");
    }
    expect(a4.map((row) => row.request)).toEqual(
      expect.arrayContaining([
        READ({ from: "everything", limit: 0 }),
        JSON.stringify({ vhost: "/", stream: "é".repeat(128), limit: 501 }),
      ]),
    );
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    for (const request of corpus) {
      const reading = readRabbitMQAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).not.toContain(readerRefusals.failed.code);
    // A declared sentence quotes no part of the request (answer changes A1 and A2): it is the same for every request.
    for (const refusal of readerRefusals.answered) {
      expect(refusal.sentence).not.toMatch(/names "[^"]*" more than once|Unknown key "/);
    }
    // The integer rule is the reader's own limit, and its default the read's.
    const limit = form.common.find(({ key }) => key === "limit")?.rule;
    expect(limit).toMatchObject({ kind: "integer", minimum: 1, maximum: RABBITMQ_READ_MAX_ROWS });
    expect(limit?.kind === "integer" ? limit.default : null).toBe(RABBITMQ_READ_DEFAULT_ROWS);
  });
});

describe("the language's words", () => {
  test("the language's words are the legacy pack's words, filled as legacy filled them", () => {
    expect(data.name).toBe("rabbitread");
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
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.description, legacy.mcp.description)).toBe(legacy.mcp.description.text);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.readPast!, { shown: String(legacy.mcp.readPast.shown) })).toBe(legacy.mcp.readPast.text);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // The legacy members the declared vocabulary has no slot for are the ones Studio's declared composer fixes for every
    // declared language (src/lib/agent/languages/declared-client.ts and declared-mcp.ts): equal, so no answer change.
    expect(legacy.fixed).toEqual({
      argument: "statement",
      adviceKeys: [],
      investigationTools: ["run_read_query", "compose_report"],
      operations: "OPERATIONS_VARIANT",
      takesDatabase: false,
      strictInput: true,
      paging: "none",
      fence: "language-admission",
      wordsReached: legacy.copy.reached,
    });
  });

  test("names exactly what the agent reads: each message's offset and body size, never a value", () => {
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    const body = filled(text.posture.body, values);
    expect(filled(text.posture.qualifier, values)).toBe(
      `metadata only, ${budget.maxResultRows} rows and ${budget.statementTimeoutMs / 1000} s per read, over a client that cannot take a message`,
    );
    expect(body).toContain(
      "answers each message's offset and body size, never its body, headers, properties or routing key",
    );
    expect(body).toContain("refuses a classic or quorum queue before any frame");
    expect(body).not.toMatch(/payload|headers are shown|message cells/);
  });
});

describe("statementLanguage", () => {
  const sentence = text.writtenIn;
  const examples = [
    '{"vhost": "/", "stream": "orders", "from": "last", "limit": 50}',
    '{"vhost": "/", "stream": "orders", "from": {"offset": "120"}, "limit": 10}',
  ];

  test("names the four keys, the required ones and both defaults", () => {
    expect(sentence).toStartWith("the JSON read request this editor executes - one object");
    for (const key of ['"vhost"', '"stream"', '"from"', '"limit"']) expect(sentence).toContain(key);
    expect(sentence).toContain('"vhost" and "stream" are required; "from" defaults to "last" and "limit" to 50');
    expect(sentence).toContain("<1 to 500>");
    expect(sentence).toContain("with no other key");
  });

  test("says a request reads streams only, never a queue or an exchange", () => {
    expect(sentence).toContain("a request reads a stream's messages only");
    expect(sentence).toContain("the queue and exchange names in the inventory are not readable");
  });

  test("says how an inventory name splits into the vhost and stream keys", () => {
    // The inventory joins the path with a dot, so the stream st-orders in "/" reaches the model as "/.st-orders"; two
    // plan runs copied that name into "stream" whole or as ".st-orders" when no sentence said where it splits.
    expect(sentence).toContain(
      'an inventory entry is named by its virtual host, a dot and its own name, and a plan run reads only the virtual host "/", so the entry "/.orders" is the stream "orders", written {"vhost": "/", "stream": "orders"}; "stream" never carries the "/." prefix or any part of it',
    );
  });

  test("lists every start form, months against minutes", () => {
    for (const start of ['"first"', '"last"', '"next"', '{"offset": <n>}', '{"timestamp": "<ISO-8601 with a zone>"}'])
      expect(sentence).toContain(start);
    expect(sentence).toContain('{"age": "<n><unit>"} with unit Y, M (months), D, h, m (minutes) or s');
  });

  test("says what the timestamp column is and what a time start uses", () => {
    expect(sentence).toContain(
      "the timestamp column is the message's timestamp property, set by the publisher (or by the broker's timestamp interceptor), in seconds",
    );
    expect(sentence).toContain(
      "A timestamp or age start uses the time the broker stored the messages; the timestamp column is the publisher's own property, which can be empty or differ",
    );
  });

  test("carries both examples, each one JSON object with the four keys at most", () => {
    for (const example of examples) {
      expect(sentence).toContain(example);
      const parsed = JSON.parse(example) as Record<string, unknown>;
      expect(Object.keys(parsed).every((key) => ["vhost", "stream", "from", "limit"].includes(key))).toBe(true);
      // Each example is a read the language admits.
      expect(admit(example).admitted).toBe(true);
    }
  });
});
