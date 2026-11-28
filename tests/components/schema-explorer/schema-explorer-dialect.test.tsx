/**
 * The mobile schema explorer's row menu offers Profile, Generate Code and Generate Count Query as the engine's own dialect
 * row states it, read from the engine's catalog entry (docs/providers/CONTRACT.md, clause M-50).
 *
 * The real `SchemaExplorer` and `TableItem` render a planted package engine inside the catalog that serves it: its
 * dialect is its own, named at run time, so no dialect row of Studio's holds it. Kept apart from SchemaExplorer.test.tsx,
 * which replaces `TableItem` for its whole process. The two Radix menus are drawn inline, as TableItem.test.tsx draws
 * them, so each menu's items are read without opening it.
 */
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupFramerMotionMock } from "../../helpers/mock-monaco";

setupFramerMotionMock();

mock.module("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "dropdown" }, children),
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) =>
    React.createElement("div", { onClick, role: "menuitem" }, children),
  DropdownMenuSeparator: () => React.createElement("hr"),
}));

mock.module("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  ContextMenuTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  ContextMenuContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "context-menu" }, children),
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) =>
    React.createElement("div", { onClick, role: "menuitem" }, children),
  ContextMenuSeparator: () => React.createElement("hr"),
}));

const { cleanup, within } = await import("@testing-library/react");
const { SchemaExplorer } = await import("@/components/schema-explorer/SchemaExplorer");
const { renderWithEngineCatalog: render } = await import("../../helpers/engine-catalog");
const { PLANTED_TREE_MODEL } = await import("../../helpers/package-engine-capabilities");
const { plantedEditorEngine } = await import("../../helpers/planted-editor-engine");
type PlantedDialectOffers = import("../../helpers/planted-editor-engine").PlantedDialectOffers;
type DetailedObject = import("@/lib/db/detailed-object").DetailedObject;

/** One object of the planted model's relation kind. */
const crate: DetailedObject = {
  name: "crate",
  kind: "item",
  path: ["shelf", "crate"],
  columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
  indexes: [],
  foreignKeys: [],
};

/** The items of each of the crate row's two menus, for the planted engine whose own dialect row states `offers`. */
function menusOf(offers: Partial<PlantedDialectOffers>): string[][] {
  const planted = plantedEditorEngine({ offers, model: PLANTED_TREE_MODEL });
  const { getByTestId } = render(
    <SchemaExplorer
      schema={[crate]}
      isLoadingSchema={false}
      databaseType={planted.engine.id}
      metadata={{ capabilities: planted.capabilities }}
      onTableClick={mock(() => {})}
      onGenerateSelect={mock(() => {})}
      onGenerateCount={mock(() => {})}
      onProfileTable={mock(() => {})}
      onGenerateCode={mock(() => {})}
    />,
    { catalog: planted.catalog },
  );
  return ["dropdown", "context-menu"].map((surface) =>
    within(getByTestId(surface))
      .getAllByRole("menuitem")
      .map((item) => item.textContent ?? ""),
  );
}

afterEach(() => cleanup());

describe("the mobile schema explorer reads the engine's catalog entry", () => {
  test("the mobile menu offers what the engine's own dialect row states", () => {
    // The row offers none of the three: the JSON language alone would offer each of them.
    for (const items of menusOf({})) {
      expect(items).not.toContain("Generate Code");
      expect(items).not.toContain("Generate Count Query");
      expect(items.some((item) => item.startsWith("Profile"))).toBe(false);
      expect(items).toContain("Copy Name");
    }
    cleanup();
    for (const items of menusOf({ offersCodeGeneration: true })) {
      expect(items).toContain("Generate Code");
      expect(items).not.toContain("Generate Count Query");
    }
  });
});
