/**
 * Admin, Settings (src/components/admin/tabs/SettingsTab.tsx): the settings of GET /api/admin/settings by group, each
 * with its value or that it is set, its source and how to change it, the search over them, and a failed read.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { createErrorResponse } from "@/lib/api/errors";
import { RateLimitError } from "@/lib/api/rate-limit";
import type { SettingRow } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";

const PATH = "/api/admin/settings";

function setting(row: Partial<SettingRow> & Pick<SettingRow, "name" | "group" | "label">): SettingRow {
  return {
    help: `What ${row.label} does.`,
    secret: false,
    source: "unset",
    value: null,
    isSet: false,
    default: null,
    defaultsByProvider: null,
    fixedAtBuild: false,
    control: null,
    lockedBy: null,
    stored: null,
    problem: null,
    ...row,
  };
}

const ROWS: readonly SettingRow[] = [
  setting({
    name: "LLM_MODEL",
    group: "ai",
    label: "Model",
    source: "environment",
    value: "model-a",
    isSet: true,
    default: "model-b",
  }),
  setting({ name: "LLM_API_KEY", group: "ai", label: "API key", secret: true, source: "environment", isSet: true }),
  setting({ name: "LLM_API_URL", group: "ai", label: "API address", source: "environment", isSet: true }),
  setting({
    name: "LIBREDB_MCP_ENABLED",
    group: "mcp",
    label: "MCP server",
    source: "default",
    value: "false",
    default: "false",
    problem: "Governance holds MCP off.",
  }),
  setting({
    name: "JWT_SECRET",
    group: "sign-in",
    label: "Session secret",
    secret: true,
    source: "generated",
    isSet: true,
  }),
  setting({ name: "OIDC_ISSUER", group: "sign-in", label: "Identity provider", help: "Where people sign in." }),
  setting({
    name: "BASE_PATH",
    group: "network",
    label: "Base path",
    source: "environment",
    value: "/tools",
    isSet: true,
    fixedAtBuild: true,
  }),
];

const CHANGE =
  "Every setting of this server: what it was given, or what applies without it. To change one, set its variable in the environment of the server and restart Studio.";

async function shown(rows = ROWS) {
  mockGlobalFetch({ [PATH]: { json: { settings: rows } } });
  const view = render(<SettingsTab />);
  await view.findByRole("searchbox");
  return view;
}

/** What the value cell of `name` says. */
function valueCell(view: ReturnType<typeof render>, name: string): string {
  const row = view.getByText(name).closest("tr");
  return row?.querySelector("td")?.textContent ?? "";
}

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("Admin, Settings", () => {
  test("says that it is loading until the answer is here", async () => {
    mockGlobalFetch({ [PATH]: { json: { settings: ROWS } } });
    const view = render(<SettingsTab />);
    expect(view.getByText("Loading settings")).not.toBeNull();
    expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
    await view.findByRole("searchbox");
    expect(view.queryByText("Loading settings")).toBeNull();
  });

  test("lists the settings under their groups, in the page's order, and no group without one", async () => {
    const view = await shown([...ROWS].reverse());
    expect(view.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
      "AI model",
      "MCP",
      "Sign-in",
      "Network and server",
    ]);
    const ai = view.getByRole("table", { name: "AI model" });
    expect(within(ai).getAllByRole("rowheader")).toHaveLength(3);
    expect(within(ai).getByText("What Model does.")).not.toBeNull();
    expect(view.getByText("7 settings")).not.toBeNull();
  });

  test("shows a value with its source and default, and says once how to change one", async () => {
    const view = await shown();
    expect(view.getAllByText(/restart Studio/).map((sentence) => sentence.textContent)).toEqual([CHANGE]);
    expect(valueCell(view, "LLM_MODEL")).toBe(`model-aEnvironmentDefault: model-b`);
    expect(valueCell(view, "OIDC_ISSUER")).toBe(`Not set`);
    expect(valueCell(view, "BASE_PATH")).toBe("/toolsBuilt inFixed when Studio is built.");
  });

  test("says of an address the launcher gave that it is the launcher's", async () => {
    const view = await shown([
      setting({
        name: "LIBREDB_MCP_URL",
        group: "mcp",
        label: "MCP address",
        source: "launcher",
        value: "http://127.0.0.1:3000/api/mcp",
        isSet: true,
      }),
    ]);
    expect(valueCell(view, "LIBREDB_MCP_URL")).toBe("http://127.0.0.1:3000/api/mcpLauncher");
  });

  test("shows of a secret only that it is set, and why an address is not shown", async () => {
    const view = await shown();
    expect(valueCell(view, "LLM_API_KEY")).toBe(`SetEnvironment`);
    expect(valueCell(view, "JWT_SECRET")).toBe(`SetGenerated at first start`);
    expect(valueCell(view, "LLM_API_URL")).toBe(`SetEnvironmentNot shown, because it may hold a password or a key.`);
  });

  test("shows where a saved value comes from, and that one Studio cannot tell is not known", async () => {
    const limit = { group: "file-limits", default: "9" } as const;
    const view = await shown([
      setting({ ...limit, name: "SAVED", label: "Saved", source: "store", value: "5", isSet: true }),
      setting({ ...limit, name: "UNREAD", label: "Unread", source: "unknown", problem: "Try again in a moment." }),
    ]);
    expect(valueCell(view, "SAVED")).toBe("5Saved hereDefault: 9");
    expect(valueCell(view, "UNREAD")).toBe("Not knownTry again in a moment.");
  });

  test("names what holds a feature off beside its value", async () => {
    const view = await shown();
    expect(valueCell(view, "LIBREDB_MCP_ENABLED")).toBe(`falseDefaultGovernance holds MCP off.`);
  });

  test("searches names, labels and help texts, and says when nothing matches", async () => {
    const view = await shown();
    const search = view.getByRole("searchbox", { name: "Search settings" });
    const names = () => view.queryAllByRole("rowheader").map((header) => header.querySelector("code")?.textContent);

    fireEvent.change(search, { target: { value: " jwt_ " } });
    expect(names()).toEqual(["JWT_SECRET"]);
    expect(view.getByText("1 of 7 settings")).not.toBeNull();
    fireEvent.change(search, { target: { value: "MCP SERVER" } });
    expect(names()).toEqual(["LIBREDB_MCP_ENABLED"]);
    fireEvent.change(search, { target: { value: "where people" } });
    expect(names()).toEqual(["OIDC_ISSUER"]);

    fireEvent.change(search, { target: { value: "nothing like it" } });
    expect(names()).toEqual([]);
    expect(view.getByText('No setting matches "nothing like it".')).not.toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    expect(names()).toHaveLength(7);
  });

  test("a failed read is shown with its sentence, and Try again says that it reads", async () => {
    const refusal = createErrorResponse(new RateLimitError(12), { route: "GET /api/admin/settings" });
    const refused = {
      status: 429,
      json: await refusal.json(),
      headers: { "retry-after": refusal.headers.get("retry-after") ?? "" },
    };
    mockGlobalFetch({ [PATH]: refused });
    const view = render(<SettingsTab />);
    const first = await view.findByRole("alert");
    expect(first.querySelector("p")?.textContent).toBe(
      "The settings could not be read. Too many requests. Try again in 12 seconds.",
    );

    let answer: (response: MockFetchResponse) => void = () => {};
    mockGlobalFetch({ [PATH]: () => new Promise<MockFetchResponse>((resolve) => (answer = resolve)) });
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    expect(view.getByText("Loading settings")).not.toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    const heading = view.getByRole("heading", { name: "Settings" });
    expect(document.activeElement).toBe(heading);

    // The second failure is a new alert, which a screen reader reads out as it did the first.
    await act(async () => answer(refused));
    const second = await view.findByRole("alert");
    expect(second).not.toBe(first);
    expect(document.activeElement).toBe(heading);

    mockGlobalFetch({ [PATH]: { json: { settings: ROWS } } });
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    expect((await view.findByText("7 settings")).getAttribute("aria-live")).toBe("polite");
    expect(view.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  test("opening the page moves no focus", async () => {
    await shown();
    expect(document.activeElement).toBe(document.body);
  });

  test("a request that never reached Studio says so", async () => {
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const view = render(<SettingsTab />);
    expect((await view.findByRole("alert")).textContent).toContain("Studio could not be reached (offline).");
  });

  test("an answer that lands after the page was left changes nothing", async () => {
    let answer: (response: Response) => void = () => {};
    globalThis.fetch = (() => new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch;
    const view = render(<SettingsTab />);
    view.unmount();
    answer(Response.json({ settings: ROWS }));
    await Promise.resolve();
    expect(view.container.textContent).toBe("");
  });
});
