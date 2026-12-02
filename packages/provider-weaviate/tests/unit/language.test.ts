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
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { readWeaviateAgentRequest } from "../../src/language";
import { refusedRouteSentence, WEAVIATE_CONSOLE, WEAVIATE_ROUTES } from "../../src/routes";
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";
import { plan } from "../helpers/request-fixtures";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null || agent.mcp === null) throw new Error("The language data states no agent leg or no MCP tool.");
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

describe("the confirmation gate's reading", () => {
  test("the gate reads the console's route classes: every route is a read, so no class asks", () => {
    // Under the console-route reader Studio reads the class of the one route a statement matches, with the console's
    // own grammar over the console data; operations lists the classes other than read that ask, and there is none.
    expect(data.name).toBe("weaviateapi");
    expect(data.confirmation).toEqual({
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
    // Every request is admitted or refused as the legacy admission did, by the legacy code.
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((request, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(request);
      const same = reading.admitted ? verdict[0] === 1 : verdict[0] === 0 && verdict[1] === reading.refusal;
      return same ? [] : [{ request, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The form's own steps keep the legacy codes and sentences: past the bound, and blank.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty).toEqual({
      code: legacy.admission.empty.code,
      sentence: legacy.admission.empty.message,
    });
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
    for (const request of corpus) {
      if (admitDeclaredRequest(form, request) !== null) continue;
      const reading = readWeaviateAgentRequest(request);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    expect(declared.sort()).toEqual(["aggregate-shape", "metadata-only", "request"]);
  });

  test("a declared sentence quotes no part of the request and ends as the legacy refusals of agent mode did", () => {
    const reads = legacy.reads;
    const [request, metadataOnly, aggregateShape] = ["request", "metadata-only", "aggregate-shape"].map(
      (code) => form.readerRefusals.answered.find((refusal) => refusal.code === code)?.sentence ?? "",
    );
    // The legacy metadata-only sentence opened with the request's method and route template; the declared one opens
    // with the request, and keeps every other word.
    expect(metadataOnly).toBe(
      `The request answers stored objects, their properties or their vectors, which agent mode does not read. ${reads} Nothing was sent.`,
    );
    // The legacy aggregate sentence named the key it refused; the declared one names every other key.
    expect(aggregateShape).toBe(
      'An agent\'s aggregate counts a whole collection or tenant, so it takes "tenant" and "returnMetrics" only; any other key counts by stored values. Nothing was sent.',
    );
    // The legacy request refusal was the console's own sentence for the rule; the declared one says which rules
    // refuse and what agent mode reads.
    expect(request).toEndWith(` ${reads} Nothing was sent.`);
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The request could not be read. ${reads} Nothing was sent.`,
    });
    for (const refusal of form.readerRefusals.answered) {
      expect(refusal.sentence).not.toContain("Note");
      expect(refusal.sentence).not.toContain("groupBy");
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
    const readPast = filled(mcp.text.readPast, { shown: String(legacy.mcp.readPast.shown) });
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
