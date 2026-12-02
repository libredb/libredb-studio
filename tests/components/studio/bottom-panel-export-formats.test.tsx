/**
 * The result export menu's SQL formats, read from the active engine's catalog entry (vector-family spec 3.10, R46 C4,
 * backlog U69; docs/providers/CONTRACT.md, clause M-50).
 *
 * R46 C4 measured the Export menu of seven engines offering SQL INSERT and DDL; each keeps both here, under its own
 * entry. Qdrant's, Milvus's and Oxia's rows decline them, and so does a crafted copy of an entry that offers them and a
 * planted package engine's own dialect row, which no shipped engine states, so the rule is pinned apart from any
 * engine: both the Export and the Copy items must leave them out. Nothing is mocked: each case renders the panel
 * inside the catalog it names.
 */
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { cleanup, within } from "@testing-library/react";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import userEvent from "@testing-library/user-event";
import { BottomPanel } from "@/components/studio/BottomPanel";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { craftedCatalog, engineIn, plantedEditorEngine } from "../../helpers/planted-editor-engine";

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

/**
 * The seven engines R46 C4 probed, each by the language and dialect its provider declares, and InfluxDB
 * (InfluxQL), whose language is neither SQL nor JSON and declares no dialect (InfluxDB spec A.11).
 */
const PROBED: readonly (readonly [string, Partial<ProviderCapabilities>])[] = [
  ["postgres", { queryLanguage: "sql" }],
  ["mongodb", { queryLanguage: "json" }],
  ["redis", { queryLanguage: "json", queryDialect: "redis" }],
  ["libredb", { queryLanguage: "json", queryDialect: "libredb" }],
  ["etcd", { queryLanguage: "json", queryDialect: "etcd" }],
  ["prometheus", { queryLanguage: "promql" }],
  ["influxdb", { queryLanguage: "influxql" }],
];

afterEach(() => cleanup());

describe("the result export menu offers the SQL formats where the engine's dialect row says they apply", () => {
  for (const [engine, declared] of PROBED) {
    test(`${engine} keeps both SQL formats in the Export and the Copy items`, async () => {
      expect(await exportMenuItems(capabilitiesOf(declared), engine)).toEqual(ALL_ITEMS);
    });
  }

  test("with no active connection both are kept, as the menu always did", async () => {
    expect(await exportMenuItems(null, null)).toEqual(ALL_ITEMS);
  });

  test("milvus, whose record declines them, loses both from the Export and the Copy items (vector-family spec 5.7)", async () => {
    expect(await exportMenuItems(capabilitiesOf({ queryDialect: "milvus" }), "milvus")).toEqual(WITHOUT_SQL);
  });

  test("qdrant, whose record declines them, loses both from the Export and the Copy items (vector-family spec 3.10)", async () => {
    expect(await exportMenuItems(capabilitiesOf({ queryDialect: "qdrant" }), "qdrant")).toEqual(WITHOUT_SQL);
  });

  test("oxia, whose record declines them, loses both from the Export and the Copy items (SB2-4.4)", async () => {
    expect(await exportMenuItems(capabilitiesOf({ queryDialect: "oxia" }), "oxia")).toEqual(WITHOUT_SQL);
  });

  test("an engine whose row declines them loses both before its capabilities arrive", async () => {
    const declining = plantedEditorEngine();
    expect(declining.engine.client.editor.dialect?.offersSqlExport).toBe(false);
    expect(await exportMenuItems(null, declining.engine.id, declining.catalog)).toEqual(WITHOUT_SQL);
  });

  test("the SQL formats follow the active engine's catalog entry", async () => {
    // Two bundled engines found by what their entries state, each entry crafted to say the opposite: the menu answers
    // the copy, whatever the capabilities say.
    const bundled = bundledClientCatalog();
    const offering = bundled.engines.find(({ client }) => client.editor.dialect?.offersSqlExport === true);
    const declining = bundled.engines.find(({ client }) => client.editor.dialect?.offersSqlExport === false);
    if (offering === undefined || declining === undefined) throw new Error("the bundled dialect rows do not differ");
    const crafted = craftedCatalog(bundled, (copy) => {
      const offered = engineIn(copy, offering.id).client.editor.dialect;
      const declined = engineIn(copy, declining.id).client.editor.dialect;
      if (offered === null || declined === null) throw new Error("the crafted copy lost a dialect row");
      offered.offersSqlExport = false;
      declined.offersSqlExport = true;
    });
    const json = capabilitiesOf({});
    expect(await exportMenuItems(json, offering.id, crafted)).toEqual(WITHOUT_SQL);
    cleanup();
    expect(await exportMenuItems(json, declining.id, crafted)).toEqual(ALL_ITEMS);
  });

  test("a package engine's SQL export formats follow its own dialect row", async () => {
    const declining = plantedEditorEngine();
    expect(declining.engine.client.editor.dialect?.offersSqlExport).toBe(false);
    expect(await exportMenuItems(declining.capabilities, declining.engine.id, declining.catalog)).toEqual(WITHOUT_SQL);
    cleanup();
    const offering = plantedEditorEngine({ offers: { offersSqlExport: true } });
    expect(await exportMenuItems(offering.capabilities, offering.engine.id, offering.catalog)).toEqual(ALL_ITEMS);
  });
});
