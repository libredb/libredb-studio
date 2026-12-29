import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { WorkspaceClaimValue } from "@/hooks/use-workspace-claim";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

/**
 * The standalone editor's data profiler and the connection it was opened on (#3750).
 *
 * The profiler covers the page, and two things still change the connection under it: the command palette, which its
 * shortcut opens over the profiler, and the managed list's refresh, which moves the editor to another connection when
 * the server withdraws the open one. A path belongs to its connection, so the profiler closes then and the new
 * connection is asked for nothing.
 *
 * `Studio`, its connection manager, the command palette and the profiler are real, and the routes are answered here.
 * The sidebar is replaced to hand out the object actions its row menus call; the query editor and the panel library are
 * replaced as embedded-object-profile.test.tsx replaces them. The engine is planted, so no engine Studio ships is named.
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

const PLANTED = plantedSqlEngine();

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
const COLUMNS = [{ name: "id", type: "integer", nullable: false, isPrimary: true }];

/** What the managed route lists now; a case withdraws a connection by replacing it. */
let listed: ReturnType<typeof managed>[] = [];
/** The connection of every profile the page asked for, in order. */
let profiled: (string | undefined)[] = [];

beforeEach(() => {
  sidebarProps = {};
  listed = [ORDERS, BILLING];
  profiled = [];
  mockGlobalFetch({
    "/api/auth/me": { json: { user: { username: "admin", role: "admin" } } },
    "/api/connections/policy": { json: { customConnections: true } },
    "/api/connections/managed": () => ({ json: { connections: listed } }),
    "/api/db/provider-meta": {
      json: {
        capabilities: {
          queryLanguage: "sql",
          containerLevels: [],
          objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true }],
        },
      },
    },
    // Both connections hold the same object, so nothing but the connection tells the two apart.
    "/api/db/objects/inventory": {
      json: { objects: [USERS], details: [{ path: USERS.path, columns: COLUMNS, indexes: [], foreignKeys: [] }] },
    },
    "/api/db/profile": async (request) => {
      profiled.push(((await request.json()) as { connectionId?: string }).connectionId);
      return { json: { tableName: "users", totalRows: 4242, columns: [] } };
    },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  localStorage.clear();
});

/** Opens the profiler on the table through the sidebar's own object actions, and waits for its figures. */
async function profileUsers() {
  const { onProfileObject } = sidebarProps.objectActions as { onProfileObject: (object: typeof USERS) => void };
  act(() => onProfileObject(USERS));
  await screen.findByText("4,242");
}

/** Mounts the editor on Orders and opens the profiler there. */
async function profileUsersOnOrders() {
  // Studio's storage sync reads the claim WorkspaceOwnerGate renders the page inside; this browser keeps its own copy.
  render(
    <WorkspaceClaimValue claim={{ mode: "local" }}>
      <Studio />
    </WorkspaceClaimValue>,
    { catalog: PLANTED.catalog },
  );
  await movedTo(ORDERS);
  await profileUsers();
  expect(profiled).toEqual([ORDERS.id]);
}

/** Waits until the editor is on `connection`, and lets what the change started settle. */
async function movedTo(connection: typeof ORDERS) {
  await waitFor(() => expect((sidebarProps.activeConnection as { id?: string } | null)?.id).toBe(connection.id));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

/** Picks `connection` in the command palette, opened with its shortcut. */
async function pickInPalette(connection: typeof ORDERS) {
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  fireEvent.click(within(await screen.findByRole("dialog")).getByText(connection.name));
  await movedTo(connection);
}

describe("Studio: a connection change under the open data profiler", () => {
  test("a connection picked in the command palette closes the profiler, and neither connection is asked again", async () => {
    await profileUsersOnOrders();

    await pickInPalette(BILLING);
    expect(profiled).toEqual([ORDERS.id]);
    expect(screen.queryByText("Data Profiler")).toBeNull();

    await pickInPalette(ORDERS);
    expect(profiled).toEqual([ORDERS.id]);
    expect(screen.queryByText("Data Profiler")).toBeNull();
  });

  test("the profiler opens on the connection the editor moved to, and reads that one", async () => {
    await profileUsersOnOrders();
    await pickInPalette(BILLING);

    await profileUsers();

    expect(profiled).toEqual([ORDERS.id, BILLING.id]);
  });

  test("a refresh that withdraws the open connection closes the profiler, and the next connection is not asked", async () => {
    await profileUsersOnOrders();

    listed = [BILLING];
    fireEvent.focus(window);
    await movedTo(BILLING);

    expect(profiled).toEqual([ORDERS.id]);
    expect(screen.queryByText("Data Profiler")).toBeNull();
  });
});
