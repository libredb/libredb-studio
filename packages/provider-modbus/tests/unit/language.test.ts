/**
 * modbusread as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitModbusreadStatement` with the legacy
 * reader, on the lane's base tree 8997d948a) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (a parseable request past the bound, blank texts) and a
 * repeated key: each admitted request with its legacy repair fingerprint text, each refused one with its legacy code.
 * tests/fixtures/legacy-language.json holds the legacy pack's texts (the client, server and adapter facets of Studio's
 * modbusread language and the provider's statement language label), rendered for the fixed values it names. Both were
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
import { MODBUS_AGENT_DEVICE_GAP_MS } from "../../src/agent-pacing";
import { MODBUS_AGENT_RUN_REQUESTS } from "../../src/agent-read";
import { MODBUS_AGENT_READS, readModbusAgentStatement } from "../../src/agent-statement";
import {
  MAX_BITS_PER_READ,
  MAX_IDENTIFICATION_ROUNDS,
  MAX_REGISTERS_PER_READ,
  UNIT_ID_MAX,
  UNIT_ID_MIN,
} from "../../src/constants";
import record from "../../src/index";
import { readModbusAgentRequest } from "../../src/language";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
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

/** What an agent request meets: the form's steps, then the package's reader through the entry's function table. */
function admit(request: string): RequestReading {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.modbus?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The repair identity Studio hashes for a request: `modbusread:` and the reader's identity, or the refusal. */
function identity(request: string): string {
  const reading = admit(request);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

const range = (extra: string) => `{"unit": 1, "table": "holding_register", "address": 0, "count": 2${extra}}`;

/**
 * One request for each code the reader answers, in the order of the declared refusals, and whether the declared
 * sentence is the parser's own for it, byte for byte: true where the parser's sentence quotes nothing of the request,
 * false where it quoted a part of it, which the declared sentence leaves out. `Qx7` and `7123` mark a part of a
 * request a sentence could quote.
 */
const RULE_EXAMPLES: readonly (readonly [string, string, boolean])[] = [
  ["not-json", "{Qx7", false],
  ["not-object", '"Qx7"', false],
  ["no-shape", "{}", true],
  ["several-shapes", '{"read": ["Qx7"], "identify": "basic"}', false],
  ["unknown-points-key", '{"read": ["a"], "Qx7": 1}', false],
  ["unknown-range-key", range(', "Qx7": 1'), false],
  ["unknown-identify-key", '{"identify": "basic", "Qx7": 1}', false],
  ["read-not-list", '{"read": "Qx7"}', false],
  ["read-empty", '{"read": []}', true],
  ["name-not-text", '{"read": [7123]}', false],
  ["name-empty", '{"read": [""]}', true],
  ["name-twice", '{"read": ["Qx7", "Qx7"]}', false],
  ["range-needs-unit", '{"table": "coil", "address": 0, "count": 1}', true],
  ["range-needs-table", '{"unit": 1, "address": 0, "count": 1}', true],
  ["range-needs-address", '{"unit": 1, "table": "coil", "count": 1}', true],
  ["range-needs-count", '{"unit": 1, "table": "coil", "address": 0}', true],
  ["unknown-table", '{"unit": 1, "table": "Qx7", "address": 0, "count": 1}', false],
  ["unit-not-whole", '{"unit": "Qx7", "table": "coil", "address": 0, "count": 1}', false],
  ["address-not-whole", '{"unit": 1, "table": "coil", "address": "Qx7", "count": 1}', false],
  ["count-not-whole", '{"unit": 1, "table": "coil", "address": 0, "count": "Qx7"}', false],
  ["unit-range", '{"unit": 0, "table": "coil", "address": 0, "count": 1}', true],
  ["address-range", '{"unit": 1, "table": "coil", "address": 65536, "count": 1}', true],
  ["quantity-range-bits", '{"unit": 1, "table": "coil", "address": 0, "count": 0}', true],
  ["quantity-range-registers", '{"unit": 1, "table": "holding_register", "address": 0, "count": 126}', true],
  ["table-end", '{"unit": 1, "table": "holding_register", "address": 65530, "count": 10}', false],
  ["type-on-coil", '{"unit": 1, "table": "coil", "address": 0, "count": 1, "type": "uint16"}', true],
  [
    "type-on-discrete-input",
    '{"unit": 1, "table": "discrete_input", "address": 0, "count": 1, "type": "uint16"}',
    true,
  ],
  ["type-not-text", range(', "type": 7123'), false],
  ["unknown-type", range(', "type": "Qx7"'), false],
  [
    "count-splits-value",
    '{"unit": 1, "table": "holding_register", "address": 0, "count": 3, "type": "float32"}',
    false,
  ],
  ["word-order-needs-type", range(', "wordOrder": "low_first"'), true],
  ["byte-order-needs-type", range(', "byteOrder": "low_first"'), true],
  ["unknown-word-order", range(', "type": "uint32", "wordOrder": "Qx7"'), false],
  ["unknown-byte-order", range(', "type": "uint32", "byteOrder": "Qx7"'), false],
  ["unknown-level", '{"identify": "Qx7"}', false],
];

/** The declared sentence of `code`. */
const sentence = (code: string): string =>
  form.readerRefusals?.answered.find((refusal) => refusal.code === code)?.sentence ?? "";

describe("the request form and its reader", () => {
  test("a request is read by the package's reader", () => {
    expect(data.name).toBe("modbusread");
    expect(form.kind).toBe("text");
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.modbus?.[form.reader]).toBe(readModbusAgentRequest);
    expect(admit('{"read": ["volts", "amps"]}')).toEqual({
      admitted: true,
      identity: '{"kind":"points","names":["volts","amps"]}',
    });
    expect(admit('{"unit": 0, "table": "coil", "address": 0, "count": 1}')).toEqual({
      admitted: false,
      refusal: "unit-range",
    });
  });

  test("every request is admitted or refused as the legacy admission did", () => {
    // A request the legacy admission refused as `request`, a parser rule, is refused by the code of that rule.
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const declared = new Set(form.readerRefusals?.answered.map(({ code }) => code));
    const legacyCode = (code: string): string => (declared.has(code) ? "request" : code);
    const differing = corpus.flatMap((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      const same = reading.admitted ? verdict[0] === 1 : verdict[0] === 0 && verdict[1] === legacyCode(reading.refusal);
      return same ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // Every legacy refusal but the length's ended with the list of reads and "Nothing was sent.".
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
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(identity(request)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(60);
  });

  test("a repeated key is admitted and read as its last value, as the console's parser reads it", () => {
    // A json-object form would refuse a repeated key at its own step, which the legacy admission never did, so the form
    // is text and every verdict is the parser's.
    expect(admit('{"read":["a"],"read":["b"]}')).toEqual({
      admitted: true,
      identity: '{"kind":"points","names":["b"]}',
    });
  });

  test("the fingerprint is the read the reader sends, so one request written two ways is one identity", () => {
    const one = identity('{"unit": 1, "table": "holding_register", "address": 0, "count": 10}');
    expect(identity('{"count":10,"address":0,"table":"holding_register","unit":1}')).toBe(one);
    expect(identity('{"unit": 1, "table": "holding_register", "address": 1, "count": 10}')).not.toBe(one);
    expect(identity('{"unit": 1, "table": "input_register", "address": 0, "count": 10}')).not.toBe(one);
  });

  test("the fingerprint is total: a refused request is identified by its raw text, so it is refused again", () => {
    // The reader answers no identity for a refused request, so Studio's declared fingerprint hashes its raw text; the
    // same text is refused the same way again.
    const raw = '{"unit": 1, "table": "holding_register", "address": 0, "count": 1, "function": 6}';
    expect(admit(raw)).toEqual({ admitted: false, refusal: "unknown-range-key" });
    expect(admit(raw)).toEqual(admit(raw));
    expect(admit(`${raw} `)).toEqual(admit(raw));
  });

  test("is the provider's reader, plus a length the agent's contract names", () => {
    // With no connection in hand a point name is read for its shape; the record reads it against the map.
    expect(admit('{"read": ["any point"]}').admitted).toBe(true);
    expect(sentence("unit-range")).toContain(MODBUS_AGENT_READS);
    const long = `{"read": [${Array.from({ length: 600 }, (_unused, n) => `"p${n}"`).join(", ")}]}`;
    expect(long.length).toBeGreaterThan(form.maxCharacters);
    expect(admit(long)).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    // A blank request is refused by the form under the not-JSON code and sentence the reader declares, where the
    // legacy admission answered `request` with the JSON engine's own message, so one code names one sentence
    // whichever step refuses it.
    expect(legacy.admission.empty.code).toBe("request");
    expect(form.refusals.empty).toEqual({ code: "not-json", sentence: sentence("not-json") });
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "not-json" });
    expect(readModbusAgentRequest(" \n")).toEqual({ admitted: false, refusal: "not-json" });
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals?.answered.map((refusal) => refusal.code) ?? [];
    const answered = new Set<string>();
    const read = [
      ...corpus.filter((request) => admitDeclaredRequest(form, request) === null),
      ...RULE_EXAMPLES.map(([, request]) => request),
    ];
    for (const request of read) {
      const reading = readModbusAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).toEqual(RULE_EXAMPLES.map(([code]) => code));
    // The failed refusal's code is the legacy one, which no answered refusal repeats.
    expect(form.readerRefusals?.failed).toEqual({
      code: "request",
      sentence: `The request could not be read. ${MODBUS_AGENT_READS} Nothing was sent.`,
    });
  });

  test("each rule's sentence is the parser's, less any part of the request it quoted", () => {
    for (const [code, request, verbatim] of RULE_EXAMPLES) {
      expect([code, readModbusAgentRequest(request)]).toEqual([code, { admitted: false, refusal: code }]);
      // The record reads the same request with the same reader and refuses it with the rule's own sentence.
      const reading = readModbusAgentStatement(request);
      if (reading.ok) throw new Error(`admitted: ${request}`);
      expect([code, reading.rule]).toEqual([code, code]);
      if (verbatim) expect([code, sentence(code)]).toEqual([code, reading.message]);
      else expect([code, sentence(code) === reading.message]).toEqual([code, false]);
      expect([code, sentence(code)]).toEqual([code, expect.stringMatching(/\S/)]);
      expect(sentence(code)).toEndWith(`. ${MODBUS_AGENT_READS} Nothing was sent.`);
      for (const part of ["Qx7", "7123", "65530"]) {
        expect([code, sentence(code).split(MODBUS_AGENT_READS)[0]?.includes(part)]).toEqual([code, false]);
      }
    }
    // The type and the count a split value names are the request's; the list of types a decode takes is not.
    expect(sentence("count-splits-value")).not.toMatch(/float32|occupies 2|count of 3/);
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
    // What Studio's declared composer fixes for a declared language is what the legacy pack stated.
    expect(legacy.copy.argument).toBe("statement");
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(legacy.composer).toEqual({
      tools: ["run_read_query", "compose_report"],
      narrowedExtras: [],
      canAutoExecute: false,
      requires: [],
      verifier: "agent-investigation.1",
      planEstimateOperation: null,
      evidenceEvents: {},
      shortfallSentences: {},
      readingRefusalHeadlines: {},
      requirements: {},
      relations: false,
      shortfallNotices: {},
      readOperation: "modbusread.query.read",
    });
    expect(text.investigation).toEqual(legacy.investigation as never);
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    expect(filled(text.posture.qualifier, values)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, values)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, values)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover, values)).toBe(legacy.posture.handover);
    expect(text.posture.plan).toEqual(legacy.posture.plan as never);
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(agent.mcp).toBeUndefined();
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: null,
    });
  });

  test("the row-cap advice names a smaller read, never a cut", () => {
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(legacy.advice.rowCap.text).toBe(
      'Ask for at most 2 rows: a points read answers one row per point it names, a block one row per coil, input or register (one per decoded value with "type"), and identification one row per object, so name fewer points, read a shorter block, or ask for a lower identification level.',
    );
    expect(filled(text.advice.shape)).toContain("a valid console request");
  });

  test("the tool description names the three shapes, the five requests and the provider's own bounds", () => {
    // Each bound is written as text in the data, so each is held to the constant the package keeps it by.
    const description = filled(text.investigation.toolDescription);
    expect(description).toContain('{"read": ["name", ...]}');
    expect(description).toContain('{"identify": "basic"}');
    expect(description).toContain(
      "Only Read Coils, Read Discrete Inputs, Read Holding Registers, Read Input Registers and Read Device Identification are sent",
    );
    expect(description).toContain(`with a ${MODBUS_AGENT_DEVICE_GAP_MS} ms gap after each`);
    expect(description).toContain(`at most ${MODBUS_AGENT_RUN_REQUESTS} requests to Modbus devices`);
    expect(description).toContain(`identification up to ${MAX_IDENTIFICATION_ROUNDS}`);
    expect(description).toContain(`unit ${UNIT_ID_MIN} to ${UNIT_ID_MAX}`);
    expect(description).toContain(`at most ${MAX_REGISTERS_PER_READ} registers or ${MAX_BITS_PER_READ} bits`);
    expect(MODBUS_AGENT_READS).toContain(`unit ${UNIT_ID_MIN} to ${UNIT_ID_MAX}`);
    expect(MODBUS_AGENT_READS).toContain(`at most ${MAX_REGISTERS_PER_READ} registers or ${MAX_BITS_PER_READ} bits`);
    expect(text.writtenIn).toContain(`at most ${MAX_REGISTERS_PER_READ} registers or ${MAX_BITS_PER_READ} bits`);
  });

  test("the rule, the grounding advice and the ungrounded note say the inventory is the map, never the device", () => {
    const rule = filled(text.investigation.toolRule);
    const fromTheMap =
      "Modbus has no discovery: the inventory lists the points the connection's register map names, read from the map and never from the device, and a connection with no map lists none, which says nothing about what the device holds.";
    expect(rule).toContain(fromTheMap);
    expect(rule).toContain(`with a ${MODBUS_AGENT_DEVICE_GAP_MS} ms gap after each`);
    expect(rule).toContain(`at most ${MODBUS_AGENT_RUN_REQUESTS} requests to Modbus devices`);
    expect(filled(text.grounding.omissionAdvice)).toStartWith(
      "Points are listed by name from the connection's register map, never with a value.",
    );
    expect(filled(text.grounding.omissionAdvice)).toContain(fromTheMap);
    expect(`The capture failed.\n${filled(text.grounding.ungrounded, { noun: "point" })}`).toBe(
      `The capture failed.\nSo nothing about this device has been established for you: not one point name. ${fromTheMap} Read what you need with run_read_query, starting with {"identify": "basic"}.`,
    );
    // The data has no planning rules: plan mode is told the words the statements are written in alone.
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("the rule says a points read names the point without the unit the inventory lists it under", () => {
    // The inventory names a point by its path, unit first: a browser pass on 2026-10-31 captured `1.banner` for the
    // map's point `banner`, and a model told to name a point exactly as the inventory names it sent
    // {"read": ["1.banner"]}, which the reader refuses because the map has no point of that name.
    const rule = filled(text.investigation.toolRule);
    expect(rule).not.toContain("Name a point exactly as the inventory names it");
    expect(rule).toContain(
      'The inventory lists each point after its unit and a dot, such as 1.tank_level for the point tank_level of unit 1, and a points read names the point alone, {"read": ["tank_level"]};',
    );
    expect(admit('{"read": ["tank_level"]}').admitted).toBe(true);
  });

  test("names exactly what the agent sends and reads, and never a write", () => {
    const values = { rows: "200", seconds: "30" };
    expect(filled(text.posture.qualifier, values)).toBe(
      "200 rows and 30 s per read, one read at a time per device, over a client that sends only Read Coils, Read Discrete Inputs, Read Holding Registers, Read Input Registers and Read Device Identification",
    );
    const body = filled(text.posture.body, values);
    expect(body).toContain(
      "each one of the console's JSON read requests: points the connection's register map names, one block of one table, or the device identification objects",
    );
    expect(body).toContain("so it cannot write. Nothing reaches your editor.");
    expect(body).not.toMatch(/metadata only|withheld|four read function codes/);
  });

  test("states the pacing and the run's bound in the provider's own figures", () => {
    const body = filled(text.posture.body, { rows: "200", seconds: "30" });
    expect(MODBUS_AGENT_DEVICE_GAP_MS).toBe(1000);
    expect(body).toContain(
      "Agent reads of one device never overlap, across every run on this server, and Studio waits one second after each before the next one dials",
    );
    expect(body).toContain(`one run sends at most ${MODBUS_AGENT_RUN_REQUESTS} requests to Modbus devices`);
  });

  test("plan mode is told the console's JSON request, never a write", () => {
    expect(text.writtenIn).toBe(legacyCapabilities.labels.statementLanguage);
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toStartWith(
      "one Modbus read request this editor runs, a JSON object written as the console writes it",
    );
    expect(text.writtenIn).toContain("there is no write, no function code and no 40001-style register number");
  });

  test("on Modbus it names the dial that opening the connection makes, and says no request is sent", () => {
    // Modbus's grounding is the connection's register map, which sends the device nothing, but opening the connection
    // dials it, so "nothing else reaches the database" is not true there. The data's plan arm names the dial for what
    // it is; the tone and the headline are Studio's.
    expect(text.posture.plan).toEqual({
      qualifier: "the register map grounds it; opening the connection dials the device, and no request is sent to it",
      title: "Plan mode drafts, and never runs what it drafted",
      body: "Plan mode never sends the request it wrote. It is grounded on the connection's register map, which is read without a request to the device, and it is where the inventory in Run details came from. Opening the connection to read it dials the device's port and closes the connection again, and no Modbus request is sent to the device.",
    });
  });
});
