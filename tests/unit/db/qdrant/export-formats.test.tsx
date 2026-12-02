/**
 * The result export menu of a Qdrant connection: Qdrant's case moved out of the shared test
 * tests/components/studio/bottom-panel-export-formats.test.tsx, with its title, describe path, inputs and assertions
 * kept, and `exportMenuItems`, `capabilitiesOf`, `ALL_ITEMS` and `WITHOUT_SQL` copied (the planted and crafted catalog
 * argument left out, since this case renders the bundled catalog). The rule over every engine, that a row declining the
 * SQL formats loses both, stays in that file on its planted-engine and crafted-entry cases. Nothing is mocked. Qdrant's
 * switch removes tests/unit/db/qdrant/ whole and names this title in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { cleanup, within } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";
import userEvent from "@testing-library/user-event";
import { BottomPanel } from "@/components/studio/BottomPanel";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";

const ALL_ITEMS = [
  "Export as CSV",
  "Export as CSV (semicolon)",
  "Export as CSV (tab)",
  "Export as JSON",
  "Export as Markdown",
  "Export as HTML",
  "Export as SQL INSERT",
  "Export as DDL (CREATE TABLE)",
  "Copy as CSV",
  "Copy as CSV (semicolon)",
  "Copy as CSV (tab)",
  "Copy as JSON",
  "Copy as Markdown",
  "Copy as HTML",
  "Copy as SQL INSERT",
  "Copy as DDL (CREATE TABLE)",
];
const WITHOUT_SQL = ALL_ITEMS.filter((item) => !item.includes("SQL INSERT") && !item.includes("DDL"));

function capabilitiesOf(overrides: Partial<ProviderCapabilities>): ProviderCapabilities {
  return {
    queryLanguage: "json",
    supportsExplain: false,
    supportsExternalQueryLimiting: false,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

/** Opens the Export menu over a one-row result and lists its items, Export and Copy alike. */
async function exportMenuItems(capabilities: ProviderCapabilities | null, engine: string | null): Promise<string[]> {
  const activeConnection: DatabaseConnection | null =
    engine === null
      ? null
      : { id: "c1", name: "Export", type: engine as DatabaseConnection["type"], createdAt: new Date("2026-01-01") };
  const props = {
    mode: "results",
    onSetMode: mock(() => {}),
    result: { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 },
    explainPlan: undefined,
    explainQuery: "SELECT 1",
    resultQuery: undefined,
    runError: undefined,
    schema: [],
    schemaContext: "[]",
    activeConnection,
    metadata: capabilities === null ? null : { capabilities },
    historyKey: 0,
    savedKey: 0,
    maskingEnabled: false,
    onToggleMasking: undefined,
    userRole: "user",
    maskingConfig: {
      enabled: false,
      patterns: [],
      roleSettings: {
        admin: { canToggle: true, canReveal: true },
        user: { canToggle: false, canReveal: false },
      },
    },
    editingEnabled: false,
    pendingChanges: [],
    onCellChange: mock(() => {}),
    onApplyChanges: mock(() => {}),
    onDiscardChanges: mock(() => {}),
    onLoadQuery: mock(() => {}),
    onLoadMore: undefined,
    isLoadingMore: false,
    onExportResults: mock(() => {}),
    onCopyResults: mock(() => {}),
  };
  const { getByText } = render(<BottomPanel {...(props as unknown as React.ComponentProps<typeof BottomPanel>)} />);
  await userEvent.click(getByText("Export"));
  return within(document.body as HTMLElement)
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

afterEach(() => cleanup());

describe("the result export menu offers the SQL formats where the engine's dialect row says they apply", () => {
  test("qdrant, whose record declines them, loses both from the Export and the Copy items (vector-family spec 3.10)", async () => {
    expect(await exportMenuItems(capabilitiesOf({ queryDialect: "qdrant" }), "qdrant")).toEqual(WITHOUT_SQL);
  });
});
