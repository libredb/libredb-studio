/**
 * `features.charts` of the published embedded workspace (#3702): on, as by default, the results panel offers its Charts
 * tab and the Dashboard tab, which draws the charts saved from it; off, it draws neither and keeps every other tab, and
 * a host that turns it off while one of the two is open is shown the results view.
 *
 * The editor and the panel library are replaced as embedded-history-explain-star.test.tsx replaces them, and the chart
 * view by a marker, since its own module brings the charting library and no case here reads a chart. Everything between
 * the published props and the panel's tab strip is real.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";

setupMonacoMock();
setupFramerMotionMock();

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return { QueryEditor: () => React.createElement("div", { "data-testid": "query-editor" }, "editor") };
});

mock.module("@/components/DataCharts", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return { DataCharts: () => React.createElement("div", { "data-testid": "data-charts" }, "charts") };
});

mock.module("@/components/ui/resizable", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizablePanel: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizableHandle: () => React.createElement("div", null),
  };
});

mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze(publishedLibraryPackageEngines()),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceConnection, WorkspaceFeatures, WorkspaceObjectReader } from "@/exports/workspace";

const CONNECTION: WorkspaceConnection = { id: "host-conn-1", name: "Acme", type: "postgres" };
const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

const realFetch = globalThis.fetch;
let requested: string[] = [];

beforeEach(() => {
  localStorage.clear();
  requested = [];
  globalThis.fetch = mock(async (url: string | URL) => {
    requested.push(new URL(String(url), "http://localhost:3000").pathname);
    return Response.json({ error: "no route here" }, { status: 404 });
  }) as never;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  expect(requested).toEqual([]);
});

function workspace(features?: WorkspaceFeatures) {
  return (
    <StudioWorkspace
      connections={[CONNECTION]}
      onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
      onSchemaFetch={async () => []}
      onObjectsFetch={reader}
      features={features}
    />
  );
}

/** The bottom panel's tab strip buttons, by their visible labels. */
function panelTabLabels(): string[] {
  const history = screen.getByRole("button", { name: /^History$/ });
  const strip = history.parentElement;
  if (strip === null) throw new Error("the History tab has no strip");
  return within(strip)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "");
}

const WITHOUT_CHARTS = ["Results", "History", "Saved", "Pivot", "Docs", "Diff"];
/** What the results view draws while the tab has no result, which no other view of the panel draws. */
const RESULTS_EMPTY = "Execute a query or check history";

describe("features.charts of the embedded workspace", () => {
  test.each<[string, WorkspaceFeatures | undefined]>([
    ["no features", undefined],
    ["features without charts", {}],
    ["charts set to true", { charts: true }],
  ])("with %s, the panel offers the Charts and Dashboard tabs", async (_case, features) => {
    render(workspace(features));
    await screen.findByTestId("query-editor");
    expect(panelTabLabels()).toEqual(["Results", "History", "Saved", "Charts", "Pivot", "Docs", "Diff", "Dashboard"]);
  });

  test("set to false, the panel draws neither tab and keeps every other", async () => {
    render(workspace({ charts: false }));
    await screen.findByTestId("query-editor");
    expect(panelTabLabels()).toEqual(WITHOUT_CHARTS);
    expect(screen.getByText(RESULTS_EMPTY)).toBeTruthy();
  });

  test.each([
    ["Charts", () => screen.findByTestId("data-charts")],
    ["Dashboard", () => screen.findByText("No saved charts yet")],
  ])("turned off while the %s tab is open, the panel shows the results view", async (tab, itsView) => {
    const view = render(workspace());
    await screen.findByTestId("query-editor");
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${tab}$`) }));
    const opened = await itsView();
    expect(screen.queryByText(RESULTS_EMPTY)).toBeNull();

    view.rerender(workspace({ charts: false }));
    expect(panelTabLabels()).toEqual(WITHOUT_CHARTS);
    expect(opened.isConnected).toBe(false);
    expect(screen.getByText(RESULTS_EMPTY)).toBeTruthy();
  });
});
