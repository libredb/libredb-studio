/**
 * Going back to an earlier version on Admin, Settings (src/components/admin/settings/RevertDialog.tsx,
 * src/hooks/use-going-back.ts): the preview says what would change, one click sends one request for exactly that, and
 * whatever keeps it from being carried out leaves the preview open.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { appFetch, onSessionEnded, reportSessionEnded } from "@/lib/config/base-path";
import type { RevertChange, RevertPreview, SettingsAnswer, SettingsRevert } from "@/lib/settings/answer";
import { STORE_FAILING } from "@/lib/settings/screen-sentences";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  DOWNLOAD,
  historyLine,
  limitRows,
  MCP_ADDRESS,
  MCP_LABEL,
  mcpRows,
  modelRows,
  REVERT_PATH,
  revertChange,
  revertPreview,
  settingRow,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
  strangeLine,
  UPLOAD,
} from "../../../helpers/settings-answer";

type Reply = MockFetchResponse | Promise<MockFetchResponse> | Error;

const HISTORY = [3, 2, 1].map((version) => historyLine({ version }));
const NOW = settingsAnswer({ history: HISTORY, settings: limitRows({ saved: { [UPLOAD]: "7" } }) });
/** The page after version 1 was gone back to. */
const BACK = settingsAnswer({
  record: settingsRecord({ version: 4 }),
  history: [historyLine({ version: 4, action: "revert", wentBackTo: 1 }), ...HISTORY],
  settings: limitRows({ saved: { [UPLOAD]: "5" } }),
});
/** Another administrator saved version 4 meanwhile. */
const OVERTAKEN = settingsAnswer({
  record: settingsRecord({ version: 4, by: "bob@example.com" }),
  history: [historyLine({ version: 4, by: "bob@example.com" }), ...HISTORY],
});
const DONE = "Version 4 is in force, with the values of version 1.";
const ENDED = { status: 401, json: { error: "Session expired.", code: "AUTH_REQUIRED" } };
const refusal = (status: number, reason: string, error: string, more: object = {}): MockFetchResponse => ({
  status,
  json: { error, reason, ...more },
});

/** What Studio answers while the store is silent: the settings from its memory, and no preview. */
const SILENT = settingsAnswer({
  record: settingsRecord({ sentence: STORE_FAILING }),
  history: null,
  settings: NOW.settings,
});
const NO_PREVIEW = refusal(503, "settings-store-unavailable", "The settings store did not answer.");
const NOT_SAVED = "Nothing was saved: the settings store did not answer.";
const NOT_CONFIRMED =
  "The settings store did not confirm the save, so Studio does not know whether it was written. Load the settings again to see.";
const UNCONFIRMED = refusal(503, "settings-store-unavailable", NOT_CONFIRMED);

let settings: Reply[];
let previews: Reply[];
let posts: Reply[];
let sent: SettingsRevert[];
let asked: string[];

/** Gives the replies of a request one after the other, the last one again and again. */
async function take(replies: Reply[]): Promise<MockFetchResponse> {
  const reply = replies.length > 1 ? replies.shift() : replies[0];
  if (reply === undefined) throw new Error("The test gave no answer for this request.");
  if (reply instanceof Error) throw reply;
  return reply;
}

beforeEach(() => {
  settings = [{ json: NOW }];
  previews = [{ json: revertPreview() }];
  posts = [{ json: BACK }];
  sent = [];
  asked = [];
  mockGlobalFetch({
    [REVERT_PATH]: async (request) => {
      if (request.method !== "POST") {
        asked.push(new URL(request.url).search);
        return take(previews);
      }
      sent.push((await request.json()) as SettingsRevert);
      return take(posts);
    },
    [SETTINGS_PATH]: () => take(settings),
    "/api/auth/logout": { json: { success: true } },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

async function page() {
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  await view.findByRole("searchbox");
  return view;
}

type View = Awaited<ReturnType<typeof page>>;

const opener = (view: View, version = 1) =>
  within(view.getByRole("region", { name: "History" })).getByRole("button", { name: `Go back to version ${version}` });

/** Opens the preview of version 1 and waits for it. */
async function opened(preview: Partial<RevertPreview> = {}, answer: SettingsAnswer = NOW) {
  settings = [{ json: answer }];
  previews = [{ json: revertPreview(preview) }];
  const view = await page();
  opener(view).focus();
  fireEvent.click(opener(view));
  const dialog = await view.findByRole("alertdialog");
  await waitFor(() => expect(within(dialog).queryByText("Reading what would change")).toBeNull());
  return { view, dialog };
}

const confirm = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Go back to version 1" });
const hasConfirm = (dialog: HTMLElement) => within(dialog).queryByRole("button", { name: /^Go back/ }) !== null;
const isGone = (view: View) => waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());

/** Types a limit for uploads and saves it; `after` are the answers of the save and of the readings that follow. */
async function savedLimit(...after: Reply[]) {
  const view = await page();
  settings = after;
  fireEvent.change(view.getByLabelText("Largest upload"), { target: { value: "9" } });
  fireEvent.submit(view.getByRole("form", { name: "File limits" }));
  return view;
}

/** Turns of the event loop and no span of time, which a busy machine can let go by without running any of this. */
async function turns() {
  for (let turn = 0; turn < 40; turn++) await new Promise((resolve) => setTimeout(resolve, 1));
}

/** The tab is shown again, and what that asks is answered. */
async function shownAgain() {
  // What has just been drawn listens only once its effects have run.
  await act(async () => {});
  await act(async () => {
    document.dispatchEvent(new window.Event("visibilitychange"));
    await turns();
  });
}

describe("the preview", () => {
  test("opens from the keyboard, names the version, and says that it is read", async () => {
    let answer = (_reply: MockFetchResponse) => {};
    previews = [new Promise((resolve) => (answer = resolve))];
    const view = await page();
    const button = opener(view) as HTMLButtonElement;
    // The browser makes a click of Enter and Space on a button, which is why it has to be one.
    expect(button.tagName).toBe("BUTTON");
    expect(button.tabIndex).toBe(0);
    button.focus();
    fireEvent.click(button);
    const dialog = view.getByRole("alertdialog", { name: "Go back to version 1?" });
    expect(within(dialog).getByText("Reading what would change")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await act(async () => answer({ json: revertPreview() }));
    await waitFor(() => expect(hasConfirm(dialog)).toBe(true));
    expect(asked).toEqual(["?version=1"]);
    expect(dialog.textContent).toContain("Version 1 was saved by ada@example.com on ");
    expect(dialog.textContent).toContain(
      "Going back saves its values as a new version. Every version stays in the store.",
    );
  });

  test("shows each value now and in the version, a missing one as the default", async () => {
    const { dialog } = await opened({
      changes: [
        revertChange({ name: DOWNLOAD, label: "Largest download", now: "1048576", after: null }),
        revertChange({ name: "LLM_MODEL", label: "Model", now: null, after: "model-a", lockedBy: "LLM_MODEL" }),
      ],
    });
    const [download, model] = within(dialog).getAllByRole("listitem");
    expect(download.textContent).toBe(
      `Largest download${DOWNLOAD}Now1048576 bytes, 1 MBVersion 1Default: 2147483648 bytes, 2 GB`,
    );
    expect(model.textContent).toBe(
      "ModelLLM_MODELStored nowDefaultVersion 1model-aStays out of force while LLM_MODEL is in the environment of the server.",
    );
  });

  test("shows a switch as its field does", async () => {
    const agent = { name: "AGENT_SAMPLE", group: "agent", label: "Sample", control: { kind: "switch" } } as const;
    const { dialog } = await opened(
      { changes: [revertChange({ name: "AGENT_SAMPLE", label: "Sample", now: "false", after: null })] },
      { ...NOW, settings: [...NOW.settings, settingRow({ ...agent, default: "true" })] },
    );
    expect(within(dialog).getByRole("listitem").textContent).toBe("SampleAGENT_SAMPLENowOffVersion 1Default: On");
  });

  test("names no default that depends on the provider", async () => {
    const model = settingRow({
      name: "LLM_MODEL",
      group: "ai",
      label: "Model",
      default: "model-of-one",
      defaultsByProvider: { one: "model-of-one", two: "model-of-two" },
    });
    const { dialog } = await opened(
      { changes: [revertChange({ name: "LLM_MODEL", label: "Model", now: "model-a" })] },
      { ...NOW, settings: [...NOW.settings, model] },
    );
    expect(within(dialog).getByRole("listitem").textContent).toBe("ModelLLM_MODELNowmodel-aVersion 1Default");
  });

  test("says of a value that is not shown why, and shows neither side", async () => {
    const { dialog } = await opened({
      changes: [
        revertChange({ name: "LLM_API_URL", label: "API address", shown: false }),
        revertChange({ name: "A_NEW_NAME", shown: false }),
      ],
    });
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "API addressLLM_API_URLOne of the two values cannot be used, so neither is shown.",
      "A_NEW_NAMEThis Studio does not know the setting, so its value is not shown.",
    ]);
  });

  test("shows only the version's values where nobody can read what is stored now", async () => {
    const { dialog } = await opened({
      nowKnown: false,
      changes: [revertChange({ name: UPLOAD, label: "Largest upload", after: "5" })],
    });
    expect(within(dialog).getByText(/^Studio cannot read what is stored now/)).not.toBeNull();
    expect(within(dialog).getByRole("listitem").textContent).toBe(`Largest upload${UPLOAD}Version 15 bytes`);
    expect(dialog.textContent).not.toContain("Default");
  });

  test("of a version with the values stored now says so, and has nothing to carry out", async () => {
    const { dialog } = await opened({ changes: [], key: "stays" });
    expect(within(dialog).getByText("This version holds what is stored now.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
    expect(within(dialog).getByRole("button", { name: "Close" })).not.toBeNull();
  });

  test("says what becomes of the saved key", async () => {
    const stays = await opened({ key: "stays" });
    expect(within(stays.dialog).getByText("The saved key of the AI model stays.")).not.toBeNull();
    cleanup();
    const goes = await opened({ key: "removed" });
    expect(
      within(goes.dialog).getByText(
        "Going back removes the saved key of the AI model: it was typed for another provider or address. Type it again afterwards.",
      ),
    ).not.toBeNull();
    cleanup();
    const environment = settingRow({ name: "LLM_API_KEY", group: "ai", label: "API key", secret: true, isSet: true });
    const locked = await opened(
      { key: "removed" },
      { ...NOW, settings: [...NOW.settings, { ...environment, lockedBy: "LLM_API_KEY" }] },
    );
    expect(
      within(locked.dialog).getByText(
        "Going back removes the saved key of the AI model: it was typed for another provider or address.",
      ),
    ).not.toBeNull();
    cleanup();
    const none = await opened();
    expect(none.dialog.textContent).not.toMatch(/saved key/);
  });

  test("says that the AI model has no key, where the version changes its settings and none is set", async () => {
    const SENTENCE =
      "No key of the AI model is saved, and no version holds one. Type it afterwards if the model needs one.";
    const row = (name: string, isSet: boolean) =>
      settingRow({ name, group: "ai", label: name, secret: name === "LLM_API_KEY", isSet });
    const withKey = (isSet: boolean) => ({
      ...NOW,
      settings: [...NOW.settings, row("LLM_PROVIDER", false), row("LLM_API_KEY", isSet)],
    });
    const changes = [revertChange({ name: "LLM_PROVIDER", label: "Model provider", after: "one" })];
    const none = await opened({ changes }, withKey(false));
    expect(within(none.dialog).getByText(SENTENCE)).not.toBeNull();
    cleanup();
    const set = await opened({ changes }, withKey(true));
    expect(within(set.dialog).queryByText(SENTENCE)).toBeNull();
    cleanup();
    const other = await opened({}, withKey(false));
    expect(within(other.dialog).queryByText(SENTENCE)).toBeNull();
  });

  test("names what cannot be used in the version, and offers nothing to click", async () => {
    const { dialog } = await opened({
      problems: { [UPLOAD]: "Type a whole number.", A_NEW_NAME: "It is not known." },
    });
    expect(
      within(dialog).getByText("Version 1 cannot be put in force as it is. Set the values you want on the cards."),
    ).not.toBeNull();
    expect(within(dialog).getByText("Largest upload: Type a whole number.")).not.toBeNull();
    expect(within(dialog).getByText("A_NEW_NAME: It is not known.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
  });

  describe("of what is typed", () => {
    const STAYS = "What you typed and did not save stays on the cards.";
    const KEY_GOES = "The key you typed is taken out, because the provider or the address changes.";
    const OTHERS_STAY = `${KEY_GOES} Everything else you typed stays on the cards.`;
    const PROXY = "https://proxy.test/v1";
    const model = (saved = {}, environment = {}): SettingsAnswer => ({
      ...NOW,
      settings: [...NOW.settings, ...modelRows({ saved: { LLM_PROVIDER: "openai", ...saved }, environment })],
    });
    const provider = (after: string) => revertChange({ name: "LLM_PROVIDER", now: "openai", after });
    const address = (after: string | null, lockedBy: string | null = null) =>
      revertChange({ name: "LLM_API_URL", now: PROXY, after, lockedBy });

    /** What the dialog says after the texts of `typed` were typed on the cards; the key is one made here. */
    async function saidOver(typed: readonly string[], changes: readonly RevertChange[], answer = model()) {
      settings = [{ json: answer }];
      previews = [{ json: revertPreview({ changes }) }];
      const view = await page();
      const texts: Record<string, string> = {
        "API key": randomUUID(),
        "Largest upload": "9",
        "API address": "https://mine.test/v1",
      };
      for (const label of typed) fireEvent.change(view.getByLabelText(label), { target: { value: texts[label] } });
      fireEvent.click(opener(view));
      const dialog = await view.findByRole("alertdialog");
      await waitFor(() => expect(hasConfirm(dialog)).toBe(true));
      return [...dialog.querySelectorAll("p")].map((p) => p.textContent).filter((text) => text?.includes("you typed"));
    }

    test.each<[string, string[], RevertChange[], SettingsAnswer, string[]]>([
      ["a key, and another provider", ["API key"], [provider("gemini")], model(), [KEY_GOES]],
      ["a key, and another address", ["API key"], [address(null)], model({ LLM_API_URL: PROXY }), [KEY_GOES]],
      ["a key and a limit", ["API key", "Largest upload"], [provider("gemini")], model(), [OTHERS_STAY]],
      ["a limit alone", ["Largest upload"], [provider("gemini")], model(), [STAYS]],
      ["a key, and neither of the two", ["API key"], [revertChange({ name: UPLOAD, after: "5" })], model(), [STAYS]],
      [
        "a key, and one address spelled anew",
        ["API key"],
        [address(`${PROXY}/`)],
        model({ LLM_API_URL: PROXY }),
        [STAYS],
      ],
      ["a key for an address typed too", ["API address", "API key"], [address(PROXY)], model(), [STAYS]],
      [
        "a key for the address of a variable",
        ["API key"],
        [address(null, "LLM_API_URL")],
        model({}, { LLM_API_URL: PROXY }),
        [STAYS],
      ],
    ])("%s", async (_what, typed, changes, answer, expected) => {
      expect(await saidOver(typed, changes, answer)).toEqual(expected);
    });
  });

  test("says that unsaved texts stay, only where there are any", async () => {
    const none = await opened();
    expect(none.dialog.textContent).not.toMatch(/you typed/);
    fireEvent.click(within(none.dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.change(none.view.getByLabelText("Largest upload"), { target: { value: "9" } });
    fireEvent.click(opener(none.view));
    expect(await none.view.findByText("What you typed and did not save stays on the cards.")).not.toBeNull();
    fireEvent.click(await none.view.findByRole("button", { name: "Go back to version 1" }));
    await isGone(none.view);
    expect((none.view.getByLabelText("Largest upload") as HTMLInputElement).value).toBe("9");
    expect(none.view.getByText("Saved now: 5 bytes")).not.toBeNull();
  });

  test("that cannot be read says so and is read again", async () => {
    previews = [
      refusal(503, "settings-store-unavailable", "The settings store did not answer."),
      { json: revertPreview() },
    ];
    const view = await page();
    fireEvent.click(opener(view));
    const dialog = await view.findByRole("alertdialog");
    expect(await within(dialog).findByText("The settings store did not answer.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(hasConfirm(dialog)).toBe(true));
  });

  test("that is no preview, or no answer at all, is a failure and not an empty one", async () => {
    previews = [{ json: {} }, new Error("offline")];
    const view = await page();
    fireEvent.click(opener(view));
    const dialog = await view.findByRole("alertdialog");
    expect(await within(dialog).findByText("Studio's server did not answer as expected.")).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    expect(await within(dialog).findByText("Studio could not be reached (offline).")).not.toBeNull();
  });

  test("over a version the page did not know yet reads the page again and says who saved it", async () => {
    settings = [{ json: NOW }, { json: OVERTAKEN }];
    previews = [{ json: revertPreview({ base: 4 }) }];
    const view = await page();
    fireEvent.click(opener(view));
    expect(
      await view.findByText("Version 4 was saved by bob@example.com meanwhile. Check the changes."),
    ).not.toBeNull();
    expect(view.getByText("Version 4")).not.toBeNull();
  });

  test("over a record changed outside Studio under the same number is that of a refused record", async () => {
    const refused = settingsAnswer({
      ...NOW,
      record: settingsRecord({ state: "refused", reason: "changed", at: null, by: null, sentence: "Changed." }),
      history: [strangeLine(3, "changed"), ...HISTORY.slice(1)],
    });
    settings = [{ json: NOW }, { json: refused }];
    previews = [{ json: revertPreview({ changes: [] }) }];
    const view = await page();
    fireEvent.click(opener(view));
    expect(await view.findByText("The stored settings changed meanwhile. Check the changes.")).not.toBeNull();
    const dialog = view.getByRole("alertdialog");
    expect(within(dialog).getByText("No value changes. A new version puts these values in force.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(true);
  });

  test("announces what it says, and that the changes are there", async () => {
    let answer = (_reply: MockFetchResponse) => {};
    previews = [new Promise((resolve) => (answer = resolve))];
    const view = await page();
    fireEvent.click(opener(view));
    const reading = view.getByText("Reading what would change");
    const region = reading.closest("[aria-live=polite]") as HTMLElement;
    expect(region).not.toBeNull();
    await act(async () => answer({ json: revertPreview() }));
    await waitFor(() => expect(region.textContent).toBe("What would change is shown now."));
    expect(view.getByRole("alertdialog").contains(region)).toBe(true);
  });

  test("leaves what is wrong with a typed text on its card, unless another version is there", async () => {
    let now = NOW;
    const view = await page();
    fireEvent.change(view.getByLabelText("Largest upload"), { target: { value: "x" } });
    mockGlobalFetch({
      [REVERT_PATH]: { json: revertPreview() },
      [SETTINGS_PATH]: ({ method }) =>
        method === "POST"
          ? refusal(400, "settings-invalid", "Nothing was saved.", { problems: { [UPLOAD]: "Type a number." } })
          : { json: now },
    });
    fireEvent.submit(view.getByRole("form", { name: "File limits" }));
    await view.findByText("Type a number.");
    expect(view.getByText("Nothing was saved.")).not.toBeNull();
    fireEvent.click(opener(view));
    await view.findByText("What would change is shown now.");
    expect(view.getByText("Type a number.")).not.toBeNull();
    expect(view.getByText("Nothing was saved.")).not.toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await isGone(view);
    now = OVERTAKEN;
    fireEvent.click(opener(view));
    await view.findByText(/^Version 4 was saved by bob/);
    expect(view.queryByText("Type a number.")).toBeNull();
    expect(view.queryByText("Nothing was saved.")).toBeNull();
  });

  test("over somebody else's newer version takes away what a card says of the last save", async () => {
    const saved = settingsAnswer({ ...NOW, record: settingsRecord({ version: 4 }) });
    const record = settingsRecord({ version: 5, by: "bob@example.com" });
    const view = await savedLimit({ json: saved }, { json: { ...OVERTAKEN, record } });
    expect(await view.findByText("Saved. Version 4 is in force.")).not.toBeNull();
    previews = [{ json: revertPreview({ base: 5 }) }];
    fireEvent.click(opener(view));
    await view.findByText(/^Version 5 was saved by bob/);
    expect(view.queryByText("Saved. Version 4 is in force.")).toBeNull();
  });

  test("over a newer version leaves the word of a save nobody confirmed, which is still to be looked up", async () => {
    const view = await savedLimit(UNCONFIRMED, new Error("offline"), { json: OVERTAKEN });
    const notice = `${NOT_CONFIRMED} Your text is still here.`;
    expect(await view.findByText(notice)).not.toBeNull();
    previews = [{ json: revertPreview({ base: 4 }) }];
    fireEvent.click(opener(view));
    await view.findByText(/^Version 4 was saved by bob/);
    expect(view.getByText(notice)).not.toBeNull();
  });

  test("that is closed when its session is found ended says nothing in the next one", async () => {
    let first = (_reply: MockFetchResponse) => {};
    previews = [new Promise((resolve) => (first = resolve)), { json: revertPreview({ version: 2 }) }];
    const view = await page();
    fireEvent.click(opener(view));
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
    fireEvent.click(opener(view, 2));
    await view.findByText("What would change is shown now.");
    await act(async () => first({ status: 401, json: { error: "Session expired." } }));
    expect(view.queryByText(/^Your session has ended/)).toBeNull();
  });

  test("a late answer about the page to a preview that was closed changes nothing", async () => {
    let first = (_reply: MockFetchResponse) => {};
    settings = [{ json: NOW }, new Promise((resolve) => (first = resolve)), { json: NOW }];
    previews = [{ json: revertPreview() }, { json: revertPreview({ version: 2, changes: [] }) }];
    const view = await page();
    fireEvent.click(opener(view));
    await waitFor(() => expect(settings).toHaveLength(1));
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
    fireEvent.click(opener(view, 2));
    expect(await view.findByText("This version holds what is stored now.")).not.toBeNull();
    await act(async () => first({ json: OVERTAKEN }));
    expect(view.queryByText("This version holds what is stored now.")).not.toBeNull();
    expect(view.queryByText("Version 4")).toBeNull();
  });

  test("the list can be scrolled with the keyboard", async () => {
    const { dialog } = await opened();
    expect(within(dialog).getByRole("region", { name: "What changes" }).tabIndex).toBe(0);
  });

  test("of a version with another label of the MCP tokens says that the one of now stays", async () => {
    const STAYS = "The MCP token label stays as it is now, because an earlier one would let its old tokens work again.";
    const other = await opened({ mcpLabel: "kept" });
    expect(within(other.dialog).getByText(STAYS)).not.toBeNull();
    expect(hasConfirm(other.dialog)).toBe(true);
    cleanup();
    const alone = await opened({ mcpLabel: "kept", changes: [] });
    expect(
      within(alone.dialog).getByText(
        "This version holds what is stored now but for the MCP token label, which stays as it is.",
      ),
    ).not.toBeNull();
    expect(within(alone.dialog).queryByText(STAYS)).toBeNull();
    expect(hasConfirm(alone.dialog)).toBe(false);
    cleanup();
    for (const mcpLabel of ["none", "same", "new"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      const { dialog } = await opened({ mcpLabel });
      expect(within(dialog).queryByText(STAYS)).toBeNull();
      cleanup();
    }
    const stopped = await opened({ mcpLabel: "kept", problems: { [UPLOAD]: "Too much." } });
    expect(within(stopped.dialog).queryByText(STAYS)).toBeNull();
  });

  describe("of the MCP tokens", () => {
    const ADDRESS = revertChange({
      name: MCP_ADDRESS,
      label: "MCP address",
      now: "https://one.test/api/mcp",
      after: "https://two.test/api/mcp",
    });
    const LABEL = revertChange({ name: MCP_LABEL, label: "Token label", now: "team-a" });
    const RENEWED = { ...LABEL, renewed: true } as const;
    const NEW_LABEL = "Studio makes a new MCP token label, so every MCP token made so far stops working.";
    const END = "Every MCP token made so far stops working.";
    const saved = { [MCP_ADDRESS]: ADDRESS.now!, [MCP_LABEL]: "team-a" };
    /** The page of a Studio with MCP set up, `environment` before what is saved. */
    const over = (environment: Record<string, string> = {}, texts: Record<string, string> = saved) =>
      settingsAnswer({ history: HISTORY, settings: mcpRows({ saved: texts, environment }) });
    const behindVariable = over({ [MCP_LABEL]: "team-x" });
    const said = (dialog: HTMLElement) => within(dialog).queryByText(/MCP token/)?.textContent ?? null;

    test("says that a new label ends them, and names the label as new", async () => {
      const { dialog } = await opened({ changes: [ADDRESS, RENEWED], mcpLabel: "new" }, over());
      expect(said(dialog)).toBe(NEW_LABEL);
      expect(within(dialog).getAllByRole("listitem")[1]!.textContent).toBe(
        "Token labelLIBREDB_MCP_TOKEN_LABELNowteam-aAfter going backA new label",
      );
      cleanup();
      const hidden = await opened({ changes: [{ ...RENEWED, now: null, shown: false }], mcpLabel: "new" }, over());
      expect(said(hidden.dialog)).toBe(NEW_LABEL);
      expect(within(hidden.dialog).getByRole("listitem").textContent).toEndWith(
        "One of the two values cannot be used, so neither is shown.",
      );
    });

    test("says that a label that goes ends them", async () => {
      const { dialog } = await opened({ changes: [LABEL] }, over());
      expect(said(dialog)).toBe(END);
      expect(within(dialog).getByRole("listitem").textContent).toBe(
        "Token labelLIBREDB_MCP_TOKEN_LABELNowteam-aVersion 1Default",
      );
    });

    test("says it of another address too, and of none, where a variable holds the label", async () => {
      const locked = { ...RENEWED, lockedBy: MCP_LABEL };
      for (const address of [ADDRESS, { ...ADDRESS, after: null }]) {
        // oxlint-disable-next-line no-await-in-loop -- one page after the other.
        const { dialog } = await opened({ changes: [address, locked], mcpLabel: "new" }, behindVariable);
        expect(said(dialog)).toBe(END);
        expect(within(dialog).getAllByRole("listitem")[1]!.textContent).toBe(
          "Token labelLIBREDB_MCP_TOKEN_LABELStored nowteam-aAfter going backA new labelStays out of force while LIBREDB_MCP_TOKEN_LABEL is in the environment of the server.",
        );
        cleanup();
      }
      const label = await opened({ changes: [locked], mcpLabel: "new" }, behindVariable);
      expect(said(label.dialog)).toBeNull();
    });

    test("says nothing where they stay, where none works, and of a version that cannot be gone back to", async () => {
      const upload = revertChange({ name: UPLOAD, now: "7", after: null });
      const cases: [Partial<RevertPreview>, SettingsAnswer][] = [
        [{ changes: [upload], mcpLabel: "same" }, over()],
        [{ changes: [RENEWED], mcpLabel: "new" }, over({}, { [MCP_LABEL]: "team-a" })],
        [{ changes: [{ ...LABEL, now: null, after: "team-a" }], mcpLabel: "same" }, over({}, {})],
        [{ changes: [LABEL], problems: { [UPLOAD]: "Too much." } }, over()],
      ];
      for (const [preview, answer] of cases) {
        // oxlint-disable-next-line no-await-in-loop -- one page after the other.
        const { dialog } = await opened(preview, answer);
        expect(said(dialog)).toBeNull();
        cleanup();
      }
    });
  });

  test("a long name of a person is cut into lines, and its direction ends with it", async () => {
    const by = `\u202E${"x".repeat(200)}`;
    const { view, dialog } = await opened({ by }, { ...NOW, history: [historyLine({ version: 1, by })] });
    expect(within(dialog).getByText(by).tagName).toBe("BDI");
    expect(dialog.className).toContain("grid-cols-[minmax(0,1fr)]");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    expect(view.getByText(by).tagName).toBe("BDI");
  });

  test("a late answer to a preview that was closed changes nothing", async () => {
    let first = (_reply: MockFetchResponse) => {};
    const second = revertPreview({ version: 2, changes: [] });
    previews = [new Promise((resolve) => (first = resolve)), { json: second }];
    const view = await page();
    fireEvent.click(opener(view));
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
    fireEvent.click(opener(view, 2));
    expect(await view.findByText("This version holds what is stored now.")).not.toBeNull();
    await act(async () => first({ json: revertPreview() }));
    expect(view.queryByText("This version holds what is stored now.")).not.toBeNull();
    expect(hasConfirm(view.getByRole("alertdialog"))).toBe(false);
  });
});

describe("closing", () => {
  for (const [way, act] of [
    ["Cancel", (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))],
    ["Escape", (dialog: HTMLElement) => fireEvent.keyDown(dialog, { key: "Escape" })],
  ] as const) {
    test(`${way} sends nothing and gives the keyboard back to the button`, async () => {
      const { view, dialog } = await opened();
      act(dialog);
      await isGone(view);
      await waitFor(() => expect(document.activeElement).toBe(opener(view)));
      expect(sent).toEqual([]);
    });
  }
});

describe("going back", () => {
  test("sends what the preview said, shows the new version, and says so where it was asked", async () => {
    const { view, dialog } = await opened({ key: "stays", mcpLabel: "same" });
    fireEvent.click(confirm(dialog));
    await isGone(view);
    expect(sent).toEqual([
      { baseVersion: 3, version: 1, at: "2026-12-24T09:00:00.000Z", key: "stays", mcpLabel: "same" },
    ]);
    const card = view.getByRole("region", { name: "History" });
    expect(within(card).getByText(DONE)).not.toBeNull();
    expect(view.getAllByText(DONE)).toHaveLength(1);
    expect(within(card).getAllByRole("listitem")[0].textContent).toContain("Went back to version 1 by ada@example.com");
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).value).toBe("5");
    // The sentence stands under the heading, which can be far above the button that was pressed.
    await waitFor(() => expect(document.activeElement).toBe(within(card).getByRole("heading", { name: "History" })));
  });

  test.each([
    ["address", { LLM_API_URL: "https://proxy.test/v1" }, { LLM_API_URL: "https://other.test/v1" }],
    ["provider", { LLM_PROVIDER: "openai" }, { LLM_PROVIDER: "gemini" }],
  ])(
    "to another %s takes out the key typed for the one before, and no request carries it",
    async (_what, now, then) => {
      const key = randomUUID();
      const bodies: string[] = [];
      const over = (answer: SettingsAnswer, saved: Readonly<Record<string, string>>): SettingsAnswer => ({
        ...answer,
        settings: [...answer.settings, ...modelRows({ saved: { LLM_PROVIDER: "openai", ...saved } })],
      });
      const [before, after] = [over(NOW, now), over(BACK, then)];
      mockGlobalFetch({
        [REVERT_PATH]: ({ method }) => ({ json: method === "POST" ? after : revertPreview() }),
        [`${SETTINGS_PATH}/model-test`]: async (request) => {
          bodies.push(await request.text());
          return refusal(400, "settings-invalid", "Nothing was tested.");
        },
        [SETTINGS_PATH]: async (request) => {
          if (request.method !== "POST") return { json: before };
          bodies.push(await request.text());
          return refusal(400, "settings-invalid", "Nothing was saved.");
        },
      });
      const view = await page();
      fireEvent.change(view.getByLabelText("API key"), { target: { value: key } });
      fireEvent.change(view.getByLabelText("Model"), { target: { value: "model-b" } });
      fireEvent.click(opener(view));
      fireEvent.click(await view.findByRole("button", { name: "Go back to version 1" }));
      await isGone(view);
      fireEvent.click(view.getByRole("button", { name: "Test connection" }));
      await view.findByText(/Nothing was tested\./);
      fireEvent.submit(view.getByRole("form", { name: "AI model" }));
      await view.findByText(/Nothing was saved\./);
      expect(bodies).toHaveLength(2);
      expect(bodies.filter((body) => body.includes(key))).toEqual([]);
      expect((view.getByLabelText("API key") as HTMLInputElement).value).toBe("");
      expect((view.getByLabelText("Model") as HTMLInputElement).value).toBe("model-b");
      expect(
        view.getByText(/^The key you typed was taken out, because the provider or the address changed/),
      ).not.toBeNull();
    },
  );

  describe("that removes the saved key", () => {
    const withModel = (answer: SettingsAnswer, model: Parameters<typeof modelRows>[0]) => ({
      ...answer,
      settings: [...answer.settings, ...modelRows(model)],
    });
    const TYPE_AGAIN = `${DONE} Removed with it: API key. Type it again under AI model.`;
    const NAMED = `${DONE} Removed with it: API key.`;

    test.each<[string, RevertPreview["key"], Parameters<typeof modelRows>[0], string]>([
      ["says so, with where to type it again", "removed", {}, TYPE_AGAIN],
      ["asks for none where a variable holds it", "removed", { environment: { LLM_API_KEY: "set" } }, NAMED],
      ["asks for none where one is saved again", "removed", { key: true }, NAMED],
      ["says nothing of one that stays", "stays", { key: true }, DONE],
      ["says nothing where there was none", "none", {}, DONE],
    ])("%s", async (_what, key, model, sentence) => {
      const { view, dialog } = await opened({ key }, withModel(NOW, { key: key !== "none" }));
      posts = [{ json: withModel(BACK, model) }];
      fireEvent.click(confirm(dialog));
      await isGone(view);
      expect(view.getByText(sentence)).not.toBeNull();
    });
  });

  test("closed without going back, gives the keyboard to the heading where the button is no longer there", async () => {
    const { view, dialog } = await opened();
    posts = [UNCONFIRMED];
    settings = [{ json: { ...OVERTAKEN, history: OVERTAKEN.history?.slice(0, 3) ?? null } }];
    previews = [{ json: revertPreview({ base: 4 }) }];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(/^Nothing was saved\. Version 4/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("heading", { name: "History" })));
  });

  test("says of a version that was overtaken before the answer only what is true of it", async () => {
    posts = [
      {
        json: {
          ...OVERTAKEN,
          record: settingsRecord({ version: 5, by: "bob@example.com" }),
          history: [historyLine({ version: 5, by: "bob@example.com" }), ...(BACK.history ?? [])],
        },
      },
    ];
    const { view, dialog } = await opened();
    fireEvent.click(confirm(dialog));
    await isGone(view);
    expect(
      view.getByText("Version 4 was saved with the values of version 1, and version 5 came after it."),
    ).not.toBeNull();
    expect(view.queryByText(/is in force, with the values/)).toBeNull();
  });

  test("closing a later preview gives the keyboard back to its button, and the sentence stays", async () => {
    const { view, dialog } = await opened();
    fireEvent.click(confirm(dialog));
    await isGone(view);
    settings = [{ json: BACK }];
    previews = [{ json: revertPreview({ version: 2, base: 4 }) }];
    opener(view, 2).focus();
    fireEvent.click(opener(view, 2));
    await view.findByText("What would change is shown now.");
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await isGone(view);
    await waitFor(() => expect(document.activeElement).toBe(opener(view, 2)));
    expect(view.getByText(DONE)).not.toBeNull();
  });

  test("carried out it ends the story of an earlier save nobody confirmed", async () => {
    const view = await savedLimit(UNCONFIRMED, new Error("offline"), { json: NOW });
    await view.findByText(`${NOT_CONFIRMED} Your text is still here.`);
    fireEvent.click(opener(view));
    posts = [{ json: { ...BACK, history: null } }];
    fireEvent.click(await view.findByRole("button", { name: "Go back to version 1" }));
    await isGone(view);
    settings = [{ json: { ...OVERTAKEN, record: settingsRecord({ version: 5, by: "bob@example.com" }) } }];
    fireEvent.click(within(view.getByRole("region", { name: "History" })).getByRole("button", { name: "Load again" }));
    expect(await view.findByText("Version 4")).not.toBeNull();
    expect(view.queryByText(/^The save was not confirmed/)).toBeNull();
  });

  test("does not say that the version is in force once the record is not", async () => {
    const { view, dialog } = await opened();
    fireEvent.click(confirm(dialog));
    expect(await view.findByText(DONE)).not.toBeNull();
    settings = [
      {
        json: {
          ...BACK,
          record: settingsRecord({
            version: 4,
            state: "refused",
            reason: "changed",
            at: null,
            by: null,
            sentence: "C.",
          }),
        },
      },
    ];
    previews = [{ json: revertPreview({ version: 2, base: 4 }) }];
    fireEvent.click(opener(view, 2));
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByText("C.")).not.toBeNull());
    expect(view.queryByText(DONE)).toBeNull();
  });

  test("two clicks send one request, and the preview stays until it is answered", async () => {
    let answer = (_reply: MockFetchResponse) => {};
    posts = [new Promise((resolve) => (answer = resolve))];
    const { view, dialog } = await opened();
    const button = confirm(dialog);
    act(() => {
      button.click();
      button.click();
    });
    fireEvent.click(button);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(view.queryByRole("alertdialog")).not.toBeNull();
    await act(async () => answer({ json: BACK }));
    await isGone(view);
    expect(sent).toHaveLength(1);
  });

  test("the sentence goes once another version is saved", async () => {
    const { view, dialog } = await opened();
    fireEvent.click(confirm(dialog));
    expect(await view.findByText(DONE)).not.toBeNull();
    const five = settingsAnswer({ record: settingsRecord({ version: 5 }), history: BACK.history });
    mockGlobalFetch({ [SETTINGS_PATH]: { json: five } });
    fireEvent.change(view.getByLabelText("Largest upload"), { target: { value: "9" } });
    fireEvent.submit(view.getByRole("form", { name: "File limits" }));
    expect(await view.findByText("Saved. Version 5 is in force.")).not.toBeNull();
    expect(view.queryByText(DONE)).toBeNull();
  });
});

describe("what keeps it from being carried out", () => {
  test("another version saved meanwhile renews the preview, and nothing is sent again by itself", async () => {
    const { view, dialog } = await opened();
    settings = [{ json: OVERTAKEN }];
    posts = [refusal(409, "settings-conflict", "Nothing was saved."), { json: BACK }];
    const now = revertChange({ name: UPLOAD, label: "Largest upload", now: "99", after: "5" });
    previews = [{ json: revertPreview({ base: 4, changes: [now] }) }];
    fireEvent.click(confirm(dialog));
    const sentence = "Nothing was saved. Version 4 was saved by bob@example.com meanwhile. Check the changes again.";
    expect(await within(dialog).findByText(sentence)).not.toBeNull();
    expect(within(dialog).getByText("99 bytes")).not.toBeNull();
    expect(sent).toHaveLength(1);
    fireEvent.click(confirm(dialog));
    await isGone(view);
    expect(sent.map(({ baseVersion }) => baseVersion)).toEqual([3, 4]);
  });

  test("a version nobody can name the saver of is a change all the same", async () => {
    const { dialog } = await opened();
    settings = [{ json: { ...OVERTAKEN, record: settingsRecord({ version: 4, by: null, at: null }) } }];
    posts = [refusal(409, "settings-conflict", "Nothing was saved.")];
    previews = [{ json: revertPreview({ base: 4 }) }];
    fireEvent.click(confirm(dialog));
    expect(
      await within(dialog).findByText(
        "Nothing was saved. The stored settings changed meanwhile. Check the changes again.",
      ),
    ).not.toBeNull();
  });

  test("another end of the key over the same version shows the new preview with Studio's sentence", async () => {
    const error = "Nothing was saved: going back to version 1 does not change what its preview said.";
    const { dialog } = await opened({ key: "stays" });
    posts = [refusal(409, "settings-conflict", error)];
    previews = [{ json: revertPreview({ key: "removed" }) }];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(error)).not.toBeNull();
    expect(within(dialog).getByText(/^Going back removes the saved key of the AI model/)).not.toBeNull();
  });

  test("a version that is gone since leaves its sentence and nothing to click", async () => {
    const { dialog } = await opened();
    const error = "The store holds no version 1.";
    posts = [refusal(409, "settings-record-refused", error)];
    previews = [refusal(409, "settings-record-refused", error)];
    fireEvent.click(confirm(dialog));
    // Once, though both requests were refused with it.
    expect(await within(dialog).findByText(error)).not.toBeNull();
    await waitFor(() => expect(hasConfirm(dialog)).toBe(false));
  });

  test("a value that is refused is named", async () => {
    const { dialog } = await opened();
    posts = [refusal(400, "settings-invalid", "Some values cannot be used.", { problems: { [UPLOAD]: "Too much." } })];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText("Largest upload: Too much.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
    cleanup();
    const unread = await opened();
    posts = [refusal(400, "settings-invalid", "The request could not be read.")];
    fireEvent.click(confirm(unread.dialog));
    expect(await within(unread.dialog).findByText("The request could not be read.")).not.toBeNull();
    expect(hasConfirm(unread.dialog)).toBe(true);
  });

  test("too many requests leave the preview as it is", async () => {
    const { dialog } = await opened();
    posts = [{ status: 429, json: { error: "Too many requests." } }];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText("Too many requests.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(true);
    expect(asked).toHaveLength(1);
  });

  test("a store that does not answer: says that nothing was saved, until it answers again", async () => {
    const { view, dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", NOT_SAVED, { nothingSaved: true }), { json: BACK }];
    settings = [{ json: SILENT }];
    previews = [NO_PREVIEW];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(NOT_SAVED)).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
    const again = () => fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    again();
    await waitFor(() => expect(within(dialog).queryByText(NOT_SAVED)).toBeNull());
    expect(await within(dialog).findByText(NOT_SAVED)).not.toBeNull();
    settings = [{ json: NOW }];
    previews = [{ json: revertPreview() }];
    again();
    expect(
      await within(dialog).findByText(
        "Nothing was saved, and the settings store answers again. Check the changes and try again.",
      ),
    ).not.toBeNull();
    fireEvent.click(confirm(dialog));
    await isGone(view);
  });

  test("a store that is silent after the write: says that it is not known, and finds it once the store answers", async () => {
    const { view, dialog } = await opened();
    posts = [UNCONFIRMED];
    settings = [{ json: SILENT }];
    previews = [NO_PREVIEW];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(NOT_CONFIRMED)).not.toBeNull();
    // It answers, but not yet with the versions, which alone tell whose the newest one is.
    settings = [{ json: { ...BACK, history: null } }];
    previews = [{ json: revertPreview({ base: 4, changes: [] }) }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    expect(await within(dialog).findByText(`${NOT_CONFIRMED} The history could not be read this time.`)).not.toBeNull();
    expect(dialog.textContent).not.toContain("meanwhile");
    settings = [{ json: BACK }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    await isGone(view);
    expect(view.getByText(DONE)).not.toBeNull();
    expect(sent).toHaveLength(1);
  });

  test("an unconfirmed version is recognised in the preview of another one too", async () => {
    const { view, dialog } = await opened();
    posts = [UNCONFIRMED];
    settings = [{ json: SILENT }];
    previews = [NO_PREVIEW];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(NOT_CONFIRMED);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    // The card holds no versions while the store is silent.
    settings = [{ json: NOW }];
    fireEvent.click(within(view.getByRole("region", { name: "History" })).getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(opener(view, 2)).not.toBeNull());
    settings = [{ json: BACK }];
    previews = [{ json: revertPreview({ version: 2, base: 4 }) }];
    fireEvent.click(opener(view, 2));
    expect(await view.findByText(`${DONE} Check the changes.`)).not.toBeNull();
    expect(view.getByRole("alertdialog", { name: "Go back to version 2?" }).textContent).not.toContain("meanwhile");
  });

  test("found carried out in the preview of another version, it ends the story of an earlier save too", async () => {
    const view = await savedLimit(UNCONFIRMED, new Error("offline"), { json: NOW });
    await view.findByText(`${NOT_CONFIRMED} Your text is still here.`);
    fireEvent.click(opener(view));
    const dialog = await view.findByRole("alertdialog");
    await waitFor(() => expect(hasConfirm(dialog)).toBe(true));
    posts = [UNCONFIRMED];
    settings = [new Error("offline"), { json: BACK }];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByRole("button", { name: "Load again" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    previews = [{ json: revertPreview({ version: 2, base: 4 }) }];
    fireEvent.click(opener(view, 2));
    expect(await view.findByText(`${DONE} Check the changes.`)).not.toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await isGone(view);
    // The card offers to load the versions again once the store was silent.
    settings = [{ json: SILENT }];
    fireEvent.click(opener(view, 2));
    await within(await view.findByRole("alertdialog")).findByRole("button", { name: "Load again" });
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await isGone(view);
    settings = [{ json: { ...OVERTAKEN, record: settingsRecord({ version: 5, by: "bob@example.com" }) } }];
    fireEvent.click(within(view.getByRole("region", { name: "History" })).getByRole("button", { name: "Load again" }));
    await waitFor(() => expect(opener(view, 2)).not.toBeNull());
    expect(view.queryByText(/^The save was not confirmed/)).toBeNull();
  });

  test("a write that arrives after the store was asked for it is not somebody else's", async () => {
    const { view, dialog } = await opened();
    posts = [UNCONFIRMED, refusal(409, "settings-conflict", "Nothing was saved.")];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(/^Going back was not confirmed, and version 3 is still/);
    settings = [{ json: BACK }];
    previews = [{ json: revertPreview({ base: 4, changes: [] }) }];
    fireEvent.click(confirm(dialog));
    await isGone(view);
    expect(view.getByText(DONE)).not.toBeNull();
  });

  test("what is known of a write is said once, and not about another version", async () => {
    const NEEDS = { needsRecentSignIn: true };
    const AGAIN = "Nothing was saved, and the settings store answers again. Check the changes and try again.";
    const told = await opened();
    posts = [refusal(503, "settings-store-unavailable", NOT_SAVED, { nothingSaved: true })];
    settings = [{ json: { ...NOW, signedInRecently: false } }];
    previews = [{ json: revertPreview(NEEDS) }];
    fireEvent.click(confirm(told.dialog));
    await within(told.dialog).findByText(AGAIN);
    settings = [{ json: NOW }];
    await shownAgain();
    expect(within(told.dialog).queryByText(AGAIN)).toBeNull();
    cleanup();

    const { view, dialog } = await opened();
    settings = [new Error("offline")];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(`${NOT_SAVED} Studio could not be reached (offline).`);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    settings = [{ json: NOW }];
    previews = [{ json: revertPreview({ version: 2 }) }];
    fireEvent.click(opener(view, 2));
    await view.findByText("What would change is shown now.");
    expect(view.queryByText(AGAIN)).toBeNull();
  });

  test("a version Studio remembers while the store is silent is still named as another one's", async () => {
    const { dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", NOT_SAVED, { nothingSaved: true })];
    settings = [{ json: { ...OVERTAKEN, history: null, record: { ...OVERTAKEN.record, sentence: STORE_FAILING } } }];
    previews = [NO_PREVIEW];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(NOT_SAVED);
    settings = [{ json: OVERTAKEN }];
    previews = [{ json: revertPreview({ base: 4 }) }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    expect(
      await within(dialog).findByText(
        "Nothing was saved. Version 4 was saved by bob@example.com meanwhile. Check the changes.",
      ),
    ).not.toBeNull();
  });

  test("an unconfirmed write over a record that was changed since is still said to be unconfirmed", async () => {
    const { dialog } = await opened();
    posts = [UNCONFIRMED];
    const record = settingsRecord({ state: "refused", reason: "changed", at: null, by: null, sentence: "Changed." });
    settings = [{ json: { ...NOW, record } }];
    fireEvent.click(confirm(dialog));
    expect(
      await within(dialog).findByText(/^Going back was not confirmed, and version 3 is still the newest one\./),
    ).not.toBeNull();
  });

  test("a refusal that is certain is not taken for carried out by an older version like it", async () => {
    const { view, dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", NOT_SAVED, { nothingSaved: true })];
    // Bob went back to the same version.
    settings = [{ json: { ...BACK, record: settingsRecord({ version: 4, by: "bob@example.com" }) } }];
    previews = [{ json: revertPreview({ base: 4, changes: [] }) }];
    fireEvent.click(confirm(dialog));
    expect(
      await within(dialog).findByText(
        "Nothing was saved. Version 4 was saved by bob@example.com meanwhile. Check the changes again.",
      ),
    ).not.toBeNull();
    expect(view.queryByText(DONE)).toBeNull();
  });

  test("no answer: the settings say whether it was carried out", async () => {
    const lost = await opened();
    posts = [{ status: 504, text: "<html>Gateway Timeout</html>" }];
    settings = [{ json: BACK }];
    fireEvent.click(confirm(lost.dialog));
    await isGone(lost.view);
    expect(lost.view.getByText(DONE)).not.toBeNull();
    cleanup();

    const not = await opened();
    fireEvent.click(confirm(not.dialog));
    expect(
      await within(not.dialog).findByText(
        "Going back was not confirmed, and version 3 is still the newest one. Check the changes and try again.",
      ),
    ).not.toBeNull();
    posts = [new Error("offline")];
    settings = [new Error("offline")];
    previews = [new Error("offline")];
    fireEvent.click(confirm(not.dialog));
    expect(
      await within(not.dialog).findByText(
        "Studio could not be reached (offline). So it is not known whether Studio went back.",
      ),
    ).not.toBeNull();
  });

  test("a version that is saved and not read back yet is not called unknown, and is found by looking again", async () => {
    const error = "Version 4 is saved, but Studio could not read it back. Load the settings again.";
    const { view, dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", error, { version: 4 })];
    settings = [new Error("offline")];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(`${error} Studio could not be reached (offline).`)).not.toBeNull();
    settings = [{ json: BACK }];
    previews = [{ json: revertPreview({ base: 4, changes: [] }) }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    await isGone(view);
    expect(view.getByText(DONE)).not.toBeNull();
  });

  test("while a request runs, nothing else can be sent and the dialog says that it is busy", async () => {
    const { dialog } = await opened();
    const list = within(dialog).getByRole("region", { name: "What changes" });
    expect(list.getAttribute("aria-busy")).toBe("false");
    let answer = (_reply: MockFetchResponse) => {};
    posts = [new Promise((resolve) => (answer = resolve))];
    fireEvent.click(confirm(dialog));
    expect(confirm(dialog).getAttribute("aria-disabled")).toBe("true");
    await act(async () => answer({ status: 429, json: { error: "Too many requests." } }));
    await waitFor(() => expect(confirm(dialog).getAttribute("aria-disabled")).toBe("false"));
  });

  test("while the preview is read again a click on the old one sends nothing, and one reading runs", async () => {
    const { dialog } = await opened({ needsRecentSignIn: true }, { ...NOW, signedInRecently: false });
    let answer = (_reply: MockFetchResponse) => {};
    settings = [{ json: NOW }];
    previews = [new Promise((resolve) => (answer = resolve))];
    await shownAgain();
    await shownAgain();
    expect(asked).toHaveLength(2);
    const list = within(dialog).getByRole("region", { name: "What changes" });
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(confirm(dialog).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm(dialog));
    await act(async () => answer({ json: revertPreview() }));
    await waitFor(() => expect(confirm(dialog).getAttribute("aria-disabled")).toBe("false"));
    expect(sent).toEqual([]);
  });

  test("the button is closed while another request of the page runs", async () => {
    const { view, dialog } = await opened();
    fireEvent.change(view.getByLabelText("Largest upload"), { target: { value: "9" } });
    let answer = (_reply: MockFetchResponse) => {};
    mockGlobalFetch({ [SETTINGS_PATH]: () => new Promise((resolve) => (answer = resolve)) });
    fireEvent.submit(view.getByRole("form", { name: "File limits", hidden: true }));
    await waitFor(() => expect(confirm(dialog).getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(confirm(dialog));
    await act(async () => answer({ json: NOW }));
    await waitFor(() => expect(confirm(dialog).getAttribute("aria-disabled")).toBe("false"));
    expect(sent).toEqual([]);
  });

  test("sends the version the preview was made on, also where the page shows another one", async () => {
    // Saved between the two answers: the preview is older than the page.
    const { dialog } = await opened();
    settings = [{ json: OVERTAKEN }];
    posts = [refusal(409, "settings-conflict", "Nothing was saved."), refusal(429, "x", "Too many requests.")];
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(/^Nothing was saved\. Version 4/);
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText("Too many requests.");
    expect(sent.map(({ baseVersion }) => baseVersion)).toEqual([3, 3]);
  });

  test("no answer: the version in force that went back there before is not taken for this one", async () => {
    const before = {
      ...NOW,
      history: [historyLine({ version: 3, action: "revert", wentBackTo: 1 }), ...HISTORY.slice(1)],
    };
    const { view, dialog } = await opened({}, before);
    posts = [new Error("offline")];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(/^Going back was not confirmed, and version 3 is still/)).not.toBeNull();
    expect(view.queryByRole("alertdialog")).not.toBeNull();
  });

  test("no answer, and somebody else's version since: it is not taken for this one", async () => {
    const { view, dialog } = await opened();
    posts = [new Error("offline")];
    settings = [{ json: OVERTAKEN }];
    previews = [{ json: revertPreview({ base: 4 }) }];
    fireEvent.click(confirm(dialog));
    expect(
      await within(dialog).findByText(/^Nothing was saved\. Version 4 was saved by bob@example.com meanwhile/),
    ).not.toBeNull();
    expect(view.queryByText(DONE)).toBeNull();
    // That settled it: the next preview does not wait for the versions.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    fireEvent.click(opener(view));
    await view.findByText("What would change is shown now.");
    settings = [{ json: { ...OVERTAKEN, history: null } }];
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await isGone(view);
    fireEvent.click(opener(view));
    expect(await view.findByText("What would change is shown now.")).not.toBeNull();
  });

  test("a page that cannot be read again after a newer version is no preview to click on", async () => {
    settings = [{ json: NOW }, new Error("offline")];
    previews = [{ json: revertPreview({ base: 4 }) }];
    const view = await page();
    fireEvent.click(opener(view));
    const dialog = await view.findByRole("alertdialog");
    expect(await within(dialog).findByText("Studio could not be reached (offline).")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
  });
});

describe("the sign-in it needs", () => {
  const OLD = { ...NOW, signedInRecently: false };
  const NEEDED = "This needs a sign-in from the last 10 minutes.";
  const isClosed = (dialog: HTMLElement) => confirm(dialog).getAttribute("aria-disabled") === "true";

  test("an old one closes the button, only where the version needs a recent one", async () => {
    const needs = await opened({ needsRecentSignIn: true }, OLD);
    expect(within(needs.dialog).getByText(NEEDED)).not.toBeNull();
    expect(isClosed(needs.dialog)).toBe(true);
    cleanup();
    const free = await opened({}, OLD);
    expect(within(free.dialog).queryByText(NEEDED)).toBeNull();
    expect(isClosed(free.dialog)).toBe(false);
  });

  test("Sign in again stays on the page, and the preview is usable when the person is back", async () => {
    const { view, dialog } = await opened({ needsRecentSignIn: true }, OLD);
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in again" }));
    const link = await within(dialog).findByRole("link", { name: "Sign in again in a new tab" });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(within(dialog).getByText(/^You are signed out\./)).not.toBeNull();
    expect(within(dialog).queryByText(NEEDED)).toBeNull();
    expect(isClosed(dialog)).toBe(true);

    settings = [{ json: NOW }];
    await shownAgain();
    expect(within(dialog).queryByText(/^You are signed out\./)).toBeNull();
    expect(isClosed(dialog)).toBe(false);
    fireEvent.click(confirm(dialog));
    await isGone(view);
  });

  test("a page that grew old shows it once Studio refuses, and the keyboard stays in the dialog", async () => {
    const error = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
    const { dialog } = await opened();
    posts = [refusal(403, "settings-sign-in-again", error)];
    confirm(dialog).focus();
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText("Nothing was saved.")).not.toBeNull();
    expect(within(dialog).getByText(NEEDED)).not.toBeNull();
    expect(within(dialog).queryByText(error)).toBeNull();
    expect(isClosed(dialog)).toBe(true);
    // A disabled element would lose the keyboard to the page behind the dialog.
    expect((confirm(dialog) as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(confirm(dialog));
    fireEvent.click(confirm(dialog));
    await act(turns);
    expect(sent).toHaveLength(1);
  });

  test("a session that ends keeps the page and the preview, and with it closed the browser goes to sign in", async () => {
    const redirect = mock(() => {});
    const unregister = onSessionEnded(redirect);
    const { view, dialog } = await opened();
    posts = [ENDED];
    settings = [ENDED];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(/^Your session has ended\./)).not.toBeNull();
    expect(isClosed(dialog)).toBe(true);
    // What the gate around Admin asks before it takes the page away.
    act(() => expect(reportSessionEnded()).toBe(true));
    // Back before the sign-in.
    previews = [ENDED];
    await shownAgain();
    expect(within(dialog).getByText(/^Your session has ended\./)).not.toBeNull();
    expect(redirect).not.toHaveBeenCalled();

    settings = [{ json: NOW }];
    previews = [{ json: revertPreview() }];
    await shownAgain();
    expect(isClosed(dialog)).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await isGone(view);
    previews = [ENDED];
    await act(async () => void (await appFetch(REVERT_PATH)));
    await waitFor(() => expect(redirect).toHaveBeenCalled());
    unregister();
  });

  test("a session found ended while the outcome is looked up is said as such", async () => {
    const { dialog } = await opened();
    posts = [{ status: 504, text: "<html></html>" }];
    settings = [ENDED];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(/^Your session has ended\./)).not.toBeNull();
  });
});

describe("over a record that is not in force", () => {
  const refused = (heldVersion: number | null) =>
    settingsAnswer({
      record: settingsRecord({
        state: "refused",
        reason: "changed",
        version: 3,
        heldVersion,
        at: null,
        by: null,
        sentence: "Changed.",
      }),
      history: [strangeLine(3, "changed"), ...HISTORY.slice(1)],
    });

  test("the same values are put in force all the same", async () => {
    const { view, dialog } = await opened({ changes: [] }, refused(2));
    expect(within(dialog).getByText("No value changes. A new version puts these values in force.")).not.toBeNull();
    fireEvent.click(confirm(dialog));
    await isGone(view);
    expect(sent).toHaveLength(1);
  });

  test("a Studio that holds nothing calls the values those in the store, and says that none is in force", async () => {
    const SENTENCE =
      "Nothing in the store is in force yet: going back puts every value of version 1 in force, also those that are the same there.";
    const none = await opened({}, refused(null));
    expect(within(none.dialog).getByRole("listitem").textContent).toBe(
      `Largest upload${UPLOAD}In the store7 bytesVersion 15 bytes`,
    );
    expect(within(none.dialog).getByText(SENTENCE)).not.toBeNull();
    cleanup();
    const held = await opened({}, refused(2));
    expect(within(held.dialog).getByRole("listitem").textContent).toContain("Now7 bytes");
    expect(within(held.dialog).queryByText(SENTENCE)).toBeNull();
    cleanup();
    const closed = await opened({ problems: { [UPLOAD]: "Too much." } }, refused(null));
    expect(within(closed.dialog).queryByText(SENTENCE)).toBeNull();
  });

  test("a Studio that started on it cannot tell that the MCP tokens stay, and says so", async () => {
    const settings = mcpRows().map((row) =>
      row.name === MCP_ADDRESS || row.name === MCP_LABEL ? { ...row, source: "unknown" as const } : row,
    );
    const { dialog } = await opened({}, { ...refused(null), settings });
    expect(within(dialog).getByText("MCP tokens made so far may stop working.")).not.toBeNull();
    cleanup();
    const held = await opened({}, { ...refused(2), settings: mcpRows() });
    expect(held.dialog.textContent).not.toContain("MCP token");
  });

  test("a value behind a variable is not called the one of now, unless nothing is held at all", async () => {
    const changes = [
      revertChange({ name: UPLOAD, now: "7", after: "5", lockedBy: UPLOAD }),
      revertChange({ name: "LLM_MODEL", label: "Model", now: "model-b", after: "model-a" }),
    ];
    const sides = (dialog: HTMLElement) => [...dialog.querySelectorAll("dt")].map((side) => side.textContent);
    for (const [answer, titles] of [
      [NOW, ["Stored now", "Version 1", "Now", "Version 1"]],
      [refused(2), ["Stored now", "Version 1", "Now", "Version 1"]],
      [refused(null), ["In the store", "Version 1", "In the store", "Version 1"]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      const { dialog } = await opened({ changes }, answer);
      expect(sides(dialog)).toEqual([...titles]);
      cleanup();
    }
  });

  test("a version without values says what applies then", async () => {
    const { dialog } = await opened({ changes: [], nowKnown: false }, refused(null));
    expect(
      within(dialog).getByText("Version 1 holds no values: only the environment and the defaults apply then."),
    ).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(true);
  });

  test("a key that goes is not said to have been typed for another address", async () => {
    const held = await opened({ key: "removed" }, refused(2));
    expect(
      within(held.dialog).getByText(
        "Going back removes the saved key of the AI model: Studio cannot tell that it was typed for the provider and address of version 1. Type it again afterwards.",
      ),
    ).not.toBeNull();
    cleanup();
    const { dialog } = await opened({ key: "removed" }, refused(null));
    expect(
      within(dialog).getByText(
        "Going back removes the saved key of the AI model: it is not the one version 1 was saved with, or it was typed for another provider or address. Type it again afterwards.",
      ),
    ).not.toBeNull();
  });

  test("a problem does not lead to the cards, which are closed", async () => {
    const { dialog } = await opened({ problems: { [UPLOAD]: "Too much." } }, refused(null));
    expect(
      within(dialog).getByText(
        "Version 1 cannot be put in force as it is. Go back to another version, or decide otherwise about the stored settings.",
      ),
    ).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
  });
});
