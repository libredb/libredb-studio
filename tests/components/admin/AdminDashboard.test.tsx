import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import React from "react";

mock.module("next/link", () => ({
  default: ({
    href,
    children,
    className,
    ...props
  }: {
    href: string;
    children?: React.ReactNode;
    className?: string;
    [key: string]: unknown;
  }) => {
    return React.createElement("a", { href, className, ...props }, children);
  },
}));

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { render, fireEvent, waitFor, act, cleanup } from "@testing-library/react";

import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../../helpers/mock-fetch";
import { mockRouterPush, mockRouterRefresh, setMockPathname, resetMockPathname } from "../../helpers/mock-navigation";
import { mockToastError, mockToastSuccess } from "../../helpers/mock-sonner";

const { default: AdminDashboard } = await import("@/components/admin/AdminDashboard");

describe("AdminDashboard", () => {
  afterEach(() => {
    cleanup();
    resetMockPathname();
    // Restore via the shared helper: every test in this file shares one process
    // and one global `fetch`, so an un-restored stub decides the outcome of
    // whichever test runs after it.
    restoreGlobalFetch();
  });

  beforeEach(() => {
    mockRouterPush.mockClear();
    mockRouterRefresh.mockClear();
    mockToastSuccess.mockClear();
    setMockPathname("/admin/overview");
    mockGlobalFetch({
      "/api/auth/logout": { json: { success: true } },
      "/api/storage/config": { json: { provider: "local", serverMode: false } },
    });
  });

  test("renders admin dashboard title", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(
        <AdminDashboard>
          <div data-testid="admin-child">child</div>
        </AdminDashboard>,
      );
    });
    expect(renderResult!.queryByText("Admin Dashboard")).not.toBeNull();
  });

  test("shows the section nav links with routes", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminDashboard>content</AdminDashboard>);
    });
    const { getByText, getByRole } = renderResult!;

    expect(getByText("Overview").closest("a")?.getAttribute("href")).toBe("/admin/overview");
    expect(getByText("Operations").closest("a")?.getAttribute("href")).toBe("/admin/operations");
    expect(getByText("Monitoring").closest("a")?.getAttribute("href")).toBe("/admin/monitoring");
    expect(getByText("Security").closest("a")?.getAttribute("href")).toBe("/admin/security");
    expect(getByText("Accounts").closest("a")?.getAttribute("href")).toBe("/admin/accounts");
    expect(getByText("Audit").closest("a")?.getAttribute("href")).toBe("/admin/audit");
    expect(getByText("Provider packages").closest("a")?.getAttribute("href")).toBe("/admin/providers");
    expect(getByRole("navigation", { name: "Admin sections" })).not.toBeNull();
  });

  test("links to Storage owners only where the server decides earlier keys", async () => {
    const linked = async (answer: MockFetchResponse | (() => MockFetchResponse)) => {
      cleanup();
      mockGlobalFetch({ "/api/admin/storage-owners": answer });
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<AdminDashboard>content</AdminDashboard>);
      });
      return view.queryByText("Storage owners")?.closest("a")?.getAttribute("href") ?? null;
    };
    expect(await linked({ status: 404, json: { error: "Not kept" } })).toBeNull();
    expect(await linked({ json: { keys: [], waiting: 0 } })).toBe("/admin/storage-owners");
    // The page behind the link says why the list could not be read.
    expect(await linked({ status: 500, json: { error: "down" } })).toBe("/admin/storage-owners");
  });

  describe("an administrator whose own saved work waits", () => {
    const HELD = "libredb_owner_hold";
    beforeEach(() => localStorage.clear());
    afterEach(() => localStorage.clear());

    async function recordedFor(owners: MockFetchResponse, own: MockFetchResponse) {
      localStorage.removeItem(HELD);
      cleanup();
      const fetchMock = mockGlobalFetch({ "/api/admin/storage-owners": owners, "/api/storage/owner": own });
      await act(async () => {
        render(<AdminDashboard>content</AdminDashboard>);
      });
      const asked = fetchMock.mock.calls.some(([input]) => String(input) === "/api/storage/owner");
      return { asked, held: localStorage.getItem(HELD) };
    }

    test("has the browser copy recorded as held, since a setting changed here reaches the editor's first load", async () => {
      const kept = { json: { keys: [], waiting: 1 } };
      expect(await recordedFor(kept, { json: { state: "pending", claims: [] } })).toEqual({
        asked: true,
        held: "pending",
      });
      expect(await recordedFor(kept, { status: 500, json: {} })).toEqual({ asked: true, held: "unread" });
      expect(await recordedFor(kept, { json: { state: "ready", claims: [] } })).toEqual({ asked: true, held: null });
    });

    test("is not asked for where no earlier key is decided", async () => {
      expect(await recordedFor({ status: 404, json: {} }, { json: { state: "ready", claims: [] } })).toEqual({
        asked: false,
        held: null,
      });
    });
  });

  test("marks active section from pathname", async () => {
    setMockPathname("/admin/operations");
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminDashboard>content</AdminDashboard>);
    });
    const operations = renderResult!.getByText("Operations").closest("a");
    expect(operations?.getAttribute("aria-current")).toBe("page");
    const overview = renderResult!.getByText("Overview").closest("a");
    expect(overview?.getAttribute("aria-current")).toBeNull();
  });

  test("renders children in content area", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(
        <AdminDashboard>
          <div data-testid="section-body">Operations body</div>
        </AdminDashboard>,
      );
    });
    expect(renderResult!.getByTestId("section-body").textContent).toBe("Operations body");
  });

  test("logout button present", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminDashboard>content</AdminDashboard>);
    });
    expect(renderResult!.queryByText("Logout")).not.toBeNull();
  });

  test("editor button links to home", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminDashboard>content</AdminDashboard>);
    });
    const editorButton = renderResult!.getByText("Editor").closest("button");
    fireEvent.click(editorButton!);
    expect(mockRouterPush).toHaveBeenCalledWith("/");
  });

  test("logout button triggers logout flow", async () => {
    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminDashboard>content</AdminDashboard>);
    });
    const logoutButton = renderResult!.getByText("Logout").closest("button");

    await act(async () => {
      fireEvent.click(logoutButton!);
    });

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith("/login");
    });
  });

  test("logout follows the provider logout URL when the route returns one", async () => {
    // Mock window.location to prevent navigation side effects
    const savedDescriptor = Object.getOwnPropertyDescriptor(window, "location");
    const locationMock = { href: "" };
    Object.defineProperty(window, "location", {
      value: locationMock,
      writable: true,
      configurable: true,
    });

    mockGlobalFetch({
      "/api/auth/logout": {
        json: { success: true, redirectUrl: "https://idp.example.com/logout?client_id=abc" },
      },
      "/api/storage/config": { json: { provider: "local", serverMode: false } },
    });

    let renderResult: ReturnType<typeof render>;
    await act(async () => {
      renderResult = render(<AdminDashboard>content</AdminDashboard>);
    });
    const logoutButton = renderResult!.getByText("Logout").closest("button");

    await act(async () => {
      fireEvent.click(logoutButton!);
    });

    // In OIDC mode the route answers with the provider's end_session URL. Only visiting it ends the
    // session at the provider; pushing /login clears the local cookie and leaves the provider
    // session alive, which is the state the admin surface shipped in until this test existed.
    await waitFor(() => {
      expect(locationMock.href).toBe("https://idp.example.com/logout?client_id=abc");
    });
    expect(mockRouterPush).not.toHaveBeenCalledWith("/login");

    // Restore window.location
    if (savedDescriptor) {
      Object.defineProperty(window, "location", savedDescriptor);
    }
  });

  describe("this browser's copy of the workspace", () => {
    beforeEach(() => {
      localStorage.clear();
      localStorage.setItem("libredb_connections", JSON.stringify([{ id: "c1" }]));
      localStorage.setItem("libredb_workspace_owner", "admin@libredb.org");
    });

    afterEach(() => {
      localStorage.clear();
    });

    async function clickLogout() {
      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<AdminDashboard>content</AdminDashboard>);
      });
      await act(async () => {
        fireEvent.click(renderResult!.getByText("Logout").closest("button")!);
      });
      await waitFor(() => {
        expect(mockRouterPush).toHaveBeenCalledWith("/login");
      });
    }

    test("server mode: the session ends, then the copy is cleared", async () => {
      let atLogout: string | null = "not called";
      mockGlobalFetch({
        "/api/auth/logout": () => {
          atLogout = localStorage.getItem("libredb_connections");
          return { json: { success: true } };
        },
        "/api/storage/config": { json: { provider: "postgres", serverMode: true } },
      });

      await clickLogout();

      expect(atLogout).toBe(JSON.stringify([{ id: "c1" }]));
      expect(localStorage.getItem("libredb_connections")).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBeNull();
    });

    test("a sign-out that cannot complete says so and keeps the copy", async () => {
      mockToastError.mockClear();
      mockGlobalFetch({
        "/api/auth/logout": { json: { success: true } },
        "/api/storage/config": { ok: false, status: 503, json: { error: "down" } },
      });

      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<AdminDashboard>content</AdminDashboard>);
      });
      await act(async () => {
        fireEvent.click(renderResult!.getByText("Logout").closest("button")!);
      });
      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Failed to logout");
      });

      expect(mockRouterPush).not.toHaveBeenCalled();
      expect(localStorage.getItem("libredb_connections")).not.toBeNull();
    });

    test("a sign-out the server refused says so, stays, and keeps the copy", async () => {
      mockToastError.mockClear();
      mockGlobalFetch({
        "/api/auth/logout": { ok: false, status: 500, json: { error: "Server error" } },
        "/api/storage/config": { json: { provider: "postgres", serverMode: true } },
      });

      let renderResult: ReturnType<typeof render>;
      await act(async () => {
        renderResult = render(<AdminDashboard>content</AdminDashboard>);
      });
      await act(async () => {
        fireEvent.click(renderResult!.getByText("Logout").closest("button")!);
      });
      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Failed to logout");
      });

      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(mockRouterPush).not.toHaveBeenCalled();
      expect(localStorage.getItem("libredb_connections")).not.toBeNull();
    });

    test("server mode: a refused sign-out after which no session is left clears the copy and goes to sign in", async () => {
      mockGlobalFetch({
        "/api/auth/logout": { ok: false, status: 500, json: { error: "Server error" } },
        "/api/auth/me": { ok: false, status: 401, json: { authenticated: false } },
        "/api/storage/config": { json: { provider: "postgres", serverMode: true } },
      });

      await clickLogout();

      expect(localStorage.getItem("libredb_connections")).toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBeNull();
    });

    test("local mode: the copy stays", async () => {
      await clickLogout();

      expect(localStorage.getItem("libredb_connections")).not.toBeNull();
      expect(localStorage.getItem("libredb_workspace_owner")).toBe("admin@libredb.org");
    });
  });
});
