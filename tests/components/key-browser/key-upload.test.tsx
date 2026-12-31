import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { KeyBrowser, type KeyBrowserProps } from "@/components/key-browser/KeyBrowser";
import type { KeyScanCapability } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

/** The Keys panel's Upload (#3874): which folder a file is asked for, and what is listed once it is there. */

const CONNECTION: DatabaseConnection = {
  id: "keys-1",
  name: "Local key store",
  type: "acmekeys" as string,
  host: "127.0.0.1",
  port: 6380,
  createdAt: new Date(0),
};
const SCAN: KeyScanCapability = { defaultCount: 500, maxCount: 1000 };
const LEVEL_SCAN: KeyScanCapability = {
  ...SCAN,
  separator: "/",
  cursor: "opaque",
  pattern: "prefix",
  totalScope: "none",
  levels: { rootKind: "bucket" },
};

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

type Asked = [folder: string, written: (key: string) => void];
let asked: Asked[];
let patterns: unknown[];
/** What the engine says of a key beside its name. */
let types: Record<string, string>;

/** The panel over `keys`, one level a page where `capability` lists levels. */
function panel(capability: KeyScanCapability, keys: readonly string[]) {
  asked = [];
  patterns = [];
  types = {};
  mockGlobalFetch({
    "/api/db/keys/scan": async (req: Request) => {
      const { pattern = "", level } = (await req.json()) as { pattern?: string; level?: boolean };
      patterns.push(pattern);
      if (level !== true) return { json: { keys, cursor: "0", total: keys.length, types } };
      const next = (key: string) => key.indexOf("/", pattern.length);
      const under = keys.filter((key) => key.startsWith(pattern));
      const folders = new Set(under.filter((key) => next(key) >= 0).map((key) => key.slice(0, next(key) + 1)));
      const own = under.filter((key) => next(key) < 0);
      return { json: { keys: own, prefixes: [...folders], cursor: "0", total: 0, types } };
    },
  });
  const drawn = (props: Partial<KeyBrowserProps>) => (
    <KeyBrowser
      connection={CONNECTION}
      capability={capability}
      onUpload={(...call) => void asked.push(call)}
      {...props}
    />
  );
  const view = render(drawn({}));
  return { again: (props: Partial<KeyBrowserProps>) => view.rerender(drawn(props)) };
}

const rows = () => screen.queryAllByRole("treeitem").map((row) => row.title);
const row = async (title: RegExp) =>
  await waitFor(() => {
    const found = screen.getAllByRole("treeitem").find((item) => title.test(item.title));
    if (found === undefined) throw new Error(`no row is titled ${String(title)}`);
    return found;
  });
const press = () => {
  fireEvent.click(screen.getByRole("button", { name: "Upload a file" }));
  return asked.at(-1)?.[0];
};
const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Key prefix" });

describe("the folder a file is asked for", () => {
  test("is the focused row's: its own where it is a folder, the one that holds it where it is a key", async () => {
    panel(SCAN, ["app:env", "user:42", "user:42:profile", "top"]);
    const app = await row(/^app:\*/);
    expect(press()).toBe("");
    fireEvent.click(app);
    fireEvent.focus(app);
    expect(press()).toBe("app:");
    expect(screen.getByRole("button", { name: "Upload a file" }).title).toBe("Upload a file into app:");
    fireEvent.focus(await row(/^app:env$/));
    expect(press()).toBe("app:");
    fireEvent.click(await row(/^user:\*/));
    // A key that is a folder too is read as the folder.
    fireEvent.focus(await row(/^user:42/));
    expect(press()).toBe("user:42:");
    fireEvent.focus(await row(/^top$/));
    expect(press()).toBe("");
  });

  test("is the walk's own where no row is focused", async () => {
    panel(LEVEL_SCAN, ["logs/2026/app.log", "logs/readme"]);
    await row(/^logs\//);
    fireEvent.change(box(), { target: { value: "logs/2026/ap" } });
    await row(/app\.log/);
    expect(press()).toBe("logs/2026/");
  });

  test("no Upload is drawn where nobody takes the file", async () => {
    const { again } = panel(SCAN, ["top"]);
    await row(/^top$/);
    again({ onUpload: undefined });
    expect(screen.queryByRole("button", { name: "Upload a file" })).toBeNull();
  });
});

describe("once the file is there", () => {
  test("its folder is listed, with no filter that could hide it, and listed again when it is shown already", async () => {
    const keys = ["logs/2026/app.log", "logs/readme"];
    panel(LEVEL_SCAN, keys);
    await row(/^logs\//);
    press();
    fireEvent.change(screen.getByRole("textbox", { name: "Filter the folders and keys listed" }), {
      target: { value: "nothing" },
    });
    keys.push("logs/2026/new.csv");
    const [, written] = asked[0] as Asked;
    act(() => written("logs/2026/new.csv"));
    await row(/new\.csv/);
    expect(box().value).toBe("logs/2026/");
    expect(patterns.at(-1)).toBe("logs/2026/");

    keys.push("logs/2026/second.csv");
    act(() => written("logs/2026/second.csv"));
    await row(/second\.csv/);
    expect(patterns.slice(-2)).toEqual(["logs/2026/", "logs/2026/"]);

    act(() => written("top.txt"));
    await waitFor(() => expect(box().value).toBe(""));
  });

  test("a panel that has gone to another connection stays as it is", async () => {
    const { again } = panel(LEVEL_SCAN, ["logs/readme"]);
    await row(/^logs\//);
    press();
    again({ connection: { ...CONNECTION, id: "keys-2" } });
    await waitFor(() => expect(patterns).toHaveLength(2));
    await row(/^logs\//);
    act(() => (asked[0] as Asked)[1]("logs/new"));
    expect([box().value, rows().length]).toEqual(["", 1]);
  });

  test("a key a file took the place of elsewhere says what it is now, and nothing else moves", async () => {
    const view = panel(LEVEL_SCAN, ["logs/2026/app.log", "logs/2026/app.log.1", "logs/readme", "top"]);
    Object.assign(types, { "logs/2026/app.log": "1 KB", "logs/2026/app.log.1": "7 KB" });
    fireEvent.click(await row(/^logs\//));
    fireEvent.click(await row(/^logs\/2026\//));
    expect((await row(/app\.log$/)).textContent).toContain("1 KB");
    const drawn = rows();
    const before = patterns.length;

    types["logs/2026/app.log"] = "2 KB";
    const rewritten = { connectionId: CONNECTION.id, key: "logs/2026/app.log" };
    view.again({ rewritten });
    await waitFor(async () => expect((await row(/app\.log$/)).textContent).toContain("2 KB"));
    expect((await row(/app\.log\.1$/)).textContent).toContain("7 KB");
    expect(rows()).toEqual(drawn);
    expect(patterns.slice(before)).toEqual(["logs/2026/app.log"]);

    // Told once, and nothing is asked for a key the panel does not hold, or for one of another connection.
    view.again({ rewritten });
    view.again({ rewritten: { ...rewritten, key: "elsewhere/x" } });
    view.again({ rewritten: { ...rewritten, connectionId: "keys-2" } });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
    expect(patterns).toHaveLength(before + 1);
  });

  test("a key that could not be read again says why, and keeps its row", async () => {
    const view = panel(LEVEL_SCAN, ["top"]);
    await row(/^top$/);
    mockGlobalFetch({ "/api/db/keys/scan": { ok: false, status: 500, json: { error: "The store is away." } } });
    view.again({ rewritten: { connectionId: CONNECTION.id, key: "top" } });
    await screen.findByText(/The store is away\./);
    expect(rows()).toEqual(["top"]);
  });

  test("a walk by pattern has no page of one key, and asks for none", async () => {
    const view = panel(SCAN, ["top"]);
    await row(/^top$/);
    view.again({ rewritten: { connectionId: CONNECTION.id, key: "top" } });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
    expect(patterns).toHaveLength(1);
  });
});
