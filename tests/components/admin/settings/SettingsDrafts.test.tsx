/**
 * What is typed on Admin, Settings (src/components/admin/settings/SettingsDrafts.tsx), on the whole of Admin with the
 * gate around it: it outlives a visit of another section and an ended session, and goes with a word when Admin is left.
 */
import "../../../setup-dom";
import { mockToastError } from "../../../helpers/mock-sonner";
import { mockRouterPush, resetMockPathname, setMockPathname } from "../../../helpers/mock-navigation";

import { readFileSync } from "node:fs";
import path from "node:path";
import { Glob } from "bun";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { useRouter } from "next/navigation";
import type { NextRouter } from "next/router";
import type { ReactNode } from "react";
import AdminDashboard from "@/components/admin/AdminDashboard";
import { AdminLink } from "@/components/admin/AdminLink";
import { useSettingsDrafts } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { appFetch, holdWorkspaceOwner, onSessionEnded } from "@/lib/config/base-path";
import { WORKSPACE_OWNER_KEY } from "@/lib/storage/local-storage";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  limitRows,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
  storedValue,
  UPLOAD,
} from "../../../helpers/settings-answer";

const ENDED = {
  status: 401,
  json: { error: "Session expired. Sign in again.", code: "AUTH_REQUIRED" },
};
const saved = (version: number, text: string) =>
  settingsAnswer({
    record: settingsRecord({ version }),
    settings: limitRows({ saved: { [UPLOAD]: text } }),
  });
/** A record to decide about, for a session whose sign-in is too old for it. */
const undecided = settingsAnswer({
  record: settingsRecord({
    state: "refused",
    reason: "changed",
    version: 8,
    heldVersion: 7,
    sentence: "Changed.",
  }),
  signedInRecently: false,
  settings: limitRows().map((row) => (row.name === UPLOAD ? { ...row, stored: storedValue({ held: "5" }) } : row)),
});

const originalReload = window.location.reload;
const reload = mock(() => {});
const redirect = mock(() => {});
let unregister = () => {};
let account: string | null;
let answer: SettingsAnswer;
let post: () => MockFetchResponse | Promise<MockFetchResponse>;
let logout: MockFetchResponse;
/** The answer to who is signed in. */
let signedIn: () => MockFetchResponse | Promise<MockFetchResponse>;

beforeEach(() => {
  localStorage.clear();
  for (const seen of [reload, redirect, mockToastError, mockRouterPush]) seen.mockClear();
  Object.defineProperty(window.location, "reload", { value: reload, configurable: true });
  unregister = onSessionEnded(redirect);
  setMockPathname("/admin/settings");
  account = "admin@example.com";
  answer = settingsAnswer();
  logout = { json: { success: true } };
  signedIn = () =>
    account === null ? { status: 401, json: { authenticated: false } } : { json: { user: { username: account } } };
  mockGlobalFetch({
    "/api/storage/config": { json: { provider: "sqlite", serverMode: true } },
    "/api/auth/me": () => signedIn(),
    "/api/auth/logout": () => {
      if (logout.status === undefined) account = null;
      return logout;
    },
    "/api/admin/storage-owners": { json: { keys: null } },
    "/api/other": () => (account === null ? ENDED : { json: {} }),
    [SETTINGS_PATH]: (request) => {
      if (account === null) return ENDED;
      return request.method === "POST" ? post() : { json: answer };
    },
  });
});

afterEach(() => {
  cleanup();
  unregister();
  restoreGlobalFetch();
  resetMockPathname();
  holdWorkspaceOwner(null);
  localStorage.clear();
  Object.defineProperty(window.location, "reload", { value: originalReload, configurable: true });
});

/** A link follows a click only below a router; outside the bundler `next/link` looks for this one. */
function Router({ children }: { children: ReactNode }) {
  return <RouterContext.Provider value={useRouter() as unknown as NextRouter}>{children}</RouterContext.Provider>;
}

const admin = (section: "settings" | "accounts") => (
  <Router>
    <WorkspaceOwnerGate>
      <AdminDashboard>{section === "settings" ? <SettingsTab /> : <p>accounts</p>}</AdminDashboard>
    </WorkspaceOwnerGate>
  </Router>
);

/** Another section with the links some sections have beside the row of all of them. */
const adminWithLinks = (
  <Router>
    <WorkspaceOwnerGate>
      <AdminDashboard>
        <AdminLink to="audit">All events</AdminLink>
        <AdminLink to="editor">Connect a database</AdminLink>
      </AdminDashboard>
    </WorkspaceOwnerGate>
  </Router>
);

/** Admin, open on Settings with `text` typed for uploads. */
async function typed(text = "5") {
  const view = render(admin("settings"));
  const field = () => view.findByLabelText("Largest upload") as Promise<HTMLInputElement>;
  fireEvent.change(await field(), { target: { value: text } });
  const go = (section: "settings" | "accounts") => act(async () => view.rerender(admin(section)));
  return { view, field, go };
}

/** The tab is shown again, and what that asks is answered. Outside `act`, which would show only the end of it. */
async function shown() {
  // What has just been drawn listens only once its effects have run.
  await act(async () => {});
  document.dispatchEvent(new window.Event("visibilitychange"));
  // Turns of the event loop and no span of time, which a busy machine can let go by without running any of this.
  for (let turn = 0; turn < 40; turn++) await new Promise((resolve) => setTimeout(resolve, 1));
}

const asks = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));

describe("another section", () => {
  test("the text is still there afterwards, as not saved, and the browser asks before the page is closed", async () => {
    const { view, field, go } = await typed();
    expect(view.getByText("Not saved yet.")).not.toBeNull();
    await go("accounts");
    expect(asks()).toBe(true);
    await go("settings");
    expect((await field()).value).toBe("5");
    expect(view.getByText("Not saved yet.")).not.toBeNull();
    fireEvent.change(await field(), { target: { value: "" } });
    expect(view.queryByText("Not saved yet.")).toBeNull();
    expect(asks()).toBe(false);
  });

  test("a text that was saved meanwhile does not come back as not saved", async () => {
    const { view, field, go } = await typed();
    await go("accounts");
    answer = saved(4, "5");
    await go("settings");
    expect((await field()).value).toBe("5");
    expect(view.queryByText("Not saved yet.")).toBeNull();
    expect(asks()).toBe(false);
  });

  test("a save that still runs is waited for, so the page shows what became of it", async () => {
    let end: (response: MockFetchResponse) => void = () => {};
    post = () => new Promise((resolve) => (end = resolve));
    const { view, field, go } = await typed();
    fireEvent.submit(view.getByRole("form", { name: "File limits" }));
    await go("accounts");
    await go("settings");
    expect(view.getByText("Loading settings")).not.toBeNull();
    answer = saved(4, "5");
    await act(async () => end({ json: answer }));
    expect((await field()).value).toBe("5");
    expect(view.queryByText("Not saved yet.")).toBeNull();
  });
});

describe("a link inside another section", () => {
  test("to a section asks for the session first, and out of Admin asks as Editor does", async () => {
    const { view } = await typed();
    await act(async () => view.rerender(adminWithLinks));
    account = null;
    fireEvent.click(view.getByRole("link", { name: "All events" }));
    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockRouterPush).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("link", { name: "Connect a database" }));
    const dialog = view.getByRole("alertdialog", { name: "Leave Admin?" });
    expect(mockRouterPush).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Open the editor" }));
    expect(mockRouterPush).toHaveBeenCalledWith("/");
    expect(asks()).toBe(false);
  });

  test("is an AdminLink in every file of Admin, so that none of them loses the text without a word", () => {
    const files = [...new Glob("src/{app,components}/admin/**/*.tsx").scanSync(".")].map((file) =>
      file.split(path.sep).join("/"),
    );
    expect(files.length).toBeGreaterThan(20);
    expect(files.filter((file) => readFileSync(file, "utf8").includes("next/link"))).toEqual([
      "src/components/admin/AdminLink.tsx",
    ]);
  });

  test("is a plain link while nothing is typed", async () => {
    const view = render(adminWithLinks);
    fireEvent.click(await view.findByRole("link", { name: "Connect a database" }));
    expect(mockRouterPush).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("alertdialog")).toBeNull();
  });
});

describe("the row of sections while something is typed", () => {
  const open = (view: Awaited<ReturnType<typeof typed>>["view"], name: string) =>
    fireEvent.click(view.getByRole("link", { name }));

  test("opens the section clicked last, also when the answer to an earlier click comes later", async () => {
    const { view } = await typed();
    const answers: ((response: MockFetchResponse) => void)[] = [];
    signedIn = () => new Promise((resolve) => answers.push(resolve));
    open(view, "Accounts");
    open(view, "Audit");
    await waitFor(() => expect(answers).toHaveLength(2));
    const me = { json: { user: { username: "admin@example.com" } } };
    await act(async () => answers[1]?.(me));
    await act(async () => answers[0]?.(me));
    expect(mockRouterPush).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/audit");

    open(view, "Accounts");
    await waitFor(() => expect(answers).toHaveLength(3));
    fireEvent.click(view.getByRole("button", { name: "Editor" }));
    await act(async () => answers[2]?.(me));
    expect(view.getByRole("alertdialog", { name: "Leave Admin?" })).not.toBeNull();
    expect(mockRouterPush).toHaveBeenCalledTimes(1);
  });

  test("opens it also when the server does not say who is signed in, since the section says that itself", async () => {
    const { view } = await typed();
    signedIn = () => ({ status: 503, json: { error: "down" } });
    open(view, "Accounts");
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith("/admin/accounts"));
  });

  test("another account opens none: the page goes, and the browser asks nothing", async () => {
    const { view } = await typed();
    account = "user@example.com";
    open(view, "Accounts");
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(view.queryByRole("form")).toBeNull();
    expect(asks()).toBe(false);
  });
});

describe("a session that ends while something is typed", () => {
  test("the way to another section stays shut, says so, and opens again after the sign-in", async () => {
    const { view, field, go } = await typed();
    account = null;
    fireEvent.click(view.getByRole("link", { name: "Accounts" }));
    await waitFor(() => expect(view.getByText(/^Your session has ended\. Your text is still here/)).not.toBeNull());
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect((await field()).value).toBe("5");
    await go("accounts");
    fireEvent.click(view.getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockRouterPush).not.toHaveBeenCalled();
    account = "admin@example.com";
    fireEvent.click(view.getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledTimes(1));
    expect(mockRouterPush).toHaveBeenCalledWith("/admin/settings");
  });

  test("the tab shown again keeps the page, and after the sign-in the values are fresh and the text can be saved", async () => {
    const { view, field } = await typed();
    account = null;
    await shown();
    const link = view.getByRole("link", { name: "Sign in again in a new tab" });
    expect((await field()).value).toBe("5");
    expect(redirect).not.toHaveBeenCalled();
    link.focus();
    await shown();
    expect(view.getByText(/^Your session has ended\. Your text is still here/)).not.toBeNull();

    account = "admin@example.com";
    answer = saved(6, "77");
    await shown();
    expect(view.queryByText(/session has ended/)).toBeNull();
    expect(view.getByText("Saved now: 77 bytes")).not.toBeNull();
    expect((await field()).value).toBe("5");
    expect(view.getByText("Not saved yet.")).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  test("on another section a message says it, and Settings leads to the sign-in", async () => {
    const { view, field, go } = await typed();
    await go("accounts");
    account = null;
    await act(async () => void (await appFetch("/api/other")));
    expect((mockToastError.mock.calls as unknown[][])[0]?.[0]).toBe(
      "Your session has ended. What you typed on Settings is still here: sign in again in a new tab, then come back.",
    );
    expect(redirect).not.toHaveBeenCalled();
    expect(view.getByText("accounts")).not.toBeNull();

    await go("settings");
    expect((await view.findByRole("alert")).textContent).toContain(
      "The settings could not be read. Your session has ended. What you typed is still here: sign in again in a new tab, then come back.",
    );
    expect(view.getByRole("link", { name: "Sign in again in a new tab" })).not.toBeNull();
    account = "admin@example.com";
    await shown();
    expect((await field()).value).toBe("5");
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByText(/session has ended/)).toBeNull();
  });

  test("with nothing typed the browser goes to sign in", async () => {
    const { field } = await typed();
    fireEvent.change(await field(), { target: { value: "" } });
    account = null;
    await shown();
    expect(redirect).toHaveBeenCalled();
  });

  test("another account takes the page away, and the browser asks nothing", async () => {
    const { view } = await typed();
    const atReload: boolean[] = [];
    reload.mockImplementation(() => void atReload.push(asks()));
    account = "user@example.com";
    document.dispatchEvent(new window.Event("visibilitychange"));
    await waitFor(() => expect(atReload).toEqual([false]));
    expect(view.queryByRole("form")).toBeNull();
    reload.mockImplementation(() => {});
  });
});

describe("Sign in again for a decision", () => {
  test("with a text typed it signs out and stays, says so, and reads the settings when the person is back", async () => {
    const { view, field } = await typed("6");
    answer = undecided;
    post = () => ({
      status: 409,
      json: { error: "Decide first.", reason: "settings-record-refused" },
    });
    fireEvent.submit(view.getByRole("form", { name: "File limits" }));
    const button = await view.findByRole("button", { name: "Sign in again" });

    logout = { status: 500, json: { error: "down" } };
    fireEvent.click(button);
    expect(await view.findByText(/^Studio could not sign you out/)).not.toBeNull();
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("false"));

    logout = { json: { success: true } };
    button.focus();
    fireEvent.click(button);
    const sentence = "You are signed out. Your text is still here: sign in again in a new tab, then come back.";
    const panel = view.getByRole("region", { name: "The stored settings need your decision" });
    expect(await within(panel).findByText(sentence)).not.toBeNull();
    expect(within(panel).queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(document.activeElement).toBe(within(panel).getByRole("link", { name: "Sign in again in a new tab" }));
    expect((await field()).value).toBe("6");
    expect(localStorage.getItem(WORKSPACE_OWNER_KEY)).toBe("admin@example.com");

    account = "admin@example.com";
    answer = { ...undecided, signedInRecently: true };
    await shown();
    expect(view.queryByText(sentence)).toBeNull();
    expect((within(panel).getByRole("button", { name: /^Keep/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((await field()).value).toBe("6");
  });

  test("a sign-in made in another tab is seen when this one is shown again", async () => {
    answer = undecided;
    const view = render(admin("settings"));
    expect(await view.findByRole("button", { name: "Sign in again" })).not.toBeNull();
    answer = { ...undecided, signedInRecently: true };
    await shown();
    expect(view.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });
});

describe("leaving Admin", () => {
  const SENTENCE = "What you typed on Settings is not saved and will be lost.";

  test("the page lets go of the text on its way out, because the browser can show it again as it was", async () => {
    const { view, field } = await typed();
    window.dispatchEvent(new window.Event("pagehide"));
    expect((await field()).value).toBe("");
    expect(view.queryByText("Not saved yet.")).toBeNull();
    expect(asks()).toBe(false);
  });

  test("Editor asks first; staying keeps the text and leaving goes", async () => {
    const { view, field } = await typed();
    const editor = view.getByRole("button", { name: "Editor" });
    editor.focus();
    fireEvent.click(editor);
    const dialog = view.getByRole("alertdialog", { name: "Leave Admin?" });
    expect(within(dialog).getByText(SENTENCE)).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Stay on Admin" }));
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect((await field()).value).toBe("5");
    expect(mockRouterPush).not.toHaveBeenCalled();

    fireEvent.click(editor);
    fireEvent.click(view.getByRole("button", { name: "Open the editor" }));
    expect(mockRouterPush).toHaveBeenCalledWith("/");
    expect(asks()).toBe(false);
  });

  test("Logout asks first, keeps the text when it fails, and lets go of it when it is done", async () => {
    const { view, field } = await typed();
    const leave = async () => {
      fireEvent.click(view.getByRole("button", { name: "Logout" }));
      const dialog = view.getByRole("alertdialog", { name: "Leave Admin?" });
      expect(within(dialog).getByText(SENTENCE)).not.toBeNull();
      await act(async () => void fireEvent.click(within(dialog).getByRole("button", { name: "Log out" })));
    };
    logout = { status: 500, json: { error: "down" } };
    await leave();
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith("Failed to logout"));
    expect((await field()).value).toBe("5");
    logout = { json: { success: true } };
    await leave();
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith("/login"));
    expect(asks()).toBe(false);
  });

  test("the browser does not ask again when Logout goes on to the identity provider", async () => {
    const { view } = await typed();
    logout = { json: { redirectUrl: "https://idp.example.com/logout" } };
    const original = Object.getOwnPropertyDescriptor(window, "location");
    const asked: boolean[] = [];
    const location = {
      set href(_address: string) {
        asked.push(asks());
      },
    };
    fireEvent.click(view.getByRole("button", { name: "Logout" }));
    Object.defineProperty(window, "location", { value: location, configurable: true });
    try {
      // Outside `act`, as in a browser: nothing waits for the page to be drawn again.
      view.getByRole("button", { name: "Log out" }).click();
      await waitFor(() => expect(asked).toEqual([false]));
    } finally {
      if (original !== undefined) Object.defineProperty(window, "location", original);
    }
  });

  test("with nothing typed neither asks", async () => {
    const view = render(admin("accounts"));
    fireEvent.click(await view.findByRole("button", { name: "Editor" }));
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(mockRouterPush).toHaveBeenCalledWith("/");
  });
});

test("the texts are asked for only below their provider", () => {
  const quiet = console.error;
  console.error = () => {};
  function Reader() {
    useSettingsDrafts();
    return null;
  }
  try {
    expect(() => render(<Reader />)).toThrow("outside SettingsDraftsProvider");
  } finally {
    console.error = quiet;
  }
});
