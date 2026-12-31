import "../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectionModal } from "@/components/ConnectionModal";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { servedPackage } from "@/lib/db/server-catalog";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { PACKAGE_ENGINE_ICON } from "@/lib/engine-presentation";
import type { DatabaseConnection } from "@/lib/types";
import { changeEngine } from "../helpers/connection-dialog";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import { type EditableManifest, withDeclaredRelative } from "../helpers/package-catalog";
import {
  plantedClientCatalog,
  publishedPlantedClientCatalog,
  publishedServerCatalog,
  withGrants,
} from "../helpers/planted-client-catalog";

/**
 * The connection dialog's engine picker, through the real dialog and the real form hook: it lists the engines the
 * page's catalog serves, the external ones and then the embedded ones, each by display name, and a new connection names
 * no engine until the person chooses one. The chosen engine is then one row in place of the list, which `Change` opens
 * again, with a search over it.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const PROMPT = "Choose the engine this connection is for.";

function open(catalog?: ClientCatalog, editConnection?: DatabaseConnection, onClose: () => void = () => {}) {
  const props = { onClose, onConnect: () => {}, onTestConnection: async () => ({ success: true }) };
  const view = render(<ConnectionModal isOpen editConnection={editConnection} {...props} />, { catalog });
  return {
    ...view,
    reopen: () => {
      view.rerender(<ConnectionModal isOpen={false} {...props} />);
      view.rerender(<ConnectionModal isOpen {...props} />);
    },
  };
}

function picker(): HTMLElement {
  return screen.getByTestId("connection-engine-picker");
}

/** The names of the buttons of the picker's group labelled `heading`. */
function groupButtons(heading: string): string[] {
  const group = within(picker()).getByRole("group", { name: heading });
  return within(group)
    .getAllByRole("button")
    .map((button) => button.textContent ?? "");
}

function pressed(): string[] {
  return within(picker())
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent ?? "");
}

/** The engine the row in place of the list names; null while no row is drawn. */
function chosen(): string | null {
  return screen.queryByTestId("connection-engine-chosen-name")?.textContent ?? null;
}

function choose(name: string): void {
  fireEvent.click(within(picker()).getByRole("button", { name }));
}

function changeButton(): HTMLElement {
  return screen.getByRole("button", { name: "Change engine" });
}

function search(): HTMLInputElement {
  return screen.getByRole("searchbox", { name: "Search engines" }) as HTMLInputElement;
}

/** The picker's groups, none of which is drawn while the row stands in place of the list. */
function groups(): HTMLElement[] {
  return within(picker()).queryAllByRole("group");
}

function type(id: string, value: string): void {
  fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value } });
}

function value(id: string): string {
  return (document.getElementById(id) as HTMLInputElement).value;
}

/** Pastes a PostgreSQL URL and presses Parse; the package's reader on Studio's server answers its fields. */
function pastePostgres(): void {
  const fields = { host: "db.example.test", port: "6543", user: "reader", database: "sales" };
  mockGlobalFetch({ "/api/connections/paste": { json: { outcome: "read", fields, notices: [], cautions: [] } } });
  fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
  fireEvent.change(screen.getByPlaceholderText(/scheme:\/\/user:pass@host/), {
    target: { value: "postgres://reader@db.example.test:6543/sales" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Parse" }));
}

/** The lucide class of the icon `icon` draws, such as `lucide-database`. */
function lucideClass(icon: typeof PACKAGE_ENGINE_ICON): string {
  const markup = renderToStaticMarkup(createElement(icon, {}));
  const match = /lucide-[a-z0-9-]+/.exec(markup);
  if (match === null) throw new Error(`no lucide class in ${markup}`);
  return match[0];
}

describe("the connection dialog's engine picker", () => {
  test("the picker lists the catalog's external engines and then its embedded ones, each by display name", () => {
    // A planted embedded engine beside the external ones: no bundled engine is embedded since LibreDB moved into its
    // provider package (#3182).
    const planted = plantedClientCatalog(["acmeview", "acmestore"], ["acmegone"], {
      acmestore: (engine) => {
        (engine as Record<string, unknown>).displayName = "Aardvark";
        (engine as Record<string, unknown>).location = "embedded";
      },
    });
    open(planted.client);

    const ordered = inPickerOrder(planted.client.engines);
    const names = (location: string) =>
      ordered.filter((engine) => engine.client.location === location).map((engine) => engine.client.displayName);
    expect(groupButtons("External")).toEqual(names("external"));
    expect(groupButtons("Embedded")).toEqual(names("embedded"));
    expect(names("embedded")).toEqual(["Aardvark"]);
    // The two groups are the picker's only buttons, the external group first.
    const all = within(picker())
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(all).toEqual([...names("external"), ...names("embedded")]);
    expect(all).toHaveLength(planted.client.engines.length);
    expect(pressed()).toEqual([]);
    // An engine only a refused package names is not offered.
    expect(within(picker()).queryByText("acmegone")).toBeNull();
  });

  test("a new connection names no engine until one is chosen", async () => {
    const view = open();
    const nothingChosen = () => {
      expect(screen.getByText(PROMPT)).toBeTruthy();
      expect(pressed()).toEqual([]);
      expect(document.getElementById("host")).toBeNull();
      for (const name of ["Advanced", "SSL / TLS", "SSH Tunnel", "Test Connection", "Establish Connection"]) {
        expect({ name, drawn: screen.queryByRole("button", { name }) !== null }).toEqual({ name, drawn: false });
      }
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Paste URL/ })).toBeTruthy();
      expect(document.getElementById("name")).not.toBeNull();
    };
    nothingChosen();

    choose("PostgreSQL");
    expect(chosen()).toBe("PostgreSQL");
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect((document.getElementById("host") as HTMLInputElement).value).toBe("localhost");
    expect((document.getElementById("port") as HTMLInputElement).value).toBe("5432");
    expect(screen.getByRole("button", { name: "Test Connection" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Establish Connection" })).toBeTruthy();

    // Closed and opened again as a new connection: no engine again.
    view.reopen();
    nothingChosen();

    // A paste with no engine chosen chooses the engine it names and fills its form, with what PostgreSQL's package
    // read on Studio's server.
    try {
      pastePostgres();
      await waitFor(() => expect(chosen()).toBe("PostgreSQL"));
      expect(value("host")).toBe("db.example.test");
      expect(value("port")).toBe("6543");
    } finally {
      restoreGlobalFetch();
    }
  });

  test("a paste no reader claims, with no engine chosen, names the catalog's formats and keeps no engine", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
    expect(screen.getByTestId("paste-formats").textContent).toBe(
      `Supports: ${pasteFormatsText(defaultClientCatalog().engines)}`,
    );
    fireEvent.change(screen.getByPlaceholderText(/scheme:\/\/user:pass@host/), {
      target: { value: "not a connection string" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Parse" }));
    expect(screen.getByTestId("connection-test-message").textContent).toBe(
      `Could not parse connection string. Supported formats: ${pasteFormatsText(defaultClientCatalog().engines)}`,
    );
    expect(pressed()).toEqual([]);
    expect(screen.getByText(PROMPT)).toBeTruthy();
  });

  test("a package engine is listed in its place", () => {
    const planted = publishedPlantedClientCatalog(["acmeexample", "acmestore"], [], {
      acmestore: (engine) => {
        (engine as Record<string, unknown>).displayName = "Aardvark";
        (engine as Record<string, unknown>).location = "embedded";
      },
    });
    open(planted.client);

    const external = groupButtons("External");
    const example = external.indexOf("ExampleDB");
    // ExampleDB sits between two served engines, so its place is one the display-name order decides.
    expect(example).toBeGreaterThan(0);
    expect(example).toBeLessThan(external.length - 1);
    const expected = inPickerOrder(planted.client.engines)
      .filter((engine) => engine.client.location === "external")
      .map((engine) => engine.client.displayName);
    const at = expected.indexOf("ExampleDB");
    expect(external.slice(example - 1, example + 2)).toEqual(expected.slice(at - 1, at + 2));
    // Its neighbours are the served names the picker's collator puts on either side of it.
    const collator = new Intl.Collator("en", { sensitivity: "base" });
    expect(collator.compare(external[example - 1], "ExampleDB")).toBeLessThan(0);
    expect(collator.compare("ExampleDB", external[example + 1])).toBeLessThan(0);
    const embedded = inPickerOrder(planted.client.engines)
      .filter((engine) => engine.client.location === "embedded")
      .map((engine) => engine.client.displayName);
    expect(embedded[0]).toBe("Aardvark");
    expect(groupButtons("Embedded")).toEqual(embedded);

    const neutral = lucideClass(PACKAGE_ENGINE_ICON);
    for (const name of ["ExampleDB", "Aardvark"]) {
      const svg = within(picker()).getByRole("button", { name }).querySelector("svg");
      expect({ name, neutral: svg?.getAttribute("class")?.split(" ").includes(neutral) }).toEqual({
        name,
        neutral: true,
      });
    }
    // An engine whose presentation states an icon keeps its own: PostgreSQL's package declares one.
    const postgres = within(picker()).getByRole("button", { name: "PostgreSQL" }).querySelector("svg");
    expect(postgres?.getAttribute("class")?.split(" ").includes(neutral)).toBe(false);
  });
});

describe("the connection dialog's chosen engine", () => {
  test("choosing an engine replaces the list with one row that names it, and Change has the focus", () => {
    open();
    const scrolled = mock<(target: Element, options: unknown) => void>(() => {});
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      scrolled(this, options);
    };
    try {
      choose("PostgreSQL");
    } finally {
      Element.prototype.scrollIntoView = native;
    }
    expect(groups()).toEqual([]);
    expect(chosen()).toBe("PostgreSQL");
    expect(document.activeElement).toBe(changeButton());
    expect(changeButton().getAttribute("aria-expanded")).toBe("false");
    // The row itself is brought to the top, so the form under it is on screen.
    expect(scrolled).toHaveBeenCalledTimes(1);
    const [row, options] = scrolled.mock.calls[0];
    expect(row.contains(changeButton()) && row.contains(screen.getByTestId("connection-engine-chosen-name"))).toBe(
      true,
    );
    expect(options).toEqual({ block: "start" });
  });

  test("a new connection's list is searched without taking the focus", () => {
    open();
    expect(document.activeElement).not.toBe(search());
  });

  test("Change opens the list with the search focused, and the same engine keeps every typed value", () => {
    open();
    choose("PostgreSQL");
    type("host", "db.example.test");
    type("port", "6543");
    type("user", "reader");
    type("password", "typed");
    type("database", "sales");

    fireEvent.click(changeButton());
    expect(document.activeElement).toBe(search());
    expect(changeButton().getAttribute("aria-expanded")).toBe("true");
    expect(pressed()).toEqual(["PostgreSQL"]);
    choose("PostgreSQL");
    expect(["host", "port", "user", "password", "database"].map(value)).toEqual([
      "db.example.test",
      "6543",
      "reader",
      "typed",
      "sales",
    ]);
    expect(groups()).toEqual([]);
    expect(document.activeElement).toBe(changeButton());
  });

  test("another engine chosen from the reopened list is the row's, with its own port", () => {
    open();
    choose("PostgreSQL");
    changeEngine("MySQL");
    expect(chosen()).toBe("MySQL");
    expect(groups()).toEqual([]);
    expect(value("port")).toBe("3306");
  });

  test("Change pressed again closes the list, keeps the focus and forgets the search", () => {
    open();
    choose("PostgreSQL");
    fireEvent.click(changeButton());
    fireEvent.change(search(), { target: { value: "mari" } });
    fireEvent.click(changeButton());
    expect(groups()).toEqual([]);
    expect(chosen()).toBe("PostgreSQL");
    expect(document.activeElement).toBe(changeButton());
    fireEvent.click(changeButton());
    expect(search().value).toBe("");
  });

  test("Escape undoes the search, then the reopened list, and only then closes the dialog", () => {
    const onClose = mock(() => {});
    open(undefined, undefined, onClose);
    choose("PostgreSQL");
    fireEvent.click(changeButton());
    fireEvent.change(search(), { target: { value: "mari" } });

    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(groups()).toEqual([]);
    expect(document.activeElement).toBe(changeButton());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Escape in another box undoes the search, then the reopened list, then closes the dialog, and the focus stays there", () => {
    const onClose = mock(() => {});
    open(undefined, undefined, onClose);
    choose("PostgreSQL");
    fireEvent.click(changeButton());
    fireEvent.change(search(), { target: { value: "mari" } });
    const name = document.getElementById("name")!;
    name.focus();

    fireEvent.keyDown(name, { key: "Escape" });
    expect(search().value).toBe("");
    expect(pressed()).toEqual(["PostgreSQL"]);
    expect(document.activeElement).toBe(name);
    fireEvent.keyDown(name, { key: "Escape" });
    expect(groups()).toEqual([]);
    expect(chosen()).toBe("PostgreSQL");
    expect(document.activeElement).toBe(name);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(name, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Escape outside a new connection's first list undoes the search, keeps the focus there, then closes the dialog", () => {
    const onClose = mock(() => {});
    open(undefined, undefined, onClose);
    fireEvent.change(search(), { target: { value: "mari" } });
    const name = document.getElementById("name")!;
    name.focus();

    fireEvent.keyDown(name, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(name);
    fireEvent.keyDown(name, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("the drawer of a narrow screen gives Escape to the picker first too", () => {
    const viewport = (window as unknown as { happyDOM: { setViewport(size: { width: number }): void } }).happyDOM;
    const width = window.innerWidth;
    viewport.setViewport({ width: 400 });
    try {
      const onClose = mock(() => {});
      open(undefined, undefined, onClose);
      expect(document.querySelector('[data-slot="drawer-content"]')).not.toBeNull();
      fireEvent.change(search(), { target: { value: "mari" } });
      fireEvent.keyDown(search(), { key: "Escape" });
      expect(search().value).toBe("");
      choose("PostgreSQL");
      fireEvent.click(changeButton());
      fireEvent.keyDown(search(), { key: "Escape" });
      expect(groups()).toEqual([]);
      expect(document.activeElement).toBe(changeButton());
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(changeButton(), { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      viewport.setViewport({ width });
    }
  });

  test("a half-typed form survives the change between the dialog and the drawer of a narrow screen", () => {
    const viewport = (window as unknown as { happyDOM: { setViewport(size: { width: number }): void } }).happyDOM;
    const width = window.innerWidth;
    const resize = (to: number) => act(() => viewport.setViewport({ width: to }));
    /** What the shell drawn as `slot` shows, read inside it; the other shell is gone. */
    const shown = (slot: "dialog-content" | "drawer-content") => {
      const shells = [...document.querySelectorAll('[data-slot="dialog-content"], [data-slot="drawer-content"]')];
      expect(shells.map((shell) => shell.getAttribute("data-slot"))).toEqual([slot]);
      const box = (id: string) => shells[0].querySelector<HTMLInputElement>(`#${id}`)?.value;
      return {
        engine: shells[0].querySelector('[data-testid="connection-engine-chosen-name"]')?.textContent,
        host: box("host"),
        user: box("user"),
      };
    };
    const typed = { engine: "PostgreSQL", host: "db.example.test", user: "reader" };
    try {
      resize(1280);
      open();
      choose("PostgreSQL");
      type("host", typed.host);
      type("user", typed.user);
      expect(shown("dialog-content")).toEqual(typed);
      resize(400);
      expect(shown("drawer-content")).toEqual(typed);
      resize(1280);
      expect(shown("dialog-content")).toEqual(typed);
    } finally {
      cleanup();
      viewport.setViewport({ width });
    }
  });

  test("a card found by a compatible product names it, and a text nothing holds says so", () => {
    const planted = plantedClientCatalog(
      ["acmeview", "acmestore"],
      [],
      {},
      {
        acmeview: (manifest) => withDeclaredRelative(manifest, "acmeview", { product: "AcmeCloud", tested: ["1.0"] }),
      },
    );
    open(planted.client);
    // The sentence's element is there from the start, so a screen reader announces the text it gains.
    const noMatch = picker().querySelector("output");
    expect(noMatch?.textContent).toBe("");

    fireEvent.change(search(), { target: { value: "acmecloud" } });
    const cards = within(picker()).getAllByRole("button");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toEndWith("serves AcmeCloud");
    expect(noMatch?.textContent).toBe("");

    fireEvent.change(search(), { target: { value: "zzz" } });
    expect(groups()).toEqual([]);
    expect(picker().querySelector("output")).toBe(noMatch);
    expect(noMatch?.textContent).toBe('No engine or compatible product matches "zzz".');
  });

  test("another engine's compatibility notes start closed, whatever the last engine's were", () => {
    const relative = (id: string, product: string) => (manifest: EditableManifest) =>
      withDeclaredRelative(manifest, id, { product, tested: ["1.0"] });
    const named = (displayName: string) => (engine: object) => {
      (engine as Record<string, unknown>).displayName = displayName;
    };
    const planted = plantedClientCatalog(
      ["acmeview", "acmestore"],
      [],
      { acmeview: named("Acme View"), acmestore: named("Acme Store") },
      { acmeview: relative("acmeview", "AcmeCloud"), acmestore: relative("acmestore", "AcmeDepot") },
    );
    const line = () => within(screen.getByTestId("wire-compat-hint")).getByRole("button");
    open(planted.client);

    choose("Acme View");
    fireEvent.click(line());
    expect(screen.getByText("AcmeCloud")).toBeTruthy();

    changeEngine("Acme Store");
    expect(line().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("AcmeDepot")).toBeNull();
  });

  test("a paste that names another engine closes the reopened list and moves no focus", async () => {
    open();
    choose("MySQL");
    fireEvent.click(changeButton());
    try {
      pastePostgres();
      const focused = document.getElementById("name")!;
      focused.focus();
      expect(chosen()).toBe("MySQL");
      await waitFor(() => expect(chosen()).toBe("PostgreSQL"));
      expect(groups()).toEqual([]);
      expect(document.activeElement).toBe(focused);
    } finally {
      restoreGlobalFetch();
    }
  });

  test("an edited connection shows its engine alone", () => {
    open(undefined, { id: "p", name: "DB", type: "postgres", host: "db.example.test", createdAt: new Date(0) });
    expect(chosen()).toBe("PostgreSQL");
    expect(screen.queryByRole("button", { name: "Change engine" })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(groups()).toEqual([]);
  });

  test("an engine a paste chose is drawn as the row", async () => {
    open();
    try {
      pastePostgres();
      await waitFor(() => expect(chosen()).toBe("PostgreSQL"));
      expect(groups()).toEqual([]);
    } finally {
      restoreGlobalFetch();
    }
  });

  test("the environment is chosen between the connection's name and its engine", () => {
    open();
    const environment = screen.getByRole("button", { name: "PROD" });
    const follows = (first: Element, second: Element) =>
      (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(document.getElementById("name")!, environment)).toBe(true);
    expect(follows(environment, picker())).toBe(true);
  });
});

describe("the connection's settings in the dialog", () => {
  /** The published catalog with the engines `ids` granted a guarded write reach, the only one that draws Read-only as a box. */
  const guarded = (...ids: string[]) =>
    ids.reduce((catalog, id) => withGrants(catalog, id, { writeReach: "guarded" }), defaultClientCatalog());
  const box = (id: string) => document.getElementById(id) as HTMLInputElement;

  test("the settings are drawn once an engine is chosen, after its fields and before AI access", () => {
    render(
      <ConnectionModal
        isOpen
        onClose={() => {}}
        onConnect={() => {}}
        aiAccessPanel={() => <div data-testid="ai-access" />}
      />,
      { catalog: guarded("postgres") },
    );
    for (const id of ["queryTimeout", "skipObjectScan", "readOnly"]) expect(document.getElementById(id)).toBeNull();
    choose("PostgreSQL");
    const drawn = [
      document.getElementById("host")!,
      screen.getByRole("button", { name: /SSH Tunnel/ }),
      document.getElementById("queryTimeout")!,
      document.getElementById("skipObjectScan")!,
      document.getElementById("readOnly")!,
      screen.getByTestId("ai-access"),
    ];
    const inOrder = [...drawn].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    expect(inOrder).toEqual(drawn);
  });

  test("an engine without network fields has the settings after its file path", () => {
    open();
    choose("SQLite");
    const drawn = document.querySelectorAll("#database, #queryTimeout, #skipObjectScan");
    expect([...drawn].map((element) => element.id)).toEqual(["database", "queryTimeout", "skipObjectScan"]);
  });

  test("the settings are the connection's, so another engine keeps what was typed and ticked", () => {
    open(guarded("postgres", "mysql"));
    choose("PostgreSQL");
    type("queryTimeout", "120000");
    fireEvent.click(box("skipObjectScan"));
    fireEvent.click(box("readOnly"));

    changeEngine("MySQL");
    expect(chosen()).toBe("MySQL");
    expect(value("queryTimeout")).toBe("120000");
    expect(box("skipObjectScan").checked).toBe(true);
    expect(box("readOnly").checked).toBe(true);
  });

  describe("the choice not to read the object list on connect", () => {
    /** The published engines whose package offers the object tree, or those whose package does not, by display name. */
    const engines = (offer: "offered" | "not-offered") =>
      [...publishedServerCatalog().engines.values()]
        .filter((record) => servedPackage(record).session.calls.objects.tree === offer)
        .map((record): [string, string] => [record.client.displayName, record.id as string]);
    const hint = () => screen.queryByText("The editor still works. The object panel offers a load action instead.");

    test.each(engines("not-offered"))(
      "%s lists no objects, so neither a new nor an edited connection has it",
      (name, id) => {
        const view = open();
        choose(name);
        expect(document.getElementById("queryTimeout")).not.toBeNull();
        expect([document.getElementById("skipObjectScan"), hint()]).toEqual([null, null]);
        view.unmount();

        open(undefined, { id: "c", name: "Stored", type: id, skipObjectScan: true, createdAt: new Date(0) });
        expect(document.getElementById("queryTimeout")).not.toBeNull();
        expect([document.getElementById("skipObjectScan"), hint()]).toEqual([null, null]);
      },
    );

    test("an engine that lists objects has it, and keeps the tick through an engine that does not", () => {
      const [[without]] = engines("not-offered");
      expect(engines("offered").map(([name]) => name)).toContain("PostgreSQL");
      open();
      choose("PostgreSQL");
      expect(hint()).not.toBeNull();
      fireEvent.click(box("skipObjectScan"));

      changeEngine(without);
      expect(document.getElementById("skipObjectScan")).toBeNull();

      changeEngine("PostgreSQL");
      expect(box("skipObjectScan").checked).toBe(true);
    });
  });

  test("an edited connection shows its saved settings after its fields", () => {
    open(guarded("postgres"), {
      id: "p",
      name: "DB",
      type: "postgres",
      host: "db.example.test",
      queryTimeout: 120000,
      skipObjectScan: true,
      readOnly: true,
      createdAt: new Date(0),
    });
    expect(value("queryTimeout")).toBe("120000");
    expect(box("skipObjectScan").checked).toBe(true);
    expect(box("readOnly").checked).toBe(true);
    expect(box("host").compareDocumentPosition(box("queryTimeout")) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });
});
