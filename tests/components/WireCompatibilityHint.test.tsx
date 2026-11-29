import "../setup-dom";

import { describe, expect, test, afterEach } from "bun:test";
import type { ReactElement } from "react";
import { render, cleanup, screen } from "@testing-library/react";
import { WireCompatibilityHint } from "@/components/WireCompatibilityHint";
import { EngineCatalogValue } from "@/hooks/use-client-catalog";
import type { WireCompatibleEngine } from "@/lib/db/compatibility";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";
import { withDeclaredRelative } from "../helpers/package-catalog";

/**
 * The hint answers one user question - "I have MariaDB, which of these
 * buttons do I press?" - so the tests assert what a user can read, not markup.
 *
 * The bundled rows are handed in through `engines` rather than read, because the
 * real registry is data that changes every time a probe lands (#424 Phase 0). A
 * component test that asserts on today's registry contents would fail on the next
 * probe and teach the next maintainer to delete it.
 *
 * "ExampleStore" is deliberately not a real product. An earlier version used TiDB,
 * which reads as a probe result to anyone skimming - and a fixture that names a real
 * engine states a tier for it, which only a probe may do. (TiDB has since been probed
 * and is a real registry entry, at a tier this fixture does not claim.)
 *
 * A package engine's relatives come from the page's catalog, composed from planted
 * packages built in memory (tests/helpers/planted-client-catalog.ts): "acmewire"
 * declares one relative with two notes, and "acmeform" declares none.
 */
const MOCK: WireCompatibleEngine[] = [
  { name: "MariaDB", via: "mysql", tier: "full", probedVersion: "12.3.2-MariaDB-ubu2404", caveats: [] },
  {
    name: "ExampleStore",
    via: "mysql",
    tier: "query-only",
    probedVersion: "8.5.0",
    caveats: ["No slow-query view; SLOWLOG is empty."],
  },
];

const RELATIVE_NOTES = ["The first declared note.", "The second declared note."];

const CATALOG = plantedClientCatalog(
  ["acmewire", "acmeform"],
  [],
  {},
  {
    acmewire: (manifest) =>
      withDeclaredRelative(manifest, "acmewire", {
        product: "Acme Wire Relative",
        tested: ["1.2.3"],
        notes: RELATIVE_NOTES,
      }),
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
  test("names the engines that the selected driver also serves", () => {
    renderHint(<WireCompatibilityHint type="mysql" engines={MOCK} />);
    // Exact matches: a regex would also hit the version string, which embeds the
    // product name ("12.3.2-MariaDB-ubu2404").
    expect(screen.getByText("MariaDB")).toBeTruthy();
    expect(screen.getByText("ExampleStore")).toBeTruthy();
  });

  test("shows the probed version, so the claim is dated rather than open-ended", () => {
    renderHint(<WireCompatibilityHint type="mysql" engines={MOCK} />);
    expect(screen.getByText(/12\.3\.2-MariaDB-ubu2404/)).toBeTruthy();
  });

  test("announces that some engines carry caveats instead of listing them inline", () => {
    renderHint(<WireCompatibilityHint type="mysql" engines={MOCK} />);
    // The dialog must not imply untested parity, but every caveat line would
    // drown the form: the detail belongs in the docs compatibility table.
    expect(screen.getByTestId("wire-compat-caveat-notice")).toBeTruthy();
    expect(screen.queryByText(/SLOWLOG is empty/)).toBeNull();
  });

  test("marks an engine where only the editor works, so the name alone cannot mislead", () => {
    renderHint(<WireCompatibilityHint type="mysql" engines={MOCK} />);
    expect(screen.getByTestId("wire-compat-tier-ExampleStore").textContent).toContain("query editor only");
    // A full-parity engine carries no qualifier: the marker must mean something.
    expect(screen.queryByTestId("wire-compat-tier-MariaDB")).toBeNull();
  });

  test("marks a partially supported engine with its own wording", () => {
    const partial: WireCompatibleEngine = {
      name: "CockroachDB",
      via: "postgres",
      tier: "partial",
      probedVersion: "v26.2.5",
      caveats: ["The object browser is empty."],
    };
    renderHint(<WireCompatibilityHint type="postgres" engines={[partial]} />);
    expect(screen.getByTestId("wire-compat-tier-CockroachDB").textContent).toContain("partial support");
  });

  test("stays silent when nothing was verified for that driver", () => {
    const { container } = renderHint(<WireCompatibilityHint type="postgres" engines={[]} />);
    expect(container.textContent).toBe("");
  });

  test("a served engine no product is verified on draws nothing", () => {
    // A provider package's engine id: the hint takes any id the page's catalog serves.
    const { container } = renderHint(<WireCompatibilityHint type="acmeform" />);
    expect(container.textContent).toBe("");
  });

  test("a package engine's relative is shown from its record with its notes and no tier", () => {
    renderHint(<WireCompatibilityHint type="acmewire" />);
    expect(screen.getByText("Acme Wire Relative")).toBeTruthy();
    expect(screen.getByText(/tested on 1\.2\.3/)).toBeTruthy();
    const notes = screen.getByTestId("wire-compat-notes-Acme Wire Relative");
    expect([...notes.querySelectorAll("li")].map((item) => item.textContent)).toEqual(RELATIVE_NOTES);
    // A declared relative states no tier, and its notes are listed, so no notice points elsewhere for them.
    expect(screen.queryByTestId("wire-compat-tier-Acme Wire Relative")).toBeNull();
    expect(screen.queryByTestId("wire-compat-caveat-notice")).toBeNull();
  });

  test("omits the caveat notice when every verified engine is clean", () => {
    renderHint(<WireCompatibilityHint type="mysql" engines={[MOCK[0]!]} />);
    expect(screen.queryByTestId("wire-compat-caveat-notice")).toBeNull();
    expect(screen.getByText("MariaDB")).toBeTruthy();
  });
});
