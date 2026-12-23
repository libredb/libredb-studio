import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { OverviewTab } from "@/components/monitoring/tabs/OverviewTab";
import type { MonitoringPanel, MonitoringPanelOffer } from "@/lib/db/engine-facets/types";
import { publishedEngine } from "../../helpers/planted-client-catalog";
import { flattenTree } from "@/components/object-tree/flatten";
import { storage } from "@/lib/storage";
import type { MonitoringData } from "@/lib/db/types";
import type { TimeSeriesPoint } from "@/lib/time-series-buffer";

/**
 * PostgreSQL's offer, which offers all seven panels, as its package declares it and the published catalog serves it to
 * the browser: the offer every render passes unless a test narrows it.
 */
const ALL_PANELS: MonitoringPanelOffer = publishedEngine("postgres").record.client.monitoring;

/** PostgreSQL's offer with the named panels not offered. */
const withheld = (...panels: MonitoringPanel[]): MonitoringPanelOffer => ({
  ...ALL_PANELS,
  ...Object.fromEntries(panels.map((panel) => [panel, "not-offered"])),
});

mock.module("@/components/monitoring/tabs/MetricChart", () => ({
  // A chart given a format is one of the engine's own figures: its points and its last value are drawn as text.
  MetricChart: ({
    title,
    data,
    format,
  }: {
    title: string;
    data: { timestamp: number; value: number }[];
    format?: (value: number) => string;
  }) =>
    React.createElement(
      "div",
      { "data-testid": "metric-chart" },
      format === undefined ? title : `${JSON.stringify(data)}${format(data[data.length - 1].value)}`,
    ),
}));

function makeData(): MonitoringData {
  return {
    timestamp: new Date("2026-02-15T12:00:00Z"),
    overview: {
      version: "PostgreSQL 16.3",
      uptime: "2h 5m",
      activeConnections: 8,
      maxConnections: 100,
      databaseSize: "1.8 GB",
      databaseSizeBytes: 1932735283,
      tableCount: 24,
      indexCount: 61,
    },
    performance: {
      cacheHitRatio: 95.7,
      bufferPoolUsage: 62,
      deadlocks: 1,
      checkpointWriteTime: "18ms",
    },
    slowQueries: [{ query: "SELECT 1", calls: 10, totalTime: 100, avgTime: 10, rows: 10 }],
    activeSessions: [
      {
        pid: 1,
        user: "admin",
        database: "db",
        state: "active",
        activity: "active",
        query: "SELECT 1",
        duration: "1s",
        durationMs: 1000,
      },
      {
        pid: 2,
        user: "app",
        database: "db",
        state: "idle",
        activity: "idle",
        query: "",
        duration: "2s",
        durationMs: 2000,
      },
    ],
  } as unknown as MonitoringData;
}

function makeHistory(): TimeSeriesPoint<MonitoringData>[] {
  return [
    { timestamp: new Date("2026-02-15T12:00:00Z"), data: makeData() },
    {
      timestamp: new Date("2026-02-15T12:01:00Z"),
      data: { ...makeData(), overview: { ...makeData().overview, activeConnections: 12 } } as MonitoringData,
    },
  ] as unknown as TimeSeriesPoint<MonitoringData>[];
}

describe("OverviewTab", () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem("libredb_threshold_config");
  });

  test("uses saved monitoring thresholds and falls back for missing metrics", () => {
    const data = makeData();
    const { getByText, rerender } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const connectionCard = () => getByText("Connections").closest('[data-slot="card"]')!;
    const cacheCard = () => getByText("Cache Hit").closest('[data-slot="card"]')!;
    expect(connectionCard().className).toContain("border-hue-green");
    expect(cacheCard().className).toContain("border-hue-green");

    storage.saveThresholdConfig([
      { metric: "connectionPercent", warning: 5, critical: 7, direction: "above", label: "Connections" },
      { metric: "cacheHitRatio", warning: 99, critical: 97, direction: "below", label: "Cache" },
    ]);
    rerender(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(connectionCard().className).toContain("border-hue-red");
    expect(cacheCard().className).toContain("border-hue-red");

    storage.saveThresholdConfig([]);
    rerender(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(connectionCard().className).toContain("border-hue-green");
    expect(cacheCard().className).toContain("border-hue-green");
  });

  test("does not grade missing readings at saved boundaries", () => {
    storage.saveThresholdConfig([
      { metric: "connectionPercent", warning: 0, critical: 0, direction: "above", label: "Connections" },
      { metric: "cacheHitRatio", warning: 100, critical: 100, direction: "below", label: "Cache" },
    ]);
    const base = makeData();
    const data = {
      ...base,
      overview: { ...base.overview, maxConnections: 0 },
      performance: { ...base.performance, cacheHitRatio: undefined },
    } as MonitoringData;
    const { getByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(getByText("Connections").closest('[data-slot="card"]')!.className).toContain("border-hue-green");
    expect(getByText("Cache Hit").closest('[data-slot="card"]')!.className).toContain("border-hue-green");
  });

  test("renders skeleton while loading without data", () => {
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={null} loading />);
    expect(queryByText("Connections")).toBeNull();
  });

  test("renders key overview cards and quick stats", () => {
    const { queryByText, container } = render(<OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} />);
    expect(queryByText("PostgreSQL 16.3")).not.toBeNull();
    expect(queryByText("2h 5m")).not.toBeNull();
    expect(container.textContent).toContain("8/100");
    expect(queryByText("8% used")).not.toBeNull();
    expect(queryByText("24")).not.toBeNull();
    expect(queryByText("61 indexes")).not.toBeNull();
    expect(queryByText("Quick Stats")).not.toBeNull();
  });

  // An engine with no connection pool reports maxConnections 0, which means "no
  // limit published" rather than "no capacity" - Apache Druid and, per its own
  // comment, SQL Server both do. Dividing by it used to render the literal
  // "NaN% used" and an NaN-width progress bar.
  test("reports no limit instead of NaN when the engine publishes no connection ceiling", () => {
    const base = makeData();
    const { queryByText, container } = render(
      <OverviewTab
        offer={ALL_PANELS}
        data={{ ...base, overview: { ...base.overview, activeConnections: 3, maxConnections: 0 } } as MonitoringData}
        loading={false}
      />,
    );

    expect(container.textContent).not.toContain("NaN");
    expect(queryByText("no limit published")).not.toBeNull();
    // The count is still shown; only the meaningless share is withheld.
    expect(container.textContent).toContain("3");
    expect(container.textContent).not.toContain("3/0");
  });

  // `DatabaseOverview.activeConnections` is optional: ScyllaDB has no
  // `system_views` keyspace to read it from, and a Cassandra role denied that grant
  // has nothing to report either. The fixture DELETES the key rather than setting it
  // to `undefined` in place, so a rendering check that only tested "unknown" would
  // still fail here if it read the key some other way.
  test("reports unmeasured active connections as not published instead of a fabricated 0", () => {
    const base = makeData();
    const overview = { ...base.overview } as Record<string, unknown>;
    delete overview.activeConnections;
    const data = { ...base, overview } as unknown as MonitoringData;

    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const card = queryByText("Connections")!.closest('[data-slot="card"]')!;

    expect(card.textContent).toContain("N/A");
    expect(card.textContent).toContain("not published");
    // No fabricated measurement: no denominator, no bar, no usage percentage.
    expect(card.textContent).not.toContain("/100");
    expect(card.textContent).not.toContain("% used");
    expect(card.querySelectorAll('[data-slot="progress"]').length).toBe(0);
    // The figure itself, exactly: "N/A" alone, greyed to say it is not a reading.
    // The muted class sits in a one-line ternary on the same JSX attribute as the
    // present-count arm, so line coverage cannot tell the two apart - only this
    // assertion and its twin below can.
    const figure = card.querySelector('[data-slot="card-content"] > div')!;
    expect(figure.textContent).toBe("N/A");
    expect(figure.className).toContain("text-muted-foreground");
    // Absence is not a fault: nothing red or yellow on the card.
    expect(card.className).not.toContain("red");
    expect(card.className).not.toContain("yellow");
  });

  // The other half of the same distinction, pinned so the two inputs cannot be
  // collapsed again: an engine that measured zero open connections keeps today's
  // rendering, denominator and usage share included.
  test("keeps a measured zero active connection count rendering as a real zero", () => {
    const base = makeData();
    const data = { ...base, overview: { ...base.overview, activeConnections: 0 } } as MonitoringData;

    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const card = queryByText("Connections")!.closest('[data-slot="card"]')!;

    expect(card.textContent).toContain("0/100");
    expect(card.textContent).toContain("0% used");
    expect(card.textContent).not.toContain("not published");
    // The figure reads "0/100" and nothing else - no "N/A" anywhere in it - and it
    // is NOT greyed out. A falsy test in place of the `=== undefined` one would
    // grey a measured zero into looking like the absence above while every other
    // assertion here still passed, which is the whole distinction collapsing in
    // silence.
    const figure = card.querySelector('[data-slot="card-content"] > div')!;
    expect(figure.textContent).toBe("0/100");
    expect(figure.className).not.toContain("text-muted-foreground");
  });

  // Same rule as the cache/buffer/deadlock trends in PerformanceTab: a missing
  // reading is dropped from the series rather than plotted as a floor of zero.
  test("drops a history sample with no published connection count from the trend", () => {
    const base = makeData();
    const overview = { ...base.overview } as Record<string, unknown>;
    delete overview.activeConnections;
    const history = [
      { timestamp: new Date("2026-02-15T12:00:00Z"), data: { ...base, overview } },
      { timestamp: new Date("2026-02-15T12:01:00Z"), data: { ...base, overview } },
    ] as unknown as TimeSeriesPoint<MonitoringData>[];

    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={base} loading={false} history={history} />);

    // Both samples were dropped, so there is nothing to chart.
    expect(queryByText("Connection Trend")).toBeNull();
  });

  // Absence must not be displayed as a measured 0%, and must not be scored as the
  // critical cache fault that a real 0 would be.
  test("withholds the cache ratio card's percentage and rating when the engine cannot measure one", () => {
    const base = makeData();
    const { queryByText, container } = render(
      <OverviewTab
        offer={ALL_PANELS}
        data={{ ...base, performance: { ...base.performance, cacheHitRatio: undefined } } as MonitoringData}
        loading={false}
      />,
    );

    expect(container.textContent).not.toContain("0.0%");
    expect(queryByText("Poor")).toBeNull();
  });

  test("renders connection trend when history has enough points", () => {
    const { queryByText, queryByTestId } = render(
      <OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} history={makeHistory()} />,
    );
    expect(queryByText("Connection Trend")).not.toBeNull();
    expect(queryByTestId("metric-chart")).not.toBeNull();
  });

  test("labels cache hit ratio between 80 and 90 as Good", () => {
    const data = { ...makeData(), performance: { ...makeData().performance, cacheHitRatio: 85 } } as MonitoringData;
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(queryByText("Good")).not.toBeNull();
  });

  test("labels cache hit ratio below 80 as Needs tuning", () => {
    const data = { ...makeData(), performance: { ...makeData().performance, cacheHitRatio: 72 } } as MonitoringData;
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(queryByText("Needs tuning")).not.toBeNull();
  });

  test("renders the measured cache hit ratio with a bar and a rating", () => {
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} />);
    const card = queryByText("Cache Hit")!.closest('[data-slot="card"]')!;
    expect(card.textContent).toContain("95.7%");
    expect(card.querySelectorAll('[data-slot="progress"]').length).toBe(1);
    expect(queryByText("Excellent")).not.toBeNull();
  });

  test("reports an unmeasured cache hit ratio as unavailable instead of 0.0%", () => {
    const data = { ...makeData(), performance: { bufferPoolUsage: 62, deadlocks: 0 } } as MonitoringData;
    const { queryByText, container } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    // The card, its title and the 4-card grid all stay put.
    expect(queryByText("Cache Hit")).not.toBeNull();
    expect(container.querySelectorAll('[data-slot="card"]').length).toBe(6);

    const card = queryByText("Cache Hit")!.closest('[data-slot="card"]')!;
    expect(card.textContent).toContain("N/A");
    expect(card.textContent).toContain("Not measured");
    // No fabricated measurement: no percentage, no bar, no rating.
    expect(card.textContent).not.toContain("%");
    expect(card.querySelectorAll('[data-slot="progress"]').length).toBe(0);
    expect(queryByText("Excellent")).toBeNull();
    expect(queryByText("Good")).toBeNull();
    expect(queryByText("Needs tuning")).toBeNull();
    // Absence is not a fault: nothing red or yellow on the card.
    expect(card.className).not.toContain("red");
    expect(card.className).not.toContain("yellow");
  });
  // Trino publishes no `bufferPoolUsage` because it holds no buffer pool ("it holds no
  // pages", libredb-studio-plugins/providers/trino/src/introspect.ts), Cassandra and SQLite omit it too. Rendering that
  // absence as "0%" with an empty bar claimed a measurement none of them made.
  test("reports an unmeasured buffer pool as unavailable instead of 0%", () => {
    const base = makeData();
    const data = {
      ...base,
      performance: { ...base.performance, bufferPoolUsage: undefined },
    } as MonitoringData;
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const card = queryByText("Performance")!.closest('[data-slot="card"]')!;

    expect(card.textContent).toContain("N/A");
    expect(card.textContent).toContain("Not measured");
    // No fabricated reading: no percentage and no bar for a pool that does not exist.
    expect(card.textContent).not.toContain("0%");
    expect(card.querySelectorAll('[data-slot="progress"]').length).toBe(0);
  });

  // The other half of the same distinction, pinned so the two inputs cannot be
  // collapsed again: an engine that measured its pool at 0 keeps today's rendering.
  test("keeps a measured zero buffer pool rendering as 0% with its bar", () => {
    const base = makeData();
    const data = { ...base, performance: { ...base.performance, bufferPoolUsage: 0 } } as MonitoringData;
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const card = queryByText("Performance")!.closest('[data-slot="card"]')!;

    expect(card.textContent).toContain("0%");
    expect(card.textContent).not.toContain("Not measured");
    expect(card.querySelectorAll('[data-slot="progress"]').length).toBe(1);
  });

  // An engine that takes no locks has no deadlocks to count - Trino says so in as
  // many words. The badge 0 in the healthy `secondary` variant read as a clean bill
  // of health for a counter nobody kept.
  test("reports unmeasured deadlocks as unavailable instead of a healthy zero", () => {
    const base = makeData();
    const data = { ...base, performance: { ...base.performance, deadlocks: undefined } } as MonitoringData;
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const row = queryByText("Deadlocks")!.parentElement!;

    expect(row.textContent).toContain("N/A");
    expect(row.textContent).not.toContain("0");
    // Absence is not health: the badge must not wear the healthy fill.
    expect(row.querySelector('[data-slot="badge"]')!.className).not.toContain("bg-secondary");
  });

  test("keeps a measured zero deadlock count rendering as a healthy 0", () => {
    const base = makeData();
    const data = { ...base, performance: { ...base.performance, deadlocks: 0 } } as MonitoringData;
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    const row = queryByText("Deadlocks")!.parentElement!;

    const badge = row.querySelector('[data-slot="badge"]')!;
    expect(badge.textContent).toBe("0");
    expect(badge.className).toContain("bg-secondary");
  });
});

// A refused overview read replaces this panel only; the other tabs still render (2026-08-24).
describe("a refused overview read", () => {
  // Scoped here as well as in the block above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  const REFUSAL = "SELECT command denied to user 'reader' for table 'global_status'";

  test("shows the engine's own sentence in place of the cards", () => {
    const rest: MonitoringData = makeData();
    delete rest.overview;
    const data = { ...rest, errors: { overview: REFUSAL } } as MonitoringData;
    const { getByTestId, queryByText } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    expect(getByTestId("panel-unavailable-message").textContent).toBe(REFUSAL);
    expect(queryByText("Connections")).toBeNull();
  });

  test("an overview that answered renders the cards, with no failure panel", () => {
    const { queryByTestId, queryByText } = render(<OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} />);

    expect(queryByTestId("panel-unavailable")).toBeNull();
    expect(queryByText("Connections")).not.toBeNull();
  });
});

// Found in the browser on 2026-08-24 against StarRocks 3.3, on the build that made a
// failing read cost its own panel: the Overview tab rendered, and Quick Stats claimed
// "Active 0 / Idle 0" for an `activeSessions` read the engine had REFUSED. That is the
// fabricated zero D17 removed from the connection count, in a second place.
describe("Quick Stats never counts a refused read as zero", () => {
  afterEach(() => {
    cleanup();
  });

  const REFUSAL = "Getting analyzing error. Detail message: Unknown table 'information_schema.PROCESSLIST'.";

  test("a refused activeSessions read reads N/A rather than 0", () => {
    const rest: MonitoringData = makeData();
    delete rest.activeSessions;
    const data = { ...rest, errors: { activeSessions: REFUSAL } } as MonitoringData;
    const { getByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    expect(getByTestId("quick-stat-active").textContent).toBe("N/A");
    expect(getByTestId("quick-stat-idle").textContent).toBe("N/A");
  });

  test("a refused slowQueries read reads N/A rather than 0", () => {
    const rest: MonitoringData = makeData();
    delete rest.slowQueries;
    const data = { ...rest, errors: { slowQueries: "SLOWLOG is disabled" } } as MonitoringData;
    const { getByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    expect(getByTestId("quick-stat-slow-queries").textContent).toBe("N/A");
  });

  test("an answered empty list still reads 0, because zero sessions is a measurement", () => {
    const data = { ...makeData(), activeSessions: [], slowQueries: [] } as MonitoringData;
    const { getByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    expect(getByTestId("quick-stat-active").textContent).toBe("0");
    expect(getByTestId("quick-stat-idle").textContent).toBe("0");
    expect(getByTestId("quick-stat-slow-queries").textContent).toBe("0");
  });
});

/**
 * Both lists this card reads are capped: `slowQueryLimit = 10` and `sessionLimit = 50` in
 * src/lib/db/base-provider.ts, and MonitoringDashboard overrides neither. This is the shape
 * the card receives from any server past both ceilings - ten slow queries, fifty sessions -
 * and the session split is deliberately lopsided so 29 and 21 are distinctive strings, while
 * their sum being exactly the ceiling is the point: the two badges partition one truncated
 * list, they do not count the server.
 */
function atCap(): MonitoringData {
  return {
    ...makeData(),
    slowQueries: Array.from({ length: 10 }, (_, i) => ({
      query: `SELECT ${i} FROM t`,
      calls: 7,
      totalTime: 1750,
      avgTime: 250,
      rows: 5,
    })),
    activeSessions: Array.from({ length: 50 }, (_, i) => ({
      pid: 100 + i,
      user: "app",
      database: "db",
      state: i < 29 ? "active" : "idle",
      activity: i < 29 ? "active" : "idle",
      query: "SELECT 1",
      duration: "1s",
      durationMs: 1000,
    })),
  } as unknown as MonitoringData;
}

// The other half of the rule the block above pins. A refused read was already an absence
// rather than a zero, but a list that ANSWERED still had its length published as a count:
// "Slow Queries" read 10 on a server holding 59 digests, and "Active" plus "Idle" split one
// 50-row sample under labels that read as the server's session totals. Same defect as #515 in
// QueriesTab.tsx, three more times, and the fix is that file's vocabulary: every figure is
// stated as a property of the listed rows.
describe("Quick Stats publishes no cap-bounded figure as a count", () => {
  afterEach(() => {
    cleanup();
  });

  // The row is <span>{label}</span><Badge>{value}</Badge>, so the row's own text is the
  // whole claim - label and figure together, which is the thing that has to stay honest.
  const claim = (el: HTMLElement): string => el.closest("div")!.textContent ?? "";

  test("each figure is labelled with the rows it counts, and no unscoped label survives", () => {
    const { getByTestId, queryByText } = render(<OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} />);

    expect(claim(getByTestId("quick-stat-slow-queries"))).toBe("Listed slow queries1");
    expect(claim(getByTestId("quick-stat-active"))).toBe("Active of listed sessions1");
    expect(claim(getByTestId("quick-stat-idle"))).toBe("Idle of listed sessions1");

    // Exact matches, so none of these can be satisfied by the longer labels asserted above.
    expect(queryByText("Slow Queries")).toBeNull();
    expect(queryByText("Active")).toBeNull();
    expect(queryByText("Idle")).toBeNull();
  });

  test("a saturated payload states the ceiling as a property of the listed rows", () => {
    const data = atCap();
    const { getByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    expect(claim(getByTestId("quick-stat-slow-queries"))).toBe("Listed slow queries10");
    expect(claim(getByTestId("quick-stat-active"))).toBe("Active of listed sessions29");
    expect(claim(getByTestId("quick-stat-idle"))).toBe("Idle of listed sessions21");

    // The two session figures share one bounded list, which is why neither may be read as a
    // server total: they add up to the sample, and this fixture has saturated it at the 50
    // `sessionLimit` allows.
    expect(data.activeSessions!.length).toBe(50);
    const total =
      Number(getByTestId("quick-stat-active").textContent) + Number(getByTestId("quick-stat-idle").textContent);
    expect(total).toBe(50);
  });
});

// #1089 7.1 and 4.7: `tableCount` is a required number, so a provider whose count covers
// only part of the engine, as a key-value store's does for a user who is not root, says so in
// `tableCountSampledFrom`. The card then draws the floor the object tree draws for a sampled
// folder, in the same words: `N+`, and "At least N: counted from <sentence>".
describe("the Tables card of a count that is a floor", () => {
  afterEach(() => {
    cleanup();
  });

  const SCOPE = "the ranges user reader may read: /app/ (prefix), /config/a";

  const floorOf = (tableCount: number, tableCountSampledFrom: string): MonitoringData => {
    const base = makeData();
    return { ...base, overview: { ...base.overview, tableCount, tableCountSampledFrom } } as MonitoringData;
  };

  const tablesCard = (getByText: (text: string) => HTMLElement) =>
    getByText("Tables").closest('[data-slot="card"]') as HTMLElement;

  test("renders N+ and says what the count was taken from", () => {
    const { getByText, getByTestId, queryByText } = render(
      <OverviewTab offer={ALL_PANELS} data={floorOf(7, SCOPE)} loading={false} />,
    );

    expect(queryByText("7+")).not.toBeNull();
    expect(queryByText("7")).toBeNull();
    expect(getByTestId("overview-table-count-scope").textContent).toBe(`At least 7: counted from ${SCOPE}`);
    expect(tablesCard(getByText).textContent).toBe(`Tables7+At least 7: counted from ${SCOPE}61 indexes`);
  });

  test("writes a floor of a thousand or more as the tree's floor badge writes it, digits grouped", () => {
    // The tree's own badge and title for the same sampled count, so the two surfaces are compared
    // with each other rather than each with a copy of the other's format.
    const [folder] = flattenTree({
      kinds: [{ id: "prefix", role: "relation", label: "Key Prefix", labelPlural: "Key Prefixes" }],
      containerDepth: 0,
      containers: [],
      expanded: new Set<string>(),
      counts: { "": { prefix: { count: 401_440, sampledFrom: SCOPE } } },
      objects: {},
      details: {},
      readsColumns: true,
    });
    const { badge, badgeTitle } = folder;
    if (badge === undefined || badgeTitle === undefined) throw new Error("the tree drew no floor for a sampled count");
    expect(badge).toBe("401,440+");

    const { getByText, getByTestId } = render(
      <OverviewTab offer={ALL_PANELS} data={floorOf(401_440, SCOPE)} loading={false} />,
    );

    expect(getByTestId("overview-table-count-scope").textContent).toBe(badgeTitle);
    expect(tablesCard(getByText).textContent).toBe(`Tables${badge}${badgeTitle}61 indexes`);
  });

  test("marks the floor on the field's presence, as the tree does, so an empty sentence is still a floor", () => {
    // `isCountSampled` asks for the FIELD and not for a filled one, and so does this card: a
    // provider that sets the field is saying the number is not the whole count, and drawing it
    // as exact would repeat the claim the field exists to withdraw.
    const { queryByText } = render(<OverviewTab offer={ALL_PANELS} data={floorOf(7, "")} loading={false} />);

    expect(queryByText("7+")).not.toBeNull();
  });

  test("an overview without the field renders the card exactly as it always has", () => {
    const { getByText, queryByTestId } = render(<OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} />);

    expect(tablesCard(getByText).textContent).toBe("Tables2461 indexes");
    expect(queryByTestId("overview-table-count-scope")).toBeNull();
  });

  test("an overview without the field writes a count of a thousand or more in raw digits, as it always has", () => {
    // The digit grouping is the floor's alone. Below 1,000 a grouped count and a raw one are the same
    // text, so only a count this size shows that every other provider's card still renders as before.
    const base = makeData();
    const data = { ...base, overview: { ...base.overview, tableCount: 401_440 } } as MonitoringData;
    const { getByText, queryByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);

    expect(tablesCard(getByText).textContent).toBe("Tables40144061 indexes");
    expect(queryByTestId("overview-table-count-scope")).toBeNull();
  });
});

describe("Quick Stats counts classified sessions", () => {
  afterEach(() => {
    cleanup();
  });

  test("MySQL-shaped rows count from activity, and the raw command stays off the cards", () => {
    const data = {
      ...makeData(),
      activeSessions: [
        {
          pid: 1,
          user: "u",
          database: "db",
          state: "Query",
          activity: "active",
          query: "",
          duration: "1s",
          durationMs: 1,
        },
        {
          pid: 2,
          user: "u",
          database: "db",
          state: "Sleep",
          activity: "idle",
          query: "",
          duration: "1s",
          durationMs: 1,
        },
      ],
    } as MonitoringData;
    const { getByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(getByTestId("quick-stat-active").textContent).toBe("1");
    expect(getByTestId("quick-stat-idle").textContent).toBe("1");
  });

  test("a list the engine did not classify reads N/A rather than 0", () => {
    const data = {
      ...makeData(),
      activeSessions: [{ pid: 1, user: "u", database: "db", state: "Sleep", query: "", duration: "1s", durationMs: 1 }],
    } as MonitoringData;
    const { getByTestId } = render(<OverviewTab offer={ALL_PANELS} data={data} loading={false} />);
    expect(getByTestId("quick-stat-active").textContent).toBe("N/A");
    expect(getByTestId("quick-stat-idle").textContent).toBe("N/A");
  });
});

describe("OverviewTab draws only the panels the engine offers (FND-4)", () => {
  afterEach(() => {
    cleanup();
  });

  test("draws no cache or performance figure where the engine does not offer performance", () => {
    const data = { ...makeData(), performance: undefined } as MonitoringData;
    const view = render(<OverviewTab offer={withheld("performance")} data={data} loading={false} />);

    expect(view.queryByText("Cache Hit")).toBeNull();
    expect(view.queryByText("Performance")).toBeNull();
    expect(view.queryByText("Buffer Pool")).toBeNull();
    expect(view.queryByText("Deadlocks")).toBeNull();
    expect(view.queryByText("Connections")).not.toBeNull();
    expect(view.queryByText("Quick Stats")).not.toBeNull();
  });

  test("draws no quick stat of a panel the engine does not offer, and no Quick Stats card when it offers neither", () => {
    const noSlow = render(
      <OverviewTab
        offer={withheld("slowQueries")}
        data={{ ...makeData(), slowQueries: undefined } as MonitoringData}
        loading={false}
      />,
    );
    expect(noSlow.queryByTestId("quick-stat-slow-queries")).toBeNull();
    expect(noSlow.queryByText("Listed slow queries")).toBeNull();
    expect(noSlow.queryByTestId("quick-stat-active")).not.toBeNull();
    cleanup();

    const noSessions = render(
      <OverviewTab
        offer={withheld("activeSessions")}
        data={{ ...makeData(), activeSessions: undefined } as MonitoringData}
        loading={false}
      />,
    );
    expect(noSessions.queryByTestId("quick-stat-active")).toBeNull();
    expect(noSessions.queryByTestId("quick-stat-idle")).toBeNull();
    expect(noSessions.queryByTestId("quick-stat-slow-queries")).not.toBeNull();
    cleanup();

    const neither = render(
      <OverviewTab
        offer={withheld("slowQueries", "activeSessions")}
        data={{ ...makeData(), slowQueries: undefined, activeSessions: undefined } as MonitoringData}
        loading={false}
      />,
    );
    expect(neither.queryByText("Quick Stats")).toBeNull();
    expect(neither.queryByText("Performance")).not.toBeNull();
    cleanup();

    const overviewOnly = render(
      <OverviewTab
        offer={withheld("performance", "slowQueries", "activeSessions", "tables", "indexes", "storage")}
        data={{ timestamp: new Date(), overview: makeData().overview } as MonitoringData}
        loading={false}
      />,
    );
    expect(overviewOnly.queryByText("Quick Stats")).toBeNull();
    expect(overviewOnly.queryByText("Performance")).toBeNull();
    expect(overviewOnly.queryByText("DB Size")).not.toBeNull();
  });
});

// #3851: an engine whose state is not a database size and a table count states its own figures.
describe("the engine's own figures", () => {
  afterEach(() => {
    cleanup();
  });

  type Metrics = NonNullable<NonNullable<MonitoringData["overview"]>["metrics"]>;

  const withMetrics = (metrics: Metrics): MonitoringData => {
    const base = makeData();
    return { ...base, overview: { ...base.overview, metrics } } as MonitoringData;
  };

  const historyOf = (...readings: MonitoringData[]) =>
    readings.map((data, at) => ({ timestamp: at * 1000, data })) as TimeSeriesPoint<MonitoringData>[];

  const cardOf = (label: HTMLElement) => label.closest('[data-slot="card"]') as HTMLElement;

  test("draws a card for each, in their order and units, in place of the size and the tables", () => {
    const { getByText, queryByText, getAllByTestId } = render(
      <OverviewTab
        offer={ALL_PANELS}
        data={withMetrics([
          { id: "waiting", label: "Messages ready", value: 12345, unit: "count" },
          { id: "rate", label: "Publish rate", value: 2.5, unit: "per-second" },
          { id: "nodes", label: "Nodes running", value: "2 of 3", detail: "Not running: node-c" },
        ])}
        loading={false}
      />,
    );

    expect(getAllByTestId("overview-metric").map((card) => card.textContent)).toEqual([
      "Messages ready12,345",
      "Publish rate2.5/s",
      "Nodes running2 of 3Not running: node-c",
    ]);
    expect(queryByText("DB Size")).toBeNull();
    expect(queryByText("Tables")).toBeNull();
    expect(queryByText("61 indexes")).toBeNull();
    // The connections and the panels the engine offers keep their cards.
    expect(getByText("Connections")).not.toBeNull();
    expect(getByText("Cache Hit")).not.toBeNull();
  });

  test("an engine that states none keeps the size and the tables, and one that published none has no card in their place", () => {
    const { getByText, queryByText, queryAllByTestId, rerender } = render(
      <OverviewTab offer={ALL_PANELS} data={makeData()} loading={false} />,
    );
    expect(getByText("DB Size")).not.toBeNull();
    expect(getByText("Tables")).not.toBeNull();
    expect(queryAllByTestId("overview-metric")).toEqual([]);

    rerender(<OverviewTab offer={ALL_PANELS} data={withMetrics([])} loading={false} />);
    expect(queryByText("DB Size")).toBeNull();
    expect(queryByText("Tables")).toBeNull();
    expect(queryAllByTestId("overview-metric")).toEqual([]);
  });

  test("shows the status the engine gave in colour, and in a word where it needs a person", () => {
    const { getByText } = render(
      <OverviewTab
        offer={ALL_PANELS}
        data={withMetrics([
          { id: "a", label: "Alarm", value: "None", status: "ok" },
          { id: "b", label: "Memory used", value: 85, unit: "percent", status: "warning" },
          { id: "c", label: "Free disk", value: 0, unit: "bytes", status: "critical" },
          { id: "d", label: "Queues", value: 0, unit: "count" },
        ])}
        loading={false}
      />,
    );

    const card = (label: string) => cardOf(getByText(label));
    expect(card("Alarm").className).toContain("border-hue-green");
    expect(card("Alarm").textContent).toBe("AlarmNone");
    expect(card("Memory used").className).toContain("border-hue-yellow");
    expect(card("Memory used").textContent).toBe("Memory usedWarning85%");
    expect(card("Free disk").className).toContain("border-hue-red");
    expect(card("Free disk").textContent).toBe("Free diskCritical0 B");
    expect(card("Queues").className).not.toContain("border-hue");
    expect(card("Queues").textContent).toBe("Queues0");
  });

  test("follows each numeric figure by its id over the page's history, and drops the readings without it", () => {
    const reading = (metrics: Metrics) => withMetrics(metrics);
    const latest = reading([
      { id: "waiting", label: "Messages ready", value: 3, unit: "count" },
      { id: "rate", label: "Publish rate", value: 9, unit: "per-second" },
      { id: "nodes", label: "Nodes running", value: "3 of 3" },
    ]);
    const { getAllByTestId } = render(
      <OverviewTab
        offer={ALL_PANELS}
        data={latest}
        loading={false}
        history={historyOf(
          reading([{ id: "waiting", label: "Ready", value: 1, unit: "count" }]),
          { timestamp: new Date(0) } as MonitoringData,
          reading([{ id: "rate", label: "Publish rate", value: "not known" }]),
          latest,
        )}
      />,
    );

    // The rate has one numeric reading and the nodes are a text, so neither has a trend.
    expect(getAllByTestId("overview-metric-trend").map((card) => card.textContent)).toEqual([
      'Messages ready[{"timestamp":0,"value":1},{"timestamp":3000,"value":3}]3',
    ]);
  });

  test("writes a trend in its figure's unit, and draws none for a figure that is a text now", () => {
    const reading = (disk: number, memory: number | string) =>
      withMetrics([
        { id: "disk", label: "Disk free", value: disk, unit: "bytes" },
        typeof memory === "number"
          ? { id: "memory", label: "Memory used", value: memory, unit: "percent" }
          : { id: "memory", label: "Memory used", value: memory },
      ]);
    const latest = reading(1536, "not known");
    const { getAllByTestId } = render(
      <OverviewTab
        offer={ALL_PANELS}
        data={latest}
        loading={false}
        history={historyOf(reading(1024, 40), reading(1024, 41), latest)}
      />,
    );
    expect(getAllByTestId("overview-metric-trend").map((card) => card.textContent)).toEqual([
      'Disk free[{"timestamp":0,"value":1024},{"timestamp":1000,"value":1024},{"timestamp":2000,"value":1536}]1.5 KB',
    ]);
  });
});
