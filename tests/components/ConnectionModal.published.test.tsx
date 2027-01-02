import "../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";

import type { DatabaseConnection } from "@/lib/types";
import { publishedLibraryPackageEngines } from "../helpers/planted-client-catalog";

// The library's build carries the packages the distribution lists, PostgreSQL's among them, so `LIBRARY_CATALOG`
// serves their engines; the dialog is imported after the mock and dynamically, for the reason
// tests/components/studio/embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze(publishedLibraryPackageEngines()),
}));
const { ConnectionModal } = await import("@/exports/components");

/**
 * The published connection dialog rendered as a host renders it: imported from the package's components entry and
 * rendered with the testing library's own `render`, inside no engine catalog of the host's. The package exports no
 * catalog value, so the dialog serves the library's catalog itself (src/workspace/library-catalog.ts), as the published
 * `StudioWorkspace` does, and a reader of the catalog under it decides with that catalog.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

function hostDialog(editConnection?: DatabaseConnection) {
  return render(
    <ConnectionModal
      isOpen
      onClose={mock(() => {})}
      onConnect={mock<(conn: DatabaseConnection) => void>(() => {})}
      editConnection={editConnection}
      onTestConnection={mock(async () => ({ success: true }))}
    />,
  );
}

describe("the published ConnectionModal in a host that renders no engine catalog", () => {
  test("opens its form, with the actions a new connection offers", () => {
    hostDialog();

    expect(screen.getByRole("dialog")).toBeTruthy();
    // A new connection names no engine until one is chosen: the actions follow the choice.
    fireEvent.click(screen.getByRole("button", { name: "PostgreSQL" }));
    expect(screen.getByRole("button", { name: /Test Connection/ })).toBeTruthy();
  });

  test("the library's connection dialog draws no AI access panel", () => {
    hostDialog({ id: "p", name: "DB", type: "postgres", host: "db.internal", createdAt: new Date(0) });

    expect(screen.queryByTestId("connection-ai-access-toggle")).toBeNull();
  });

  test("a host that hands the library's dialog an AI access panel still gets none drawn", () => {
    const aiAccessPanel = mock(() => <div data-testid="host-ai-access" />);
    // The published props declare no such member: a host can hand it only around the types, as plain JavaScript does.
    const props = { aiAccessPanel } as unknown as Record<string, never>;
    render(
      <ConnectionModal
        isOpen
        onClose={mock(() => {})}
        onConnect={mock<(conn: DatabaseConnection) => void>(() => {})}
        editConnection={{ id: "p", name: "DB", type: "postgres", host: "db.internal", createdAt: new Date(0) }}
        onTestConnection={mock(async () => ({ success: true }))}
        {...props}
      />,
    );

    expect(screen.queryByTestId("host-ai-access")).toBeNull();
    expect(aiAccessPanel).not.toHaveBeenCalled();
  });

  test("a host that hands the library's dialog the engines not in use still gets none drawn, and nothing is asked", () => {
    const list = mock(() => <div data-testid="host-unused" />);
    const pasted = mock(() => <div data-testid="host-pasted" />);
    const asked = mock(async () => new Response("{}"));
    const realFetch = globalThis.fetch;
    globalThis.fetch = asked as unknown as typeof fetch;
    try {
      // Declared by the published props as little as the panel above.
      const props = { unusedEngines: { list, pasted }, initialSearch: "postgres" } as unknown as Record<string, never>;
      render(
        <ConnectionModal
          isOpen
          onClose={mock(() => {})}
          onConnect={mock<(conn: DatabaseConnection) => void>(() => {})}
          onTestConnection={mock(async () => ({ success: true }))}
          {...props}
        />,
      );

      const search = screen.getByRole("searchbox", { name: "Search engines" }) as HTMLInputElement;
      expect(search.value).toBe("");
      fireEvent.change(search, { target: { value: "acmefoo" } });
      expect(screen.getByText('No engine or compatible product matches "acmefoo".')).toBeTruthy();
      expect(screen.queryByTestId("host-unused")).toBeNull();
      expect(screen.queryByText(/not in use/)).toBeNull();
      expect(list).not.toHaveBeenCalled();
      expect(pasted).not.toHaveBeenCalled();
      expect(asked).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("reads an engine's grants from the library's catalog: the SSH tunnel Studio grants the edited engine is offered", () => {
    hostDialog({ id: "p", name: "DB", type: "postgres", host: "db.internal", createdAt: new Date(0) });

    expect(screen.getByText("SSH Tunnel")).toBeTruthy();
  });
});
