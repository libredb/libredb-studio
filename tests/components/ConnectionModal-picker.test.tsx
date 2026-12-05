import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectionModal } from "@/components/ConnectionModal";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { PACKAGE_ENGINE_ICON } from "@/lib/engine-presentation";
import type { DatabaseConnection } from "@/lib/types";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

/**
 * The connection dialog's engine picker (docs/providers/CONTRACT.md, clause M-91), through the real dialog and the real
 * form hook: it lists the engines the page's catalog serves, the external ones and then the embedded ones, each by
 * display name, and a new connection names no engine until the person chooses one.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const PROMPT = "Choose the engine this connection is for.";

function open(catalog?: ClientCatalog, editConnection?: DatabaseConnection) {
  const props = { onClose: () => {}, onConnect: () => {}, onTestConnection: async () => ({ success: true }) };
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

/** The lucide class of the icon `icon` draws, such as `lucide-database`. */
function lucideClass(icon: typeof PACKAGE_ENGINE_ICON): string {
  const markup = renderToStaticMarkup(createElement(icon, {}));
  const match = /lucide-[a-z0-9-]+/.exec(markup);
  if (match === null) throw new Error(`no lucide class in ${markup}`);
  return match[0];
}

describe("the connection dialog's engine picker", () => {
  test("the picker lists the catalog's external engines and then its embedded ones, each by display name", () => {
    const planted = plantedClientCatalog(["acmeview"], ["acmegone"]);
    open(planted.client);

    const ordered = inPickerOrder(planted.client.engines);
    const names = (location: string) =>
      ordered.filter((engine) => engine.client.location === location).map((engine) => engine.client.displayName);
    expect(groupButtons("External")).toEqual(names("external"));
    expect(groupButtons("Embedded")).toEqual(names("embedded"));
    expect(names("embedded")).toEqual(["LibreDB"]);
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

  test("a new connection names no engine until one is chosen", () => {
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

    fireEvent.click(within(picker()).getByRole("button", { name: "PostgreSQL" }));
    expect(pressed()).toEqual(["PostgreSQL"]);
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect((document.getElementById("host") as HTMLInputElement).value).toBe("localhost");
    expect((document.getElementById("port") as HTMLInputElement).value).toBe("5432");
    expect(screen.getByRole("button", { name: "Test Connection" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Establish Connection" })).toBeTruthy();

    // Closed and opened again as a new connection: no engine again.
    view.reopen();
    nothingChosen();

    // A paste with no engine chosen chooses the engine it names and fills its form.
    fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
    const box = screen.getByPlaceholderText(/postgres:\/\/user:pass@host/);
    fireEvent.change(box, { target: { value: "postgres://reader@db.example.test:6543/sales" } });
    fireEvent.click(screen.getByRole("button", { name: "Parse" }));
    expect(pressed()).toEqual(["PostgreSQL"]);
    expect((document.getElementById("host") as HTMLInputElement).value).toBe("db.example.test");
    expect((document.getElementById("port") as HTMLInputElement).value).toBe("6543");
  });

  test("a paste no reader claims, with no engine chosen, names the catalog's formats and keeps no engine", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
    expect(screen.getByTestId("paste-formats").textContent).toBe(
      `Supports: ${pasteFormatsText(bundledClientCatalog().engines)}`,
    );
    fireEvent.change(screen.getByPlaceholderText(/postgres:\/\/user:pass@host/), {
      target: { value: "not a connection string" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Parse" }));
    expect(screen.getByTestId("connection-test-message").textContent).toBe(
      `Could not parse connection string. Supported formats: ${pasteFormatsText(bundledClientCatalog().engines)}`,
    );
    expect(pressed()).toEqual([]);
    expect(screen.getByText(PROMPT)).toBeTruthy();
  });

  test("an edit target opens on its own engine", () => {
    open(undefined, { id: "c1", name: "Sales", type: "oracle", host: "db.example.test", createdAt: new Date(0) });
    expect(pressed()).toEqual(["Oracle"]);
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect((document.getElementById("host") as HTMLInputElement).value).toBe("db.example.test");
  });

  test("a package engine is listed in its place", () => {
    const planted = plantedClientCatalog(["acmeexample", "acmestore"], [], {
      acmestore: (engine) => {
        (engine as Record<string, unknown>).displayName = "Aardvark";
        (engine as Record<string, unknown>).location = "embedded";
      },
    });
    open(planted.client);

    const external = groupButtons("External");
    const example = external.indexOf("ExampleDB");
    // ExampleDB sits between two bundled engines, so its place is one the display-name order decides.
    expect(example).toBeGreaterThan(0);
    expect(example).toBeLessThan(external.length - 1);
    const expected = inPickerOrder(planted.client.engines)
      .filter((engine) => engine.client.location === "external")
      .map((engine) => engine.client.displayName);
    const at = expected.indexOf("ExampleDB");
    expect(external.slice(example - 1, example + 2)).toEqual(expected.slice(at - 1, at + 2));
    // Its neighbours are the bundled names the picker's collator puts on either side of it.
    const collator = new Intl.Collator("en", { sensitivity: "base" });
    expect(collator.compare(external[example - 1], "ExampleDB")).toBeLessThan(0);
    expect(collator.compare("ExampleDB", external[example + 1])).toBeLessThan(0);
    expect(groupButtons("Embedded")).toEqual(["Aardvark", "LibreDB"]);

    const neutral = lucideClass(PACKAGE_ENGINE_ICON);
    for (const name of ["ExampleDB", "Aardvark"]) {
      const svg = within(picker()).getByRole("button", { name }).querySelector("svg");
      expect({ name, neutral: svg?.getAttribute("class")?.split(" ").includes(neutral) }).toEqual({
        name,
        neutral: true,
      });
    }
    // A bundled engine keeps its own icon.
    const postgres = within(picker()).getByRole("button", { name: "PostgreSQL" }).querySelector("svg");
    expect(postgres?.getAttribute("class")?.split(" ").includes(neutral)).toBe(false);
  });
});
