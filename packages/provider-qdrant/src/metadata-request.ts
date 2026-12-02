/**
 * The agent's reader of one Qdrant request: what the agent read-only profile sends, read before anything is sent.
 *
 * Pure, and safe in a browser bundle: it reads only the console's own grammar and phase 0 (`request.ts`), the parser
 * with every body key closed at every level, and two refusals on top of them, each from the answers in
 * the package's tests/fixtures/qdrant/1.19.1/agent-boundary/:
 *
 * - **Metadata only.** A point read, a scroll, a facet and every query answer stored payloads and, on request,
 *   vectors (`points-read-only`, `point-read-only`, `scroll-read-only`, `facet-read-only`, `query-*-read-only`), and a
 *   query whose body names a Document, an Image or an inference object makes the server call its inference address
 *   (`inference-*-read-only`), so none of them is an agent read. Neither are the optimization and snapshot lists,
 *   which no metadata projection reads. An agent reads the version, the collection list, one collection's
 *   configuration, its existence, the aliases, a count and the shard layout, and every answer is projected to names,
 *   counts and flags (`metadata-read.ts`).
 * - **A bare count.** A count's `filter` counts by stored values, so a series of counts would read a value out one
 *   comparison at a time, and its `shard_key` counts by a key's value; the agent's count takes `exact` only, as
 *   `true` or `false`, which is the server's own type for it, so any other value is refused here rather than answered
 *   400 by the server. The route's declared query keys, `consistency` and `timeout`, read no stored value and stay
 *   admitted: `consistency` picks how many replicas answer, and `execute.ts` clamps `timeout` to the deadline.
 *
 * Not the boundary. The boundary is the provider's closed route table, which can name no write, and the read-only key
 * the server proves before every agent request (`metadata-read.ts`); this is what lets the model read why it was
 * refused, before anything is sent.
 */
import { ConsoleRefusal, type ConsoleRefusalCode, kindOf } from "@libredb/provider-sdk/console";
import type { QdrantOp } from "./client";
import {
  parseQdrantRequest,
  type QdrantPhase0,
  type QdrantPhase0Rule,
  QdrantRuleRefusal,
  qdrantPhase0,
} from "./request";

/**
 * The code a refused agent request is answered by: the rule it broke, the grammar's (`ConsoleRefusalCode`) or phase
 * 0's (`QdrantPhase0Rule`), or one of agent mode's two.
 */
export type QdrantAgentRefusalCode = ConsoleRefusalCode | QdrantPhase0Rule | "metadata-only" | "count-shape";

export type QdrantAgentReading =
  | { readonly ok: true; readonly plan: QdrantPhase0 }
  | { readonly ok: false; readonly code: QdrantAgentRefusalCode; readonly message: string };

/** The console routes an agent request may name: every one whose answer is metadata or a count. */
export const QDRANT_AGENT_OPS: ReadonlySet<QdrantOp> = new Set<QdrantOp>([
  "root",
  "get_collections",
  "get_collection",
  "collection_exists",
  "get_collections_aliases",
  "get_collection_aliases",
  "count_points",
  "collection_cluster_info",
]);

/** The keys an agent's count body may hold. */
const COUNT_KEYS: ReadonlySet<string> = new Set(["exact"]);

const AGENT_READS =
  "Agent mode on Qdrant reads metadata only: GET /, /collections, /collections/{collection}, its exists, aliases and cluster reads, /aliases, and POST /collections/{collection}/points/count for a count.";

export const QDRANT_AGENT_SENTENCES = {
  /** `line` is the request's method and route template, never user text. */
  metadataOnly: (line: string): string =>
    `${line} is not one of agent mode's reads: it answers stored payloads or vectors, or what no metadata projection reads. ${AGENT_READS} Nothing was sent.`,
  /** `key` is a key the closed CountRequest schema declares, never user text. */
  countShape: (key: string): string =>
    `An agent's count counts a whole collection, so it takes "exact" only; "${key}" counts by stored values. Nothing was sent.`,
  /** `kind` is the JSON kind of the value, never the value itself. */
  countExact: (kind: string): string =>
    `An agent's count takes "exact" as true or false; it was given ${kind}. Nothing was sent.`,
} as const;

/**
 * One agent request read: the console's own reading, then the agent's rules. Never sends anything. A refusal answers
 * the code of the rule it broke and that rule's own sentence, which may name the part of the request it refuses: the
 * record raises the sentence, while Studio's admission answers the code with the sentence the manifest declares for it.
 */
export function readQdrantAgentStatement(text: string): QdrantAgentReading {
  let plan: QdrantPhase0;
  try {
    plan = qdrantPhase0(parseQdrantRequest(text));
  } catch (error) {
    // A refusal that names no rule, or any other throw, is a defect of the package, never a verdict.
    if (error instanceof ConsoleRefusal) return { ok: false, code: error.reason, message: error.message };
    if (error instanceof QdrantRuleRefusal) return { ok: false, code: error.rule, message: error.message };
    throw error;
  }
  const route = plan.route;
  if (!QDRANT_AGENT_OPS.has(route.op)) {
    return {
      ok: false,
      code: "metadata-only",
      message: QDRANT_AGENT_SENTENCES.metadataOnly(`${route.method} /${route.template}`),
    };
  }
  const extra = plan.body === null ? undefined : Object.keys(plan.body).find((key) => !COUNT_KEYS.has(key));
  if (extra !== undefined) {
    return { ok: false, code: "count-shape", message: QDRANT_AGENT_SENTENCES.countShape(extra) };
  }
  // The console reads an `exact` written as null as one left out, and writes the default true in its place.
  const exact = plan.body?.exact;
  if (exact !== undefined && typeof exact !== "boolean") {
    return { ok: false, code: "count-shape", message: QDRANT_AGENT_SENTENCES.countExact(kindOf(exact)) };
  }
  return { ok: true, plan };
}
