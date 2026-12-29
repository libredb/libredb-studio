/**
 * The published embedded workspace's sidebar draws no control the workspace cannot act on (#3743), the rule the
 * toolbar's Save button already follows (U7): the connections are the host's `connections` prop, so there is no New
 * connection control, and with `features.schemaDiagram` off there is no Show ERD Diagram control, whose diagram the
 * workspace then never mounts.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts) with an object tree, so its catalog entry offers the
 * diagram, no engine id of Studio's. The query editor and the panel library are replaced as
 * embedded-dialog-statement.test.tsx replaces them; everything between the published props and the sidebar is real.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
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

const PLANTED = plantedSqlEngine();
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceConnection, WorkspaceFeatures } from "@/exports/workspace";

/** The planted capabilities with an object tree, which the diagram control needs beside the catalog's offer. */
const CAPABILITIES = {
  ...PLANTED.capabilities,
  supportsObjectTree: true,
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
} as unknown as typeof PLANTED.capabilities;

const CONNECTION: WorkspaceConnection = {
  id: "p1",
  name: "DB One",
  type: PLANTED.engine.id,
  capabilities: CAPABILITIES,
};

afterEach(() => {
  cleanup();
});

/** The workspace over the one planted connection with `features`, once it has connected. */
async function renderWorkspace(features?: WorkspaceFeatures) {
  await act(async () => {
    render(
      <StudioWorkspace
        connections={[CONNECTION]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={async () => []}
        onObjectsFetch={{ listContainers: async () => [], countObjects: async () => ({}), listObjects: async () => [] }}
        features={features}
      />,
    );
  });
  await screen.findByText("Connected");
  // The header's other active-connection control, so the sidebar's header is drawn for the open connection.
  await screen.findByRole("button", { name: "Read the objects again" });
}

describe("the embedded workspace's sidebar", () => {
  test("draws no New connection control: the connections are the host's", async () => {
    await renderWorkspace();

    expect(screen.queryByRole("button", { name: "New connection" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add Connection" })).toBeNull();
  });

  test("draws no Show ERD Diagram control with the schemaDiagram feature off", async () => {
    await renderWorkspace({ schemaDiagram: false });

    expect(screen.queryByTitle("Show ERD Diagram")).toBeNull();
  });

  test("control: draws Show ERD Diagram with the schemaDiagram feature on", async () => {
    await renderWorkspace();

    expect(screen.getByTitle("Show ERD Diagram")).toBeDefined();
  });
});
