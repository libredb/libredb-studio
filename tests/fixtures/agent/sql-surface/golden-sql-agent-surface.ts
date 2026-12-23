/**
 * The behaviour-neutral oracle of the agent's SQL surface: per (mode, workflow, SQL engine), the first request the
 * model is sent (its system prompt, every message after it, and the tool list with each tool's JSON schema as the SDK
 * sends it), the prompted-protocol contract, the classifier prompt, and the verifier's verdict over a fixed set of runs.
 *
 * `golden-sql-agent-surface.json` beside this file is this module's output on the commit before the statement-language
 * layer existed, and `tests/isolated/agent-sql-surface-golden.test.ts` holds today's output to it byte for byte. A
 * change that means to move an answer regenerates the file from the base it starts from, with that base's code, and
 * commits it on its own first:
 *
 *   bun tests/fixtures/agent/sql-surface/golden-sql-agent-surface.ts > tests/fixtures/agent/sql-surface/golden-sql-agent-surface.json
 *
 * Its per-engine surfaces are empty: the SQL engines it drove left with their moves into their provider packages,
 * whose suites hold their own answers, and the factory that built their providers went in M18a (#3204).
 */
import { verifyRunGoal } from "@/lib/agent/goal-verifier";
import { promptedToolContract } from "@/lib/agent/prompted-tools";
import { offeredTools } from "@/lib/agent/tools";
import type { AgentRunEvent, AgentRunMode, AgentRunWorkflowType } from "@/lib/agent/types";
import { classifyAgentWorkflow } from "@/lib/agent/workflow-classifier";
import { BUNDLED_CLIENT_PACKS } from "../../../helpers/bundled-agent-registry";
import { smallSchema } from "../../../helpers/schema-ranking";

const MODES: readonly AgentRunMode[] = ["planning", "agent"];
const WORKFLOWS: readonly AgentRunWorkflowType[] = [
  "investigation",
  "query-optimization",
  "database-assessment",
  "operations",
  "data-analysis",
];

const INVENTORY = smallSchema("orders; id bigint pk");

/**
 * A chat-wire endpoint, because the request this records is read as Chat Completions `messages`; the `openai` kind
 * sends the Responses API's `input` instead. Only the system prompt is recorded, so which kind carries it does not
 * reach the golden.
 */
const CLASSIFIER_ENV = {
  LLM_PROVIDER: "custom",
  LLM_API_KEY: "sk-test",
  LLM_MODEL: "gpt-4o-mini",
  LLM_API_URL: "https://llm.internal/v1",
} as const;

/** Model keys cleared for the call rather than set: only the openai provider may carry an effort. */
const CLASSIFIER_ENV_CLEARED = ["LLM_MODEL_EFFORT"] as const;

/**
 * The system prompt the workflow classifier sends, read off a transport that records the request and then fails.
 *
 * The classification itself comes back `unclassified`, which is not what is recorded: only the prompt is. The model
 * keys are saved and put back exactly as `tests/helpers/agent-model-env.ts` does, because bun loads a
 * checkout's `.env` and a developer's real key must neither leak into this nor be lost by it.
 */
async function classifierPrompt(): Promise<string> {
  const saved = new Map(
    [...Object.keys(CLASSIFIER_ENV), ...CLASSIFIER_ENV_CLEARED].map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, CLASSIFIER_ENV);
  for (const key of CLASSIFIER_ENV_CLEARED) delete process.env[key];
  let sent: { role?: unknown; content?: unknown }[] | undefined;
  try {
    await classifyAgentWorkflow("Which customers ordered most?", {
      fetch: async (_input, init) => {
        sent = JSON.parse(String(init?.body)).messages;
        throw new TypeError("the golden classifier transport records and refuses");
      },
    });
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const system = sent?.find((message) => message.role === "system")?.content;
  if (typeof system !== "string") throw new Error("the classifier sent no system message");
  return system;
}

// ─── verdicts ───────────────────────────────────────────────────────────────

const artifact = (correlationId: string, operationId: string, rowCount: number) => ({
  correlationId,
  runId: "run_g",
  operationId,
  summary: { rowCount, columnNames: ["n"], elapsedMs: 3 },
});
const completed = (stepId: string, a: ReturnType<typeof artifact>): AgentRunEvent => ({
  kind: "tool-completed",
  atMs: 2,
  stepId,
  artifact: a,
});
const cite = (correlationId: string) => ({ source: "artifact" as const, correlationId });
const report = (first: string, ...rest: string[]): AgentRunEvent => ({
  kind: "report-composed",
  atMs: 9,
  claims: [{ claim: "c", evidence: [cite(first), ...rest.map(cite)] }],
});

const READ = "sql.query.read";
const PLAN = "sql.explain.estimate";
const emptyRead = artifact("cid_empty", READ, 0);
const filledRead = artifact("cid_rows", READ, 4);
const planBefore = artifact("cid_plan_a", PLAN, 2);
const planAfter = artifact("cid_plan_b", PLAN, 1);
const answer = artifact("cid_answer", READ, 4);

const planSummary = { access: "full-scan" as const, estimatedRows: 100, estimatedCost: 12.5 };

/** One run per shape the agent-mode verifiers distinguish, every field literal. */
const AGENT_RUNS: Readonly<Record<string, readonly AgentRunEvent[]>> = {
  "no report": [completed("step_1", filledRead)],
  "report citing an empty read": [completed("step_1", emptyRead), report("cid_empty")],
  "report citing a non-empty read": [completed("step_1", filledRead), report("cid_rows")],
  "one plan then report": [completed("step_1", planBefore), report("cid_plan_a")],
  "plan comparison then report": [
    completed("step_1", planBefore),
    completed("step_2", planAfter),
    {
      kind: "plan-comparison",
      atMs: 5,
      before: { correlationId: "cid_plan_a", sql: "SELECT n FROM t", summary: planSummary },
      after: { correlationId: "cid_plan_b", sql: "SELECT n FROM t WHERE n = 1", summary: { access: "index" } },
    },
    report("cid_plan_a", "cid_plan_b"),
  ],
  "index recommendation citing a plan then report": [
    completed("step_1", planBefore),
    {
      kind: "recommendation",
      atMs: 6,
      change: "index",
      statement: "CREATE INDEX t_n ON t (n)",
      rationale: "The plan reads t end to end.",
      evidence: [{ source: "artifact", correlationId: "cid_plan_a" }],
    },
    report("cid_plan_a"),
  ],
  "table profiled then report": [
    completed("step_1", filledRead),
    {
      kind: "table-profiled",
      atMs: 4,
      artifact: filledRead,
      profile: {
        table: "t",
        depth: "basic",
        rowCount: 4,
        columns: [{ column: "n", present: 4 }],
        findings: [],
      },
    },
    report("cid_rows"),
  ],
  "answer composed and cited": [
    completed("step_1", answer),
    {
      kind: "answer-composed",
      atMs: 7,
      sql: "SELECT n FROM t",
      artifact: answer,
      presentation: { kind: "table" },
      handover: "none",
    },
    report("cid_answer"),
  ],
  "answer composed not cited": [
    completed("step_1", filledRead),
    completed("step_2", answer),
    {
      kind: "answer-composed",
      atMs: 7,
      sql: "SELECT n FROM t",
      artifact: answer,
      presentation: { kind: "table" },
      handover: "none",
    },
    report("cid_rows"),
  ],
  "operations reading cited": [completed("step_1", artifact("cid_ops", READ, 2)), report("cid_ops")],
};

/** The two shapes the planning verifier distinguishes. */
const PLANNING_RUNS: Readonly<Record<string, readonly AgentRunEvent[]>> = {
  "planning closing statement only": [{ kind: "closing-statement", atMs: 8, text: "Read the orders table first." }],
  "planning with a drafted plan statement": [
    {
      kind: "plan-statement-drafted",
      atMs: 7,
      sql: "SELECT n FROM t",
      dialect: "postgres",
      language: "sql",
      readOnly: true,
      guardApplicable: true,
      identifiers: { kind: "checked", unknownTables: [] },
    },
    { kind: "closing-statement", atMs: 8, text: "```postgres\nSELECT n FROM t\n```" },
  ],
};

function verdicts(mode: AgentRunMode, runs: Readonly<Record<string, readonly AgentRunEvent[]>>) {
  return Object.fromEntries(
    WORKFLOWS.map((workflowType) => [
      workflowType,
      Object.fromEntries(
        Object.entries(runs).map(([name, events]) => [
          name,
          verifyRunGoal({ mode, workflowType, status: "succeeded", events }, BUNDLED_CLIENT_PACKS),
        ]),
      ),
    ]),
  );
}

/** The oracle's text: one JSON object, two spaces of indentation, and a final newline. */
export async function goldenSqlAgentSurface(): Promise<string> {
  const { log, info, debug } = console;
  // The command-line form writes the oracle to stdout, so nothing else may write there.
  console.log = () => undefined;
  console.info = () => undefined;
  console.debug = () => undefined;
  try {
    // No SQL engine's first turn is driven any more; see the module's docblock.
    const surfaces: never[] = [];
    const prompted = MODES.flatMap((mode) =>
      WORKFLOWS.map((workflowType) => ({
        mode,
        workflowType,
        // As a run that captured an inventory is offered them.
        contract: promptedToolContract(offeredTools({ mode, workflowType }, INVENTORY)),
      })),
    );
    const result = {
      surfaces,
      prompted,
      classifier: await classifierPrompt(),
      verdicts: { agent: verdicts("agent", AGENT_RUNS), planning: verdicts("planning", PLANNING_RUNS) },
    };
    return `${JSON.stringify(result, null, 2)}\n`;
  } finally {
    Object.assign(console, { log, info, debug });
  }
}

if (import.meta.main) {
  process.stdout.write(await goldenSqlAgentSurface());
}
