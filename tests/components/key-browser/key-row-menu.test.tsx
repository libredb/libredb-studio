import "../../setup-dom";
import { mockToastError, mockToastSuccess } from "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

import { KeyBrowser, type KeyBrowserProps } from "@/components/key-browser/KeyBrowser";
import { KEY_ROW_HEIGHT } from "@/components/key-browser/tree";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The menu of a key's row (#3855): the object tree's own menu, over what a KEY can be asked to do.
 *
 * Nothing of the menu is mocked, for the reason the object tree's suite states: its focus behaviour is what is
 * worth asserting.
 */

const CONNECTION: DatabaseConnection = {
  id: "keys-1",
  name: "Local key store",
  type: "acmekeys" as string,
  host: "127.0.0.1",
  port: 6380,
  createdAt: new Date(0),
};

/** `app:env` is a key, `app:*` a folder, and `user:42` a key that is a folder too. */
const KEYS = ["app:env", "user:42", "user:42:profile"];

let copied: string[] = [];
let clipboard: (text: string) => Promise<void> = async () => {};

beforeEach(() => {
  copied = [];
  clipboard = async (text) => {
    copied.push(text);
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: (text: string) => clipboard(text) },
  });
  mockToastSuccess.mockClear();
  mockToastError.mockClear();
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

/** The panel with both folders open, so every key of KEYS is a row. */
async function open(props: Partial<KeyBrowserProps> = {}) {
  mockGlobalFetch({ "/api/db/keys/scan": { json: { keys: KEYS, cursor: "0", total: 3, types: {} } } });
  const view = render(
    <KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} {...props} />,
  );
  fireEvent.click(await screen.findByText("app:*"));
  fireEvent.click(screen.getByText("user:*"));
  return view;
}

/** One page of a walk that has more, held back until the test lets it land; `cursor` is where the walk stands after it. */
function heldPage(first: readonly string[], second: readonly string[], cursor = "0") {
  let land = (): void => {};
  let asked = 0;
  mockGlobalFetch({
    "/api/db/keys/scan": async () => {
      asked += 1;
      const total = first.length + second.length;
      if (asked === 1) return { json: { keys: first, cursor: "7", total, types: {} } };
      await new Promise<void>((resolve) => {
        land = resolve;
      });
      return { json: { keys: second, cursor, total, types: {} } };
    },
  });
  return { land: () => act(async () => land()) };
}

/** The tree's box measured at `height` and scrolled to `scrollTop`, which the DOM here does neither of by itself. */
function scrollTree(height: number, scrollTop: number): void {
  const tree = screen.getByRole("tree");
  Object.defineProperty(tree, "clientHeight", { configurable: true, value: height });
  tree.scrollTop = scrollTop;
  fireEvent.scroll(tree);
}

/** The names of the rows a box `height` tall shows, by where each mounted row is drawn. */
function inView(height: number): string[] {
  const { scrollTop } = screen.getByRole("tree");
  return screen
    .getAllByRole("treeitem")
    .filter((item) => {
      const top = Number.parseFloat(item.style.top);
      return top >= scrollTop && top < scrollTop + height;
    })
    .map((item) => item.title);
}

const row = (title: RegExp): HTMLElement => {
  const found = screen.getAllByRole("treeitem").find((item) => title.test(item.title));
  if (found === undefined) throw new Error(`no row is titled ${String(title)}`);
  return found;
};
/**
 * What a row is announced as, read off the elements it names itself by. The name computation of this DOM leaves a
 * nested button out where a browser reads it, so it cannot tell a row named by reference from one named by contents.
 */
const announced = (item: HTMLElement): string =>
  (item.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .flatMap((id) => document.getElementById(id)?.textContent ?? [])
    .join(" ");
const trigger = (item: HTMLElement): HTMLElement | null => within(item).queryByTestId("tree-row-menu-trigger");
const items = (): string[] =>
  within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
const choose = (name: string): void => {
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name }));
};

describe("the menu of a key's row", () => {
  test("a right click opens it, and Copy name copies the key's full name", async () => {
    await open();
    const env = row(/^app:env$/);
    expect(env.getAttribute("aria-haspopup")).toBe("menu");
    // `false`: the browser's own menu is kept from opening over this one.
    expect(fireEvent.contextMenu(env, { clientX: 20, clientY: 30 })).toBe(false);
    expect(screen.getByRole("menu").getAttribute("aria-label")).toBe("Actions for app:env");
    expect(items()).toEqual(["Copy name"]);
    choose("Copy name");
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith("Key name copied to clipboard"));
    expect(copied).toEqual(["app:env"]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(env);
  });

  test("a copy the browser refuses is said, and never reported as done", async () => {
    clipboard = async () => {
      throw new Error("denied");
    };
    await open();
    fireEvent.contextMenu(row(/^app:env$/));
    choose("Copy name");
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        "Could not copy the key name: this page has no access to the clipboard",
      ),
    );
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });

  test("Open is the row's own activation, and is offered only where a shell opens keys", async () => {
    const opened: unknown[] = [];
    await open({ onOpenKey: (...call) => opened.push(call) });
    fireEvent.contextMenu(row(/^app:env$/));
    expect(items()).toEqual(["Open", "Copy name"]);
    choose("Open");
    expect(opened).toEqual([["app:env", null, null]]);
  });

  test("Download is offered only where it is handed over, and is asked for by the key's full name", async () => {
    const downloaded: string[] = [];
    await open({ onOpenKey: () => {}, onDownload: (key) => downloaded.push(key) });
    fireEvent.contextMenu(row(/^app:env$/));
    expect(items()).toEqual(["Open", "Download", "Copy name"]);
    choose("Download");
    expect(downloaded).toEqual(["app:env"]);
  });

  test("the actions the engine declares for its keys follow, each run with the key's full name", async () => {
    const ran: unknown[] = [];
    await open({
      rowActions: [
        { id: "describe", label: "Describe" },
        { id: "history", label: "History" },
      ],
      onRowAction: (...call) => ran.push(call),
    });
    fireEvent.contextMenu(row(/^app:env$/));
    expect(items()).toEqual(["Copy name", "Describe", "History"]);
    choose("History");
    expect(ran).toEqual([["app:env", "history"]]);
  });

  test("a declared action is not drawn where the shell runs none", async () => {
    await open({ rowActions: [{ id: "describe", label: "Describe" }] });
    fireEvent.contextMenu(row(/^app:env$/));
    expect(items()).toEqual(["Copy name"]);
  });

  test("a folder that is no key has no menu, and the gesture is left to the browser", async () => {
    await open();
    const folder = row(/^app:\*/);
    expect(folder.getAttribute("aria-haspopup")).toBeNull();
    expect(trigger(folder)).toBeNull();
    expect(fireEvent.contextMenu(folder)).toBe(true);
    fireEvent.keyDown(folder, { key: "F10", shiftKey: true });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("a row that is a key and a folder offers the KEY's menu", async () => {
    await open();
    fireEvent.contextMenu(row(/^user:42\b/));
    choose("Copy name");
    await waitFor(() => expect(copied).toEqual(["user:42"]));
  });

  test("the visible button opens it without activating the row", async () => {
    const opened: unknown[] = [];
    await open({ onOpenKey: (...call) => opened.push(call) });
    const button = trigger(row(/^app:env$/)) as HTMLElement;
    expect(button.getAttribute("aria-label")).toBe("Actions for app:env");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // Drawn without a hover where there is none to have, which is how a touch reader finds it.
    expect(button.className).toContain("[@media(hover:none)]:opacity-100");
    fireEvent.click(button);
    expect(items()).toEqual(["Open", "Copy name"]);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(opened).toEqual([]);
  });

  test("the keyboard opens it on the focused row, walks it, and Escape gives the row its focus back", async () => {
    const opened: unknown[] = [];
    await open({ onOpenKey: (...call) => opened.push(call) });
    const user = userEvent.setup();
    const env = row(/^app:env$/);
    act(() => env.focus());
    // F10 alone is the browser's.
    await user.keyboard("{F10}");
    expect(screen.queryByRole("menu")).toBeNull();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(document.activeElement?.textContent).toBe("Open");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Copy name");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(env);
    await user.keyboard("{ContextMenu}");
    expect(items()).toEqual(["Open", "Copy name"]);
    expect(opened).toEqual([]);
  });

  test("Tab reaches the button of the focused row alone, and Enter on it opens the menu, not the key", async () => {
    const opened: unknown[] = [];
    await open({ onOpenKey: (...call) => opened.push(call) });
    const user = userEvent.setup();
    const env = row(/^app:env$/);
    act(() => env.focus());
    expect(trigger(env)?.tabIndex).toBe(0);
    expect(trigger(row(/^user:42\b/))?.tabIndex).toBe(-1);
    await user.tab();
    expect(document.activeElement).toBe(trigger(env));
    await user.keyboard("{Enter}");
    expect(items()).toEqual(["Open", "Copy name"]);
    expect(opened).toEqual([]);
  });

  test("the menu goes with its key: a walk that no longer holds the key draws no menu for it", async () => {
    const { rerender } = await open();
    fireEvent.contextMenu(row(/^app:env$/));
    expect(screen.getByRole("menu")).toBeTruthy();
    mockGlobalFetch({ "/api/db/keys/scan": { json: { keys: ["other"], cursor: "0", total: 1, types: {} } } });
    rerender(
      <KeyBrowser connection={{ ...CONNECTION, id: "keys-2" }} capability={{ defaultCount: 500, maxCount: 1000 }} />,
    );
    await screen.findByText("other");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("an engine with another separator is asked, copied and announced by the key's own name", async () => {
    mockGlobalFetch({ "/api/db/keys/scan": { json: { keys: ["app/env"], cursor: "0", total: 1, types: {} } } });
    const ran: unknown[] = [];
    render(
      <KeyBrowser
        connection={CONNECTION}
        capability={{
          defaultCount: 500,
          maxCount: 1000,
          separator: "/",
          cursor: "opaque",
          pattern: "prefix",
          totalScope: "walk",
        }}
        rowActions={[{ id: "history", label: "History" }]}
        onRowAction={(...call) => ran.push(call)}
      />,
    );
    fireEvent.click(await screen.findByText("app/*"));
    const env = row(/^app\/env$/);
    expect(trigger(env)?.getAttribute("aria-label")).toBe("Actions for app/env");
    fireEvent.contextMenu(env);
    expect(screen.getByRole("menu").getAttribute("aria-label")).toBe("Actions for app/env");
    choose("Copy name");
    await waitFor(() => expect(copied).toEqual(["app/env"]));
    fireEvent.contextMenu(env);
    choose("History");
    expect(ran).toEqual([["app/env", "history"]]);
  });

  test("each item keeps its id, and is drawn with a sign of its own", async () => {
    await open({ onOpenKey: () => {}, rowActions: [{ id: "describe", label: "Describe" }], onRowAction: () => {} });
    fireEvent.contextMenu(row(/^app:env$/));
    const drawn = within(screen.getByRole("menu")).getAllByRole("menuitem");
    expect(drawn.map((item) => item.dataset.actionId)).toEqual(["open", "copy-name", "row-action:describe"]);
    expect(new Set(drawn.map((item) => item.querySelector("svg")?.getAttribute("class"))).size).toBe(3);
  });

  test("a row is named by what it is, without the button it holds", async () => {
    mockGlobalFetch({
      "/api/db/keys/scan": {
        json: { keys: KEYS, cursor: "0", total: 3, types: { "app:env": "string", "user:42": "hash" } },
      },
    });
    render(<KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} />);
    fireEvent.click(await screen.findByText("app:*"));
    fireEvent.click(screen.getByText("user:*"));
    expect(announced(row(/^app:env$/))).toBe("app:env string");
    // A key that is a folder too says both its type and how many keys the walk holds there.
    expect(announced(row(/^user:42\b/))).toBe("user:42 hash 2");
    expect(announced(row(/^app:\*/))).toBe("app:* 1");
  });

  test("the menu opens at the pointer, under the row for a key press, and at its button for a press on it", async () => {
    await open();
    const env = row(/^app:env$/);
    const button = trigger(env) as HTMLElement;
    const box = (left: number, top: number) => () => ({ left, top, bottom: top + 24 }) as DOMRect;
    env.getBoundingClientRect = box(5, 100);
    button.getBoundingClientRect = box(200, 102);
    const place = (): string[] => {
      const { left, top } = screen.getByRole("menu").style;
      return [left, top];
    };
    fireEvent.contextMenu(env, { clientX: 40, clientY: 110 });
    expect(place()).toEqual(["40px", "110px"]);
    // `false`: neither key reaches the browser's own menu.
    expect(fireEvent.keyDown(env, { key: "ContextMenu" })).toBe(false);
    expect(place()).toEqual(["5px", "124px"]);
    expect(fireEvent.keyDown(env, { key: "F10", shiftKey: true })).toBe(false);
    fireEvent.click(button);
    expect(place()).toEqual(["200px", "126px"]);
  });

  test("the button is revealed by its own row, and says open for its own menu alone", async () => {
    await open();
    const env = row(/^app:env$/);
    // What `group-hover` and `group-focus-within` on the button look for.
    expect(env.classList.contains("group")).toBe(true);
    fireEvent.click(trigger(env) as HTMLElement);
    expect(trigger(env)?.getAttribute("aria-expanded")).toBe("true");
    expect(trigger(row(/^user:42\b/))?.getAttribute("aria-expanded")).toBe("false");
  });

  test("focus returns to the row, not to the button, and stays where a press outside put it", async () => {
    await open();
    const user = userEvent.setup();
    const env = row(/^app:env$/);
    await user.click(trigger(env) as HTMLElement);
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(env);
    await user.click(trigger(env) as HTMLElement);
    const filter = screen.getAllByRole("textbox")[0];
    await user.click(filter);
    expect(screen.queryByRole("menu") === null).toBe(true);
    expect(document.activeElement).toBe(filter);
    // Nowhere is a place too: the row does not take back a focus the reader dropped.
    await user.click(trigger(env) as HTMLElement);
    await user.click(document.body);
    expect(screen.queryByRole("menu") === null).toBe(true);
    expect(document.activeElement).not.toBe(env);
  });

  test("Shift+Tab leaves the menu for the row it was opened from, and Tab leaves it for what follows", async () => {
    await open();
    const user = userEvent.setup();
    const env = row(/^app:env$/);
    act(() => env.focus());
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.tab({ shift: true });
    expect(screen.queryByRole("menu") === null).toBe(true);
    expect(document.activeElement).toBe(env);
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.tab();
    expect(screen.queryByRole("menu") === null).toBe(true);
    // Past the tree, not on the row's own button inside it.
    expect(screen.getByRole("tree").contains(document.activeElement)).toBe(false);
  });

  test("a copy the clipboard refuses, made the older way, leaves the focus on the row", async () => {
    const legacy = Object.getOwnPropertyDescriptor(document, "execCommand");
    // A browser focuses a text field whose text is selected; this DOM does not, so the command does it here.
    const copyCommand = (): boolean => {
      document.querySelector("textarea")?.focus();
      return document.activeElement?.tagName === "TEXTAREA";
    };
    Object.defineProperty(document, "execCommand", { configurable: true, value: copyCommand });
    try {
      clipboard = async () => {
        throw new Error("denied");
      };
      await open();
      const env = row(/^app:env$/);
      fireEvent.contextMenu(env);
      choose("Copy name");
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalled());
      expect(document.activeElement).toBe(env);
    } finally {
      if (legacy === undefined) Reflect.deleteProperty(document, "execCommand");
      else Object.defineProperty(document, "execCommand", legacy);
    }
  });

  test("a page that lands above the row moves neither its tab stop nor its menu", async () => {
    const late = Array.from({ length: 60 }, (_, index) => `a${String(index).padStart(2, "0")}`);
    const held = heldPage(["m1", "m2"], late);
    render(<KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} />);
    await screen.findByText("m2");
    scrollTree(240, 0);
    fireEvent.click(screen.getByText("Scan more"));
    const m1 = row(/^m1$/);
    // A right click focuses nothing by itself, so only the open menu keeps the row mounted.
    fireEvent.contextMenu(m1);
    await held.land();
    expect(row(/^m1$/)).toBe(m1);
    // The row is kept beside the rows in view, never instead of them.
    expect(inView(240)).toEqual(late.slice(0, 10));
    expect(screen.getByRole("menu").getAttribute("aria-label")).toBe("Actions for m1");
    expect(screen.getAllByTestId("tree-row-menu-trigger").filter((button) => button.tabIndex === 0)).toEqual([
      trigger(m1) as HTMLElement,
    ]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(document.activeElement).toBe(m1);
  });

  test("a press on a row leaves the rows in view drawn when the filter it was found by is cleared", async () => {
    const keys = Array.from({ length: 300 }, (_, index) => `k${String(index).padStart(3, "0")}`);
    mockGlobalFetch({ "/api/db/keys/scan": { json: { keys, cursor: "0", total: 300, types: {} } } });
    render(<KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} />);
    await screen.findByText("k000");
    scrollTree(240, 0);
    const filter = screen.getByLabelText("Filter the keys found");
    fireEvent.change(filter, { target: { value: "k25" } });
    const found = row(/^k250$/);
    act(() => found.focus());
    fireEvent.change(filter, { target: { value: "" } });
    expect(inView(240)).toEqual(keys.slice(0, 10));
    // The row the reader is on is still mounted, and still has the focus.
    expect(document.activeElement).toBe(found);
  });

  test("a press on a folder's Load more leaves the rows in view drawn when its page lands", async () => {
    const held = heldPage(
      Array.from({ length: 5 }, (_, index) => `p:a${index}`),
      Array.from({ length: 200 }, (_, index) => `p:b${String(index).padStart(3, "0")}`),
      "9",
    );
    render(<KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} />);
    fireEvent.click(await screen.findByText("p:*"));
    scrollTree(240, 0);
    const more = screen.getByTestId("key-browser-load-more");
    act(() => more.focus());
    fireEvent.click(more);
    await held.land();
    // The folder's own row, its five keys and the first four that arrived; the pressed row, below them all, is still mounted.
    expect(inView(240)).toHaveLength(10);
    expect(more.isConnected).toBe(true);
  });

  test("a menu closed on a row still in the tree leaves the scroll where it was", async () => {
    const keys = Array.from({ length: 80 }, (_, index) => `k${String(index).padStart(2, "0")}`);
    mockGlobalFetch({ "/api/db/keys/scan": { json: { keys, cursor: "0", total: 80, types: {} } } });
    render(<KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} />);
    await screen.findByText("k00");
    scrollTree(240, 20 * KEY_ROW_HEIGHT);
    fireEvent.contextMenu(row(/^k22$/));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(document.activeElement).toBe(row(/^k22$/));
    expect(screen.getByRole("tree").scrollTop).toBe(20 * KEY_ROW_HEIGHT);
  });

  test("a row the wheel unmounted under its menu is brought back with the focus", async () => {
    const keys = Array.from({ length: 80 }, (_, index) => `k${String(index).padStart(2, "0")}`);
    mockGlobalFetch({ "/api/db/keys/scan": { json: { keys, cursor: "0", total: 80, types: {} } } });
    render(<KeyBrowser connection={CONNECTION} capability={{ defaultCount: 500, maxCount: 1000 }} />);
    await screen.findByText("k00");
    scrollTree(240, 0);
    const k02 = row(/^k02$/);
    fireEvent.contextMenu(k02);
    scrollTree(240, 60 * KEY_ROW_HEIGHT);
    expect(k02.isConnected).toBe(false);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const back = row(/^k02$/);
    expect(document.activeElement).toBe(back);
    // Once: the next render of the row does not take the focus again.
    const filter = screen.getAllByRole("textbox")[0] as HTMLElement;
    act(() => filter.focus());
    scrollTree(240, 60 * KEY_ROW_HEIGHT);
    scrollTree(240, 0);
    expect(document.activeElement).toBe(filter);
  });

  test("a menu that went with its walk does not open again when a later one holds the same key", async () => {
    const { rerender } = await open();
    fireEvent.contextMenu(row(/^app:env$/));
    mockGlobalFetch({ "/api/db/keys/scan": { json: { keys: ["later", ...KEYS], cursor: "0", total: 4, types: {} } } });
    rerender(
      <KeyBrowser connection={{ ...CONNECTION, id: "keys-2" }} capability={{ defaultCount: 500, maxCount: 1000 }} />,
    );
    await screen.findByText("later");
    expect(row(/^app:env$/)).toBeTruthy();
    expect(screen.queryByRole("menu") === null).toBe(true);
  });
});
