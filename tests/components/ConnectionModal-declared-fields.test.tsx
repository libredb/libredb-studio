import "../setup-dom";

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal } from "@/components/ConnectionModal";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { DECLARING_ENGINE_NAME, declaredFieldsCatalog } from "../helpers/planted-declared-fields";

/**
 * The connection dialog over a provider package's engine that declares connection fields of its own, through the real
 * dialog, the real form hook and the real composer, with nothing mocked: each declared field is drawn by the control
 * its declaration names, labelled by its engine, and masked exactly where Studio stores it as secret.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const CATALOG = declaredFieldsCatalog();

/** The dialog over the planted catalog, its saves recorded, with the planted engine chosen. */
function chooseDeclaringEngine(): DatabaseConnection[] {
  const saved: DatabaseConnection[] = [];
  render(
    <ConnectionModal
      isOpen
      onClose={() => {}}
      onConnect={(connection) => {
        saved.push(connection);
      }}
      onTestConnection={async () => ({ success: true })}
    />,
    { catalog: CATALOG },
  );
  fireEvent.click(screen.getByRole("button", { name: DECLARING_ENGINE_NAME }));
  return saved;
}

function element<Kind extends HTMLElement>(id: string): Kind {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`no #${id} drawn`);
  return found as Kind;
}

/** The ids of the drawn declared field boxes, in document order. */
function drawnDeclared(): string[] {
  return Array.from(screen.getByRole("dialog").querySelectorAll("input[id], textarea[id], select[id]"))
    .map((found) => found.id)
    .filter((id) => ["tenantRegion", "tenantPhrase", "routeMap", "viewNote", "planNote"].includes(id));
}

describe("ConnectionModal: a field an engine declares for itself", () => {
  test("a declared field is drawn by its declared control, labelled by its engine and masked by its granted class", () => {
    const errors = spyOn(console, "error");
    try {
      chooseDeclaringEngine();
      expect(drawnDeclared()).toEqual(["tenantRegion", "tenantPhrase", "routeMap", "viewNote", "planNote"]);

      const region = element<HTMLSelectElement>("tenantRegion");
      expect(region.tagName).toBe("SELECT");
      // No None choice, and the select starts at the declared absent value.
      expect(Array.from(region.options).map((option) => option.textContent)).toEqual(["Europe", "United States"]);
      expect(region.value).toBe("eu");
      expect(screen.getByText("Region", { selector: "label" })).toBeDefined();

      // Secret: masked, never offered a saved site password, in the declared monospace font.
      const phrase = element<HTMLInputElement>("tenantPhrase");
      expect([phrase.type, phrase.autocomplete, phrase.className.includes("font-mono")]).toEqual([
        "password",
        "new-password",
        true,
      ]);
      // Declared identity and never granted: Studio stores it as secret, so the dialog masks it.
      expect(element<HTMLInputElement>("planNote").type).toBe("password");
      // Granted public: drawn as declared, with the engine's placeholder.
      const note = element<HTMLInputElement>("viewNote");
      expect([note.type, note.placeholder]).toEqual(["text", "a note for this view"]);

      const routes = element<HTMLTextAreaElement>("routeMap");
      expect([routes.tagName, routes.getAttribute("rows")]).toEqual(["TEXTAREA", "7"]);
      expect(screen.getByTestId("routeMap-hint").textContent).toBe("One route per line.");
      expect(routes.getAttribute("aria-describedby")).toBe("routeMap-hint");

      // The required rule marks its box.
      expect(phrase.getAttribute("aria-required")).toBe("true");

      // A choice that hides the route map takes its box away.
      fireEvent.change(region, { target: { value: "us" } });
      expect(drawnDeclared()).toEqual(["tenantRegion", "tenantPhrase", "viewNote", "planNote"]);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("what is typed into a declared field is what Save writes", async () => {
    const saved = chooseDeclaringEngine();
    const phrase = randomUUID();
    fireEvent.change(element("tenantPhrase"), { target: { value: phrase } });
    fireEvent.change(element("viewNote"), { target: { value: "  a view  " } });
    fireEvent.change(element("routeMap"), { target: { value: "a -> b" } });
    fireEvent.click(screen.getByRole("button", { name: /Establish Connection/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const record = saved[0] as unknown as Record<string, unknown>;
    expect([
      record?.tenantRegion,
      record?.tenantPhrase,
      record?.routeMap,
      record?.viewNote,
      "planNote" in (record ?? {}),
    ]).toEqual(["eu", phrase, "a -> b", "a view", false]);
  });
});

describe("ConnectionModal: NETCONF's host key pin, a field its declaration declares for itself", () => {
  test("the pin is drawn as a verbatim monospace box, and Save writes it trimmed", async () => {
    const saved: DatabaseConnection[] = [];
    render(
      <ConnectionModal
        isOpen
        onClose={() => {}}
        onConnect={(connection) => {
          saved.push(connection);
        }}
        onTestConnection={async () => ({ success: true })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "NETCONF" }));
    const pin = element<HTMLInputElement>("hostKeyFingerprint");
    expect([
      pin.type,
      pin.placeholder,
      pin.getAttribute("spellcheck"),
      pin.getAttribute("autocomplete"),
      pin.className.includes("font-mono"),
    ]).toEqual(["text", "SHA256:...", "false", "off", true]);
    expect(screen.getByText("Host key fingerprint", { selector: "label" })).toBeDefined();
    const written = `SHA256:${randomUUID()}`;
    fireEvent.change(pin, { target: { value: `  ${written}  ` } });
    fireEvent.click(screen.getByRole("button", { name: /Establish Connection/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect((saved[0] as unknown as Record<string, unknown>).hostKeyFingerprint).toBe(written);
  });
});
