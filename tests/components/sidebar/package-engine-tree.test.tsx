import "../../setup-dom";
import "../../helpers/mock-navigation";

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { OBJECT_TREE_NOT_OFFERED_SENTENCE, OBJECT_TREE_NOT_OFFERED_TITLE } from "@/components/object-tree/not-offered";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { DatabaseObject } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { expectNoBundledRows } from "../../helpers/bundled-rows";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { PLANTED_CAPABILITY_ENGINES, packageEngineCapabilities } from "../../helpers/package-engine-capabilities";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

/**
 * The sidebar of a provider package's engine's active connection, drawn from the capabilities provider-meta composes for
 * it (`recordCapabilities` in src/lib/db/client-capabilities.ts) after the JSON round trip the browser reads them
 * through: where its session offers the object tree, the tree draws its declared model through the object routes;
 * where it does not, the sidebar says the engine lists no objects and reads none of them.
 *
 * Nothing but `fetch` is replaced: the real sidebar and tree render inside a client catalog that serves the planted
 * engines, and the tree's reads are answered by a stub as a package session's routes answer them.
 */

const realFetch = globalThis.fetch;

/** The planted engines this file draws: one whose session offers the tree, two whose sessions do not. */
const { tree: TREE, plain: PLAIN, noTree: NO_TREE } = PLANTED_CAPABILITY_ENGINES;

const CATALOG = plantedClientCatalog([TREE, PLAIN, NO_TREE]).client;

const items: DatabaseObject[] = [{ path: ["shelf", "crate"], name: "crate", kind: "item", rowCount: 3 }];

/** Every request the stub saw, by path, with its body. */
let requests: { route: string; body: Record<string, unknown> }[] = [];

function installFetch(): void {
  requests = [];
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const route = new URL(String(url), "http://localhost:3000").pathname;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ route, body });
    if (route === "/api/db/objects/containers") {
      return Response.json([{ path: ["shelf"], name: "shelf", level: 0, isSessionDefault: true }]);
    }
    if (route === "/api/db/objects/counts") return Response.json({ item: { count: 1 } });
    if (route === "/api/db/objects/list" && body.kind === "item") return Response.json(items);
    return Response.json({ error: `no answer for ${route}` }, { status: 500 });
  }) as never;
}

/** A stored connection of planted engine `type`, named at run time. */
function connectionOf(type: string): DatabaseConnection {
  return {
    id: `conn-${randomUUID()}`,
    name: `Acme ${randomUUID()}`,
    type: type as DatabaseConnection["type"],
    createdAt: new Date("2026-01-01"),
  };
}

/** The sidebar with `connection` active and its composed capabilities as the metadata. */
function renderSidebar(connection: DatabaseConnection) {
  const metadata: ProviderMetadata = { capabilities: packageEngineCapabilities(connection.type) };
  return render(
    <Sidebar
      connections={[connection]}
      activeConnection={connection}
      metadata={metadata}
      onSelectConnection={() => undefined}
      onDeleteConnection={() => undefined}
      onEditConnection={() => undefined}
      onShowDiagram={() => undefined}
    />,
    { catalog: CATALOG },
  );
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("a provider package's engine in the sidebar", () => {
  test("a package engine's objects are drawn from its session's model", async () => {
    installFetch();
    const connection = connectionOf(TREE);
    // The engine has no row in any table of bundled rows: the tree draws it from its session's model alone.
    expectNoBundledRows(TREE);
    renderSidebar(connection);

    // The declared kind's folder in its declared words, and its object once the folder opens.
    const folder = await screen.findByRole("treeitem", { name: /Acme items/ });
    expect((await within(folder).findByTestId("tree-row-badge")).textContent).toBe("1");
    await userEvent.click(folder);
    await waitFor(() => expect(screen.getByText("crate")).toBeTruthy());

    // Every tree read names the planted connection.
    const treeReads = requests.filter(({ route }) => route.startsWith("/api/db/objects/"));
    expect(treeReads.map(({ route }) => route)).toEqual([
      "/api/db/objects/containers",
      "/api/db/objects/counts",
      "/api/db/objects/list",
    ]);
    for (const { body } of treeReads) {
      expect((body.connection as DatabaseConnection | undefined)?.id).toBe(connection.id);
    }

    // The tree is the reading on screen: its refresh control is drawn, no Keys tab, no sentence.
    expect(screen.getByRole("button", { name: "Read the objects again" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Keys" })).toBeNull();
    expect(screen.queryByTestId("tree-not-offered")).toBeNull();
  });

  test("a package engine that offers no tree is drawn with the sentence that it lists no objects", async () => {
    // A session that states no model, and one that states a model and offers object source but no tree.
    for (const type of [PLAIN, NO_TREE]) {
      installFetch();
      renderSidebar(connectionOf(type));

      const panel = await screen.findByTestId("tree-not-offered");
      expect(within(panel).getByText(OBJECT_TREE_NOT_OFFERED_TITLE)).toBeTruthy();
      expect(within(panel).getByText(OBJECT_TREE_NOT_OFFERED_SENTENCE)).toBeTruthy();

      // Nothing of the engine's objects was read, and nothing reports a failure.
      expect([type, requests.filter(({ route }) => route.startsWith("/api/db/objects/"))]).toEqual([type, []]);
      expect(screen.queryByTestId("tree-failure")).toBeNull();
      expect(screen.queryByTestId("sidebar-provider-failure")).toBeNull();
      // No control that reads the objects or draws them.
      expect(screen.queryByRole("button", { name: "Read the objects again" })).toBeNull();
      expect(screen.queryByTitle("Show ERD Diagram")).toBeNull();
      expect(screen.queryByRole("tree", { name: "Database objects" })).toBeNull();
      cleanup();
    }
  });
});
