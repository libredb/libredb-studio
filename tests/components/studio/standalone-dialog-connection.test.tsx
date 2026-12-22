import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { WorkspaceClaimValue } from "@/hooks/use-workspace-claim";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { plantedSqlEngine, withPlantedSqlWriting } from "../../helpers/planted-sql-engine";

/**
 * The standalone editor's dialogs and the connection they were opened on (#3805): the Test Data Generator, Create Table
 * and the Code Generator, opened for an address in the object tree, and Import, opened from the toolbar. The data
 * profiler's cases are standalone-profiler-connection.test.tsx.
 *
 * Two things change the connection under an open dialog: the command palette, which its shortcut opens over it, and
 * the managed list's refresh, which moves the editor to another connection when the server withdraws the open one. What
 * a dialog was opened for belongs to its connection, so the dialog closes then and the new connection is sent nothing.
 *
 * `Studio`, its connection manager, its query execution, the command palette and the dialogs are real, and the routes
 * are answered here. The sidebar is replaced to hand out the object actions its row menus call; the query editor and
 * the panel library are replaced as standalone-profiler-connection.test.tsx replaces them. The engine is planted, so no
 * engine Studio ships is named.
 */

setupMonacoMock();
setupFramerMotionMock();

let sidebarProps: Record<string, unknown> = {};
mock.module("@/components/sidebar", () => ({
  Sidebar: (props: Record<string, unknown>) => {
    sidebarProps = props;
    return null;
  },
  ConnectionsList: () => null,
}));
mock.module("@/components/QueryEditor", () => ({ QueryEditor: () => null }));
mock.module("@/components/ui/resizable", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizablePanel: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizableHandle: () => null,
  };
});

// Loaded after the registrations above: a static import is hoisted and would resolve the real module tree first.
const { default: Studio } = await import("@/components/Studio");

const PLANTED = plantedSqlEngine({ edit: withPlantedSqlWriting });

/** A connection the server lists, as the managed route answers it. */
const managed = (seedId: string, name: string) => ({
  id: `seed:${seedId}`,
  seedId,
  name,
  type: PLANTED.engine.id,
  managed: true,
  createdAt: new Date(0).toISOString(),
});
const ORDERS = managed("orders", "Orders");
const BILLING = managed("billing", "Billing");

const USERS = { name: "users", kind: "table", path: ["app", "users"] };
const COLUMNS = [{ name: "email", type: "text", nullable: false, isPrimary: false }];

/** What the managed route lists now; a case withdraws a connection by replacing it. */
let listed: ReturnType<typeof managed>[] = [];
/** Every statement the page sent to run: the connection it named, and the statement's first words. */
let ran: { connectionId: string | undefined; statement: string }[] = [];

/** Records a run and answers it with an empty result. */
async function answerRun(request: Request) {
  const { connectionId, sql } = (await request.json()) as { connectionId?: string; sql: string };
  ran.push({ connectionId, statement: sql.split(" ").slice(0, 2).join(" ") });
  return { json: { rows: [], fields: [], rowCount: 0, executionTime: 1 } };
}

beforeEach(() => {
  sidebarProps = {};
  listed = [ORDERS, BILLING];
  ran = [];
  mockGlobalFetch({
    "/api/auth/me": { json: { user: { username: "admin", role: "admin" } } },
    "/api/connections/policy": { json: { customConnections: true } },
    "/api/connections/managed": () => ({ json: { connections: listed } }),
    "/api/db/provider-meta": {
      json: {
        capabilities: {
          queryLanguage: "sql",
          containerLevels: [],
          supportsTestDataGeneration: true,
          createTable: { columnConstraints: true, keyType: "integer", types: ["integer", "text"] },
          objectKinds: [
            {
              id: "table",
              role: "relation",
              label: "Table",
              labelPlural: "Tables",
              hasColumns: true,
              acceptsRowWrites: true,
            },
          ],
        },
      },
    },
    // Both connections hold the same object, so nothing but the connection tells the two apart.
    "/api/db/objects/inventory": {
      json: { objects: [USERS], details: [{ path: USERS.path, columns: COLUMNS, indexes: [], foreignKeys: [] }] },
    },
    "/api/db/query": answerRun,
    // Import's CREATE TABLE and INSERT travel as one script.
    "/api/db/multi-query": answerRun,
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  localStorage.clear();
});

/** Lets what a change or a click started settle. */
async function settled() {
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

/** Waits until the editor is on `connection`, its declaration read and its objects listed. */
async function movedTo(connection: typeof ORDERS) {
  await waitFor(() => {
    expect((sidebarProps.activeConnection as { id?: string } | null)?.id).toBe(connection.id);
    expect(sidebarProps.metadata).not.toBeNull();
  });
  await settled();
}

/** Mounts the editor on Orders. */
async function editorOnOrders() {
  // Studio's storage sync reads the claim WorkspaceOwnerGate renders the page inside; this browser keeps its own copy.
  render(
    <WorkspaceClaimValue claim={{ mode: "local" }}>
      <Studio />
    </WorkspaceClaimValue>,
    { catalog: PLANTED.catalog },
  );
  await movedTo(ORDERS);
}

interface ObjectActions {
  onGenerateTestData: (object: typeof USERS) => void;
  onGenerateCode: (object: typeof USERS) => void;
  onCreateObject: (container: readonly string[]) => void;
}

/** Calls one of the actions the sidebar's row menus are handed now. */
const callAction = (call: (actions: ObjectActions) => void) =>
  act(() => call(sidebarProps.objectActions as ObjectActions));

/** The two ways the connection changes under an open dialog, each leaving the editor on Billing. */
const CHANGES = [
  {
    change: "a connection picked in the command palette",
    toBilling: async () => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
      fireEvent.click(await screen.findByRole("option", { name: /Billing/ }));
      await movedTo(BILLING);
    },
  },
  {
    change: "a refresh that withdraws the open connection",
    toBilling: async () => {
      listed = [BILLING];
      fireEvent.focus(window);
      await movedTo(BILLING);
    },
  },
];

/** Hands Import's file input a one-row file through a FileReader double that answers at once. */
function upload() {
  const content = "email\nada@example.com";
  const original = globalThis.FileReader;
  globalThis.FileReader = class {
    onload = null as ((event: { target: { result: string } }) => void) | null;
    readAsText() {
      this.onload?.({ target: { result: content } });
    }
  } as unknown as typeof FileReader;
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([content], "data.csv", { type: "text/csv" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
  globalThis.FileReader = original;
}

/** The dialogs that run a statement: how each is opened and made ready, and the button that runs it. */
const RUNNING_DIALOGS = [
  {
    dialog: "Test Data Generator",
    statement: "INSERT INTO",
    ready: () => {
      callAction((actions) => actions.onGenerateTestData(USERS));
      return screen.getByRole("button", { name: "Execute" });
    },
  },
  {
    dialog: "Create New Table",
    statement: "CREATE TABLE",
    ready: () => {
      callAction((actions) => actions.onCreateObject(["app"]));
      fireEvent.change(screen.getByLabelText("Table Name"), { target: { value: "invoices" } });
      return screen.getByRole("button", { name: "CREATE TABLE" });
    },
  },
  {
    dialog: "Import Data",
    statement: "CREATE TABLE",
    ready: () => {
      fireEvent.click(screen.getByRole("button", { name: /^import$/i }));
      upload();
      fireEvent.click(screen.getByText("Configure Import"));
      fireEvent.click(screen.getByText("New Table"));
      fireEvent.click(screen.getByText("Review SQL"));
      return screen.getByRole("button", { name: "Execute Import" });
    },
  },
];

for (const { dialog, statement, ready } of RUNNING_DIALOGS) {
  describe(`Studio: a connection change under the open ${dialog} dialog`, () => {
    for (const { change, toBilling } of CHANGES) {
      test(`${change} closes the dialog, and the new connection is sent no statement`, async () => {
        await editorOnOrders();
        const run = ready();

        await toBilling();
        fireEvent.click(run);
        await settled();

        expect(ran).toEqual([]);
        expect(screen.queryByText(dialog)).toBeNull();
      });
    }

    test("opened again on the connection the editor moved to, it runs there", async () => {
      await editorOnOrders();
      ready();
      await CHANGES[0].toBilling();

      fireEvent.click(ready());
      await waitFor(() => expect(ran).toEqual([{ connectionId: BILLING.id, statement }]));
    });

    test("a refresh that keeps the open connection leaves the dialog open, and it runs there", async () => {
      await editorOnOrders();
      const run = ready();

      listed = [ORDERS, { ...BILLING, name: "Billing renamed" }];
      fireEvent.focus(window);
      await waitFor(() =>
        expect((sidebarProps.connections as { name: string }[]).map((c) => c.name)).toContain("Billing renamed"),
      );
      await settled();

      expect(screen.getByText(dialog)).toBeTruthy();
      fireEvent.click(run);
      await waitFor(() => expect(ran).toEqual([{ connectionId: ORDERS.id, statement }]));
    });
  });
}

describe("Studio: a connection change under the open Code Generator dialog", () => {
  for (const { change, toBilling } of CHANGES) {
    test(`${change} closes the dialog`, async () => {
      await editorOnOrders();
      callAction((actions) => actions.onGenerateCode(USERS));
      expect(screen.getByText("Code Generator")).toBeTruthy();

      await toBilling();

      expect(screen.queryByText("Code Generator")).toBeNull();
    });
  }
});
