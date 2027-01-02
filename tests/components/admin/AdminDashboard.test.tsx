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
import { render, fireEvent, waitFor, act, cleanup, within } from "@testing-library/react";

import { engineRow, enginesAnswer } from "../../helpers/engines-page-ui";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../../helpers/mock-fetch";
import { mockRouterPush, mockRouterRefresh, setMockPathname, resetMockPathname } from "../../helpers/mock-navigation";
import { mockToastError, mockToastSuccess } from "../../helpers/mock-sonner";

const { default: AdminDashboard } = await import("@/components/admin/AdminDashboard");
const { useEngineTicks } = await import("@/components/admin/engines/EngineTicks");
const { useSettingsDrafts } = await import("@/components/admin/settings/SettingsDrafts");

/** A section that ticks an engine and types a setting, and says what of it is there. */
function Unsaved() {
  const { held, hold } = useEngineTicks();
  const { drafts, change } = useSettingsDrafts();
  return (
    <>
      <button type="button" onClick={() => hold({ ticks: { "@x/kafka": true }, version: 4, baseline: {} })}>
        Tick
      </button>
      <button type="button" onClick={() => change(() => ({ A_SETTING: "5" }))}>
        Type
      </button>
      <p>{`${Object.keys(held?.ticks ?? {}).length} ticked, ${Object.keys(drafts).length} typed`}</p>
    </>
  );
}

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
    expect(getByText("Engines").closest("a")?.getAttribute("href")).toBe("/admin/providers");
    expect(getByText("Settings").closest("a")?.getAttribute("href")).toBe("/admin/settings");
    expect(getByRole("navigation", { name: "Admin sections" })).not.toBeNull();
  });

  describe("leaving with what is not saved", () => {
    const TICKED = "What you ticked under Engines is not saved and will be lost.";
    const TYPED = "What you typed on Settings is not saved and will be lost.";
    const BOTH = "What you typed on Settings and ticked under Engines is not saved and will be lost.";
    async function open(...made: string[]) {
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(
          <AdminDashboard>
            <Unsaved />
          </AdminDashboard>,
        );
      });
      for (const name of made) fireEvent.click(view.getByRole("button", { name }));
      return view;
    }

    test.each([
      [["Tick"], TICKED],
      [["Type"], TYPED],
      [["Tick", "Type"], BOTH],
    ])("%j asks first and names it, and leaving lets go of it", async (made, sentence) => {
      const view = await open(...made);
      fireEvent.click(view.getByRole("button", { name: "Editor" }));
      const dialog = view.getByRole("alertdialog", { name: "Leave Admin?" });
      expect(within(dialog).getByText(sentence)).not.toBeNull();
      expect(mockRouterPush).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Open the editor" }));
      expect(mockRouterPush).toHaveBeenCalledWith("/");
      expect(view.getByText("0 ticked, 0 typed")).not.toBeNull();
    });

    test("logging out lets go of the ticks, and another section keeps them without a question", async () => {
      const view = await open("Tick");
      fireEvent.click(view.getByRole("link", { name: "Audit" }));
      expect(view.queryByRole("alertdialog")).toBeNull();
      expect(view.getByText("1 ticked, 0 typed")).not.toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Logout" }));
      await act(async () => fireEvent.click(view.getByRole("button", { name: "Log out" })));
      await waitFor(() => expect(view.getByText("0 ticked, 0 typed")).not.toBeNull());
    });
  });

  test("names each section's link, also where a narrow window hides its label", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<AdminDashboard>content</AdminDashboard>);
    });
    const links = within(view.getByRole("navigation", { name: "Admin sections" })).getAllByRole("link");
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.getAttribute("aria-label")).toBe(link.textContent);
  });

  test("names the buttons of the header, also where a narrow window hides their words", async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<AdminDashboard>content</AdminDashboard>);
    });
    const buttons = within(view.getByRole("banner")).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Editor", "Logout"]);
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
    expect(await linked({ json: { keys: null } })).toBeNull();
    expect(await linked({ json: { keys: [], waiting: 0 } })).toBe("/admin/storage-owners");
    // The page behind the link says why the list could not be read.
    expect(await linked({ status: 500, json: { error: "down" } })).toBe("/admin/storage-owners");
  });

  test.each([
    ["/admin/audit", 1],
    ["/admin/providers", 0],
  ])("%s says that nobody chose the engines: %d", async (pathname, shown) => {
    setMockPathname(pathname);
    mockGlobalFetch({ "/api/admin/engines": { json: enginesAnswer([engineRow("kafka")]) } });
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<AdminDashboard>content</AdminDashboard>);
    });
    expect(view.queryAllByText(/^Every engine is in use on this server\./)).toHaveLength(shown);
  });

  test("asks whether anybody chose the engines once for the other sections, and again after Engines", async () => {
    const asked = mockGlobalFetch({ "/api/admin/engines": { json: enginesAnswer([engineRow("kafka")]) } });
    const counts: number[] = [];
    setMockPathname("/admin/audit");
    const view = render(<AdminDashboard>content</AdminDashboard>);
    for (const section of ["audit", "operations", "providers", "operations"]) {
      setMockPathname(`/admin/${section}`);
      // oxlint-disable-next-line no-await-in-loop -- a person opens one section after the other.
      await act(async () => view.rerender(<AdminDashboard>content</AdminDashboard>));
      counts.push(asked.mock.calls.filter(([url]) => String(url).endsWith("/api/admin/engines")).length);
    }
    // The section of Engines asks by itself, which this frame does not draw.
    expect(counts).toEqual([1, 1, 1, 2]);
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
      localStorage.setItem("libredb_server_migrated", "2026-12-01");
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

    test("server mode: a sign-out that keeps local-mode data in this browser says so", async () => {
      mockToastSuccess.mockClear();
      mockGlobalFetch({
        "/api/auth/logout": { json: { success: true } },
        "/api/storage/config": { json: { provider: "postgres", serverMode: true } },
      });

      await clickLogout();

      expect(localStorage.getItem("libredb_connections")).toBe(JSON.stringify([{ id: "c1" }]));
      expect(mockToastSuccess.mock.calls as unknown[][]).toEqual([
        [
          "Logged out successfully",
          {
            description:
              "Some changes could not be saved to server storage. This browser keeps them for the next sign-in of this account here; a different account signing in here first discards them.",
          },
        ],
      ]);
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
      localStorage.setItem("libredb_server_migrated", "2026-12-01");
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
