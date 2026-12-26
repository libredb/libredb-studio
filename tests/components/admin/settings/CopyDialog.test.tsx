/**
 * Copying settings from the environment on Admin, Settings (src/components/admin/settings/CopyDialog.tsx,
 * src/hooks/use-environment-copy.ts): what is chosen and why something is not, what is sent, and that whatever keeps the
 * copy from being carried out leaves the dialog open with its choices.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { ACCOUNT_STORE_UNAVAILABLE_BODY } from "@/lib/api/account-store-error";
import { appFetch, onSessionEnded } from "@/lib/config/base-path";
import type { SettingRow, SettingsAnswer, SettingsCopy } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  COPY_PATH,
  DOWNLOAD,
  environmentRow,
  limitRows,
  SETTINGS_PATH,
  settingRow,
  settingsAnswer,
  settingsRecord,
  storedValue,
  UPLOAD,
} from "../../../helpers/settings-answer";

type Reply = MockFetchResponse | Promise<MockFetchResponse> | Error;

const HEADING = "From the environment into Studio";
const SAME = { stored: "same", problem: null, removable: true } as const;
const bytes = { kind: "number", min: 1, max: null, zero: "uploads are off", unit: "bytes" } as const;
const PROVIDER = { group: "ai", name: "LLM_PROVIDER", label: "Model provider", value: "openai" } as const;
const ADDRESS = { group: "ai", name: "LLM_API_URL", label: "API address", value: "https://api.test/v1" } as const;
const KEY = { group: "ai", name: "LLM_API_KEY", label: "API key", secret: true } as const;
const UP = {
  group: "file-limits",
  name: UPLOAD,
  label: "Largest upload",
  value: "1048576",
  default: "2147483648",
  control: bytes,
} as const;
const DOWN = { ...UP, name: DOWNLOAD, label: "Largest download", value: "7" } as const;

const over = (settings: readonly SettingRow[], more: Partial<SettingsAnswer> = {}) =>
  settingsAnswer({ settings, ...more });
const LIMITS = over([environmentRow(DOWN), environmentRow(UP)]);
const COPIED = over([environmentRow({ ...DOWN, copy: SAME }), environmentRow({ ...UP, copy: SAME })], {
  record: settingsRecord({ version: 4 }),
});
const MODEL = over([environmentRow(PROVIDER), environmentRow(KEY), environmentRow(ADDRESS), environmentRow(UP)]);

const DONE = "Version 4 holds what you copied. Nothing changed by it: go on with the lines that can go.";
const ENDED = { status: 401, json: { error: "Session expired.", code: "AUTH_REQUIRED" } };
const HTML = { status: 504, text: "<html>Gateway Timeout</html>" };
const refusal = (status: number, reason: string, error: string, more: object = {}): MockFetchResponse => ({
  status,
  json: { error, reason, ...more },
});
const SILENT = "Nothing was saved: the settings store did not answer.";
const MAYBE = "The settings store did not answer, so it may have been saved.";

let gets: Reply[];
let posts: Reply[];
let sent: SettingsCopy[];

/** Gives the replies of a request one after the other, the last one again and again. */
async function take(replies: Reply[]): Promise<MockFetchResponse> {
  const reply = replies.length > 1 ? replies.shift() : replies[0];
  if (reply === undefined) throw new Error("The test gave no answer for this request.");
  if (reply instanceof Error) throw reply;
  return reply;
}

beforeEach(() => {
  posts = [{ json: COPIED }];
  sent = [];
  mockGlobalFetch({
    [COPY_PATH]: async (request) => {
      sent.push((await request.json()) as SettingsCopy);
      return take(posts);
    },
    [SETTINGS_PATH]: () => take(gets),
    "/api/auth/logout": { json: { success: true } },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

/** Opens the dialog of the button `opener` over `answer`; every later read answers `after`. */
async function opened(answer: SettingsAnswer, after: Reply = { json: answer }, opener = "Copy all to Studio") {
  gets = [{ json: answer }, after];
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const button = await view.findByRole("button", { name: opener });
  button.focus();
  fireEvent.click(button);
  const dialog = await view.findByRole("dialog", { name: "Copy to Studio" });
  return { view, dialog, button };
}

const box = (dialog: HTMLElement, name: string) => within(dialog).getByRole("checkbox", { name }) as HTMLButtonElement;
const isChecked = (dialog: HTMLElement, name: string) => box(dialog, name).getAttribute("aria-checked") === "true";
const checked = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("checkbox")
    .filter((one) => one.getAttribute("aria-checked") === "true")
    .map((one) => one.closest("li")?.querySelector("code")?.textContent);
const line = (dialog: HTMLElement, name: string) => box(dialog, name).closest("li")?.textContent ?? "";
const submit = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Copy to Studio" });
const said = (dialog: HTMLElement) => dialog.querySelector('[aria-live="polite"]')?.textContent;
const isGone = (view: ReturnType<typeof render>) => waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

/** Turns of the event loop and no span of time, which a busy machine can let go by without running any of this. */
async function settled() {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setTimeout(resolve, 1));
}

async function send(dialog: HTMLElement) {
  await act(async () => {
    fireEvent.click(submit(dialog));
    await settled();
  });
}

async function shownAgain() {
  // What has just been drawn listens only once its effects have run.
  await act(async () => {});
  await act(async () => {
    document.dispatchEvent(new window.Event("visibilitychange"));
    await settled();
  });
}

describe("what is chosen", () => {
  test("opens from the keyboard with every value that can be copied, and says that nothing changes yet", async () => {
    const problem = "Type the name of a model, not an address.";
    const { dialog, button } = await opened(
      over([
        environmentRow(UP),
        environmentRow({ group: "ai", name: "LLM_MODEL", label: "Model", copy: { problem } }),
        environmentRow({ ...DOWN, copy: SAME }),
        settingRow({ name: "JWT_SECRET", group: "sign-in", label: "Session secret" }),
      ]),
    );
    // The browser makes a click of Enter and Space on a button, which is why each has to be one.
    for (const control of [button, box(dialog, "Largest upload")]) {
      expect(control.tagName).toBe("BUTTON");
      expect(control.tabIndex).toBe(0);
    }
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(
      within(dialog).getByText(/^A line in the environment wins over Studio's store, so nothing changes/),
    ).not.toBeNull();
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(3);
    expect(checked(dialog)).toEqual([UPLOAD]);
    expect(line(dialog, "Largest upload")).toContain("1048576 bytes, 1 MB");
    expect(box(dialog, "Model").disabled).toBe(true);
    expect(line(dialog, "Model")).toContain(`Not shown, because it may hold a password or a key.${problem}`);
    expect(box(dialog, "Largest download").disabled).toBe(true);
    expect(line(dialog, "Largest download")).toContain("Studio holds the same value.");
    expect(dialog.textContent).not.toContain("What you typed");
    expect(dialog.textContent).not.toContain("The saved key");
  });

  test("shows what a copy replaces, and of a secret only that it is one", async () => {
    const other = { stored: "other" } as const;
    const { dialog } = await opened(
      over([
        environmentRow({ ...UP, copy: other, stored: storedValue({ held: "5" }) }),
        environmentRow({ ...DOWN, copy: other, stored: storedValue({}) }),
        environmentRow({ ...KEY, copy: other, stored: storedValue({}) }),
      ]),
    );
    expect(line(dialog, "Largest upload")).toContain("Replaces the saved value: 5 bytes.");
    expect(line(dialog, "Largest download")).toContain("Replaces another saved value.");
    expect(line(dialog, "API key")).toContain("Set");
    expect(line(dialog, "API key")).toContain("Replaces the saved key.");
  });

  test("shows a switch and a provider in the words of their fields", async () => {
    const replaces = { stored: "other" } as const;
    const agent = { group: "agent", name: "LIBREDB_AGENT_ENABLED", label: "Agent" } as const;
    const { dialog } = await opened(
      over([
        environmentRow({
          ...agent,
          value: "true",
          control: { kind: "switch" },
          copy: replaces,
          stored: storedValue({ held: "false" }),
        }),
        environmentRow({ ...PROVIDER, value: "custom", copy: replaces, stored: storedValue({ held: "ollama" }) }),
      ]),
    );
    expect(line(dialog, "Agent")).toEndWith("OnReplaces the saved value: Off.");
    expect(line(dialog, "Model provider")).toEndWith(
      "OpenAI-compatible server (custom)Replaces the saved value: Ollama (ollama).",
    );
  });

  test("what is taken out is not sent, and nothing chosen sends nothing", async () => {
    const { dialog } = await opened(LIMITS);
    fireEvent.click(box(dialog, "Largest upload"));
    fireEvent.click(box(dialog, "Largest download"));
    await send(dialog);
    expect(sent).toEqual([]);
    expect(submit(dialog).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box(dialog, "Largest upload"));
    await send(dialog);
    expect(sent).toEqual([{ baseVersion: 3, names: [UPLOAD] }]);
  });

  test("a card copies its own settings", async () => {
    const answer = over([environmentRow({ ...PROVIDER }), environmentRow(UP), ...limitRows().slice(0, 1)]);
    const { dialog } = await opened(answer, undefined, "Copy to Studio: File limits");
    expect(checked(dialog)).toEqual([UPLOAD]);
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
  });

  test("the card of the AI model copies its own settings too", async () => {
    const { dialog } = await opened(MODEL, undefined, "Copy to Studio: AI model");
    expect(checked(dialog)).toEqual(["LLM_PROVIDER", "LLM_API_KEY", "LLM_API_URL"]);
  });

  test("a provider whose key is copied already waits for nothing", async () => {
    const { dialog } = await opened(over([environmentRow(PROVIDER), environmentRow({ ...KEY, copy: SAME })]));
    expect(checked(dialog)).toEqual(["LLM_PROVIDER"]);
    expect(line(dialog, "Model provider")).not.toContain("has to stay");
    expect(dialog.textContent).not.toContain("The saved key is removed");
  });

  test("the key takes the provider and the address with it", async () => {
    const { dialog } = await opened(MODEL);
    for (const name of ["Model provider", "API address"]) {
      expect([isChecked(dialog, name), box(dialog, name).disabled]).toEqual([true, true]);
      expect(line(dialog, name)).toContain("Goes with LLM_API_KEY.");
    }
    fireEvent.click(box(dialog, "API key"));
    expect(checked(dialog)).toEqual(["LLM_PROVIDER", "LLM_API_URL", UPLOAD]);
    expect(box(dialog, "API address").disabled).toBe(false);
    expect(line(dialog, "API address")).toContain("Its line has to stay for as long as LLM_API_KEY is not copied.");
    fireEvent.click(box(dialog, "API address"));
    expect(isChecked(dialog, "API address")).toBe(false);
    fireEvent.click(box(dialog, "API key"));
    expect(isChecked(dialog, "API address")).toBe(true);
  });

  test("a saved provider that the key in the environment is used without is removed, and a saved key may be", async () => {
    const saved = settingRow({
      ...PROVIDER,
      value: null,
      lockedBy: "LLM_API_KEY",
      stored: storedValue({ held: "openai", inForce: false }),
    });
    const key = environmentRow({ ...KEY, copy: { stored: "other" }, stored: storedValue({ inForce: false }) });
    const { dialog } = await opened(over([saved, key, environmentRow(ADDRESS)]));
    // What the person saved for later goes only when they ask for it.
    expect(checked(dialog)).toEqual(["LLM_API_URL"]);
    expect(line(dialog, "API key")).toContain("Left out, because a copy of it removes the saved LLM_PROVIDER.");
    fireEvent.click(box(dialog, "API key"));
    const removed = "The saved LLM_PROVIDER is removed, because the key in the environment is used without it.";
    expect(line(dialog, "API key")).toContain(removed);
    expect(within(dialog).getByText(removed).className).toContain("text-warning");
    const mayGo = /^The saved key is removed if it was typed for another provider or address/;
    expect(within(dialog).queryByText(mayGo)).toBeNull();
    fireEvent.click(box(dialog, "API key"));
    expect(line(dialog, "API key")).not.toContain(removed);
    expect(within(dialog).getByText(mayGo)).not.toBeNull();
  });

  test("an old sign-in holds the key, the provider and the address, and nothing else", async () => {
    const { dialog } = await opened({ ...MODEL, signedInRecently: false });
    expect(checked(dialog)).toEqual([UPLOAD]);
    for (const name of ["Model provider", "API address", "API key"]) expect(box(dialog, name).disabled).toBe(true);
    for (const name of ["Model provider", "API address", "API key"]) {
      expect(line(dialog, name)).toEndWith("Needs a recent sign-in.");
      expect(line(dialog, name)).not.toContain("has to stay");
    }
    expect(line(dialog, "Largest upload")).not.toContain("sign-in");
    const why = "Copying these needs a sign-in from the last 10 minutes: Model provider, API key, API address.";
    expect(within(dialog).getByText(why)).not.toBeNull();
    await send(dialog);
    expect(sent).toEqual([{ baseVersion: 3, names: [UPLOAD] }]);
  });

  test("an old sign-in closes each line whose setting asks for a recent one, whatever it is", async () => {
    const mcp = { group: "mcp", name: "LIBREDB_MCP_URL", label: "MCP address", value: "https://studio.test/api/mcp" };
    const open = { ...mcp, name: "LIBREDB_MCP_ENABLED", label: "MCP server", value: "true" };
    const rows = [mcp, open].map((row) => environmentRow({ ...row, group: "mcp" }));
    const { dialog } = await opened(over(rows, { signedInRecently: false }), undefined, "Copy to Studio: MCP");
    expect(checked(dialog)).toEqual(["LIBREDB_MCP_ENABLED"]);
    expect(line(dialog, "MCP address")).toEndWith("Needs a recent sign-in.");
    expect(within(dialog).getByText(/last 10 minutes: MCP address\.$/)).not.toBeNull();
  });

  test("an old sign-in is no subject where none of the three could be copied", async () => {
    const held = environmentRow({ ...KEY, copy: SAME });
    const kept = environmentRow({ ...PROVIDER, copy: { problem: "It stays." } });
    const { dialog } = await opened(over([held, kept, environmentRow(UP)], { signedInRecently: false }));
    expect(dialog.textContent).not.toContain("sign-in");
    expect(line(dialog, "Model provider")).toContain("It stays.");
  });
});

describe("a copy that is carried out", () => {
  test("closes the dialog, says so, and leads the keyboard to the lines that can go", async () => {
    let reply = (_reply: MockFetchResponse) => {};
    posts = [new Promise((resolve) => (reply = resolve))];
    const { view, dialog } = await opened(LIMITS);
    await send(dialog);
    fireEvent.click(submit(dialog));
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(view.queryByRole("dialog")).not.toBeNull();
    await act(async () => reply({ json: COPIED }));
    await isGone(view);
    expect(sent).toEqual([{ baseVersion: 3, names: [DOWNLOAD, UPLOAD] }]);
    const region = view.getByRole("region", { name: HEADING });
    expect(within(region).getByText(DONE).getAttribute("aria-live")).toBe("polite");
    expect(region.querySelector("pre")?.textContent).toBe(`${DOWNLOAD}\n${UPLOAD}`);
    await waitFor(() => expect(document.activeElement).toBe(within(region).getByRole("heading", { name: HEADING })));
  });

  test("is said only while its version is the newest", async () => {
    const { view, dialog } = await opened(LIMITS);
    gets = [{ json: { ...COPIED, record: settingsRecord({ version: 5, sentence: "Slow." }) } }];
    posts = [{ json: { ...COPIED, record: settingsRecord({ version: 4, sentence: "Slow." }) } }];
    await send(dialog);
    await isGone(view);
    expect(view.getByText(DONE)).not.toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(view.queryByText(DONE)).toBeNull());
  });

  test("leaves what was typed as it is", async () => {
    const typed = limitRows({ saved: { [DOWNLOAD]: "3" } }).slice(0, 1);
    gets = [{ json: over([...typed, environmentRow(UP)]) }];
    posts = [
      { json: over([...typed, environmentRow({ ...UP, copy: SAME })], { record: settingsRecord({ version: 4 }) }) },
    ];
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    const field = () => view.getByLabelText("Largest download") as HTMLInputElement;
    await view.findByRole("searchbox");
    fireEvent.change(field(), { target: { value: "9" } });
    fireEvent.click(view.getByRole("button", { name: "Copy all to Studio" }));
    const dialog = await view.findByRole("dialog");
    expect(within(dialog).getByText(/^What you typed and did not save is not part of this/)).not.toBeNull();
    await send(dialog);
    await isGone(view);
    expect(field().value).toBe("9");
  });

  test("ends the story of an earlier save nobody confirmed", async () => {
    const rows = [...limitRows({ saved: { [DOWNLOAD]: "3" } }).slice(0, 1), environmentRow(UP)];
    const silent = { ...settingsRecord({ version: 4 }), sentence: "Slow." };
    gets = [{ json: over(rows) }, refusal(503, "settings-store-unavailable", MAYBE), new Error("offline")];
    posts = [{ json: over(rows, { record: silent }) }];
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    fireEvent.change(await view.findByLabelText("Largest download"), { target: { value: "9" } });
    fireEvent.click(view.getByRole("button", { name: "Save File limits" }));
    await view.findByText(`${MAYBE} Your text is still here.`);
    fireEvent.click(view.getByRole("button", { name: "Copy all to Studio" }));
    await send(await view.findByRole("dialog"));
    await isGone(view);
    gets = [{ json: over(rows, { record: settingsRecord({ version: 5, by: "bob@example.com" }) }) }];
    fireEvent.click(view.getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(view.queryByText("Slow.")).toBeNull());
    expect(view.queryByText(/^The save was not confirmed/)).toBeNull();
  });

  test("is found although its answer was lost", async () => {
    for (const lost of [
      HTML,
      new Error("offline"),
      refusal(503, "settings-store-unavailable", MAYBE, { version: 4 }),
    ]) {
      posts = [lost];
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      const { view, dialog } = await opened(LIMITS, { json: COPIED });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await send(dialog);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await isGone(view);
      expect(view.getByText(DONE)).not.toBeNull();
      cleanup();
    }
  });
});

describe("a copy that is not carried out keeps the dialog and its choices", () => {
  /** Takes the download out, sends, and holds that the choice is still there. */
  async function refused(post: Reply, after: Reply, answer = LIMITS) {
    posts = [post];
    const { view, dialog } = await opened(answer, after);
    fireEvent.click(box(dialog, "Largest upload"));
    await send(dialog);
    expect(isChecked(dialog, "Largest upload")).toBe(false);
    return { view, dialog };
  }

  test("a card's copy still speaks of its own settings alone", async () => {
    posts = [refusal(409, "settings-conflict", "Old.")];
    const { dialog } = await opened(MODEL, { json: MODEL }, "Copy to Studio: File limits");
    await send(dialog);
    expect(checked(dialog)).toEqual([UPLOAD]);
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
  });

  test("lines of the provider and the address that are gone meanwhile take the key out, until the person puts it in", async () => {
    const saved = [PROVIDER, ADDRESS].map((row) =>
      settingRow({
        ...row,
        value: null,
        lockedBy: "LLM_API_KEY",
        stored: storedValue({ held: row.value, inForce: false }),
      }),
    );
    const key = environmentRow({ ...KEY, copy: { stored: "other" }, stored: storedValue({ inForce: false }) });
    posts = [refusal(409, "settings-conflict", "Old.")];
    const { dialog } = await opened(MODEL, { json: over([...saved, key, environmentRow(UP)]) });
    await send(dialog);
    expect(checked(dialog)).toEqual([UPLOAD]);
    expect(line(dialog, "API key")).toContain("Left out, because a copy of it removes the saved LLM_PROVIDER.");
    fireEvent.click(box(dialog, "API key"));
    await send(dialog);
    expect(sent.at(-1)?.names).toEqual(["LLM_API_KEY", UPLOAD]);
    expect(checked(dialog)).toEqual(["LLM_API_KEY", UPLOAD]);
  });

  test("over another version it says whose, and the next copy is made on that one", async () => {
    const theirs = { ...LIMITS, record: settingsRecord({ version: 8, by: "bob@example.com" }) };
    const { dialog } = await refused(refusal(409, "settings-conflict", "Old.", { version: 8 }), { json: theirs });
    expect(said(dialog)).toBe(
      "Nothing was copied: version 8 was saved by bob@example.com meanwhile. Check the values and copy again.",
    );
    await send(dialog);
    expect(sent.at(-1)).toEqual({ baseVersion: 8, names: [DOWNLOAD] });
  });

  test("a changed store without a name", async () => {
    const empty = { ...LIMITS, record: settingsRecord({ state: "empty", version: 0, by: null, at: null }) };
    const { dialog } = await refused(refusal(409, "settings-conflict", "Old.", { version: 0 }), { json: empty });
    expect(said(dialog)).toBe(
      "Nothing was copied: the stored settings changed meanwhile. Check the values and copy again.",
    );
  });

  test("an old sign-in closes the three lines and offers another one, which can end in another tab", async () => {
    const { view, dialog } = await refused(
      refusal(403, "settings-sign-in-again", "Nothing was saved: this needs a sign-in from the last 10 minutes."),
      { json: MODEL },
      over([environmentRow(DOWN), environmentRow(UP), environmentRow(KEY)]),
    );
    expect(said(dialog)).toContain("this needs a sign-in");
    expect(box(dialog, "API key").disabled).toBe(true);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Sign in again" }));
      await settled();
    });
    expect(view.queryByRole("dialog")).not.toBeNull();
    expect(said(dialog)).toContain("You are signed out.");
    expect(submit(dialog).getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog).getByRole("link", { name: "Sign in again in a new tab" })).not.toBeNull();
    await shownAgain();
    expect(box(dialog, "API key").disabled).toBe(false);
    expect(isChecked(dialog, "Largest upload")).toBe(false);
    expect(within(dialog).queryByRole("link")).toBeNull();
  });

  test("a session that ends leaves the page where it is, for every request, and only while the dialog is open", async () => {
    let left = 0;
    const unregister = onSessionEnded(() => void left++);
    try {
      const { view, dialog } = await refused(ENDED, ENDED);
      expect(said(dialog)).toContain("Your session has ended.");
      await shownAgain();
      expect(said(dialog)).toContain("Your session has ended.");
      expect(left).toBe(0);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await isGone(view);
      await appFetch(SETTINGS_PATH);
      await waitFor(() => expect(left).toBe(1));
    } finally {
      unregister();
    }
  });

  test("a store that does not answer keeps the lines although nobody can say what it holds", async () => {
    const silent = over(
      [DOWN, UP].map((row) => settingRow({ ...row, source: "environment", isSet: true })),
      {
        record: settingsRecord({ sentence: "The settings store did not answer." }),
      },
    );
    const { dialog } = await refused(refusal(503, "settings-store-unavailable", SILENT, { nothingSaved: true }), {
      json: silent,
    });
    expect(said(dialog)).toContain(SILENT);
    expect(said(dialog)).not.toContain("not known");
    gets = [{ json: LIMITS }];
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
      await settled();
    });
    expect(said(dialog)).toBe("");
    expect(checked(dialog)).toEqual([DOWNLOAD]);
  });

  test("a copy nobody confirmed is said as that, and Load again looks it up", async () => {
    const { view, dialog } = await refused(HTML, new Error("offline"));
    expect(said(dialog)).toContain("HTTP 504 came from something in front of Studio");
    expect(said(dialog)).toContain("So it is not known whether the values were copied.");
    gets = [{ json: COPIED }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    await isGone(view);
    expect(view.getByText(DONE)).not.toBeNull();
  });

  test.each<[string, Reply, SettingsAnswer, string]>([
    [
      "unconfirmed, nothing saved",
      HTML,
      LIMITS,
      "The copy was not confirmed, and version 3 is still the newest one. Copy again.",
    ],
    [
      "unconfirmed, another version",
      HTML,
      { ...LIMITS, record: settingsRecord({ version: 5, by: "bob@example.com" }) },
      "The copy was not confirmed, and version 5 was saved by bob@example.com meanwhile. Check the values and copy again.",
    ],
    [
      "certain, the store answers again",
      refusal(503, "settings-store-unavailable", SILENT, { nothingSaved: true }),
      LIMITS,
      "Nothing was copied, and the settings store answers again. Copy again.",
    ],
    [
      "a value that cannot be copied after all",
      refusal(400, "settings-invalid", "Nothing was saved.", {
        problems: { [DOWNLOAD]: "Type a number.", X: "Unknown." },
      }),
      LIMITS,
      "Nothing was saved. Largest download: Type a number. X: Unknown.",
    ],
    [
      "a record that is not in force",
      refusal(409, "settings-record-refused", "Decide about them first."),
      LIMITS,
      "Decide about them first.",
    ],
    ["too many requests", refusal(429, "x", "Too many requests."), LIMITS, "Too many requests."],
  ])("%s", async (_case, post, after, sentence) => {
    const { dialog } = await refused(post, { json: after });
    expect(said(dialog)).toBe(sentence);
    expect(checked(dialog)).toEqual([DOWNLOAD]);
  });

  test("a copy that was carried out is found after a silent store and after a new sign-in", async () => {
    const silent = over([], { record: settingsRecord({ sentence: "The settings store did not answer." }) });
    for (const between of [{ json: silent }, ENDED]) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      const { view, dialog } = await refused(HTML, between);
      gets = [{ json: COPIED }];
      if (between === ENDED) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await shownAgain();
      } else fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await isGone(view);
      expect(view.getByText(DONE)).not.toBeNull();
      cleanup();
    }
  });

  test("closed over a copy nobody confirmed, the page looks what became of it", async () => {
    const { view, dialog } = await refused(HTML, new Error("offline"));
    gets = [{ json: COPIED }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    const region = view.getByRole("region", { name: HEADING });
    await waitFor(() => expect(region.querySelector("pre")?.textContent).toBe(`${DOWNLOAD}\n${UPLOAD}`));
    // It was carried out: the page says so as after an answer, and the button that opened the dialog is gone.
    expect(await view.findByText(DONE)).not.toBeNull();
    expect(document.activeElement).toBe(within(region).getByRole("heading", { name: HEADING }));
  });

  test("closed over a copy that was not carried out, the keyboard stays on the button and nothing is said", async () => {
    const { view, dialog } = await refused(HTML, new Error("offline"));
    gets = [{ json: { ...LIMITS, record: settingsRecord({ version: 4 }) } }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    await waitFor(() => expect(view.getByText(/^Version 4, saved by/)).not.toBeNull());
    expect(view.queryByText(/holds what you copied/)).toBeNull();
    expect(document.activeElement).toBe(view.getByRole("button", { name: "Copy all to Studio" }));
  });

  test("the first return after a new sign-in is enough, also where the model's card asks for one itself", async () => {
    const local = [PROVIDER, ADDRESS].map((row) => environmentRow({ ...row, control: { kind: "text" } }));
    // Not set and open, so that the card has a button of its own.
    const key = settingRow({ ...KEY, control: { kind: "secret" }, needsRecentSignIn: true });
    const old = over([...local, key, environmentRow(UP)], { signedInRecently: false });
    for (const ending of ["signed out", "ended"]) {
      posts = [ENDED];
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      const { view, dialog } = await opened(old, { json: { ...old, signedInRecently: true } });
      expect(view.getAllByText("Sign in again").length).toBe(2);
      if (ending === "ended") {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await send(dialog);
      } else {
        within(dialog).getByRole("button", { name: "Sign in again" }).focus();
        fireEvent.click(within(dialog).getByRole("button", { name: "Sign in again" }));
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await waitFor(() => expect(said(dialog)).toContain("You are signed out."));
      }
      within(dialog).getByRole("link", { name: "Sign in again in a new tab" }).focus();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await shownAgain();
      expect(said(dialog)).toBe("");
      expect(submit(dialog).getAttribute("aria-disabled")).toBe("false");
      // The link is gone, and the page behind the dialog does not take the keyboard for it.
      expect(dialog.contains(document.activeElement)).toBe(true);
      cleanup();
    }
  });

  /** Opens the dialog while a save of the largest download runs, which `answered` then ends with its reply. */
  async function overASave(answer: SettingsAnswer, after: Reply) {
    let answered = (_: MockFetchResponse) => {};
    gets = [{ json: answer }, new Promise((resolve) => (answered = resolve)), after];
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    fireEvent.change(await view.findByLabelText("Largest download"), { target: { value: "9" } });
    fireEvent.click(view.getByRole("button", { name: "Save File limits" }));
    fireEvent.click(view.getByRole("button", { name: "Copy all to Studio" }));
    const dialog = await view.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const reply = (response: MockFetchResponse) =>
      act(async () => {
        answered(response);
        await settled();
      });
    return { view, dialog, reply };
  }
  const beside = limitRows({ saved: { [DOWNLOAD]: "3" } }).slice(0, 1);

  test("no field of a card takes the keyboard from the dialog, neither a refused one nor after a new sign-in", async () => {
    const answer = over([...beside, environmentRow(UP)]);
    const invalid = refusal(400, "settings-invalid", "Nothing was saved.", { problems: { [DOWNLOAD]: "Type less." } });
    const first = await overASave(answer, { json: answer });
    let taken = 0;
    first.view.getByLabelText("Largest download").addEventListener("focus", () => (taken += 1));
    (document.activeElement as HTMLElement).blur();
    await first.reply(invalid);
    expect(first.view.getByText("Type less.")).not.toBeNull();
    // Not for a moment either: the dialog would take the keyboard back from it.
    expect(taken).toBe(0);
    cleanup();

    const { dialog, reply } = await overASave(answer, { json: answer });
    await reply(ENDED);
    within(dialog).getByRole("link", { name: "Sign in again in a new tab" }).focus();
    await shownAgain();
    expect(within(dialog).queryByRole("link")).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  /** A Studio in which somebody saved a model after the list of `answer` was made. */
  const model = { group: "ai", name: "LLM_MODEL", label: "Model", value: "env-model" } as const;
  const theirs = (record: Parameters<typeof settingsRecord>[0]) =>
    over(
      [...beside, environmentRow({ ...model, copy: { stored: "other" }, stored: storedValue({ held: "bobs-model" }) })],
      { record: settingsRecord({ by: "bob@example.com", ...record }) },
    );

  test("a copy names the version its list was made on, after a save of a card that met another one", async () => {
    const { dialog, reply } = await overASave(over([...beside, environmentRow(model)]), {
      json: theirs({ version: 4 }),
    });
    await reply(refusal(409, "settings-conflict", "Old.", { version: 4 }));
    expect(line(dialog, "Model")).not.toContain("Replaces");
    posts = [refusal(409, "settings-conflict", "Old.", { version: 4 })];
    await send(dialog);
    expect(sent).toEqual([{ baseVersion: 3, names: ["LLM_MODEL"] }]);
    expect(line(dialog, "Model")).toContain("Replaces the saved value: bobs-model.");
    await send(dialog);
    expect(sent.at(-1)?.baseVersion).toBe(4);
  });

  test("a copy names the version its list was made on, after a store that was silent", async () => {
    const silent = theirs({ version: 4, sentence: "The settings store did not answer." });
    posts = [refusal(503, "settings-store-unavailable", SILENT, { nothingSaved: true })];
    const { dialog } = await opened(over([...beside, environmentRow(model)]), { json: silent });
    await send(dialog);
    expect(line(dialog, "Model")).not.toContain("Replaces");
    await send(dialog);
    expect(sent.map(({ baseVersion }) => baseVersion)).toEqual([3, 3]);
  });

  test("while a save of a card runs, nothing can be sent", async () => {
    const answer = over([...limitRows({ saved: { [DOWNLOAD]: "3" } }).slice(0, 1), environmentRow(UP)]);
    let reply = (_: MockFetchResponse) => {};
    gets = [{ json: answer }, new Promise((resolve) => (reply = resolve))];
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    fireEvent.change(await view.findByLabelText("Largest download"), { target: { value: "9" } });
    fireEvent.click(view.getByRole("button", { name: "Save File limits" }));
    fireEvent.click(view.getByRole("button", { name: "Copy all to Studio" }));
    const dialog = await view.findByRole("dialog");
    expect(submit(dialog).getAttribute("aria-disabled")).toBe("true");
    await act(async () => reply({ json: answer }));
    await waitFor(() => expect(submit(dialog).getAttribute("aria-disabled")).toBe("false"));
  });

  test.each<[string, Reply, string]>([
    ["never reached Studio", new Error("offline"), "Studio could not be reached (offline)."],
    [
      "the check of the account refused",
      { status: 503, json: ACCOUNT_STORE_UNAVAILABLE_BODY },
      "Account store unavailable.",
    ],
  ])("a read that %s is said", async (_, reply, sentence) => {
    const { dialog } = await opened({ ...MODEL, signedInRecently: false }, reply);
    await shownAgain();
    expect(said(dialog)).toBe(`The settings could not be read. ${sentence}`);
  });
});

describe("the keyboard after Cancel", () => {
  test("is on the button that opened the dialog", async () => {
    const { view, dialog, button } = await opened(LIMITS);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  test("is on the card's heading where that button is gone, and the dialog said that nothing is left", async () => {
    const gone = over(limitRows());
    posts = [refusal(409, "settings-conflict", "Old.")];
    const { view, dialog } = await opened(LIMITS, { json: gone }, "Copy to Studio: File limits");
    await send(dialog);
    expect(within(dialog).getByText("None of these variables is in the environment any more.")).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("File limits"));
  });
});
