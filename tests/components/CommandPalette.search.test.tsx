import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { CommandPalette } from "@/components/CommandPalette";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../helpers/engine-not-in-use";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

/**
 * The palette's search over the rows it marks, with the real cmdk, which matches a row by its text unless the row states
 * another: the sentence a marked row holds for a screen reader is in no list a person sees, so it finds nothing.
 */

// cmdk measures its list and scrolls to the selected row; happy-dom implements neither.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test("a search finds a marked row by its name and its word, and not by the sentence only a screen reader hears", () => {
  const record = { createdAt: new Date(0), type: IDLE.id };
  localStorage.setItem(
    "libredb_saved_queries",
    JSON.stringify([
      {
        id: "q",
        name: "Topics",
        query: "FIND topics",
        connectionType: IDLE.id,
        createdAt: "2026-11-21T10:00:00.000Z",
        updatedAt: "2026-11-21T10:00:00.000Z",
      },
    ]),
  );
  const noop = () => {};
  render(
    <CommandPalette
      connections={[{ ...record, id: "i", name: "Events" } as unknown as DatabaseConnection]}
      activeConnection={null}
      schema={[]}
      onSelectConnection={noop}
      onTableClick={noop}
      onExecuteQuery={noop}
      onLoadSavedQuery={noop}
      onLoadHistoryQuery={noop}
      onNavigateHealth={noop}
      onNavigateMonitoring={noop}
      onShowDiagram={noop}
      onFormatQuery={noop}
      onSaveQuery={noop}
      onShowShortcuts={noop}
      onLogout={noop}
    />,
    { catalog: withNotInUse(plantedClientCatalog(["acmeview"]).client) },
  );
  fireEvent.keyDown(document, { key: "k", code: "KeyK", metaKey: true });
  const found = (text: string) => {
    fireEvent.change(screen.getByRole("combobox"), { target: { value: text } });
    return screen.queryAllByRole("option").map((row) => row.textContent);
  };

  const marker = `Not in use: ${IDLE_SENTENCE}`;
  expect(found("events")).toEqual([`Events${marker}`]);
  expect(found("topics")).toEqual([`Topics${marker}`]);
  expect(found("not in use")).toEqual([`Events${marker}`, `Topics${marker}`]);
  expect(found("administrator")).toEqual([]);
});
