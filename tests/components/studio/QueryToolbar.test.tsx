import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { describe, test, expect, mock, afterEach } from "bun:test";
import { render, fireEvent, cleanup } from "@testing-library/react";
import React from "react";

import {
  CANCEL_UNAVAILABLE_REASON,
  QueryToolbar,
  STOP_WAITING_HINT,
  cancelControlMode,
} from "@/components/studio/QueryToolbar";
import { mockPostgresConnection } from "../../fixtures/connections";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { ProviderLabels } from "@/lib/db/types";
import { sessionCalls } from "@libredb/provider-sdk/calls";
import { sessionRunControls } from "@/lib/db/client-capabilities";
import { servedPackage } from "@/lib/db/server-catalog";
import {
  PLANTED_CAPABILITY_ENGINES,
  packageEngineCapabilities,
  plantedCapabilitiesCatalog,
  plantedRecord,
} from "../../helpers/package-engine-capabilities";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

// =============================================================================
// QueryToolbar Tests
// =============================================================================

// Named separately so a variant can spread it: `ProviderMetadata.labels` is
// optional (a host of the embedded shell may declare capabilities only), and
// spreading an optional field yields optional members (#427).
const sqlLabels: ProviderLabels = {
  entityName: "table",
  entityNamePlural: "tables",
  rowName: "row",
  rowNamePlural: "rows",
  selectAction: "SELECT * FROM",
  generateAction: "Generate",
  analyzeAction: "Analyze",
  vacuumAction: "Vacuum",
  searchPlaceholder: "Search tables...",
  analyzeGlobalLabel: "Analyze All",
  analyzeGlobalTitle: "Analyze All Tables",
  analyzeGlobalDesc: "Update statistics for all tables",
  vacuumGlobalLabel: "Vacuum All",
  vacuumGlobalTitle: "Vacuum All Tables",
  vacuumGlobalDesc: "Reclaim storage for all tables",
};

const sqlMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    defaultPort: 5432,
    schemaRefreshPattern: "",
  },
  labels: sqlLabels,
};

function createDefaultProps(overrides: Record<string, unknown> = {}) {
  return {
    activeConnection: mockPostgresConnection,
    metadata: sqlMetadata,
    isExecuting: false,
    playgroundMode: false,
    transactionActive: false,
    editingEnabled: false,
    onSaveQuery: mock(() => {}),
    onExecuteQuery: mock(() => {}),
    onCancelQuery: mock(() => {}),
    onBeginTransaction: mock(() => {}),
    onCommitTransaction: mock(() => {}),
    onRollbackTransaction: mock(() => {}),
    onTogglePlayground: mock(() => {}),
    onToggleEditing: mock(() => {}),
    onImport: mock(() => {}),
    ...overrides,
  };
}

describe("QueryToolbar", () => {
  afterEach(() => {
    cleanup();
  });

  test("Run button shown when not executing", () => {
    const props = createDefaultProps({ isExecuting: false });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("RUN")).not.toBeNull();
    expect(queryByText("CANCEL")).toBeNull();
  });

  test("Cancel button shown when executing", () => {
    const props = createDefaultProps({ isExecuting: true });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("CANCEL")).not.toBeNull();
    expect(queryByText("RUN")).toBeNull();
  });

  // A provider with no `cancelQuery` refuses every cancel, so the button must not offer
  // one (#1364). Absent means "not said", which an embedded host's own capabilities can be.
  // SQLite: the provider cannot cancel AND the statement holds the server's thread, so even
  // "Stop waiting" would get nothing answered sooner (#1364).
  test("Cancel is disabled with the reason where the engine blocks the server", () => {
    const onCancelQuery = mock(() => {});
    const metadata = {
      ...sqlMetadata,
      capabilities: { ...sqlMetadata.capabilities, supportsQueryCancel: false, blocksServerWhileRunning: true },
    };
    const { getByText } = render(
      <QueryToolbar {...createDefaultProps({ isExecuting: true, metadata, onCancelQuery })} />,
    );

    const button = getByText("CANCEL").closest("button")!;
    expect(button.disabled).toBe(true);
    // On the wrapper: a disabled button takes no pointer events, so its own title never shows.
    expect(button.parentElement?.getAttribute("title")).toBe(CANCEL_UNAVAILABLE_REASON);
    fireEvent.click(button);
    expect(onCancelQuery).not.toHaveBeenCalled();
  });

  // A provider without cancel: the control still ends the editor's wait, and says so.
  test("reads STOP WAITING where the provider cannot cancel, and still calls the handler", () => {
    const onCancelQuery = mock(() => {});
    const metadata = { ...sqlMetadata, capabilities: { ...sqlMetadata.capabilities, supportsQueryCancel: false } };
    const { getByText, queryByText } = render(
      <QueryToolbar {...createDefaultProps({ isExecuting: true, metadata, onCancelQuery })} />,
    );

    expect(queryByText("CANCEL")).toBeNull();
    const button = getByText("STOP WAITING").closest("button")!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("title")).toBe(STOP_WAITING_HINT);
    fireEvent.click(button);
    expect(onCancelQuery).toHaveBeenCalledTimes(1);
  });

  test("Cancel stays CANCEL where the provider can cancel or does not say", () => {
    for (const supportsQueryCancel of [true, undefined]) {
      const metadata = { ...sqlMetadata, capabilities: { ...sqlMetadata.capabilities, supportsQueryCancel } };
      const { getByText, unmount } = render(<QueryToolbar {...createDefaultProps({ isExecuting: true, metadata })} />);
      const button = getByText("CANCEL").closest("button")!;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("title")).toBeNull();
      expect(button.parentElement?.getAttribute("title") ?? null).toBeNull();
      unmount();
    }
  });

  test("a provider package's engine's composed capabilities render the toolbar with a Stop waiting control while it runs", () => {
    const onCancelQuery = mock(() => {});
    const metadata: ProviderMetadata = { capabilities: packageEngineCapabilities() };
    const idle = render(<QueryToolbar {...createDefaultProps({ metadata })} />);
    expect(idle.queryByText("RUN")).not.toBeNull();
    idle.unmount();

    const { getByText, queryByText } = render(
      <QueryToolbar {...createDefaultProps({ isExecuting: true, metadata, onCancelQuery })} />,
    );
    // The answer offers no cancel and claims no blocking, so the control ends the editor's wait.
    expect(cancelControlMode(metadata)).toBe("stop-waiting");
    expect(queryByText("CANCEL")).toBeNull();
    const button = getByText("STOP WAITING").closest("button")!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("title")).toBe(STOP_WAITING_HINT);
    fireEvent.click(button);
    expect(onCancelQuery).toHaveBeenCalledTimes(1);
  });

  test("a provider package's engine whose session offers console.cancel keeps the Cancel control while it runs", () => {
    const onCancelQuery = mock(() => {});
    const metadata: ProviderMetadata = { capabilities: packageEngineCapabilities(PLANTED_CAPABILITY_ENGINES.cancel) };
    const { getByText, queryByText } = render(
      <QueryToolbar {...createDefaultProps({ isExecuting: true, metadata, onCancelQuery })} />,
    );
    // The session's declared cancel is the offer the cancel route checks, so the control asks the server to cancel.
    expect(cancelControlMode(metadata)).toBe("cancel");
    expect(queryByText("STOP WAITING")).toBeNull();
    const button = getByText("CANCEL").closest("button")!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("title")).toBeNull();
    fireEvent.click(button);
    expect(onCancelQuery).toHaveBeenCalledTimes(1);
  });

  test("a package engine's control is unavailable where its session blocks, stops waiting where it only cannot cancel, and cancels otherwise", () => {
    const id = PLANTED_CAPABILITY_ENGINES.cancel;
    const engine = plantedRecord(plantedCapabilitiesCatalog(), id);
    const declared = servedPackage(engine).session.calls;
    const withdrawn = sessionCalls(declared, { calls: { console: { cancel: "not-offered" } } });
    // The capabilities as provider-meta composes them once the session is open: the record's, the session's over them.
    const opened = (session: Parameters<typeof sessionRunControls>[0]): ProviderMetadata => ({
      capabilities: { ...packageEngineCapabilities(id), ...sessionRunControls(session, engine) },
    });
    const cases: [ProviderMetadata, string, boolean][] = [
      [opened({ calls: withdrawn, runsStatementsOnHostThread: true }), "CANCEL", true],
      [opened({ calls: withdrawn }), "STOP WAITING", false],
      [opened({ calls: sessionCalls(declared, undefined) }), "CANCEL", false],
    ];
    for (const [metadata, label, disabled] of cases) {
      const { getByText, unmount } = render(<QueryToolbar {...createDefaultProps({ isExecuting: true, metadata })} />);
      expect(getByText(label).closest("button")?.disabled).toBe(disabled);
      unmount();
    }
    expect(cases.map(([metadata]) => cancelControlMode(metadata))).toEqual(["unavailable", "stop-waiting", "cancel"]);
  });

  test("cancelControlMode: unavailable beats stop-waiting, and no metadata is cancel", () => {
    const caps = (extra: Record<string, unknown>) =>
      ({ ...sqlMetadata, capabilities: { ...sqlMetadata.capabilities, ...extra } }) as ProviderMetadata;
    expect(cancelControlMode(null)).toBe("cancel");
    expect(cancelControlMode(caps({ supportsQueryCancel: true }))).toBe("cancel");
    expect(cancelControlMode(caps({ supportsQueryCancel: false }))).toBe("stop-waiting");
    expect(cancelControlMode(caps({ supportsQueryCancel: false, blocksServerWhileRunning: true }))).toBe("unavailable");
  });

  test("Transaction BEGIN button visible when not in transaction", () => {
    const props = createDefaultProps({ transactionActive: false });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("BEGIN")).not.toBeNull();
    expect(queryByText("COMMIT")).toBeNull();
    expect(queryByText("ROLLBACK")).toBeNull();
  });

  test("COMMIT/ROLLBACK shown when transactionActive", () => {
    const props = createDefaultProps({ transactionActive: true });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("COMMIT")).not.toBeNull();
    expect(queryByText("ROLLBACK")).not.toBeNull();
    expect(queryByText("TXN")).not.toBeNull();
    // BEGIN should not be shown when transaction is active
    expect(queryByText("BEGIN")).toBeNull();
  });

  test("Sandbox button highlights when playgroundMode true", () => {
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ playgroundMode: true })} />);

    // The sandbox mode banner should be shown
    expect(queryByText(/Sandbox Mode/)).not.toBeNull();

    // Find SANDBOX button and check it has the highlighted class
    const sandboxText = queryByText("SANDBOX");
    expect(sandboxText).not.toBeNull();
    const sandboxButton = sandboxText!.closest("button");
    expect(sandboxButton).not.toBeNull();
    expect(sandboxButton?.className.includes("text-success")).toBe(true);
  });

  test("Edit button highlights when editingEnabled true", () => {
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ editingEnabled: true })} />);

    const editText = queryByText("EDIT");
    expect(editText).not.toBeNull();
    const editButton = editText!.closest("button");
    expect(editButton).not.toBeNull();
    expect(editButton?.className.includes("text-warning")).toBe(true);
  });

  test("No EDIT button when onToggleEditing is not provided (#269)", () => {
    // Studio withholds the callback where the provider declares no single-table
    // row-update statement, exactly as it withholds onExplain. The neighbouring
    // controls must keep rendering.
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ onToggleEditing: undefined })} />);

    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("SANDBOX")).not.toBeNull();
    expect(queryByText("IMPORT")).not.toBeNull();
    expect(queryByText("BEGIN")).not.toBeNull();
  });

  // ── Every control in the SQL group is withheld the same way (#427) ─────────
  //
  // The embedded shell serves none of transactions, sandbox or inline editing, and
  // used to hide the whole group by passing `metadata={null}`. Once it passes the
  // host's real metadata, a host declaring `queryLanguage: "sql"` rendered three
  // buttons wired to `noop` — no disabled state, no tooltip, nothing happens. A
  // caller that cannot serve a control omits its callback, as #269 established for
  // EDIT, and the control does not render.

  test("No transaction controls when the transaction callbacks are not provided", () => {
    const { queryByText } = render(
      <QueryToolbar
        {...createDefaultProps({
          onBeginTransaction: undefined,
          onCommitTransaction: undefined,
          onRollbackTransaction: undefined,
        })}
      />,
    );

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).not.toBeNull();
    expect(queryByText("IMPORT")).not.toBeNull();
  });

  test("No COMMIT/ROLLBACK in an active transaction when the callbacks are not provided", () => {
    const { queryByText } = render(
      <QueryToolbar
        {...createDefaultProps({
          transactionActive: true,
          onBeginTransaction: undefined,
          onCommitTransaction: undefined,
          onRollbackTransaction: undefined,
        })}
      />,
    );

    expect(queryByText("COMMIT")).toBeNull();
    expect(queryByText("ROLLBACK")).toBeNull();
    expect(queryByText("TXN")).toBeNull();
  });

  test("No SANDBOX button when onTogglePlayground is not provided", () => {
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ onTogglePlayground: undefined })} />);

    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("BEGIN")).not.toBeNull();
  });

  test("No IMPORT button when onImport is not provided", () => {
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ onImport: undefined })} />);

    expect(queryByText("IMPORT")).toBeNull();
    expect(queryByText("BEGIN")).not.toBeNull();
  });

  test("Save renders only when onSaveQuery is supplied", () => {
    // The embedded shell passed `noop` here and every unwired host got a dead
    // Save button (U7); a withheld callback hides its control and its separator.
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ onSaveQuery: undefined })} />);
    expect(queryByText("Save")).toBeNull();
    expect(queryByText("RUN")).not.toBeNull();

    cleanup();
    const { queryByText: withHandler } = render(<QueryToolbar {...createDefaultProps()} />);
    expect(withHandler("Save")).not.toBeNull();
  });

  test("No group at all when the caller can serve none of it, even on SQL", () => {
    // The embedded shell's exact shape: real SQL metadata, no servable control.
    const { queryByText } = render(
      <QueryToolbar
        {...createDefaultProps({
          onBeginTransaction: undefined,
          onCommitTransaction: undefined,
          onRollbackTransaction: undefined,
          onTogglePlayground: undefined,
          onToggleEditing: undefined,
          onImport: undefined,
        })}
      />,
    );

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
    // The controls this shell does serve are outside the group and stay.
    expect(queryByText("RUN")).not.toBeNull();
    expect(queryByText("Save")).not.toBeNull();
  });

  test("Run button disabled when no activeConnection", () => {
    const props = createDefaultProps({ activeConnection: null });
    const { queryByText } = render(<QueryToolbar {...props} />);

    const runText = queryByText("RUN");
    expect(runText).not.toBeNull();
    const runButton = runText!.closest("button");
    expect(runButton).not.toBeNull();
    expect(runButton?.disabled).toBe(true);
  });

  test("callbacks fire correctly on click", () => {
    const onExecuteQuery = mock(() => {});
    const onCancelQuery = mock(() => {});
    const onSaveQuery = mock(() => {});
    const onBeginTransaction = mock(() => {});
    const onTogglePlayground = mock(() => {});
    const onToggleEditing = mock(() => {});

    // Test Run button and other action buttons
    const props = createDefaultProps({
      onExecuteQuery,
      onCancelQuery,
      onSaveQuery,
      onBeginTransaction,
      onTogglePlayground,
      onToggleEditing,
    });
    const { getByText, unmount } = render(<QueryToolbar {...props} />);

    // Click RUN
    fireEvent.click(getByText("RUN").closest("button")!);
    expect(onExecuteQuery).toHaveBeenCalledTimes(1);

    // Click Save
    fireEvent.click(getByText("Save").closest("button")!);
    expect(onSaveQuery).toHaveBeenCalledTimes(1);

    // Click BEGIN
    fireEvent.click(getByText("BEGIN").closest("button")!);
    expect(onBeginTransaction).toHaveBeenCalledTimes(1);

    // Click SANDBOX
    fireEvent.click(getByText("SANDBOX").closest("button")!);
    expect(onTogglePlayground).toHaveBeenCalledTimes(1);

    // Click EDIT
    fireEvent.click(getByText("EDIT").closest("button")!);
    expect(onToggleEditing).toHaveBeenCalledTimes(1);

    unmount();

    // Test Cancel button (requires isExecuting=true)
    const cancelProps = createDefaultProps({ isExecuting: true, onCancelQuery });
    const result2 = render(<QueryToolbar {...cancelProps} />);
    fireEvent.click(result2.getByText("CANCEL").closest("button")!);
    expect(onCancelQuery).toHaveBeenCalledTimes(1);
  });

  // ===========================================================================
  // Additional coverage tests
  // ===========================================================================

  test("Playground mode banner text when playgroundMode=true", () => {
    const props = createDefaultProps({ playgroundMode: true });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText(/Sandbox Mode/)).not.toBeNull();
    expect(queryByText(/All changes will be auto-rolled back/)).not.toBeNull();
  });

  test("Banner hidden when playgroundMode=false", () => {
    const props = createDefaultProps({ playgroundMode: false });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText(/Sandbox Mode/)).toBeNull();
    expect(queryByText(/All changes will be auto-rolled back/)).toBeNull();
  });

  test("BEGIN button disabled when playgroundMode=true", () => {
    const props = createDefaultProps({ playgroundMode: true, transactionActive: false });
    const { queryByText } = render(<QueryToolbar {...props} />);

    const beginText = queryByText("BEGIN");
    expect(beginText).not.toBeNull();
    const beginButton = beginText!.closest("button");
    expect(beginButton).not.toBeNull();
    expect(beginButton?.disabled).toBe(true);
  });

  test("SANDBOX button disabled when transactionActive=true", () => {
    const props = createDefaultProps({ transactionActive: true });
    const { queryByText } = render(<QueryToolbar {...props} />);

    const sandboxText = queryByText("SANDBOX");
    expect(sandboxText).not.toBeNull();
    const sandboxButton = sandboxText!.closest("button");
    expect(sandboxButton).not.toBeNull();
    expect(sandboxButton?.disabled).toBe(true);
  });

  test("COMMIT callback fires", () => {
    const onCommitTransaction = mock(() => {});
    const props = createDefaultProps({ transactionActive: true, onCommitTransaction });
    const { getByText } = render(<QueryToolbar {...props} />);

    fireEvent.click(getByText("COMMIT").closest("button")!);
    expect(onCommitTransaction).toHaveBeenCalledTimes(1);
  });

  test("ROLLBACK callback fires", () => {
    const onRollbackTransaction = mock(() => {});
    const props = createDefaultProps({ transactionActive: true, onRollbackTransaction });
    const { getByText } = render(<QueryToolbar {...props} />);

    fireEvent.click(getByText("ROLLBACK").closest("button")!);
    expect(onRollbackTransaction).toHaveBeenCalledTimes(1);
  });

  test("IMPORT button callback fires", () => {
    const onImport = mock(() => {});
    const props = createDefaultProps({ onImport });
    const { getByText } = render(<QueryToolbar {...props} />);

    fireEvent.click(getByText("IMPORT").closest("button")!);
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  test("No transaction controls when activeConnection=null", () => {
    const props = createDefaultProps({ activeConnection: null });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
  });

  test("No transaction controls when metadata=null", () => {
    const props = createDefaultProps({ metadata: null });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
  });

  test("No transaction controls for non-SQL queryLanguage", () => {
    const mongoMetadata: ProviderMetadata = {
      capabilities: {
        ...sqlMetadata.capabilities,
        queryLanguage: "json",
      },
      labels: {
        ...sqlLabels,
        entityName: "collection",
        entityNamePlural: "collections",
      },
    };
    const props = createDefaultProps({ metadata: mongoMetadata });
    const { queryByText } = render(<QueryToolbar {...props} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
  });

  test("No transaction, sandbox, edit or import controls for a PromQL connection (#1085)", () => {
    const promqlMetadata: ProviderMetadata = {
      capabilities: { ...sqlMetadata.capabilities, queryLanguage: "promql" },
      labels: { ...sqlLabels, entityName: "metric", entityNamePlural: "metrics" },
    };
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ metadata: promqlMetadata })} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
    // The control: the toolbar still rendered its run control, so the absent group is the gate.
    expect(queryByText("RUN")).not.toBeNull();
    cleanup();

    // And the same props on SQL draw the group, so the handlers above were servable.
    const sql = render(<QueryToolbar {...createDefaultProps()} />);
    expect(sql.queryByText("BEGIN")).not.toBeNull();
  });

  test("No transaction, sandbox, edit or import controls for a Cypher connection (Neo4j spec 6.5)", () => {
    // Correct as is: the group is drawn for `queryLanguage: "sql"` alone, and a graph connection runs
    // every statement in a read session, with no transaction to open.
    const cypherMetadata: ProviderMetadata = {
      capabilities: { ...sqlMetadata.capabilities, queryLanguage: "cypher" },
      labels: { ...sqlLabels, entityName: "label", entityNamePlural: "labels" },
    };
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ metadata: cypherMetadata })} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
    expect(queryByText("RUN")).not.toBeNull();
  });

  test("No transaction, sandbox, edit or import controls for an InfluxQL connection (InfluxDB spec 6.7)", () => {
    // Correct as is: the group is drawn for `queryLanguage: "sql"` alone (`QueryToolbar` in `QueryToolbar.tsx`), and an
    // InfluxDB (InfluxQL) connection is read-only, with no transaction to open and no row to write.
    const influxqlMetadata: ProviderMetadata = {
      capabilities: { ...sqlMetadata.capabilities, queryLanguage: "influxql" },
      labels: { ...sqlLabels, entityName: "measurement", entityNamePlural: "measurements" },
    };
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ metadata: influxqlMetadata })} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
    expect(queryByText("RUN")).not.toBeNull();
  });

  test("No transaction, sandbox, edit or import controls for a Kafka connection (#1088)", () => {
    // Correct as is: the group is drawn for `queryLanguage: "sql"` alone, and a Kafka read request
    // is JSON in a dialect of its own, which no transaction, sandbox or import could reach.
    const kafkaMetadata: ProviderMetadata = {
      capabilities: { ...sqlMetadata.capabilities, queryLanguage: "json", queryDialect: "kafka" },
      labels: { ...sqlLabels, entityName: "Topic", entityNamePlural: "Topics" },
    };
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ metadata: kafkaMetadata })} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
    // The control: the toolbar still rendered its run control, so the absent group is the gate.
    expect(queryByText("RUN")).not.toBeNull();
    cleanup();

    // And the same props on SQL draw the group, so the handlers above were servable.
    const sql = render(<QueryToolbar {...createDefaultProps()} />);
    expect(sql.queryByText("BEGIN")).not.toBeNull();
  });

  test("No transaction, sandbox, edit or import controls for a connection whose JSON has a dialect of its own", () => {
    // Correct as is: the group is drawn for `queryLanguage: "sql"` alone, and such a dialect's batch is one request its
    // provider sends whole, not a session transaction a BEGIN could open.
    const dialectMetadata: ProviderMetadata = {
      capabilities: {
        ...sqlMetadata.capabilities,
        queryLanguage: "json",
        queryDialect: plantedEditorEngine().capabilities.queryDialect,
      },
      labels: { ...sqlLabels, entityName: "Key Prefix", entityNamePlural: "Key Prefixes" },
    };
    const { queryByText } = render(<QueryToolbar {...createDefaultProps({ metadata: dialectMetadata })} />);

    expect(queryByText("BEGIN")).toBeNull();
    expect(queryByText("SANDBOX")).toBeNull();
    expect(queryByText("EDIT")).toBeNull();
    expect(queryByText("IMPORT")).toBeNull();
    // The control: the toolbar still rendered its run control, so the absent group is the gate.
    expect(queryByText("RUN")).not.toBeNull();
  });

  test("Query label always shown", () => {
    // With connection
    const props1 = createDefaultProps();
    const { queryByText: q1 } = render(<QueryToolbar {...props1} />);
    expect(q1("Query")).not.toBeNull();
    cleanup();

    // Without connection
    const props2 = createDefaultProps({ activeConnection: null });
    const { queryByText: q2 } = render(<QueryToolbar {...props2} />);
    expect(q2("Query")).not.toBeNull();
    cleanup();

    // Without metadata
    const props3 = createDefaultProps({ metadata: null });
    const { queryByText: q3 } = render(<QueryToolbar {...props3} />);
    expect(q3("Query")).not.toBeNull();
  });
});
