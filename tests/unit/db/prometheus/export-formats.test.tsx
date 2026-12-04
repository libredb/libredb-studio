/**
 * The result export menu's SQL formats on a Prometheus connection: Prometheus's row moved out of the shared test
 * tests/components/studio/bottom-panel-export-formats.test.tsx (the engines R46 C4 probed), its printed title, describe
 * path, inputs and assertions kept, and the file-local `ALL_ITEMS`, `capabilitiesOf` and `exportMenuItems` it reads
 * copied. The rule over every engine, that the menu reads the SQL formats from the active engine's catalog entry, stays
 * in that file on the other engines' rows, a crafted entry and a planted package engine. Prometheus's switch ports or
 * removes tests/unit/db/prometheus/ and names this title in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { cleanup, within } from "@testing-library/react";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";
import userEvent from "@testing-library/user-event";
import { BottomPanel } from "@/components/studio/BottomPanel";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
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
async function exportMenuItems(
  capabilities: ProviderCapabilities | null,
  engine: string | null,
  catalog: ClientCatalog = bundledClientCatalog(),
): Promise<string[]> {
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
  const { getByText } = render(<BottomPanel {...(props as unknown as React.ComponentProps<typeof BottomPanel>)} />, {
    catalog,
  });
  await userEvent.click(getByText("Export"));
  return within(document.body as HTMLElement)
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

const PROBED: readonly (readonly [string, Partial<ProviderCapabilities>])[] = [
  ["prometheus", { queryLanguage: "promql" }],
];

afterEach(() => cleanup());

describe("the result export menu offers the SQL formats where the engine's dialect row says they apply", () => {
  for (const [engine, declared] of PROBED) {
    test(`${engine} keeps both SQL formats in the Export and the Copy items`, async () => {
      expect(await exportMenuItems(capabilitiesOf(declared), engine)).toEqual(ALL_ITEMS);
    });
  }
});
