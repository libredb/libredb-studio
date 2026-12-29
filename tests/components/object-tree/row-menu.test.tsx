import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ObjectTree } from "@/components/object-tree";
import { menuPlacement, RowMenu } from "@/components/object-tree/RowMenu";
import { Plus } from "lucide-react";
import type { TreeRowActionHandlers } from "@/components/object-tree/row-actions";
import type { DatabaseObject, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { TEST_CREATE_TABLE_SPEC } from "../../helpers/mock-provider";
import { DIALECT_GENERATORS_REFUSED_SENTENCE } from "@/lib/db/query-generators";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { craftedCatalog, engineIn, plantedEditorEngine } from "../../helpers/planted-editor-engine";

/**
 * The object tree's row menu (U22, #789).
 *
 * The six actions the flat explorer carried lost their only entry point on the desktop
 * sidebar when the tree replaced it. This is the surface that gives them one back, and the
 * three things it has to be are asserted here rather than argued: it is driven by the
 * DECLARATION, it opens from the KEYBOARD as well as the pointer, and it leaves the tree's
 * single tab stop where it found it.
 *
 * Nothing is mocked. The menu is hand-rolled rather than a Radix `ContextMenu` for the
 * reason `ObjectTree` is hand-windowed: every suite in this repo that renders a Radix menu
 * replaces it with `mock.module` first, and a mocked menu would make every assertion below
 * a statement about the stub.
 */

type ObjectModel = Pick<ProviderCapabilities, "containerLevels" | "objectKinds">;

function capabilitiesOf(model: ObjectModel): Partial<ProviderCapabilities> {
  return { queryLanguage: "sql", ...model };
}

/** PostgreSQL-shaped: a writable relation, a relation that takes no row writes, a routine. */
const oneLevel = {
  ...capabilitiesOf({
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    objectKinds: [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
      { id: "view", role: "relation", label: "View", labelPlural: "Views" },
      { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
    ],
  }),
  supportsInlineRowEdit: true,
  supportsTestDataGeneration: true,
  createTable: TEST_CREATE_TABLE_SPEC,
} as ProviderCapabilities;

function connectionOf(): DatabaseConnection {
  return { id: "pg", name: "conn pg", type: "postgres", createdAt: new Date("2026-01-01") };
}

const realFetch = globalThis.fetch;

const objects: Record<string, DatabaseObject[]> = {
  // A row count, because the trigger sits beside one: the defect the flat explorer's version
  // had was that reaching for the menu HID the number, and only a row that has one can pin it.
  //
  // `ZZ ARCHIVE` holds a SPACE, which a quoted identifier is allowed to and every engine here
  // permits. It is the row that decides whether the ids behind `aria-labelledby` survive a
  // real name: a space inside an IDREF splits the token in two, and both halves resolve to
  // nothing, so the row would silently fall back to naming itself from its contents.
  table: [
    { path: ["app", "orders"], name: "orders", kind: "table", rowCount: 1234 },
    { path: ["app", "ZZ ARCHIVE"], name: "ZZ ARCHIVE", kind: "table", rowCount: 7 },
  ],
  // A status, because the word the engine published is part of the row's name and the fix
  // that removes the button's name from it must not remove this one too.
  view: [{ path: ["app", "order_summary"], name: "order_summary", kind: "view", status: "INVALID" }],
  function: [{ path: ["app", "order_total(integer)"], name: "order_total", kind: "function" }],
};

function installFetch(): void {
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const text = String(url);
    const route = text.slice(text.lastIndexOf("/") + 1);
    const body = JSON.parse(String(init?.body ?? "{}")) as { kind?: string };
    if (route === "containers")
      return Response.json([{ path: ["app"], name: "app", level: 0, isSessionDefault: true }]);
    if (route === "counts") return Response.json({ table: { count: 2 }, view: { count: 1 }, function: { count: 1 } });
    return Response.json(objects[String(body.kind)] ?? []);
  }) as never;
}

/** Every handler, so an action that is missing is the declaration and never the shell. */
function allHandlers(record: string[]): TreeRowActionHandlers {
  return {
    onGenerateSelect: (object) => record.push(`select:${object.name}`),
    onProfileObject: (object) => record.push(`profile:${object.name}`),
    onGenerateCode: (object) => record.push(`code:${object.name}`),
    onGenerateTestData: (object) => record.push(`test-data:${object.name}`),
    onCreateObject: () => record.push("create"),
  };
}

function row(name: string | RegExp): HTMLElement {
  return screen.getByRole("treeitem", { name });
}

/** Opens the tree down to the three object rows, with every handler wired. */
async function openTree(
  record: string[] = [],
  handlers?: TreeRowActionHandlers,
  onObjectClick?: (object: DatabaseObject) => void,
): Promise<void> {
  installFetch();
  render(
    <ObjectTree
      connection={connectionOf()}
      capabilities={oneLevel}
      actions={handlers ?? allHandlers(record)}
      onObjectClick={onObjectClick}
    />,
  );
  await screen.findByRole("treeitem", { name: /Tables/ });
  await userEvent.click(row(/Tables/));
  await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
  await userEvent.click(row(/Views/));
  await waitFor(() => expect(screen.getByText("order_summary")).toBeTruthy());
  await userEvent.click(row(/Functions/));
  await waitFor(() => expect(screen.getByText("order_total")).toBeTruthy());
}

/**
 * Walks to the `orders` row with the keyboard alone, from the single tab stop Tab lands on.
 *
 * The setup above uses clicks to EXPAND, which is not what is under test; from here on
 * nothing is pointed at. It matters that this is the real path: the tree's key handler acts
 * on the row it considers active, not on whatever happens to hold DOM focus, so a test that
 * called `.focus()` on a row would be pressing keys at a row the tree never selected.
 */
async function keyboardToOrders(): Promise<void> {
  const tabStop = screen.getAllByRole("treeitem").find((item) => item.getAttribute("tabindex") === "0");
  tabStop?.focus();
  await userEvent.keyboard("{Home}{ArrowDown}{ArrowDown}");
  expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/orders/table");
}

function menuItems(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("the row menu is driven by the declaration", () => {
  test("the count action reaches its handler from the context menu without activating data", async () => {
    const onGenerateCount = mock(() => {});
    const onObjectClick = mock(() => {});
    await openTree([], { onGenerateCount }, onObjectClick);
    fireEvent.contextMenu(row(/orders/));
    await userEvent.click(screen.getByRole("menuitem", { name: "Generate Count Query" }));
    expect(onGenerateCount).toHaveBeenCalledWith(objects.table[0]);
    expect(onObjectClick).not.toHaveBeenCalled();
  });

  test("a million-row badge carries the complete reported figure in its title", async () => {
    const previous = objects.table[0];
    objects.table[0] = { ...previous, rowCount: 1553900 };
    try {
      await openTree();
      const badge = within(row(/orders/)).getByTestId("tree-row-count");
      expect(badge.textContent).toBe("1.6M");
      expect(badge.title).toContain("1,553,900");
      expect(badge.title).toContain("estimate");
    } finally {
      objects.table[0] = previous;
    }
  });
  test("a writable relation is offered every action the shell handed over", async () => {
    await openTree();
    // `false` means the page took the gesture: the browser's own menu must not open on top
    // of this one. It is also the control for the routine case below, where the same call
    // has to answer `true`.
    expect(fireEvent.contextMenu(row(/orders/))).toBe(false);
    expect(menuItems()).toEqual(["Generate Query", "Profile Table", "Generate Code", "Generate Test Data"]);
  });

  test("a read-only connection's row menu offers no maintenance item (#1418)", async () => {
    const withMaintenance = {
      ...oneLevel,
      supportsMaintenance: true,
      maintenanceOperations: ["vacuum", "analyze"],
    } as ProviderCapabilities;
    // The maintenance page is one more destination the shell hands over; without it no item is offered at all.
    const handlers = { ...allHandlers([]), onOpenMaintenance: () => undefined };
    const openOrders = async (connection: DatabaseConnection) => {
      installFetch();
      render(<ObjectTree connection={connection} capabilities={withMaintenance} actions={handlers} />);
      await screen.findByRole("treeitem", { name: /Tables/ });
      await userEvent.click(row(/Tables/));
      await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
      fireEvent.contextMenu(row(/orders/));
      return menuItems();
    };

    const writable = await openOrders(connectionOf());
    expect(writable).toEqual(expect.arrayContaining(["Analyze Table", "Vacuum Table"]));
    cleanup();

    const readOnly = await openOrders({ ...connectionOf(), readOnly: true });
    expect(readOnly).toEqual(writable.filter((item) => item !== "Analyze Table" && item !== "Vacuum Table"));
  });

  test("a relation that declares no row writes is offered everything but the row writer", async () => {
    await openTree();
    fireEvent.contextMenu(row(/order_summary/));
    // The kind's own word, from the declaration: the same menu reads "Profile View" here.
    expect(menuItems()).toEqual(["Generate Query", "Profile View", "Generate Code"]);
  });

  test("a routine gets no menu at all, and the browser's own menu is left alone", async () => {
    await openTree();
    const event = fireEvent.contextMenu(row(/order_total/));
    expect(screen.queryByRole("menu")).toBeNull();
    // Not prevented: there is nothing to offer, so the page must not swallow the gesture.
    expect(event).toBe(true);
  });

  test("the folder of a writable kind offers creating one, and the others offer nothing", async () => {
    await openTree();
    fireEvent.contextMenu(row(/Tables/));
    expect(menuItems()).toEqual(["Create Table"]);

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.contextMenu(row(/Views/));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("a container is offered nothing", async () => {
    await openTree();
    fireEvent.contextMenu(row(/app/));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("a row that has a menu says so, and a row that has none does not", async () => {
    await openTree();
    expect(row(/orders/).getAttribute("aria-haspopup")).toBe("menu");
    expect(row(/order_total/).hasAttribute("aria-haspopup")).toBe(false);
    expect(row(/app/).hasAttribute("aria-haspopup")).toBe(false);
  });

  test("a shell that handed over nothing gets no menu anywhere", async () => {
    await openTree([], {});
    fireEvent.contextMenu(row(/orders/));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(row(/orders/).hasAttribute("aria-haspopup")).toBe(false);
  });
});

describe("the row menu reads the engine's catalog entry", () => {
  test("the row menu offers what the engine's catalog entry states for its dialect row", async () => {
    // A planted package engine whose entry states a dialect row, and a crafted copy of the catalog whose row for it says
    // the opposite about Generate Code: the menu answers the catalog it renders in, beside JSON capabilities that name
    // no dialect. No bundled engine states a dialect row since LibreDB's moved into its provider package (#3182), so the
    // row states whichever offer the planted one holds.
    const planted = plantedEditorEngine();
    const bundled = planted.catalog;
    const engine = planted.engine;
    const offers = engine.client.editor.dialect?.offersCodeGeneration === true;
    const crafted = craftedCatalog(bundled, (copy) => {
      const dialect = engineIn(copy, engine.id).client.editor.dialect;
      if (dialect === null) throw new Error("the crafted copy lost its dialect row");
      dialect.offersCodeGeneration = !offers;
    });
    const capabilities = { ...oneLevel, queryLanguage: "json" } as ProviderCapabilities;
    const connection: DatabaseConnection = { ...connectionOf(), type: engine.id as DatabaseConnection["type"] };
    const menuOf = async (catalog: ClientCatalog): Promise<string[]> => {
      installFetch();
      render(<ObjectTree connection={connection} capabilities={capabilities} actions={allHandlers([])} />, { catalog });
      await screen.findByRole("treeitem", { name: /Tables/ });
      await userEvent.click(row(/Tables/));
      await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
      fireEvent.contextMenu(row(/orders/));
      return menuItems();
    };

    expect((await menuOf(bundled)).includes("Generate Code")).toBe(offers);
    cleanup();
    expect((await menuOf(crafted)).includes("Generate Code")).toBe(!offers);
  });
});

describe("the row menu draws refused statements", () => {
  test("Generate Query and Generate Count Query are drawn disabled with Studio's sentence where the engine's statements are refused", async () => {
    const onGenerateSelect = mock(() => {});
    const onGenerateCount = mock(() => {});
    const onProfileObject = mock(() => {});
    await openTree([], {
      onGenerateSelect,
      onGenerateCount,
      onProfileObject,
      statementsRefused: DIALECT_GENERATORS_REFUSED_SENTENCE,
    });
    fireEvent.contextMenu(row(/orders/));
    const menu = screen.getByRole("menu");
    for (const name of ["Generate Query", "Generate Count Query"]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.getAttribute("title")).toBe(DIALECT_GENERATORS_REFUSED_SENTENCE);
      const described = document.getElementById(item.getAttribute("aria-describedby") ?? "");
      expect(described?.textContent).toBe(DIALECT_GENERATORS_REFUSED_SENTENCE);
      await userEvent.click(item);
      expect(screen.getByRole("menu")).toBe(menu);
    }
    // Enter on a refused item runs nothing either, and keeps the menu open.
    within(menu).getByRole("menuitem", { name: "Generate Query" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(onGenerateSelect).not.toHaveBeenCalled();
    expect(onGenerateCount).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBe(menu);
    // An item the refusal does not cover still runs.
    const profile = within(menu).getByRole("menuitem", { name: "Profile Table" });
    expect(profile.getAttribute("aria-disabled")).toBeNull();
    await userEvent.click(profile);
    expect(onProfileObject).toHaveBeenCalledWith(objects.table[0]);
  });

  test("with no refusal the two items are drawn enabled", async () => {
    await openTree([], { onGenerateSelect: mock(() => {}), onGenerateCount: mock(() => {}), statementsRefused: null });
    fireEvent.contextMenu(row(/orders/));
    for (const name of ["Generate Query", "Generate Count Query"]) {
      const item = within(screen.getByRole("menu")).getByRole("menuitem", { name });
      expect(item.getAttribute("aria-disabled")).toBeNull();
      expect(item.getAttribute("title")).toBeNull();
    }
  });
});

describe("the row menu runs its action", () => {
  test("an item hands the shell the object the row was built from, and closes", async () => {
    const record: string[] = [];
    await openTree(record);
    fireEvent.contextMenu(row(/orders/));

    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Profile Table" }));
    expect(record).toEqual(["profile:orders"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("creating an object is offered on the folder and takes no target", async () => {
    const record: string[] = [];
    await openTree(record);
    fireEvent.contextMenu(row(/Tables/));

    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Create Table" }));
    expect(record).toEqual(["create"]);
  });
});

describe("the row menu is reachable without a pointer", () => {
  test("the ContextMenu key opens the menu on the focused row", async () => {
    const record: string[] = [];
    await openTree(record);
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    expect(menuItems()).toHaveLength(4);
    // Focus is INSIDE the menu, so the next key press goes to it rather than to the tree.
    expect(document.activeElement?.textContent).toBe("Generate Query");
  });

  test("Shift+F10 opens it too, which is what a keyboard without a menu key has", async () => {
    await openTree();
    await keyboardToOrders();
    fireEvent.keyDown(row(/orders/), { key: "F10", shiftKey: true });
    expect(screen.queryByRole("menu")).not.toBeNull();
  });

  test("plain F10 is left to the browser", async () => {
    await openTree();
    await keyboardToOrders();
    fireEvent.keyDown(row(/orders/), { key: "F10" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("Down and Up walk the items and wrap, and Enter runs the one that is focused", async () => {
    const record: string[] = [];
    await openTree(record);
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Profile Table");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement?.textContent).toBe("Generate Test Data");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Generate Query");

    await userEvent.keyboard("{Enter}");
    expect(record).toEqual(["select:orders"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("Home and End jump to the first and the last item", async () => {
    await openTree();
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    await userEvent.keyboard("{End}");
    expect(document.activeElement?.textContent).toBe("Generate Test Data");
    await userEvent.keyboard("{Home}");
    expect(document.activeElement?.textContent).toBe("Generate Query");
  });

  test("Escape closes the menu and hands focus back to the row it was opened on", async () => {
    await openTree();
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/orders/table"));
  });

  test("a key the menu does not claim is left alone, and the tree does not act on it either", async () => {
    await openTree();
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    // ArrowLeft is the tree's collapse key. With the menu open it must not reach the tree,
    // or an open menu would be collapsing rows behind itself.
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.queryByRole("menu")).not.toBeNull();
    expect(row(/Tables/).getAttribute("aria-expanded")).toBe("true");
  });

  test("the tree keeps exactly one tab stop while the menu is open", async () => {
    await openTree();
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    const tabbable = screen.getAllByRole("treeitem").filter((item) => item.getAttribute("tabindex") === "0");
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0].getAttribute("data-row-id")).toBe("app/orders/table");
  });

  test("focus leaving the menu closes it", async () => {
    await openTree();
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    await userEvent.tab();
    /*
     * `=== null` rather than `toBeNull()` on the node, here and at the two other absence polls in
     * this file. A poll that FAILS makes bun pretty-print the menu, which means walking the whole
     * happy-dom node's object graph: 301 ms for a 260-node subtree, measured. waitFor's 5 s budget
     * is then gone in a few polls and a busy machine reds a healthy test. The boolean costs 0 ms.
     */
    await waitFor(() => expect(screen.queryByRole("menu") === null).toBe(true));
  });

  test("Shift+Tab goes back to the row, and Tab goes on from the menu", async () => {
    await openTree();
    const orders = row(/orders/);
    fireEvent.contextMenu(orders);
    await userEvent.tab({ shift: true });
    await waitFor(() => expect(screen.queryByRole("menu") === null).toBe(true));
    expect(document.activeElement).toBe(orders);
    fireEvent.contextMenu(orders);
    await userEvent.tab();
    await waitFor(() => expect(screen.queryByRole("menu") === null).toBe(true));
    // Past the tree, not on the row's own button inside it.
    expect(screen.getByRole("tree").contains(document.activeElement)).toBe(false);
  });

  test("a click outside the menu closes it", async () => {
    // The other way out, and NOT the same code path as Tab: Tab is a key the menu handles,
    // while a pointer press elsewhere only ever reaches it as focus leaving.
    await openTree();
    fireEvent.contextMenu(row(/orders/));
    expect(screen.queryByRole("menu")).not.toBeNull();

    await userEvent.click(document.body);
    await waitFor(() => expect(screen.queryByRole("menu") === null).toBe(true));
  });
});

/**
 * The viewport happy-dom renders into, read rather than assumed: every placement expectation
 * below is arithmetic on these two numbers, so a harness that changed them would change the
 * expectations rather than silently pass.
 */
const VIEWPORT = { width: window.innerWidth, height: window.innerHeight };

describe("the row menu stays inside the viewport", () => {
  test("a menu with room below opens below its anchor", () => {
    expect(menuPlacement({ x: 10, top: 100, bottom: 120 }, 4, VIEWPORT)).toEqual({ top: 120, left: 10 });
  });

  test("a menu with no room below opens ABOVE the anchor, not over it", () => {
    // The bottom edge of the menu lands on the anchor's TOP, which is why the anchor carries
    // two edges: on the keyboard path that is the row's top, so the row stays visible.
    const near = VIEWPORT.height - 10;
    expect(menuPlacement({ x: 10, top: near, bottom: near + 5 }, 4, VIEWPORT)).toEqual({
      bottom: VIEWPORT.height - near,
      left: 10,
    });
  });

  test("a menu that fits neither way is pinned to the top edge and scrolls", () => {
    const tall = Math.ceil(VIEWPORT.height / 28) + 4;
    expect(menuPlacement({ x: 10, top: 20, bottom: 30 }, tall, VIEWPORT)).toEqual({
      top: 0,
      maxHeight: VIEWPORT.height,
      left: 10,
    });
  });

  test("a menu with no room to the right opens leftward from its anchor", () => {
    const near = VIEWPORT.width - 10;
    expect(menuPlacement({ x: near, top: 100, bottom: 120 }, 4, VIEWPORT)).toEqual({
      top: 120,
      right: VIEWPORT.width - near,
    });
  });

  test("a menu with room on neither side is pinned to the left edge", () => {
    expect(menuPlacement({ x: 10, top: 100, bottom: 120 }, 4, { width: 200, height: VIEWPORT.height })).toEqual({
      top: 120,
      left: 0,
    });
  });

  test("the height counts the border as well as the padding", () => {
    // `p-1` is 4px top and bottom and the box carries a 1px border on each side, which
    // `getBoundingClientRect` includes: four items are 112 + 8 + 2 = 122 tall. Asserted one
    // pixel either side of the fold, so the arithmetic and the rendered box cannot drift
    // apart by even the two pixels the border contributes.
    const height = 4 * 28 + 10;
    const justFits = { x: 10, top: 0, bottom: VIEWPORT.height - height };
    expect(menuPlacement(justFits, 4, VIEWPORT)).toEqual({ top: justFits.bottom, left: 10 });

    const oneTooLow = { x: 10, top: 300, bottom: VIEWPORT.height - height + 1 };
    expect(menuPlacement(oneTooLow, 4, VIEWPORT)).toEqual({ bottom: VIEWPORT.height - 300, left: 10 });
  });

  test("a menu pinned under its cap can still be scrolled to the items the cap hides", () => {
    // The third vertical case is only usable if the box scrolls. Nothing else in this file
    // can reach it: the tree offers at most six actions, so the menu is rendered directly
    // with enough items to overflow the viewport, which is the state the cap exists for.
    const tall = Math.ceil(VIEWPORT.height / 28) + 4;
    const actions = Array.from({ length: tall }, (_, index) => ({
      id: `a${index}`,
      label: `Item ${index}`,
      icon: Plus,
      run: () => {},
    }));
    render(
      <RowMenu actions={actions} anchor={{ x: 10, top: 20, bottom: 30 }} label="Actions for x" onClose={() => {}} />,
    );

    const menu = screen.getByRole("menu");
    expect(menu.style.maxHeight).toBe(`${VIEWPORT.height}px`);
    // A capped box that cannot scroll hides the items it clipped with no way to reach them,
    // which is the same unreachable-item defect the placement exists to prevent.
    expect(menu.className).toContain("overflow-y-auto");
  });

  test("the keyboard path anchors on the row's BOX, so a flipped menu sits above the row", async () => {
    // happy-dom measures every element as zero, so the row's box is supplied here rather than
    // rendered. Without it both edges of the anchor read 0 and the two of them cannot be told
    // apart, which is exactly the confusion this asserts against: a menu flipped on
    // `box.bottom` would cover the row it belongs to.
    await openTree();
    const target = row(/orders/);
    const box = { x: 5, y: 700, top: 700, bottom: 728, left: 5, right: 200, width: 195, height: 28 };
    target.getBoundingClientRect = () => ({ ...box, toJSON: () => box }) as DOMRect;
    await keyboardToOrders();
    await userEvent.keyboard("{ContextMenu}");

    const menu = screen.getByRole("menu");
    expect(menu.style.bottom).toBe(`${VIEWPORT.height - box.top}px`);
    expect(menu.style.left).toBe(`${box.left}px`);
  });

  test("the last row in the sidebar gets a menu whose items are all on screen", async () => {
    // The regression this guards, end to end: the flat explorer's Radix menu flipped, so a
    // right click on the last table always produced a usable menu. A fixed element that
    // overflows the viewport cannot be scrolled to, so an item below the fold is unreachable.
    await openTree();
    const bottom = VIEWPORT.height - 30;
    fireEvent.contextMenu(row(/orders/), { clientX: 12, clientY: bottom });

    const menu = screen.getByRole("menu");
    expect(menu.style.top).toBe("");
    expect(menu.style.bottom).toBe(`${VIEWPORT.height - bottom}px`);

    // The control, same menu and same fixture, where there IS room below.
    fireEvent.keyDown(menu, { key: "Escape" });
    fireEvent.contextMenu(row(/orders/), { clientX: 12, clientY: 40 });
    expect(screen.getByRole("menu").style.top).toBe("40px");
    expect(screen.getByRole("menu").style.bottom).toBe("");
  });
});

describe("the row menu and the rows under it", () => {
  test("a menu opened on one row is replaced by a menu opened on another", async () => {
    await openTree();
    fireEvent.contextMenu(row(/orders/));
    expect(menuItems()).toHaveLength(4);

    fireEvent.contextMenu(row(/order_summary/));
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(menuItems()).toEqual(["Generate Query", "Profile View", "Generate Code"]);
  });

  test("a row that stops existing under an open menu takes the menu with it", async () => {
    // The declaration can change while a menu is open - a host re-declares, or provider
    // metadata lands late - and the row the menu was opened on then stops existing without
    // anything having touched focus. Nothing here is clicked for that reason: a click would
    // close the menu through focus and the derivation would never be reached.
    installFetch();
    const { rerender } = render(
      <ObjectTree connection={connectionOf()} capabilities={oneLevel} actions={allHandlers([])} />,
    );
    await screen.findByRole("treeitem", { name: /Tables/ });
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
    fireEvent.contextMenu(row(/orders/));
    expect(screen.queryByRole("menu")).not.toBeNull();

    const withoutTables = { ...oneLevel, objectKinds: [] } as ProviderCapabilities;
    rerender(<ObjectTree connection={connectionOf()} capabilities={withoutTables} actions={allHandlers([])} />);

    // The container survives, so the tree is still rendering rows: this is the menu's own
    // row going away, not the whole tree being replaced by a panel.
    expect(screen.getByRole("treeitem", { name: /app/ })).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("collapsing the row the menu belongs to closes the menu", async () => {
    await openTree();
    fireEvent.contextMenu(row(/orders/));
    expect(screen.queryByRole("menu")).not.toBeNull();

    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.queryByText("orders") === null).toBe(true));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

/**
 * The visible trigger (Task 33).
 *
 * Right click, the ContextMenu key and Shift+F10 are all the menu had, and none of the three
 * is discoverable: a reader who does not try them never learns the six actions exist. The
 * flat explorer had an ellipsis button and the tree did not carry it over, with no recorded
 * decision behind dropping it.
 *
 * Two things are asserted here that the design turns on. The trigger appears EXACTLY where
 * the right click already opens something, because a visible control that opens nothing is
 * worse than no control at all. And the row count is still there while the trigger is
 * showing: the flat explorer's version shared one box with the count and swapped the two on
 * hover, so reaching for the menu hid the number, which is the regression this must not
 * reproduce.
 */
function trigger(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("the row menu has a visible trigger", () => {
  test("a row with actions carries one, and a row with nothing to offer carries none", async () => {
    await openTree();
    expect(within(row(/orders/)).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    expect(within(row(/Tables/)).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    // The three gate outcomes that have no action today. A trigger here would open an
    // empty menu, which is the one state worse than the undiscoverable one.
    expect(within(row(/order_total/)).queryByTestId("tree-row-menu-trigger")).toBeNull();
    expect(within(row(/order_summary/)).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    expect(within(row(/app/)).queryByTestId("tree-row-menu-trigger")).toBeNull();
  });

  test("a shell that handed over nothing gets no trigger either", async () => {
    // The same predicate the right click reads: this is the case where the DECLARATION
    // offers plenty and the SHELL offers none.
    await openTree([], {});
    expect(screen.queryAllByTestId("tree-row-menu-trigger")).toHaveLength(0);
  });

  test("the trigger is named after its own row rather than a bare More", async () => {
    await openTree();
    expect(trigger("Actions for orders")).toBe(within(row(/orders/)).getByTestId("tree-row-menu-trigger"));
    expect(trigger("Actions for Tables")).toBe(within(row(/Tables/)).getByTestId("tree-row-menu-trigger"));
    expect(trigger("Actions for orders").getAttribute("aria-haspopup")).toBe("menu");
  });

  test("clicking it opens the same menu the right click opens", async () => {
    await openTree();
    fireEvent.contextMenu(row(/orders/));
    const byPointer = menuItems();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    await userEvent.click(trigger("Actions for orders"));
    expect(menuItems()).toEqual(byPointer);
  });

  test("clicking it opens the menu and NOT the row it sits in", async () => {
    // The tree delegates click at its root, so without the gesture stopping at the button a
    // press would open the table in a tab behind the menu it just opened.
    const opened: string[] = [];
    await openTree([], undefined, (object) => opened.push(object.name));
    await userEvent.click(trigger("Actions for orders"));
    expect(screen.queryByRole("menu")).not.toBeNull();
    expect(opened).toEqual([]);
  });

  test("it says whether the menu it owns is open", async () => {
    await openTree();
    expect(trigger("Actions for orders").getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(trigger("Actions for orders"));
    expect(trigger("Actions for orders").getAttribute("aria-expanded")).toBe("true");
  });

  test("Tab from the active row reaches the trigger, and Enter opens the menu there", async () => {
    // Reachable without a pointer, and without a second tab stop per mounted row: only the
    // row holding the tree's roving tabindex offers its trigger to Tab.
    const opened: string[] = [];
    await openTree([], undefined, (object) => opened.push(object.name));
    await keyboardToOrders();
    await userEvent.tab();
    expect(document.activeElement).toBe(trigger("Actions for orders"));

    await userEvent.keyboard("{Enter}");
    expect(menuItems()).toHaveLength(4);
    expect(document.activeElement?.textContent).toBe("Generate Query");
    // The keydown stopped at the button: the tree's own Enter would have opened the table.
    expect(opened).toEqual([]);
  });

  test("only the active row offers its trigger to Tab", async () => {
    await openTree();
    await keyboardToOrders();
    const tabbable = screen
      .getAllByTestId("tree-row-menu-trigger")
      .filter((button) => button.getAttribute("tabindex") === "0");
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toBe(trigger("Actions for orders"));
  });

  test("the row count is still there, and still where it was, while the trigger is showing", async () => {
    await openTree();
    const orders = row(/orders/);
    expect(within(orders).getByTestId("tree-row-count").textContent).toBe("1.2K");
    expect(within(orders).getByTestId("tree-row-count").title).toContain("1,234");
    expect(within(orders).getByTestId("tree-row-count").title).toContain("estimate");
    // The flat explorer's defect, pinned: the count must not be tied to the hover state that
    // reveals the trigger, in either direction - hidden, or pushed leftward under the pointer.
    expect(within(orders).getByTestId("tree-row-count").className).not.toContain("group-hover");
    expect(within(orders).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    // The slot is reserved by the ROW, on every row, so a row that has no trigger lines its
    // number up with a row that has one.
    expect(orders.className).toContain("pr-7");
    expect(row(/order_total/).className).toContain("pr-7");
  });

  test("the trigger is revealed by hover, by focus, and unconditionally where there is no hover", async () => {
    // happy-dom applies no stylesheet, so the reveal is asserted as the classes that carry
    // it. All three matter separately: hover is the pointer reader's, focus-within is what
    // makes a keyboard reader able to SEE the control they just tabbed to, and a touch
    // device can point at nothing, so there the trigger is simply always there.
    await openTree();
    const button = trigger("Actions for orders");
    expect(button.className).toContain("opacity-0");
    expect(button.className).toContain("group-hover:opacity-100");
    expect(button.className).toContain("group-focus-within:opacity-100");
    expect(button.className).toContain("[@media(hover:none)]:opacity-100");

    // While its own menu is open it stays put rather than fading as the pointer leaves.
    await userEvent.click(button);
    expect(trigger("Actions for orders").className).not.toContain("opacity-0");
  });

  test("a trigger on the last row opens its menu upward, anchored on the button's own box", async () => {
    // The button is an ELEMENT rather than a pointer position, so the anchor is its rect. In
    // a scrolled sidebar the bottom row's menu has to flip, and happy-dom measures every box
    // as zero, so the rect is supplied here.
    await openTree();
    const button = trigger("Actions for orders");
    const box = { x: 220, y: 700, top: 700, bottom: 720, left: 220, right: 240, width: 20, height: 20 };
    button.getBoundingClientRect = () => ({ ...box, toJSON: () => box }) as DOMRect;
    await userEvent.click(button);

    const menu = screen.getByRole("menu");
    expect(menu.style.top).toBe("");
    expect(menu.style.bottom).toBe(`${VIEWPORT.height - box.top}px`);
    expect(menu.style.left).toBe(`${box.left}px`);
  });
});

/**
 * The row's own name (Task 34).
 *
 * The trigger above is a DESCENDANT of the `treeitem`, so a row that names itself from its
 * contents folds the button's name into its own: Chrome computes `APP_ORDERS` as
 * `APP_ORDERS Actions for APP_ORDERS`, measured on the running app before this suite existed.
 * The fix names the row by REFERENCE instead: `aria-labelledby` points at the spans the row
 * already renders, which excludes the button while restating nothing in JavaScript.
 *
 * Why the assertions below are about the REFERENCES and not only about the string: the string
 * cannot see the defect here. `dom-accessibility-api`, which is what `getByRole(..., { name })`
 * computes with, deliberately departs from the spec at step 2C (`w3c/accname#64`) and drops a
 * CONTROL's `aria-label` during recursion, so the contaminated row and the fixed row compute
 * the same name under it. Asserting the string alone would be vacuous in both directions. The
 * string is still pinned, because it is what keeps the ORDER and the CONTENTS of the name
 * right, and the contamination itself is measured in Chrome and recorded in the report.
 */
function nameSources(item: HTMLElement): Element[] {
  const refs = (item.getAttribute("aria-labelledby") ?? "").split(" ").filter((id) => id !== "");
  return refs.map((id) => document.getElementById(id)).filter((element) => element !== null);
}

function nameSourceIds(item: HTMLElement): string[] {
  return nameSources(item).map((element) => element.getAttribute("data-testid") ?? element.tagName);
}

describe("the row names itself, and never the control inside it", () => {
  test("a relation row's name is its label and its count, with the trigger left out", async () => {
    await openTree();
    const orders = row(/orders/);
    // The control is present, which is what makes this non-vacuous: the row carries a button
    // and still does not carry its name.
    expect(within(orders).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    expect(nameSourceIds(orders)).toEqual(["tree-row-label", "tree-row-count"]);
    expect(nameSources(orders).some((element) => element.tagName === "BUTTON")).toBe(false);
    // The badge draws the compact "1.2K", but a screen reader hears the exact figure (#702):
    // `title` is never consulted for a name once the element has text, so the count span
    // carries it in `aria-label`, which `aria-labelledby` resolution does read.
    expect(within(orders).getByTestId("tree-row-count").textContent).toBe("1.2K");
    expect(screen.getByRole("treeitem", { name: "orders 1,234" })).toBe(orders);
  });

  test("a folder row's name is its label and its badge, with the trigger left out", async () => {
    await openTree();
    const tables = row(/Tables/);
    expect(within(tables).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    expect(nameSourceIds(tables)).toEqual(["tree-row-label", "tree-row-badge"]);
    expect(screen.getByRole("treeitem", { name: "Tables 2" })).toBe(tables);
  });

  test("the engine's own status word stays in the name of a row that has a trigger", async () => {
    // The reason an explicit `aria-label` was refused: it would have to restate this word,
    // which the renderer never wrote and the engine owns.
    await openTree();
    const summary = row(/order_summary/);
    expect(within(summary).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    expect(nameSourceIds(summary)).toEqual(["tree-row-label", "tree-row-status"]);
    expect(screen.getByRole("treeitem", { name: "order_summary INVALID" })).toBe(summary);
  });

  test("a row with no trigger keeps exactly the name it had", async () => {
    // The control for the whole change: these three rows never carried a button, so nothing
    // about their names may move.
    await openTree();
    expect(within(row(/order_total/)).queryByTestId("tree-row-menu-trigger")).toBeNull();
    expect(screen.getByRole("treeitem", { name: "order_total" })).toBe(row(/order_total/));
    expect(screen.getByRole("treeitem", { name: "app" })).toBe(row(/app/));
    expect(screen.getByRole("treeitem", { name: "Views 1" })).toBe(row(/Views/));
    expect(nameSourceIds(row(/order_total/))).toEqual(["tree-row-label"]);
  });

  test("every reference resolves to a span inside its own row, whatever the object is named", async () => {
    // `ZZ ARCHIVE` is why this test exists. The ids are derived from the row id, which is
    // unique and may hold a space; an id carrying that space would split the IDREF list and
    // resolve to nothing, and the row would name itself from its contents again without a
    // single attribute looking wrong.
    await openTree();
    for (const item of screen.getAllByRole("treeitem")) {
      const refs = (item.getAttribute("aria-labelledby") ?? "").split(" ").filter((id) => id !== "");
      expect(refs.length).toBeGreaterThan(0);
      const resolved = nameSources(item);
      // At least the label, and every one of them inside THIS row: a collision between two
      // rows' ids would resolve to a span in the other one.
      expect(resolved.length).toBeGreaterThan(0);
      for (const element of resolved) expect(item.contains(element)).toBe(true);
    }
    const archive = row(/ZZ ARCHIVE/);
    expect(nameSourceIds(archive)).toEqual(["tree-row-label", "tree-row-count"]);
    expect(screen.getByRole("treeitem", { name: "ZZ ARCHIVE 7" })).toBe(archive);
  });
});

/**
 * View Source, and the rows that get their FIRST menu from it (#789 Phase 2).
 *
 * Every assertion above this point was written while every action in `row-actions.ts` was
 * gated on `role === "relation"`, which is why a routine row is asserted throughout as the row
 * that has no trigger, no `aria-haspopup` and no menu. This describe is the other side of that
 * fact: hand the SAME tree a declaration where the routine kind carries `hasSource`, and the
 * one predicate `ObjectTree` owns, `actionsFor(row).length > 0`, turns all three on at once.
 * Nothing in `TreeRow.tsx` or `ObjectTree.tsx` changed for this, and that is what is being
 * checked here rather than assumed.
 *
 * It is driven as a person drives it, not rendered and read. Phase 1's QA lesson is that what
 * a person DOES with a row is a third thing beyond what they SEE and what a model is TOLD, and
 * a suite that only opens the menu never learns whether the item runs. So each entry point is
 * ACTIVATED: the pointer through the visible trigger, and the keyboard through the ContextMenu
 * key and Enter, with the object the handler received asserted both times.
 */
const withSource = {
  ...oneLevel,
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
    // The one difference from `oneLevel`, and the whole subject of this describe.
    {
      id: "function",
      role: "routine",
      label: "Function",
      labelPlural: "Functions",
      hasSource: true,
      sourceLanguage: "sql",
    },
  ],
} as ProviderCapabilities;

/** Opens the same three folders as `openTree`, against the source-bearing declaration. */
async function openSourceTree(seen: DatabaseObject[]): Promise<void> {
  installFetch();
  render(
    <ObjectTree
      connection={connectionOf()}
      capabilities={withSource}
      actions={{ ...allHandlers([]), onViewSource: (object) => seen.push(object) }}
    />,
  );
  await screen.findByRole("treeitem", { name: /Functions/ });
  await userEvent.click(row(/Functions/));
  await waitFor(() => expect(screen.getByText("order_total")).toBeTruthy());
  await userEvent.click(row(/Tables/));
  await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
}

describe("View Source gives a routine row its first menu", () => {
  test("the routine row now has a trigger and announces a menu, where before it had neither", async () => {
    const seen: DatabaseObject[] = [];
    await openSourceTree(seen);
    const routine = row(/order_total/);
    expect(routine.getAttribute("aria-haspopup")).toBe("menu");
    expect(within(routine).getByTestId("tree-row-menu-trigger")).toBeTruthy();
  });

  test("the menu holds View Source alone, and the browser's own menu is taken", async () => {
    const seen: DatabaseObject[] = [];
    await openSourceTree(seen);
    // `false` means the page took the gesture. It answers `true` for this same row in the
    // describe above, where the kind declares no source: the two together are the gate.
    expect(fireEvent.contextMenu(row(/order_total/))).toBe(false);
    expect(menuItems()).toEqual(["View Source"]);
  });

  test("ACTIVATING it from the trigger hands the shell the object the row was built from", async () => {
    const seen: DatabaseObject[] = [];
    await openSourceTree(seen);
    await userEvent.click(trigger("Actions for order_total"));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "View Source" }));

    // The OBJECT, so the shell has the path and the kind: a label could not address it.
    expect(seen).toEqual([{ path: ["app", "order_total(integer)"], name: "order_total", kind: "function" }]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("ACTIVATING it from the keyboard alone does the same thing", async () => {
    const seen: DatabaseObject[] = [];
    await openSourceTree(seen);
    const tabStop = screen.getAllByRole("treeitem").find((item) => item.getAttribute("tabindex") === "0");
    tabStop?.focus();
    // To the Functions folder's one row, which is the LAST row of the tree, so it is reached
    // by End rather than by a hand-counted run of ArrowDowns that a fixture change invalidates.
    await userEvent.keyboard("{Home}{End}");
    expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/order_total(integer)/function");

    await userEvent.keyboard("{ContextMenu}");
    expect(document.activeElement?.textContent).toBe("View Source");
    await userEvent.keyboard("{Enter}");
    expect(seen.map((object) => object.name)).toEqual(["order_total"]);
  });

  test("a relation that declares no source is offered its own actions and not this one", async () => {
    // The control that makes the four assertions above a statement about the DECLARATION:
    // the same tree, the same handlers, a kind that declares nothing.
    const seen: DatabaseObject[] = [];
    await openSourceTree(seen);
    fireEvent.contextMenu(row(/orders/));
    expect(menuItems()).toEqual(["Generate Query", "Profile Table", "Generate Code", "Generate Test Data"]);
  });

  test("a shell that cannot show source withholds the item, and the routine row is menu-less again", async () => {
    // The embedded shell's case, and the second half of the gate: the DECLARATION offers
    // source and the SHELL passes no handler.
    installFetch();
    render(<ObjectTree connection={connectionOf()} capabilities={withSource} actions={allHandlers([])} />);
    await screen.findByRole("treeitem", { name: /Functions/ });
    await userEvent.click(row(/Functions/));
    await waitFor(() => expect(screen.getByText("order_total")).toBeTruthy());

    expect(within(row(/order_total/)).queryByTestId("tree-row-menu-trigger")).toBeNull();
    expect(row(/order_total/).hasAttribute("aria-haspopup")).toBe(false);
    expect(fireEvent.contextMenu(row(/order_total/))).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

/**
 * A COLUMN row, which is the one row kind that is offered nothing at all (#789).
 *
 * It is not an object and is not addressable as one: it carries no kind id, so `objectFor` misses
 * and `rowActions` refuses, so `actionsFor(row).length === 0` and the one predicate this component
 * owns withholds the trigger, the `aria-haspopup` and the menu together. The right click then
 * falls through to the browser, which is the same contract a routine row has above.
 *
 * The name check is repeated here rather than left to the object rows: a column row is the first
 * row to reference two new slots, and a slot whose id collided with another row's would resolve to
 * a span in that row without a single attribute looking wrong.
 */
const withColumnKinds = {
  ...oneLevel,
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true, hasColumns: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
    { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
  ],
} as ProviderCapabilities;

/** The same fixture as `installFetch`, plus the describe the twisty asks for. */
function installColumnFetch(): void {
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const text = String(url);
    const route = text.slice(text.lastIndexOf("/") + 1);
    const body = JSON.parse(String(init?.body ?? "{}")) as { kind?: string; path?: string[] };
    if (route === "containers")
      return Response.json([{ path: ["app"], name: "app", level: 0, isSessionDefault: true }]);
    if (route === "counts") return Response.json({ table: { count: 2 }, view: { count: 1 }, function: { count: 1 } });
    if (route === "describe")
      return Response.json({
        path: body.path,
        columns: [
          { name: "id", type: "integer", nullable: false, isPrimary: true },
          { name: "ZZ TOTAL", type: "NUMERIC(10,2)", nullable: true, isPrimary: false },
        ],
        indexes: [],
        foreignKeys: [],
      });
    return Response.json(objects[String(body.kind)] ?? []);
  }) as never;
}

describe("a column row is offered nothing", () => {
  async function openOrdersColumns(): Promise<void> {
    installColumnFetch();
    render(<ObjectTree connection={connectionOf()} capabilities={withColumnKinds} actions={allHandlers([])} />);
    await screen.findByRole("treeitem", { name: /Tables/ });
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
    await userEvent.click(within(row(/orders 1,234/)).getByTestId("tree-row-twisty"));
    await waitFor(() => expect(screen.getByText("ZZ TOTAL")).toBeTruthy());
  }

  function columnRows(): HTMLElement[] {
    return screen.getAllByRole("treeitem").filter((item) => item.getAttribute("aria-level") === "4");
  }

  test("no trigger, no aria-haspopup, and the browser keeps the right click", async () => {
    await openOrdersColumns();
    // The parent has all three, which is what makes the column's absence a statement rather than
    // a tree where nothing has a menu.
    expect(within(row(/orders 1,234/)).getByTestId("tree-row-menu-trigger")).toBeTruthy();
    expect(row(/orders 1,234/).getAttribute("aria-haspopup")).toBe("menu");

    expect(columnRows()).toHaveLength(2);
    for (const column of columnRows()) {
      expect(within(column).queryByTestId("tree-row-menu-trigger")).toBeNull();
      expect(column.hasAttribute("aria-haspopup")).toBe(false);
      // Not prevented: there is nothing to offer, so the page must not swallow the gesture.
      expect(fireEvent.contextMenu(column)).toBe(true);
      expect(screen.queryByRole("menu")).toBeNull();
    }
  });

  test("every reference on a column row resolves to a span inside that row", async () => {
    await openOrdersColumns();
    for (const column of columnRows()) {
      const refs = (column.getAttribute("aria-labelledby") ?? "").split(" ").filter((id) => id !== "");
      expect(refs.length).toBeGreaterThan(0);
      const resolved = nameSources(column);
      expect(resolved.length).toBeGreaterThan(0);
      for (const element of resolved) expect(column.contains(element)).toBe(true);
    }
    // The primary key's mark and the whole declared type are both part of the NAME, in render
    // order, and the trigger-less row carries no other slot. `ZZ TOTAL` holds a space, which is
    // exactly what separates the tokens of `aria-labelledby`, so its id has to survive escaping.
    const [id, total] = columnRows();
    expect(nameSourceIds(id)).toEqual(["tree-row-label", "tree-row-primary", "tree-row-column-type"]);
    expect(screen.getByRole("treeitem", { name: "id Primary key integer" })).toBe(id);
    expect(nameSourceIds(total)).toEqual(["tree-row-label", "tree-row-column-type"]);
    expect(screen.getByRole("treeitem", { name: "ZZ TOTAL NUMERIC(10,2)" })).toBe(total);
  });
});
