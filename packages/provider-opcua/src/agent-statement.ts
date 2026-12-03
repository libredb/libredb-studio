/**
 * The agent's reader of one OPC UA request: what the agent read-only profile sends, read before anything is sent.
 *
 * Pure. Two of its three reads are the console's own, read by the console's own parser (`readRequest` in
 * `read-request.ts`), so they are read by one grammar wherever they are written; the third is the Keys panel's level,
 * one Browse of one node, written as JSON in the same style:
 *
 *   {"read": ["ns=3;s=SlowUInt1", ...]}                             current values, one row per node
 *   {"history": "ns=3;s=HistorianInt32", "start", "end", "limit"}  raw history of one node, one row per value
 *   {"browse": "i=85"}                                              the children of one node, one row per reference
 *
 * The console's parser is strict already: a key a shape does not name is refused, so an index range, a data encoding,
 * an attribute id, a browse direction or a mask cannot be written; those are fixed by `session.ts` for every request.
 * Every node id is put in the one key the agent path compares and sends (`canonicalNodeId`), and an id that has none
 * (an identifier that does not decode) is refused. An `nsu=` id outside namespace 0 keeps its URI here: which index it
 * names is the server's NamespaceArray's to say, read by the provider on the read's own session.
 *
 * Which node ids a read may answer is not decided here: the read roots are proved on the read's own session
 * (`agent-roots.ts`), and every id outside them answers as an id the server does not hold (`agent-read.ts`). Only a
 * refusal that depends on the text alone is made here.
 *
 * Not the boundary. The boundary is the provider's structural closed seam: `OpcuaReadOnlyClient` (`client.ts`) holds
 * eight read services and nothing that writes, calls a method or subscribes. This is what lets the model read why it
 * was refused, before anything is sent.
 */
import { OPCUA_READ_ROOTS_SENTENCE } from "./agent-roots";
import { canonicalNodeId } from "./agent-withheld";
import { OPCUA_HISTORY_VALUE_CAP } from "./constants";
import { isNodeId, type OpcuaNodeId } from "./node-id";
import { OpcuaRequestError, type OpcuaRequestRule, readRequest } from "./read-request";

const NOTHING_SENT = "Nothing was sent.";

/** What agent mode reads on OPC UA, in the words every refusal of the reader repeats. */
export const OPCUA_AGENT_READS = `Agent mode on OPC UA reads with one JSON request per read: {"read": ["ns=3;s=SlowUInt1", ...]} reads the current value of each node, with its engineering units and EU range where the server publishes them; {"history": "ns=3;s=HistorianInt32", "start": "2026-10-31T00:00:00Z", "end": "2026-10-31T01:00:00Z", "limit": 100} reads one node's raw history (start, end and limit optional); {"browse": "<node id>"} lists the children of one node, and {"browse": "i=85"} lists the read roots. A node id is written with its namespace index (ns=3;s=...) or its namespace URI (nsu=urn:...;s=...), or in namespace 0 with no prefix (i=2256). Only Browse, BrowseNext, Read and HistoryRead are sent, never a Write, a method Call, a subscription or a node change. ${OPCUA_READ_ROOTS_SENTENCE}`;

export const OPCUA_AGENT_SENTENCES = {
  reads: OPCUA_AGENT_READS,
  /** `message` is the parser's refusal; the list of reads follows it. */
  request: (message: string): string => `${message.replace(/\.$/, "")}. ${OPCUA_AGENT_READS} ${NOTHING_SENT}`,
} as const;

/** One read the agent's request names. Node ids are keys (`canonicalNodeId`), an `nsu=` one still to be resolved. */
export type OpcuaAgentPlan =
  | { readonly kind: "read"; readonly nodeIds: readonly OpcuaNodeId[] }
  | {
      readonly kind: "history";
      readonly nodeId: OpcuaNodeId;
      readonly start?: Date;
      readonly end?: Date;
      readonly limit: number;
      /** Whether the request wrote its own limit, which decides whether a read that reaches it was cut. */
      readonly limitStated: boolean;
    }
  | { readonly kind: "browse"; readonly nodeId: OpcuaNodeId };

/** The rules agent mode adds to the console's grammar: a browse, one read at a time, and one spelling per node id. */
type OpcuaAgentRule = "unknown-read" | "two-reads" | "browse-key" | "browse-node-id" | "node-id-spelling";

/**
 * The code of an agent refusal: the rule the request broke, one code per rule. `withheld` is declared for a read of
 * what agent mode withholds; no request is refused by it before anything is sent, since which nodes a read may answer
 * is decided on the read's own session (`agent-roots.ts`), where a withheld node answers as one the server does not hold.
 */
export type OpcuaAgentRefusalCode = OpcuaRequestRule | OpcuaAgentRule | "withheld";

/** Each rule in words that quote no part of the request: the declared refusal Studio answers on the agent's path. */
const RULES: Readonly<Record<OpcuaAgentRefusalCode, string>> = {
  "not-json": "A read request is JSON, and this did not parse.",
  "not-object": 'A read request is a JSON object: { "read": ["ns=3;s=Foo"] } or { "history": "ns=3;s=Foo" }.',
  "nothing-named": 'A read request names what to read: { "read": [...] } or { "history": "..." }.',
  "read-and-history": "A request reads current values or history, not both. Run them as two requests.",
  "read-key": 'A value read takes "read" only.',
  "read-list": '"read" is a non-empty array of node ids.',
  "read-item": '"read" holds node ids as strings.',
  "read-node-id":
    '"read" holds an item that is not a node id. A node id reads i=, s=, g= or b=, with ns= or nsu= before it, such as ns=3;s=SlowUInt1.',
  "unknown-read": 'A request names "read", "history" or "browse".',
  "history-key": 'A history read takes "history", "start", "end" and "limit".',
  "history-node-id": '"history" is one node id, such as "ns=3;s=HistorianInt32".',
  instant: '"start" and "end" are ISO 8601 instants in strings, such as 2026-10-12T00:00:00Z.',
  window: '"end" is before "start", so the window holds no time at all.',
  limit: '"limit" is a whole number of values, one or more.',
  "limit-cap": `"limit" is at most ${OPCUA_HISTORY_VALUE_CAP.toLocaleString("en-US")} values. A server appends history while it is read: the same window measured 11, then 12, then 13 pages over nineteen minutes, so a read without a cap has no end.`,
  "two-reads": "A request reads values, history or one level of nodes, one at a time.",
  "browse-key": 'A browse takes "browse" only.',
  "browse-node-id": '"browse" is one node id, such as "i=85" for the Objects folder.',
  "node-id-spelling":
    "A node id in the request cannot be put in one spelling: its identifier does not decode, so Studio cannot tell which node it names.",
  withheld: "The request reads what agent mode withholds from every read.",
};

/**
 * Each code's declared refusal, as the manifest's language data states it (`readerRefusals.answered`): the rule, then
 * the list of reads and "Nothing was sent.", as every legacy refusal ended.
 */
export const OPCUA_AGENT_REFUSALS: Readonly<Record<OpcuaAgentRefusalCode, string>> = Object.freeze(
  Object.fromEntries(
    Object.entries(RULES).map(([code, rule]) => [code, OPCUA_AGENT_SENTENCES.request(rule)]),
  ) as Record<OpcuaAgentRefusalCode, string>,
);

/**
 * One request read to its plan, or to the rule it broke: its code, and the record's own sentence, which may name the
 * key or the item the rule refused.
 */
export type OpcuaAgentReading =
  | { readonly ok: true; readonly plan: OpcuaAgentPlan }
  | { readonly ok: false; readonly code: OpcuaAgentRefusalCode; readonly message: string };

const BROWSE_KEYS: ReadonlySet<string> = new Set(["browse"]);

class AgentRequestRefusal extends Error {
  constructor(
    readonly rule: OpcuaAgentRule,
    message: string,
  ) {
    super(message);
  }
}

const refuse = (rule: OpcuaAgentRule, message: string): never => {
  throw new AgentRequestRefusal(rule, message);
};

/** One node id as its key, or the refusal of one that has none. */
function agentNodeId(nodeId: OpcuaNodeId): OpcuaNodeId {
  const canonical = canonicalNodeId(nodeId);
  if (canonical === undefined)
    refuse(
      "node-id-spelling",
      "A node id in the request cannot be put in one spelling: its identifier does not decode, so Studio cannot tell which node it names.",
    );
  return canonical as OpcuaNodeId;
}

/** The top-level keys of a JSON object, or undefined for text that is not one: the console's parser words those. */
function objectKeys(text: string): readonly string[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : undefined;
  } catch {
    return undefined;
  }
}

function planOf(text: string): OpcuaAgentPlan {
  const keys = objectKeys(text);
  if (keys !== undefined && keys.length > 0) {
    const named = keys.filter((key) => key === "read" || key === "history" || key === "browse");
    if (named.length === 0)
      refuse("unknown-read", `A request names "read", "history" or "browse", and this names "${keys[0]}".`);
    if (keys.includes("browse")) {
      if (named.length > 1)
        refuse("two-reads", "A request reads values, history or one level of nodes, one at a time.");
      for (const key of keys)
        if (!BROWSE_KEYS.has(key)) refuse("browse-key", `A browse takes "browse" only, and this names "${key}".`);
      const nodeId: unknown = (JSON.parse(text) as Record<string, unknown>).browse;
      if (typeof nodeId !== "string" || !isNodeId(nodeId))
        refuse("browse-node-id", '"browse" is one node id, such as "i=85" for the Objects folder.');
      return { kind: "browse", nodeId: agentNodeId(nodeId as string) };
    }
  }
  const request = readRequest(text);
  if (request.kind === "read") return { kind: "read", nodeIds: request.nodeIds.map(agentNodeId) };
  const limitStated = (JSON.parse(text) as Record<string, unknown>).limit !== undefined;
  return {
    kind: "history",
    nodeId: agentNodeId(request.nodeId),
    ...(request.start === undefined ? {} : { start: request.start }),
    ...(request.end === undefined ? {} : { end: request.end }),
    limit: request.limit,
    limitStated,
  };
}

/** One agent request read to the read the provider sends, or to why it sends nothing. Never sends anything. */
export function readOpcuaAgentStatement(text: string): OpcuaAgentReading {
  let plan: OpcuaAgentPlan;
  try {
    plan = planOf(text);
  } catch (error) {
    // The console's parser refuses with its rule and this reader with its own; anything else is a defect.
    if (error instanceof AgentRequestRefusal || error instanceof OpcuaRequestError) {
      return { ok: false, code: error.rule, message: OPCUA_AGENT_SENTENCES.request(error.message) };
    }
    throw error;
  }
  return { ok: true, plan };
}
