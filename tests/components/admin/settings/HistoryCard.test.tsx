/**
 * The versions of the stored settings on Admin, Settings (src/components/admin/settings/HistoryCard.tsx): who changed
 * what and when, which version is in force, and which of them can be gone back to.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { HistoryLine, SettingsAnswer } from "@/lib/settings/answer";
import { mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  DOWNLOAD,
  historyLine,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
  strangeLine,
  UPLOAD,
} from "../../../helpers/settings-answer";

async function page(answer: Partial<SettingsAnswer>, next?: SettingsAnswer) {
  let current = settingsAnswer(answer);
  let reads = 0;
  mockGlobalFetch({
    [SETTINGS_PATH]: () => {
      const json = current;
      reads++;
      current = next ?? current;
      return { json };
    },
  });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  await view.findByRole("searchbox");
  return { view, reads: () => reads };
}

async function card(answer: Partial<SettingsAnswer>, next?: SettingsAnswer) {
  const { view, reads } = await page(answer, next);
  return { view, reads, region: view.getByRole("region", { name: "History" }) };
}

const lines = (region: HTMLElement) => within(region).getAllByRole("listitem");

/** What the line of a single version says, without its time, which the reader's locale writes. */
async function said(line: HistoryLine): Promise<string> {
  const { region } = await card({ history: [line] });
  const item = lines(region)[0];
  item.querySelector("time")?.remove();
  return item.textContent ?? "";
}

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("a version", () => {
  test("says who saved it, when, and what changed by label and name", async () => {
    const { region } = await card({ history: [historyLine({ version: 2, changed: [UPLOAD, "A_NEW_NAME"] })] });
    const item = lines(region)[0];
    expect(within(item).getByText("Version 2")).not.toBeNull();
    expect(within(item).getByText(/^Saved by/).textContent).toContain("Saved by ada@example.com on ");
    const time = item.querySelector("time");
    expect(time?.getAttribute("title")).toBe("2026-12-24T11:02:41.518Z");
    expect(time?.textContent).toBe(new Date("2026-12-24T11:02:41.518Z").toLocaleString());
    expect(within(item).getByText("Largest upload")).not.toBeNull();
    expect(within(item).getByText(UPLOAD)).not.toBeNull();
    // This Studio has no label for a name it does not know.
    expect(within(item).getByText("A_NEW_NAME")).not.toBeNull();
  });

  for (const [title, line, start] of [
    ["going back", { action: "revert", wentBackTo: 1 }, "Went back to version 1 by ada@example.com"],
    ["going back, without the number", { action: "revert" }, "Went back to an earlier version by ada@example.com"],
    ["a copy", { action: "copy" }, "Copied from the environment by ada@example.com"],
    ["a decision", { action: "start-over" }, "Put in force after a change outside Studio by ada@example.com"],
    ["discarding", { action: "discard" }, "Discarded by ada@example.com"],
    ["an action of a newer Studio", { action: "import" }, "Saved by ada@example.com"],
    ["a name every object has", { action: "toString" }, "Saved by ada@example.com"],
  ] as const) {
    test(`says what was done: ${title}`, async () => {
      expect(await said(historyLine({ version: 2, ...line }))).toContain(start);
    });
  }

  test("that changed no value says so", async () => {
    expect(await said(historyLine({ version: 2, changed: [] }))).toContain("No value changed.");
  });

  test("with many names shows three and how many more, and all of them on demand without a request", async () => {
    const changed = [DOWNLOAD, UPLOAD, "THIRD", "FOURTH", "FIFTH"];
    const { region, reads } = await card({ history: [historyLine({ version: 2, changed })] });
    expect(within(region).queryByText("FOURTH")).toBeNull();
    const more = within(region).getByRole("button", { name: "Show 2 more settings of version 2" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.focus();
    fireEvent.click(more);
    for (const name of changed) expect(within(region).getByText(name)).not.toBeNull();
    const fewer = within(region).getByRole("button", { name: "Show fewer settings of version 2" });
    expect(document.activeElement).toBe(fewer);
    fireEvent.click(fewer);
    expect(within(region).queryByText("FOURTH")).toBeNull();
    expect(reads()).toBe(1);
  });

  test("that was changed outside Studio or saved by a newer one says only that, and is no error", async () => {
    const { region } = await card({ history: [strangeLine(9, "newer"), strangeLine(8, "changed")] });
    const [newer, changed] = lines(region);
    expect(newer.textContent).toBe("Version 9 was saved by a newer Studio that this version cannot read.");
    expect(changed.textContent).toBe(
      "Version 8 was changed outside Studio, or Studio's encryption key changed since it was saved. Studio cannot say who saved it.",
    );
    expect(within(region).queryByRole("button")).toBeNull();
    expect(within(region).queryByRole("alert")).toBeNull();
    expect(region.querySelector(".text-danger, .text-warning")).toBeNull();
  });
});

describe("the list", () => {
  const THREE = [3, 2, 1].map((version) => historyLine({ version }));
  const badges = (region: HTMLElement) =>
    lines(region).flatMap((item) => (within(item).queryByText("In force") === null ? [] : [item.textContent]));
  const offered = (region: HTMLElement) =>
    within(region)
      .queryAllByRole("button", { name: /^Go back to version/ })
      .map((button) => button.getAttribute("aria-label"));

  test("is the last card, and names the version in force, which has no way back to it", async () => {
    const { view, region } = await card({ history: THREE });
    expect(view.getAllByRole("heading", { level: 3 }).at(-1)?.textContent).toBe("History");
    expect(badges(region)).toHaveLength(1);
    expect(lines(region)[0].textContent).toContain("In force");
    expect(offered(region)).toEqual(["Go back to version 2", "Go back to version 1"]);
  });

  test("the sentence about the version in force leads to it", async () => {
    const { view, region } = await card({ history: THREE });
    const link = view.getByRole("link", { name: "History" });
    const heading = within(region).getByRole("heading", { name: "History" });
    expect(document.getElementById(link.getAttribute("href")?.slice(1) ?? "")).toBe(heading);
    heading.scrollIntoView = () => {};
    // It moves the keyboard itself, and the browser makes no history entry the router does not know.
    expect(fireEvent.click(link)).toBe(false);
    expect(document.activeElement).toBe(heading);
  });

  test("over a record that is not in force the one held here is, and the ways back work while the cards are closed", async () => {
    const record = settingsRecord({
      state: "refused",
      reason: "changed",
      version: 3,
      heldVersion: 2,
      sentence: "Changed.",
    });
    const { view, region } = await card({ record, history: [strangeLine(3, "changed"), ...THREE.slice(1)] });
    expect(lines(region)[1].textContent).toContain("In force");
    expect(badges(region)).toHaveLength(1);
    expect(offered(region)).toEqual(["Go back to version 1"]);
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).disabled).toBe(true);
    const button = within(region).getByRole("button", { name: "Go back to version 1" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  test("an older record put under the number of the one held here is not the one in force", async () => {
    const record = settingsRecord({
      state: "refused",
      reason: "older",
      version: 3,
      heldVersion: 3,
      sentence: "Older.",
    });
    const { region } = await card({ record, history: THREE });
    expect(badges(region)).toEqual([]);
    expect(offered(region)).toHaveLength(3);
  });

  test("says that it is cut only where it is, that no version holds a key, and where refused attempts are", async () => {
    const twenty = Array.from({ length: 20 }, (_, index) => historyLine({ version: 20 - index }));
    const long = await card({ history: twenty, record: settingsRecord({ version: 20 }) });
    expect(long.region.textContent).toContain("These are the newest 20 versions.");
    expect(long.region.textContent).toContain("A version never holds a key.");
    expect(within(long.region).getByRole("link", { name: "Audit" }).getAttribute("href")).toBe("/admin/audit");
    cleanup();
    const short = await card({ history: THREE });
    expect(short.region.textContent).not.toContain("newest 20");
  });

  test("of an empty store says that nothing was saved", async () => {
    const { region } = await card({ record: settingsRecord({ state: "empty", version: 0, at: null, by: null }) });
    expect(within(region).getByText("Nothing was saved here yet.")).not.toBeNull();
    expect(within(region).queryByRole("list")).toBeNull();
  });

  test("that could not be read says so, is not called empty, and is read again", async () => {
    const { region } = await card({ history: null }, settingsAnswer({ history: THREE }));
    expect(
      within(region).getByText("The history could not be read this time, so it is not shown here."),
    ).not.toBeNull();
    expect(within(region).queryByText(/Nothing was saved/)).toBeNull();
    const again = within(region).getByRole("button", { name: "Load again" });
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(lines(region)).toHaveLength(3));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("History"));
  });

  test("that is read again over a record that is not in force keeps the keyboard in the card", async () => {
    const record = settingsRecord({ state: "refused", reason: "changed", heldVersion: 2, sentence: "Changed." });
    const { region } = await card({ record, history: null }, settingsAnswer({ record, history: THREE }));
    const again = within(region).getByRole("button", { name: "Load again" });
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(lines(region)).toHaveLength(3));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("History"));
  });

  test("opens no preview while a request of the page runs, and says so on its buttons", async () => {
    let answer = (_answer: { json: SettingsAnswer }) => {};
    const { view, region } = await card({ history: THREE });
    mockGlobalFetch({ [SETTINGS_PATH]: () => new Promise((resolve) => (answer = resolve)) });
    fireEvent.change(view.getByLabelText("Largest upload"), { target: { value: "9" } });
    fireEvent.submit(view.getByRole("form", { name: "File limits" }));
    const button = within(region).getByRole("button", { name: "Go back to version 1" });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(button);
    expect(view.queryByRole("alertdialog")).toBeNull();
    await act(async () => answer({ json: settingsAnswer({ history: THREE }) }));
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("false"));
  });

  test("has the place of the sentence about going back before there is one, for a screen reader", async () => {
    const { region } = await card({ history: THREE });
    const place = region.querySelector("p[aria-live=polite]");
    expect(place?.textContent).toBe("");
  });

  test("is not there where nothing can be saved", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Read-only here." } as const;
    const { view } = await page({ readOnly, record: settingsRecord({ state: "none", version: 0, heldVersion: null }) });
    expect(view.queryByRole("region", { name: "History" })).toBeNull();
    expect(view.queryByRole("link", { name: "History" })).toBeNull();
  });
});
