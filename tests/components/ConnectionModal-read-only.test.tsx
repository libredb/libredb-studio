import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal as AppConnectionModal } from "@/components/ConnectionModal";
import { ConnectionModal as PackagedConnectionModal } from "@/exports/components";
import { EngineCatalogValue } from "@/hooks/use-client-catalog";
import { LIBRARY_CATALOG } from "@/workspace/library-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { withGrants } from "../helpers/planted-client-catalog";

/**
 * The read-only control in the real dialog, through the real form hook and the real `DB_UI_CONFIG`, with nothing
 * mocked, once as the app imports the dialog and once as the package exports it: the standalone app and the embedded
 * library surface render different chrome around it, so each is drawn here. Which engine gets which control comes from
 * the engine's granted write reach, never from a type-id list in this file.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const TOGGLE_HINT =
  "Writes, value edits and maintenance are refused on this connection. You can turn this off here, so on your own connection it is a safety rail, not a permission.";
const FIXED_HINT = "Studio has no write path on this engine, so every connection to it is read-only.";

/** The engines the published catalog grants `reach`, read at run time. */
const byReach = (reach: string): string[] =>
  defaultClientCatalog()
    .engines.filter((engine) => engine.grants.writeReach === reach)
    .map((engine) => engine.id);

/**
 * The stand-in a crafted grant guards: LibreDB, served by its provider package in the published catalog with an open
 * write reach (the first test below holds it). The first bundled engine granted an open reach stood here before LibreDB,
 * the last bundled engine, moved into its provider package (#3182).
 */
const OPEN_STAND_IN: string = "libredb";

/** The published catalog with `OPEN_STAND_IN` granted a guarded write reach. */
const GUARDED = withGrants(defaultClientCatalog(), OPEN_STAND_IN, { writeReach: "guarded" });

/**
 * The published catalog with `OPEN_STAND_IN` granted no write path: Kubernetes' move took the last bundled engine
 * granted none, so the fixed label is held on a grant written here.
 */
const NO_WRITE_PATH = withGrants(defaultClientCatalog(), OPEN_STAND_IN, { writeReach: "none" });

/** A seed copy of a connection of type `type`. */
function seed(type: string): DatabaseConnection {
  return {
    id: `seed:prod-${type}`,
    seedId: `prod-${type}`,
    name: `Prod ${type}`,
    type,
    host: "seed.internal",
    createdAt: new Date(0),
  };
}

/** Picks `type` in the dialog by the display name its published catalog entry states. */
function choose(type: string): void {
  const engine = defaultClientCatalog().engines.find(({ id }) => id === type);
  if (engine === undefined) throw new Error(`the published catalog serves no ${type}`);
  const [button] = screen.getAllByRole("button", { name: engine.client.displayName });
  if (button === undefined) throw new Error(`the dialog offers no ${engine.client.displayName}`);
  fireEvent.click(button);
}

function hint(): string | null {
  return document.getElementById("readOnly-hint")?.textContent ?? null;
}

test("the package exports the app's dialog inside the library's catalog, so both surfaces draw the control below", () => {
  const props = { isOpen: true, onClose: () => {}, onConnect: () => {} };
  const element = PackagedConnectionModal(props);
  expect(element.type).toBe(EngineCatalogValue);
  expect(element.props.catalog).toBe(LIBRARY_CATALOG);
  expect(element.props.children.type).toBe(AppConnectionModal);
  expect(element.props.children.props).toEqual(props);
});

/**
 * The app's dialog, which renders the published catalog: every engine granted an open reach draws neither. The packaged
 * dialog drew the bundled engines of the library's catalog, which a checkout composes with no package engine, so its
 * half left with LibreDB, the last bundled engine, when it moved into its provider package (#3182); the first test of
 * this file holds that it draws the app's dialog (backlog PP398).
 */
describe("the read-only control in the app's dialog", () => {
  // One engine per test: each engine switch re-renders the whole form, about 25 ms here and 200 ms on one busy core,
  // so a loop over a reach's population spent seconds of one test's 5000 ms default on re-renders.
  test("the engines whose reach is open are a population, so the cases below draw some, LibreDB among them", () => {
    expect(byReach("open").length).toBeGreaterThan(0);
    expect(byReach("open")).toContain(OPEN_STAND_IN);
  });

  test.each(byReach("open"))("%s, whose reach is open, draws neither", (type) => {
    render(<AppConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
    choose(type);
    expect({
      type,
      box: document.getElementById("readOnly"),
      label: document.getElementById("readOnly-label"),
    }).toEqual({ type, box: null, label: null });
  });
});

/**
 * PostgreSQL, served by its provider package with an open write reach, in the app's dialog, which renders the published
 * catalog; the packaged dialog draws the library's catalog, which a checkout composes with no package engine.
 */
test("the app's dialog draws neither for postgres, whose package is granted an open reach", () => {
  render(<AppConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
  expect(defaultClientCatalog().engines.find(({ id }) => id === "postgres")?.grants.writeReach).toBe("open");
  fireEvent.click(screen.getByRole("button", { name: "PostgreSQL" }));
  expect({ box: document.getElementById("readOnly"), label: document.getElementById("readOnly-label") }).toEqual({
    box: null,
    label: null,
  });
});

/**
 * A guarded grant on a crafted catalog: Studio grants each engine its write reach, so the toggle's rule is held on a
 * grant written here rather than on a shipped engine that happens to be guarded. Only the app's dialog takes a catalog
 * from its caller; the packaged dialog draws inside the library's fixed catalog, and the first test of this file holds
 * that it draws the app's dialog there.
 */
describe("the read-only control in the app's dialog, on a guarded grant", () => {
  test("an engine granted guarded draws the toggle with the toggle's sentence", () => {
    render(<AppConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog: GUARDED });
    choose(OPEN_STAND_IN);
    const box = screen.getByLabelText("Read-only") as HTMLInputElement;
    expect({ kind: box.type, label: document.getElementById("readOnly-label"), hint: hint() }).toEqual({
      kind: "checkbox",
      label: null,
      hint: TOGGLE_HINT,
    });
  });

  test("a seed copy of a guarded engine loses the toggle", () => {
    render(<AppConnectionModal isOpen onClose={() => {}} onConnect={() => {}} editConnection={seed(OPEN_STAND_IN)} />, {
      catalog: GUARDED,
    });
    expect(document.getElementById("readOnly")).toBeNull();
    expect(document.getElementById("readOnly-label")).toBeNull();
    expect(hint()).toBeNull();
  });
});

/**
 * A none grant on a crafted catalog, in the app's dialog alone for the reason above: the packaged dialog draws the
 * app's dialog, which the first test of this file holds.
 */
describe("the read-only control in the app's dialog, on a grant of no write path", () => {
  test("an engine granted none draws the fixed label and the shared sentence, and no box", () => {
    render(<AppConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog: NO_WRITE_PATH });
    choose(OPEN_STAND_IN);
    expect({
      box: document.getElementById("readOnly") === null,
      label: document.getElementById("readOnly-label")?.textContent,
      hint: hint(),
    }).toEqual({ box: true, label: "Read-only", hint: FIXED_HINT });
    // In the box's place: under the chosen engine, after the no-scan choice.
    const label = document.getElementById("readOnly-label")!;
    for (const earlier of [
      screen.getByTestId("connection-engine-picker"),
      document.getElementById("skipObjectScan")!,
    ]) {
      expect(earlier.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
  });

  test("a seed copy keeps the fixed label where Studio has no write path", () => {
    render(<AppConnectionModal isOpen onClose={() => {}} onConnect={() => {}} editConnection={seed(OPEN_STAND_IN)} />, {
      catalog: NO_WRITE_PATH,
    });
    expect(document.getElementById("readOnly-label")?.textContent).toBe("Read-only");
    expect(hint()).toBe(FIXED_HINT);
  });
});
