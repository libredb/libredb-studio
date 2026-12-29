import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ObjectTree } from "@/components/object-tree";
import type { TreeRowActionHandlers } from "@/components/object-tree/row-actions";
import type { DatabaseObject, ProviderLabels } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import {
  PLANTED_CAPABILITY_ENGINES,
  PLANTED_TREE_MODEL,
  packageEngineCapabilities,
} from "../../helpers/package-engine-capabilities";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";
import { type PlantedDialectOffers, plantedEditorEngine } from "../../helpers/planted-editor-engine";

/**
 * The object tree rendering a provider package's engine from the capabilities provider-meta answers it
 * (`recordCapabilities` in src/lib/db/client-capabilities.ts), after the JSON round trip the browser reads them through:
 * the levels and kinds its declared model states are drawn, and no action its record does not state is offered, with
 * every handler the shell can hand over wired, so a missing item is the answer's and never the shell's.
 *
 * Each tree renders inside a catalog that serves its planted engine, whose entry's dialect row decides the row menu's
 * Profile, Generate Code and Generate Count Query.
 *
 * Nothing but `fetch` is replaced: the tree's reads are answered by a stub, as first-paint.test.tsx answers them.
 */

const realFetch = globalThis.fetch;

const items: DatabaseObject[] = [{ path: ["shelf", "crate"], name: "crate", kind: "item", rowCount: 3 }];

function installFetch(): void {
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const route = new URL(String(url), "http://localhost:3000").pathname;
    if (route === "/api/db/objects/containers") {
      return Response.json([{ path: ["shelf"], name: "shelf", level: 0, isSessionDefault: true }]);
    }
    if (route === "/api/db/objects/counts") return Response.json({ item: { count: 1 } });
    const body = JSON.parse(String(init?.body ?? "{}")) as { kind?: string };
    if (route === "/api/db/objects/list" && body.kind === "item") return Response.json(items);
    return Response.json({ error: `no answer for ${route}` }, { status: 500 });
  }) as never;
}

function connectionOf(type: string = PLANTED_CAPABILITY_ENGINES.tree): DatabaseConnection {
  return {
    id: "acme",
    name: "Acme",
    type: type as DatabaseConnection["type"],
    createdAt: new Date("2026-01-01"),
  };
}

/** Every handler, so an action that is missing is the answer's and never the shell. */
const handlers: TreeRowActionHandlers = {
  onGenerateSelect: () => undefined,
  onGenerateCount: () => undefined,
  onProfileObject: () => undefined,
  onGenerateCode: () => undefined,
  onGenerateTestData: () => undefined,
  onCreateObject: () => undefined,
  onOpenMaintenance: () => undefined,
};

function menuItems(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("a provider package's engine in the object tree", () => {
  test("a provider package's engine's composed capabilities draw its declared levels and offer no action its record does not state", async () => {
    installFetch();
    const capabilities = packageEngineCapabilities();
    const { client } = plantedClientCatalog([PLANTED_CAPABILITY_ENGINES.tree]);
    render(<ObjectTree connection={connectionOf()} capabilities={capabilities} actions={handlers} />, {
      catalog: client,
    });

    // The declared level's container, opened as the session default, and the declared kind's folder in its words.
    const folder = await screen.findByRole("treeitem", { name: /Acme items/ });
    expect(screen.getByRole("treeitem", { name: /shelf/ }).getAttribute("aria-expanded")).toBe("true");
    expect((await within(folder).findByTestId("tree-row-badge")).textContent).toBe("1");

    // The folder of a writable kind offers no Create: the answer states no create-table offer.
    fireEvent.contextMenu(folder);
    expect(screen.queryByRole("menu")).toBeNull();

    await userEvent.click(folder);
    await waitFor(() => expect(screen.getByText("crate")).toBeTruthy());
    fireEvent.contextMenu(screen.getByRole("treeitem", { name: /crate/ }));
    // The query language's own generators and the profiler its record offers stay; test data, which the answer does not
    // offer, is not drawn.
    expect(menuItems()).toEqual(["Generate Query", "Generate Count Query", "Profile Acme item", "Generate Code"]);
  });

  test.each([
    ["states Messages", { rowName: "Message", rowNamePlural: "Messages" }, "3 messages, as the engine reported them"],
    ["is not loaded yet", undefined, "3 rows, as the engine reported them"],
  ] as const)("an object row's count is titled in the engine's own noun: its label %s", async (_, noun, title) => {
    installFetch();
    const { client } = plantedClientCatalog([PLANTED_CAPABILITY_ENGINES.tree]);
    render(
      <ObjectTree
        connection={connectionOf()}
        capabilities={packageEngineCapabilities()}
        labels={noun as ProviderLabels | undefined}
      />,
      { catalog: client },
    );
    await userEvent.click(await screen.findByRole("treeitem", { name: /Acme items/ }));
    expect((await screen.findByTestId("tree-row-count")).title).toStartWith(title);
  });

  test("a package engine's row menu offers what its own dialect row states", async () => {
    /** The crate row's menu of the planted engine whose own dialect row states `offers`. */
    const crateMenu = async (offers: Partial<PlantedDialectOffers>): Promise<string[]> => {
      installFetch();
      const planted = plantedEditorEngine({ offers, model: PLANTED_TREE_MODEL });
      render(
        <ObjectTree
          connection={connectionOf(planted.engine.id)}
          capabilities={planted.capabilities}
          actions={handlers}
        />,
        { catalog: planted.catalog },
      );
      const folder = await screen.findByRole("treeitem", { name: /Acme items/ });
      await userEvent.click(folder);
      await waitFor(() => expect(screen.getByText("crate")).toBeTruthy());
      fireEvent.contextMenu(screen.getByRole("treeitem", { name: /crate/ }));
      return menuItems();
    };

    // The row offers none of the three: the JSON language alone would offer each of them.
    expect(await crateMenu({})).toEqual(["Generate Query"]);
    cleanup();
    expect(await crateMenu({ offersCodeGeneration: true })).toEqual(["Generate Query", "Generate Code"]);
    cleanup();
    // A row stating request templates writes no count, so its offer of one draws nothing a click would fail on.
    expect(await crateMenu({ offersCountQuery: true })).toEqual(["Generate Query"]);
  });
});
