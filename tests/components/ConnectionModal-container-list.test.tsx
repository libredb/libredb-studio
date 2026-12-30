// oxlint-disable no-await-in-loop -- each press waits for the answer of the one before.
import "../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal, type ConnectionModalProps } from "@/components/ConnectionModal";
import type { ListDatabasesAnswer } from "@/hooks/use-container-list";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import {
  type EditableEngine,
  type EditableManifest,
  withDeclaredFields,
  withUrlForm,
} from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";
import { DATABASE_SERVER_LEVEL, SCHEMA_MODEL, SERVER_LEVEL_ROW } from "../helpers/server-level-package";

/**
 * The List button of the connection dialog, through the real dialog, the real form hook and the real composer, on a
 * planted engine whose package states the field its server's names fill (`connection.dialog.containerField`). Only
 * `fetch` is stood in for: each request to the list's route waits until the case answers it, so a case decides what the
 * person does while the names are read.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

const LISTED = "acmelisted";
const LISTED_NAME = "Acme Listed";
const UNLISTED_NAME = "Acme Unlisted";
/** An engine whose names are read on the server's own session, without what the box holds. */
const SERVER_LISTED = "acmeserverlisted";
const SERVER_LISTED_NAME = "Acme Server Listed";
/** An engine that looks a login up in the name its own box holds, or else in the name the Vault box holds, or in `main`. */
const LOOKED_UP = "acmelookedup";
const LOOKED_UP_NAME = "Acme Looked Up";
const HINT = "Leave it empty to open the login's default.";
const LIST_ROUTE = "/api/db/connection-containers";
const WAY_OUT = "If the name in the box is wrong, empty it and press List again.";
const TOO_LONG = "The list is too long to show here. Type the name.";

/** An engine reached by host or by connection string, with a hint on its database and a rule on its user. */
function dialogOf(name: string, lists: boolean): (engine: EditableEngine) => void {
  return (engine) => {
    (engine as Record<string, unknown>).displayName = name;
    engine.objects = structuredClone(SCHEMA_MODEL) as never;
    engine.connection.hostUriSchemes = ["https"];
    engine.connection.tls = { modes: ["disable", "verify-full"] };
    withUrlForm({ schemes: [[engine.id, 6543, null]] })(engine);
    (engine.connection.connectionString as Record<string, unknown>).dialogOffersUri = true;
    engine.connection.fieldRules = [
      { field: "user", charRange: { min: 3, max: 16, sentence: "User is 3 to 16 characters." } },
    ];
    engine.connection.dialog = {
      labels: [{ field: "database", text: "Vault" }],
      hints: [{ field: "database", text: HINT }],
      ...(lists ? { containerField: "database" } : {}),
    };
  };
}

/** `dialogOf` an engine that lists its names and states a server level, whose field is the box's. */
function serverDialogOf(name: string): (engine: EditableEngine) => void {
  return (engine) => {
    dialogOf(name, true)(engine);
    engine.connection.serverLevel = { ...DATABASE_SERVER_LEVEL };
  };
}

/** `dialogOf` an engine that lists its names and says where its server looks a login up. */
function lookedUpDialogOf(name: string): (engine: EditableEngine) => void {
  return (engine) => {
    dialogOf(name, true)(engine);
    withDeclaredFields([{ name: "loginVault", class: "identity", cacheKey: true }])(engine);
    Object.assign(engine.connection.dialog as object, { loginContainer: { field: "loginVault", unnamed: "main" } });
  };
}

function offersTree(manifest: EditableManifest): void {
  (manifest.calls as Record<string, Record<string, unknown>>).objects.tree = "offered";
}

const CATALOG = plantedClientCatalog(
  [LISTED, "acmeunlisted", SERVER_LISTED, LOOKED_UP],
  [],
  {
    [LISTED]: dialogOf(LISTED_NAME, true),
    acmeunlisted: dialogOf(UNLISTED_NAME, false),
    [SERVER_LISTED]: serverDialogOf(SERVER_LISTED_NAME),
    [LOOKED_UP]: lookedUpDialogOf(LOOKED_UP_NAME),
  },
  { [LISTED]: offersTree, acmeunlisted: offersTree, [SERVER_LISTED]: offersTree, [LOOKED_UP]: offersTree },
  { [SERVER_LISTED]: SERVER_LEVEL_ROW },
).client;

interface ListRequest {
  readonly body: { readonly connection: Record<string, unknown> };
  readonly signal: AbortSignal | null | undefined;
  readonly settle: PromiseWithResolvers<Response>;
}

/** Every request the dialog sent to the list's route, oldest first. */
let requests: ListRequest[] = [];
const nativeFetch = globalThis.fetch;

beforeEach(() => {
  requests = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== LIST_ROUTE) return Promise.resolve(Response.json({ success: true }));
    const settle = Promise.withResolvers<Response>();
    requests.push({ body: JSON.parse(String(init?.body)), signal: init?.signal, settle });
    return settle.promise;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = nativeFetch;
});

/** Lets every settled promise and the focus Radix hands back on a timer reach the dialog. */
function settled(): Promise<void> {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
}

/** Answers the newest request, whether or not the dialog still waits for it. */
async function answer(json: unknown, status = 200): Promise<void> {
  requests.at(-1)!.settle.resolve(Response.json(json, { status }));
  await settled();
}

function open(props: Partial<ConnectionModalProps> = {}) {
  const all = { isOpen: true, onClose: () => {}, onConnect: () => {}, ...props };
  const view = render(<ConnectionModal {...all} />, { catalog: CATALOG });
  return { show: (isOpen: boolean) => view.rerender(<ConnectionModal {...all} isOpen={isOpen} />) };
}

function box(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement;
}

function type(id: string, value: string): void {
  fireEvent.change(box(id), { target: { value } });
}

/** The dialog with a listing engine chosen and an address and a login typed. */
function openTyped(props: Partial<ConnectionModalProps> = {}, engineName = LISTED_NAME) {
  const view = open(props);
  fireEvent.click(screen.getByRole("button", { name: engineName }));
  type("host", "db.example.test");
  type("port", "6543");
  type("user", "reader");
  type("password", randomUUID());
  return view;
}

function listButton(): HTMLElement {
  return screen.getByRole("button", { name: "List names for Vault" });
}

/** A whole click of the pointer, as a browser reports one. */
function press(): void {
  fireEvent.pointerDown(listButton(), { button: 0, ctrlKey: false });
  fireEvent.pointerUp(listButton(), { button: 0 });
  fireEvent.click(listButton(), { detail: 1 });
}

/** A press outside the open menu, whose pointer goes down on the page behind and closes the menu. */
async function pressOutside(button = 0): Promise<void> {
  fireEvent.pointerDown(document.body, { button });
  await settled();
  expect(names()).toEqual([]);
  fireEvent.pointerUp(document.body, { button });
}

/** What the line under the box says; null while it says nothing. */
function line(): string | null {
  return document.getElementById("database-list")?.textContent || null;
}

function names(): string[] {
  return screen.queryAllByRole("menuitem").map((item) => item.textContent ?? "");
}

/** Escape pressed where the focus is. */
async function escape(): Promise<void> {
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await settled();
}

describe("the connection dialog's List button", () => {
  test("nothing is sent until List is pressed, and a pick fills the box", async () => {
    openTyped();
    box("database").focus();
    expect(requests).toEqual([]);
    press();
    await answer({ containers: ["shop", "crm"] });
    // In the server's order.
    expect(names()).toEqual(["shop", "crm"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "crm" }));
    await settled();
    expect(box("database").value).toBe("crm");
    expect(names()).toEqual([]);
    expect(document.activeElement).toBe(listButton());
    expect(requests).toHaveLength(1);
  });

  test("the request carries the connection as typed, without the query timeout", async () => {
    openTyped();
    type("database", "shpo");
    type("queryTimeout", "0");
    press();
    const { connection } = requests[0].body;
    expect([connection.type, connection.host, connection.port, connection.user, connection.database]).toEqual([
      LISTED,
      "db.example.test",
      6543,
      "reader",
      "shpo",
    ]);
    expect(connection.password).toBe(box("password").value);
    expect("queryTimeout" in connection).toBe(false);
  });

  test("a pointer press takes the focus out of the box typed in last, so the names open at once", async () => {
    openTyped();
    box("password").focus();
    press();
    expect(document.activeElement).toBe(listButton());
    expect([listButton().textContent, listButton().getAttribute("aria-busy")]).toEqual(["Reading...", "true"]);
    expect((listButton() as HTMLButtonElement).disabled).toBe(false);
    await answer({ containers: ["crm"] });
    expect(names()).toEqual(["crm"]);
    expect(line()).toBeNull();
  });

  test("a touch that begins a scroll on the button sends nothing and leaves the focus where it was", async () => {
    openTyped();
    box("password").focus();
    fireEvent.pointerDown(listButton(), { button: 0, ctrlKey: false, pointerType: "touch" });
    fireEvent.pointerCancel(listButton(), { pointerType: "touch" });
    await settled();
    expect(requests).toEqual([]);
    expect(listButton().textContent).toBe("List");
    expect(document.activeElement).toBe(box("password"));
  });

  test("Enter on the button reads once", async () => {
    openTyped();
    listButton().focus();
    fireEvent.keyDown(listButton(), { key: "Enter" });
    expect(requests).toHaveLength(1);
    await answer({ containers: ["crm"] });
    expect(names()).toEqual(["crm"]);
  });

  test("Arrow Down on the closed button reads the names, as a menu button opens its menu", async () => {
    openTyped();
    listButton().focus();
    fireEvent.keyDown(listButton(), { key: "ArrowDown" });
    expect(requests).toHaveLength(1);
    await answer({ containers: ["crm"] });
    expect(names()).toEqual(["crm"]);
  });

  test("a held key asks a server that refuses the login once, and the next press asks again", async () => {
    for (const key of ["Enter", " ", "ArrowDown"]) {
      openTyped();
      const before = requests.length;
      listButton().focus();
      fireEvent.keyDown(listButton(), { key });
      for (let repeats = 0; repeats < 3; repeats++) {
        await answer({ error: "Authentication failed." }, 503);
        // Prevented, or the browser would make a click of it.
        expect([key, fireEvent.keyDown(listButton(), { key, repeat: true })]).toEqual([key, false]);
      }
      expect([key, requests.length - before]).toEqual([key, 1]);
      fireEvent.keyDown(listButton(), { key });
      expect([key, requests.length - before]).toEqual([key, 2]);
      cleanup();
    }
  });

  test("a held Tab leaves the button", () => {
    openTyped();
    listButton().focus();
    expect(fireEvent.keyDown(listButton(), { key: "Tab", repeat: true })).toBe(true);
  });

  test("a key still held when the names open picks none of them", async () => {
    for (const key of ["Enter", " "]) {
      openTyped();
      listButton().focus();
      fireEvent.keyDown(listButton(), { key });
      await answer({ containers: ["crm", "shop"] });
      const first = screen.getByRole("menuitem", { name: "crm" });
      first.focus();
      fireEvent.keyDown(first, { key, repeat: true });
      expect([key, names(), box("database").value]).toEqual([key, ["crm", "shop"], ""]);
      fireEvent.keyDown(first, { key });
      await settled();
      expect([key, names(), box("database").value]).toEqual([key, [], "crm"]);
      cleanup();
    }
  });

  test("the line says that the names are being read, for a screen reader alone, and then what became of it", async () => {
    openTyped();
    const region = document.getElementById("database-list")!;
    expect(region.textContent).toBe("");
    press();
    expect([region.textContent, region.classList.contains("sr-only")]).toEqual(["Reading...", true]);
    // The box is not described by a word that is about to go.
    expect(box("database").getAttribute("aria-describedby")).toBe("database-hint");
    await answer({ error: "Authentication failed." }, 503);
    // The same element throughout, or a screen reader would not announce the change.
    expect(document.getElementById("database-list")).toBe(region);
    expect([region.textContent, region.classList.contains("sr-only")]).toEqual(["Authentication failed.", false]);
    press();
    expect(region.textContent).toBe("Reading...");
    await answer({ containers: ["crm"] });
    expect([names(), region.textContent]).toEqual([["crm"], ""]);
  });

  test("a press straight from a typed address reads the server it names, once the box has settled it", async () => {
    openTyped();
    box("host").focus();
    type("host", "https://db.example.test:7443");
    press();
    expect(box("host").value).toBe("db.example.test");
    expect(requests.map(({ body }) => [body.connection.host, body.connection.port])).toEqual([
      ["db.example.test", 7443],
    ]);
    await answer({ containers: ["crm"] });
    expect(names()).toEqual(["crm"]);
  });

  test("names that arrive while someone types wait for the next press, which reads nothing", async () => {
    openTyped();
    press();
    box("user").focus();
    await answer({ containers: ["crm", "shop"] });
    expect(line()).toBe("2 found. Press List to choose.");
    expect(names()).toEqual([]);
    expect(document.activeElement?.id).toBe("user");
    expect(listButton().textContent).toBe("List");
    press();
    await settled();
    expect(names()).toEqual(["crm", "shop"]);
    expect(requests).toHaveLength(1);
  });

  test("names that arrive while another control has the focus wait for the next press, which reads nothing", async () => {
    const controls: Record<string, () => HTMLElement> = {
      "Test Connection": () => screen.getByRole("button", { name: "Test Connection" }),
      "the engine's Change": () => screen.getByRole("button", { name: "Change engine" }),
      "a checkbox": () => screen.getAllByRole("checkbox")[0],
    };
    for (const [what, control] of Object.entries(controls)) {
      openTyped();
      const before = requests.length;
      press();
      control().focus();
      await answer({ containers: ["crm", "shop"] });
      expect([what, names(), line()]).toEqual([what, [], "2 found. Press List to choose."]);
      expect(document.activeElement).toBe(control());
      press();
      await settled();
      expect([what, names()]).toEqual([what, ["crm", "shop"]]);
      expect(requests).toHaveLength(before + 1);
      cleanup();
    }
  });

  test("names open at once while the focus is on no control", async () => {
    const places: Record<string, () => HTMLElement> = {
      "the page's body": () => document.body,
      "the dialog itself": () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!,
    };
    for (const [what, place] of Object.entries(places)) {
      openTyped();
      press();
      listButton().blur();
      if (place() !== document.body) place().focus();
      expect([what, document.activeElement === place()]).toEqual([what, true]);
      await answer({ containers: ["crm"] });
      expect([what, names(), line()]).toEqual([what, ["crm"], null]);
      cleanup();
    }
  });

  test("names shown once are not kept: the press after the menu closed reads again", async () => {
    openTyped();
    press();
    await answer({ containers: ["crm"] });
    await escape();
    expect([names(), line()]).toEqual([[], null]);
    press();
    expect(requests).toHaveLength(2);
  });

  test("a tap on List that closes its open menu does not read again, and the next one does", async () => {
    openTyped();
    press();
    await answer({ containers: ["crm"] });
    // What a browser reports for it: under an open menu the pointer goes down on the page behind, which closes the
    // menu, and the click that ends the tap finds the button.
    fireEvent.pointerDown(document.body, { button: 0, pointerType: "touch" });
    await settled();
    expect(names()).toEqual([]);
    fireEvent.click(listButton(), { detail: 1 });
    expect(requests).toHaveLength(1);
    press();
    expect(requests).toHaveLength(2);
  });

  test("a click with no pointer reads, however the menu was closed before it", async () => {
    // A screen reader and speech control click the button without a pointer going down on it.
    const closings: Record<string, () => unknown> = {
      // The drawer of a narrow screen reports no click and no cancel after a swipe.
      "a swipe elsewhere": () => pressOutside(),
      "a press elsewhere": async () => {
        await pressOutside();
        fireEvent.click(document.body, { detail: 1 });
      },
      "a press elsewhere of the right button": async () => {
        await pressOutside(2);
        fireEvent.contextMenu(document.body);
      },
      Escape: escape,
      "a pick": () => fireEvent.click(screen.getByRole("menuitem", { name: "crm" })),
    };
    openTyped();
    for (const [closing, close] of Object.entries(closings)) {
      const before = requests.length;
      press();
      await answer({ containers: ["crm"] });
      expect([closing, names()]).toEqual([closing, ["crm"]]);
      await close();
      await settled();
      expect([closing, names()]).toEqual([closing, []]);
      fireEvent.click(listButton());
      expect([closing, requests.length - before]).toEqual([closing, 2]);
      await answer({ containers: [] });
    }
  });

  test("a press on List while the closed menu still animates out reads again", async () => {
    // A host's stylesheet can animate the menu, which keeps it mounted after it closed.
    const style = document.createElement("style");
    style.textContent = '[role="menu"][data-state="closed"] { animation-name: menu-out; }';
    document.head.append(style);
    try {
      openTyped();
      // The mounted menu hides the rest of the page from the roles it is found by.
      const button = listButton();
      press();
      await answer({ containers: ["crm"] });
      await escape();
      expect(document.querySelector('[role="menu"]')?.getAttribute("data-state")).toBe("closed");
      fireEvent.pointerDown(document.body, { button: 0 });
      fireEvent.click(button, { detail: 1 });
      expect(requests).toHaveLength(2);
    } finally {
      cleanup();
      style.remove();
    }
  });

  test("names read for other fields are never offered", async () => {
    openTyped();
    press();
    type("host", "other.example.test");
    expect(requests[0].signal?.aborted).toBe(true);
    await answer({ containers: ["crm", "shop"] });
    expect([names(), line(), listButton().textContent]).toEqual([[], null, "List"]);
    press();
    expect(requests).toHaveLength(2);
  });

  test("names that wait are taken back when the login changes", async () => {
    openTyped();
    press();
    box("user").focus();
    await answer({ containers: ["crm"] });
    expect(line()).toBe("1 found. Press List to choose.");
    type("user", "writer");
    expect(line()).toBeNull();
    press();
    expect(requests).toHaveLength(2);
  });

  test("a failure is said under the box, with a way out where a name was typed", async () => {
    openTyped();
    expect(box("database").getAttribute("aria-describedby")).toBe("database-hint");
    type("database", "shpo");
    press();
    await answer({ error: "Authentication failed." }, 503);
    expect(line()).toBe(`Authentication failed. ${WAY_OUT}`);
    expect(box("database").getAttribute("aria-describedby")).toBe("database-hint database-list");
    // Nothing of it is said in the result banner, which is Test Connection's.
    expect(screen.queryByTestId("connection-test-result")).toBeNull();
    press();
    await answer({ error: "No such database: shpo" }, 503);
    expect(line()).toBe(`No such database: shpo. ${WAY_OUT}`);
  });

  test("a failure ends after the server's words where the names are read without the name in the box", async () => {
    openTyped({}, SERVER_LISTED_NAME);
    type("database", "shop");
    press();
    // What is sent stays the connection as typed: the server decides what it opens.
    expect(requests[0].body.connection.database).toBe("shop");
    await answer({ error: 'Permission denied for database "main".' }, 503);
    expect(line()).toBe('Permission denied for database "main".');
  });

  test("a failure goes once the name in the box changes, since it speaks of the name that was there", async () => {
    openTyped();
    type("database", "shpo");
    press();
    await answer({ error: "No such database." }, 503);
    expect(line()).toBe(`No such database. ${WAY_OUT}`);
    type("database", "shop");
    expect(line()).toBeNull();
    expect(box("database").getAttribute("aria-describedby")).toBe("database-hint");
  });

  test("a failure is said even where the name was edited while the list was read, and goes with the next edit", async () => {
    openTyped();
    type("database", "shpo");
    press();
    type("database", "sho");
    await answer({ error: "No such database." }, 503);
    expect(line()).toBe(`No such database. ${WAY_OUT}`);
    type("database", "shop");
    expect(line()).toBeNull();
  });

  test("names that wait and an empty answer stay while the box is typed in", async () => {
    openTyped();
    press();
    box("database").focus();
    await answer({ containers: ["crm", "shop"] });
    type("database", "sh");
    expect(line()).toBe("2 found. Press List to choose.");
    press();
    await escape();
    press();
    await answer({ containers: [] });
    type("database", "sho");
    expect(line()).toBe("The server listed no name this account can see.");
  });

  test("an answer with no names and no words reads as a failed connection, and List can be pressed again", async () => {
    for (const name of ["", "shpo"]) {
      openTyped();
      type("database", name);
      const sentence = name === "" ? "Connection failed" : `Connection failed. ${WAY_OUT}`;
      const before = requests.length;
      const answers: [unknown, number][] = [
        [{}, 500],
        [null, 500],
        [{ error: " " }, 500],
        [{}, 200],
        [null, 200],
        [{ containers: "crm" }, 200],
        [{ containers: [1] }, 200],
      ];
      for (const [json, status] of answers) {
        press();
        await answer(json, status);
        expect([JSON.stringify(json), status, line()]).toEqual([JSON.stringify(json), status, sentence]);
      }
      expect(requests).toHaveLength(before + answers.length);
      cleanup();
    }
  });

  test("a failure with an empty box ends after the server's words", async () => {
    openTyped();
    press();
    await answer({ error: "Authentication failed." }, 503);
    expect(line()).toBe("Authentication failed.");
  });

  test("a list too long to draw, or with a name too long to read, opens no menu and is said in the line", async () => {
    const tooLong = [Array.from({ length: 10_001 }, (_, n) => `db${n}`), ["crm", "a".repeat(1025)]];
    for (const name of ["", "shpo"]) {
      for (const containers of tooLong) {
        openTyped();
        type("database", name);
        press();
        await answer({ containers });
        expect([names().length, line()]).toEqual([0, TOO_LONG]);
        type("database", `${name}x`);
        expect(line()).toBeNull();
        press();
        await answer({ containers });
        expect(line()).toBe(TOO_LONG);
        press();
        await answer({ containers: ["crm"] });
        expect(names()).toEqual(["crm"]);
        cleanup();
      }
    }
  });

  test("a list and a name at the bound are offered", async () => {
    openTyped();
    press();
    // Typed in meanwhile, so the names are counted and not drawn, which takes happy-dom seconds.
    box("user").focus();
    await answer({ containers: ["a".repeat(1024), ...Array.from({ length: 9_999 }, (_, n) => `db${n}`)] });
    expect(line()).toBe("10000 found. Press List to choose.");
  });

  test("a server that cannot be reached is said as Test Connection says it, whatever the box holds", async () => {
    openTyped();
    type("database", "shpo");
    press();
    requests[0].settle.reject(new TypeError("fetch failed"));
    await settled();
    expect(line()).toBe("Network error - could not reach server");
  });

  test("an empty answer says that the server listed none", async () => {
    openTyped();
    press();
    await answer({ containers: [] });
    expect(line()).toBe("The server listed no name this account can see.");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("a Host address or a field the engine refuses is said in the line, and nothing is sent", () => {
    openTyped();
    type("database", "shpo");
    type("host", "https://db.example.test/path");
    press();
    const refused = line();
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    // The sentence Test Connection says, from one place.
    expect(refused).toBe(screen.getByTestId("connection-test-message").textContent);
    type("host", "db.example.test");
    type("user", "ab");
    press();
    expect(line()).toBe("User is 3 to 16 characters.");
    expect(requests).toEqual([]);
  });

  test("a press while the same connection is being read sends nothing more", async () => {
    openTyped();
    press();
    press();
    // What only names the connection leaves the reading as it is.
    type("name", "Sales");
    press();
    expect(requests).toHaveLength(1);
    await answer({ containers: ["crm"] });
    expect(names()).toEqual(["crm"]);
  });

  test("closing the dialog aborts the request, and an answer that still comes raises nothing", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const view = openTyped();
      press();
      view.show(false);
      expect(requests[0].signal?.aborted).toBe(true);
      await answer({ containers: ["crm"] });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
    }
  });

  test("a pick withdraws the test result, as typing does", async () => {
    openTyped();
    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));
    await screen.findByTestId("connection-test-result");
    press();
    await answer({ containers: ["crm"] });
    expect(screen.queryByTestId("connection-test-result")).not.toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "crm" }));
    await waitFor(() => expect(screen.queryByTestId("connection-test-result")).toBeNull());
  });

  test("a name longer than the menu carries its full text as a title", async () => {
    openTyped();
    const long = "a".repeat(200);
    press();
    await answer({ containers: [long] });
    expect(screen.getByRole("menuitem").getAttribute("title")).toBe(long);
  });
});

describe("a pick on an engine that says where its server looks a login up", () => {
  /** Chooses `name` from the open menu. */
  async function pick(name: string): Promise<void> {
    fireEvent.click(screen.getByRole("menuitem", { name }));
    await settled();
  }

  test("leaves the login where the list's was looked up, by writing the name into the empty box", async () => {
    openTyped({}, LOOKED_UP_NAME);
    press();
    await answer({ containers: ["crm", "shop"] });
    expect(box("loginVault").value).toBe("");
    await pick("crm");
    // The list was read with no name in the box.
    expect([box("database").value, box("loginVault").value]).toEqual(["crm", "main"]);

    // From here on the box holds a name, which the next pick leaves as it is.
    press();
    await answer({ containers: ["crm", "shop"] });
    await pick("shop");
    expect([box("database").value, box("loginVault").value]).toEqual(["shop", "main"]);
  });

  test("writes the name the list was read with, whatever the box holds since", async () => {
    openTyped({}, LOOKED_UP_NAME);
    type("database", "crm");
    press();
    box("database").focus();
    await answer({ containers: ["crm", "shop"] });
    type("database", "sh");
    press();
    await settled();
    await pick("shop");
    expect([box("database").value, box("loginVault").value]).toEqual(["shop", "crm"]);
  });

  test("leaves a typed name as it is, and an empty box where no user is typed", async () => {
    openTyped({}, LOOKED_UP_NAME);
    type("loginVault", "users");
    press();
    await answer({ containers: ["crm"] });
    await pick("crm");
    expect(box("loginVault").value).toBe("users");

    cleanup();
    openTyped({}, LOOKED_UP_NAME);
    type("user", "");
    type("password", "");
    press();
    await answer({ containers: ["crm"] });
    await pick("crm");
    expect([box("database").value, box("loginVault").value]).toEqual(["crm", ""]);
  });
});

describe("the List button's menu lies above the dialog", () => {
  for (const [shell, slot, width] of [
    ["dialog", "dialog-content", 1280],
    ["drawer of a narrow screen", "drawer-content", 390],
  ] as const) {
    test(`in the ${shell}, Escape closes the menu alone and gives the focus back to List`, async () => {
      const viewport = (window as unknown as { happyDOM: { setViewport(size: { width: number }): void } }).happyDOM;
      const before = window.innerWidth;
      viewport.setViewport({ width });
      try {
        const onClose = mock(() => {});
        openTyped({ onClose });
        const content = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
        // The drawer reads its computed transform when a pointer is released, which happy-dom leaves undefined.
        content.style.transform = "none";
        fireEvent.click(screen.getByRole("button", { name: "Change engine" }));
        press();
        await answer({ containers: ["crm", "shop"] });
        expect(names()).toEqual(["crm", "shop"]);
        expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true);

        await escape();
        expect(names()).toEqual([]);
        expect(document.activeElement).toBe(listButton());
        expect(screen.queryByRole("searchbox", { name: "Search engines" })).not.toBeNull();
        expect(onClose).not.toHaveBeenCalled();

        // With the menu gone, Escape is the dialog's again.
        await escape();
        expect(screen.queryByRole("searchbox", { name: "Search engines" })).toBeNull();
        await escape();
        expect(onClose).toHaveBeenCalledTimes(1);
      } finally {
        cleanup();
        viewport.setViewport({ width: before });
      }
    });
  }
});

describe("where the List button is not drawn", () => {
  const drawn = () => screen.queryByRole("button", { name: /^List names/ }) !== null;
  const edited = (id: string): DatabaseConnection => ({
    id,
    name: "Sales",
    type: LISTED,
    host: "db.example.test",
    port: 6543,
    createdAt: new Date(0),
  });

  test("for an engine whose package states no such field", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: UNLISTED_NAME }));
    expect(box("database")).not.toBeNull();
    expect(drawn()).toBe(false);
  });

  test("in connection string mode, whose Database box carries no engine hint either", () => {
    openTyped();
    expect(screen.queryByText(HINT)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connection String" }));
    expect(box("connectionString")).not.toBeNull();
    expect(drawn()).toBe(false);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(box("database").hasAttribute("aria-describedby")).toBe(false);
  });

  test("on an editable copy of a seed, whose fields the server reads from its own file", () => {
    open({ editConnection: edited("seed:sales") });
    expect(drawn()).toBe(false);
    cleanup();
    open({ editConnection: edited("c1") });
    expect(drawn()).toBe(true);
  });

  test("a record a host hands with no id opens, with the button", () => {
    const record: Partial<DatabaseConnection> = edited("c1");
    delete record.id;
    open({ editConnection: record as DatabaseConnection });
    expect(drawn()).toBe(true);
  });

  test("for a host that answers Test Connection itself and lists no names", () => {
    openTyped({ onTestConnection: async () => ({ success: true }) });
    expect(drawn()).toBe(false);
  });
});

describe("a host that lists the names itself", () => {
  const onTestConnection = async () => ({ success: true });

  test("is asked in the route's place", async () => {
    const onListDatabases = mock<NonNullable<ConnectionModalProps["onListDatabases"]>>(async () => ({
      success: true as const,
      databases: ["crm"],
    }));
    openTyped({ onTestConnection, onListDatabases });
    type("queryTimeout", "5000");
    press();
    await settled();
    expect(names()).toEqual(["crm"]);
    expect(requests).toEqual([]);
    const [asked] = onListDatabases.mock.calls[0];
    expect([asked.host, "queryTimeout" in asked]).toEqual(["db.example.test", false]);
  });

  test("fails in its own words, answered or thrown", async () => {
    let list: () => Promise<ListDatabasesAnswer> = async () => ({ success: false, error: "Not now." });
    openTyped({ onTestConnection, onListDatabases: () => list() });
    type("database", "shpo");
    press();
    await settled();
    expect(line()).toBe(`Not now. ${WAY_OUT}`);
    list = () => Promise.reject(new Error("The host is offline."));
    press();
    await settled();
    expect(line()).toBe(`The host is offline. ${WAY_OUT}`);
  });

  test("fails in its own words alone where the names are read without the name in the box", async () => {
    const onListDatabases = async () => ({ success: false as const, error: "Not now." });
    openTyped({ onTestConnection, onListDatabases }, SERVER_LISTED_NAME);
    type("database", "shop");
    press();
    await settled();
    expect(line()).toBe("Not now.");
  });

  test("is held to the same bound on what the menu draws", async () => {
    let databases: readonly string[] = [];
    openTyped({ onTestConnection, onListDatabases: async () => ({ success: true, databases }) });
    type("database", "shpo");
    for (const given of [Array.from({ length: 10_001 }, (_, n) => `db${n}`), ["a".repeat(1025)]]) {
      databases = given;
      press();
      await settled();
      expect([names().length, line()]).toEqual([0, TOO_LONG]);
    }
    databases = ["a".repeat(1024)];
    press();
    await settled();
    expect(names()).toEqual([...databases]);
  });

  test("that answers in no shape of the prop's, or throws no words, reads as a failed connection", async () => {
    const answers: (() => unknown)[] = [
      () => ({ success: false }),
      () => undefined,
      () => ({ success: true }),
      () => Promise.reject(new Error("")),
      () => Promise.reject(undefined),
    ];
    for (const name of ["", "shpo"]) {
      const onListDatabases = mock<NonNullable<ConnectionModalProps["onListDatabases"]>>();
      openTyped({ onTestConnection, onListDatabases });
      type("database", name);
      for (const given of answers) {
        // A host in plain JavaScript can answer anything.
        onListDatabases.mockImplementation(async () => (await given()) as ListDatabasesAnswer);
        press();
        await settled();
        expect(line()).toBe(name === "" ? "Connection failed" : `Connection failed. ${WAY_OUT}`);
      }
      expect(onListDatabases).toHaveBeenCalledTimes(answers.length);
      cleanup();
    }
  });
});
