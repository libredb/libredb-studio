import "../../setup-dom";
import "../../helpers/mock-navigation";

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { OBJECT_TREE_NOT_OFFERED_SENTENCE, OBJECT_TREE_NOT_OFFERED_TITLE } from "@/components/object-tree/not-offered";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { type ComposedCalls, composeObjectModel, type ObjectModel } from "@libredb/provider-sdk/manifest";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { servedPackage } from "@/lib/db/server-catalog";
import type { DatabaseObject, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import {
  PLANTED_CAPABILITY_ENGINES,
  packageEngineCapabilities,
  plantedCapabilitiesCatalog,
  plantedRecord,
} from "../../helpers/package-engine-capabilities";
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

/**
 * Answers the tree's reads as a package session's routes answer them; where `shelves` is given, the kind `shelf` is
 * counted and listed as those rows, for an engine whose model states no container level.
 */
function installFetch(shelves?: readonly DatabaseObject[]): void {
  requests = [];
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const route = new URL(String(url), "http://localhost:3000").pathname;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ route, body });
    if (route === "/api/db/objects/containers") {
      return Response.json([{ path: ["shelf"], name: "shelf", level: 0, isSessionDefault: true }]);
    }
    if (route === "/api/db/objects/counts" && shelves !== undefined) {
      return Response.json({ shelf: { count: shelves.length } });
    }
    if (route === "/api/db/objects/counts") return Response.json({ item: { count: 1 } });
    if (route === "/api/db/objects/list" && body.kind === "item") return Response.json(items);
    if (route === "/api/db/objects/list" && body.kind === "shelf" && shelves !== undefined) {
      return Response.json(shelves);
    }
    if (route === "/api/db/keys/scan") {
      return Response.json({ keys: ["plant/a"], cursor: "0", types: { "plant/a": "retained" }, total: 0 });
    }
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

/** The sidebar with `connection` active and `capabilities`, its composed ones unless given, as the metadata. */
function renderSidebar(
  connection: DatabaseConnection,
  capabilities: ProviderCapabilities = packageEngineCapabilities(connection.type),
) {
  const metadata: ProviderMetadata = { capabilities };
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

/** One kind only the key browser enumerates, and a decimal-cursor prefix walk with no total. */
const KEY_MODEL: ObjectModel = {
  containerLevels: [],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "entry",
      role: "config",
      label: "Acme entry",
      labelPlural: "Acme entries",
      enumeratedBy: "key-browser",
      machineNames: null,
    },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  keyScan: {
    defaultCount: 25,
    maxCount: 50,
    separator: "/",
    cursor: "decimal",
    pattern: "prefix",
    totalScope: "none",
  },
};

/**
 * What provider-meta composes for the planted engine PLAIN when its package offers the key scan, and the tree too where
 * `tree`, with KEY_MODEL as its model, after the browser's JSON round trip.
 */
function keyScanCapabilities(tree: boolean): ProviderCapabilities {
  const planted = plantedRecord(plantedCapabilitiesCatalog(), PLAIN);
  const declared = servedPackage(planted).session.calls;
  const objects = { ...declared.objects, tree: tree ? "offered" : "not-offered", keyScan: "offered" } as const;
  const calls: ComposedCalls = { ...declared, objects };
  return JSON.parse(
    JSON.stringify(
      recordCapabilities(planted, composeObjectModel(KEY_MODEL), { ...servedPackage(planted).session, calls }),
    ),
  ) as ProviderCapabilities;
}

/**
 * KEY_MODEL with a kind `shelf` the object tree lists beside its key browser kind, and its walk answering one level at a
 * time with `shelf` as the kind whose tree rows are the walk's first segment.
 */
const ROOTED_MODEL: ObjectModel = {
  ...KEY_MODEL,
  objectKinds: [
    { ...KEY_MODEL.objectKinds[0], id: "shelf", label: "Acme shelf", labelPlural: "Acme shelves", enumeratedBy: null },
    ...KEY_MODEL.objectKinds,
  ],
  keyScan: { ...KEY_MODEL.keyScan!, cursor: "opaque", levels: { rootKind: "shelf" } },
};

/**
 * What provider-meta composes for the planted engine PLAIN when its package offers the tree and the key scan, with
 * ROOTED_MODEL as its model, after the browser's JSON round trip.
 */
function rootedCapabilities(): ProviderCapabilities {
  const planted = plantedRecord(plantedCapabilitiesCatalog(), PLAIN);
  const declared = servedPackage(planted).session.calls;
  const calls: ComposedCalls = { ...declared, objects: { ...declared.objects, tree: "offered", keyScan: "offered" } };
  return JSON.parse(
    JSON.stringify(
      recordCapabilities(planted, composeObjectModel(ROOTED_MODEL), { ...servedPackage(planted).session, calls }),
    ),
  ) as ProviderCapabilities;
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

  test("a package engine whose declaration states a key scan opens the Keys panel", async () => {
    installFetch();
    const connection = connectionOf(PLAIN);
    // What provider-meta composes for an engine whose package offers the tree and the key scan, and whose model states
    // one kind only the key browser enumerates.
    renderSidebar(connection, keyScanCapabilities(true));

    // An engine that enumerates nothing opens on its Keys panel, which walks the planted connection's key space.
    expect(await screen.findByTestId("key-browser")).toBeTruthy();
    // The page is drawn in the key browser, its key grouped under its separator.
    await waitFor(() => expect(within(screen.getByTestId("key-browser")).getByTitle("plant/*")).toBeTruthy());
    const walks = requests.filter(({ route }) => route === "/api/db/keys/scan");
    expect(walks.length).toBeGreaterThan(0);
    for (const { body } of walks) {
      expect((body.connection as DatabaseConnection | undefined)?.id).toBe(connection.id);
      expect(body.count).toBe(25);
    }
    expect(requests.filter(({ route }) => route.startsWith("/api/db/objects/"))).toEqual([]);
  });

  test("a package engine's root kind row offers Browse Keys, which opens its level walk at the row's name and separator", async () => {
    const name = `shelf-${randomUUID()}`;
    installFetch([{ path: [name], name, kind: "shelf" }]);
    const connection = connectionOf(PLAIN);
    renderSidebar(connection, rootedCapabilities());

    // The root kind's folder, its row once the folder opens, and the row's menu offering Browse Keys.
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await userEvent.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Browse Keys" }));

    // The Keys view is chosen, and its walk asks for one level under the row's name and the declared separator.
    await waitFor(() => expect(screen.getByRole("tab", { name: "Keys" }).getAttribute("aria-selected")).toBe("true"));
    const separator = ROOTED_MODEL.keyScan!.separator;
    await waitFor(() => expect(requests.some(({ route }) => route === "/api/db/keys/scan")).toBe(true));
    const walk = requests.find(({ route }) => route === "/api/db/keys/scan");
    expect(walk?.body.pattern).toBe(`${name}${separator}`);
    expect(walk?.body.level).toBe(true);
    expect(Object.hasOwn(walk?.body ?? {}, "database")).toBe(false);
    expect((walk?.body.connection as DatabaseConnection | undefined)?.id).toBe(connection.id);
  });

  test.each([
    ["a click", async (row: HTMLElement) => userEvent.click(row)],
    ["Enter", async () => userEvent.keyboard("{ArrowDown}{Enter}")],
    ["Space", async () => userEvent.keyboard("{ArrowDown} ")],
  ])("%s on a package engine's root kind row opens its level walk", async (_gesture, activate) => {
    const name = `shelf-${randomUUID()}`;
    installFetch([{ path: [name], name, kind: "shelf" }]);
    renderSidebar(connectionOf(PLAIN), rootedCapabilities());

    // The folder's click leaves the focus on it, so the row under it is one ArrowDown away.
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await activate(await screen.findByRole("treeitem", { name: new RegExp(name) }));

    await waitFor(() => expect(screen.getByRole("tab", { name: "Keys" }).getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(requests.some(({ route }) => route === "/api/db/keys/scan")).toBe(true));
    const walk = requests.find(({ route }) => route === "/api/db/keys/scan");
    expect(walk?.body.pattern).toBe(`${name}${ROOTED_MODEL.keyScan!.separator}`);
    expect(walk?.body.level).toBe(true);
    // The tree that held the focus is hidden, so the focus goes to the view that took its place, never to the page.
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Keys" }));
  });

  test("preserves expanded folders, filter, loaded rows, active row and avoids re-listing across Objects -> Keys -> Objects", async () => {
    installFetch([
      { path: ["sales"], name: "sales", kind: "shelf" },
      { path: ["archive"], name: "archive", kind: "shelf" },
    ]);
    const connection = connectionOf(PLAIN);
    renderSidebar(connection, rootedCapabilities());

    const folder = await screen.findByRole("treeitem", { name: /Acme shelves/ });
    await userEvent.click(folder);
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /sales/ })).toBeTruthy());
    expect(screen.getByRole("treeitem", { name: /archive/ })).toBeTruthy();

    const filter = screen.getByTestId("tree-filter-input") as HTMLInputElement;
    await userEvent.type(filter, "sal");
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: /archive/ })).toBeNull());
    const salesRow = () => screen.getByRole("treeitem", { name: /sal\s*es/ });
    expect(salesRow()).toBeTruthy();

    const treeEl = screen.getByRole("tree", { name: "Database objects" });
    const listCountBefore = requests.filter(({ route }) => route === "/api/db/objects/list").length;
    expect(listCountBefore).toBe(1);

    // Clicking the root kind opens Keys and keeps focus on the Keys tab.
    await userEvent.click(salesRow());
    await waitFor(() => expect(screen.getByRole("tab", { name: "Keys" }).getAttribute("aria-selected")).toBe("true"));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Keys" }));
    // Hidden tree is excluded from the accessible tree.
    expect(screen.queryByRole("tree", { name: "Database objects" })).toBeNull();
    expect(screen.getByTestId("object-tree-panel").hidden).toBe(true);

    // Returning to Objects keeps the tree state without issuing another listing request or stealing tab focus.
    const objectsTab = screen.getByRole("tab", { name: "Objects" });
    await userEvent.click(objectsTab);
    expect(screen.getByTestId("object-tree-panel").hidden).toBe(false);
    expect(screen.getByRole("tree", { name: "Database objects" })).toBe(treeEl);
    expect((screen.getByTestId("tree-filter-input") as HTMLInputElement).value).toBe("sal");
    expect(screen.getByRole("treeitem", { name: /Acme shelves/ }).getAttribute("aria-expanded")).toBe("true");
    expect(salesRow()).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: /archive/ })).toBeNull();
    expect(salesRow().getAttribute("aria-selected")).toBe("true");
    expect(salesRow().tabIndex).toBe(0);
    expect(document.activeElement).toBe(objectsTab);
    expect(requests.filter(({ route }) => route === "/api/db/objects/list")).toHaveLength(1);
    expect(requests.filter(({ route }) => route === "/api/db/objects/counts")).toHaveLength(1);
  });

  test("preserves tree state and keeps focus on the Keys tab when switching via Browse Keys in the row menu", async () => {
    installFetch([
      { path: ["sales"], name: "sales", kind: "shelf" },
      { path: ["archive"], name: "archive", kind: "shelf" },
    ]);
    renderSidebar(connectionOf(PLAIN), rootedCapabilities());

    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /sales/ })).toBeTruthy());
    await userEvent.type(screen.getByTestId("tree-filter-input"), "sal");
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: /archive/ })).toBeNull());

    await userEvent.click(await screen.findByRole("button", { name: "Actions for sales" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Browse Keys" }));

    await waitFor(() => expect(screen.getByRole("tab", { name: "Keys" }).getAttribute("aria-selected")).toBe("true"));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Keys" }));
    expect(screen.queryByTestId("tree-row-menu")).toBeNull();

    await userEvent.click(screen.getByRole("tab", { name: "Objects" }));
    expect(screen.queryByTestId("tree-row-menu")).toBeNull();
    expect((screen.getByTestId("tree-filter-input") as HTMLInputElement).value).toBe("sal");
    expect(screen.getByRole("treeitem", { name: /sal\s*es/ })).toBeTruthy();
    expect(requests.filter(({ route }) => route === "/api/db/objects/list")).toHaveLength(1);
  });

  test("isolates connection state when switching connections from a hidden tree, and resets on return", async () => {
    const connA = connectionOf(PLAIN);
    const connB = connectionOf(PLAIN);
    const caps = rootedCapabilities();
    const byConn: Record<string, DatabaseObject[]> = {
      [connA.id]: [{ path: ["alpha"], name: "alpha", kind: "shelf" }],
      [connB.id]: [{ path: ["beta"], name: "beta", kind: "shelf" }],
    };
    requests = [];
    globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
      const route = new URL(String(url), "http://localhost:3000").pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ route, body });
      const id = (body.connection as DatabaseConnection | undefined)?.id ?? "";
      if (route === "/api/db/objects/counts") return Response.json({ shelf: { count: (byConn[id] ?? []).length } });
      if (route === "/api/db/objects/list") return Response.json(byConn[id] ?? []);
      if (route === "/api/db/keys/scan") return Response.json({ keys: [], cursor: "0", types: {}, total: 0 });
      return Response.json({ error: `no answer for ${route}` }, { status: 500 });
    }) as never;

    const renderFor = (active: DatabaseConnection) => (
      <Sidebar
        connections={[connA, connB]}
        activeConnection={active}
        metadata={{ capabilities: caps }}
        onSelectConnection={() => undefined}
        onDeleteConnection={() => undefined}
        onEditConnection={() => undefined}
        onShowDiagram={() => undefined}
      />
    );

    const { rerender } = render(renderFor(connA), { catalog: CATALOG });
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /alpha/ })).toBeTruthy());
    await userEvent.type(screen.getByTestId("tree-filter-input"), "alp");
    await waitFor(() => expect((screen.getByTestId("tree-filter-input") as HTMLInputElement).value).toBe("alp"));

    // Switch to Keys on A, then switch to B (Keys remains chosen on B).
    await userEvent.click(screen.getByRole("tab", { name: "Keys" }));
    requests = [];
    rerender(renderFor(connB));

    // No object reads for B while staying on Keys, and A's hidden tree is gone.
    await waitFor(() => expect(requests.some(({ route }) => route === "/api/db/keys/scan")).toBe(true));
    expect(requests.filter(({ route }) => route.startsWith("/api/db/objects/"))).toEqual([]);
    expect(screen.queryByTestId("object-tree-panel")).toBeNull();

    // Open Objects on B: fresh unfiltered, collapsed tree with B's own data.
    await userEvent.click(screen.getByRole("tab", { name: "Objects" }));
    const folderB = await screen.findByRole("treeitem", { name: /Acme shelves/ });
    expect((screen.getByTestId("tree-filter-input") as HTMLInputElement).value).toBe("");
    expect(folderB.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: /alpha/ })).toBeNull();
    await userEvent.click(folderB);
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /beta/ })).toBeTruthy());

    // Return to A: fresh state (unfiltered, collapsed).
    rerender(renderFor(connA));
    const folderA = await screen.findByRole("treeitem", { name: /Acme shelves/ });
    expect((screen.getByTestId("tree-filter-input") as HTMLInputElement).value).toBe("");
    expect(folderA.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: /beta/ })).toBeNull();
  });

  test("keeps an in-flight folder listing across Objects -> Keys -> Objects and avoids duplicate reads on rapid switching", async () => {
    const conn = connectionOf(PLAIN);
    const { promise: releaseList, resolve: resolveList } = Promise.withResolvers<Response>();
    requests = [];
    globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
      const route = new URL(String(url), "http://localhost:3000").pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ route, body });
      if (route === "/api/db/objects/counts") return Response.json({ shelf: { count: 1 } });
      if (route === "/api/db/objects/list") return releaseList;
      if (route === "/api/db/keys/scan") return Response.json({ keys: [], cursor: "0", types: {}, total: 0 });
      return Response.json({ error: `no answer for ${route}` }, { status: 500 });
    }) as never;

    renderSidebar(conn, rootedCapabilities());
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await waitFor(() => expect(requests.filter(({ route }) => route === "/api/db/objects/list")).toHaveLength(1));

    // Switch rapidly while the listing is still in flight.
    await userEvent.click(screen.getByRole("tab", { name: "Keys" }));
    await userEvent.click(screen.getByRole("tab", { name: "Objects" }));
    await userEvent.click(screen.getByRole("tab", { name: "Keys" }));

    // Resolve while hidden, then return to Objects.
    resolveList(Response.json([{ path: ["late"], name: "late", kind: "shelf" }]));
    await userEvent.click(screen.getByRole("tab", { name: "Objects" }));
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /late/ })).toBeTruthy());
    expect(requests.filter(({ route }) => route === "/api/db/objects/list")).toHaveLength(1);
  });

  test("drops an in-flight hidden listing when the connection changes so it cannot populate the next connection", async () => {
    const connA = connectionOf(PLAIN);
    const connB = connectionOf(PLAIN);
    const caps = rootedCapabilities();
    const { promise: releaseA, resolve: resolveA } = Promise.withResolvers<Response>();
    requests = [];
    globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
      const route = new URL(String(url), "http://localhost:3000").pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ route, body });
      const id = (body.connection as DatabaseConnection | undefined)?.id ?? "";
      if (route === "/api/db/objects/counts") return Response.json({ shelf: { count: 1 } });
      if (route === "/api/db/objects/list") {
        if (id === connA.id) return releaseA;
        return Response.json([{ path: ["from-b"], name: "from-b", kind: "shelf" }]);
      }
      if (route === "/api/db/keys/scan") return Response.json({ keys: [], cursor: "0", types: {}, total: 0 });
      return Response.json({ error: `no answer for ${route}` }, { status: 500 });
    }) as never;

    const renderFor = (active: DatabaseConnection) => (
      <Sidebar
        connections={[connA, connB]}
        activeConnection={active}
        metadata={{ capabilities: caps }}
        onSelectConnection={() => undefined}
        onDeleteConnection={() => undefined}
        onEditConnection={() => undefined}
        onShowDiagram={() => undefined}
      />
    );

    const { rerender } = render(renderFor(connA), { catalog: CATALOG });
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await waitFor(() => expect(requests.filter(({ route }) => route === "/api/db/objects/list")).toHaveLength(1));

    await userEvent.click(screen.getByRole("tab", { name: "Keys" }));
    rerender(renderFor(connB));
    resolveA(Response.json([{ path: ["from-a"], name: "from-a", kind: "shelf" }]));

    await userEvent.click(screen.getByRole("tab", { name: "Objects" }));
    const folderB = await screen.findByRole("treeitem", { name: /Acme shelves/ });
    expect(folderB.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: /from-a/ })).toBeNull();
    await userEvent.click(folderB);
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /from-b/ })).toBeTruthy());
    expect(screen.queryByRole("treeitem", { name: /from-a/ })).toBeNull();
  });

  test("honours an explicit objectRefreshToken bump while hidden without issuing another read on return", async () => {
    const conn = connectionOf(PLAIN);
    const caps = rootedCapabilities();
    let listRound = 0;
    requests = [];
    globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
      const route = new URL(String(url), "http://localhost:3000").pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ route, body });
      if (route === "/api/db/objects/counts") return Response.json({ shelf: { count: 1 } });
      if (route === "/api/db/objects/list") {
        listRound += 1;
        return Response.json(
          listRound === 1
            ? [{ path: ["before"], name: "before", kind: "shelf" }]
            : [{ path: ["after"], name: "after", kind: "shelf" }],
        );
      }
      if (route === "/api/db/keys/scan") return Response.json({ keys: [], cursor: "0", types: {}, total: 0 });
      return Response.json({ error: `no answer for ${route}` }, { status: 500 });
    }) as never;

    const renderWithToken = (token: number) => (
      <Sidebar
        connections={[conn]}
        activeConnection={conn}
        metadata={{ capabilities: caps }}
        objectRefreshToken={token}
        onSelectConnection={() => undefined}
        onDeleteConnection={() => undefined}
        onEditConnection={() => undefined}
        onShowDiagram={() => undefined}
      />
    );

    const { rerender } = render(renderWithToken(0), { catalog: CATALOG });
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme shelves/ }));
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /before/ })).toBeTruthy());

    await userEvent.click(screen.getByRole("tab", { name: "Keys" }));
    rerender(renderWithToken(1));
    await waitFor(() => expect(listRound).toBe(2));

    await userEvent.click(screen.getByRole("tab", { name: "Objects" }));
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /after/ })).toBeTruthy());
    expect(screen.queryByRole("treeitem", { name: /before/ })).toBeNull();
    expect(listRound).toBe(2);
  });

  test("does not mount or fetch the object tree when a package engine offers both views and opens on Keys", async () => {
    installFetch();
    const connection = connectionOf(PLAIN);
    renderSidebar(connection, keyScanCapabilities(true));

    expect(await screen.findByTestId("key-browser")).toBeTruthy();
    await waitFor(() => expect(requests.some(({ route }) => route === "/api/db/keys/scan")).toBe(true));
    expect(screen.queryByTestId("object-tree-panel")).toBeNull();
    expect(requests.filter(({ route }) => route.startsWith("/api/db/objects/"))).toEqual([]);
  });

  test("a package engine that offers the key scan and no tree has the Keys panel as its sidebar", async () => {
    installFetch();
    const connection = connectionOf(PLAIN);
    renderSidebar(connection, keyScanCapabilities(false));

    // The key browser walks the planted connection's key space, and its page is drawn.
    expect(await screen.findByTestId("key-browser")).toBeTruthy();
    await waitFor(() => expect(within(screen.getByTestId("key-browser")).getByTitle("plant/*")).toBeTruthy());
    const walks = requests.filter(({ route }) => route === "/api/db/keys/scan");
    expect(walks.length).toBeGreaterThan(0);
    for (const { body } of walks) expect((body.connection as DatabaseConnection | undefined)?.id).toBe(connection.id);

    // No sentence that the engine lists no objects, no Objects tab and no tree: none of its objects is read.
    expect(screen.queryByTestId("tree-not-offered")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Sidebar view" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Objects" })).toBeNull();
    expect(screen.queryByRole("tree", { name: "Database objects" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Read the objects again" })).toBeNull();
    expect(requests.filter(({ route }) => route.startsWith("/api/db/objects/"))).toEqual([]);
  });
});
