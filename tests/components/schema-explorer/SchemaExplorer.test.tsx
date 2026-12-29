import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import { setupFramerMotionMock } from "../../helpers/mock-monaco";

// Setup framer-motion mock before component imports
setupFramerMotionMock();

// Mock the child TableItem component to simplify testing
mock.module("@/components/schema-explorer/TableItem", () => ({
  TableItem: ({
    table,
    isExpanded,
    onToggle,
    onGenerateCount,
    labels,
  }: {
    table: { name: string; path: readonly string[] };
    isExpanded: boolean;
    onToggle: () => void;
    onGenerateCount?: (path: readonly string[]) => void;
    labels?: { rowNamePlural?: string };
  }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement(
      "div",
      {
        "data-testid": `table-${table.name}`,
        "data-address": table.path.join("."),
        "data-expanded": String(isExpanded),
        "data-row-noun": labels?.rowNamePlural,
        onClick: onToggle,
      },
      table.name,
      onGenerateCount === undefined
        ? null
        : React.createElement("button", { onClick: () => onGenerateCount(table.path) }, "Count"),
    );
  },
}));

import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { render as renderBare, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";

import { SchemaExplorer } from "@/components/schema-explorer/SchemaExplorer";
import { OBJECT_TREE_NOT_OFFERED_TITLE } from "@/components/object-tree/not-offered";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { ProviderLabels } from "@/lib/db/types";
import { mockSchema, emptySchema } from "../../fixtures/schemas";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { TEST_CREATE_TABLE_SPEC } from "../../helpers/mock-provider";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { plantedClientCatalog, publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { refusalOf, shapeOfRefusal } from "../../helpers/outside-the-union";
import { ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { UNTYPED_CAPABILITIES_SENTENCE } from "@/lib/db/type-id-sentences";

// The library's build carries the packages the distribution lists, PostgreSQL's among them, so `LIBRARY_CATALOG` serves
// their engines; the published component is imported after the mock and dynamically, for the reason
// tests/components/studio/embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze(publishedLibraryPackageEngines()),
}));
const { SchemaExplorer: PublishedSchemaExplorer } = await import("@/exports/components");

// =============================================================================
// SchemaExplorer Tests
// =============================================================================

const defaultLabels: ProviderLabels = {
  entityName: "Table",
  entityNamePlural: "Tables",
  rowName: "row",
  rowNamePlural: "rows",
  selectAction: "SELECT * FROM",
  generateAction: "Generate",
  analyzeAction: "Analyze",
  vacuumAction: "Vacuum",
  searchPlaceholder: "Search tables or columns...",
  analyzeGlobalLabel: "Analyze All",
  analyzeGlobalTitle: "Analyze All Tables",
  analyzeGlobalDesc: "Update statistics for all tables",
  vacuumGlobalLabel: "Vacuum All",
  vacuumGlobalTitle: "Vacuum All Tables",
  vacuumGlobalDesc: "Reclaim storage for all tables",
};

// Named separately, and typed, so a test can spread it to vary one field: read back off
// `createDefaultProps` the members arrive optional, because `Partial<Props>` widens them, and
// `metadata.capabilities` is required (#427).
const defaultMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    createTable: TEST_CREATE_TABLE_SPEC,
    supportsInlineRowEdit: true,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    defaultPort: 5432,
    schemaRefreshPattern: "",
  },
  labels: defaultLabels,
};

function createDefaultProps(overrides: Partial<Parameters<typeof SchemaExplorer>[0]> = {}) {
  return {
    schema: mockSchema,
    isLoadingSchema: false,
    onTableClick: mock(() => {}),
    onGenerateSelect: mock(() => {}),
    onCreateTableClick: mock(() => {}),
    isAdmin: false,
    // The engine `defaultMetadata` describes: a SQL engine the bundled catalog serves.
    databaseType: "postgres",
    metadata: defaultMetadata,
    ...overrides,
  };
}

describe("SchemaExplorer", () => {
  test("forwards the count callback with each table's complete address", async () => {
    const onGenerateCount = mock(() => {});
    const { getByTestId } = render(<SchemaExplorer {...createDefaultProps({ onGenerateCount })} />);
    const table = mockSchema[0];
    await userEvent.click(within(getByTestId(`table-${table.name}`)).getByRole("button", { name: "Count" }));
    expect(onGenerateCount).toHaveBeenCalledWith(table.path);
  });
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    // Clear any mocks between tests
  });

  // ── Loading state ─────────────────────────────────────────────────────────

  test("loading state shows spinner", () => {
    const props = createDefaultProps({ isLoadingSchema: true });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByText("Scanning Schema...")).not.toBeNull();
  });

  // ── Empty state ───────────────────────────────────────────────────────────

  test("empty state when schema is empty", () => {
    const props = createDefaultProps({ schema: emptySchema });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByText("No structures found")).not.toBeNull();
  });

  // #654: an empty database is the one case where a table most needs creating, and the populated
  // branch's header does not exist here, so the action lives in this panel under the same gate.
  //
  // All three select the action by its own `title`, the way the populated-branch tests below do,
  // rather than by the panel's copy. A test anchored to "No structures found" or to the button's
  // label keeps passing after somebody rewords the panel and stops saying anything about the button.
  test("empty state offers the create-table action, and clicking it calls the handler", async () => {
    const user = userEvent.setup();
    const onCreateTableClick = mock(() => {});
    const props = createDefaultProps({ schema: emptySchema, onCreateTableClick });
    const { container } = render(<SchemaExplorer {...props} />);

    const createButton = container.querySelector('button[title="Create Table"]');
    expect(createButton).not.toBeNull();

    await user.click(createButton as HTMLElement);
    expect(onCreateTableClick).toHaveBeenCalledTimes(1);
  });

  test("empty state offers no create-table action when the engine declares no createTable", () => {
    const props = createDefaultProps({
      schema: emptySchema,
      metadata: {
        ...defaultMetadata,
        capabilities: { ...defaultMetadata.capabilities, createTable: undefined },
      },
    });
    const { container } = render(<SchemaExplorer {...props} />);

    expect(container.querySelector('button[title="Create Table"]')).toBeNull();
  });

  // The action reuses the populated header's `title` shape so an engine that renames the entity keeps
  // its own word here too. The default fixture calls it "Table", which is also the hardcoded
  // fallback, so only a renamed entity can tell a working pass-through from a constant.
  test("empty state names the engine's own entity in the create-table action", () => {
    const props = createDefaultProps({
      schema: emptySchema,
      metadata: {
        ...defaultMetadata,
        labels: { ...defaultLabels, entityName: "Collection" },
      },
    });
    const { container } = render(<SchemaExplorer {...props} />);

    const createButton = container.querySelector('button[title="Create Collection"]');
    expect(createButton).not.toBeNull();
    expect(createButton?.textContent).toContain("Create Collection");
  });

  test("empty state offers no create-table action before the capabilities load (#1435)", () => {
    const props = createDefaultProps({ schema: emptySchema, metadata: null });
    const { container } = render(<SchemaExplorer {...props} />);

    expect(container.textContent).toContain("No structures found");
    expect(container.querySelector('button[title="Create Table"]')).toBeNull();
  });

  // A read that FAILED says nothing about whether the engine takes DDL, so the error branch offers
  // no action at all - deliberately, and not as a side effect of the empty branch owning the button.
  test("a failed read offers no create-table action", () => {
    const props = createDefaultProps({ schema: emptySchema, schemaError: "'(' expected" });
    const { container } = render(<SchemaExplorer {...props} />);

    expect(container.querySelector('button[title="Create Table"]')).toBeNull();
  });

  // D31: an empty tree after a FAILED read must not read as "this database has
  // nothing in it". The engine's own message is what tells the two apart.
  test("a failed read states the engine's error instead of claiming nothing was found", () => {
    const props = createDefaultProps({ schema: emptySchema, schemaError: "'(' expected" });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByText("No structures found")).toBeNull();
    expect(view.queryByTestId("schema-read-failed")).not.toBeNull();
    expect(view.queryByText("'(' expected")).not.toBeNull();
  });

  // An engine whose session offers no object tree has no list to read: the panel says so, whatever the read state, since
  // the connection manager issues no read for it and a stale flag cannot override the fact.
  test("a connection whose session offers no object tree says it lists no objects, never that none were found", () => {
    const metadata: ProviderMetadata = {
      ...defaultMetadata,
      capabilities: { ...defaultMetadata.capabilities, supportsObjectTree: false },
    };
    const states = [
      { isLoadingSchema: false, schemaError: null },
      { isLoadingSchema: true, schemaError: null },
      { isLoadingSchema: false, schemaError: "'(' expected" },
    ];
    for (const state of states) {
      const props = createDefaultProps({ schema: emptySchema, metadata, ...state });
      const { container, unmount } = render(<SchemaExplorer {...props} />);
      const view = within(container);

      expect([
        state,
        view.queryByTestId("tree-not-offered")?.textContent?.includes(OBJECT_TREE_NOT_OFFERED_TITLE),
      ]).toEqual([state, true]);
      expect(view.queryByText("No structures found")).toBeNull();
      expect(view.queryByTestId("schema-read-failed")).toBeNull();
      expect(container.querySelector('button[title="Create Table"]')).toBeNull();
      unmount();
    }
  });

  test("a schema that loaded is rendered even when a previous read had failed", () => {
    const props = createDefaultProps({ schemaError: "'(' expected" });
    const { container } = render(<SchemaExplorer {...props} />);

    expect(container.querySelector('[data-testid="schema-read-failed"]')).toBeNull();
    expect(within(container).queryByPlaceholderText("Search tables or columns...")).not.toBeNull();
  });

  // ── Renders table items ───────────────────────────────────────────────────

  test("renders table items from schema", () => {
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);

    expect(container.querySelector('[data-testid="table-users"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-orders"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-products"]')).not.toBeNull();
  });

  // ── Search filters ────────────────────────────────────────────────────────

  test("search filters tables by name", async () => {
    const user = userEvent.setup();
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    const searchInput = view.getByPlaceholderText("Search tables or columns...");
    await user.type(searchInput, "users");

    // Only users table should remain
    expect(container.querySelector('[data-testid="table-users"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-orders"]')).toBeNull();
    expect(container.querySelector('[data-testid="table-products"]')).toBeNull();
  });

  // ── Expand / collapse toggle ──────────────────────────────────────────────

  test("clicking a table expands it and clicking again collapses it", async () => {
    const user = userEvent.setup();
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const usersItem = () => container.querySelector('[data-testid="table-users"]') as HTMLElement;
    const ordersItem = () => container.querySelector('[data-testid="table-orders"]') as HTMLElement;

    expect(usersItem().getAttribute("data-expanded")).toBe("false");

    await user.click(usersItem());
    expect(usersItem().getAttribute("data-expanded")).toBe("true");
    // Only the toggled table expands
    expect(ordersItem().getAttribute("data-expanded")).toBe("false");

    await user.click(usersItem());
    expect(usersItem().getAttribute("data-expanded")).toBe("false");
  });

  test("expanding one of two objects that share a label leaves the other collapsed", async () => {
    // The live SQL Server holds both. Keyed on the label, one click expanded both rows and
    // the list itself carried one React key for two objects (#789, Task 36).
    const user = userEvent.setup();
    const namesakes: DetailedObject[] = [
      { name: "customers", kind: "table", path: ["libredb_objects", "app", "customers"], columns: [], indexes: [] },
      { name: "customers", kind: "table", path: ["shop", "dbo", "customers"], columns: [], indexes: [] },
    ];
    const props = createDefaultProps({ schema: namesakes });
    // React's duplicate-key warning is the only place a list key is OBSERVABLE, and the key
    // is exactly what this defect was: two objects, one label, one key. Without it the row
    // identity assertions below pass while React is reconciling two rows as one.
    const originalError = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    };
    const { container } = render(<SchemaExplorer {...props} />);
    console.error = originalError;
    expect(errors.filter((message) => message.includes("same key"))).toEqual([]);
    const rows = () => Array.from(container.querySelectorAll<HTMLElement>("[data-address]"));

    expect(rows().map((row) => row.dataset.address)).toEqual(["libredb_objects.app.customers", "shop.dbo.customers"]);

    await user.click(rows()[1]);
    expect(rows().map((row) => row.dataset.expanded)).toEqual(["false", "true"]);
  });

  // ── Table count badge ─────────────────────────────────────────────────────

  test("shows table count badge", () => {
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByText("3")).not.toBeNull();
  });

  // ── Create table button ───────────────────────────────────────────────────

  test("create table button visible when the engine declares a createTable", () => {
    const onCreateTableClick = mock(() => {});
    const props = createDefaultProps({ onCreateTableClick });
    const { container } = render(<SchemaExplorer {...props} />);

    const createButton = container.querySelector('button[title="Create Table"]');
    expect(createButton).not.toBeNull();
  });

  // ── Create table button click ───────────────────────────────────────────

  test("create table button calls onCreateTableClick when clicked", async () => {
    const user = userEvent.setup();
    const onCreateTableClick = mock(() => {});
    const props = createDefaultProps({ onCreateTableClick });
    const { container } = render(<SchemaExplorer {...props} />);

    const createButton = container.querySelector('button[title="Create Table"]') as HTMLElement;
    await user.click(createButton);
    expect(onCreateTableClick).toHaveBeenCalledTimes(1);
  });

  // ── Create table button hidden ──────────────────────────────────────────

  test("create table button hidden when the engine declares no createTable", () => {
    const props = createDefaultProps({
      metadata: {
        capabilities: {
          queryLanguage: "sql" as const,
          supportsExplain: true,
          supportsExternalQueryLimiting: true,
          supportsInlineRowEdit: true,
          supportsMaintenance: false,
          maintenanceOperations: [],
          supportsConnectionString: false,
          defaultPort: 5432,
          schemaRefreshPattern: "",
        },
        labels: {
          entityName: "Table",
          entityNamePlural: "Tables",
          rowName: "row",
          rowNamePlural: "rows",
          selectAction: "SELECT * FROM",
          generateAction: "Generate",
          analyzeAction: "Analyze",
          vacuumAction: "Vacuum",
          searchPlaceholder: "Search tables or columns...",
          analyzeGlobalLabel: "Analyze All",
          analyzeGlobalTitle: "Analyze All Tables",
          analyzeGlobalDesc: "Update statistics for all tables",
          vacuumGlobalLabel: "Vacuum All",
          vacuumGlobalTitle: "Vacuum All Tables",
          vacuumGlobalDesc: "Reclaim storage for all tables",
        },
      },
    });
    const { container } = render(<SchemaExplorer {...props} />);

    const createButton = container.querySelector('button[title="Create Table"]');
    expect(createButton).toBeNull();
  });

  // ── Search filters by column name ───────────────────────────────────────

  test("search filters tables by column name match", async () => {
    const user = userEvent.setup();
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    // 'email' is a column in users table
    const searchInput = view.getByPlaceholderText("Search tables or columns...");
    await user.type(searchInput, "email");

    // users table has 'email' column, so it should match
    expect(container.querySelector('[data-testid="table-users"]')).not.toBeNull();
    // orders and products don't have an 'email' column
    expect(container.querySelector('[data-testid="table-orders"]')).toBeNull();
    expect(container.querySelector('[data-testid="table-products"]')).toBeNull();
  });

  // ── Search no results ───────────────────────────────────────────────────

  test("search with no matching results shows empty list", async () => {
    const user = userEvent.setup();
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    const searchInput = view.getByPlaceholderText("Search tables or columns...");
    await user.type(searchInput, "nonexistent_xyz");

    expect(container.querySelector('[data-testid="table-users"]')).toBeNull();
    expect(container.querySelector('[data-testid="table-orders"]')).toBeNull();
    expect(container.querySelector('[data-testid="table-products"]')).toBeNull();
  });

  // ── Search clear button ─────────────────────────────────────────────────

  test("clear button appears when search has text and clears on click", async () => {
    const user = userEvent.setup();
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    const searchInput = view.getByPlaceholderText("Search tables or columns...");
    await user.type(searchInput, "users");

    // Only users table visible after typing
    expect(container.querySelector('[data-testid="table-orders"]')).toBeNull();

    // The clear button is a <button> with a Hash icon (rotate-45)
    const clearButton = container.querySelector("button.absolute.right-2") as HTMLElement;
    expect(clearButton).not.toBeNull();
    await user.click(clearButton);

    // All tables should reappear
    expect(container.querySelector('[data-testid="table-users"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-orders"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-products"]')).not.toBeNull();
  });

  test("clear button not shown when search is empty", () => {
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);

    const clearButton = container.querySelector("button.absolute.right-2");
    expect(clearButton).toBeNull();
  });

  // ── Admin maintenance button ────────────────────────────────────────────

  test("maintenance settings button visible for admin", () => {
    const props = createDefaultProps({ isAdmin: true });
    const { container } = render(<SchemaExplorer {...props} />);

    const maintenanceButton = container.querySelector('button[title="Database Maintenance"]');
    expect(maintenanceButton).not.toBeNull();
  });

  test("maintenance settings button hidden for non-admin", () => {
    const props = createDefaultProps({ isAdmin: false });
    const { container } = render(<SchemaExplorer {...props} />);

    const maintenanceButton = container.querySelector('button[title="Database Maintenance"]');
    expect(maintenanceButton).toBeNull();
  });

  test('maintenance button calls onOpenMaintenance with "global"', async () => {
    const user = userEvent.setup();
    const onOpenMaintenance = mock(() => {});
    const props = createDefaultProps({ isAdmin: true, onOpenMaintenance });
    const { container } = render(<SchemaExplorer {...props} />);

    const maintenanceButton = container.querySelector('button[title="Database Maintenance"]') as HTMLElement;
    await user.click(maintenanceButton);
    expect(onOpenMaintenance).toHaveBeenCalledTimes(1);
    expect((onOpenMaintenance.mock.calls as unknown[][])[0][0]).toBe("global");
  });

  // ── Custom labels ───────────────────────────────────────────────────────

  test("hands each object the provider's labels, whose noun titles its count", () => {
    const metadata = { ...defaultMetadata, labels: { ...defaultLabels, rowNamePlural: "Messages" } };
    const { queryByTestId } = render(<SchemaExplorer {...createDefaultProps({ metadata })} />);
    expect(queryByTestId("table-users")?.getAttribute("data-row-noun")).toBe("Messages");
  });

  test("uses custom search placeholder from labels", () => {
    const props = createDefaultProps({
      metadata: {
        capabilities: {
          queryLanguage: "json" as const,
          supportsExplain: false,
          supportsExternalQueryLimiting: false,
          supportsInlineRowEdit: false,
          supportsMaintenance: false,
          maintenanceOperations: [],
          supportsConnectionString: true,
          defaultPort: 27017,
          schemaRefreshPattern: "",
        },
        labels: {
          entityName: "Collection",
          entityNamePlural: "Collections",
          rowName: "document",
          rowNamePlural: "documents",
          selectAction: "db.find()",
          generateAction: "Build Aggregation",
          analyzeAction: "Run Stats",
          vacuumAction: "Compact",
          searchPlaceholder: "Search collections...",
          analyzeGlobalLabel: "Analyze All",
          analyzeGlobalTitle: "Analyze",
          analyzeGlobalDesc: "Run stats",
          vacuumGlobalLabel: "Compact All",
          vacuumGlobalTitle: "Compact",
          vacuumGlobalDesc: "Compact all",
        },
      },
    });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.getByPlaceholderText("Search collections...")).not.toBeNull();
  });

  test("uses custom entity name in create button title", () => {
    const props = createDefaultProps({
      metadata: {
        capabilities: {
          queryLanguage: "json" as const,
          supportsExplain: false,
          supportsExternalQueryLimiting: false,
          createTable: TEST_CREATE_TABLE_SPEC,
          supportsInlineRowEdit: false,
          supportsMaintenance: false,
          maintenanceOperations: [],
          supportsConnectionString: true,
          defaultPort: 27017,
          schemaRefreshPattern: "",
        },
        labels: {
          entityName: "Collection",
          entityNamePlural: "Collections",
          rowName: "document",
          rowNamePlural: "documents",
          selectAction: "db.find()",
          generateAction: "Build Aggregation",
          analyzeAction: "Run Stats",
          vacuumAction: "Compact",
          searchPlaceholder: "Search collections...",
          analyzeGlobalLabel: "Analyze All",
          analyzeGlobalTitle: "Analyze",
          analyzeGlobalDesc: "Run stats",
          vacuumGlobalLabel: "Compact All",
          vacuumGlobalTitle: "Compact",
          vacuumGlobalDesc: "Compact all",
        },
      },
    });
    const { container } = render(<SchemaExplorer {...props} />);

    const createButton = container.querySelector('button[title="Create Collection"]');
    expect(createButton).not.toBeNull();
  });

  // ── Null metadata handling ──────────────────────────────────────────────

  test("renders with null metadata using default labels", () => {
    const props = createDefaultProps({ metadata: null });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    // Default search placeholder
    expect(view.getByPlaceholderText("Search tables or columns...")).not.toBeNull();
    // No create action before the capabilities load: the Create Table form quotes every name in
    // the connection's own dialect and refuses to open without them (#1435).
    expect(container.querySelector('button[title="Create Table"]')).toBeNull();
    // Tables should still render
    expect(container.querySelector('[data-testid="table-users"]')).not.toBeNull();
  });

  test("renders with undefined metadata using default labels", () => {
    const props = createDefaultProps({ metadata: undefined });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.getByPlaceholderText("Search tables or columns...")).not.toBeNull();
  });

  // ── Loading state content ───────────────────────────────────────────────

  test("loading state does not render tables or search", () => {
    const props = createDefaultProps({ isLoadingSchema: true });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByPlaceholderText("Search tables or columns...")).toBeNull();
    expect(container.querySelector('[data-testid="table-users"]')).toBeNull();
  });

  // ── Empty state content ─────────────────────────────────────────────────

  test("empty state shows descriptive message", () => {
    const props = createDefaultProps({ schema: emptySchema });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByText(/couldn.*find any tables/i)).not.toBeNull();
  });

  test("empty state does not render search input", () => {
    const props = createDefaultProps({ schema: emptySchema });
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByPlaceholderText("Search tables or columns...")).toBeNull();
  });

  // ── Explorer header ─────────────────────────────────────────────────────

  test("renders Explorer header label", () => {
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    expect(view.queryByText("Explorer")).not.toBeNull();
  });

  // ── Case-insensitive search ─────────────────────────────────────────────

  test("search is case-insensitive", async () => {
    const user = userEvent.setup();
    const props = createDefaultProps();
    const { container } = render(<SchemaExplorer {...props} />);
    const view = within(container);

    const searchInput = view.getByPlaceholderText("Search tables or columns...");
    await user.type(searchInput, "USERS");

    expect(container.querySelector('[data-testid="table-users"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="table-orders"]')).toBeNull();
  });
});

// SchemaExplorer is published and reads the page's engine catalog for its row menus' dialect row, so a type the
// catalog does not serve, and capabilities with no type, are refused by name as it renders, before any row is drawn,
// and the host's error boundary receives the error.
describe("SchemaExplorer and the engine catalog", () => {
  /** A test's own error boundary, which records what it caught. */
  class RecordingBoundary extends React.Component<
    { children?: React.ReactNode; onCaught: (error: unknown) => void },
    { caught: boolean }
  > {
    state = { caught: false };
    static getDerivedStateFromError() {
      return { caught: true };
    }
    componentDidCatch(error: unknown) {
      this.props.onCaught(error);
    }
    render() {
      return this.state.caught ? React.createElement("p", { "data-testid": "boundary-caught" }) : this.props.children;
    }
  }

  let caught: unknown[];
  let consoleError: ReturnType<typeof spyOn>;

  beforeEach(() => {
    caught = [];
    // React reports an error its boundary caught on console.error; the boundary's record is what is asserted.
    consoleError = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    cleanup();
  });

  function explorerUnder(
    props: Partial<Parameters<typeof SchemaExplorer>[0]>,
    Explorer: typeof SchemaExplorer = SchemaExplorer,
  ) {
    return React.createElement(
      RecordingBoundary,
      { onCaught: (error: unknown) => caught.push(error) },
      React.createElement(Explorer, createDefaultProps(props)),
    );
  }

  test("capabilities without a databaseType are refused by name as it renders", () => {
    const { queryByTestId } = render(explorerUnder({ databaseType: undefined }));
    expect(caught).toHaveLength(1);
    expect(caught[0]).toBeInstanceOf(UnknownProviderError);
    expect(shapeOfRefusal(caught[0] as UnknownProviderError)).toEqual({
      reason: "absent",
      typeId: undefined,
      message: UNTYPED_CAPABILITIES_SENTENCE,
    });
    expect(queryByTestId(`table-${mockSchema[0].name}`)).toBeNull();
    cleanup();

    // With neither a type nor capabilities it renders as with no connection open.
    caught = [];
    render(explorerUnder({ databaseType: undefined, metadata: null }));
    expect(caught).toHaveLength(0);
  });

  test("an engine the catalog does not serve is refused by name, and one only refused packages name as unavailable", () => {
    render(explorerUnder({ databaseType: "acmefoo" }));
    expect(caught).toHaveLength(1);
    expect(caught[0]).toBeInstanceOf(UnknownProviderError);
    expect(shapeOfRefusal(caught[0] as UnknownProviderError)).toEqual(refusalOf("acmefoo"));
    cleanup();

    caught = [];
    const planted = plantedClientCatalog([], ["acmegone"]);
    render(explorerUnder({ databaseType: "acmegone" }), { catalog: planted.client });
    expect(caught).toHaveLength(1);
    expect(caught[0]).toBeInstanceOf(ProviderUnavailableError);
    expect((caught[0] as ProviderUnavailableError).typeId).toBe("acmegone");
  });

  test("the published SchemaExplorer renders inside the catalog the library serves", () => {
    // Rendered with no catalog value above it, as a host renders the published component.
    const { getByTestId } = renderBare(explorerUnder({}, PublishedSchemaExplorer as typeof SchemaExplorer));
    expect(caught).toHaveLength(0);
    expect(getByTestId(`table-${mockSchema[0].name}`)).toBeTruthy();
  });
});
