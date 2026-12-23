/**
 * Reading one agent artifact into the surface that already renders it (#329 T11).
 *
 * The rule these pin: an artifact is hydrated into an EXISTING surface, chosen from
 * the operation that produced it, and nothing is invented for a payload the server
 * did not send. The server draws a plan artifact's plan; an artifact it drew none for
 * is not a failure: the rows are still rows, so it falls back to the grid rather
 * than to an empty explain view.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { hydrateAgentArtifact } from "@/components/agent/hydration";
import { engineText } from "@/lib/results/json-texts";

function payload(overrides: Record<string, unknown> = {}): unknown {
  return {
    runId: "arun_1",
    correlationId: "corr_9",
    operationId: "sql.query.read",
    summary: { rowCount: 2, columnNames: ["id", "total"], elapsedMs: 12 },
    result: {
      rows: [
        { id: 1, total: 10 },
        { id: 2, total: 20 },
      ],
      fields: ["id", "total"],
      rowCount: 2,
      executionTime: 12,
    },
    ...overrides,
  };
}

describe("hydrateAgentArtifact", () => {
  test("a read artifact hydrates the results grid, carrying the run it came from", () => {
    const hydrated = hydrateAgentArtifact(payload());

    expect(hydrated).not.toBeNull();
    expect(hydrated?.surface).toBe("results");
    expect(hydrated?.runId).toBe("arun_1");
    expect(hydrated?.correlationId).toBe("corr_9");
    expect(hydrated?.operationId).toBe("sql.query.read");
    expect(hydrated?.result.rows).toEqual([
      { id: 1, total: 10 },
      { id: 2, total: 20 },
    ]);
    expect(hydrated?.explainPlan).toBeNull();
  });

  test("an artifact's documents keep the texts the server sent beside them, in the grid and under a chart", () => {
    const text = '{"n": 9007199254740993}';
    const read = () => ({
      rows: [{ doc: { n: "9007199254740993" } }],
      fields: ["doc"],
      rowCount: 1,
      executionTime: 12,
      jsonTexts: [{ row: 0, column: 0, text }],
    });
    const chart = { type: "bar", x: "doc", y: ["doc"], caption: "documents" } as const;
    for (const spec of [undefined, chart]) {
      const result = hydrateAgentArtifact(payload({ result: read() }), spec)?.result;
      expect(engineText(result?.rows[0]?.doc)).toBe(text);
      expect("jsonTexts" in (result ?? {})).toBe(false);
    }
  });

  /*
    A cluster reading is rows like any read: the usage rows an `inspect_usage` call stored are shown in the grid, and
    the operation id, which names no plan, keeps them out of the explain view.
  */
  test("a cluster usage reading hydrates the results grid with its rows", () => {
    const rows = [
      {
        namespace: "shop",
        ownerKind: "Deployment",
        ownerName: "web",
        pod: "web-1",
        container: "web",
        cpuMillicores: 120,
      },
      {
        namespace: "shop",
        ownerKind: "Deployment",
        ownerName: "web",
        pod: "web-2",
        container: "web",
        cpuMillicores: 90,
      },
    ];
    const hydrated = hydrateAgentArtifact(
      payload({
        operationId: "cluster.usage.read",
        summary: {
          rowCount: 2,
          columnNames: ["namespace", "ownerKind", "ownerName", "pod", "container", "cpuMillicores"],
          elapsedMs: 40,
        },
        result: {
          rows,
          fields: ["namespace", "ownerKind", "ownerName", "pod", "container", "cpuMillicores"],
          rowCount: 2,
          executionTime: 40,
        },
      }),
    );

    expect(hydrated?.surface).toBe("results");
    expect(hydrated?.operationId).toBe("cluster.usage.read");
    expect(hydrated?.result.rows).toEqual(rows);
    expect(hydrated?.explainPlan).toBeNull();
    expect(hydrated?.chartSpec).toBeNull();
  });

  test("an artifact carries the masking exemption of the run's engine onto either surface that draws its rows", () => {
    const maskingExemptColumns = { column: "^total$", reason: "A register's total." };
    const chart = { type: "bar", x: "id", y: ["total"], caption: "totals" } as const;
    for (const spec of [undefined, chart]) {
      expect(hydrateAgentArtifact(payload({ maskingExemptColumns }), spec)?.maskingExemptColumns).toEqual(
        maskingExemptColumns,
      );
      expect(hydrateAgentArtifact(payload(), spec)?.maskingExemptColumns).toBeUndefined();
    }
  });

  test("a masking exemption this build cannot read is refused with its artifact", () => {
    for (const maskingExemptColumns of [null, "^total$", { column: "^total$" }, { column: 1, reason: "r" }]) {
      expect(hydrateAgentArtifact(payload({ maskingExemptColumns }))).toBeNull();
    }
  });

  /** The plan the server drew for a plan artifact, its one step labelled `label`. */
  const drawn = (label: string) => ({ root: { label, children: [] }, raw: [{ step: label }] });

  test("a plan artifact hydrates the explain surface with the plan the server drew", () => {
    const plan = drawn("Seq Scan");
    const hydrated = hydrateAgentArtifact(
      payload({
        operationId: "sql.explain.estimate",
        result: { rows: [{ "QUERY PLAN": "Seq Scan" }], fields: ["QUERY PLAN"], rowCount: 1, executionTime: 3 },
        plan,
      }),
    );

    expect(hydrated?.surface).toBe("explain");
    expect(hydrated?.explainPlan).toEqual(plan);
  });

  test("an artifact goes to the explain surface exactly when it carries a plan", () => {
    const surfaceOf = (overrides: Record<string, unknown>) => {
      const hydrated = hydrateAgentArtifact(payload({ operationId: "sql.explain.estimate", ...overrides }));
      return [hydrated?.surface, hydrated?.explainPlan];
    };
    expect(surfaceOf({ plan: drawn("Scan") })).toEqual(["explain", drawn("Scan")]);
    // The server drew no plan: for a run of no engine, an engine that states no plan, or rows its reader cannot read.
    expect(surfaceOf({ plan: null })).toEqual(["results", null]);
    expect(surfaceOf({})).toEqual(["results", null]);
    // A value that is no plan is read as none, so the explain view is never handed one.
    expect(surfaceOf({ plan: { format: "postgres-json", raw: [] } })).toEqual(["results", null]);
    expect(surfaceOf({ plan: "Seq Scan" })).toEqual(["results", null]);
  });

  /**
   * The chart surface is chosen the same way the explain surface is: from what the
   * RUN recorded, never from what the rows look like. The run's `answer-composed`
   * event says how its answer is to be drawn, and the timeline carries that decision
   * to this function; a result nobody said to chart is a table however chartable it
   * looks.
   */
  describe("the chart surface comes from the answer's presentation", () => {
    const SPEC = { type: "bar", x: "id", y: ["total"], caption: "Total by id." } as const;

    test("an answer recorded as a chart hydrates the charts surface, carrying its spec", () => {
      const hydrated = hydrateAgentArtifact(payload(), SPEC);

      expect(hydrated?.surface).toBe("charts");
      expect(hydrated?.chartSpec).toEqual(SPEC);
      // A chart is drawn from rows, not from a plan, so nothing is sent to the
      // explain view alongside it.
      expect(hydrated?.explainPlan).toBeNull();
    });

    test("a chart-shaped result whose answer said table renders as a table", () => {
      // The rows below are exactly what the inference in `DataCharts` would happily
      // chart. The run said table, so the app shows a table: this is the rule that
      // stops the surface being guessed from the data's shape.
      const hydrated = hydrateAgentArtifact(payload());

      expect(hydrated?.surface).toBe("results");
      expect(hydrated?.chartSpec).toBeNull();
    });

    test("an artifact shown without any answer behind it is unaffected", () => {
      // Every existing caller passes no spec, and asks for what it always got.
      const hydrated = hydrateAgentArtifact(payload({ operationId: "sql.explain.estimate" }));

      expect(hydrated?.surface).toBe("results");
      expect(hydrated?.chartSpec).toBeNull();
    });
  });

  test("a payload without a readable result is refused rather than rendered empty", () => {
    expect(hydrateAgentArtifact(payload({ result: null }))).toBeNull();
    expect(hydrateAgentArtifact(payload({ result: { rows: "nope", fields: [] } }))).toBeNull();
    expect(hydrateAgentArtifact(payload({ runId: 42 }))).toBeNull();
    expect(hydrateAgentArtifact(payload({ correlationId: null }))).toBeNull();
    expect(hydrateAgentArtifact(payload({ operationId: undefined }))).toBeNull();
    expect(hydrateAgentArtifact("not an object")).toBeNull();
    expect(hydrateAgentArtifact(null)).toBeNull();
  });
});

/**
 * The rail renders no result surface of its own (#329 T11).
 *
 * Asserted on the source rather than on one render, because a rendered assertion only
 * proves that the paths a test exercised built no grid. The claim is about the
 * modules: nothing under `src/components/agent/` may reach for the components that
 * render results or hold statements, so a later change that puts a grid inside the
 * rail fails here rather than shipping a second one to keep correct.
 */
describe("the agent rail's module boundary", () => {
  // Anchored to this file rather than to process.cwd(), so the scan is correct whoever launches it.
  const AGENT_DIR = path.resolve(import.meta.dir, "../../..", "src/components/agent");
  const RAIL_MODULES = [
    "AgentHistory.tsx",
    "AgentRail.tsx",
    // The three the 2026-08-21 redesign split out of `AgentRail.tsx`, plus the module
    // holding what it and the answer card both render. They are listed for the same
    // reason the rail is: what may not reach a rail module may not reach a module the
    // rail renders, and a card that pulled in the grid would be a grid in the rail.
    "AnswerCard.tsx",
    // The connection dialog's AI access panel (#3632): no rail module, but in this tree, so scanned with it.
    "ConnectionAiAccess.tsx",
    "ConsentCard.tsx",
    // The model and its context window, drawn under the safety strip (#3883).
    "ModelWindowLine.tsx",
    "SafetyStrip.tsx",
    // The one conversation that replaces the rail (#3891).
    "AgentPanel.tsx",
    "Composer.tsx",
    "Conversation.tsx",
    "ConversationList.tsx",
    "FirstOpen.tsx",
    "PanelFrame.tsx",
    "PermissionMenu.tsx",
    "Turn.tsx",
    "WindowNotice.tsx",
    "WorkingLine.tsx",
    "agent-target.ts",
    "conversation-memory.ts",
    "conversation-store.ts",
    "conversation-turns.ts",
    "conversation-wire.ts",
    "permissions.ts",
    "result-rows.ts",
    "use-agent-shell.ts",
    "use-conversation.ts",
    "use-follow-end.ts",
    "use-now.ts",
    "use-spoken-status.ts",
    "copy.ts",
    "failure-copy.ts",
    "fold-turn.ts",
    "AnswerText.tsx",
    "Fold.tsx",
    "Notice.tsx",
    "QueryCard.tsx",
    "ResultCard.tsx",
    "StepsLine.tsx",
    "result-columns.ts",
    "hydration.ts",
    "rail-parts.tsx",
    "timeline.ts",
    "turn-attachments.ts",
    "turn-notes.ts",
    "turn-queries.ts",
    "turn-steps.ts",
    "turn.ts",
    "use-agent-artifact.ts",
    "use-agent-prefill.ts",
    "use-agent-run.ts",
    "use-model-window.ts",
  ];
  const FORBIDDEN = [
    "@/components/ResultsGrid",
    // The grid's body, which the published grid renders: a rail module may not reach the grid by it either.
    "@/components/results-grid/ResultsGridView",
    "@/components/QueryEditor",
    "@/components/DataCharts",
    // The barrel too: it re-exports BottomPanel, which is where the grid lives, so a
    // rail module reaching it would pull one in without naming it.
    "@/components/studio",
    "monaco",
  ];

  // Static AND dynamic: a lazy `import("@/components/ResultsGrid")` would put a grid in
  // the rail just as surely as a top-level one, so both forms are read.
  const specifiersOf = (source: string): string[] =>
    [...source.matchAll(/(?:from|import|require)\s*\(?\s*"([^"]+)"/g)].map((match) => match[1]);

  test("the scan reads every form an import can take", () => {
    // A positive control: without it, a typo in the pattern makes the assertion below
    // pass by matching nothing at all.
    const fixture = [
      'import { Grid } from "@/components/ResultsGrid";',
      'const lazy = await import("@/components/QueryEditor");',
      'const cjs = require("monaco-editor");',
      'const nested = dynamic(() => import("@/components/DataCharts"));',
    ].join("\n");

    expect(specifiersOf(fixture)).toEqual([
      "@/components/ResultsGrid",
      "@/components/QueryEditor",
      "monaco-editor",
      "@/components/DataCharts",
    ]);
  });

  test("no module under src/components/agent imports a grid, an editor or a chart", () => {
    for (const moduleName of RAIL_MODULES) {
      const specifiers = specifiersOf(fs.readFileSync(path.join(AGENT_DIR, moduleName), "utf8"));
      for (const forbidden of FORBIDDEN) {
        expect(specifiers.filter((specifier) => specifier.includes(forbidden))).toEqual([]);
      }
    }
  });

  test("the list it scans is the whole tree, so a module added later cannot slip past it", () => {
    // Recursive: a subdirectory would otherwise satisfy a flat listing while going
    // unscanned, which is the same drift the list itself exists to catch.
    const present = fs
      .readdirSync(AGENT_DIR, { recursive: true, encoding: "utf8" })
      .filter((entry) => entry.endsWith(".ts") || entry.endsWith(".tsx"));

    expect([...present].sort()).toEqual([...RAIL_MODULES].sort());
  });
});
