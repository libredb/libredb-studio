import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock, describe, test, expect, afterEach } from "bun:test";
import React from "react";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SessionsTab } from "@/components/monitoring/tabs/SessionsTab";
import type { ActiveSessionDetails, MonitoringData, ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { publishedEngine } from "../../helpers/planted-client-catalog";
import { PLANTED_CAPABILITY_ENGINES, packageEngineCapabilities } from "../../helpers/package-engine-capabilities";

mock.module("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  Tooltip: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  TooltipContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
}));

// Each engine's own declaration, composed from its package's record as provider-meta answers it, rather than written
// here (#1424): PostgreSQL's served record and a planted package engine's.
const postgresCaps = publishedEngine("postgres").capabilities;
const enginesWithoutKill: [string, ProviderCapabilities][] = [
  ["A planted package engine", packageEngineCapabilities(PLANTED_CAPABILITY_ENGINES.plain)],
];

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
      tableCount: 0,
      indexCount: 0,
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
    activeSessions: [
      {
        pid: 101,
        user: "admin",
        database: "db",
        state: "active",
        query: "SELECT * FROM users",
        duration: "1.2s",
        durationMs: 1200,
      },
      {
        pid: 202,
        user: "app",
        database: "db",
        state: "idle in transaction",
        query: "UPDATE users SET active = true",
        duration: "65s",
        durationMs: 65000,
        waitEventType: "Lock",
      },
    ],
  } as unknown as MonitoringData;
}

describe("SessionsTab", () => {
  afterEach(() => {
    cleanup();
  });

  test("renders skeleton when loading and data is null", () => {
    const { queryByText } = render(<SessionsTab data={null} loading onKillSession={mock(async () => true)} />);
    expect(queryByText("Sessions (")).toBeNull();
  });

  test("shows empty state when there are no active sessions", () => {
    const { queryByText } = render(
      <SessionsTab
        data={{ ...makeData(), activeSessions: [] } as MonitoringData}
        loading={false}
        onKillSession={mock(async () => true)}
      />,
    );
    expect(queryByText("No active sessions found.")).not.toBeNull();
  });

  test("renders stats and session state badges", () => {
    const { queryByText, queryAllByText } = render(
      <SessionsTab data={makeData()} loading={false} onKillSession={mock(async () => true)} />,
    );

    expect(queryByText("Sessions (2)")).not.toBeNull();
    expect(queryAllByText("Active").length).toBeGreaterThan(0);
    expect(queryByText("Idle in TX")).not.toBeNull();
    expect(queryByText("65s")).not.toBeNull();
  });

  test("shows a session's application name under its user, and marks a 10 to 60 second session apart", () => {
    const data = makeData();
    data.activeSessions = [
      {
        pid: 303,
        user: "reporter",
        database: "db",
        state: "active",
        query: "SELECT count(*) FROM orders",
        duration: "30s",
        durationMs: 30000,
        applicationName: "nightly-report",
      },
    ] as MonitoringData["activeSessions"];
    const { queryByText } = render(<SessionsTab data={data} loading={false} onKillSession={mock(async () => true)} />);

    expect(queryByText("nightly-report")).not.toBeNull();
    // Over ten seconds and under a minute: neither the quiet secondary badge nor the red one.
    const duration = queryByText("30s")!;
    expect(duration.className).toContain("text-foreground");
    expect(duration.className).not.toContain("bg-destructive");
    expect(duration.className).not.toContain("bg-secondary");
  });

  test("renders badges for idle, aborted and unknown session states", () => {
    const data = {
      ...makeData(),
      activeSessions: [
        { pid: 301, user: "a", database: "db", state: "idle", query: "", duration: "3s", durationMs: 3000 },
        {
          pid: 302,
          user: "b",
          database: "db",
          state: "idle in transaction (aborted)",
          query: "",
          duration: "4s",
          durationMs: 4000,
        },
        { pid: 303, user: "c", database: "db", state: "starting", query: "", duration: "5s", durationMs: 5000 },
      ],
    } as MonitoringData;
    const { queryByText, queryAllByText } = render(
      <SessionsTab data={data} loading={false} onKillSession={mock(async () => true)} />,
    );

    // "Idle" appears both as a stats-card title and as the idle-state badge
    expect(queryAllByText("Idle").length).toBeGreaterThan(1);
    expect(queryByText("Aborted TX")).not.toBeNull();
    expect(queryByText("starting")).not.toBeNull();
  });

  test("calls onKillSession after confirming terminate action", async () => {
    const onKillSession = mock(async () => true);
    const { getByRole, queryByText } = render(
      <SessionsTab
        data={makeData()}
        loading={false}
        onKillSession={onKillSession}
        isAdmin
        capabilities={postgresCaps}
      />,
    );

    fireEvent.click(getByRole("button", { name: "Terminate session 101" }));

    expect(queryByText("Terminate Session?")).not.toBeNull();
    const terminateButton = queryByText("Terminate");
    expect(terminateButton).not.toBeNull();
    fireEvent.click(terminateButton!);

    await waitFor(() => {
      expect(onKillSession).toHaveBeenCalledWith(101);
    });
  });

  // The dialog opens from state, with no AlertDialogTrigger for Radix to return to (#1198).
  test("cancelling the terminate dialog puts focus back on the row's kill button", async () => {
    const onKillSession = mock(async () => true);
    const { getByRole, queryByText } = render(
      <SessionsTab
        data={makeData()}
        loading={false}
        onKillSession={onKillSession}
        isAdmin
        capabilities={postgresCaps}
      />,
    );

    const killButton = getByRole("button", { name: "Terminate session 101" });
    killButton.focus();
    fireEvent.click(killButton);
    await waitFor(() => expect(queryByText("Terminate Session?")).not.toBeNull());

    fireEvent.click(getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(queryByText("Terminate Session?")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(killButton));
    expect(onKillSession).not.toHaveBeenCalled();
  });

  test("hides admin actions when isAdmin is false", () => {
    const { queryAllByRole } = render(
      <SessionsTab
        data={makeData()}
        loading={false}
        onKillSession={mock(async () => true)}
        isAdmin={false}
        capabilities={postgresCaps}
      />,
    );
    expect(queryAllByRole("button", { name: /^Terminate session/ })).toHaveLength(0);
  });
});

// The route refuses `kill` wherever the provider does not declare it, so the button is drawn only where it can
// work: for an admin, on an engine that declares `kill`, on a row the engine can end (#1424).
describe("Terminate is offered only where the server accepts it", () => {
  afterEach(() => {
    cleanup();
  });

  const terminateLabels = (capabilities: ProviderCapabilities | undefined, data: MonitoringData = makeData()) =>
    render(
      <SessionsTab
        data={data}
        loading={false}
        onKillSession={mock(async () => true)}
        isAdmin
        capabilities={capabilities}
      />,
    )
      .queryAllByRole("button", { name: /^Terminate session/ })
      .map((button) => button.getAttribute("aria-label"));

  test("an admin on PostgreSQL gets one per row", () => {
    expect(terminateLabels(postgresCaps)).toEqual(["Terminate session 101", "Terminate session 202"]);
  });

  for (const [engine, capabilities] of enginesWithoutKill) {
    test(`${engine} declares no kill, so no row gets one`, () => {
      expect(capabilities.maintenanceOperations).not.toContain("kill");
      expect(terminateLabels(capabilities)).toEqual([]);
    });
  }

  test("capabilities that have not arrived offer none", () => {
    expect(terminateLabels(undefined)).toEqual([]);
  });

  test("a list naming kill offers none while maintenance is off, as the route refuses it first", () => {
    const capabilities = { ...postgresCaps, supportsMaintenance: false };
    expect(capabilities.maintenanceOperations).toContain("kill");
    expect(terminateLabels(capabilities)).toEqual([]);
  });

  test("a row the engine says it cannot end gets none, and the others keep theirs", () => {
    const data = makeData();
    data.activeSessions![1] = { ...data.activeSessions![1], terminable: false };
    expect(terminateLabels(postgresCaps, data)).toEqual(["Terminate session 101"]);
  });
});

// One failing read costs its own panel, and the engine's own sentence reaches the user (2026-08-24).
describe("a refused activeSessions read", () => {
  // Scoped here as well as in the block above: bun:test registers a hook on the
  // enclosing describe only, so without this the first render in this block leaks into
  // the second and the control arm queries the previous test's DOM.
  afterEach(() => {
    cleanup();
  });

  const STARROCKS = "Unknown table 'information_schema.PROCESSLIST'.";

  function refused(): MonitoringData {
    const rest: MonitoringData = makeData();
    delete rest.activeSessions;
    return { ...rest, errors: { activeSessions: STARROCKS } };
  }

  test("shows the engine's own sentence instead of the empty-state copy", () => {
    const { getByTestId, queryByText } = render(
      <SessionsTab data={refused()} loading={false} onKillSession={mock(async () => true)} />,
    );

    expect(getByTestId("panel-unavailable-message").textContent).toBe(STARROCKS);
    expect(queryByText("No active sessions found.")).toBeNull();
  });

  test("an engine that answers no sessions still gets the empty state, not a failure", () => {
    const data = { ...makeData(), activeSessions: [] };
    const { queryByTestId, queryByText } = render(
      <SessionsTab data={data} loading={false} onKillSession={mock(async () => true)} />,
    );

    expect(queryByTestId("panel-unavailable")).toBeNull();
    expect(queryByText("No active sessions found.")).not.toBeNull();
  });
});

// #D48. "No active sessions found." reads as "no session is open right now", which
// misleads on an engine whose offered list is something else, such as one that lists running
// statements. Both branches are pinned so the fallback cannot quietly become the only path again.
describe("an engine whose session list is something else says so in its own words", () => {
  const DECLARED = `No statement is running (${crypto.randomUUID()}).`;

  afterEach(() => {
    cleanup();
  });

  test("prefers the provider's sessionsEmptyState over the default sentence", () => {
    const data = { ...makeData(), activeSessions: [] } as MonitoringData;
    const { queryByText } = render(
      <SessionsTab
        data={data}
        loading={false}
        onKillSession={mock(async () => true)}
        labels={{ sessionsEmptyState: DECLARED } as ProviderLabels}
      />,
    );

    expect(queryByText(DECLARED)).not.toBeNull();
    expect(queryByText("No active sessions found.")).toBeNull();
  });

  test("keeps the default sentence for a provider that declares no label", () => {
    const data = { ...makeData(), activeSessions: [] } as MonitoringData;
    const { queryByText } = render(
      <SessionsTab data={data} loading={false} onKillSession={mock(async () => true)} labels={{} as ProviderLabels} />,
    );

    expect(queryByText("No active sessions found.")).not.toBeNull();
  });

  test("a refused read still carries the failure reason, not the label", () => {
    // The label explains an absence; the failure branch explains a refusal. They are
    // different facts and the refusal wins where both could apply.
    const { getByTestId, queryByText } = render(
      <SessionsTab
        data={
          {
            ...makeData(),
            activeSessions: undefined,
            errors: { activeSessions: "permission denied" },
          } as unknown as MonitoringData
        }
        loading={false}
        onKillSession={mock(async () => true)}
        labels={{ sessionsEmptyState: DECLARED } as ProviderLabels}
      />,
    );

    expect(getByTestId("panel-unavailable-message").textContent).toBe("permission denied");
    expect(queryByText(DECLARED)).toBeNull();
  });
});

// Found in the browser on 2026-08-24 against StarRocks 3.3: the panel carried the
// engine's sentence while the four summary cards above it still read 0, and the card
// title still said "Sessions (0)". A refused read is not four zeros.
describe("the session summary never counts a refused read as zero", () => {
  afterEach(() => {
    cleanup();
  });

  const REFUSAL = "Getting analyzing error. Detail message: Unknown table 'information_schema.PROCESSLIST'.";

  function refusedData(): MonitoringData {
    const rest: MonitoringData = makeData();
    delete rest.activeSessions;
    return { ...rest, errors: { activeSessions: REFUSAL } } as MonitoringData;
  }

  test("the four summary cards read N/A", () => {
    const { getByTestId } = render(
      <SessionsTab data={refusedData()} loading={false} onKillSession={async () => true} />,
    );

    expect(getByTestId("session-stat-active").textContent).toBe("N/A");
    expect(getByTestId("session-stat-idle").textContent).toBe("N/A");
    expect(getByTestId("session-stat-in-tx").textContent).toBe("N/A");
    expect(getByTestId("session-stat-wait").textContent).toBe("N/A");
  });

  test("the card title names no count it does not have", () => {
    const { getByText } = render(<SessionsTab data={refusedData()} loading={false} onKillSession={async () => true} />);

    expect(getByText("Sessions")).not.toBeNull();
  });

  test("an answered empty list still reads 0, because no sessions is a measurement", () => {
    const data = { ...makeData(), activeSessions: [] } as MonitoringData;
    const { getByTestId, getByText } = render(
      <SessionsTab data={data} loading={false} onKillSession={async () => true} />,
    );

    expect(getByTestId("session-stat-active").textContent).toBe("0");
    expect(getByTestId("session-stat-wait").textContent).toBe("0");
    expect(getByText("Sessions (0)")).not.toBeNull();
  });
});

function listedSession(state: string, activity?: string): MonitoringData["activeSessions"] {
  return [
    {
      pid: 1,
      user: "u",
      database: "db",
      state,
      ...(activity === undefined ? {} : { activity }),
      query: "",
      duration: "1s",
      durationMs: 1000,
    },
  ] as MonitoringData["activeSessions"];
}

// The cards count `activity`, which each provider sets from its own vocabulary. The State column
// keeps the engine's word. A list that never sets `activity` is an engine that cannot classify (#1426).
describe("session cards count the classified activity, not the engine's own word", () => {
  afterEach(() => {
    cleanup();
  });

  function cards(sessions: MonitoringData["activeSessions"]) {
    const data = { ...makeData(), activeSessions: sessions } as MonitoringData;
    const view = render(<SessionsTab data={data} loading={false} onKillSession={async () => true} />);
    return {
      active: view.getByTestId("session-stat-active").textContent,
      idle: view.getByTestId("session-stat-idle").textContent,
      inTx: view.getByTestId("session-stat-in-tx").textContent,
      wait: view.getByTestId("session-stat-wait").textContent,
      text: view.container.textContent ?? "",
    };
  }

  test("MySQL Query, Sleep and Daemon count as active, idle and neither", () => {
    const result = cards([
      ...listedSession("Query", "active")!,
      ...listedSession("Sleep", "idle")!,
      ...listedSession("Daemon", "other")!,
    ]);
    expect(result).toMatchObject({ active: "1", idle: "1", inTx: "0", wait: "0" });
    expect(result.text).toContain("Query");
    expect(result.text).toContain("Sleep");
    expect(result.text).toContain("Daemon");
  });

  test("Oracle ACTIVE and INACTIVE count, and a wait class on an idle session does not", () => {
    const result = cards([
      ...listedSession("ACTIVE", "active")!,
      { ...listedSession("INACTIVE", "idle")![0], waitEventType: "Idle" },
      { ...listedSession("ACTIVE", "waiting")![0], waitEventType: "Application" },
    ]);
    expect(result).toMatchObject({ active: "1", idle: "1", inTx: "0", wait: "1" });
  });

  test("SQL Server running and sleeping count, and a finished wait on a sleeping session does not", () => {
    const result = cards([
      ...listedSession("running", "active")!,
      { ...listedSession("sleeping", "idle")![0], waitEventType: "ASYNC_NETWORK_IO" },
      ...listedSession("running", "waiting")!,
    ]);
    expect(result).toMatchObject({ active: "1", idle: "1", inTx: "0", wait: "1" });
  });

  test("a list the engine did not classify reads N/A on every card, above the rows it did return", () => {
    const result = cards(listedSession("Sleep"));
    expect(result).toMatchObject({ active: "N/A", idle: "N/A", inTx: "N/A", wait: "N/A" });
    expect(result.text).toContain("Sleep");
  });
});

// The package reads the sender from the statement's own comment; the list only shows it, as text nobody verified.
describe("who sent a session's statement", () => {
  afterEach(() => {
    cleanup();
  });

  const session = (pid: number, more: Partial<ActiveSessionDetails> = {}): ActiveSessionDetails => ({
    pid,
    user: "app",
    database: "db",
    state: "active",
    activity: "active",
    query: `select ${pid}`,
    duration: "1s",
    durationMs: 1000,
    ...more,
  });
  const agent: ActiveSessionDetails["sender"] = {
    name: "support-agent",
    part: "read_order",
    tags: [
      { key: "client.agent.id", value: "support-agent" },
      { key: "tool.name", value: "read_order" },
      { key: "trace_id", value: "0af7651916cd43dd" },
    ],
  };
  const shop: ActiveSessionDetails["sender"] = {
    name: "WarehouseShop",
    part: "NightlyReportJob",
    tags: [
      { key: "application", value: "WarehouseShop" },
      { key: "job", value: "NightlyReportJob" },
    ],
  };
  const list = (...activeSessions: ActiveSessionDetails[]) =>
    render(
      <SessionsTab
        data={{ ...makeData(), activeSessions }}
        loading={false}
        onKillSession={mock(async () => true)}
        isAdmin
        capabilities={postgresCaps}
      />,
    );
  const rowTexts = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("tbody tr"), (row) =>
      Array.from(row.querySelectorAll("td"), (cell) => cell.textContent ?? ""),
    );
  const dialogText = (view: ReturnType<typeof render>, pid: number): string => {
    fireEvent.click(view.getByRole("button", { name: `Terminate session ${pid}` }));
    return view.getByRole("alertdialog").textContent ?? "";
  };

  test("no session has a sender: no column and no line, and the list is as it was", () => {
    const { queryByText, container } = list(session(1), session(2, { state: "idle", activity: "idle" }));
    expect(queryByText("Sender")).toBeNull();
    expect(rowTexts(container).map((cells) => cells.length)).toEqual([7, 7]);
  });

  test("a sender's name and part stand in the column and on the line under the session, and a session without one has neither", () => {
    const { getByText, container } = list(session(1, { sender: agent }), session(2));
    expect(getByText("Sender").tagName).toBe("TH");
    const [named, line, unnamed, ...rest] = rowTexts(container);
    expect(rest).toEqual([]);
    expect(named?.[3]).toStartWith("support-agentread_order");
    expect(line).toHaveLength(1);
    expect(line?.[0]).toStartWith("Sender: support-agent / read_order");
    // The line has no column title above it, so what it is has to be read by everybody.
    expect(container.querySelector("tbody .sr-only")).toBeNull();
    expect(unnamed).toHaveLength(8);
    expect(unnamed?.[3]).toBe("");
  });

  test("a sender in any row draws the column, not only one in the first", () => {
    const { queryByText, container } = list(session(1), session(2, { sender: agent }));
    expect(queryByText("Sender")).not.toBeNull();
    expect(rowTexts(container).map((cells) => cells.length)).toEqual([8, 8, 1]);
  });

  test("the column is drawn from the lg width on, and the line only below it", () => {
    const { getByText, container } = list(session(1, { sender: agent }));
    const [row, line] = Array.from(container.querySelectorAll("tbody tr"));
    for (const cell of [getByText("Sender"), row?.querySelectorAll("td")[3]]) {
      expect(cell?.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "lg:table-cell"]));
    }
    expect(line?.className.split(" ")).toContain("lg:hidden");
  });

  test("an idle session says that the sender is its last statement's, in the column and on the line", () => {
    const { container } = list(session(1, { state: "idle", activity: "idle", sender: shop }));
    const [cells, line] = rowTexts(container);
    expect(cells?.[3]).toStartWith("last statementWarehouseShopNightlyReportJob");
    expect(line?.[0]).toStartWith("Sender of last statement: WarehouseShop / NightlyReportJob");
  });

  test("every tag is listed as it was written, with the words that nobody verified it", () => {
    const { container } = list(session(1, { sender: agent }));
    const said =
      "client.agent.id: support-agent\ntool.name: read_order\ntrace_id: 0af7651916cd43dd" +
      "Written in the statement by its sender. Not verified.";
    const [cells, line] = rowTexts(container);
    expect(cells?.[3]).toEndWith(said);
    expect(line?.[0]).toEndWith(said);
  });

  // A statement may hold 32 tags of 128 characters, which fill more than a screen.
  test("the words that nobody verified it stand below the tags' own scrolled box", () => {
    const { container } = list(session(1, { sender: agent }));
    const boxes = Array.from(container.querySelectorAll("pre")).filter((box) => box.textContent?.includes("trace_id"));
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box.textContent).not.toContain("Not verified.");
      expect(box.className).toContain("overflow-y-auto");
    }
  });

  test("a value with markup in it is text", () => {
    const sender = { name: "<img src=x onerror=alert(1)>", tags: [{ key: "app", value: "<b>x</b>" }] };
    const { container } = list(session(1, { sender }));
    expect(container.querySelector("td img, td b")).toBeNull();
    expect(rowTexts(container)[0]?.[3]).toContain("<img src=x onerror=alert(1)>");
  });

  test("the title and the cards count the sessions, never the lines", () => {
    const { queryByText, getByTestId } = list(
      session(1, { sender: agent }),
      session(2, { state: "idle", activity: "idle", sender: shop }),
    );
    expect(queryByText("Sessions (2)")).not.toBeNull();
    expect(getByTestId("session-stat-active").textContent).toBe("1");
    expect(getByTestId("session-stat-idle").textContent).toBe("1");
  });

  test("the dialog names the sender, the application, and says that neither is verified", () => {
    const view = list(session(1, { applicationName: "genai-toolbox/1.21.0", sender: agent }));
    expect(dialogText(view, 1)).toContain(
      "State: activeSender: support-agent / read_orderApplication name: genai-toolbox/1.21.0" +
        "The statement names its sender itself, and this is not verified. " +
        "The session may run another statement by now.This action",
    );
  });

  // A name has no blank to break at, and the dialog's buttons are as wide as its widest line.
  test("the dialog breaks a long sender and a long application name inside a word", () => {
    const view = list(
      session(1, { applicationName: "a".repeat(63), sender: { part: "J".repeat(128), tags: shop.tags } }),
    );
    dialogText(view, 1);
    for (const long of ["J".repeat(128), "a".repeat(63)]) {
      expect(within(view.getByRole("alertdialog")).getByText(long).className).toContain("[overflow-wrap:anywhere]");
    }
  });

  test("the dialog of an idle session names the sender of its last statement, and no application where there is none", () => {
    const view = list(session(1, { state: "idle", activity: "idle", sender: shop }));
    const said = dialogText(view, 1);
    expect(said).toContain("State: idleSender of last statement: WarehouseShop / NightlyReportJobThe statement");
    expect(said).not.toContain("Application name");
  });

  test("a session without a sender has the dialog it had", () => {
    const view = list(session(1, { applicationName: "puma" }), session(2, { sender: agent }));
    expect(dialogText(view, 1)).toContain("State: activeThis action will forcefully end the connection");
  });
});
