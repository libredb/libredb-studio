/**
 * Admin, Settings (src/components/admin/tabs/SettingsTab.tsx): the settings of GET /api/admin/settings by group, each
 * with its value or that it is set, its source and how to change it, the search over them, and a failed read.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { createErrorResponse } from "@/lib/api/errors";
import { RateLimitError } from "@/lib/api/rate-limit";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  limitRows,
  SETTINGS_PATH as PATH,
  settingRow,
  settingsAnswer,
  settingsRecord,
  UPLOAD,
  storedValue,
} from "../../../helpers/settings-answer";

const ROWS: readonly SettingRow[] = [
  settingRow({
    name: "LLM_MODEL",
    group: "ai",
    label: "Model",
    source: "environment",
    value: "model-a",
    isSet: true,
    default: "model-b",
  }),
  settingRow({ name: "LLM_API_KEY", group: "ai", label: "API key", secret: true, source: "environment", isSet: true }),
  settingRow({ name: "LLM_API_URL", group: "ai", label: "API address", source: "environment", isSet: true }),
  settingRow({
    name: "LIBREDB_MCP_ENABLED",
    group: "mcp",
    label: "MCP server",
    source: "default",
    value: "false",
    default: "false",
    problem: "Governance holds MCP off.",
  }),
  settingRow({
    name: "JWT_SECRET",
    group: "sign-in",
    label: "Session secret",
    secret: true,
    source: "generated",
    isSet: true,
  }),
  settingRow({ name: "OIDC_ISSUER", group: "sign-in", label: "Identity provider", help: "Where people sign in." }),
  settingRow({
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

const LOCAL = {
  reason: "settings-local-storage",
  sentence: "Settings are read-only here because Studio keeps no data on the server.",
} as const;

/** What a server without a settings store answers. */
function readOnly(rows: readonly SettingRow[]): SettingsAnswer {
  const record = settingsRecord({ state: "none", version: 0, heldVersion: null, at: null, by: null });
  return settingsAnswer({ readOnly: LOCAL, record, settings: rows });
}

async function shown(rows = ROWS, answer = readOnly(rows)) {
  mockGlobalFetch({ [PATH]: { json: answer } });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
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
    mockGlobalFetch({ [PATH]: { json: readOnly(ROWS) } });
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    expect(view.getByText("Loading settings")).not.toBeNull();
    expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
    await view.findByRole("searchbox");
    expect(view.queryByText("Loading settings")).toBeNull();
  });

  test("lists the settings under their groups, in the page's order, and no group without one", async () => {
    const view = await shown([...ROWS].reverse());
    expect(view.getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent)).toEqual([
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
      settingRow({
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

  test("offers no field for a setting of the model, saved or not, and says how to change it", async () => {
    const view = await shown([
      settingRow({
        name: "LLM_PROVIDER",
        group: "ai",
        label: "Model provider",
        source: "store",
        value: "openai",
        isSet: true,
        control: { kind: "choice", values: ["gemini", "openai"] },
        stored: storedValue({ value: "openai", held: "openai" }),
      }),
      settingRow({ name: "LLM_API_KEY", group: "ai", label: "API key", secret: true, control: { kind: "secret" } }),
    ]);
    expect(valueCell(view, "LLM_PROVIDER")).toBe("openaiSaved here");
    expect(valueCell(view, "LLM_API_KEY")).toBe("Not set");
    expect(view.container.querySelectorAll("input, select, [role=combobox]")).toHaveLength(1);
    expect(view.getAllByText(/restart Studio/).map((sentence) => sentence.textContent)).toEqual([CHANGE]);
  });

  test("gives a group its card only where the page has a field for each of its settings", async () => {
    const ai = { group: "ai", source: "unset" } as const;
    const settings = [
      settingRow({ ...ai, name: "LLM_MODEL", label: "Model", control: { kind: "text" } }),
      settingRow({
        ...ai,
        name: "LLM_CONTEXT_WINDOW",
        label: "Context window",
        control: { kind: "number", min: 1, max: null, zero: null, unit: "tokens" },
      }),
      ...limitRows(),
    ];
    const view = await shown(settings, settingsAnswer({ settings }));
    expect(view.getAllByRole("form").map((form) => form.getAttribute("aria-labelledby"))).toEqual([
      "settings-card-file-limits",
    ]);
    expect(view.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Change it under File limits",
      "Change it under File limits",
    ]);
  });

  test("shows where a saved value comes from, and that one Studio cannot tell is not known", async () => {
    const limit = { group: "file-limits", default: "9" } as const;
    const view = await shown([
      settingRow({ ...limit, name: "SAVED", label: "Saved", source: "store", value: "5", isSet: true }),
      settingRow({ ...limit, name: "UNREAD", label: "Unread", source: "unknown", problem: "Try again in a moment." }),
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
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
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

    mockGlobalFetch({ [PATH]: { json: readOnly(ROWS) } });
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
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    expect((await view.findByRole("alert")).textContent).toContain("Studio could not be reached (offline).");
  });

  test("an answer that lands after the page was left changes nothing", async () => {
    let answer: (response: Response) => void = () => {};
    globalThis.fetch = (() => new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch;
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    view.unmount();
    answer(Response.json(readOnly(ROWS)));
    await Promise.resolve();
    expect(view.container.textContent).toBe("");
  });

  test("above the settings stand the cards, the version in force and how to change the others", async () => {
    const rows = [...ROWS, ...limitRows({ saved: { [UPLOAD]: "5" } })];
    const view = await shown(rows, settingsAnswer({ settings: rows }));
    expect(view.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
      "File limits",
      "All settings",
    ]);
    expect(view.getByText(/^Version 3, saved by admin@example\.com on$/)).not.toBeNull();
    expect(view.getAllByText(/restart Studio/).map((sentence) => sentence.textContent)).toEqual([
      "Every setting of this server: what it was given, or what applies without it. A change saved in a card is in force at once on this server. To change any other setting, set its variable in the environment of the server and restart Studio.",
    ]);
  });

  test("a setting that a card changes points to it in the table, and no other does", async () => {
    const rows = [...ROWS, ...limitRows()];
    const view = await shown(rows, settingsAnswer({ settings: rows }));
    const links = view.getAllByRole("link", { name: "Change it under File limits" });
    expect(links).toHaveLength(2);
    const target = view.container.querySelector(links[0]?.getAttribute("href") ?? "");
    expect(target?.textContent).toBe("File limits");
  });

  test("a read-only page says why above the cards, and nothing on it can be used or points there", async () => {
    const rows = limitRows();
    const view = await shown(rows, { ...readOnly(rows), warnings: [] });
    const why = view.getByText(LOCAL.sentence);
    const card = view.getByRole("form", { name: "File limits" });
    expect(why.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const control of [...within(card).getAllByRole("textbox"), ...within(card).getAllByRole("button")]) {
      expect((control as HTMLInputElement).disabled).toBe(true);
    }
    expect(view.queryByRole("link")).toBeNull();
    expect(view.queryByText(/^Version/)).toBeNull();
  });

  test("warnings with one id, also with the same words, are each listed, and none is an element's id", async () => {
    const rows = limitRows();
    const unchecked = (sentence: string) => ({ id: "seed-role-unchecked", sentence }) as const;
    const sentences = ["Studio could not check one.", "Studio could not check two.", "Studio could not check two."];
    const errors = spyOn(console, "error");
    try {
      const view = await shown(rows, settingsAnswer({ settings: rows, warnings: sentences.map(unchecked) }));
      const list = view.getByRole("list", { name: "Warnings about the settings store" });
      expect([...list.children].map(({ textContent }) => textContent)).toEqual(sentences);
      expect(view.container.querySelector('[id*="seed-role"]')).toBeNull();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("the warnings about the store are listed and hold up no card", async () => {
    const sentence = "Saved settings may not survive: LIBREDB_DATA_PERSISTENCE is ephemeral.";
    const rows = limitRows();
    const view = await shown(rows, settingsAnswer({ settings: rows, warnings: [{ id: "not-persistent", sentence }] }));
    const list = view.getByRole("list", { name: "Warnings about the settings store" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([sentence]);
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).disabled).toBe(false);
  });

  test("a store that has not answered closes the cards until Load again reads it", async () => {
    const sentence = "The settings store has not answered since Studio started.";
    const rows = limitRows().map((row) => ({ ...row, source: "unknown" as const, value: null }));
    const record = settingsRecord({ state: "unread", version: 0, heldVersion: null, at: null, by: null, sentence });
    const view = await shown(rows, settingsAnswer({ settings: rows, record }));
    expect(view.getByText(sentence)).not.toBeNull();
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).disabled).toBe(true);
    expect(within(view.getByRole("form")).getAllByText("Not known")).toHaveLength(2);

    mockGlobalFetch({ [PATH]: { status: 502, text: "<html></html>" } });
    fireEvent.click(view.getByRole("button", { name: "Load again" }));
    expect(
      (await view.findByText(/^The settings could not be read\. HTTP 502/)).closest('[aria-live="polite"]'),
    ).not.toBeNull();

    mockGlobalFetch({ [PATH]: { json: settingsAnswer() } });
    fireEvent.click(view.getAllByRole("button", { name: "Load again" })[0]!);
    await waitFor(() => expect(view.queryByText(sentence)).toBeNull());
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).disabled).toBe(false);
    expect(view.queryByText(/could not be read/)).toBeNull();
  });
});
