import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ObjectTree } from "@/components/object-tree";
import { TREE_ROW_HEIGHT } from "@/components/object-tree/TreeRow";
import type { DatabaseObject, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { plantResizeObserver } from "../../helpers/agent-scroll";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";

const depthZero: ProviderCapabilities = {
  queryLanguage: "json",
  containerLevels: [],
  objectKinds: [{ id: "bucket", role: "container", label: "Bucket", labelPlural: "Buckets" }],
} as unknown as ProviderCapabilities;

const connection: DatabaseConnection = {
  id: "vis-1",
  name: "Buckets",
  type: "postgres",
  createdAt: new Date("2026-01-01"),
};

const buckets: DatabaseObject[] = Array.from({ length: 60 }, (_, index) => ({
  path: [`bucket-${String(index).padStart(2, "0")}`],
  name: `bucket-${String(index).padStart(2, "0")}`,
  kind: "bucket",
}));

let observer: ReturnType<typeof plantResizeObserver>;

beforeEach(() => {
  observer = plantResizeObserver();
});

afterEach(() => {
  cleanup();
  observer.restore();
});

describe("ObjectTree visibility and viewport measurement (#3860)", () => {
  test("re-measures the viewport when resized, ignores zero while hidden, and disconnects on unmount", async () => {
    const source = async (_conn: DatabaseConnection, request: { readonly route: string }) =>
      request.route === "counts" ? { bucket: { count: buckets.length } } : buckets;

    const { unmount } = render(<ObjectTree connection={connection} capabilities={depthZero} source={source} />);

    const folder = await screen.findByRole("treeitem", { name: /Buckets/ });
    act(() => folder.click());
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /bucket-00/ })).toBeTruthy());

    const tree = screen.getByRole("tree", { name: "Database objects" });
    let height = TREE_ROW_HEIGHT * 5;
    Object.defineProperty(tree, "clientHeight", { configurable: true, get: () => height });

    // Growing the container mounts more rows (5 rows + 8 overscan = 13 rows total, 12 buckets after folder).
    act(() => observer.resized());
    expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(13);

    // Zero height while hidden must not drop the last measured viewport height (which would fall back to 640px).
    height = 0;
    act(() => observer.resized());
    expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(13);

    // Growing further on reveal updates the virtual window immediately.
    height = TREE_ROW_HEIGHT * 20;
    act(() => observer.resized());
    expect(tree.querySelectorAll('[role="treeitem"]').length).toBe(28);

    expect(observer.made()).toBeGreaterThan(0);
    unmount();

    // After unmount, observer callbacks are disconnected and cannot touch state.
    height = TREE_ROW_HEIGHT * 30;
    act(() => observer.resized());
  });

  test("drops an open row menu and focus request when hidden without stealing focus on return", async () => {
    const source = async (_conn: DatabaseConnection, request: { readonly route: string }) =>
      request.route === "counts" ? { bucket: { count: 1 } } : [buckets[0]];
    const caps = {
      queryLanguage: "json",
      containerLevels: [],
      objectKinds: [{ id: "bucket", role: "container", label: "Bucket", labelPlural: "Buckets", hasSource: true }],
    } as unknown as ProviderCapabilities;

    const { rerender } = render(
      <>
        <button type="button">Keys tab</button>
        <ObjectTree
          connection={connection}
          capabilities={caps}
          source={source}
          actions={{ onViewSource: () => {} }}
          hidden={false}
        />
      </>,
    );

    const folder = await screen.findByRole("treeitem", { name: /Buckets/ });
    await userEvent.click(folder);
    const trigger = await screen.findByRole("button", { name: "Actions for bucket-00" });
    await userEvent.click(trigger);
    expect(screen.getByTestId("tree-row-menu")).toBeTruthy();

    const keysTab = screen.getByRole("button", { name: "Keys tab" });
    keysTab.focus();
    rerender(
      <>
        <button type="button">Keys tab</button>
        <ObjectTree
          connection={connection}
          capabilities={caps}
          source={source}
          actions={{ onViewSource: () => {} }}
          hidden
        />
      </>,
    );
    expect(screen.queryByTestId("tree-row-menu")).toBeNull();
    expect(document.activeElement).toBe(keysTab);

    rerender(
      <>
        <button type="button">Keys tab</button>
        <ObjectTree
          connection={connection}
          capabilities={caps}
          source={source}
          actions={{ onViewSource: () => {} }}
          hidden={false}
        />
      </>,
    );
    expect(screen.queryByTestId("tree-row-menu")).toBeNull();
    expect(document.activeElement).toBe(keysTab);
  });
});
