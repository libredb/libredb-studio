import "../setup-dom";

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal } from "@/components/ConnectionModal";
import type { DatabaseConnection } from "@/lib/types";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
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

describe("ConnectionModal: Elasticsearch's API key pair, which its package declares secret (#3309)", () => {
  test("the pair is drawn as two rows, one under the other, both masked, with the Kibana sentence under the second (A8, A9)", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog: defaultClientCatalog() });
    fireEvent.click(screen.getByRole("button", { name: "Elasticsearch" }));
    const id = element<HTMLInputElement>("apiKeyId");
    const secret = element<HTMLInputElement>("apiKeySecret");
    // Studio stores both halves as secret, so both boxes are masked, the key id too, which the base drew in the clear.
    expect([id.type, secret.type]).toEqual(["password", "password"]);
    expect([id.placeholder, secret.placeholder]).toEqual(["EWkMhKACjF5eHMlg6Car", "***"]);
    // No row holds both boxes side by side: the closest element holding both is the form body, which holds the Host
    // box too.
    let common: HTMLElement | null = id.parentElement;
    while (common !== null && !common.contains(secret)) common = common.parentElement;
    expect(common?.contains(element("host"))).toBe(true);
    expect(id.compareDocumentPosition(secret) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The sentence the pair's row carried is the second box's declared hint, drawn once.
    const hint = element("apiKeySecret-hint");
    expect(hint.textContent).toBe(
      'Kibana shows this pair under the key\'s "Beats" or "Logstash" format. Preferred over username/password when both are set; leave either half empty to fall back to them.',
    );
    expect(secret.getAttribute("aria-describedby")).toBe("apiKeySecret-hint");
    expect(screen.getAllByText(/Kibana shows this pair/)).toHaveLength(1);
  });
});
