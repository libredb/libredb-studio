import "../../setup-dom";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";

mock.module("@/components/admin/tabs/OverviewTab", () => ({
  OverviewTab: ({ user }: { user?: { username?: string } | null }) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement(
      "div",
      { "data-testid": "overview-tab" },
      `OverviewTab${user?.username ? ` - ${user.username}` : ""}`,
    );
  },
}));

import { afterEach, beforeEach, describe, expect, test, mock as bunMock } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import React from "react";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../../helpers/mock-fetch";

const { default: AdminOverviewPage } = await import("@/app/admin/overview/page");

const AUTH_ME = {
  json: {
    authenticated: true,
    user: { username: "admin", role: "admin" },
  },
};

const DISCOVERY = {
  json: {
    discovery: {
      platform: "caprover",
      state: "ok",
      message: "Discovery is running",
      generatedAt: "2026-10-04T12:00:00.000Z",
      checkedAt: "2026-10-04T12:00:10.000Z",
      error: null,
      connected: [{ name: "pgtest (PostgreSQL)", type: "postgres" }],
      skipped: [],
    },
    kubernetesDiscovery: null,
    transport: { plainHttp: false, cookieSecureOff: false },
  },
};

const SEED_SOURCES = {
  json: {
    sources: [
      {
        source: "SEED_CONFIG_PATH",
        location: "/app/config/seed-connections.yaml",
        state: "ok",
        checkedAt: "2026-10-05T09:00:00.000Z",
        error: null,
        connected: [{ id: "reporting", name: "Reporting", type: "postgres" }],
        skipped: [],
        notes: [],
        unavailable: [],
      },
    ],
  },
};

const GOVERNANCE = {
  json: {
    governance: {
      source: "postgres",
      schema: "bridge",
      contract: { supported: [1], published: [1], active: 1 },
      freshness: "ok",
      snapshot: { loadedAt: "2026-10-15T08:00:00.000Z", ageMs: 4000 },
      lastError: null,
      admittedConnections: 2,
      skipped: [],
      keyringKids: ["kid-0123456789abcdef"],
      canary: { "kid-0123456789abcdef": "ok" },
      settings: [{ key: "ai.enabled", source: "default" }],
      ignoredSettings: [],
      listener: {
        state: "listening",
        since: "2026-10-15T07:59:00.000Z",
        heldMs: 64_000,
        lastNotificationAt: null,
      },
      sink: { queued: 0, dropped: 0, rejected: 0, lastFlushAt: null, backingOff: false, lastSqlstate: null },
    },
  },
};

describe("AdminOverviewPage", () => {
  let fetchMock: ReturnType<typeof mockGlobalFetch>;

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  beforeEach(() => {
    fetchMock = mockGlobalFetch({ "/api/auth/me": AUTH_ME });
  });

  test("renders overview content and passes fetched user", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminOverviewPage />);
    });

    expect(renderResult!.getByTestId("admin-content-overview")).not.toBeNull();

    await waitFor(() => {
      expect(renderResult!.getByTestId("overview-tab").textContent).toContain("admin");
    });
  });

  test("renders the discovery card, then the seed sources card, then the overview tab", async () => {
    mockGlobalFetch({
      "/api/auth/me": AUTH_ME,
      "/api/admin/discovery": DISCOVERY,
      "/api/admin/seed-sources": SEED_SOURCES,
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminOverviewPage />);
    });

    await renderResult!.findByTestId("platform-discovery-card");
    await renderResult!.findByTestId("seed-sources-card");
    const order = Array.from(
      renderResult!.container.querySelectorAll(
        '[data-testid="platform-discovery-card"], [data-testid="seed-sources-card"], [data-testid="overview-tab"]',
      ),
    ).map((element) => element.getAttribute("data-testid"));

    expect(order).toEqual(["platform-discovery-card", "seed-sources-card", "overview-tab"]);
  });

  test("renders the seed sources card when CapRover discovery is off", async () => {
    mockGlobalFetch({
      "/api/auth/me": AUTH_ME,
      "/api/admin/discovery": { json: { discovery: null, kubernetesDiscovery: null } },
      "/api/admin/seed-sources": SEED_SOURCES,
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminOverviewPage />);
    });

    await renderResult!.findByTestId("seed-sources-card");
    expect(renderResult!.queryByTestId("platform-discovery-card")).toBeNull();
  });

  test("renders neither status card when both status routes answer 404", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminOverviewPage />);
    });

    await waitFor(() => {
      const urls = fetchMock.mock.calls.map(([input]) => String(input));
      expect(urls.some((url) => url.includes("/api/admin/discovery"))).toBe(true);
      expect(urls.some((url) => url.includes("/api/admin/seed-sources"))).toBe(true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(renderResult!.queryByTestId("platform-discovery-card")).toBeNull();
    expect(renderResult!.queryByTestId("seed-sources-card")).toBeNull();
    expect(renderResult!.getByTestId("overview-tab")).not.toBeNull();
  });

  test("renders the governance card after the seed sources card when governance is on", async () => {
    mockGlobalFetch({
      "/api/auth/me": AUTH_ME,
      "/api/admin/discovery": { json: { discovery: null, kubernetesDiscovery: null } },
      "/api/admin/seed-sources": SEED_SOURCES,
      "/api/admin/governance": GOVERNANCE,
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminOverviewPage />);
    });

    await renderResult!.findByTestId("governance-status-card");
    await renderResult!.findByTestId("seed-sources-card");
    const order = Array.from(
      renderResult!.container.querySelectorAll(
        '[data-testid="seed-sources-card"], [data-testid="governance-status-card"], [data-testid="overview-tab"]',
      ),
    ).map((element) => element.getAttribute("data-testid"));

    expect(order).toEqual(["seed-sources-card", "governance-status-card", "overview-tab"]);
  });

  test("renders no governance card with governance off", async () => {
    const offFetch = mockGlobalFetch({
      "/api/auth/me": AUTH_ME,
      "/api/admin/seed-sources": SEED_SOURCES,
      "/api/admin/governance": { json: { governance: null } },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminOverviewPage />);
    });

    await renderResult!.findByTestId("seed-sources-card");
    await waitFor(() => {
      const urls = offFetch.mock.calls.map(([input]) => String(input));
      expect(urls.some((url) => url.includes("/api/admin/governance"))).toBe(true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(renderResult!.queryByTestId("governance-status-card")).toBeNull();
  });

  describe("storage owners card", () => {
    async function card(answer: MockFetchResponse) {
      mockGlobalFetch({ "/api/auth/me": AUTH_ME, "/api/admin/storage-owners": answer });
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<AdminOverviewPage />);
      });
      return view.queryByTestId("storage-owners-card");
    }

    test("counts the earlier keys that wait and links to their tab", async () => {
      const one = await card({ json: { keys: [], waiting: 1 } });
      expect(one?.textContent).toContain("1 earlier key waits for your decision.");
      expect(one?.querySelector("a")?.getAttribute("href")).toBe("/admin/storage-owners");
      cleanup();
      expect((await card({ json: { keys: [], waiting: 3 } }))?.textContent).toContain(
        "3 earlier keys wait for your decision.",
      );
    });

    test("is not shown when none waits or no earlier key is decided", async () => {
      expect(await card({ json: { keys: [], waiting: 0 } })).toBeNull();
      cleanup();
      expect(await card({ status: 404, json: { error: "Not kept" } })).toBeNull();
    });

    test("says when the keys could not be read", async () => {
      expect((await card({ status: 500, json: { error: "down" } }))?.textContent).toContain(
        "The storage owners could not be read (HTTP 500).",
      );
    });
  });

  test("logs error when auth fetch fails", async () => {
    mockGlobalFetch({
      "/api/auth/me": () => {
        throw new Error("network down");
      },
    });

    const originalConsoleError = console.error;
    const consoleErrorMock = bunMock(() => {});
    console.error = consoleErrorMock;

    try {
      await act(async () => {
        render(<AdminOverviewPage />);
      });

      await waitFor(() => {
        expect(consoleErrorMock).toHaveBeenCalledWith("Failed to fetch user:", expect.any(Error));
      });
    } finally {
      console.error = originalConsoleError;
    }
  });
});
