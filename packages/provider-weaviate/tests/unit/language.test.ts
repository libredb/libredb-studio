/**
 * weaviateapi as data: the manifest's `statementLanguageData`, its text request form and the package's reader at the
 * function table, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitWeaviateapiStatement` with the legacy
 * reader, on the branch's base tree) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts,
 * plus the form's own steps (past the bound, blank): each admitted request with its legacy repair fingerprint text,
 * each refused one with its legacy code. tests/fixtures/legacy-language.json holds the legacy pack's texts (the
 * client, server, MCP and adapter facets of Studio's weaviateapi language and the provider's statement language label),
 * rendered for the fixed values it names. Both were written by the lane's generators from Studio's tree, never typed.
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
import { readWeaviateAgentRequest } from "../../src/language";
import { readWeaviateAgentStatement } from "../../src/metadata-request";
import { refusedRouteSentence, WEAVIATE_CONSOLE, WEAVIATE_ROUTES } from "../../src/routes";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";
import { plan } from "../helpers/request-fixtures";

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

/** What an agent request meets: the form's steps, then the package's reader through the entry's function table. */
function admit(request: string): RequestReading {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.weaviate?.[form.reader] as (request: string) => RequestReading;
  return reader(request);
}

/** The repair identity Studio hashes for a request: `weaviateapi:` and the reader's identity, or the refusal. */
function identity(request: string): string {
  const reading = admit(request);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** The sentence's list of the routes it names, as the legacy generator joined them. */
function listText(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The classes of requests the console refuses, in the words and the order of the sentence's refusal clause. */
const REFUSED_CLASSES: readonly string[] = [
  "object, schema, tenant and alias writes",
  "batch",
  "backups",
  "users and roles",
  "near-text and the other searches that send text or media to a model",
  "generative search and rerank",
  "hybrid with an alpha other than 0",
  "GraphQL written by hand",
];

/** The example request the sentence gives, with names that fit the seeded `Article`. */
const EXAMPLE =
  'POST /v1/search/Article/bm25 {"query": "vector search", "where": {"path": ["category"], "operator": "Equal", "valueText": "alpha"}, "limit": 5, "returnMetadata": ["score"]}';

const ID = "00000000-0000-4000-8000-000000000001";
/** A where filter nesting `levels` levels of Not around one condition. */
const nested = (levels: number): string => {
  let filter = '{"operator": "Equal", "path": ["body"], "valueText": "x"}';
  for (let level = 1; level < levels; level += 1) filter = `{"operator": "Not", "operands": [${filter}]}`;
  return filter;
};

/**
 * One request for each code the reader answers, in the order of the declared refusals: the grammar's rules, phase 0's
 * rules, then agent mode's two. A request past the form's bound or blank never reaches the reader through Studio, but
 * the reader still answers its rule, so the grammar's bounds and blank text are declared too. `Qx7` marks a part of
 * a request a sentence could quote.
 */
const RULE_EXAMPLES: readonly (readonly [string, string])[] = [
  ["empty", ""],
  ["too-large", `GET /v1/meta ${"x".repeat(1_048_577)}`],
  ["too-deep", `POST /v1/aggregate/Note {"tenant": ${"[".repeat(40)}${"]".repeat(40)}}`],
  ["too-many-nodes", `POST /v1/aggregate/Note {"tenant": [${Array.from({ length: 4_100 }, () => "{}").join(", ")}]}`],
  ["too-many-numbers", `POST /v1/aggregate/Note {"tenant": [${Array.from({ length: 262_145 }, () => "0").join(",")}]}`],
  ["too-many-scalars", `POST /v1/aggregate/Note {"tenant": [${Array.from({ length: 32_769 }, () => '""').join(",")}]}`],
  ["no-request", "// Qx7"],
  ["second-request", "GET /v1/meta\nGET /v1/schema"],
  ["comment-position", "GET /v1/meta\n# Qx7"],
  ["unknown-method", "DELETE /v1/schema/Note"],
  ["unknown-route", "GET /v1/batch"],
  ["absolute-url", "GET http://127.0.0.1:8080/v1/meta"],
  ["header-line", "GET /v1/meta\nAccept: text/plain"],
  ["fragment", "GET /v1/meta#Qx7"],
  ["query-key", "GET /v1/schema/Note?Qx7=1"],
  ["query-value", "GET /v1/nodes?output=Qx7"],
  ["path-template", "GET /v1/schema/{collection}"],
  ["path-param", "GET /v1/schema/"],
  ["body-not-allowed", "GET /v1/meta {}"],
  ["body-required", "POST /v1/search/Note/bm25"],
  ["malformed-json", 'POST /v1/aggregate/Note {"tenant": }'],
  ["unterminated-string", 'POST /v1/aggregate/Note {"tenant": "Qx7'],
  ["ellipsis", 'POST /v1/aggregate/Note {"tenant": ...}'],
  ["trailing-comma", 'POST /v1/aggregate/Note {"tenant": "Qx7",}'],
  ["duplicate-key", 'POST /v1/aggregate/Note {"tenant": "a", "tenant": "b"}'],
  ["prototype-key", 'POST /v1/aggregate/Note {"__proto__": 1}'],
  ["refused-key", 'POST /v1/aggregate/Note {"over": 1}'],
  ["unknown-key", 'POST /v1/aggregate/Note {"Qx7": 1}'],
  ["missing-key", "POST /v1/search/Note/bm25 {}"],
  ["value-type", 'POST /v1/aggregate/Note {"tenant": 1}'],
  ["integer", 'POST /v1/search/Note/bm25 {"query": "x", "limit": 0}'],
  ["word", 'POST /v1/aggregate/Note {"returnMetrics": ["Qx7"]}'],
  ["collection-name", "GET /v1/schema/Qx7-x"],
  ["tenant-name", 'POST /v1/aggregate/Note {"tenant": "Qx7 x"}'],
  ["property-name", 'POST /v1/aggregate/Note {"groupBy": "9Qx7"}'],
  ["object-id", "GET /v1/objects/Note/Qx7"],
  ["property-list", 'POST /v1/search/Note/bm25 {"query": "x", "returnProperties": []}'],
  ["filter-depth", `POST /v1/aggregate/Note {"where": ${nested(9)}}`],
  [
    "filter-size",
    `POST /v1/aggregate/Note {"where": {"operator": "ContainsAny", "path": ["tags"], "valueTextArray": [${Array.from({ length: 10_001 }, () => '"a"').join(",")}]}}`,
  ],
  ["filter-logical", 'POST /v1/aggregate/Note {"where": {"operator": "And", "operands": []}}'],
  ["filter-condition", 'POST /v1/aggregate/Note {"where": {"operator": "Equal", "path": [], "valueText": "Qx7"}}'],
  [
    "geo-range",
    `POST /v1/aggregate/Note {"where": {"operator": "WithinGeoRange", "path": ["place"], "valueGeoRange": {"geoCoordinates": {"latitude": 91, "longitude": 0}, "distance": {"max": 1}}}}`,
  ],
  ["row-bound", 'POST /v1/search/Note/bm25 {"query": "x", "limit": 1000, "offset": 1}'],
  ["empty-query", 'POST /v1/search/Note/bm25 {"query": " "}'],
  ["hybrid-alpha", 'POST /v1/search/Note/hybrid {"query": "x", "alpha": 0.5}'],
  ["vector-name", 'POST /v1/search/Note/near-vector {"vector": [0.1], "targetVector": "9Qx7"}'],
  ["certainty", 'POST /v1/search/Note/near-vector {"vector": [0.1], "certainty": 2}'],
  ["query-vector", 'POST /v1/search/Note/near-vector {"vector": [[0.1]]}'],
  ["aggregate-limit", 'POST /v1/aggregate/Note {"limit": 2}'],
  ["objects-class", "GET /v1/objects"],
  ["objects-paging", `GET /v1/objects?class=Note&after=${ID}&offset=1`],
  ["metadata-only", "GET /v1/objects?class=Note"],
  ["aggregate-shape", 'POST /v1/aggregate/Note {"groupBy": "body"}'],
];

/** The codes of the grammar's and phase 0's rules, each of which the legacy admission answered as `request`. */
const RULE_CODES: ReadonlySet<string> = new Set(
  RULE_EXAMPLES.map(([code]) => code).filter((code) => code !== "metadata-only" && code !== "aggregate-shape"),
);

describe("the confirmation gate's reading", () => {
  test("the gate reads the console's route classes: every route is a read, so no class asks", () => {
    // Under the console-route reader Studio reads the class of the one route a statement matches, with the console's
    // own grammar over the console data; operations lists the classes other than read that ask, and there is none.
    expect(data.name).toBe("weaviateapi");
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [],
      reader: "console-route",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: WEAVIATE_CONSOLE.maxTextBytes,
    });
    expect(engine?.editor.language.consoleData?.dialect.maxTextBytes).toBe(data.confirmation.maxTextBytes as number);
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
    expect(record.functions?.weaviate?.[form.reader]).toBe(readWeaviateAgentRequest);
    expect(admit("GET /v1/nodes/Note?output=verbose")).toEqual({
      admitted: true,
      identity: '["collection_nodes",{"collection":"Note"},[["output","verbose"]],null]',
    });
    expect(admit("GET /v1/objects?class=Note")).toEqual({ admitted: false, refusal: "metadata-only" });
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
    expect(admit(`GET /v1/meta ${"/".repeat(form.maxCharacters)}`)).toEqual({
      admitted: false,
      refusal: "agent-too-large",
    });
    expect(admit("GET /v1/meta")).toEqual({ admitted: true, identity: '["meta",{},[],null]' });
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
    const one = identity("GET /v1/nodes?output=verbose");
    expect(identity("// shard rows\nGET /v1/nodes?output=verbose")).toBe(one);
    expect(identity("GET   /v1/nodes?output=verbose")).toBe(one);
    expect(identity("GET /v1/nodes?output=minimal")).not.toBe(one);
    expect(identity("GET /v1/schema/Note")).not.toBe(identity("GET /v1/schema/Doc"));
    expect(identity('POST /v1/aggregate/Note {"tenant": "a"}')).not.toBe(
      identity('POST /v1/aggregate/Note {"tenant": "b"}'),
    );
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
      const reading = readWeaviateAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared).toEqual(RULE_EXAMPLES.map(([code]) => code));
  });

  test("each rule the reader reads by answers its own code, and the record keeps the rule's own sentence", () => {
    for (const [code, request] of RULE_EXAMPLES) {
      expect([code, readWeaviateAgentRequest(request)]).toEqual([code, { admitted: false, refusal: code }]);
      // Through Studio's admission: a request the form admits reaches the reader and answers the same code.
      if (request.length <= form.maxCharacters && request.trim() !== "") {
        expect([code, admit(request)]).toEqual([code, { admitted: false, refusal: code }]);
      }
      // The record reads the same request with the same reader and refuses it with the rule's own sentence, which
      // names the part of the request it refuses.
      const reading = readWeaviateAgentStatement(request);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.code).toBe(code as never);
    }
    expect(readWeaviateAgentStatement('POST /v1/aggregate/Note {"Qx7": 1}')).toMatchObject({
      message:
        'The body takes no key "Qx7": Weaviate reads where, tenant, groupBy, limit, returnMetrics there and nothing else.',
    });
  });

  test("a value of the wrong type for an integer key is the value-type rule, and a number that is no integer within its bounds the integer rule", () => {
    const search = (limit: string) => `POST /v1/search/Note/bm25 {"query": "x", "limit": ${limit}}`;
    expect(admit(search('"5"'))).toEqual({ admitted: false, refusal: "value-type" });
    expect(admit(search("true"))).toEqual({ admitted: false, refusal: "value-type" });
    expect(admit(search("[5]"))).toEqual({ admitted: false, refusal: "value-type" });
    expect(admit(search("0"))).toEqual({ admitted: false, refusal: "integer" });
    expect(admit(search("1.5"))).toEqual({ admitted: false, refusal: "integer" });
    expect(admit(search("1001"))).toEqual({ admitted: false, refusal: "integer" });
  });

  test("a declared sentence quotes no part of the request and ends as the legacy refusals of agent mode did", () => {
    const reads = legacy.reads;
    const sentence = (code: string): string =>
      form.readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence ?? "";
    // The legacy metadata-only sentence opened with the request's method and route template; the declared one opens
    // with the request, and keeps every other word.
    expect(sentence("metadata-only")).toBe(
      `The request answers stored objects, their properties or their vectors, which agent mode does not read. ${reads} Nothing was sent.`,
    );
    // The legacy aggregate sentence named the key it refused; the declared one names every other key.
    expect(sentence("aggregate-shape")).toBe(
      'An agent\'s aggregate counts a whole collection or tenant, so it takes "tenant" and "returnMetrics" only; any other key counts by stored values. Nothing was sent.',
    );
    // A rule's sentence is the rule, then what agent mode reads.
    expect(sentence("hybrid-alpha")).toBe(
      `alpha must be 0 in this console: any other value makes Weaviate embed the query text with the collection's vectorizer, which sends it to a model provider. Write "alpha": 0 for a keyword-only hybrid search. ${reads} Nothing was sent.`,
    );
    for (const code of RULE_CODES) expect([code, sentence(code)]).toEqual([code, expect.stringMatching(/\S/)]);
    for (const code of RULE_CODES) expect(sentence(code)).toEndWith(` ${reads} Nothing was sent.`);
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The request could not be read. ${reads} Nothing was sent.`,
    });
    // No sentence carries a name, a key or a value of the requests that are refused by its code.
    for (const refusal of form.readerRefusals.answered) {
      for (const part of ["Note", "Qx7", '"tenant" is given', "1001", "10001", "0.5"]) {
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
      "The capture failed.\nSo nothing about this database has been established for you: not one collection name. Read what you need with run_read_query, starting with GET /v1/schema.",
    );
    // The data has no planning rules: plan mode is told the words the statements are written in alone.
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("a request without advice of its own, or one that is refused, gets the generic sentence", () => {
    // The data states one row-cap advice, the legacy generic sentence; the legacy advice of the schema, tenant and
    // node lists has no form in the data (answer change).
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.generic);
    expect(legacy.advice.rowCap.generic).toBe(
      "Ask for at most 200 rows: read one collection, tenant or node instead of the whole list, and run it again.",
    );
    expect(filled(text.advice.shape)).toContain("a valid Weaviate request");
  });

  test("the agent's statement tool and the MCP tool describe a verbose node read alike, as the collections on each node", () => {
    const verbose = "?output=verbose for the collections on each node";
    for (const description of [
      filled(text.investigation.toolDescription),
      filled(mcp.text.description, { engines: "Weaviate", limits: "Limits" }),
    ]) {
      expect(description).toContain(verbose);
      expect(description).not.toMatch(/shard rows|shard and object counts/);
    }
  });

  test("describes the reads it takes, the refusals, what an answer carries, the key and its engine", () => {
    const description = filled(mcp.text.description, { engines: "Weaviate", limits: "Limits" });
    expect(description.startsWith("Run one read-only Weaviate metadata read")).toBe(true);
    expect(description).toContain("Runs on Weaviate; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a stored object, property or vector");
    expect(description).toContain("viewer");
    expect(description).toContain("more than 1000 tenants");
  });

  test("says how to narrow a cut result in Weaviate's words, never with a stage, a clause or an offset", () => {
    const readPast = filled(mcp.text.readPast!, { shown: String(legacy.mcp.readPast.shown) });
    expect(readPast).toBe(legacy.mcp.readPast.text);
    expect(readPast).toBe(
      "read past the 7 rows returned, read one collection, tenant or alias at a time, since a Weaviate read is never paged.",
    );
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    for (const words of [readPast, filled(mcp.text.fewerFields), filled(mcp.text.rowOverCap)]) {
      expect(words).not.toContain("$skip");
      expect(words).not.toContain("LIMIT");
    }
    // What a refused request never reached is the copy's, as the legacy facet's words said.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
  });

  test("the Weaviate arm holds tables, so inspect_schema lists them", () => {
    expect(mcp.holdsNoTables).toBe(false);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
  });
});

describe("the words its statements are written in", () => {
  test("the generated sentence, word for word", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
  });

  test("names the 17 routes of the table, in table order", () => {
    const routes = WEAVIATE_ROUTES.map((route) => `${route.method} ${WEAVIATE_CONSOLE.pathPrefix}${route.template}`);
    expect(routes).toHaveLength(17);
    expect(text.writtenIn).toContain(
      `then a line METHOD /path naming one of ${listText(routes)}, with every brace-enclosed segment replaced`,
    );
  });

  test("the example is accepted by phase 0 as a bm25 search", () => {
    expect(text.writtenIn).toContain(`for example ${EXAMPLE}.`);
    expect(plan(EXAMPLE).route.op).toBe("search_bm25");
  });

  test.each([
    ["DELETE", "/v1/objects/Article/9e6866af-ef70-5a5a-9b61-1ae7a41bad0d"],
    ["POST", "/v1/batch/objects"],
    ["POST", "/v1/backups/filesystem"],
    ["GET", "/v1/users/own-info"],
    ["POST", "/v1/search/Article/near-text"],
    ["POST", "/v1/graphql"],
  ])("%s %s, a class the sentence names, is refused by what it is", (method, path) => {
    expect(refusedRouteSentence(method, path)).toContain("which this console does not run");
  });

  test("the refusal clause holds eight classes", () => {
    expect(REFUSED_CLASSES).toHaveLength(8);
    expect(text.writtenIn).toEndWith(` Not requests: ${listText(REFUSED_CLASSES)}.`);
  });
});
