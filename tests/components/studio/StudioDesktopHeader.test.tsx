import "../../setup-dom";
import "../../helpers/mock-sonner";
import { mockRouterPush } from "../../helpers/mock-navigation";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../../helpers/engine-catalog";

mock.module("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "dropdown-menu" }, children),
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "dropdown-trigger" }, children),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "dropdown-content" }, children),
  DropdownMenuItem: ({
    children,
    onClick,
    className,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    className?: string;
  }) => React.createElement("div", { onClick, role: "menuitem", className }, children),
}));

mock.module("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    className,
    ...rest
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    className?: string;
    [k: string]: unknown;
  }) => React.createElement("button", { onClick, className, ...rest }, children),
}));

import { StudioDesktopHeader } from "@/components/studio/StudioDesktopHeader";
import type { DatabaseConnection } from "@/lib/types";
import type { ConnectionPulse } from "@/hooks/use-connection-pulse";

// --- Fixtures ---
const baseConnection: DatabaseConnection = {
  id: "1",
  name: "staging-db",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "app",
  user: "admin",
  password: "secret",
  createdAt: new Date(),
};

const connectionWithEnv: DatabaseConnection = {
  ...baseConnection,
  id: "2",
  name: "prod-db",
  type: "libredb",
  environment: "production" as DatabaseConnection["environment"],
  color: "#ef4444",
};

const connectionWithOtherEnv: DatabaseConnection = {
  ...baseConnection,
  id: "3",
  name: "test-db",
  type: "libredb",
  environment: "other" as DatabaseConnection["environment"],
};

const connectionWithEnvNoColor: DatabaseConnection = {
  ...baseConnection,
  id: "4",
  name: "dev-db",
  type: "postgres",
  environment: "development" as DatabaseConnection["environment"],
  color: undefined,
};

const defaultProps = {
  activeConnection: baseConnection,
  connectionPulse: null as ConnectionPulse | null,
  user: { role: "admin" } as { role?: string } | null,
  isAdmin: true,
  onLogout: mock(() => {}),
};

describe("StudioDesktopHeader", () => {
  beforeEach(() => {
    mockRouterPush.mockClear();
    defaultProps.onLogout = mock(() => {});
    process.env.NEXT_PUBLIC_APP_VERSION = "1.2.3";
  });

  afterEach(() => {
    cleanup();
  });

  // ── Connection Info (Left Section) ──

  describe("connection info", () => {
    test("renders connection name when connected", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(getByText("staging-db")).toBeTruthy();
    });

    test('renders "Quick Access" when no active connection', () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} activeConnection={null} />);
      expect(getByText("Quick Access")).toBeTruthy();
    });

    test("renders database type", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(container.textContent).toContain("postgres");
    });

    test("does not render type subtitle when no connection", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} activeConnection={null} />);
      expect(container.textContent).not.toContain("postgres");
      expect(container.textContent).not.toContain("Online");
    });
  });

  // ── Environment Tag ──

  describe("environment tag", () => {
    test("shows environment name with custom color", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} activeConnection={connectionWithEnv} />);
      const envSpan = getByText(/production/i);
      expect(envSpan).toBeTruthy();
      expect(envSpan.style.color).toBe("#ef4444");
    });

    test("uses default green color when no color is set", () => {
      const { getByText } = render(
        <StudioDesktopHeader {...defaultProps} activeConnection={connectionWithEnvNoColor} />,
      );
      const envSpan = getByText(/development/i);
      expect(envSpan.style.color).toBe("#22c55e");
    });

    test('does not show environment tag when environment is "other"', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} activeConnection={connectionWithOtherEnv} />);
      const typeSubtitle = container.querySelector(".font-mono.uppercase");
      // Neither environment name nor "Online" rendered — both conditions skip "other"
      expect(typeSubtitle?.textContent).not.toContain("other");
    });

    test('shows "Online" when no environment is set', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(container.textContent).toContain("Online");
    });

    test('does not show "Online" when valid environment is set', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} activeConnection={connectionWithEnv} />);
      // "Online" should not appear in the type subtitle (the pulse section is separate)
      const typeSubtitle = container.querySelector(".font-mono.uppercase");
      expect(typeSubtitle?.textContent).toContain("production");
      expect(typeSubtitle?.textContent).not.toContain("Online");
    });
  });

  // ── Connection Pulse Indicator ──

  describe("connection pulse", () => {
    test("does not render pulse indicator when null", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} connectionPulse={null} />);
      expect(container.querySelector('[title^="Connection:"]')).toBeNull();
    });

    test('renders healthy pulse with "Online" text and a success-token dot', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} connectionPulse="healthy" />);
      const pulseContainer = container.querySelector('[title="Connection: healthy"]');
      expect(pulseContainer).toBeTruthy();

      const dot = pulseContainer!.querySelector(".rounded-full");
      expect(dot?.className).toContain("bg-success-tint");
      expect(dot?.className).toContain("animate-pulse");

      // "Online" text in the pulse section
      expect(pulseContainer!.textContent).toContain("Online");
    });

    test('renders degraded pulse with "Slow" text and a warning-token dot', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} connectionPulse="degraded" />);
      const pulseContainer = container.querySelector('[title="Connection: degraded"]');
      expect(pulseContainer).toBeTruthy();

      const dot = pulseContainer!.querySelector(".rounded-full");
      expect(dot?.className).toContain("bg-warning-tint");
      expect(dot?.className).not.toContain("animate-pulse");

      expect(pulseContainer!.textContent).toContain("Slow");
    });

    test('renders error pulse with "Error" text and a danger-token dot', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} connectionPulse="error" />);
      const pulseContainer = container.querySelector('[title="Connection: error"]');
      expect(pulseContainer).toBeTruthy();

      const dot = pulseContainer!.querySelector(".rounded-full");
      expect(dot?.className).toContain("bg-danger-tint");
      expect(dot?.className).not.toContain("animate-pulse");

      expect(pulseContainer!.textContent).toContain("Error");
    });

    // A connection Studio sends no background check to (a provider declaring resumesBilledCompute) has not been seen
    // online, so the line under its name does not say it is, beside a badge that says it was not checked.
    test('a not-checked connection with no environment shows no "Online" under its name', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} connectionPulse="not-checked" />);
      const subtitle = container.querySelector("h1")!.closest("div")!.parentElement!.querySelector("p");
      expect(subtitle?.textContent).not.toContain("Online");
      expect(container.textContent).toContain("Not checked");
    });

    test('renders not-checked as "Not checked" with a neutral, unanimated dot', () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} connectionPulse="not-checked" />);
      const pulseContainer = container.querySelector('[title^="Connection: Not checked."]');
      expect(pulseContainer).toBeTruthy();
      expect(pulseContainer!.getAttribute("title")).toBe(
        "Connection: Not checked. Studio sends this connection no background health checks.",
      );

      const dot = pulseContainer!.querySelector(".rounded-full");
      expect(dot?.className).toContain("bg-fg-subtle");
      expect(dot?.className).not.toContain("animate-pulse");
      expect(dot?.className).not.toContain("bg-success-tint");

      expect(pulseContainer!.textContent).toBe("Not checked");
    });
  });

  // ── Monitoring Button ──

  describe("monitoring button", () => {
    test("renders monitoring button", () => {
      const { getAllByText } = render(<StudioDesktopHeader {...defaultProps} />);
      // Monitoring appears as standalone button AND in dropdown
      expect(getAllByText(/Monitoring/).length).toBeGreaterThanOrEqual(1);
    });

    test("navigates to /monitoring on click", () => {
      const { getAllByText } = render(<StudioDesktopHeader {...defaultProps} />);
      // Click the standalone button (the one inside <button>)
      const monitoringBtn = getAllByText(/Monitoring/).find((el) => el.closest("button") !== null);
      expect(monitoringBtn).toBeTruthy();
      fireEvent.click(monitoringBtn!);
      expect(mockRouterPush).toHaveBeenCalledWith("/monitoring");
    });
  });

  // ── User Dropdown Menu ──

  test.each([
    ["anonymous", null, false],
    ["regular user", { role: "user" }, false],
    ["admin", { role: "admin" }, true],
  ] as const)("%s sees settings only in an actionable admin menu item", (_name, user, isAdmin) => {
    const { container } = render(<StudioDesktopHeader {...defaultProps} user={user} isAdmin={isAdmin} />);
    const settingsIcons = container.querySelectorAll("svg.lucide-settings");
    expect(settingsIcons.length).toBe(isAdmin ? 1 : 0);
    for (const icon of settingsIcons) {
      const action = icon.closest('[role="menuitem"]');
      expect(action).not.toBeNull();
      fireEvent.click(action!);
      expect(mockRouterPush).toHaveBeenCalledWith("/admin");
    }
  });

  describe("user dropdown menu", () => {
    test("renders user dropdown when user exists", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(container.querySelector('[data-testid="dropdown-menu"]')).toBeTruthy();
    });

    test("the user menu trigger is a button named User menu", () => {
      // The trigger holds only an icon, and it is the only way to reach the MCP screen,
      // so a screen reader must be able to find it by name.
      const { getByRole } = render(<StudioDesktopHeader {...defaultProps} />);
      const trigger = getByRole("button", { name: "User menu" });
      expect(trigger.closest('[data-testid="dropdown-trigger"]')).toBeTruthy();
    });

    test("does not render user dropdown when user is null", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} user={null} />);
      expect(container.querySelector('[data-testid="dropdown-menu"]')).toBeNull();
    });

    test("shows Admin Dashboard menu item for admin users", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} isAdmin={true} />);
      expect(getByText("Admin Dashboard")).toBeTruthy();
    });

    test("hides Admin Dashboard menu item for non-admin users", () => {
      const { queryByText } = render(<StudioDesktopHeader {...defaultProps} isAdmin={false} />);
      expect(queryByText("Admin Dashboard")).toBeNull();
    });

    test("navigates to /admin when Admin Dashboard clicked", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} isAdmin={true} />);
      fireEvent.click(getByText("Admin Dashboard"));
      expect(mockRouterPush).toHaveBeenCalledWith("/admin");
    });

    test("shows Monitoring in dropdown menu", () => {
      const { getAllByText } = render(<StudioDesktopHeader {...defaultProps} />);
      // Monitoring appears both as standalone button and in dropdown
      const monitoringElements = getAllByText("Monitoring");
      expect(monitoringElements.length).toBeGreaterThanOrEqual(2);
    });

    test("navigates to /monitoring from dropdown menu item", () => {
      const { getAllByText } = render(<StudioDesktopHeader {...defaultProps} />);
      // The dropdown Monitoring item is the second one
      const monitoringItems = getAllByText("Monitoring");
      const dropdownMonitoring = monitoringItems.find((el) => el.closest('[role="menuitem"]') !== null);
      expect(dropdownMonitoring).toBeTruthy();
      fireEvent.click(dropdownMonitoring!.closest('[role="menuitem"]')!);
      expect(mockRouterPush).toHaveBeenCalledWith("/monitoring");
    });

    test("shows Logout menu item", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(getByText("Logout")).toBeTruthy();
    });

    test("calls onLogout when Logout clicked", () => {
      const onLogout = mock(() => {});
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} onLogout={onLogout} />);
      fireEvent.click(getByText("Logout"));
      expect(onLogout).toHaveBeenCalledTimes(1);
    });

    test("offers every signed-in user the MCP settings screen", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} isAdmin={false} user={{ role: "user" }} />);
      fireEvent.click(getByText("MCP"));
      expect(mockRouterPush).toHaveBeenCalledWith("/settings/mcp");
    });

    test("offers every signed-in user the sign-in security screen", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} isAdmin={false} user={{ role: "user" }} />);
      fireEvent.click(getByText("Sign-in security"));
      expect(mockRouterPush).toHaveBeenCalledWith("/settings/authenticator");
    });

    test("Logout menu item has danger-token styling", () => {
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} />);
      const logoutItem = getByText("Logout").closest('[role="menuitem"]');
      expect(logoutItem?.className).toContain("text-danger");
    });
  });

  // ── Version Badge ──

  describe("version badge", () => {
    test("renders version from env variable", () => {
      process.env.NEXT_PUBLIC_APP_VERSION = "2.5.0";
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(container.textContent).toContain("v2.5.0");
    });

    test("renders empty version gracefully when env not set", () => {
      delete process.env.NEXT_PUBLIC_APP_VERSION;
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      expect(container.textContent).toContain("v");
    });
  });

  // ── GitHub Link ──

  describe("github link", () => {
    test("renders a repository link beside the version badge", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      const link = container.querySelector('a[aria-label="LibreDB Studio on GitHub"]');

      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe("https://github.com/libredb/libredb-studio");
      expect(link!.getAttribute("target")).toBe("_blank");
      expect(link!.getAttribute("rel")).toBe("noopener noreferrer");
    });

    // Someone who has already been to the repository must not be asked again by
    // the tenth-query toast. Asserted through the observable effect: a
    // `not.toThrow()` here could not fail, because the handler swallows every
    // storage error internally.
    test("following the link marks the star prompt handled", () => {
      localStorage.removeItem("libredb_star_prompt_handled");
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      const link = container.querySelector('a[aria-label="LibreDB Studio on GitHub"]')!;

      fireEvent.click(link);

      expect(localStorage.getItem("libredb_star_prompt_handled")).not.toBeNull();
      localStorage.removeItem("libredb_star_prompt_handled");
    });
  });

  // ── Combinations / Edge Cases ──

  describe("edge cases", () => {
    test("renders correctly with no connection and non-admin user", () => {
      const { getByText, queryByText } = render(
        <StudioDesktopHeader
          activeConnection={null}
          connectionPulse={null}
          user={{ role: "user" }}
          isAdmin={false}
          onLogout={mock(() => {})}
        />,
      );
      expect(getByText("Quick Access")).toBeTruthy();
      expect(queryByText("Admin Dashboard")).toBeNull();
      expect(getByText("Logout")).toBeTruthy();
    });

    test("renders correctly with connection, healthy pulse, admin user", () => {
      const { getByText, container } = render(
        <StudioDesktopHeader
          activeConnection={connectionWithEnv}
          connectionPulse="healthy"
          user={{ role: "admin" }}
          isAdmin={true}
          onLogout={mock(() => {})}
        />,
      );
      expect(getByText("prod-db")).toBeTruthy();
      expect(container.textContent).toContain("libredb");
      expect(container.textContent).toContain("production");
      expect(container.querySelector('[title="Connection: healthy"]')).toBeTruthy();
      expect(getByText("Admin Dashboard")).toBeTruthy();
    });

    test("user with undefined role still renders dropdown", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} user={{}} />);
      expect(container.querySelector('[data-testid="dropdown-menu"]')).toBeTruthy();
    });

    test("renders header as sticky with correct z-index class", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      const header = container.querySelector("header");
      expect(header?.className).toContain("sticky");
      expect(header?.className).toContain("z-30");
    });

    test("header is hidden on mobile (hidden md:flex)", () => {
      const { container } = render(<StudioDesktopHeader {...defaultProps} />);
      const header = container.querySelector("header");
      expect(header?.className).toContain("hidden");
      expect(header?.className).toContain("md:flex");
    });
  });

  describe("the read-only marker (#1089)", () => {
    test("renders beside the active connection's name, titled with what it refuses", () => {
      const { getByText } = render(
        <StudioDesktopHeader {...defaultProps} activeConnection={{ ...baseConnection, readOnly: true }} />,
      );
      const marker = getByText("Read-only");

      expect(marker.getAttribute("title")).toBe("Writes, value edits and maintenance are refused on this connection");
      expect(marker.parentElement?.querySelector("h1")?.textContent).toBe("staging-db");
    });

    test("renders for a connection to an engine Studio has no write path on, without the field", () => {
      // The engine's write reach is planted as none in the catalog: Firestore's move took the last bundled engine
      // granted none but Kubernetes, which moves next, and the marker reads the grant, never the engine. The catalog is
      // the published one, which serves the connection's PostgreSQL from its package.
      const published = defaultClientCatalog();
      const catalog = {
        ...published,
        engines: published.engines.map((engine) =>
          engine.id === baseConnection.type
            ? { ...engine, grants: { ...engine.grants, writeReach: "none" as const } }
            : engine,
        ),
      };
      const { getByText } = render(<StudioDesktopHeader {...defaultProps} activeConnection={baseConnection} />, {
        catalog,
      });

      expect(getByText("Read-only").getAttribute("title")).toBe(
        "Writes, value edits and maintenance are refused on this connection",
      );
    });

    test("renders nothing for a read-write connection or for no connection", () => {
      const view = render(<StudioDesktopHeader {...defaultProps} />);
      expect(view.queryByText("Read-only")).toBeNull();

      view.rerender(
        <StudioDesktopHeader {...defaultProps} activeConnection={{ ...baseConnection, readOnly: false }} />,
      );
      expect(view.queryByText("Read-only")).toBeNull();

      view.rerender(<StudioDesktopHeader {...defaultProps} activeConnection={null} />);
      expect(view.queryByText("Read-only")).toBeNull();
    });
  });
});
