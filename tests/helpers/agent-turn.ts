/** A turn of the agent's conversation for the component tests: an answered question that recorded nothing else. */
import type { AgentTurn, AgentTurnResult } from "@/components/agent/turn-types";
import { TABLE_INVENTORY_NOUN } from "@/lib/agent/inventory-noun";

export const turnResult = (over: Partial<AgentTurnResult> = {}): AgentTurnResult => ({
  runId: "arun_1",
  correlationId: "c1",
  resultId: "r1",
  kind: "query",
  statement: "select name, total from orders",
  rowCount: 2,
  columns: ["name", "total"],
  elapsedMs: 100,
  chart: null,
  ...over,
});

export const agentTurn = (over: Partial<AgentTurn> = {}): AgentTurn => ({
  runId: "arun_1",
  question: "Which customers spent the most?",
  attachments: [],
  containers: null,
  permission: "read-data",
  state: "answered",
  text: "Acme spent the most.",
  opened: null,
  queries: [],
  facts: [],
  steps: [],
  working: null,
  failure: null,
  queryCount: 0,
  tables: null,
  durationMs: 14_000,
  lastNewsAtMs: 1,
  model: null,
  earlierShortened: false,
  noun: TABLE_INVENTORY_NOUN,
  ...over,
});
