/**
 * The structural closed table of Firestore's agent path: the agent modules reach the server only through
 * `FirestoreAgentClient`, whose members are three kinds of metadata request, and every request an agent-mode handle
 * sends, on any surface and for any statement, is one of the closed agent table's full requests: a collection id
 * listing, a whole-collection count with `upTo` and nothing narrowing it, or a batchGet of one document whose mask names
 * no field. The connect probe is the database resource, which reads no document.
 *
 * Both directions are proven: the real sources pass, and a planted call, import or request fails by name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { FIRESTORE_AGENT_CLIENT_MEMBERS } from "../../src/agent-client";
import { isProbe, PROVIDER_DOCS, type SentWireRequest } from "../helpers/firestore-provider";

/** The package's src directory, as a POSIX path on every platform (Windows reports `import.meta.dir` with "\\"). */
const DIR = posix.join(import.meta.dir.replaceAll("\\", "/"), "..", "..", "src");
const AGENT_MODULES = ["agent-metadata-read.ts", "agent-surface.ts", "agent-statement.ts"] as const;

/** What the agent modules may import from the agent client module: its type, its call and Studio's own wording. */
const CLIENT_IMPORTS: ReadonlySet<string> = new Set([
  "FirestoreAgentClient",
  "FirestoreAgentCall",
  "isStudioWorded",
  "studioWorded",
]);

/** Each import of `./agent-client` or `./transport` an agent module names, and every `client.<member>(` call. */
function findings(file: string, source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']\.\/agent-client["']/g)) {
    for (const name of match[1].split(",").map((part) => part.replace(/^\s*type\s+/, "").trim())) {
      if (name !== "" && !CLIENT_IMPORTS.has(name)) found.push(`${file} imports ${name} from the agent client module`);
    }
  }
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']\.\/transport["']/g)) {
    for (const name of match[1].split(",").map((part) => part.replace(/^\s*type\s+/, "").trim())) {
      if (name !== "" && name !== "FIRESTORE_TRANSPORT_SENTENCES")
        found.push(`${file} imports ${name} from the transport module`);
    }
  }
  for (const match of source.matchAll(/\bclient\.(\w+)\s*\(/g)) {
    if (!(FIRESTORE_AGENT_CLIENT_MEMBERS as readonly string[]).includes(match[1]))
      found.push(`${file} calls client.${match[1]}, which the agent client does not hold`);
  }
  for (const name of [
    "buildRequest",
    "createFirestoreClient",
    "executeStatement",
    "scanFirestoreLevel",
    "readFirestoreSource",
    "describeFirestoreObject",
  ]) {
    if (new RegExp(`\\b${name}\\b`).test(source)) found.push(`${file} names ${name}`);
  }
  return found;
}

const DOCUMENTS = "/v1/projects/demo-studio/databases/%28default%29/documents";

/**
 * The closed agent table as full requests, each anchored at both ends: the path, the query (none) and the whole body.
 * A parent document's path is any run of percent-encoded segments; a document name in a batchGet is this database's.
 */
const SEGMENT = "[A-Za-z0-9._~%-]+";
function inTheTable(request: SentWireRequest): boolean {
  if (isProbe(request)) return [...request.query.keys()].length === 0 && request.body === undefined;
  if (request.method !== "POST" || [...request.query.keys()].length > 0) return false;
  const body = JSON.stringify(request.body);
  const parent = `^${DOCUMENTS}(?:/${SEGMENT}/${SEGMENT})*`;
  if (new RegExp(`${parent}:listCollectionIds$`).test(request.path))
    return /^\{"pageSize":\d+(?:,"pageToken":"[^"]+")?\}$/.test(body);
  if (new RegExp(`${parent}:runAggregationQuery$`).test(request.path))
    return /^\{"structuredAggregationQuery":\{"structuredQuery":\{"from":\[\{"collectionId":"[^"]+"(?:,"allDescendants":true)?\}\]\},"aggregations":\[\{"alias":"count","count":\{"upTo":"\d+"\}\}\]\}\}$/.test(
      body,
    );
  if (request.path === `${DOCUMENTS}:batchGet`)
    return new RegExp(
      `^\\{"documents":\\["${PROVIDER_DOCS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^"]+"\\],"mask":\\{"fieldPaths":\\[\\]\\}\\}$`,
    ).test(body);
  return false;
}

const outsideTheTable = (requests: readonly SentWireRequest[]) => requests.filter((request) => !inTheTable(request));

describe("the agent modules' reach", () => {
  test.each(AGENT_MODULES)("%s reaches the server only through the agent client's members", (file) => {
    expect(findings(file, readFileSync(posix.join(DIR, file), "utf8"))).toEqual([]);
  });

  test.each([
    [
      'import { createFirestoreAgentClient } from "./agent-client";',
      "agent-surface.ts imports createFirestoreAgentClient from the agent client module",
    ],
    [
      'import type { FirestoreClient } from "./transport";',
      "agent-surface.ts imports FirestoreClient from the transport module",
    ],
    [
      "await client.send(request, options);",
      "agent-surface.ts calls client.send, which the agent client does not hold",
    ],
    ['import { buildRequest } from "./requests";', "agent-surface.ts names buildRequest"],
    ['import { executeStatement } from "./console/execute";', "agent-surface.ts names executeStatement"],
  ])("a planted %p fails by name", (planted, finding) => {
    expect(findings("agent-surface.ts", planted)).toContain(finding);
  });
});

describe("every request an agent-mode handle sends", () => {
  test("a request outside the table is seen", () => {
    const post = (path: string, body: unknown): SentWireRequest => ({
      lane: "api",
      method: "POST",
      path,
      query: new URLSearchParams(),
      body,
      authorization: undefined,
    });
    expect(
      outsideTheTable([
        post(`${DOCUMENTS}:runQuery`, { structuredQuery: { from: [{ collectionId: "users" }] } }),
        post(`${DOCUMENTS}:batchGet`, { documents: [`${PROVIDER_DOCS}/users/alice`] }),
        post(`${DOCUMENTS}:batchGet`, { documents: [`${PROVIDER_DOCS}/users/alice`], mask: { fieldPaths: ["m"] } }),
        post(`${DOCUMENTS}:runAggregationQuery`, {
          structuredAggregationQuery: {
            structuredQuery: { from: [{ collectionId: "users" }], where: { fieldFilter: {} } },
            aggregations: [{ alias: "count", count: { upTo: "2" } }],
          },
        }),
        post(`${DOCUMENTS}:runAggregationQuery`, {
          structuredAggregationQuery: {
            structuredQuery: { from: [{ collectionId: "users" }] },
            aggregations: [{ alias: "count", sum: { field: { fieldPath: "m" } } }],
          },
        }),
        post(`${DOCUMENTS}:runAggregationQuery`, {
          structuredAggregationQuery: {
            structuredQuery: { from: [{ collectionId: "users" }] },
            aggregations: [{ alias: "count", count: {} }],
          },
        }),
        post(`${DOCUMENTS}:commit`, { writes: [] }),
        { ...post(`${DOCUMENTS}/users/alice`, undefined), method: "GET" },
        { ...post(`${DOCUMENTS}/users`, undefined), method: "GET" },
      ]),
    ).toHaveLength(9);
  });
});
