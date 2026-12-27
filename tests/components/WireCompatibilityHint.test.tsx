import "../setup-dom";

import { describe, expect, test, afterEach } from "bun:test";
import type { ReactElement } from "react";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { WireCompatibilityHint } from "@/components/WireCompatibilityHint";
import { EngineCatalogValue } from "@/hooks/use-client-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";
import { withDeclaredRelative } from "../helpers/package-catalog";

/**
 * The hint answers one user question - "I have MariaDB, which of these
 * buttons do I press?" - so the tests assert what a user can read, not markup.
 *
 * A package engine's relatives come from the page's catalog, composed from planted
 * packages built in memory (tests/helpers/planted-client-catalog.ts): "acmewire"
 * declares one relative with two notes, "acmepair" two relatives, and "acmeform" none.
 */
const RELATIVE_NOTES = ["The first declared note.", "The second declared note."];

const CATALOG = plantedClientCatalog(
  ["acmewire", "acmepair", "acmeform"],
  [],
  {},
  {
    acmewire: (manifest) =>
      withDeclaredRelative(manifest, "acmewire", {
        product: "Acme Wire Relative",
        tested: ["1.2.3"],
        notes: RELATIVE_NOTES,
      }),
    acmepair: (manifest) => {
      withDeclaredRelative(manifest, "acmepair", { product: "Acme First", tested: ["1.0", "2.0"] });
      withDeclaredRelative(manifest, "acmepair", { product: "Acme Second", tested: ["3.0"], notes: ["A limit."] });
    },
  },
).client;

/** Renders `hint` under the planted catalog, as the connection dialog renders it under the page's catalog. */
function renderHint(hint: ReactElement) {
  return render(<EngineCatalogValue catalog={CATALOG}>{hint}</EngineCatalogValue>);
}

afterEach(() => {
  cleanup();
});

describe("WireCompatibilityHint", () => {
  test("a served engine no product is verified on draws nothing", () => {
    // A provider package's engine id: the hint takes any id the page's catalog serves.
    const { container } = renderHint(<WireCompatibilityHint type="acmeform" />);
    expect(container.textContent).toBe("");
  });

  test("the notes wait behind one line that counts the products, and open word for word", () => {
    renderHint(<WireCompatibilityHint type="acmepair" />);
    const line = screen.getByRole("button", {
      name: "This driver also serves 2 other products: tested versions and limits",
    });
    const details = () => document.getElementById("wire-compat-details");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(line.hasAttribute("aria-controls")).toBe(false);
    expect(screen.getByTestId("wire-compat-hint").textContent).toBe(line.textContent);

    fireEvent.click(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(line.getAttribute("aria-controls")).toBe("wire-compat-details");
    expect(details()?.textContent).toBe(
      "This driver also serves Acme First (tested on 1.0, 2.0), Acme Second (tested on 3.0).A limit.",
    );

    fireEvent.click(line);
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(line.hasAttribute("aria-controls")).toBe(false);
    expect(details()).toBeNull();
  });

  test("a package engine's relative is shown from its record with its tested versions and its notes", () => {
    renderHint(<WireCompatibilityHint type="acmewire" />);
    fireEvent.click(
      screen.getByRole("button", { name: "This driver also serves 1 other product: tested versions and limits" }),
    );
    expect(screen.getByText("Acme Wire Relative")).toBeTruthy();
    expect(screen.getByText(/tested on 1\.2\.3/)).toBeTruthy();
    const notes = screen.getByTestId("wire-compat-notes-Acme Wire Relative");
    expect([...notes.querySelectorAll("li")].map((item) => item.textContent)).toEqual(RELATIVE_NOTES);
  });
});
