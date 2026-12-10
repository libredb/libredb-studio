/**
 * qdrantapi as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitQdrantapiStatement` with the legacy
 * reader, on the branch's base tree) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts,
 * plus the form's own steps (past the bound, blank): each admitted request with its legacy repair fingerprint text,
 * each refused one with its legacy code. tests/fixtures/legacy-language.json holds the legacy pack's texts (the
 * client, server, MCP and adapter facets of Studio's qdrantapi language and the provider's statement language label),
 * rendered for the fixed values it names. Both were written by the lane's generators from Studio's tree, never typed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
import { readQdrantAgentRequest } from "../../src/language";
import { readQdrantAgentStatement } from "../../src/metadata-request";
import { parseQdrantRequest } from "../../src/request";
import { QDRANT_CONSOLE, QDRANT_ROUTES, refusedRouteSentence } from "../../src/routes";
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
  const reader = record.functions?.qdrant?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The repair identity Studio hashes for a request: `qdrantapi:` and the reader's identity, or the refusal. */
function identity(request: string): string {
  const reading = admit(request);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** "a, b and c", as the legacy generator joined a list. */
function listText(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The `METHOD /path` pairs of the sentence's route list, read back out of the sentence. */
function pairsOf(sentence: string): string[] {
  const list = /naming one of (.*), with every brace-enclosed segment/.exec(sentence)?.[1] ?? "";
  return list.split(/, | and (?=(?:GET|POST) )/);
}

interface FixtureRoute {
  readonly method: string;
  readonly path: string;
  readonly op: string;
}
const FIXTURE = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "routes", "qdrant-v1.json"), "utf8"),
) as { readonly routes: readonly FixtureRoute[] };

/** The example request the sentence gives: the documentation's own query, with names that fit the seeded `docs`. */
const EXAMPLE =
  'POST /collections/docs/points/query {"query": [0.1, 0.2], "using": "text", "filter": {"must": [{"key": "category", "match": {"value": "alpha"}}]}, "limit": 5}';

/** One request line of each refused class, in the clause's order. */
const REFUSED_EXAMPLES: readonly (readonly [string, string, string])[] = [
  ["point and payload writes", "PUT", "/collections/docs/points"],
  ["vector and index changes", "PUT", "/collections/docs/index"],
  ["collection and alias changes", "PUT", "/collections/docs"],
  ["snapshot create, download, upload and recover", "POST", "/collections/docs/snapshots"],
  ["shard, peer and cluster changes", "POST", "/collections/docs/cluster"],
  ["search/matrix", "POST", "/collections/docs/points/search/matrix/pairs"],
  ["/telemetry", "GET", "/telemetry"],
  ["/metrics", "GET", "/metrics"],
];

describe("the confirmation gate's reading", () => {
  test("the gate reads the console's route classes: every route is a read, so no class asks", () => {
    // Under the console-route reader Studio reads the class of the one route a statement matches, with the console's
    // own grammar over the console data; operations lists the classes other than read that ask, and there is none.
    expect(data.name).toBe("qdrantapi");
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "console-route",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: QDRANT_CONSOLE.maxTextBytes,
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
    expect(record.functions?.qdrant?.[form.reader]).toBe(readQdrantAgentRequest);
    expect(admit("POST /collections/plain/points/count?consistency=majority")).toEqual({
      admitted: true,
      identity: '["count_points",{"collection_name":"plain"},[["consistency","majority"]],"{\\"exact\\":true}"]',
    });
    expect(admit("GET /collections/plain/snapshots")).toEqual({ admitted: false, refusal: "metadata-only" });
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
    // The form's bound keeps the legacy code and sentence. A blank request is refused by the form under the code and
    // the sentence the reader declares for blank text, where the legacy admission answered `request`, so one code names
    // one sentence whichever step refuses it.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(legacy.admission.empty.code).toBe("request");
    expect(form.refusals.empty).toEqual(form.readerRefusals?.answered.find(({ code }) => code === "empty") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
    expect(admit(`GET /collections ${"/".repeat(form.maxCharacters)}`)).toEqual({
      admitted: false,
      refusal: "agent-too-large",
    });
    expect(admit("GET /")).toEqual({ admitted: true, identity: '["root",{},[],null]' });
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
    expect(admitted).toBeGreaterThan(80);
    const one = identity("POST /collections/plain/points/count");
    expect(identity('# a count\nPOST /collections/plain/points/count {"exact": true}')).toBe(one);
    expect(identity("POST   /collections/plain/points/count {}")).toBe(one);
    expect(identity('POST /collections/plain/points/count {"exact": false}')).not.toBe(one);
    expect(identity("GET /collections/plain")).not.toBe(identity("GET /collections/docs"));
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
      const reading = readQdrantAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).toEqual(RULE_EXAMPLES.map(([code]) => code));
  });

  test("each rule the reader reads by answers its own code, and the record keeps the rule's own sentence", () => {
    for (const [code, request] of RULE_EXAMPLES) {
      expect([code, readQdrantAgentRequest(request)]).toEqual([code, { admitted: false, refusal: code }]);
      // Through Studio's admission: a request the form admits reaches the reader and answers the same code.
      if (request.length <= form.maxCharacters && request.trim() !== "") {
        expect([code, admit(request)]).toEqual([code, { admitted: false, refusal: code }]);
      }
    }
    // The record reads the same request with the same reader and refuses it with the rule's own sentence, which names
    // the part of the request it refuses.
    expect(readQdrantAgentStatement('POST /collections/plain/points/count {"Qx7": 1}')).toMatchObject({
      code: "unknown-key",
      message: 'The body takes no key "Qx7": Qdrant reads shard_key, filter, exact there and nothing else.',
    });
  });

  test("a value of the wrong type for an integer key is the value-type rule, and a number that is no integer within its bounds the integer rule", () => {
    const scroll = (limit: string) => `POST /collections/docs/points/scroll {"limit": ${limit}}`;
    expect(admit(scroll('"5"'))).toEqual({ admitted: false, refusal: "value-type" });
    expect(admit(scroll("true"))).toEqual({ admitted: false, refusal: "value-type" });
    expect(admit(scroll("[5]"))).toEqual({ admitted: false, refusal: "value-type" });
    expect(admit(scroll("0"))).toEqual({ admitted: false, refusal: "integer" });
    expect(admit(scroll("1.5"))).toEqual({ admitted: false, refusal: "integer" });
    expect(admit(scroll("1001"))).toEqual({ admitted: false, refusal: "integer" });
  });

  test("a declared sentence quotes no part of the request and ends as the legacy refusals of agent mode did", () => {
    const reads = legacy.reads;
    const sentence = (code: string): string =>
      form.readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence ?? "";
    // The legacy metadata-only sentence opened with the request's method and route template; the declared one opens
    // with the request, and keeps every other word.
    expect(sentence("metadata-only")).toBe(
      `The request is not one of agent mode's reads: it answers stored payloads or vectors, or what no metadata projection reads. ${reads} Nothing was sent.`,
    );
    // The legacy count sentences named the key or the kind of value they refused; the declared one names both rules.
    expect(sentence("count-shape")).toBe(
      'An agent\'s count counts a whole collection, so it takes "exact" only; "exact" takes true or false, and any other key counts by stored values. Nothing was sent.',
    );
    // A rule's sentence is the rule, then what agent mode reads.
    expect(sentence("inference")).toBe(
      `Studio sends no inference input except a text for the local BM25 model, qdrant/bm25 or bm25 in lower case, with no options, aimed at a sparse vector, and no key options at any depth. ${reads} Nothing was sent.`,
    );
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
      for (const part of ["plain", "Qx7", "1001", "10001", "9500", "telemetry"]) {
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
      "The capture failed.\nSo nothing about this database has been established for you: not one collection name. Read what you need with run_read_query, starting with GET /collections.",
    );
    // The data has no planning rules: plan mode is told the words the statements are written in alone.
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("a request without advice of its own, or one that is refused, gets the generic sentence", () => {
    // The data states one row-cap advice, the legacy generic sentence; the legacy advice of the collection list, one
    // collection and the alias list has no form in the data (answer change).
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.generic);
    expect(legacy.advice.rowCap.generic).toBe(
      "Ask for at most 200 rows: read one collection instead of the whole list, and run it again.",
    );
    expect(legacy.advice.rowCap.collections).not.toBe(legacy.advice.rowCap.generic);
    expect(filled(text.advice.shape)).toContain("a valid Qdrant request");
  });

  test("describes the reads it takes, the refusals, what an answer carries, the key and its engine", () => {
    const description = filled(mcp.text.description, { engines: "Qdrant", limits: "Limits" });
    expect(description.startsWith("Run one read-only Qdrant metadata read")).toBe(true);
    expect(description).toContain("Runs on Qdrant; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a stored payload or vector");
    expect(description).toContain("an empty alias update and an empty point delete");
  });

  test("Qdrant's read-past text offers raising max_rows only where max_rows made the cut, and names one row as 1 row", () => {
    // The legacy words for each cut and count, byte for byte: readPast in src/lib/agent/languages/qdrantapi/mcp.ts at
    // 3752206fa chose raise max_rows (at most 500) for a cut by rows alone, and row in the singular for one row.
    const byCut = mcp.text.readPastByCut;
    if (byCut === undefined) throw new Error("The language data states no read-past text by cut.");
    expect(mcp.text).not.toHaveProperty("readPast");
    const shown = String(legacy.mcp.readPast.shown);
    expect(filled(byCut.maxRows.many, { shown })).toBe(legacy.mcp.readPast.maxRows);
    expect(filled(byCut.resultBytes.many, { shown })).toBe(legacy.mcp.readPast.resultBytes);
    expect(filled(byCut.maxRows.one)).toBe(legacy.mcp.readPast.oneRowMaxRows);
    expect(filled(byCut.resultBytes.one)).toBe(legacy.mcp.readPast.oneRow);
    // A cut by bytes never offers max_rows, which cannot help there.
    expect(legacy.mcp.readPast.resultBytes).not.toContain("max_rows");
    expect(legacy.mcp.readPast.oneRow).not.toContain("max_rows");
  });

  test("says how to read fewer fields and what one row over the cap means in Qdrant's words, as the legacy facet said it", () => {
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused request never reached is the copy's, as the legacy facet's words said.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
  });

  test("the Qdrant arm holds tables, so inspect_schema lists them", () => {
    expect(mcp.holdsNoTables).toBe(false);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
  });
});

describe("statementLanguage", () => {
  test("the generated sentence is the design's, word for word", () => {
    expect(writtenIn).toBe(legacy.writtenIn);
  });

  test("the route list read back out equals the table's read routes, in table order", () => {
    const reads = QDRANT_ROUTES.filter((route) => route.class === "read").map(
      (route) => `${route.method} ${QDRANT_CONSOLE.pathPrefix}${route.template}`,
    );
    expect(pairsOf(writtenIn)).toEqual(reads);
    expect(pairsOf(writtenIn)).toHaveLength(17);
  });

  test("the pairs are the 17 operations of the pinned OpenAPI's v1 fixture", () => {
    expect([...pairsOf(writtenIn)].sort()).toEqual(
      FIXTURE.routes.map((route) => `${route.method} ${route.path}`).sort(),
    );
  });

  test("the example is accepted by the real parser as a query", () => {
    expect(writtenIn).toContain(`for example ${EXAMPLE}.`);
    expect(parseQdrantRequest(EXAMPLE).route.op).toBe("query_points");
  });

  test("GET routes take no body and POST routes take one, as the sentence says", () => {
    expect(writtenIn).toContain("GET routes take no body; POST routes take one JSON object");
    for (const route of QDRANT_ROUTES) {
      expect(route.method === "GET" ? route.body === "none" : route.body !== "none").toBe(true);
    }
  });

  test.each(["/healthz", "/readyz", "/livez", "/telemetry", "/metrics"])("%s is never offered as a request", (path) => {
    expect(pairsOf(writtenIn).some((pair) => pair.endsWith(` ${path}`))).toBe(false);
  });

  test("the refusal clause names the refused classes, in order", () => {
    expect(writtenIn).toEndWith(` Not requests: ${listText(REFUSED_EXAMPLES.map(([label]) => label))}.`);
  });

  test.each(REFUSED_EXAMPLES)("%s: %s %s is a route the console refuses by what it is", (_label, method, path) => {
    expect(refusedRouteSentence(method, path)).toContain("which this console does not run");
  });
});
