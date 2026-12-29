import "../../setup-dom";

import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";
import { useEffect } from "react";
import { appFetch, holdWorkspaceOwner, onSessionEnded, reportWorkspaceOwnerMismatch } from "@/lib/config/base-path";

import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { useWorkspaceClaim, WorkspaceClaimOutsideGateError } from "@/hooks/use-workspace-claim";
import type { WorkspaceClaim } from "@/lib/storage/workspace-owner";

const SERVER_MODE = { "/api/storage/config": { json: { provider: "postgres", serverMode: true } } };

/** What the gate shows in place of the page while it cannot match the copy to the signed-in account. */
const ALERT_TEXT =
  "Studio could not confirm the signed-in account, so this browser's workspace is not shown. It asks again by itself; reload the page to ask now.";

/** Lets `ms` pass, so a timer due in it has fired. */
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** A page that reads the browser copy the moment it renders, as the admin and editor pages do. */
function CopyReader({ seen }: { seen: (string | null)[] }) {
  seen.push(localStorage.getItem("libredb_connections"), localStorage.getItem("libredb_workspace_tabs_v1:default"));
  return <p>workspace page</p>;
}

/** A page that reads the claim the gate rendered it for, as the editor's sync does. */
function ClaimReader({ seen }: { seen: WorkspaceClaim[] }) {
  seen.push(useWorkspaceClaim());
  return <p>workspace page</p>;
}

describe("WorkspaceOwnerGate", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("libredb_connections", JSON.stringify([{ id: "c1", name: "Warehouse" }]));
    localStorage.setItem("libredb_workspace_tabs_v1:default", JSON.stringify({ tabs: [{ query: "SELECT 1" }] }));
    localStorage.setItem("libredb_workspace_owner", "admin@libredb.org");
    localStorage.setItem("libredb_server_migrated", "2026-10-07");
  });

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
    localStorage.clear();
  });

  test("server mode: a page never reads a copy that belongs to a different account", async () => {
    mockGlobalFetch({
      ...SERVER_MODE,
      "/api/auth/me": { json: { user: { username: "user@libredb.org" } } },
    });
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    expect(await view.findByText("workspace page")).not.toBeNull();
    expect(seen.every((value) => value === null)).toBe(true);
    expect(localStorage.getItem("libredb_workspace_tabs_v1:default")).toBeNull();
    expect(localStorage.getItem("libredb_workspace_owner")).toBe("user@libredb.org");
  });

  test("server mode: the same account's page reads its copy", async () => {
    mockGlobalFetch({
      ...SERVER_MODE,
      "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
    });
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    expect(await view.findByText("workspace page")).not.toBeNull();
    expect(seen.at(-2)).toBe(JSON.stringify([{ id: "c1", name: "Warehouse" }]));
  });

  test("server mode: an unreadable signed-in account shows why and renders no page", async () => {
    mockGlobalFetch({
      ...SERVER_MODE,
      "/api/auth/me": { ok: false, status: 503, json: { error: "down" } },
    });
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(ALERT_TEXT);
    expect(seen).toEqual([]);
    expect(localStorage.getItem("libredb_workspace_owner")).toBe("admin@libredb.org");
  });

  test("server mode: a session that has ended sends the tab to sign in, with neither the page nor an alert", async () => {
    mockGlobalFetch({
      ...SERVER_MODE,
      "/api/auth/me": { status: 401, json: { authenticated: false } },
    });
    const signIn = mock(() => {});
    const unregister = onSessionEnded(signIn);
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1));
    unregister();
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByText("workspace page")).toBeNull();
    expect(seen).toEqual([]);
  });

  test("a storage mode that cannot be read shows why and renders no page for a copy bound to a server account", async () => {
    mockGlobalFetch({ "/api/storage/config": { ok: false, status: 502, json: { error: "down" } } });
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    expect((await view.findByRole("alert")).textContent).toBe(ALERT_TEXT);
    expect(seen).toEqual([]);
  });

  test("a storage mode that cannot be read shows no page for a copy never bound to a server account, and is asked again", async () => {
    localStorage.removeItem("libredb_workspace_owner");
    localStorage.removeItem("libredb_server_migrated");
    mockGlobalFetch({ "/api/storage/config": { ok: false, status: 502, json: { error: "down" } } });
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    expect((await view.findByRole("alert")).textContent).toBe(ALERT_TEXT);
    expect(seen).toEqual([]);
    expect(localStorage.getItem("libredb_workspace_owner")).toBeNull();

    mockGlobalFetch({ "/api/storage/config": { json: { provider: "local", serverMode: false } } });
    expect(await view.findByText("workspace page", {}, { timeout: 4000 })).not.toBeNull();
    expect(seen.at(-2)).toBe(JSON.stringify([{ id: "c1", name: "Warehouse" }]));
  });

  test("once the page is gone, another account is told to the page that is open then", async () => {
    mockGlobalFetch({
      ...SERVER_MODE,
      "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
    });
    const originalReload = window.location.reload;
    const reload = mock(() => {});
    Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
    const view = render(<WorkspaceOwnerGate>page</WorkspaceOwnerGate>);
    await view.findByText("page");
    view.unmount();
    try {
      reportWorkspaceOwnerMismatch();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window.location, "reload", {
        value: originalReload,
        configurable: true,
      });
    }
  });

  test("local mode: the page reads the browser copy as before", async () => {
    mockGlobalFetch({ "/api/storage/config": { json: { provider: "local", serverMode: false } } });
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );

    expect(await view.findByText("workspace page")).not.toBeNull();
    expect(seen.at(-2)).toBe(JSON.stringify([{ id: "c1", name: "Warehouse" }]));
    expect(localStorage.getItem("libredb_workspace_owner")).toBe("admin@libredb.org");
  });

  test("the page waits behind a loading indicator while the check is out, and an answer after unmount changes nothing", async () => {
    let answer: (value: Response) => void = () => {};
    globalThis.fetch = (() => new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch;
    const seen: (string | null)[] = [];

    const view = render(
      <WorkspaceOwnerGate>
        <CopyReader seen={seen} />
      </WorkspaceOwnerGate>,
    );
    expect(view.queryByText("workspace page")).toBeNull();
    const loading = view.getByTestId("view-loading");
    expect(loading.getAttribute("aria-label")).toBe("Checking the signed-in account");
    view.unmount();
    answer(new Response(JSON.stringify({ provider: "local", serverMode: false }), { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(seen).toEqual([]);
  });

  describe("the claim the page is rendered for", () => {
    for (const [what, routes, claim] of [
      [
        "server mode",
        { ...SERVER_MODE, "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } } },
        { mode: "server", owner: "admin@libredb.org" },
      ],
      ["local mode", { "/api/storage/config": { json: { provider: "local", serverMode: false } } }, { mode: "local" }],
    ] as const) {
      test(`hands the page the claim it rendered for: ${what}`, async () => {
        mockGlobalFetch(routes);
        const seen: WorkspaceClaim[] = [];

        const view = render(
          <WorkspaceOwnerGate>
            <ClaimReader seen={seen} />
          </WorkspaceOwnerGate>,
        );

        expect(await view.findByText("workspace page")).not.toBeNull();
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((value) => JSON.stringify(value) === JSON.stringify(claim))).toBe(true);
      });
    }

    test("a reader of the claim outside a gate is refused by name", () => {
      const quiet = mock(() => {});
      const original = console.error;
      console.error = quiet;
      try {
        expect(() => render(<ClaimReader seen={[]} />)).toThrow(WorkspaceClaimOutsideGateError);
      } finally {
        console.error = original;
      }
    });
  });

  describe("a check that failed is made again by itself", () => {
    type Paths = (calls: unknown[][]) => string[];
    const paths: Paths = (calls) =>
      calls.map((call) => new URL(typeof call[0] === "string" ? call[0] : "", "http://localhost:3000").pathname);

    // A test that calls jest.useFakeTimers() drives the gate's waits by hand. Its own timers go with it, so none
    // reaches the next test.
    afterEach(() => {
      jest.useRealTimers();
    });

    /** Lets the answers already given reach the gate, on the fake clock: promise steps only, no timer. */
    const settle = () =>
      act(async () => {
        for (let step = 0; step < 50; step++) await Promise.resolve();
      });

    /** Moves the fake clock by `ms` and lets the check a due timer started come to its end. */
    const advance = async (ms: number) => {
      act(() => {
        jest.advanceTimersByTime(ms);
      });
      await settle();
    };

    test("a storage mode that could not be read is asked for again by itself, and the page comes without a reload", async () => {
      let modeReads = 0;
      const fetchMock = mockGlobalFetch({
        "/api/storage/config": () =>
          modeReads++ === 0
            ? { status: 502, json: { error: "down" } }
            : { json: { provider: "postgres", serverMode: true } },
        "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
      });

      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );

      expect((await view.findByRole("alert")).textContent).toBe(ALERT_TEXT);
      expect(await view.findByText("workspace page", undefined, { timeout: 4000 })).not.toBeNull();
      expect(view.queryByRole("alert")).toBeNull();
      expect(paths(fetchMock.mock.calls as unknown[][])).toEqual([
        "/api/storage/config",
        "/api/storage/config",
        "/api/auth/me",
      ]);
    });

    test("an account that could not be read is asked for again the same way", async () => {
      let accountReads = 0;
      const fetchMock = mockGlobalFetch({
        ...SERVER_MODE,
        "/api/auth/me": () =>
          accountReads++ === 0
            ? { status: 503, json: { error: "down" } }
            : { json: { user: { username: "admin@libredb.org" } } },
      });

      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );

      expect((await view.findByRole("alert")).textContent).toBe(ALERT_TEXT);
      expect(await view.findByText("workspace page", undefined, { timeout: 4000 })).not.toBeNull();
      expect(paths(fetchMock.mock.calls as unknown[][]).filter((path) => path === "/api/auth/me")).toHaveLength(2);
    });

    test("it waits twice as long after each failure, up to 30 seconds", async () => {
      jest.useFakeTimers();
      const fetchMock = mockGlobalFetch({
        "/api/storage/config": { status: 502, json: { error: "down" } },
      });

      render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      await settle();
      let asked = 1;
      expect(fetchMock.mock.calls).toHaveLength(asked);

      for (const seconds of [1, 2, 4, 8, 16, 30, 30]) {
        await advance(seconds * 1000 - 1);
        expect(fetchMock.mock.calls).toHaveLength(asked);
        await advance(1);
        asked += 1;
        expect(fetchMock.mock.calls).toHaveLength(asked);
      }
    });

    for (const [what, unanswered, status, asked] of [
      ["storage mode", "/api/storage/config", 502, ["/api/storage/config"]],
      ["account", "/api/auth/me", 503, ["/api/storage/config", "/api/auth/me"]],
    ] as const) {
      test(`server mode: a failed answer for the ${what} that comes after the page is gone is not asked for again`, async () => {
        jest.useFakeTimers();
        const { promise, resolve } = Promise.withResolvers<MockFetchResponse>();
        const fetchMock = mockGlobalFetch({
          ...SERVER_MODE,
          "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
          [unanswered]: () => promise,
        });

        const view = render(
          <WorkspaceOwnerGate>
            <p>workspace page</p>
          </WorkspaceOwnerGate>,
        );
        await settle();
        expect(paths(fetchMock.mock.calls as unknown[][])).toEqual([...asked]);
        view.unmount();
        resolve({ status, json: { error: "down" } });
        await settle();
        await advance(2500);

        expect(paths(fetchMock.mock.calls as unknown[][])).toEqual([...asked]);
      });
    }

    for (const [what, unanswered, answer, asked] of [
      ["storage mode", "/api/storage/config", SERVER_MODE["/api/storage/config"], ["/api/storage/config"]],
      [
        "account",
        "/api/auth/me",
        { json: { user: { username: "admin@libredb.org" } } },
        ["/api/storage/config", "/api/auth/me"],
      ],
    ] as const) {
      test(`server mode: an answer for the ${what} that comes after the page is gone leaves nothing listening`, async () => {
        jest.useFakeTimers();
        const { promise, resolve } = Promise.withResolvers<MockFetchResponse>();
        const fetchMock = mockGlobalFetch({
          ...SERVER_MODE,
          "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
          [unanswered]: () => promise,
        });

        const view = render(
          <WorkspaceOwnerGate>
            <p>workspace page</p>
          </WorkspaceOwnerGate>,
        );
        await settle();
        expect(paths(fetchMock.mock.calls as unknown[][])).toEqual([...asked]);
        view.unmount();
        resolve(answer);
        await settle();
        // The check itself runs to its end: the mode, then the account.
        expect(paths(fetchMock.mock.calls as unknown[][])).toEqual(["/api/storage/config", "/api/auth/me"]);

        expect(document.visibilityState).toBe("visible");
        act(() => {
          window.dispatchEvent(new window.StorageEvent("storage", { key: "libredb_workspace_owner", newValue: null }));
          document.dispatchEvent(new window.Event("visibilitychange"));
        });
        await settle();

        expect(paths(fetchMock.mock.calls as unknown[][])).toEqual(["/api/storage/config", "/api/auth/me"]);
      });
    }

    test("it stops asking with the page", async () => {
      const fetchMock = mockGlobalFetch({
        "/api/storage/config": { status: 502, json: { error: "down" } },
      });

      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      await view.findByRole("alert");
      view.unmount();
      await wait(1500);

      expect(fetchMock.mock.calls).toHaveLength(1);
    });

    test("a session that has ended is not asked for again", async () => {
      const fetchMock = mockGlobalFetch({
        ...SERVER_MODE,
        "/api/auth/me": { status: 401, json: { authenticated: false } },
      });
      const signIn = mock(() => {});
      const unregister = onSessionEnded(signIn);

      render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1));
      await wait(1500);
      unregister();

      expect(fetchMock.mock.calls).toHaveLength(2);
      expect(signIn).toHaveBeenCalledTimes(1);
    });
  });

  describe("another tab changes whose copy this is", () => {
    const original = window.location.reload;
    let reload: ReturnType<typeof mock>;

    beforeEach(() => {
      reload = mock(() => {});
      Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
    });

    afterEach(() => {
      Object.defineProperty(window.location, "reload", { value: original, configurable: true });
    });

    function ownerChanged(key: string | null, owner: string | null) {
      if (owner === null) localStorage.removeItem("libredb_workspace_owner");
      else localStorage.setItem("libredb_workspace_owner", owner);
      act(() => {
        window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: owner }));
      });
    }

    test("server mode: a different account signing in elsewhere drops the page and reloads", async () => {
      mockGlobalFetch({
        ...SERVER_MODE,
        "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
      });
      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      expect(await view.findByText("workspace page")).not.toBeNull();

      ownerChanged("libredb_workspace_owner", "user@libredb.org");

      expect(view.queryByText("workspace page")).toBeNull();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    for (const [what, key] of [
      ["a sign-out elsewhere", "libredb_workspace_owner"],
      ["a browser copy cleared elsewhere", null],
    ] as const) {
      test(`server mode: ${what} drops the page and reloads`, async () => {
        mockGlobalFetch({
          ...SERVER_MODE,
          "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
        });
        const view = render(
          <WorkspaceOwnerGate>
            <p>workspace page</p>
          </WorkspaceOwnerGate>,
        );
        expect(await view.findByText("workspace page")).not.toBeNull();

        ownerChanged(key, null);

        expect(view.queryByText("workspace page")).toBeNull();
        expect(reload).toHaveBeenCalledTimes(1);
      });
    }

    test("server mode: other keys, and the same owner written again, keep the page", async () => {
      mockGlobalFetch({
        ...SERVER_MODE,
        "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
      });
      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      expect(await view.findByText("workspace page")).not.toBeNull();

      act(() => {
        window.dispatchEvent(new window.StorageEvent("storage", { key: "libredb_history", newValue: "[]" }));
      });
      ownerChanged("libredb_workspace_owner", "admin@libredb.org");

      expect(view.queryByText("workspace page")).not.toBeNull();
      expect(reload).not.toHaveBeenCalled();
    });

    test("server mode: the owner key removed elsewhere drops the page, even when the same name is written right after", async () => {
      // Another tab claiming for the same account clears the copy and records the name again; this
      // page's pulled data is gone from the copy all the same.
      mockGlobalFetch({
        ...SERVER_MODE,
        "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
      });
      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      expect(await view.findByText("workspace page")).not.toBeNull();

      act(() => {
        window.dispatchEvent(
          new window.StorageEvent("storage", {
            key: "libredb_workspace_owner",
            oldValue: "admin@libredb.org",
            newValue: null,
          }),
        );
      });

      expect(view.queryByText("workspace page")).toBeNull();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test("local mode: an owner key written elsewhere changes nothing", async () => {
      mockGlobalFetch({
        "/api/storage/config": { json: { provider: "local", serverMode: false } },
      });
      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      expect(await view.findByText("workspace page")).not.toBeNull();

      ownerChanged("libredb_workspace_owner", "user@libredb.org");

      expect(view.queryByText("workspace page")).not.toBeNull();
      expect(reload).not.toHaveBeenCalled();
    });

    test("the page stops listening once it is gone", async () => {
      mockGlobalFetch({
        ...SERVER_MODE,
        "/api/auth/me": { json: { user: { username: "admin@libredb.org" } } },
      });
      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      expect(await view.findByText("workspace page")).not.toBeNull();
      view.unmount();

      ownerChanged("libredb_workspace_owner", "user@libredb.org");

      expect(reload).not.toHaveBeenCalled();
    });
  });

  describe("the tab is shown again", () => {
    const original = window.location.reload;
    let reload: ReturnType<typeof mock>;
    /** The account GET /api/auth/me names; null answers 503. */
    let signedIn: string | null;

    beforeEach(() => {
      reload = mock(() => {});
      Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
      signedIn = "admin@libredb.org";
    });

    afterEach(() => {
      Object.defineProperty(window.location, "reload", { value: original, configurable: true });
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    });

    function shown(state: "visible" | "hidden" = "visible") {
      Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
      act(() => {
        document.dispatchEvent(new window.Event("visibilitychange"));
      });
    }

    async function renderPage(routes: Parameters<typeof mockGlobalFetch>[0]) {
      const fetchMock = mockGlobalFetch(routes);
      const view = render(
        <WorkspaceOwnerGate>
          <p>workspace page</p>
        </WorkspaceOwnerGate>,
      );
      expect(await view.findByText("workspace page")).not.toBeNull();
      return { view, fetchMock, asked: () => fetchMock.mock.calls.length };
    }

    const SERVER_ROUTES = {
      ...SERVER_MODE,
      "/api/auth/me": () =>
        signedIn === null ? { status: 503, json: { error: "down" } } : { json: { user: { username: signedIn } } },
    };

    test("server mode: a different account signed in since then drops the page and reloads", async () => {
      // A sign-in can land on a page that records no owner (an unknown address), so no storage
      // event reaches this tab; the account is asked again when the tab is shown.
      const { view } = await renderPage(SERVER_ROUTES);
      signedIn = "user@libredb.org";

      shown();

      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(view.queryByText("workspace page")).toBeNull();
    });

    test("server mode: the same account keeps the page", async () => {
      const { view, asked } = await renderPage(SERVER_ROUTES);
      const before = asked();

      shown();

      await waitFor(() => expect(asked()).toBe(before + 1));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reload).not.toHaveBeenCalled();
      expect(view.queryByText("workspace page")).not.toBeNull();
    });

    test("server mode: a session that has ended since then drops the page and sends the tab to sign in", async () => {
      const signIn = mock(() => {});
      const unregister = onSessionEnded(signIn);
      const { view } = await renderPage({
        ...SERVER_ROUTES,
        "/api/auth/me": () =>
          signedIn === null
            ? { status: 401, json: { authenticated: false } }
            : { json: { user: { username: signedIn } } },
      });
      signedIn = null;

      shown();

      await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1));
      unregister();
      expect(view.queryByText("workspace page")).toBeNull();
      expect(view.queryByRole("alert")).toBeNull();
      expect(reload).not.toHaveBeenCalled();
    });

    test("server mode: a page that says it stays is kept when the session has ended", async () => {
      const unregister = onSessionEnded(() => true);
      const { view, asked } = await renderPage({
        ...SERVER_ROUTES,
        "/api/auth/me": () =>
          signedIn === null
            ? { status: 401, json: { authenticated: false } }
            : { json: { user: { username: signedIn } } },
      });
      const before = asked();
      signedIn = null;
      shown();
      await waitFor(() => expect(asked()).toBe(before + 1));
      await wait(10);
      unregister();
      expect(view.queryByText("workspace page")).not.toBeNull();

      // It still listens: another account in the meantime takes the page away.
      signedIn = "user@libredb.org";
      shown();
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(view.queryByText("workspace page")).toBeNull();
    });

    test("server mode: the page is gone before the reload, so nothing on it asks to stay", async () => {
      /** A page that asks before it is closed, as one with typed text does. */
      function Asking() {
        useEffect(() => {
          const ask = (event: Event) => event.preventDefault();
          window.addEventListener("beforeunload", ask);
          return () => window.removeEventListener("beforeunload", ask);
        }, []);
        return <p>asking page</p>;
      }
      const asks = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));
      const atReload: boolean[] = [];
      reload.mockImplementation(() => void atReload.push(asks()));
      mockGlobalFetch({
        ...SERVER_ROUTES,
        "/api/storage/x": { status: 409, json: { error: "x", code: "WORKSPACE_OWNER_MISMATCH" } },
      });
      const open = async () => {
        const view = render(
          <WorkspaceOwnerGate>
            <Asking />
          </WorkspaceOwnerGate>,
        );
        await view.findByText("asking page");
        // What has just been drawn listens only once its effects have run.
        await act(async () => {});
        expect(asks()).toBe(true);
        return view;
      };
      const first = await open();
      signedIn = "user@libredb.org";
      // Outside act, which would hold the unmount back until its end.
      document.dispatchEvent(new window.Event("visibilitychange"));
      await waitFor(() => expect(atReload).toEqual([false]));
      first.unmount();

      // The same where a request of the page is the first to hear of the other account.
      const second = await open();
      await appFetch("/api/storage/x");
      expect(atReload).toEqual([false, false]);
      expect(second.queryByText("asking page")).toBeNull();
      holdWorkspaceOwner(null);
    });

    test("server mode: an account that cannot be read now keeps the page as it is", async () => {
      const { view, asked } = await renderPage(SERVER_ROUTES);
      const before = asked();
      signedIn = null;

      shown();

      await waitFor(() => expect(asked()).toBe(before + 1));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reload).not.toHaveBeenCalled();
      expect(view.queryByText("workspace page")).not.toBeNull();
    });

    test("server mode: a tab that is hidden asks nothing", async () => {
      const { asked } = await renderPage(SERVER_ROUTES);
      const before = asked();

      shown("hidden");

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(asked()).toBe(before);
      expect(reload).not.toHaveBeenCalled();
    });

    test("local mode: a tab shown again asks nothing", async () => {
      const { asked } = await renderPage({
        "/api/storage/config": { json: { provider: "local", serverMode: false } },
      });
      const before = asked();

      shown();

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(asked()).toBe(before);
      expect(reload).not.toHaveBeenCalled();
    });

    test("an answer that arrives after the page is gone, or after it already left, reloads once at most", async () => {
      const { view } = await renderPage(SERVER_ROUTES);
      signedIn = "user@libredb.org";

      shown();
      ownerChanged();
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      view.unmount();
      shown();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reload).toHaveBeenCalledTimes(1);

      function ownerChanged() {
        localStorage.setItem("libredb_workspace_owner", "user@libredb.org");
        act(() => {
          window.dispatchEvent(
            new window.StorageEvent("storage", {
              key: "libredb_workspace_owner",
              newValue: "user@libredb.org",
            }),
          );
        });
      }
    });
  });
});
