/**
 * milvusrpc as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitMilvusrpcStatement` with the legacy
 * reader, on the branch's base tree b37f39b0e) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted request with its
 * legacy repair fingerprint text, each refused one with its legacy code. tests/fixtures/legacy-language.json holds the
 * legacy pack's texts (the client, server, MCP and adapter facets of Studio's milvusrpc language and the provider's
 * statement language label), rendered for the fixed values it names. Both were written by the lane's generators from
 * Studio's tree, never typed.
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
import record from "../../src/index";
import { readMilvusAgentRequest } from "../../src/language";
import { readMilvusAgentStatement } from "../../src/metadata-request";
import { milvusPhase0, parseMilvusRequest } from "../../src/request";
import { MILVUS_CONSOLE, MILVUS_ROUTES } from "../../src/routes";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";
import { AGENT_CODES, RULE_CODES, RULE_EXAMPLES } from "../helpers/rule-examples";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null || agent.mcp === undefined) throw new Error("The language data states no agent leg or no MCP tool.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;
const mcp = agent.mcp;
const writtenIn = text.writtenIn ?? "";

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
  const reader = record.functions?.milvus?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The repair identity Studio hashes for a request: `milvusrpc:` and the reader's identity, or the refusal. */
function identity(request: string): string {
  const reading = admit(request);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** The sentence plan mode is told, exactly, as the legacy labels test held it. */
const GOLDEN =
  'A Milvus request, one per run: optional comment lines starting with #, then a line POST /v2/vectordb/<route> (POST <route> also works) naming one of databases/list, databases/describe, collections/list, collections/describe, collections/get_stats, collections/get_load_state, partitions/list, indexes/list, indexes/describe, aliases/list, aliases/describe, entities/query, entities/get, entities/search and entities/hybrid_search, then one JSON object with that route\'s Milvus REST v2 body keys, for example POST /v2/vectordb/entities/query {"collectionName": "docs", "filter": "year > 2020", "outputFields": ["title"], "limit": 10} or POST /v2/vectordb/entities/search {"collectionName": "docs", "annsField": "embedding", "data": [[0.1, 0.2]], "limit": 5}. Count rows with "outputFields": ["count(*)"] and no limit or offset. Filters are Milvus boolean expressions in the filter string. Query, get, count and search need a loaded collection. Not requests: writes, load, release, flush, compaction, users and roles, resource groups, snapshots and server-side functions.';

/** The two requests the sentence gives as examples, a filtered query and a search. */
const EXAMPLES: readonly string[] = [
  'POST /v2/vectordb/entities/query {"collectionName": "docs", "filter": "year > 2020", "outputFields": ["title"], "limit": 10}',
  'POST /v2/vectordb/entities/search {"collectionName": "docs", "annsField": "embedding", "data": [[0.1, 0.2]], "limit": 5}',
];

describe("the confirmation gate's reading", () => {
  test("the gate reads the console's route classes: every route is a read, so no class asks", () => {
    // Under the console-route reader Studio reads the class of the one route a statement matches, with the console's
    // own grammar over the console data; operations lists the classes other than read that ask, and there is none.
    expect(data.name).toBe("milvusrpc");
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "console-route",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: MILVUS_CONSOLE.maxTextBytes,
    });
    expect(engine?.editor.language.consoleData?.dialect.maxTextBytes).toBe(data.confirmation.maxTextBytes as number);
  });

  test("no v1 operation asks for a confirmation", () => {
    // The classes that ask are the route classes the language data names, and every route of the console data is a
    // read, so no route of the table asks.
    expect(data.confirmation.operations).toEqual([]);
    const classes = new Set(engine?.editor.language.consoleData?.routes.map((route) => route.class));
    expect([...classes]).toEqual(["read"]);
  });
});

describe("the request form and its reader", () => {
  test("a request line is read by the package's reader", () => {
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.milvus?.[form.reader]).toBe(readMilvusAgentRequest);
    expect(admit("POST /v2/vectordb/collections/list")).toEqual({
      admitted: true,
      identity: '[["db","default"],["gatedKeys",[]],["op","collections/list"]]',
    });
    expect(admit('POST /v2/vectordb/entities/get\n{"collectionName": "docs", "id": 1}')).toEqual({
      admitted: false,
      refusal: "metadata-only",
    });
  });

  test("the admission is the provider's reader, plus a length the agent's contract names", () => {
    // Every request is admitted or refused as the legacy admission did, by the legacy code, except that a request the
    // legacy admission refused as `request`, a grammar or phase 0 rule, is refused by the code of that rule.
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const legacyCode = (code: string): string => (RULE_CODES.has(code) ? "request" : code);
    const differing = corpus.flatMap((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      const same = reading.admitted ? verdict[0] === 1 : verdict[0] === 0 && verdict[1] === legacyCode(reading.refusal);
      return same ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The form's own steps: past the bound keeps the legacy code and sentence; blank text answers the code and the
    // sentence the reader declares for blank text, where the legacy admission answered `request`, so one code names
    // one sentence whichever step refuses it.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(legacy.admission.empty.code).toBe("request");
    expect(form.refusals.empty).toEqual(form.readerRefusals?.answered.find(({ code }) => code === "empty") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
    const long = `POST /v2/vectordb/collections/list\n{"dbName": "${"a".repeat(form.maxCharacters)}"}`;
    expect(admit(long)).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(admit('POST /v2/vectordb/collections/load\n{"collectionName": "docs"}')).toEqual({
      admitted: false,
      refusal: "unknown-route",
    });
  });

  test("the fingerprint is the request as the reader reads it, so one read written three ways is one identity", () => {
    let admitted = 0;
    corpus.forEach((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(identity(request)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(40);
    const describe_ = (body: string) => `POST /v2/vectordb/collections/describe\n${body}`;
    const one = identity(describe_('{"collectionName": "docs"}'));
    expect(identity(`# a describe\n${describe_('{"collectionName": "docs"}')}`)).toBe(one);
    expect(identity('POST collections/describe\n{"collectionName": "docs"}')).toBe(one);
    expect(identity(describe_('{"dbName": "default", "collectionName": "docs"}'))).toBe(one);
    expect(identity(describe_('{"collectionName": "other"}'))).not.toBe(one);
    expect(identity("POST /v2/vectordb/collections/list")).not.toBe(identity("POST /v2/vectordb/databases/list"));
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    const answered = new Set<string>();
    // The corpus through the form's steps, then each rule's request straight to the reader, past the form's bound
    // and blank included.
    const read = [
      ...corpus.filter((request) => admitDeclaredRequest(form, request) === null),
      ...RULE_EXAMPLES.map(([, request]) => request),
    ];
    for (const request of read) {
      const reading = readMilvusAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).toEqual(RULE_EXAMPLES.map(([code]) => code));
  });

  test("each rule the reader reads by answers its own code, and the record keeps the rule's own sentence", () => {
    for (const [code, request] of RULE_EXAMPLES) {
      expect([code, readMilvusAgentRequest(request)]).toEqual([code, { admitted: false, refusal: code }]);
      // Through Studio's admission: a request the form admits reaches the reader and answers the same code.
      if (request.length <= form.maxCharacters && request.trim() !== "") {
        expect([code, admit(request)]).toEqual([code, { admitted: false, refusal: code }]);
      }
    }
    // The record reads the same request with the same reader and refuses it with the rule's own sentence, which names
    // the part of the request it refuses.
    expect(
      readMilvusAgentStatement('POST /v2/vectordb/collections/describe {"collectionName": "docs", "Mx7": 1}'),
    ).toMatchObject({ code: "unknown-key", message: expect.stringContaining('"Mx7"') });
  });

  test("a declared sentence quotes no part of the request and ends as the legacy refusals of agent mode did", () => {
    const { reads } = legacy;
    const sentence = (code: string): string =>
      form.readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence ?? "";
    // The legacy metadata-only sentence opened with the request's route; the declared one opens with the request, and
    // keeps every other word.
    expect(legacy.metadataOnly.text).toStartWith(`POST /v2/vectordb/${legacy.metadataOnly.route} is not one`);
    expect(sentence("metadata-only")).toBe(
      `The request is not one of agent mode's reads: it answers stored field values or vectors, or runs a function on the server. ${reads} Nothing was sent.`,
    );
    // The alias list's sentence names no part of a request, so it is the legacy one.
    expect(sentence("scope")).toBe(legacy.aliasList);
    for (const code of RULE_CODES) expect([code, sentence(code)]).toEqual([code, expect.stringMatching(/\S/)]);
    for (const code of RULE_CODES) expect(sentence(code)).toEndWith(` ${reads} Nothing was sent.`);
    expect([...AGENT_CODES].every((code) => sentence(code) !== "")).toBe(true);
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The request could not be read. ${reads} Nothing was sent.`,
    });
    // No sentence carries a name, a key or a value of the requests that are refused by its code.
    for (const refusal of form.readerRefusals.answered) {
      for (const part of ["docs", "Mx7", "10000", "telemetry", "collections/load", "partitionName"]) {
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
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.description, legacy.mcp.description)).toBe(legacy.mcp.description.text);
  });

  test("an ungrounded run is sent to a read it holds, and plan mode is told none of the reader's rules", () => {
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(legacy.grounding.ungrounded.text).toBe(
      "The capture failed.\nSo nothing about this database has been established for you: not one collection name. Read what you need with run_read_query, starting with POST /v2/vectordb/collections/list.",
    );
    // The data has no planning rules: plan mode is told the words the statements are written in alone.
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("a request without advice of its own, or one that is refused, gets the generic sentence", () => {
    // The data states one row-cap advice, the legacy generic sentence; the legacy advice of the database list, the
    // collection list, one collection, the partition list and the alias list has no form in the data (answer change).
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.generic);
    expect(legacy.advice.rowCap.generic).toBe(
      "Ask for at most 200 rows: read one collection instead of the whole list, and run it again.",
    );
    for (const key of legacy.copy.adviceKeys) {
      expect([key, legacy.advice.rowCap[key as keyof typeof legacy.advice.rowCap]]).not.toEqual([
        key,
        legacy.advice.rowCap.generic,
      ]);
    }
    // A budget of one row: the legacy sentence said "row", and the data's one fill says "rows" (answer change).
    expect(legacy.advice.rowCap.genericOne).toBe(
      "Ask for at most 1 row: read one collection instead of the whole list, and run it again.",
    );
    expect(filled(text.advice.rowCap, { allowed: "1" })).toBe(
      "Ask for at most 1 rows: read one collection instead of the whole list, and run it again.",
    );
    expect(filled(text.advice.shape)).toContain("a valid Milvus request");
  });

  test("describes the reads, what is never read, the data scope, the proof and its engine", () => {
    const description = filled(mcp.text.description, { engines: "Milvus", limits: "Limits" });
    expect(description.startsWith("Run one read-only Milvus metadata read")).toBe(true);
    expect(description).toContain("Runs on Milvus; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    for (const route of ["databases/list", "collections/list", "collections/describe", "aliases/describe"]) {
      expect(description).toContain(route);
    }
    expect(description).toContain("never a stored field value or vector");
    expect(description).toContain("only of the collections collections/list lists the connection's user");
    expect(description).toContain("before every read the server must prove the user read-only");
  });

  test("Milvus's read-past text names one row as 1 row", () => {
    // The legacy words for each count, byte for byte: readPast in src/lib/agent/languages/milvusrpc/mcp.ts at
    // 242a431e9 wrote row in the singular for one row returned, whichever cap cut the result.
    const byCount = mcp.text.readPastByCount;
    if (byCount === undefined) throw new Error("The language data states no read-past text by count.");
    expect(mcp.text).not.toHaveProperty("readPast");
    expect(filled(byCount.many, { shown: String(legacy.mcp.readPast.shown) })).toBe(legacy.mcp.readPast.rows);
    expect(filled(byCount.one)).toBe(legacy.mcp.readPast.oneRow);
  });

  test("says how to read fewer fields and what one row over the cap means in Milvus's words, as the legacy facet said it", () => {
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused request never reached is the copy's, as the legacy facet's words said.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
  });

  test("the Milvus arm holds tables, so inspect_schema lists them", () => {
    expect(mcp.holdsNoTables).toBe(false);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
  });
});

describe("statementLanguage", () => {
  test("reads the golden sentence whole", () => {
    expect(writtenIn).toBe(GOLDEN);
    expect(writtenIn).toBe(legacy.writtenIn);
  });

  test("the routes parsed back out of the sentence equal the table's read routes, in its order", () => {
    const listed = writtenIn.slice(
      writtenIn.indexOf("naming one of ") + "naming one of ".length,
      writtenIn.indexOf(", then one JSON"),
    );
    const parsed = listed.split(/, | and /);
    const reads = MILVUS_ROUTES.filter((route) => route.class === "read").map((route) => route.template);
    expect(parsed).toEqual(reads);
    expect(parsed).toHaveLength(15);
  });

  test.each(EXAMPLES.map((example) => [example]))("the example %s is accepted by the real parser", (example) => {
    expect(writtenIn).toContain(example);
    const request = parseMilvusRequest(example);
    expect(request.route.class).toBe("read");
    expect(() => milvusPhase0(request, { database: "default" })).not.toThrow();
  });
});
