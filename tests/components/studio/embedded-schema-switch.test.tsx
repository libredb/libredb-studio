/**
 * The published embedded workspace's ER diagram while a newly chosen connection's schema read is out (#3762): the
 * adapter hands out only the objects of the open connection's own read, so from the render that switches the connection
 * on, the diagram shows its loading state and none of the previous connection's tables under the new connection's name.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts); no engine id of Studio's is named. The query editor and
 * the panel library are replaced as embedded-schema-read-failure.test.tsx replaces them, and the diagram's layout engine
 * as SchemaDiagram.test.tsx replaces it, so no worker starts; the diagram is wrapped only to record what each of its
 * renders is handed, and everything between the published props and the diagram's nodes is real. Every wait is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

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
mock.module("@/components/schema-diagram/layout-engine", () => ({
  createLayoutEngine: () => ({
    layout: (graph: { children: { id: string }[] }) =>
      Promise.resolve({ id: "root", children: graph.children.map((child, i) => ({ ...child, x: i * 100, y: 0 })) }),
    dispose: () => Promise.resolve(),
  }),
}));

/**
 * The table names the diagram was handed on each of its renders, in order, and whether that render was told a read is
 * out. The real diagram draws every one; the wrapper only writes down what it receives, so a render that commits the
 * previous connection's tables, or its empty state, for a single frame is seen even though a later render replaces it.
 */
const diagramRenders: { names: string[]; loading: boolean | undefined }[] = [];
const { SchemaDiagram: RealSchemaDiagram } = await import("@/components/SchemaDiagram");
mock.module("@/components/SchemaDiagram", () => ({
  SchemaDiagram: (props: Parameters<typeof RealSchemaDiagram>[0]) => {
    diagramRenders.push({ names: props.schema.map((object) => object.name), loading: props.isLoadingSchema });
    return <RealSchemaDiagram {...props} />;
  },
}));

const PLANTED = plantedSqlEngine();
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderCapabilities } from "@/lib/db/types";

// The host declares an object tree, which is what offers the diagram (`offersSchemaDiagram`), and a relation kind, which
// is what the diagram draws.
const capabilities = {
  ...PLANTED.capabilities,
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
} as ProviderCapabilities;
delete capabilities.supportsObjectTree;
const FIRST: WorkspaceConnection = { id: "p1", name: "DB One", type: PLANTED.engine.id, capabilities };
const SECOND: WorkspaceConnection = { id: "p2", name: "DB Two", type: PLANTED.engine.id, capabilities };

const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

/** A table of `name` at `["app", name]` with one integer key column. */
function table(name: string): DetailedObject {
  return {
    name,
    kind: "table",
    path: ["app", name],
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
  } as unknown as DetailedObject;
}

/** One schema read the host has not answered yet, which the case answers when it chooses. */
interface PendingRead {
  readonly id: string;
  readonly answer: (objects: DetailedObject[]) => void;
}

/** A host whose every `onSchemaFetch` waits in `reads` until the case answers it. */
function pendingHost() {
  const reads: PendingRead[] = [];
  const onSchemaFetch = (id: string) =>
    new Promise<readonly DetailedObject[]>((answer) => {
      reads.push({ id, answer });
    });
  return { reads, onSchemaFetch };
}

async function renderWorkspace(onSchemaFetch: (id: string) => Promise<readonly DetailedObject[]>) {
  await act(async () => {
    render(
      <StudioWorkspace
        connections={[FIRST, SECOND]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={onSchemaFetch}
        onObjectsFetch={reader}
      />,
    );
  });
}

/** Opens the ER diagram from the sidebar and waits for its code-split chunk to draw. */
async function openDiagram() {
  await act(async () => {
    fireEvent.click(screen.getByTitle("Show ERD Diagram"));
  });
  await screen.findByRole("button", { name: "Close schema diagram" });
}

/** The sidebar's row of the connection named `name`. */
function connectionRow(name: string): HTMLElement {
  const label = screen.getByText(name, { selector: "span[title]" });
  const row = label.closest('[role="button"]');
  if (!(row instanceof HTMLElement)) throw new Error(`the sidebar shows no row for ${name}`);
  return row;
}

/** Answers `read` inside `act`, so every state write it makes is flushed before the case reads the page. */
async function answer(read: PendingRead | undefined, objects: DetailedObject[]) {
  if (read === undefined) throw new Error("the host was asked for no such read");
  await act(async () => {
    read.answer(objects);
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  diagramRenders.length = 0;
});

describe("the embedded workspace's ER diagram while a new connection's read is out (#3762)", () => {
  test("draws none of the previous connection's tables, and its loading state, until the new read answers", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch);
    await answer(reads[0], [table("alpha_orders")]);
    await openDiagram();
    expect((await screen.findAllByText("alpha_orders")).length).toBeGreaterThan(0);

    expect(diagramRenders.at(-1)?.names).toEqual(["alpha_orders"]);

    diagramRenders.length = 0;
    await act(async () => {
      fireEvent.click(connectionRow(SECOND.name));
    });
    expect(reads.map((read) => read.id)).toEqual(["p1", "p2"]);
    // Every render of the diagram since the click, the one that switched the connection included, is handed none of the
    // previous connection's tables, and none is handed an empty list with no read out, which draws "No objects to draw"
    // for a frame before the loading state.
    expect(diagramRenders.length).toBeGreaterThan(0);
    expect(diagramRenders.filter(({ names }) => names.includes("alpha_orders"))).toEqual([]);
    expect(diagramRenders.filter(({ names, loading }) => names.length === 0 && loading !== true)).toEqual([]);

    expect(screen.queryAllByText("alpha_orders")).toEqual([]);
    expect(screen.queryByTestId("diagram-empty")).toBeNull();
    expect(screen.getByText("Generating ERD Diagram...")).toBeTruthy();

    await answer(reads[1], [table("beta_items")]);
    expect((await screen.findAllByText("beta_items")).length).toBeGreaterThan(0);
    expect(screen.queryAllByText("alpha_orders")).toEqual([]);
    expect(diagramRenders.filter(({ names }) => names.includes("alpha_orders"))).toEqual([]);
    expect(diagramRenders.at(-1)).toEqual({ names: ["beta_items"], loading: false });
  });
});
