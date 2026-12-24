/**
 * Going back to an earlier version on Admin, Settings (src/components/admin/settings/RevertDialog.tsx,
 * src/hooks/use-going-back.ts): the preview says what would change, one click sends one request for exactly that, and
 * whatever keeps it from being carried out leaves the preview open.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { appFetch, onSessionEnded, reportSessionEnded } from "@/lib/config/base-path";
import type { RevertPreview, SettingsAnswer, SettingsRevert } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  DOWNLOAD,
  historyLine,
  limitRows,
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

async function shownAgain() {
  await act(async () => {
    document.dispatchEvent(new window.Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 20));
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
    expect(within(dialog).getByText(/^Version 1 was saved by ada@example.com on /)).not.toBeNull();
  });

  test("shows each value now and in the version, a missing one as the default", async () => {
    const { dialog } = await opened({
      changes: [
        revertChange({ name: DOWNLOAD, label: "Largest download", now: "1048576", then: null }),
        revertChange({ name: "LLM_MODEL", label: "Model", now: null, then: "model-a", lockedBy: "LLM_MODEL" }),
      ],
    });
    const [download, model] = within(dialog).getAllByRole("listitem");
    expect(download.textContent).toBe(
      `Largest download${DOWNLOAD}Now1048576 bytes, 1 MBVersion 1Default: 2147483648 bytes, 2 GB`,
    );
    expect(model.textContent).toBe(
      "ModelLLM_MODELNowDefaultVersion 1model-aStays out of force while LLM_MODEL is in the environment of the server.",
    );
  });

  test("shows a switch as its field does", async () => {
    const agent = { name: "AGENT_SAMPLE", group: "agent", label: "Sample", control: { kind: "switch" } } as const;
    const { dialog } = await opened(
      { changes: [revertChange({ name: "AGENT_SAMPLE", label: "Sample", now: "false", then: null })] },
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
      "API addressLLM_API_URLIts value is not shown, because it may hold a password or a key.",
      "A_NEW_NAMEThis Studio does not know the setting, so its value is not shown.",
    ]);
  });

  test("shows only the version's values where nobody can read what is stored now", async () => {
    const { dialog } = await opened({
      nowKnown: false,
      changes: [revertChange({ name: UPLOAD, label: "Largest upload", then: "5" })],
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
    const changes = [revertChange({ name: "LLM_PROVIDER", label: "Model provider", then: "one" })];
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

  test("says that unsaved texts stay, only where there are any", async () => {
    const none = await opened();
    expect(none.dialog.textContent).not.toMatch(/you typed/);
    fireEvent.click(within(none.dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.change(none.view.getByLabelText("Largest upload"), { target: { value: "9" } });
    fireEvent.click(opener(none.view));
    expect(await none.view.findByText(/^What you typed and did not save stays on the cards/)).not.toBeNull();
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
    const { view, dialog } = await opened({ key: "stays" });
    fireEvent.click(confirm(dialog));
    await isGone(view);
    expect(sent).toEqual([{ baseVersion: 3, version: 1, at: "2026-12-24T09:00:00.000Z", key: "stays" }]);
    const card = view.getByRole("region", { name: "History" });
    expect(within(card).getByText(DONE)).not.toBeNull();
    expect(view.getAllByText(DONE)).toHaveLength(1);
    expect(within(card).getAllByRole("listitem")[0].textContent).toContain("Went back to version 1 by ada@example.com");
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).value).toBe("5");
    await waitFor(() => expect(document.activeElement).toBe(opener(view)));
  });

  test("gives the keyboard to the heading where the button is no longer there", async () => {
    posts = [{ json: { ...BACK, history: BACK.history?.slice(0, 3) } }];
    const { view, dialog } = await opened();
    fireEvent.click(confirm(dialog));
    await isGone(view);
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("heading", { name: "History" })));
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
    const now = revertChange({ name: UPLOAD, label: "Largest upload", now: "99", then: "5" });
    previews = [{ json: revertPreview({ base: 4, changes: [now] }) }];
    fireEvent.click(confirm(dialog));
    const sentence = "Version 4 was saved by bob@example.com meanwhile. Check the changes again.";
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
      await within(dialog).findByText("The stored settings changed meanwhile. Check the changes again."),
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

  test("a store that does not answer keeps the preview, and says when it answers again", async () => {
    const error = "Nothing was saved: the settings store did not answer.";
    const { view, dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", error, { nothingSaved: true }), { json: BACK }];
    settings = [new Error("offline")];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(error)).not.toBeNull();
    posts.unshift(refusal(503, "settings-store-unavailable", error, { nothingSaved: true }));
    settings = [{ json: NOW }];
    fireEvent.click(confirm(dialog));
    expect(
      await within(dialog).findByText(
        "Nothing was saved, and the settings store answers again. Check the changes and try again.",
      ),
    ).not.toBeNull();
    fireEvent.click(confirm(dialog));
    await isGone(view);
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
    settings = [new Error("offline")];
    fireEvent.click(confirm(not.dialog));
    expect(await within(not.dialog).findByText(/ So it is not known whether Studio went back\.$/)).not.toBeNull();
    expect(hasConfirm(not.dialog)).toBe(true);
  });

  test("a version that is saved and not read back yet is not called unknown, and can be looked at again", async () => {
    const error = "Version 4 is saved, but Studio could not read it back. Load the settings again.";
    const { dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", error, { version: 4 })];
    settings = [new Error("offline")];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(error)).not.toBeNull();
    settings = [{ json: BACK }];
    previews = [{ json: revertPreview({ base: 4, changes: [] }) }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Load again" }));
    expect(await within(dialog).findByText("This version holds what is stored now.")).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(false);
  });

  test("while the preview is read again a click on the old one sends nothing", async () => {
    const { dialog } = await opened();
    posts = [refusal(503, "settings-store-unavailable", "It did not answer.", { nothingSaved: true })];
    settings = [new Error("offline")];
    fireEvent.click(confirm(dialog));
    const again = await within(dialog).findByRole("button", { name: "Load again" });
    let answer = (_reply: MockFetchResponse) => {};
    settings = [{ json: NOW }];
    previews = [new Promise((resolve) => (answer = resolve))];
    fireEvent.click(again);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    fireEvent.click(confirm(dialog));
    await act(async () => answer({ json: revertPreview() }));
    await waitFor(() => expect(confirm(dialog).getAttribute("aria-disabled")).toBe("false"));
    expect(sent).toHaveLength(1);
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
    expect(await within(dialog).findByText(/^Version 4 was saved by bob@example.com meanwhile/)).not.toBeNull();
    expect(view.queryByText(DONE)).toBeNull();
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
  const isClosed = (dialog: HTMLElement) => (confirm(dialog) as HTMLButtonElement).disabled;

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

  test("a page that grew old shows it once Studio refuses", async () => {
    const error = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
    const { dialog } = await opened();
    posts = [refusal(403, "settings-sign-in-again", error)];
    fireEvent.click(confirm(dialog));
    expect(await within(dialog).findByText(error)).not.toBeNull();
    expect(within(dialog).getByText(NEEDED)).not.toBeNull();
    expect(isClosed(dialog)).toBe(true);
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

  test("a version without values says what applies then", async () => {
    const { dialog } = await opened({ changes: [], nowKnown: false }, refused(null));
    expect(
      within(dialog).getByText("Version 1 holds no values: only the environment and the defaults apply then."),
    ).not.toBeNull();
    expect(hasConfirm(dialog)).toBe(true);
  });

  test("a key that goes is not said to have been typed for another address", async () => {
    const { dialog } = await opened({ key: "removed" }, refused(null));
    expect(
      within(dialog).getByText(
        "Going back removes the saved key of the AI model: Studio cannot tell that it was typed for the provider and address of version 1. Type it again afterwards.",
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
