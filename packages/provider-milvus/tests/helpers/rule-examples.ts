/**
 * One request for each code the agent's reader answers a refusal by, in the order the manifest declares them: the
 * console grammar's rules (the SDK's `ConsoleRefusalCode`, every one the Milvus console can raise: its routes take no
 * query string and no path parameter and none refuses a body, so `query-value`, `path-param` and `body-not-allowed`
 * never arise), phase 0's rules (`MilvusPhase0Rule` in `request.ts`), then agent mode's two that a request read without
 * the connection can break. A request past the request form's bound or blank never reaches the reader through Studio,
 * but the reader still answers its rule, so the grammar's bounds and the blank text have an example too. `Mx7` marks a
 * part of a request a sentence could quote.
 */
import { MILVUS_BOUNDS } from "../../src/routes";

const P = "POST /v2/vectordb/";
const query = `${P}entities/query`;
const search = `${P}entities/search`;
const hybrid = `${P}entities/hybrid_search`;

const repeat = (item: string, times: number): string => Array.from({ length: times }, () => item).join(",");

export const RULE_EXAMPLES: readonly (readonly [string, string])[] = Object.freeze([
  ["empty", ""],
  ["too-large", `${P}collections/list ${"x".repeat(1_048_577)}`],
  ["too-deep", `${query} {"filter": ${"[".repeat(40)}${"]".repeat(40)}}`],
  ["too-many-nodes", `${query} {"filter": [${repeat("{}", 4_100)}]}`],
  ["too-many-numbers", `${query} {"filter": [${repeat("0", 262_145)}]}`],
  ["too-many-scalars", `${query} {"filter": [${repeat('""', 32_769)}]}`],
  ["no-request", "# Mx7"],
  ["second-request", `${P}collections/list\n${P}databases/list`],
  ["comment-position", `${P}collections/list\n# Mx7`],
  ["body-comment", `${P}collections/list\n// Mx7`],
  ["unknown-method", "GET /v2/vectordb/collections/list"],
  ["unknown-route", `${P}collections/load {"collectionName": "Mx7"}`],
  ["absolute-url", "POST http://127.0.0.1:19530/v2/vectordb/collections/list"],
  ["header-line", `${P}collections/list\nAccept: text/plain`],
  ["fragment", `${P}collections/list#Mx7`],
  ["query-key", `${P}collections/list?Mx7=1`],
  ["path-template", `${P}{Mx7}/list`],
  ["body-required", `${P}collections/describe`],
  ["malformed-json", `${P}collections/list {"dbName": }`],
  ["unterminated-string", `${P}collections/list {"dbName": "Mx7`],
  ["ellipsis", `${P}collections/list {"dbName": ...}`],
  ["trailing-comma", `${P}collections/list {"dbName": "Mx7",}`],
  ["duplicate-key", `${P}collections/list {"dbName": "Mx7", "dbName": "Mx7"}`],
  ["prototype-key", `${P}collections/list {"__proto__": 1}`],
  ["value-type", `${P}collections/describe {"collectionName": 1}`],
  ["name", `${P}collections/describe {"collectionName": "Mx7 x"}`],
  ["field-name", `${P}indexes/describe {"collectionName": "docs", "indexName": ""}`],
  ["integer", `${query} {"collectionName": "docs", "limit": "10"}`],
  [
    "list-size",
    `${query} {"collectionName": "docs", "outputFields": [${repeat('"a"', MILVUS_BOUNDS.maxOutputFields + 1)}]}`,
  ],
  ["unknown-key", `${P}collections/describe {"collectionName": "docs", "Mx7": 1}`],
  ["refused-key", `${P}entities/get {"collectionName": "docs", "id": 1, "partitionName": "Mx7"}`],
  ["missing-key", `${P}collections/describe {}`],
  [
    "endpoint-key",
    `${search} {"collectionName": "docs", "annsField": "v", "data": [[0.1]], "searchParams": {"params": {"url": "Mx7"}}}`,
  ],
  ["consistency", `${query} {"collectionName": "docs", "consistencyLevel": "Mx7"}`],
  ["output-fields", `${query} {"collectionName": "docs", "outputFields": []}`],
  ["page", `${query} {"collectionName": "docs", "limit": 0}`],
  ["filter-size", `${query} {"collectionName": "docs", "filter": "${"x".repeat(MILVUS_BOUNDS.maxFilterBytes + 1)}"}`],
  ["template", `${query} {"collectionName": "docs", "exprParams": {"constructor": 1}}`],
  ["order-by", `${query} {"collectionName": "docs", "orderByFields": ["Mx7 x"]}`],
  ["ids", `${P}entities/get {"collectionName": "docs", "id": []}`],
  ["query-vector", `${search} {"collectionName": "docs", "annsField": "v", "data": []}`],
  ["grouping", `${search} {"collectionName": "docs", "annsField": "v", "data": [[0.1]], "groupSize": 2}`],
  [
    "search-parameter",
    `${search} {"collectionName": "docs", "annsField": "v", "data": [[0.1]], "searchParams": {"params": {"Mx7": 1}}}`,
  ],
  [
    "result-bound",
    `${search} {"collectionName": "docs", "annsField": "v", "data": [[0.1]], "limit": 1000, "offset": 10000}`,
  ],
  ["search-input", `${search} {"collectionName": "docs", "annsField": "v"}`],
  [
    "rerank",
    `${hybrid} {"collectionName": "docs", "search": [{"annsField": "v", "data": [[0.1]]}], "rerank": {"strategy": "Mx7"}}`,
  ],
  ["sub-requests", `${hybrid} {"collectionName": "docs", "search": [], "rerank": {"strategy": "rrf"}}`],
  ["metadata-only", `${query} {"collectionName": "docs"}`],
  ["scope", `${P}aliases/list`],
] as const);

/** The codes of agent mode's own rules a request read without the connection can break, as the legacy admission answered them. */
export const AGENT_CODES: ReadonlySet<string> = new Set(["metadata-only", "scope"]);

/** The codes of the grammar's and phase 0's rules, each of which the legacy admission answered as `request`. */
export const RULE_CODES: ReadonlySet<string> = new Set(
  RULE_EXAMPLES.map(([code]) => code).filter((code) => !AGENT_CODES.has(code)),
);
