/**
 * One request for each code the agent's reader answers a refusal by, in the order the manifest declares them: the
 * console grammar's rules (the SDK's `ConsoleRefusalCode`, every one but `body-comment`, which a dialect with
 * `bodyComments` never raises), phase 0's rules (`QdrantPhase0Rule` in `request.ts`), then agent mode's two. A request
 * past the request form's bound or blank never reaches the reader through Studio, but the reader still answers its
 * rule, so the grammar's bounds and the blank text have an example too. `Qx7` marks a part of a request a sentence
 * could quote.
 */

const count = "POST /collections/plain/points/count";
const query = "POST /collections/plain/points/query";

/** A filter nesting `levels` nested conditions around one condition. */
function nested(levels: number): string {
  let filter = '{"must": [{"key": "a", "match": {"value": 1}}]}';
  for (let level = 0; level < levels; level += 1) filter = `{"must": [{"nested": {"key": "n", "filter": ${filter}}}]}`;
  return filter;
}

/** A formula `depth` expressions deep. */
function formula(depth: number): string {
  let expression = "1";
  for (let level = 1; level < depth; level += 1) expression = `{"neg": ${expression}}`;
  return expression;
}

/** A prefetch `depth` levels deep. */
function prefetch(depth: number): string {
  let stage = '{"query": [0.1]}';
  for (let level = 0; level < depth; level += 1) stage = `{"query": [0.1], "prefetch": ${stage}}`;
  return stage;
}

const repeat = (item: string, times: number): string => Array.from({ length: times }, () => item).join(",");

export const RULE_EXAMPLES: readonly (readonly [string, string])[] = Object.freeze([
  ["empty", ""],
  ["too-large", `GET /collections ${"x".repeat(1_048_577)}`],
  ["too-deep", `${count} {"filter": ${"[".repeat(40)}${"]".repeat(40)}}`],
  ["too-many-nodes", `${count} {"filter": [${repeat("{}", 4_100)}]}`],
  ["too-many-numbers", `${count} {"filter": [${repeat("0", 262_145)}]}`],
  ["too-many-scalars", `${count} {"filter": [${repeat('""', 32_769)}]}`],
  ["no-request", "// Qx7"],
  ["second-request", "GET /collections\nGET /aliases"],
  ["comment-position", "GET /collections\n# Qx7"],
  ["unknown-method", "DELETE /collections/plain"],
  ["unknown-route", "GET /telemetry"],
  ["absolute-url", "GET http://127.0.0.1:6333/collections"],
  ["header-line", "GET /collections\nAccept: text/plain"],
  ["fragment", "GET /collections#Qx7"],
  ["query-key", "GET /collections/plain?Qx7=1"],
  ["query-value", `${count}?consistency=Qx7`],
  ["path-template", "GET /collections/{collection_name}"],
  ["path-param", "GET /collections/plain/points/%zz"],
  ["body-not-allowed", "GET /collections {}"],
  ["body-required", "POST /collections/plain/facet"],
  ["malformed-json", `${count} {"exact": }`],
  ["unterminated-string", `${count} {"exact": "Qx7`],
  ["ellipsis", `${count} {"exact": ...}`],
  ["trailing-comma", `${count} {"exact": true,}`],
  ["duplicate-key", `${count} {"exact": true, "exact": false}`],
  ["prototype-key", `${count} {"__proto__": 1}`],
  ["unknown-key", `${count} {"Qx7": 1}`],
  ["missing-key", "POST /collections/plain/facet {}"],
  ["value-type", 'POST /collections/plain/facet {"key": 1}'],
  ["integer", 'POST /collections/plain/facet {"key": "city", "limit": 0}'],
  ["word", 'POST /collections/plain/points/scroll {"order_by": {"key": "a", "direction": "Qx7"}}'],
  ["point-id", 'POST /collections/plain/points {"ids": ["Qx7"]}'],
  ["collection-name", 'POST /collections/plain/points/query/groups {"group_by": "a", "with_lookup": "Qx7/x"}'],
  ["vector-name", `${query} {"query": [0.1], "using": "Qx7:x"}`],
  ["filter-size", `${count} {"filter": {"must": [{"has_id": [${repeat("1", 10_001)}]}]}}`],
  ["filter-depth", `${count} {"filter": ${nested(5)}}`],
  ["filter-condition", `${count} {"filter": {"must": [{"Qx7": 1}]}}`],
  ["formula-size", `${query} {"query": {"formula": ${formula(13)}}}`],
  ["query-vector", `${query} {"query": []}`],
  ["inference", `${query} {"query": {"text": "Qx7", "model": "Qx7/model"}}`],
  ["query-form", `${query} {"query": {"nearest": [0.1], "sample": "random"}}`],
  ["shard-key", `${count} {"shard_key": true}`],
  ["oversampling", `${query} {"query": [0.1], "params": {"quantization": {"oversampling": 9}}}`],
  ["prefetch-size", `${query} ${prefetch(3)}`],
  ["candidate-bound", `${query} {"query": [0.1], "limit": 1000, "offset": 9500}`],
  ["row-bound", `${query} {"query": [0.1], "limit": 1001}`],
  ["alias-key", `${query} {"query": [0.1], "with_vectors": true, "with_vector": true}`],
  ["payload-key", 'POST /collections/plain/facet {"key": ""}'],
  ["batch-size", 'POST /collections/plain/points/query/batch {"searches": []}'],
  ["metadata-only", "GET /collections/plain/snapshots"],
  ["count-shape", `${count} {"shard_key": "Qx7"}`],
] as const);

/** The codes of agent mode's own two rules, which the legacy admission answered by these codes too. */
export const AGENT_CODES: ReadonlySet<string> = new Set(["metadata-only", "count-shape"]);

/** The codes of the grammar's and phase 0's rules, each of which the legacy admission answered as `request`. */
export const RULE_CODES: ReadonlySet<string> = new Set(
  RULE_EXAMPLES.map(([code]) => code).filter((code) => !AGENT_CODES.has(code)),
);
