import "../../setup-dom";
import { mockToastError, mockToastSuccess } from "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

import { KeyBrowser, type KeyBrowserProps } from "@/components/key-browser/KeyBrowser";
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

const row = (title: RegExp): HTMLElement => {
  const found = screen.getAllByRole("treeitem").find((item) => title.test(item.title));
  if (found === undefined) throw new Error(`no row is titled ${String(title)}`);
  return found;
};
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
});
