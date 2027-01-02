import "../../setup-dom";
import { mockRouterPush } from "../../helpers/mock-navigation";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { plantedClientCatalog, publishedPlantedClientCatalog, withGrants } from "../../helpers/planted-client-catalog";
import { mockToastError } from "../../helpers/mock-sonner";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../../helpers/engine-not-in-use";

// The insecure-context harness, as in tests/components/copy-button.test.tsx: an absent
// `navigator.clipboard` is what plain HTTP off loopback actually hands the page, and an
// editing command that answers false is what a browser that refuses the copy does.
const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
const originalExecCommand = Object.getOwnPropertyDescriptor(globalThis.document, "execCommand");

function setExecCommand(execCommand: ((command: string) => boolean) | undefined): void {
  Object.defineProperty(globalThis.document, "execCommand", { value: execCommand, configurable: true });
}

mock.module("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", {}, children),
  DropdownMenuItem: ({
    children,
    onClick,
    disabled,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) =>
    React.createElement(
      "div",
      { onClick: disabled ? undefined : onClick, role: "menuitem", "aria-disabled": disabled },
      children,
    ),
  DropdownMenuSeparator: ({ className }: { className?: string }) => React.createElement("hr", { className }),
}));

// The real provider writes to <html> and localStorage; what matters here is only that a
// provider EXISTS, since `ThemeToggle` renders nothing when `themes` is empty. `mock.module`
// is process-wide and this file is the whole of that process, so a suite that does need the
// real next-themes is never reached by this.
mock.module("next-themes", () => ({
  useTheme: () => ({ theme: "dark", themes: ["dark", "light"], setTheme: () => {} }),
}));

mock.module("@/components/ui/button", () => ({
  Button: ({ children, onClick, className, disabled, ...rest }: Record<string, unknown>) =>
    React.createElement(
      "button",
      { onClick: onClick as () => void, className, disabled, ...rest },
      children as React.ReactNode,
    ),
}));

mock.module("lucide-react", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "__esModule") return true;
        return (props: Record<string, unknown>) =>
          React.createElement("span", { "data-icon": prop, className: props.className as string });
      },
    },
  );
});

import { StudioMobileHeader } from "@/components/studio/StudioMobileHeader";
import { CANCEL_UNAVAILABLE_REASON } from "@/components/studio/QueryToolbar";
import type { DatabaseConnection } from "@/lib/types";
import { unknownTypeSentence } from "@/lib/db/type-id";

const conn: DatabaseConnection = {
  id: "1",
  name: "prod-db",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "db",
  user: "u",
  password: "p",
  createdAt: new Date(),
};

describe("StudioMobileHeader", () => {
  afterEach(() => {
    cleanup();
    if (originalClipboard === undefined)
      Object.defineProperty(globalThis.navigator, "clipboard", { value: undefined, configurable: true });
    else Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
    if (originalExecCommand === undefined) setExecCommand(undefined);
    else Object.defineProperty(globalThis.document, "execCommand", originalExecCommand);
  });

  const mockOnAskAgent = mock(() => {});
  const mockOnExplain = mock(() => {});
  const mockOnBeginTransaction = mock(() => {});
  const mockOnCommitTransaction = mock(() => {});
  const mockOnRollbackTransaction = mock(() => {});
  const mockOnTogglePlayground = mock(() => {});
  const mockOnToggleEditing = mock(() => {});
  const mockOnImport = mock(() => {});

  const defaults = {
    connections: [conn],
    activeConnection: conn,
    connectionPulse: "healthy" as const,
    user: { role: "admin" },
    isAdmin: true,
    activeMobileTab: "editor" as const,
    isExecuting: false,
    queryEditorRef: {
      current: {
        format: mock(() => {}),
        getValue: mock(() => "SELECT 1"),
        getSelectedText: mock(() => ""),
        getSelectedRange: mock(() => null),
        replaceRange: mock(() => {}),
        getEffectiveQuery: mock(() => "SELECT 1"),
        getEffectiveTarget: mock(() => ({ query: "SELECT 1", range: null })),
        setValue: mock(() => {}),
        focus: mock(() => {}),
      },
    },
    transactionActive: false,
    playgroundMode: false,
    editingEnabled: false,
    onSelectConnection: mock(() => {}),
    onAddConnection: mock(() => {}),
    onLogout: mock(() => {}),
    onSaveQuery: mock(() => {}),
    onClearQuery: mock(() => {}),
    onExecuteQuery: mock(() => {}),
    onCancelQuery: mock(() => {}),
    onBeginTransaction: mockOnBeginTransaction,
    onCommitTransaction: mockOnCommitTransaction,
    onRollbackTransaction: mockOnRollbackTransaction,
    onTogglePlayground: mockOnTogglePlayground,
    onToggleEditing: mockOnToggleEditing,
    onImport: mockOnImport,
    onAskAgent: mockOnAskAgent,
  };

  beforeEach(() => {
    mockOnAskAgent.mockClear();
    mockOnExplain.mockClear();
    mockOnBeginTransaction.mockClear();
    mockOnCommitTransaction.mockClear();
    mockOnRollbackTransaction.mockClear();
    mockOnTogglePlayground.mockClear();
    mockOnToggleEditing.mockClear();
    mockOnImport.mockClear();
  });

  test("renders DB selector and Online badge", () => {
    const { queryAllByText, container } = render(<StudioMobileHeader {...defaults} />);
    expect(queryAllByText("prod-db").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("Online");
  });

  // FND-1: every list says the same thing of a connection whose type names no provider; a pick of it goes to the
  // shell's setter, which refuses it by name.
  test("marks a connection whose type names no provider as unavailable in the connection menu", () => {
    const unknown = { ...conn, id: "u-1", name: "Acme Store", type: "acmefoo" } as unknown as typeof conn;
    const onSelectConnection = mock<(c: unknown) => void>(() => {});
    const { getByTitle, getByText } = render(
      <StudioMobileHeader {...defaults} connections={[conn, unknown]} onSelectConnection={onSelectConnection} />,
    );

    expect(getByTitle(unknownTypeSentence("acmefoo")).textContent).toBe(
      `Unavailable: ${unknownTypeSentence("acmefoo")}`,
    );
    fireEvent.click(getByText("Acme Store"));
    expect(onSelectConnection).toHaveBeenCalledWith(unknown);
  });

  test("marks a connection of an engine not in use in the connection menu", () => {
    const idle = { ...conn, id: "i-1", name: "Events", type: IDLE.id } as unknown as typeof conn;
    const { getByTitle } = render(<StudioMobileHeader {...defaults} connections={[conn, idle]} />, {
      catalog: withNotInUse(publishedPlantedClientCatalog([]).client),
    });
    expect(getByTitle(IDLE_SENTENCE).textContent).toBe(`Not in use: ${IDLE_SENTENCE}`);
  });

  test("a planted package engine's active connection renders the mobile header and its menu lists it with no marker", () => {
    // Planted beside the published engines, so the PostgreSQL connection listed beside it is one the catalog serves.
    const planted = publishedPlantedClientCatalog(["acmeview"]);
    const acmeview = { ...conn, id: "a-1", name: "Acme View", type: "acmeview" } as unknown as typeof conn;
    const onSelectConnection = mock<(c: unknown) => void>(() => {});
    const { getAllByText, queryByText } = render(
      <StudioMobileHeader
        {...defaults}
        connections={[conn, acmeview]}
        activeConnection={acmeview}
        onSelectConnection={onSelectConnection}
      />,
      { catalog: planted.client },
    );

    expect(getAllByText("Acme View").length).toBeGreaterThan(0);
    expect(queryByText("Unavailable")).toBeNull();
    const menuItem = getAllByText("Acme View").find((node) => node.closest('[role="menuitem"]') !== null);
    expect(menuItem).toBeDefined();
    fireEvent.click(menuItem as HTMLElement);
    expect(onSelectConnection).toHaveBeenCalledWith(acmeview);
  });

  test("keeps the healthy, degraded and error pulse dots as they were", () => {
    const dot = (connectionPulse: "healthy" | "degraded" | "error") =>
      render(<StudioMobileHeader {...defaults} connectionPulse={connectionPulse} />).container.querySelector(
        `[title="Connection: ${connectionPulse}"] .rounded-full`,
      )?.className;
    expect(dot("healthy")).toContain("bg-success-tint animate-pulse");
    expect(dot("degraded")).toContain("bg-warning-tint");
    expect(dot("error")).toContain("bg-danger-tint");
  });

  test('renders not-checked as "Not checked" with a neutral, unanimated dot', () => {
    const { container } = render(<StudioMobileHeader {...defaults} connectionPulse="not-checked" />);
    const indicator = container.querySelector('[title^="Connection: Not checked."]');
    expect(indicator?.getAttribute("title")).toBe(
      "Connection: Not checked. Studio sends this connection no background health checks.",
    );
    const dot = indicator?.querySelector(".rounded-full");
    expect(dot?.className).toContain("bg-fg-subtle");
    expect(dot?.className).not.toContain("animate-pulse");
    expect(container.textContent).toContain("Not checked");
    expect(container.textContent).not.toContain("Online");
  });

  test("shows RUN button when on editor tab", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    expect(queryByText("RUN")).not.toBeNull();
  });

  test("shows CANCEL button when executing", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} isExecuting />);
    expect(queryByText("CANCEL")).not.toBeNull();
  });

  test("CANCEL is disabled with the reason where the connection cannot cancel (#1364)", () => {
    const onCancelQuery = mock(() => {});
    const { getByText } = render(
      <StudioMobileHeader {...defaults} isExecuting cancelMode="unavailable" onCancelQuery={onCancelQuery} />,
    );
    const button = getByText("CANCEL").closest("button")!;
    expect(button.disabled).toBe(true);
    // On the wrapper: a disabled button takes no pointer events, so its own title never shows.
    expect(button.parentElement?.getAttribute("title")).toBe(CANCEL_UNAVAILABLE_REASON);
    fireEvent.click(button);
    expect(onCancelQuery).not.toHaveBeenCalled();
  });

  test("reads STOP WAITING in stop-waiting mode and still calls the handler", () => {
    const onCancelQuery = mock(() => {});
    const { getByText } = render(
      <StudioMobileHeader {...defaults} isExecuting cancelMode="stop-waiting" onCancelQuery={onCancelQuery} />,
    );
    fireEvent.click(getByText("STOP WAITING").closest("button")!);
    expect(onCancelQuery).toHaveBeenCalledTimes(1);
  });

  test("CANCEL is enabled when the header is not told otherwise", () => {
    const button = render(<StudioMobileHeader {...defaults} isExecuting />)
      .getByText("CANCEL")
      .closest("button")!;
    expect(button.disabled).toBe(false);
    expect(button.parentElement?.getAttribute("title") ?? null).toBeNull();
  });

  test("hides action row when not on editor tab", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} activeMobileTab="database" />);
    expect(queryByText("RUN")).toBeNull();
  });

  test("shows Select DB when no active connection", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} activeConnection={null} />);
    expect(queryByText("Select DB")).not.toBeNull();
  });

  // =========================================================================
  // Callbacks & Badges
  // =========================================================================

  /**
   * The button that opened the in-editor chat now asks the shell to ask the agent
   * about the statement (#331 T3). What it asks ABOUT is the shell's decision, not
   * this header's: the header holds no statement of its own worth asking with.
   *
   * It is named for the ask rather than for the rail because `MobileNav` already
   * renders an "Agent" control on this same tab that opens the rail and asks
   * nothing (review of #331 T3) — two identical labels, two different actions.
   */
  test("the ask-about-this-query button asks the shell to make the ask", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const agentBtn = queryByText("Ask about this query");
    expect(agentBtn).not.toBeNull();
    fireEvent.click(agentBtn!.closest("button")!);
    expect(mockOnAskAgent).toHaveBeenCalledTimes(1);
  });

  /** Nothing on this row may read as `MobileNav`'s rail control does. */
  test("the button does not borrow the nav control's name", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    expect(queryByText("Agent")).toBeNull();
  });

  test("no agent button while the shell wires no agent", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} onAskAgent={undefined} />);
    expect(queryByText("Ask about this query")).toBeNull();
    // The row it lives in is still there.
    expect(queryByText("RUN")).not.toBeNull();
  });

  test("Format SQL click formats the editor", () => {
    const format = defaults.queryEditorRef.current.format;
    format.mockClear();
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const item = queryByText("Format SQL");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(format).toHaveBeenCalledTimes(1);
  });

  test("Format SQL not rendered where the provider withholds the SQL formatter", () => {
    // Studio passes `offersFormat` false for a provider declaring `supportsSqlFormat: false`, the capability the
    // editor's own Format button and menu entry read.
    const { queryByText } = render(<StudioMobileHeader {...defaults} offersFormat={false} />);
    expect(queryByText("Format SQL")).toBeNull();
  });

  test("Explain Plan click calls onExplain when provided", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} onExplain={mockOnExplain} />);
    const explainItem = queryByText("Explain Plan");
    expect(explainItem).not.toBeNull();
    fireEvent.click(explainItem!.closest('[role="menuitem"]')!);
    expect(mockOnExplain).toHaveBeenCalledTimes(1);
  });

  test("Explain Plan not rendered when onExplain is undefined", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    expect(queryByText("Explain Plan")).toBeNull();
  });

  test("BEGIN Transaction click calls onBeginTransaction", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const item = queryByText("BEGIN Transaction");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(mockOnBeginTransaction).toHaveBeenCalledTimes(1);
  });

  test("transactionActive=true shows COMMIT and calls onCommitTransaction", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} transactionActive />);
    const item = queryByText("COMMIT");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(mockOnCommitTransaction).toHaveBeenCalledTimes(1);
  });

  test("transactionActive=true shows ROLLBACK and calls onRollbackTransaction", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} transactionActive />);
    const item = queryByText("ROLLBACK");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(mockOnRollbackTransaction).toHaveBeenCalledTimes(1);
  });

  test("Enable Sandbox click calls onTogglePlayground", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const item = queryByText("Enable Sandbox");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(mockOnTogglePlayground).toHaveBeenCalledTimes(1);
  });

  test("Enable Editing click calls onToggleEditing", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const item = queryByText("Enable Editing");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(mockOnToggleEditing).toHaveBeenCalledTimes(1);
  });

  test("Enable Editing not rendered when onToggleEditing is undefined (#269)", () => {
    // Same shape as Explain Plan above: Studio withholds the callback where the
    // provider declares no single-table row-update statement.
    const { queryByText } = render(<StudioMobileHeader {...defaults} onToggleEditing={undefined} />);
    expect(queryByText("Enable Editing")).toBeNull();
    expect(queryByText("Enable Sandbox")).not.toBeNull();
    expect(queryByText("Import Data")).not.toBeNull();
  });

  test("BEGIN Transaction not rendered when the trio is withheld (#464)", () => {
    // The positive is asserted by "BEGIN Transaction click calls onBeginTransaction"
    // above, on the same defaults; here only the three callbacks are removed.
    const { queryByText } = render(
      <StudioMobileHeader
        {...defaults}
        onBeginTransaction={undefined}
        onCommitTransaction={undefined}
        onRollbackTransaction={undefined}
      />,
    );
    expect(queryByText("BEGIN Transaction")).toBeNull();
    // The menu itself still rendered, so the absence above is the gate and not a
    // component that failed to mount.
    expect(queryByText("Import Data")).not.toBeNull();
    expect(queryByText("Enable Sandbox")).not.toBeNull();
  });

  test("COMMIT and ROLLBACK not rendered when the trio is withheld mid-transaction", () => {
    const { queryByText } = render(
      <StudioMobileHeader
        {...defaults}
        transactionActive
        onBeginTransaction={undefined}
        onCommitTransaction={undefined}
        onRollbackTransaction={undefined}
      />,
    );
    expect(queryByText("COMMIT")).toBeNull();
    expect(queryByText("ROLLBACK")).toBeNull();
    expect(queryByText("Import Data")).not.toBeNull();
  });

  test("Enable Sandbox not rendered when onTogglePlayground is withheld (#464)", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} onTogglePlayground={undefined} />);
    expect(queryByText("Enable Sandbox")).toBeNull();
    expect(queryByText("BEGIN Transaction")).not.toBeNull();
    expect(queryByText("Import Data")).not.toBeNull();
  });

  test("Import Data click calls onImport", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const item = queryByText("Import Data");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(mockOnImport).toHaveBeenCalledTimes(1);
  });

  test("shows Add Connection item when connections list is empty and click calls onAddConnection", () => {
    const onAddConnection = mock(() => {});
    const { queryByText } = render(
      <StudioMobileHeader {...defaults} connections={[]} activeConnection={null} onAddConnection={onAddConnection} />,
    );
    const item = queryByText("Add Connection");
    expect(item).not.toBeNull();
    // The "Add New" variant only renders when connections exist
    expect(queryByText("Add New")).toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);
    expect(onAddConnection).toHaveBeenCalledTimes(1);
  });

  test("draws neither Add item when the shell offers no add handler", () => {
    const listed = render(<StudioMobileHeader {...defaults} />);
    expect(listed.queryByText("Add New")).not.toBeNull();

    listed.rerender(<StudioMobileHeader {...defaults} onAddConnection={undefined} />);
    expect(listed.queryByText("Add New")).toBeNull();

    listed.rerender(
      <StudioMobileHeader {...defaults} connections={[]} activeConnection={null} onAddConnection={undefined} />,
    );
    expect(listed.queryByText("Add Connection")).toBeNull();
  });

  test("Copy Query click writes the editor query to the clipboard", () => {
    const writeText = mock(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const item = queryByText("Copy Query");
    expect(item).not.toBeNull();
    fireEvent.click(item!.closest('[role="menuitem"]')!);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect((writeText.mock.calls as unknown[][])[0][0]).toBe("SELECT 1");
  });

  test("Copy Query writes an empty string when the editor has no value", () => {
    // The header no longer receives `currentQuery` (X5): the copy reads the editor handle
    // alone, so an empty editor copies an empty string rather than a fallback that no
    // longer exists.
    const writeText = mock(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const emptyEditorRef = {
      current: {
        ...defaults.queryEditorRef.current,
        getValue: mock(() => ""),
      },
    };
    const { queryByText } = render(<StudioMobileHeader {...defaults} queryEditorRef={emptyEditorRef} />);
    fireEvent.click(queryByText("Copy Query")!.closest('[role="menuitem"]')!);

    expect(writeText).toHaveBeenCalledTimes(1);
    expect((writeText.mock.calls as unknown[][])[0][0]).toBe("");
  });

  // B43: this item reached `navigator.clipboard` unguarded, which is undefined over plain
  // HTTP off loopback — several distribution channels ship that way — so the write threw
  // inside the handler and the menu closed over an empty clipboard with nothing said.
  test("Copy Query says the copy failed when both write paths refuse", async () => {
    mockToastError.mockClear();
    Object.defineProperty(globalThis.navigator, "clipboard", { value: undefined, configurable: true });
    setExecCommand(() => false);

    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    fireEvent.click(queryByText("Copy Query")!.closest('[role="menuitem"]')!);

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(String((mockToastError.mock.calls as unknown[][])[0][0])).toContain("Could not copy");
  });

  test("renders a repository link in the header actions", () => {
    const { container } = render(<StudioMobileHeader {...defaults} />);
    const link = container.querySelector('a[aria-label="LibreDB Studio on GitHub"]');

    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe("https://github.com/libredb/libredb-studio");
    expect(link!.getAttribute("target")).toBe("_blank");
    expect(link!.getAttribute("rel")).toBe("noopener noreferrer");
  });

  // Asserted through the observable effect rather than `not.toThrow()`: the
  // handler swallows every storage error, so a throw assertion could not fail.
  test("following the repository link marks the star prompt handled", () => {
    localStorage.removeItem("libredb_star_prompt_handled");
    const { container } = render(<StudioMobileHeader {...defaults} />);
    const link = container.querySelector('a[aria-label="LibreDB Studio on GitHub"]')!;

    fireEvent.click(link);

    expect(localStorage.getItem("libredb_star_prompt_handled")).not.toBeNull();
    localStorage.removeItem("libredb_star_prompt_handled");
  });

  test("transactionActive=true shows TXN badge", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} transactionActive />);
    expect(queryByText("TXN")).not.toBeNull();
  });

  test("playgroundMode=true shows SANDBOX badge", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} playgroundMode />);
    expect(queryByText("SANDBOX")).not.toBeNull();
  });

  // ── The theme control (#401) ───────────────────────────────────────────────

  /**
   * `ThemeToggle` was mounted in `StudioDesktopHeader` only, inside a container that
   * is `hidden md:flex`, so a viewer at 390px started on dark and had no way to
   * leave it. The user menu is where the other once-per-session settings already
   * live, and where a theme preference is looked for.
   */
  test("offers every signed-in user the MCP settings screen", () => {
    const { getByText } = render(<StudioMobileHeader {...defaults} isAdmin={false} />);
    fireEvent.click(getByText("MCP"));
    expect(mockRouterPush).toHaveBeenCalledWith("/settings/mcp");
  });

  test("offers every signed-in user the sign-in security screen", () => {
    const { getByText } = render(<StudioMobileHeader {...defaults} isAdmin={false} />);
    fireEvent.click(getByText("Sign-in security"));
    expect(mockRouterPush).toHaveBeenCalledWith("/settings/authenticator");
  });

  test("the user menu carries a theme control", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    expect(queryByText("Switch to light theme")).not.toBeNull();
  });

  /**
   * As a button, not as a `menuitem` wrapping one: a button inside a menu item is
   * two interactive roles in the same place, and the row a screen reader announces
   * would not be the control it activates.
   */
  test("the theme control is a button of its own, not a menu row", () => {
    const { queryByText } = render(<StudioMobileHeader {...defaults} />);
    const control = queryByText("Switch to light theme")!.closest("button");
    expect(control).not.toBeNull();
    expect(control!.closest('[role="menuitem"]')).toBeNull();
  });

  describe("the read-only marker (#1089)", () => {
    test("renders beside the connection selector, titled with what it refuses", () => {
      const { getByText } = render(<StudioMobileHeader {...defaults} activeConnection={{ ...conn, readOnly: true }} />);
      const marker = getByText("Read-only");

      expect(marker.getAttribute("title")).toBe("Writes, value edits and maintenance are refused on this connection");
      // Row 1 reads the selector, the marker, then the Online badge.
      expect(marker.nextElementSibling).toBe(getByText("Online"));
    });

    test("renders for a connection to an engine Studio has no write path on, without the field", () => {
      // A planted engine whose grant of write reach is none: Studio has no write path on it.
      const catalog = withGrants(plantedClientCatalog(["acmeheadnowrite"]).client, "acmeheadnowrite", {
        writeReach: "none",
      });
      const noWrite = { ...conn, type: "acmeheadnowrite" } as unknown as typeof conn;
      const { getByText } = render(<StudioMobileHeader {...defaults} activeConnection={noWrite} />, { catalog });

      expect(getByText("Read-only").getAttribute("title")).toBe(
        "Writes, value edits and maintenance are refused on this connection",
      );
    });

    test("renders nothing for a read-write connection or for no connection", () => {
      const view = render(<StudioMobileHeader {...defaults} />);
      expect(view.queryByText("Read-only")).toBeNull();

      view.rerender(<StudioMobileHeader {...defaults} activeConnection={{ ...conn, readOnly: false }} />);
      expect(view.queryByText("Read-only")).toBeNull();

      view.rerender(<StudioMobileHeader {...defaults} activeConnection={null} />);
      expect(view.queryByText("Read-only")).toBeNull();
    });
  });
});
