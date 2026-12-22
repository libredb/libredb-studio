/**
 * What the published embedded workspace records and offers around a run (#3741, #3744): each run whose answer it
 * showed, run or confirmed, succeeded or failed, enters the browser's query history with the entry the standalone editor
 * writes, so the History tab lists it; the Explain tab is not drawn, since a plan is asked of Studio's server and the host's
 * `onQueryExecute` carries no plan request; and no run invites the user to star the project, since a host that mounts
 * its own sonner Toaster would show that invitation inside its product.
 *
 * The query editor double writes the case's text through `onContentChange`, and the run is the toolbar's RUN button.
 * sonner is the shared mock (tests/helpers/mock-sonner.ts), so every toast the workspace raises is read here.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { mockToastDefault } from "../../helpers/mock-sonner";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";

setupMonacoMock();
setupFramerMotionMock();

/** The text the editor double writes on its next click. */
let nextText = "";
/** The props the workspace handed its query editor on its latest render. */
let editorProps: Record<string, unknown> = {};

// The editor and the panel library are replaced as embedded-statement-verdict.test.tsx replaces them: Monaco and
// `react-resizable-panels` are hostile to happy-dom. Everything between the published props and the panels is real.
mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    QueryEditor: (props: Record<string, unknown> & { onContentChange?: (value: string) => void }) => {
      editorProps = props;
      return React.createElement(
        "button",
        { "data-testid": "query-editor", onClick: () => props.onContentChange?.(nextText) },
        "editor",
      );
    },
  };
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

// The library's build carries the packages the distribution lists, PostgreSQL's among them (the type of this file's
// connection), so `LIBRARY_CATALOG` serves their engines; StudioWorkspace is imported after the mock and dynamically,
// for the reason embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze(publishedLibraryPackageEngines()),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceConnection, WorkspaceObjectReader, WorkspaceQueryResult } from "@/exports/workspace";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { QueryHistoryItem } from "@/lib/types";
import { storage } from "@/lib/storage";
import { STAR_PROMPT_QUERY_THRESHOLD } from "@/lib/community/star-prompt";

/** A connection whose host declares that it explains, in a format named at run time. */
const capabilities = {
  queryLanguage: "sql",
  supportsExplain: true,
  explainFormat: `acme-plan-${crypto.randomUUID()}`,
} as unknown as ProviderCapabilities;
const CONNECTION: WorkspaceConnection = { id: "host-conn-1", name: "Acme", type: "postgres", capabilities };

/** A host that answers every object read with nothing. */
const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

/** The host's failure sentence for any statement that names `broken`, generated at run time. */
const FAILURE = `relation "broken" does not exist (${crypto.randomUUID()})`;
const COUNT_KEY = "libredb_star_prompt_query_count";

const realFetch = globalThis.fetch;
let requested: string[] = [];
let ran: string[] = [];

beforeEach(() => {
  localStorage.clear();
  mockToastDefault.mockClear();
  ran = [];
  requested = [];
  editorProps = {};
  globalThis.fetch = mock(async (url: string | URL) => {
    requested.push(new URL(String(url), "http://localhost:3000").pathname);
    return Response.json({ error: "no route here" }, { status: 404 });
  }) as never;
});

// The embedded shell reads and runs through its host: a request to a route would be a defect.
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  expect(requested).toEqual([]);
});

function workspace() {
  return (
    <StudioWorkspace
      connections={[CONNECTION]}
      onQueryExecute={async (_connectionId: string, sql: string): Promise<WorkspaceQueryResult> => {
        ran.push(sql);
        if (sql.includes("broken")) throw new Error(FAILURE);
        return { rows: [{ id: 1 }, { id: 2 }], fields: ["id"], rowCount: 2, executionTime: 7 };
      }}
      onSchemaFetch={async () => []}
      onObjectsFetch={reader}
    />
  );
}

/** Writes `text` into the active tab through the editor double and presses RUN. */
function run(text: string): void {
  nextText = text;
  fireEvent.click(screen.getByTestId("query-editor"));
  fireEvent.click(screen.getByRole("button", { name: /RUN/ }));
}

/** Presses the safety dialog's confirm control and waits for it to close. */
async function proceed(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: /Execute Query/ }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
}

/** Waits until the host has been asked `count` statements and the toolbar offers RUN again. */
async function settled(count: number): Promise<void> {
  await waitFor(() => expect(ran).toHaveLength(count));
  await screen.findByRole("button", { name: /RUN/ });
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

describe("the embedded workspace's history, plan and invitation", () => {
  test("every run it hands its host enters history with the standalone entry, and the History tab lists them", async () => {
    render(workspace());
    await screen.findByTestId("query-editor");

    run("SELECT id FROM items");
    await waitFor(() => expect(ran).toEqual(["SELECT id FROM items"]));
    run("SELECT id FROM broken");
    await waitFor(() => expect(document.body.textContent).toContain(FAILURE));
    // A statement the safety dialog asks about runs on Proceed, through the confirmed path, and is recorded there.
    run("DELETE FROM items");
    await proceed();
    await waitFor(() => expect(ran).toHaveLength(3));
    run("DELETE FROM broken");
    await proceed();
    await waitFor(() => expect(ran).toHaveLength(4));
    await waitFor(() => expect(storage.getHistory()).toHaveLength(4));

    const shape = (item: QueryHistoryItem) => ({
      connectionId: item.connectionId,
      connectionName: item.connectionName,
      tabName: item.tabName,
      query: item.query,
      status: item.status,
      rowCount: item.rowCount,
      errorMessage: item.errorMessage,
      kind: item.kind,
    });
    const common = {
      connectionId: CONNECTION.id,
      connectionName: CONNECTION.name,
      tabName: "Query 1",
      kind: undefined,
    };
    // Newest first, as the store holds them.
    expect(storage.getHistory().map(shape)).toEqual([
      { ...common, query: "DELETE FROM broken", status: "error", rowCount: undefined, errorMessage: FAILURE },
      { ...common, query: "DELETE FROM items", status: "success", rowCount: 2, errorMessage: undefined },
      { ...common, query: "SELECT id FROM broken", status: "error", rowCount: undefined, errorMessage: FAILURE },
      { ...common, query: "SELECT id FROM items", status: "success", rowCount: 2, errorMessage: undefined },
    ]);
    for (const item of storage.getHistory()) {
      expect(typeof item.id).toBe("string");
      expect(item.executedAt).toBeInstanceOf(Date);
      expect(item.executionTime).toBeGreaterThanOrEqual(0);
    }
    expect(storage.getHistory()[3].executionTime).toBe(7);

    fireEvent.click(screen.getByRole("button", { name: /^History$/ }));
    await screen.findByText("Showing 4 executions");
    expect(screen.getAllByText("SELECT id FROM items").length).toBeGreaterThan(0);
    expect(screen.getAllByText("DELETE FROM broken").length).toBeGreaterThan(0);
  });

  test("the Explain tab and the editor's Explain entry are withheld for a connection that explains", async () => {
    render(workspace());
    await screen.findByTestId("query-editor");

    const labels = panelTabLabels();
    expect(labels).toContain("History");
    expect(labels).toContain("Results");
    expect(labels).not.toContain("Explain");
    expect(screen.queryByTestId("bottom-panel-tab-explain")).toBeNull();
    expect(editorProps.onExplain).toBeUndefined();
  });

  test("a successful run with the star counter one short of its threshold raises no invitation and counts nothing", async () => {
    localStorage.setItem(COUNT_KEY, String(STAR_PROMPT_QUERY_THRESHOLD - 1));
    render(workspace());
    await screen.findByTestId("query-editor");

    // The success arm settles the tab and would raise the invitation in one synchronous block, so a run is over once
    // the host has been asked and RUN is offered again.
    run("SELECT id FROM items");
    await settled(1);
    run("DELETE FROM items");
    await proceed();
    await settled(2);

    const messages = mockToastDefault.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(messages.filter((message) => message.includes("star on GitHub"))).toEqual([]);
    expect(localStorage.getItem(COUNT_KEY)).toBe(String(STAR_PROMPT_QUERY_THRESHOLD - 1));
  });
});
