/**
 * The places outside the editor that lead to the agent (#3892), each drawn by the real component from an optional
 * handler: the failed query, the results, the plan and the command palette. The editor's are in QueryEditor.test.tsx and
 * the object tree's in object-tree-row-actions.test.ts.
 */
import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import type { ComponentProps } from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { BottomPanel } from "@/components/studio/BottomPanel";
import type { AgentArtifactHydration } from "@/components/agent/hydration";
import type { QueryResult } from "@/lib/types";
import { costedPlan } from "../helpers/costed-plans";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";

afterEach(cleanup);

type Panel = ComponentProps<typeof BottomPanel>;
const ENTRY = /^(Ask about this result|Fix with agent|Make it faster)$/;
const ROWS: QueryResult = { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 3 };
const NO_ROWS: QueryResult = { ...ROWS, rows: [], rowCount: 0 };

function panel(overrides: Partial<Panel>, withAgent = true) {
  const pressed: string[] = [];
  const view = render(
    <BottomPanel
      mode="results"
      onSetMode={() => {}}
      result={null}
      explainPlan={undefined}
      resultQuery={undefined}
      runError={undefined}
      schema={[]}
      schemaContext="[]"
      activeConnection={null}
      metadata={null}
      offersAiDescribe={false}
      historyKey={0}
      savedKey={0}
      maskingEnabled={false}
      onToggleMasking={undefined}
      userRole="admin"
      maskingConfig={{
        enabled: false,
        patterns: [],
        roleSettings: { admin: { canToggle: true, canReveal: true }, user: { canToggle: false, canReveal: false } },
      }}
      editingEnabled={false}
      pendingChanges={[]}
      onCellChange={() => {}}
      onApplyChanges={() => {}}
      onDiscardChanges={() => {}}
      onLoadQuery={() => {}}
      onLoadMore={undefined}
      isLoadingMore={false}
      onExportResults={() => {}}
      onCopyResults={() => {}}
      {...(withAgent
        ? {
            onFixWithAgent: () => pressed.push("fix"),
            onMakeFaster: () => pressed.push("faster"),
            onAskAboutResult: () => pressed.push("result"),
          }
        : {})}
      {...overrides}
    />,
  );
  const entries = () => view.queryAllByRole("button").filter((button) => ENTRY.test(button.textContent!.trim()));
  return { view, pressed, entries, labels: () => entries().map((button) => button.textContent!.trim()) };
}

const HYDRATED: AgentArtifactHydration = {
  surface: "results",
  runId: "arun_1",
  correlationId: "corr_1",
  operationId: "sql.query.read",
  result: ROWS,
  explainPlan: null,
  chartSpec: null,
  maskingExemptColumns: undefined,
};
const PLAN = { mode: "explain", explainPlan: costedPlan("samplePlan") } as const;
/** What an engine that reports no costs draws. */
const TREE = { root: { label: "Query Plan", children: [{ label: "SCAN employee", children: [] }] }, raw: [{ id: 3 }] };

describe("the bottom panel", () => {
  test.each<[string, Partial<Panel>, string, string]>([
    ["a failed query", { runError: "no such table" }, "Fix with agent", "fix"],
    ["a result", { result: ROWS, resultQuery: "SELECT 1" }, "Ask about this result", "result"],
    ["a result without rows", { result: NO_ROWS, resultQuery: "SELECT 1" }, "Ask about this result", "result"],
  ])("%s has its entry, once, and draws none without a handler", (_name, shown, label, call) => {
    const { entries, labels, pressed } = panel(shown);
    expect(labels()).toEqual([label]);
    fireEvent.click(entries()[0]);
    expect(pressed).toEqual([call]);
    cleanup();
    expect(panel(shown, false).labels()).toEqual([]);
  });

  test("a script that stopped has the fix beside its error, over the rows of its earlier queries", () => {
    const script = { runError: "Statement 2 of 2 failed", result: ROWS, resultQuery: "SELECT 1; SELEC" };
    expect(panel(script).labels()).toEqual(["Fix with agent", "Ask about this result"]);
  });

  test("a plan has its entry in every view of it", async () => {
    const { view, entries, labels, pressed } = panel(PLAN);
    await waitFor(() => expect(labels()).toEqual(["Make it faster"]));
    fireEvent.click(view.getByRole("button", { name: "raw" }));
    expect(labels()).toEqual(["Make it faster"]);
    fireEvent.click(entries()[0]);
    expect(pressed).toEqual(["faster"]);
    cleanup();

    const without = panel(PLAN, false);
    await waitFor(() => expect(without.view.getByRole("button", { name: "raw" })).toBeTruthy());
    expect(without.labels()).toEqual([]);
  });

  test("the plan of an engine that reports no costs has it too, and no plan has none", async () => {
    const tree = panel({ mode: "explain", explainPlan: TREE });
    await waitFor(() => expect(tree.labels()).toEqual(["Make it faster"]));
    cleanup();
    const none = panel({ mode: "explain" });
    await waitFor(() => expect(none.view.getByText("No execution plan")).toBeTruthy());
    expect(none.labels()).toEqual([]);
  });

  test("rows and a plan that the agent read are not asked about: no query of the tab brought them", async () => {
    expect(panel({ agentArtifact: HYDRATED, resultQuery: "SELECT 1" }).labels()).toEqual([]);
    cleanup();
    const plan = costedPlan("samplePlan") as AgentArtifactHydration["explainPlan"];
    const { view, labels } = panel({ ...PLAN, agentArtifact: { ...HYDRATED, surface: "explain", explainPlan: plan } });
    await waitFor(() => expect(view.getByRole("button", { name: "raw" })).toBeTruthy());
    expect(labels()).toEqual([]);
  });

  test("rows whose query is not known are not asked about", () => {
    expect(panel({ result: ROWS }).labels()).toEqual([]);
  });
});

test("a press hands the host no event", () => {
  const onFixWithAgent = mock((..._args: unknown[]) => {});
  const { entries } = panel({ runError: "no", onFixWithAgent });
  fireEvent.click(entries()[0]);
  expect(onFixWithAgent.mock.calls).toEqual([[]]);
});
