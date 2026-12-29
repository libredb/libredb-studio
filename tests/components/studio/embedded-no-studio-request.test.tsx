/**
 * The published embedded workspace sends no request of its own (#3739). A host serves none of Studio's routes, so
 * `fetch` answers every request with a 404 page here, as the host measured in the issue did, and no case may send one.
 *
 * Two surfaces used to: a relation row's Profile Table or Profile View posted `/api/db/profile`, and the Docs tab's AI
 * Describe posted `/api/ai/describe-schema`. The workspace offers neither to this host, which declares no profile reader
 * (embedded-object-profile.test.tsx is the host that does, #3750) and gives no `onDescribeSchema`
 * (embedded-describe-schema.test.tsx is the host that does), so this file opens every bottom tab and chooses every item a relation row's menu draws, and counts the requests. The tab case counts what
 * each view sends when it opens; it presses no control inside a view.
 *
 * The engine is planted (tests/helpers/generator-engine.ts); no engine id of Studio's is named. The query editor and the
 * panel library are replaced as embedded-object-tree.test.tsx replaces them; everything between the published props and
 * the surfaces is real. The row menu is a Radix context menu that does not reopen within one mount (measured in
 * embedded-source.test.tsx), so each item is chosen in a case of its own.
 */
// oxlint-disable no-await-in-loop -- each gesture waits for the one before it to settle, in one mount.
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { plantedEngineId } from "../../helpers/generator-engine";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

setupMonacoMock();
setupFramerMotionMock();

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return { QueryEditor: () => React.createElement("div", { "data-testid": "query-editor" }) };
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

const PLANTED = plantedEngineId();
const plantedEntry = plantedClientCatalog([PLANTED]).client.engines.find((engine) => engine.id === PLANTED);
if (plantedEntry === undefined) throw new Error(`the planted client catalog holds no entry of ${PLANTED}`);
mock.module("@/workspace/library-package-engines", () => ({ LIBRARY_PACKAGE_ENGINES: Object.freeze([plantedEntry]) }));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceObjectReader } from "@/exports/workspace";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderCapabilities } from "@/lib/db/types";

/** Two relation kinds, so the row menu is walked for each, and row writes on the table, so it offers Test Data. */
const capabilities = {
  queryLanguage: "sql",
  supportsTestDataGeneration: true,
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true, acceptsRowWrites: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views", hasColumns: true },
  ],
} as unknown as ProviderCapabilities;

/** The relation `name` of `kind` at `["app", name]` with one integer key column, as the host's reading holds it. */
function relation(name: string, kind: string): DetailedObject {
  return {
    name,
    kind,
    path: ["app", name],
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
  } as unknown as DetailedObject;
}

/** The host's schema reading holds both objects, so a profiler would have an object to profile. */
const OBJECTS = [relation("orders", "table"), relation("order_totals", "view")];

const reader: WorkspaceObjectReader = {
  listContainers: async () => [{ path: ["app"], level: 0, name: "app", isSessionDefault: true }],
  countObjects: async () => ({ table: { count: 1 }, view: { count: 1 } }),
  listObjects: async (_id, _container, kind) =>
    OBJECTS.filter((object) => object.kind === kind).map(({ name, kind: objectKind, path }) => ({
      name,
      kind: objectKind,
      path,
    })),
};

const realFetch = globalThis.fetch;

/** Every request the page sends, by method and pathname, each answered with the host's 404 page. */
function installFetch(): string[] {
  const sent: string[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url instanceof Request ? url.url : url), "http://localhost:3000").pathname;
    sent.push(`${init?.method ?? "GET"} ${path}`);
    return new Response("<!DOCTYPE html><title>404</title>", { status: 404, headers: { "Content-Type": "text/html" } });
  }) as unknown as typeof fetch;
  return sent;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  cleanup();
  localStorage.clear();
});

/** The workspace with every feature on, over one connection whose schema reading holds both objects. */
async function renderWorkspace() {
  await act(async () => {
    render(
      <StudioWorkspace
        connections={[{ id: "host-conn-1", name: "Adopter DB", type: PLANTED as never, capabilities }]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={async () => OBJECTS}
        onObjectsFetch={reader}
        onSaveQuery={async () => {}}
        features={{ codeGenerator: true, testDataGenerator: true, schemaDiagram: true, dataImport: true }}
      />,
    );
  });
}

/** Lets every effect and every promise the last gesture started settle. */
async function settle() {
  for (let pass = 0; pass < 5; pass += 1) await act(async () => {});
}

/** Opens both folders of the session-default container and waits for their rows. */
async function openTree() {
  await screen.findByRole("treeitem", { name: /Tables/ });
  await userEvent.click(screen.getByRole("treeitem", { name: /Tables/ }));
  await screen.findByRole("treeitem", { name: /^orders/ });
  await userEvent.click(screen.getByRole("treeitem", { name: /Views/ }));
  await screen.findByRole("treeitem", { name: /^order_totals/ });
}

function menuItems(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

/** Each relation row and every item its menu draws: no Profile item, since this host declares no profile reader. */
const ROWS = [
  {
    row: "orders",
    kind: "table",
    items: ["Generate Query", "Generate Count Query", "Generate Code", "Generate Test Data"],
  },
  { row: "order_totals", kind: "view", items: ["Generate Query", "Generate Count Query", "Generate Code"] },
] as const;

/**
 * A text each bottom tab's own view draws once it has mounted. The tab case waits for it before the next click, since
 * several views load lazily and a tab left before its view mounts would count none of that view's requests.
 */
const LANDMARKS: Record<string, string> = {
  Results: "Ready to query",
  History: "No history items found",
  Saved: "This workspace's host saves queries without listing them here, so none are shown.",
  Charts: "No data to visualize",
  Pivot: "Execute a query to create pivot tables",
  Docs: "Database Docs",
  Diff: "Select source and target to compare schemas",
  Dashboard: "No saved charts yet",
};

describe("the embedded workspace sends no request of its own", () => {
  test("opening every bottom tab sends nothing, and the Docs tab offers no AI Describe", async () => {
    const sent = installFetch();
    await renderWorkspace();
    await screen.findByText("Connected");
    const strip = (await screen.findByRole("button", { name: /^Diff$/ })).parentElement;
    if (strip === null) throw new Error("the bottom panel draws no tab strip");
    const tabs = within(strip)
      .getAllByRole("button")
      .map((tab) => (tab.textContent ?? "").trim());
    expect(tabs).toContain("Docs");

    for (const name of tabs) {
      await act(async () => {
        fireEvent.click(within(strip).getByRole("button", { name }));
      });
      await settle();
      const landmark = LANDMARKS[name];
      if (landmark === undefined) throw new Error(`no landmark is recorded for the ${name} tab`);
      await screen.findByText(landmark);
      if (name === "Docs") expect(screen.queryByText("AI Describe")).toBeNull();
    }

    expect(sent).toEqual([]);
  });

  for (const { row, kind, items } of ROWS) {
    test(`a ${kind} row's menu offers no Profile item`, async () => {
      installFetch();
      await renderWorkspace();
      await openTree();
      fireEvent.contextMenu(screen.getByRole("treeitem", { name: new RegExp(`^${row}`) }));
      expect(menuItems()).toEqual([...items]);
    });

    for (const item of items) {
      test(`choosing ${item} on a ${kind} row sends nothing`, async () => {
        const sent = installFetch();
        await renderWorkspace();
        await openTree();
        fireEvent.contextMenu(screen.getByRole("treeitem", { name: new RegExp(`^${row}`) }));
        await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: item }));
        await settle();
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
        expect(sent).toEqual([]);
      });
    }
  }
});
