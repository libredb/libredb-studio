import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { describe, test, expect, mock, afterEach } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { TablesTab } from "@/components/monitoring/tabs/TablesTab";
import type { MonitoringData, ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { TABLE_LABELS } from "../../fixtures/provider-labels";
import {
  SYNTHETIC_ENTITY_CAPABILITIES,
  SYNTHETIC_PREVIEW,
  SYNTHETIC_REFUSED_PREVIEW,
} from "../../fixtures/maintenance-entity-operations";

function makeData(): MonitoringData {
  return {
    timestamp: new Date("2026-02-15T12:00:00Z"),
    overview: {
      version: "16.3",
      uptime: "1s",
      activeConnections: 3,
      maxConnections: 100,
      databaseSize: "1 GB",
      databaseSizeBytes: 1024 * 1024 * 1024,
      tableCount: 2,
      indexCount: 2,
    },
    performance: {
      queriesPerSecond: 12,
      avgQueryTime: 7,
      cacheHitRatio: 98,
      cpuUsage: 15,
      memoryUsage: 40,
      memoryTotal: 100,
      memoryUsed: 40,
      diskUsage: 33,
      diskTotal: 100,
      diskUsed: 33,
      swapUsage: 0,
      loadAverage: [0.2, 0.3, 0.4],
      networkRx: 1,
      networkTx: 2,
      transactionsPerSecond: 8,
      commitsPerSecond: 7,
      rollbacksPerSecond: 1,
      tempFilesPerSecond: 0,
      deadlocksPerSecond: 0,
      replicationLag: 0,
      checkpointWriteTime: 0,
    },
    slowQueries: [],
    activeSessions: [],
    tables: [
      {
        schemaName: "public",
        tableName: "users",
        rowCount: 1200,
        deadRowCount: 10,
        tableSize: "100 MB",
        tableSizeBytes: 104857600,
        indexSize: "20 MB",
        indexSizeBytes: 20971520,
        totalSize: "120 MB",
        totalSizeBytes: 125829120,
        bloatRatio: 5,
        lastVacuum: new Date("2026-02-01T00:00:00Z"),
      },
      {
        schemaName: "public",
        tableName: "events",
        rowCount: 500000,
        deadRowCount: 30000,
        tableSize: "600 MB",
        tableSizeBytes: 629145600,
        indexSize: "100 MB",
        indexSizeBytes: 104857600,
        totalSize: "700 MB",
        totalSizeBytes: 734003200,
        bloatRatio: 25,
      },
    ],
  } as unknown as MonitoringData;
}

/** The same tables on an engine that measures no bloat. */
function withoutBloat(): MonitoringData {
  const data = makeData();
  return { ...data, tables: data.tables?.map((table) => ({ ...table, bloatRatio: undefined })) };
}

function makeCapabilities(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: false,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: ["vacuum", "analyze", "reindex", "kill"],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "^(CREATE|DROP)\\b",
    ...overrides,
  };
}

describe("TablesTab", () => {
  afterEach(() => {
    cleanup();
  });

  test("renders skeleton when loading and data is null", () => {
    const { queryByText } = render(<TablesTab data={null} loading onRunMaintenance={mock(async () => true)} />);
    expect(queryByText("Table Statistics")).toBeNull();
  });

  test("shows empty state when no tables match", () => {
    // `tableCount: 0` keeps this the genuine-empty-database case: with a non-zero
    // tableCount the same `tables: []` means the engine refused statistics, which the
    // absence tests below cover instead.
    const base = makeData();
    const { queryByText } = render(
      <TablesTab
        data={{ ...base, overview: { ...base.overview, tableCount: 0 }, tables: [] } as MonitoringData}
        loading={false}
        onRunMaintenance={mock(async () => true)}
      />,
    );
    expect(queryByText("No tables found.")).not.toBeNull();
  });

  test("updates search query input value", () => {
    const { queryByText, getByPlaceholderText } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(queryByText("users")).not.toBeNull();
    expect(queryByText("events")).not.toBeNull();

    const input = getByPlaceholderText("Search...");
    fireEvent.change(input, { target: { value: "event" } });
    expect((input as HTMLInputElement).value).toBe("event");
  });

  test("runs maintenance actions when admin clicks action buttons", async () => {
    const onRunMaintenance = mock(async () => true);
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={onRunMaintenance}
        isAdmin
        capabilities={makeCapabilities()}
      />,
    );

    /*
     * THE WAIT THAT MATTERS HERE IS NOT THE ONE ON THE CALL. `handleMaintenance` invokes
     * `onRunMaintenance` before its first await, and `fireEvent` is act-wrapped, so the call
     * has already happened when the line after the click reads it: a `waitFor` around that
     * assertion was satisfied on its first synchronous check and waited for nothing.
     *
     * What the next click actually needs is the button being clickable, and it is not:
     * `handleMaintenance` sets `actionLoading` first, and `disabled={!!actionLoading}` takes
     * EVERY maintenance button on the panel with it. React delivers no click to a disabled
     * button, so a click issued while the previous action is still in flight is dropped in
     * silence and the assertion after it burns its whole timeout on a call that will never
     * come. Measured with a probe on this tree: `analyze` called synchronously, `vacuum`
     * disabled immediately after, so this suite only ever got through because `waitFor`
     * happens to drain a macrotask on its way out - a coincidence, and a busy machine is
     * under no obligation to repeat it.
     *
     * So each step asserts the call synchronously, asserts the NEXT button went disabled (the
     * control, which is what stops the wait below from being vacuous), and waits for it to
     * come back before clicking it.
     */
    const analyzeButton = container.querySelector<HTMLButtonElement>('button[title="Analyze"]');
    const vacuumButton = container.querySelector<HTMLButtonElement>('button[title="Vacuum"]');
    const reindexButton = container.querySelector<HTMLButtonElement>('button[title="Reindex"]');

    expect(analyzeButton).not.toBeNull();
    expect(vacuumButton).not.toBeNull();
    expect(reindexButton).not.toBeNull();

    fireEvent.click(analyzeButton!);
    expect(onRunMaintenance).toHaveBeenCalledWith("analyze", "users", "public");
    expect(vacuumButton!.disabled).toBe(true);
    await waitFor(() => {
      expect(vacuumButton!.disabled).toBe(false);
    });

    fireEvent.click(vacuumButton!);
    expect(onRunMaintenance).toHaveBeenCalledWith("vacuum", "users", "public");
    expect(reindexButton!.disabled).toBe(true);
    await waitFor(() => {
      expect(reindexButton!.disabled).toBe(false);
    });

    fireEvent.click(reindexButton!);
    expect(onRunMaintenance).toHaveBeenCalledWith("reindex", "users", "public");
  });

  test("a read-only connection draws no per-row maintenance control, and the placeholder says why (#1418)", () => {
    const props = { data: makeData(), loading: false, onRunMaintenance: mock(async () => true), isAdmin: true };
    const writable = render(<TablesTab {...props} capabilities={makeCapabilities()} />);
    expect(writable.container.querySelector('button[title="Analyze"]')).not.toBeNull();
    cleanup();

    const guarded = render(<TablesTab {...props} capabilities={makeCapabilities()} readOnly />);
    for (const title of ["Analyze", "Vacuum", "Reindex"]) {
      expect(guarded.container.querySelector(`button[title="${title}"]`)).toBeNull();
    }
    // The row is still listed, with the placeholder a row with no control has always drawn.
    expect(guarded.queryByText("users")).not.toBeNull();
    const placeholder = guarded.getAllByText("-")[0]!;
    expect(placeholder.getAttribute("title")).toBe(
      "This connection is read-only: use a read-write connection for maintenance",
    );
  });

  test("the placeholder of a row that never had a control says nothing about read-only", () => {
    // No declared capabilities: nothing was withheld, so there is no reason to give.
    const { getAllByText } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} isAdmin readOnly />,
    );
    expect(getAllByText("-")[0]!.getAttribute("title")).toBeNull();
  });

  test("shows non-admin placeholder for actions", () => {
    const { queryAllByText } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} isAdmin={false} />,
    );
    expect(queryAllByText("-").length).toBeGreaterThan(0);
  });

  test("renders no maintenance control until the provider metadata has resolved", () => {
    // Undefined capabilities is also what a failed /api/db/provider-meta leaves
    // behind, so failing open here would restore the dead buttons #272 removes.
    const { container, queryByText } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} isAdmin />,
    );

    expect(container.querySelector('button[title="Analyze"]')).toBeNull();
    expect(container.querySelector('button[title="Vacuum"]')).toBeNull();
    expect(container.querySelector('button[title="Reindex"]')).toBeNull();
    expect(queryByText("users")).not.toBeNull();
  });

  test("renders no maintenance control when the provider declares maintenance unsupported", () => {
    const { container, queryByText } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        isAdmin
        capabilities={makeCapabilities({ supportsMaintenance: false, maintenanceOperations: [] })}
      />,
    );

    expect(container.querySelector('button[title="Analyze"]')).toBeNull();
    expect(container.querySelector('button[title="Vacuum"]')).toBeNull();
    expect(container.querySelector('button[title="Reindex"]')).toBeNull();

    // The row itself is untouched — only the controls are gated.
    expect(queryByText("users")).not.toBeNull();
    expect(queryByText("events")).not.toBeNull();
    expect(queryByText("20 MB")).not.toBeNull(); // the users row's index-size cell
  });

  test("renders only the maintenance operations the provider declares", () => {
    const { container, queryByText } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        isAdmin
        capabilities={makeCapabilities({ maintenanceOperations: ["analyze", "kill"] })}
      />,
    );

    expect(container.querySelector('button[title="Analyze"]')).not.toBeNull();
    expect(container.querySelector('button[title="Vacuum"]')).toBeNull();
    expect(container.querySelector('button[title="Reindex"]')).toBeNull();
    expect(queryByText("users")).not.toBeNull();
  });

  test("renders every declared maintenance control and still runs it", async () => {
    const onRunMaintenance = mock(async () => true);
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={onRunMaintenance}
        isAdmin
        capabilities={makeCapabilities({ maintenanceOperations: ["vacuum", "analyze", "reindex"] })}
      />,
    );

    const analyzeButton = container.querySelector('button[title="Analyze"]');
    const vacuumButton = container.querySelector('button[title="Vacuum"]');
    const reindexButton = container.querySelector('button[title="Reindex"]');

    expect(analyzeButton).not.toBeNull();
    expect(vacuumButton).not.toBeNull();
    expect(reindexButton).not.toBeNull();

    fireEvent.click(reindexButton!);
    await waitFor(() => {
      expect(onRunMaintenance).toHaveBeenCalledWith("reindex", "users", "public");
    });
  });

  test("keeps the non-admin path unchanged whatever the provider declares", () => {
    const { container, queryAllByText } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        isAdmin={false}
        capabilities={makeCapabilities({ maintenanceOperations: ["vacuum", "analyze", "reindex"] })}
      />,
    );

    expect(container.querySelector('button[title="Analyze"]')).toBeNull();
    expect(container.querySelector('button[title="Vacuum"]')).toBeNull();
    expect(container.querySelector('button[title="Reindex"]')).toBeNull();
    expect(queryAllByText("-").length).toBeGreaterThan(0);
  });
  // #448 settled the rule this panel broke one component over: absence and zero are
  // different inputs. Measured 2026-08-21 in Chrome against Apache Cassandra 5.0.9 —
  // Monitoring -> Tables read "Tables 0 / 0 rows", "Size 0 B" and a green "Vacuum 0 / OK"
  // while the Overview tab of the same session read 6 tables from `system_schema`.
  test("renders absence rather than zeros when the engine publishes no table statistics", () => {
    const base = makeData();
    const { queryByText, queryAllByText } = render(
      <TablesTab
        data={{ ...base, overview: { ...base.overview, tableCount: 6 }, tables: [] } as MonitoringData}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities()}
      />,
    );

    // All three card figures decline to answer instead of reporting a measured zero.
    expect(queryAllByText("N/A").length).toBe(3);
    expect(queryByText("0 rows")).toBeNull();
    expect(queryByText("0 B")).toBeNull();
    expect(queryByText("Total")).toBeNull();
    expect(queryByText("OK")).toBeNull();
    // "No tables found." is a false claim when the overview counts six of them.
    expect(queryByText("No table statistics available.")).not.toBeNull();
    expect(queryByText("No tables found.")).toBeNull();
  });

  test("keeps the measured zero rendering exactly as it is today", () => {
    // A provider answering a real 0 has measured one. This test is the guard that stops
    // the two inputs being collapsed back together by a later simplification.
    const base = makeData();
    const { queryByText, queryAllByText } = render(
      <TablesTab
        data={{ ...base, overview: { ...base.overview, tableCount: 0 }, tables: [] } as MonitoringData}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities()}
      />,
    );

    expect(queryAllByText("0").length).toBe(2); // the Tables and the Vacuum card figures
    expect(queryByText("0 rows")).not.toBeNull();
    expect(queryByText("0 B")).not.toBeNull();
    expect(queryByText("Total")).not.toBeNull();
    expect(queryByText("OK")).not.toBeNull();
    expect(queryAllByText("N/A").length).toBe(0);
    expect(queryByText("No tables found.")).not.toBeNull();
  });

  test("reports no vacuum state at all for an engine whose provider declares no maintenance", () => {
    // Apache Cassandra publishes `supportsMaintenance: false, maintenanceOperations: []`
    // and every maintenance action on it is a `nodetool` call the studio never makes, so
    // a green "OK" is a clean bill of health for an operation that does not exist.
    const { queryByText, queryAllByText } = render(
      <TablesTab
        data={withoutBloat()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({ supportsMaintenance: false, maintenanceOperations: [] })}
      />,
    );

    // Neither the card nor the Vacuum column is drawn.
    expect(queryAllByText("Vacuum")).toHaveLength(0);
    expect(queryAllByText("Bloat")).toHaveLength(1);
    expect(queryByText("OK")).toBeNull();
    expect(queryByText("Need")).toBeNull();
    // The statistics the engine did publish are untouched.
    expect(queryByText("users")).not.toBeNull();
    expect(queryByText("501.2K rows")).not.toBeNull(); // 1,200 + 500,000 across the two rows
  });

  test("renders no bloat badge and no vacuum history for per-row figures the engine never published", () => {
    const base = makeData();
    const data = {
      ...base,
      tables: [
        {
          schemaName: "ks",
          tableName: "sensors",
          rowCount: 12,
          tableSize: "1 MiB",
          tableSizeBytes: 1048576,
          indexSize: "",
          indexSizeBytes: 0,
          totalSize: "1 MiB",
          totalSizeBytes: 1048576,
        },
      ],
    } as unknown as MonitoringData;

    const { queryByText, container } = render(
      <TablesTab
        data={data}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({ supportsMaintenance: false, maintenanceOperations: [] })}
      />,
    );

    expect(container.querySelectorAll("tbody tr").length).toBe(1);
    expect(queryByText("sensors")).not.toBeNull();
    expect(queryByText("0.0%")).toBeNull();
    expect(queryByText("Never")).toBeNull();
  });

  test("still calls a missing vacuum history Never on an engine that has vacuum", () => {
    // PostgreSQL's NULL `last_vacuum` genuinely means never vacuumed, and the `events`
    // row carries no `lastVacuum`, so this rendering must survive the fix above.
    const { queryByText } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities()}
      />,
    );

    expect(queryByText("Never")).not.toBeNull();
  });
});

// A refused getTableStats read costs the table list only (2026-08-24).
describe("a refused tables read", () => {
  // Scoped here as well as in the block above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  const REFUSAL = "Getting analyzing error. Detail message: Unknown table 'information_schema.TABLES'.";

  test('shows the engine\'s own sentence instead of "No tables found."', () => {
    const rest: MonitoringData = makeData();
    delete rest.tables;
    const data = { ...rest, errors: { tables: REFUSAL } } as MonitoringData;
    const { getByTestId, queryByText } = render(
      <TablesTab data={data} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(getByTestId("panel-unavailable-message").textContent).toBe(REFUSAL);
    expect(queryByText("No tables found.")).toBeNull();
  });

  test("an answered empty table list keeps the empty state", () => {
    const data = { ...makeData(), tables: [] } as MonitoringData;
    const { queryByTestId, queryByText } = render(
      <TablesTab data={data} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(queryByTestId("panel-unavailable")).toBeNull();
    expect(queryByText("No table statistics available.")).not.toBeNull();
  });
});

describe("tables that carry no per-table bytes", () => {
  // Scoped here as well as in the blocks above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  /** Rows shaped the way LibreDB and bun:sqlite answer: real counts, no sizes. */
  function sizelessData(): MonitoringData {
    const data = makeData();
    return {
      ...data,
      tables: [
        { schemaName: "kv", tableName: "employees:*", rowCount: 25, totalSize: "N/A", totalSizeBytes: 0 },
        { schemaName: "document", tableName: "articles:*", rowCount: 7, totalSize: "N/A", totalSizeBytes: 0 },
      ],
    } as unknown as MonitoringData;
  }

  test("the Size card says N/A rather than summing the placeholder to 0 B", () => {
    const { getByTestId } = render(
      <TablesTab data={sizelessData()} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    // The rows are a measurement (25 keys really are 25 rows) so the Tables card counts
    // them, while `totalSizeBytes` is the placeholder a required field has to carry -
    // summing it drew "0 B" as the total size of a database with bytes on disk.
    expect(getByTestId("tables-stat-count").textContent).toBe("2");
    expect(getByTestId("tables-stat-size").textContent).toBe("N/A");
  });

  test("a table with no size of its own reads as unknown, not as an empty cell", () => {
    const { getAllByTestId } = render(
      <TablesTab data={sizelessData()} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(getAllByTestId("table-row-size")[0]?.textContent).toBe("-");
  });

  /**
   * The mirror image: rows shaped the way CockroachDB answers through the PostgreSQL provider,
   * where the tables come from pg_class and its `reltuples` is NULL, so the sizes are there and
   * the counts are not (#1540). Before `rowCount` went optional a `?? 0` filled it, and this
   * tab summed those zeros into "0 rows" over a database with rows in it.
   */
  function rowlessData(): MonitoringData {
    const data = makeData();
    return {
      ...data,
      tables: [
        {
          schemaName: "public",
          tableName: "from_pg_class",
          tableSize: "64 KB",
          totalSize: "96 KB",
          totalSizeBytes: 98304,
        },
      ],
    } as unknown as MonitoringData;
  }

  test("the Tables card drops the row line rather than summing an unpublished count to 0 rows", () => {
    const { getByTestId, queryByText } = render(
      <TablesTab data={rowlessData()} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    // The table itself is a measurement and is still counted; only the rows are unknown.
    expect(getByTestId("tables-stat-count").textContent).toBe("1");
    expect(queryByText("0 rows")).toBeNull();
  });

  test("a table with no row count of its own reads as unknown, not as zero", () => {
    const { getAllByTestId } = render(
      <TablesTab data={rowlessData()} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(getAllByTestId("table-row-count")[0]?.textContent).toBe("-");
  });

  test("an engine that publishes bytes still gets its total", () => {
    const { getByTestId } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(getByTestId("tables-stat-size").textContent).toBe("820 MB");
  });

  // The Size card is this tab's only formatted figure, so it is where the formatter's own
  // refusals are visible. The cascade this tab used to carry drew all three of these as
  // figures: "-1 B", "NaN B" and, for an exabyte, "1073741824.00 GB" - a magnitude spelled
  // in the wrong unit because the ladder stopped at GB.
  test.each<[string, number, string]>([
    ["a negative total", -1, "N/A"],
    ["a non-finite total", Number.NaN, "N/A"],
    ["an infinite total", Number.POSITIVE_INFINITY, "N/A"],
    ["a PB-scale total", 1024 ** 5, "1 PB"],
    ["an EB-scale total", 1024 ** 6, "1 EB"],
  ])("the Size card refuses %s rather than drawing it as a reading", (_label, bytes, expected) => {
    // One table carrying the whole total, so the card's sum IS the input under test. A
    // negative and a NaN are not reachable from a provider in this tree today; the point of
    // the shared formatter is that they cannot be drawn as measurements if one ever sends one,
    // and the PB and EB arms are reachable now (ClickHouse sums bytes over every active part).
    const data = makeData();
    const [first] = data.tables ?? [];
    const single = {
      ...data,
      tables: [{ ...first, tableSizeBytes: bytes, totalSizeBytes: bytes }],
    } as MonitoringData;

    const { getByTestId, queryByText } = render(
      <TablesTab data={single} loading={false} onRunMaintenance={mock(async () => true)} />,
    );

    expect(getByTestId("tables-stat-size").textContent).toBe(expected);
    // And the "N/A" arms come from the FORMATTER, not from the card's own absence gate:
    // `tableSizeBytes` is present on the row, so `sizeAbsent` is false and the "Total"
    // caption below the figure is still drawn. Without this the two refusal arms would pass
    // against a card that had simply given up.
    expect(queryByText("Total")).not.toBeNull();
  });
});

/**
 * The rows RisingWave 3.1.0 produces through the PostgreSQL provider (#1436 review).
 *
 * Measured on 2026-10-08: `pg_table_size(relid)` answers 89 and `pg_indexes_size(relid)`
 * answers 0, while `pg_total_relation_size` does not exist there at all. That left the row
 * carrying a measured 89-byte table size beside a total of 0, and this card summed the 0 -
 * because it gates on `tableSizeBytes` alone, which until then always arrived with a measured
 * total. The provider now derives the total from the two parts PostgreSQL defines it as, so
 * the card has a real figure to draw; where it cannot derive one, the parts go with it and the
 * card's own absence gate answers N/A.
 */
describe("a row whose engine refuses only the total size", () => {
  afterEach(() => {
    cleanup();
  });

  const riseWaveRow = (over: Record<string, unknown>) => {
    const data = makeData();
    return {
      ...data,
      tables: [{ schemaName: "public", tableName: "probe_sized", rowCount: 2, bloatRatio: 0, ...over }],
    } as unknown as MonitoringData;
  };

  test("the Size card draws the derived total, not 0 B", () => {
    const { getByTestId, queryByText } = render(
      <TablesTab
        data={riseWaveRow({
          tableSize: "89 B",
          tableSizeBytes: 89,
          indexSize: "0 B",
          indexSizeBytes: 0,
          totalSize: "89 B",
          totalSizeBytes: 89,
        })}
        loading={false}
        onRunMaintenance={mock(async () => true)}
      />,
    );

    expect(getByTestId("tables-stat-size").textContent).toBe("89 B");
    // The card, not the page: this row's Index Size cell says "0 B" and means it, because
    // RisingWave really answered 0 for pg_indexes_size. A measured zero stays a measurement.
    expect(queryByText("Total")).not.toBeNull();
  });

  test("the row's own Size cell reads the derived total too", () => {
    const { getAllByTestId } = render(
      <TablesTab
        data={riseWaveRow({
          tableSize: "89 B",
          tableSizeBytes: 89,
          indexSize: "0 B",
          indexSizeBytes: 0,
          totalSize: "89 B",
          totalSizeBytes: 89,
        })}
        loading={false}
        onRunMaintenance={mock(async () => true)}
      />,
    );

    expect(getAllByTestId("table-row-size")[0]?.textContent).toBe("89 B");
  });

  // What the provider now refuses to send, pinned here so the card's answer to it is on
  // record: a measured part beside the placeholder total is what drew "0 B".
  test("a part without a total would still have summed to 0 B, which is why the provider drops it", () => {
    const { getByTestId } = render(
      <TablesTab
        data={riseWaveRow({ tableSize: "89 B", tableSizeBytes: 89, totalSize: "N/A", totalSizeBytes: 0 })}
        loading={false}
        onRunMaintenance={mock(async () => true)}
      />,
    );

    expect(getByTestId("tables-stat-size").textContent).toBe("0 B");
  });

  test("with no total to derive, the parts go too and the card says N/A", () => {
    const { getByTestId, queryByText } = render(
      <TablesTab
        data={riseWaveRow({ totalSize: "N/A", totalSizeBytes: 0 })}
        loading={false}
        onRunMaintenance={mock(async () => true)}
      />,
    );

    expect(getByTestId("tables-stat-size").textContent).toBe("N/A");
    expect(queryByText("0 B")).toBeNull();
  });
});

describe("per-row controls follow the provider's own declaration", () => {
  // Scoped here as well as in the blocks above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  const titlesFrom = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("button"))
      .map((b) => b.getAttribute("title"))
      .filter((t): t is string => t !== null);

  test("MySQL gets its own three verbs and no vacuum control at all", () => {
    // MySQL has no VACUUM: the generic list offered "Analyze" alone and named nothing
    // it could run for the OPTIMIZE and CHECK it does have (#496).
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({
          maintenanceOperations: ["analyze", "optimize", "check", "kill"],
          maintenanceOperationSpecs: {
            analyze: { label: "Analyze Table", perEntity: true, global: true },
            optimize: { label: "Optimize Table", perEntity: true, global: true },
            check: { label: "Check Table", perEntity: true, global: true },
            kill: { label: "Kill Connection", perEntity: false, global: false },
          },
        })}
      />,
    );

    const titles = titlesFrom(container);
    expect(titles).toContain("Analyze Table");
    expect(titles).toContain("Optimize Table");
    expect(titles).toContain("Check Table");
    expect(titles).not.toContain("Vacuum");
    expect(titles).not.toContain("Vacuum Table");
    // A connection id comes from the Sessions panel, so no table row may offer it.
    expect(titles).not.toContain("Kill Connection");
  });

  test("an operation that ignores the target it is handed gets no per-row control", () => {
    // SQLite's VACUUM rewrites the whole database file and `runMaintenance` drops the
    // target, so this button named one table and acted on all of them.
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({
          maintenanceOperations: ["vacuum", "analyze", "reindex", "check"],
          maintenanceOperationSpecs: {
            vacuum: { label: "Vacuum Database", perEntity: false, global: true },
            analyze: { label: "Analyze Table", perEntity: true, global: true },
            reindex: { label: "Reindex Table", perEntity: true, global: true },
            check: { label: "Integrity Check", perEntity: false, global: true },
          },
        })}
      />,
    );

    const titles = titlesFrom(container);
    expect(titles).toContain("Analyze Table");
    expect(titles).toContain("Reindex Table");
    expect(titles).not.toContain("Vacuum Database");
    expect(titles).not.toContain("Integrity Check");
  });

  test("the button sends the operation its label was declared for", async () => {
    const onRunMaintenance = mock(async () => true);
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={onRunMaintenance}
        capabilities={makeCapabilities({
          maintenanceOperations: ["analyze", "optimize"],
          maintenanceOperationSpecs: {
            analyze: { label: "Gather Statistics", perEntity: true, global: true },
            optimize: { label: "Rebuild Indexes", perEntity: true, global: true },
          },
        })}
      />,
    );

    fireEvent.click(container.querySelector('button[title="Rebuild Indexes"]')!);

    // Oracle's "Rebuild Indexes" is `optimize`, and the target is the TABLE - the
    // shape that answered ORA-01418 for a table name before this change.
    await waitFor(() => expect(onRunMaintenance).toHaveBeenCalledWith("optimize", "users", "public"));
  });

  test("a provider that declares no specs keeps the pre-#U9 three controls", () => {
    // `maintenanceOperationSpecs` is optional on the published interface: an
    // implementation that declares nothing must behave exactly as it did.
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({ maintenanceOperations: ["vacuum", "analyze", "reindex", "optimize"] })}
      />,
    );

    const titles = titlesFrom(container);
    expect(titles).toContain("Analyze");
    expect(titles).toContain("Vacuum");
    expect(titles).toContain("Reindex");
    expect(titles).toContain("Optimize");
  });
});

// U22: the two per-table maintenance items in the schema explorer are DEEP LINKS - they
// navigate to a maintenance surface and nothing more. They are gated on what the OPERATION
// declares (`maintenanceControl(..., "perEntity")`), which is a different question from
// whether the destination has a ROW to hang the control on: this panel renders per-table
// buttons for rows in `data.tables` only, and both of its absence paths render none. So an
// operator who arrives from "Optimize Table" on an engine that publishes no table
// statistics reads an empty list and is told nothing about the operation they asked for.
describe("a per-table operation with no row to run it on (U22)", () => {
  // Scoped here as well as in the blocks above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  /** MySQL's declaration: three per-table operations under the engine's own wording. */
  const perTableCapabilities = () =>
    makeCapabilities({
      maintenanceOperations: ["analyze", "optimize", "check", "kill"],
      maintenanceOperationSpecs: {
        analyze: { label: "Analyze Table", perEntity: true, global: true },
        optimize: { label: "Optimize Table", perEntity: true, global: true },
        check: { label: "Check Table", perEntity: true, global: true },
        kill: { label: "Kill Connection", perEntity: false, global: false },
      },
    });

  /** Statistics refused: tables absent from the payload, the engine's sentence under `errors`. */
  function refusedData(): MonitoringData {
    const rest: MonitoringData = makeData();
    delete rest.tables;
    return { ...rest, errors: { tables: "no table statistics for this catalog" } } as MonitoringData;
  }

  /** Statistics not published: an empty list while the overview counts six tables. */
  function statslessData(): MonitoringData {
    const base = makeData();
    return { ...base, overview: { ...base.overview, tableCount: 6 }, tables: [] } as MonitoringData;
  }

  // Rendered exactly as `MonitoringDashboard` renders it (src/.../MonitoringDashboard.tsx):
  // no `isAdmin` prop at all, so this arm pins the default-prop path every real caller
  // takes. /monitoring is also the route a non-admin is sent to, which is why the note
  // below names no page they cannot open.
  test("names the per-table operations it cannot start when no statistics were published", () => {
    const { getByTestId, queryByText } = render(
      <TablesTab
        data={statslessData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={perTableCapabilities()}
      />,
    );

    const note = getByTestId("tables-maintenance-unattachable").textContent ?? "";
    // The engine's own wording, the same strings the per-row buttons would carry.
    expect(note).toContain("Analyze Table");
    expect(note).toContain("Optimize Table");
    expect(note).toContain("Check Table");
    // A connection id comes from the Sessions panel, so it was never on offer here.
    expect(note).not.toContain("Kill Connection");
    // The existing absence sentence is still what explains the empty list.
    expect(queryByText("No table statistics available.")).not.toBeNull();
    // This branch DID get an answer - an empty list - so it may name the cause.
    expect(note).toContain("published no table statistics");
    // A non-admin is sent to /monitoring and denied /admin/* by src/proxy.ts, and this
    // component cannot tell the two apart (the prop defaults to true), so the note must
    // not send anyone to the admin Operations page.
    expect(note).not.toContain("Operations page");
  });

  test("words a refused read as a read, and leaves the cause to the engine", () => {
    const { getByTestId } = render(
      <TablesTab
        data={refusedData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={perTableCapabilities()}
      />,
    );

    // The engine's own refusal still carries the panel; the note adds what the refusal
    // costs the operator who came here to run one operation.
    expect(getByTestId("panel-unavailable-message").textContent).toBe("no table statistics for this catalog");
    const note = getByTestId("tables-maintenance-unattachable").textContent ?? "";
    expect(note).toContain("Optimize Table");
    // A refusal is not an absence of statistics: the engine's reason is already on the
    // panel above (it may be a permission or catalog failure), so this sentence states
    // only what it measured - that nothing could be read - and leaves the cause there.
    expect(note).toContain("no table statistics could be read");
    expect(note).not.toContain("published no table statistics");
    expect(note).not.toContain("Operations page");
  });

  test("stays silent on a database that genuinely holds no tables", () => {
    const base = makeData();
    const { queryByTestId, queryByText } = render(
      <TablesTab
        data={{ ...base, overview: { ...base.overview, tableCount: 0 }, tables: [] } as MonitoringData}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={perTableCapabilities()}
      />,
    );

    // Nothing to maintain is not a dead end, so the note would only be noise.
    expect(queryByText("No tables found.")).not.toBeNull();
    expect(queryByTestId("tables-maintenance-unattachable")).toBeNull();
  });

  test("stays silent while rows are there to carry the controls", () => {
    const { queryByTestId } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={perTableCapabilities()}
      />,
    );

    expect(queryByTestId("tables-maintenance-unattachable")).toBeNull();
  });

  test("stays silent where the engine declares no per-table maintenance", () => {
    const { queryByTestId } = render(
      <TablesTab
        data={statslessData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({
          maintenanceOperations: ["vacuum"],
          maintenanceOperationSpecs: { vacuum: { label: "Vacuum Database", perEntity: false, global: true } },
        })}
      />,
    );

    // Nothing was ever offered per table, so there is no per-table dead end to explain.
    expect(queryByTestId("tables-maintenance-unattachable")).toBeNull();
  });

  // `isAdmin={false}` is a configuration no caller in src/ produces today - the only
  // caller passes nothing and the prop defaults to true - so this arm pins the GATE
  // rather than a live path. The live path is the first test in this block.
  test("stays silent when a caller does declare a non-admin", () => {
    const { queryByTestId } = render(
      <TablesTab
        data={statslessData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        isAdmin={false}
        capabilities={perTableCapabilities()}
      />,
    );

    expect(queryByTestId("tables-maintenance-unattachable")).toBeNull();
  });
});

// #1085 6.2: a provider whose list is a ranked subset of what the database holds says which subset,
// and the cards then count the rows listed rather than the database. Measured 2026-09-23 on the
// compose Prometheus: this tab read "Tables 50, 858 rows" beside an Overview of 344 metrics and a
// head of 1,237 series, because the list is the 50 metrics with the most head series.
describe("a provider that declares what its list holds", () => {
  // Scoped here as well as in the blocks above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  const CAPTION = "The metrics with the most head series, at most 50";
  const scoped: ProviderLabels = { ...TABLE_LABELS, tableStatsCaption: CAPTION };

  test("renders the caption, and counts the rows it lists rather than the database's tables", () => {
    const { getByTestId, queryByText } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities()}
        labels={scoped}
      />,
    );

    expect(getByTestId("tables-list-scope").textContent).toBe(CAPTION);
    // The count is the list's length, titled as what it counts.
    expect(queryByText("Listed")).not.toBeNull();
    expect(queryByText("Tables")).toBeNull();
    expect(getByTestId("tables-stat-count").textContent).toBe("2");
    expect(queryByText("501.2K rows")).not.toBeNull(); // 1,200 + 500,000 across the two listed rows
    // The size sums the listed rows too, so it is not called the database's total.
    expect(getByTestId("tables-stat-size").textContent).toBe("820 MB");
    expect(queryByText("Across the list")).not.toBeNull();
    expect(queryByText("Total")).toBeNull();
  });

  test("an engine that declares no caption renders exactly as it does with no labels at all", () => {
    const unlabelled = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities()}
      />,
    );
    const before = unlabelled.container.innerHTML;
    // The control for the comparison below: this is the rendering the tab had.
    expect(unlabelled.queryByText("Tables")).not.toBeNull();
    expect(unlabelled.queryByText("Total")).not.toBeNull();
    expect(unlabelled.queryByTestId("tables-list-scope")).toBeNull();
    cleanup();

    const labelled = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities()}
        labels={TABLE_LABELS}
      />,
    );

    expect(labelled.container.innerHTML).toBe(before);
  });

  test("a search that matches none of the listed rows does not say the table does not exist", () => {
    const { getByPlaceholderText, queryByText } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} labels={scoped} />,
    );

    // A metric outside the list exists all the same, so "No tables found." would be false.
    fireEvent.change(getByPlaceholderText("Search..."), { target: { value: "scrape_samples_scraped" } });

    expect(queryByText("No listed table matches the search.")).not.toBeNull();
    expect(queryByText("No tables found.")).toBeNull();
  });

  test("the same search over a whole list still finds no table", () => {
    const { getByPlaceholderText, queryByText } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} labels={TABLE_LABELS} />,
    );

    fireEvent.change(getByPlaceholderText("Search..."), { target: { value: "scrape_samples_scraped" } });

    expect(queryByText("No tables found.")).not.toBeNull();
    expect(queryByText("No listed table matches the search.")).toBeNull();
  });

  test("a list that is not there carries no caption, and its cards read as they did", () => {
    // No list means nothing to scope: the refused read and the empty list beside a counted
    // overview keep the absence rendering the blocks above pin.
    const rest: MonitoringData = makeData();
    delete rest.tables;
    const refused = { ...rest, errors: { tables: "no table statistics for this catalog" } } as MonitoringData;
    const base = makeData();
    const statsless = { ...base, overview: { ...base.overview, tableCount: 6 }, tables: [] } as MonitoringData;

    for (const data of [refused, statsless]) {
      const { queryByTestId, queryByText, getByTestId } = render(
        <TablesTab data={data} loading={false} onRunMaintenance={mock(async () => true)} labels={scoped} />,
      );

      expect(queryByTestId("tables-list-scope")).toBeNull();
      expect(queryByText("Tables")).not.toBeNull();
      expect(queryByText("Listed")).toBeNull();
      expect(getByTestId("tables-stat-count").textContent).toBe("N/A");
      cleanup();
    }
  });
});

describe("the panel speaks the engine's own words (#3851)", () => {
  afterEach(() => {
    cleanup();
  });

  const DOCUMENTS: ProviderLabels = {
    ...TABLE_LABELS,
    entityName: "Collection",
    entityNamePlural: "Collections",
    rowName: "document",
    rowNamePlural: "Documents",
  };
  const panel = (props: Partial<Parameters<typeof TablesTab>[0]>) =>
    render(<TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} {...props} />);

  test("the count card, the list and its columns name the engine's objects and what they hold", () => {
    const { queryByText, getAllByRole } = panel({ labels: DOCUMENTS });

    expect(queryByText("Collections")).not.toBeNull();
    expect(queryByText("501.2K documents")).not.toBeNull();
    expect(queryByText("Collection Statistics")).not.toBeNull();
    expect(
      getAllByRole("columnheader")
        .slice(0, 2)
        .map((head) => head.textContent),
    ).toEqual(["Collection", "Documents"]);
    for (const word of ["Tables", "Table", "Table Statistics", "Rows"]) expect(queryByText(word)).toBeNull();
  });

  test("a label a package writes in lower case heads the card with a capital", () => {
    const labels = { ...DOCUMENTS, entityName: "graph object", entityNamePlural: "graph objects" };
    const { queryByText } = panel({ labels });
    expect(queryByText("Graph objects")).not.toBeNull();
    expect(queryByText("Graph object Statistics")).not.toBeNull();
  });

  test("an engine whose objects are indexes gets one column of that name", () => {
    const labels = { ...DOCUMENTS, entityName: "Index", entityNamePlural: "Indexes" };
    const { getAllByRole } = panel({ labels });
    const heads = getAllByRole("columnheader").map((head) => head.textContent);
    expect(heads).toEqual(["Index", "Documents", "Size", "Index size", "Bloat", "Vacuum", "Act"]);
  });

  test("an empty list, an unread one and a search with no match say it in the engine's words", () => {
    const base = makeData();
    const empty = { ...base, tables: [], overview: { ...base.overview, tableCount: 0 } } as MonitoringData;
    const unread = { ...base, tables: [], overview: { ...base.overview, tableCount: 6 } } as MonitoringData;

    expect(panel({ labels: DOCUMENTS, data: empty }).queryByText("No collections found.")).not.toBeNull();
    cleanup();
    const absent = panel({ labels: DOCUMENTS, data: unread, isAdmin: true, capabilities: makeCapabilities() });
    expect(absent.queryByText("No collection statistics available.")).not.toBeNull();
    expect(absent.getByTestId("tables-maintenance-unattachable").textContent).toBe(
      "Per-collection maintenance (Analyze, Vacuum, Reindex) is run from a row of this list, and this database published no collection statistics - so there is no row to run it on.",
    );
    cleanup();
    const { tables: _unread, ...rest } = makeData();
    const failed = { ...rest, errors: { tables: "permission denied" } } as MonitoringData;
    const refused = panel({ labels: DOCUMENTS, data: failed, isAdmin: true, capabilities: makeCapabilities() });
    expect(refused.getByTestId("tables-maintenance-unattachable").textContent).toContain(
      "and no collection statistics could be read - so",
    );
    cleanup();
    const scoped = panel({ labels: { ...DOCUMENTS, tableStatsCaption: "The first 200 collections" } });
    fireEvent.change(scoped.getByPlaceholderText("Search..."), { target: { value: "nothing-of-the-name" } });
    expect(scoped.queryByText("No listed collection matches the search.")).not.toBeNull();
  });

  test("the vacuum card is drawn for an engine that vacuums, and for one whose declaration is not known", () => {
    for (const capabilities of [undefined, makeCapabilities({ maintenanceOperations: ["vacuum"] })]) {
      const { queryAllByText, queryByText } = panel({ capabilities });
      // The card and the list's column.
      expect(queryAllByText("Vacuum")).toHaveLength(2);
      // One of the two tables is past 10%.
      expect(queryByText("Need")).not.toBeNull();
      cleanup();
    }
  });

  test("an engine that measures bloat and has no vacuum gets the count under the column's own word", () => {
    // MySQL reads a table's free space and offers Optimize for it, so the count is a reading and only the word is not its own.
    const mysql = makeCapabilities({ maintenanceOperations: ["analyze", "optimize", "check", "kill"] });
    const over = panel({ capabilities: mysql });
    // The card and the list's column; no Vacuum card or column.
    expect(over.queryAllByText("Bloat")).toHaveLength(2);
    expect(over.queryAllByText("Vacuum")).toHaveLength(0);
    expect(over.getByTestId("tables-stat-bloat").textContent).toBe("1");
    expect(over.queryByText("Over 10%")).not.toBeNull();
    expect(over.queryByText("Need")).toBeNull();
    cleanup();

    const data = makeData();
    const tight = { ...data, tables: data.tables?.map((table) => ({ ...table, bloatRatio: 10 })) } as MonitoringData;
    const under = panel({ capabilities: mysql, data: tight });
    expect(under.getByTestId("tables-stat-bloat").textContent).toBe("0");
    expect(under.queryByText("OK")).not.toBeNull();
  });

  test("no card is drawn for an engine that maintains its tables another way and measures no bloat", () => {
    // `optimize` and no `vacuum`: a "Vacuum 0 OK" is a finding about an operation the engine does not have.
    const { queryAllByText, queryByText } = panel({
      data: withoutBloat(),
      capabilities: makeCapabilities({ maintenanceOperations: ["analyze", "optimize"] }),
    });
    expect(queryAllByText("Vacuum")).toHaveLength(0);
    expect(queryAllByText("Bloat")).toHaveLength(1);
    expect(queryByText("OK")).toBeNull();
    expect(queryByText("Need")).toBeNull();
  });

  test("uses singular noun when total row count is 1", () => {
    const base = makeData();
    const oneRow: MonitoringData = {
      ...base,
      tables: [{ ...base.tables![0], rowCount: 1 }],
    };

    const docs = panel({ data: oneRow, labels: DOCUMENTS });
    expect(docs.queryByText("1 document")).not.toBeNull();
    expect(docs.queryByText("1 documents")).toBeNull();
    cleanup();

    const rel = panel({ data: oneRow, labels: TABLE_LABELS });
    expect(rel.queryByText("1 row")).not.toBeNull();
    expect(rel.queryByText("1 rows")).toBeNull();
    cleanup();

    const fallback = panel({ data: oneRow });
    expect(fallback.queryByText("1 row")).not.toBeNull();
    expect(fallback.queryByText("1 rows")).toBeNull();
    cleanup();

    const zeroRows: MonitoringData = {
      ...base,
      tables: [{ ...base.tables![0], rowCount: 0 }],
    };
    expect(panel({ data: zeroRows, labels: DOCUMENTS }).queryByText("0 documents")).not.toBeNull();
    cleanup();
    expect(panel({ data: zeroRows }).queryByText("0 rows")).not.toBeNull();
  });

  test("keeps the Vacuum column with a dash for missing history when capabilities are undefined", () => {
    const { getAllByRole, queryByText } = panel({ capabilities: undefined });
    const heads = getAllByRole("columnheader").map((head) => head.textContent);
    const vacuumColumn = heads.indexOf("Vacuum");
    expect(vacuumColumn).toBeGreaterThan(-1);
    const rows = getAllByRole("row").slice(1);
    const eventsCells = rows[1].querySelectorAll("td");
    expect(eventsCells[vacuumColumn]?.textContent).toBe("-");
    expect(queryByText("Never")).toBeNull();
  });

  test("loading skeleton matches the card count for vacuum, unknown, and non-vacuum capabilities", () => {
    const withVacuum = render(
      <TablesTab
        data={null}
        loading
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({ maintenanceOperations: ["vacuum"] })}
      />,
    );
    expect(withVacuum.container.querySelector(".grid-cols-3")?.querySelectorAll('[data-slot="card"]')).toHaveLength(3);
    cleanup();

    const unknownCaps = render(
      <TablesTab data={null} loading onRunMaintenance={mock(async () => true)} capabilities={undefined} />,
    );
    expect(unknownCaps.container.querySelector(".grid-cols-3")?.querySelectorAll('[data-slot="card"]')).toHaveLength(3);
    cleanup();

    const withoutVacuum = render(
      <TablesTab
        data={null}
        loading
        onRunMaintenance={mock(async () => true)}
        capabilities={makeCapabilities({ supportsMaintenance: false, maintenanceOperations: [] })}
      />,
    );
    expect(withoutVacuum.container.querySelector(".grid-cols-2")?.querySelectorAll('[data-slot="card"]')).toHaveLength(
      2,
    );
    expect(withoutVacuum.container.querySelector(".grid-cols-3")).toBeNull();
  });

  test("vacuum card shows N/A without OK when rows carry no bloatRatio, and keeps the count if any row has one", () => {
    const vacuumCaps = makeCapabilities({ maintenanceOperations: ["vacuum"] });

    // Engine with vacuum and rows without any bloatRatio -> N/A, no OK note.
    const unmeasured = panel({ data: withoutBloat(), capabilities: vacuumCaps });
    expect(unmeasured.getByTestId("tables-stat-bloat").textContent).toBe("N/A");
    expect(unmeasured.queryByText("OK")).toBeNull();
    cleanup();

    // At least one row has a bloatRatio -> keeps the measured count.
    const base = makeData();
    const partial: MonitoringData = {
      ...base,
      tables: base.tables?.map((t, i) => (i === 0 ? { ...t, bloatRatio: 25 } : { ...t, bloatRatio: undefined })),
    };
    const partialView = panel({ data: partial, capabilities: vacuumCaps });
    expect(partialView.getByTestId("tables-stat-bloat").textContent).toBe("1");
    expect(partialView.queryByText("Need")).not.toBeNull();
    cleanup();
  });

  test("no card states a figure while nothing has been read", () => {
    // `null` is what the dashboard hands the tab while the connection's declaration loads or after it failed.
    const { tables: _tables, ...notRequested } = makeData();
    for (const data of [null, notRequested as MonitoringData]) {
      for (const capabilities of [undefined, makeCapabilities()]) {
        const unread = panel({ data, capabilities, isAdmin: true });
        for (const card of ["count", "size", "bloat"]) {
          expect(unread.getByTestId(`tables-stat-${card}`).textContent).toBe("N/A");
        }
        for (const note of ["OK", "Need", "Total", "0 rows", "No tables found."]) {
          expect(unread.queryByText(note)).toBeNull();
        }
        // The note says what the database published, which nobody has asked it yet.
        expect(unread.queryByTestId("tables-maintenance-unattachable")).toBeNull();
        cleanup();
      }
    }
  });
});

describe("declared per-row operations, the typed target and the preview (spec 3.11)", () => {
  afterEach(() => {
    cleanup();
  });

  const titlesFrom = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("button"))
      .map((b) => b.getAttribute("title"))
      .filter((t): t is string => t !== null);

  const declared = makeCapabilities({ ...SYNTHETIC_ENTITY_CAPABILITIES });

  test("draws each declared per-row operation after the tab's own, in declaration order, on every row", () => {
    const { container } = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={mock(async () => true)}
        onPreviewMaintenance={mock(async () => SYNTHETIC_PREVIEW)}
        capabilities={declared}
      />,
    );

    expect(titlesFrom(container)).toEqual([
      "Analyze Table",
      "Release Object",
      "Load Object",
      "Analyze Table",
      "Release Object",
      "Load Object",
    ]);
  });

  test("a preview control is withheld where the tab was handed no way to read a preview", () => {
    const { container } = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={mock(async () => true)} capabilities={declared} />,
    );

    expect(titlesFrom(container)).toEqual(["Analyze Table", "Release Object", "Analyze Table", "Release Object"]);
  });

  test("a typed-target control sends nothing until the row's own name is typed exactly, then sends once", async () => {
    const onRunMaintenance = mock(async () => true);
    const view = render(
      <TablesTab data={makeData()} loading={false} onRunMaintenance={onRunMaintenance} capabilities={declared} />,
    );

    fireEvent.click(view.container.querySelector('button[title="Release Object"]') as HTMLButtonElement);
    const dialog = await view.findByRole("alertdialog", { name: "Release Object" });
    const input = view.getByLabelText("Type users to confirm") as HTMLInputElement;
    const confirm = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    for (const wrong of ["drop", "USERS", "Users", "public.users", " users"]) {
      fireEvent.change(input, { target: { value: wrong } });
      expect({ wrong, disabled: confirm.disabled }).toEqual({ wrong, disabled: true });
    }
    expect(onRunMaintenance).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "users" } });
    fireEvent.click(confirm);

    await waitFor(() => expect(onRunMaintenance).toHaveBeenCalledTimes(1));
    expect(onRunMaintenance).toHaveBeenCalledWith("disarm", "users", "public");
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
  });

  test("a preview control reads the preview for its row and offers the confirm button only after it and the name", async () => {
    const onRunMaintenance = mock(async () => true);
    const onPreviewMaintenance = mock(async () => SYNTHETIC_PREVIEW);
    const view = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={onRunMaintenance}
        onPreviewMaintenance={onPreviewMaintenance}
        capabilities={declared}
      />,
    );

    fireEvent.click(view.container.querySelector('button[title="Load Object"]') as HTMLButtonElement);
    const dialog = await view.findByRole("alertdialog", { name: "Load Object" });
    await waitFor(() => expect(dialog.textContent).toContain(SYNTHETIC_PREVIEW.summary));
    expect(onPreviewMaintenance).toHaveBeenCalledWith("compact", "users", "public");

    const confirm = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(view.getByLabelText("Type users to confirm"), { target: { value: "users" } });
    fireEvent.click(confirm);

    await waitFor(() => expect(onRunMaintenance).toHaveBeenCalledWith("compact", "users", "public"));
  });

  test("a refused preview offers no confirm button and sends nothing", async () => {
    const onRunMaintenance = mock(async () => true);
    const view = render(
      <TablesTab
        data={makeData()}
        loading={false}
        onRunMaintenance={onRunMaintenance}
        onPreviewMaintenance={mock(async () => SYNTHETIC_REFUSED_PREVIEW)}
        capabilities={declared}
      />,
    );

    fireEvent.click(view.container.querySelector('button[title="Load Object"]') as HTMLButtonElement);
    const dialog = await view.findByRole("alertdialog", { name: "Load Object" });
    await waitFor(() => expect(dialog.textContent).toContain(SYNTHETIC_REFUSED_PREVIEW.refusal as string));
    expect(dialog.querySelector('button[type="submit"]')).toBeNull();
    expect(onRunMaintenance).not.toHaveBeenCalled();
  });
});
