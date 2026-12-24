/**
 * A card of Admin, Settings (src/components/admin/settings/SettingsCard.tsx) on the page that holds it: what each field
 * says of its setting, what a save, a refusal and a lock look like, and where the keyboard is afterwards. What is sent
 * and what each answer comes to is tests/hooks/use-admin-settings.test.ts.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { SettingRow, SettingsAnswer, SettingsSave } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  DOWNLOAD,
  limitRows,
  rateLimitRows,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
  settingRow,
  signInLimitRow,
  tokenLifetimeRow,
  storedValue,
  UPLOAD,
} from "../../../helpers/settings-answer";

/** The card over `answer`; every save is recorded and answered by `reply`. */
async function card(answer: SettingsAnswer, reply: MockFetchResponse = { json: answer }, group = "File limits") {
  const sent: SettingsSave[] = [];
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return { json: answer };
      sent.push((await request.json()) as SettingsSave);
      return reply;
    },
  });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const form = await view.findByRole("form", { name: group });
  const field = (label: string) => within(form).getByLabelText(label) as HTMLInputElement;
  const type = (label: string, text: string) => fireEvent.change(field(label), { target: { value: text } });
  const save = within(form).getByRole("button", { name: `Save ${group}` });
  const notice = form.querySelector<HTMLElement>('[aria-live="polite"]');
  if (notice === null) throw new Error("The card has no live region.");
  return { view, form, field, type, save, sent, notice };
}

/** What a screen reader reads after the name of the field. */
function described(field: HTMLElement): string[] {
  const ids = field.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? `(no element ${id})`);
}

const over = (settings: readonly SettingRow[], version = 3) =>
  settingsAnswer({ settings, record: settingsRecord({ version }) });

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("a field", () => {
  test("shows the default as its placeholder, and in words", async () => {
    const { field, form } = await card(over(limitRows()));
    expect(field("Largest upload").value).toBe("");
    expect(field("Largest upload").placeholder).toBe("2147483648");
    expect(described(field("Largest upload"))).toEqual([
      "What Largest upload does.",
      "Default: 2147483648 bytes, 2 GB",
    ]);
    expect(within(form).getAllByText("Default")).toHaveLength(2);
    expect(within(form).queryByRole("button", { name: /Use default/ })).toBeNull();
  });

  test("says what a number means while it is typed, and nothing of a text that is none", async () => {
    const { field, type } = await card(over(limitRows({ saved: { [UPLOAD]: "5" } })));
    expect(described(field("Largest upload"))[1]).toBe("5 bytes");
    const meaning = () => {
      const [, unsaved, next] = described(field("Largest upload"));
      expect(unsaved).toBe("Not saved yet.");
      return next;
    };
    expect(field("Largest upload").value).toBe("5");
    type("Largest upload", " 1048576 ");
    expect(meaning()).toBe("1048576 bytes, 1 MB");
    type("Largest upload", "0");
    expect(meaning()).toBe("0: uploads are off");
    type("Largest upload", "2 GB");
    expect(meaning()).toBe("Saved now: 5 bytes");
  });

  test("a number of tokens is counted in tokens", async () => {
    const control = { kind: "number", min: 1, max: null, zero: null, unit: "tokens" } as const;
    const { field, type } = await card(
      over([settingRow({ name: "WINDOW", group: "file-limits", label: "Window", default: "32768", control })]),
    );
    expect(described(field("Window"))).toEqual(["What Window does.", "Default: 32768 tokens"]);
    type("Window", "1");
    expect(described(field("Window"))).toContain("1 token");
  });

  test("a number of milliseconds is also said in minutes and seconds", async () => {
    const control = { kind: "number", min: 1, max: 179_999, zero: null, unit: "ms" } as const;
    const { field, type } = await card(
      over([settingRow({ name: "TIMEOUT", group: "file-limits", label: "Timeout", default: "90000", control })]),
    );
    expect(described(field("Timeout"))).toContain("Default: 90000 milliseconds, 1 minute 30 seconds");
    for (const [typed, words] of [
      ["1", "1 millisecond"],
      ["999", "999 milliseconds"],
      ["1500", "1500 milliseconds, 1.5 seconds"],
      ["61100", "61100 milliseconds, 1 minute 1.1 seconds"],
    ]) {
      type("Timeout", typed);
      expect(described(field("Timeout")), typed).toContain(words);
    }
  });

  test("a switch is chosen from its default, On and Off", async () => {
    const given = { name: "A_SWITCH", group: "policy", label: "Switch", default: "true" } as const;
    const row = settingRow({ ...given, control: { kind: "switch" }, source: "default", value: "true" });
    const off = { ...row, stored: storedValue({ value: "false", held: "false" }) };
    const { view, form, field, sent, notice } = await card(over([row]), { json: over([off], 4) }, "Policy");
    expect(field("Switch").textContent).toBe("Default: On");
    fireEvent.keyDown(field("Switch"), { key: "ArrowDown" });
    const options = await view.findAllByRole("option");
    expect(options.map(({ textContent }) => textContent)).toEqual(["Default: On", "On", "Off"]);
    fireEvent.click(options[2]!);
    await waitFor(() => expect(view.queryByRole("option")).toBeNull());
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: { A_SWITCH: "false" }, unset: [] }]);
    expect(field("Switch").textContent).toBe("Off");
  });

  test("beside a text that is not saved it says what is, such as the value another person saved", async () => {
    const { field, type } = await card(over(limitRows({ saved: { [UPLOAD]: "1048576" } })));
    expect(described(field("Largest upload"))).not.toContain("Saved now: 1048576 bytes, 1 MB");
    type("Largest upload", "5");
    expect(described(field("Largest upload"))).toContain("Saved now: 1048576 bytes, 1 MB");
    type("Largest download", "5");
    expect(described(field("Largest download")).join()).not.toContain("Saved now");
  });

  test("a stored value this version cannot use is not shown, with the reason", async () => {
    const problem = "Studio cannot use the stored value, and does not show it.";
    const stored = storedValue({ valueLeftOut: "its value cannot be used.", inForce: false });
    const rows = limitRows().map((row) => (row.name === UPLOAD ? { ...row, stored, problem } : row));
    const { field, save } = await card(over(rows));
    expect(field("Largest upload").value).toBe("");
    expect(described(field("Largest upload"))).toContain(problem);
    expect(save.getAttribute("aria-disabled")).toBe("true");
  });

  test("a stored value in another spelling is shown as a save stores it, and can be saved as it is shown", async () => {
    const problem = "The stored value of OBJECT_UPLOAD_MAX_BYTES cannot be used.";
    const rows = limitRows({ saved: { [UPLOAD]: "5" } }).map((row) =>
      row.stored === null ? row : { ...row, problem, stored: { ...row.stored, inForce: false } },
    );
    const { field, form, save, sent, notice } = await card(over(rows), {
      json: over(limitRows({ saved: { [UPLOAD]: "5" } }), 4),
    });
    expect(field("Largest upload").value).toBe("5");
    expect(described(field("Largest upload"))).toContain(problem);
    expect(save.getAttribute("aria-disabled")).toBe("false");
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: { [UPLOAD]: "5" }, unset: [] }]);
    expect(save.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("saving", () => {
  test("a save sends the typed text, says so, and leaves the keyboard on its button", async () => {
    const after = over(limitRows({ saved: { [UPLOAD]: "5" } }), 4);
    const { view, form, field, type, save, sent, notice } = await card(over(limitRows()), {
      json: after,
    });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.submit(form);
    expect(sent).toEqual([]);

    type("Largest upload", "5");
    expect(save.getAttribute("aria-disabled")).toBe("false");
    save.focus();
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: { [UPLOAD]: "5" }, unset: [] }]);
    expect(field("Largest upload").value).toBe("5");
    expect(within(form).getByText("Saved here")).not.toBeNull();
    expect(document.activeElement).toBe(save);
    expect(view.getByText(/^Version 4, saved by/)).not.toBeNull();
  });

  test("a refused value is marked on its field with the reason, and stays", async () => {
    const problem = "Type a whole number of bytes, or 0: uploads are off.";
    const error = "Nothing was saved: some values cannot be used.";
    const json = { error, reason: "settings-invalid", problems: { [UPLOAD]: problem } };
    const { field, form, type, save, notice } = await card(over(limitRows()), {
      status: 400,
      json,
    });
    type("Largest upload", "2 GiB");
    save.focus();
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe(error));
    expect(field("Largest upload").value).toBe("2 GiB");
    expect(field("Largest upload").getAttribute("aria-invalid")).toBe("true");
    expect(described(field("Largest upload"))).toContain(problem);
    // The field that was refused has the keyboard, so its reason is read out.
    expect(document.activeElement).toBe(field("Largest upload"));
    expect(field("Largest download").getAttribute("aria-invalid")).toBe("false");
  });

  test("the sentence about refused values goes with the last mark, and not before", async () => {
    const error = "Nothing was saved: some values cannot be used.";
    const problems = { [DOWNLOAD]: "Type a number.", [UPLOAD]: "Type a number." };
    const json = { error, reason: "settings-invalid", problems };
    const { form, type, notice } = await card(over(limitRows()), { status: 400, json });
    type("Largest download", "x");
    type("Largest upload", "y");
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe(error));
    type("Largest download", "7");
    expect(notice.textContent).toBe(error);
    type("Largest upload", "8");
    expect(notice.textContent).toBe("");
  });

  test("a refusal does not take the keyboard from where the person went meanwhile", async () => {
    const json = {
      error: "No.",
      reason: "settings-invalid",
      problems: { [UPLOAD]: "Type a number." },
    };
    const { field, form, type, save, notice } = await card(over(limitRows()), {
      status: 400,
      json,
    });
    type("Largest upload", "x");
    save.focus();
    fireEvent.submit(form);
    field("Largest download").focus();
    await waitFor(() => expect(notice.textContent).toBe("No."));
    expect(document.activeElement).toBe(field("Largest download"));
  });

  test("a save that finds the record not in force leads to the decision about it", async () => {
    const answers = [
      over(limitRows()),
      settingsAnswer({ record: settingsRecord({ state: "refused", reason: "changed" }) }),
    ];
    let posts = 0;
    mockGlobalFetch({
      [SETTINGS_PATH]: (request) => {
        if (request.method !== "POST") return { json: answers.shift() };
        posts += 1;
        return { status: 409, json: { error: "Decide first.", reason: "settings-record-refused" } };
      },
    });
    const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
    fireEvent.change(await view.findByLabelText("Largest upload"), { target: { value: "5" } });
    const save = view.getByRole("button", { name: "Save File limits" });
    save.focus();
    fireEvent.click(save);
    const heading = await view.findByRole("heading", {
      name: "The stored settings need your decision",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // The card is closed until then, also for Enter.
    fireEvent.submit(view.getByRole("form", { name: "File limits" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(posts).toBe(1);
  });

  test("the live region of a card is known before its first sentence", async () => {
    const { notice } = await card(over(limitRows()));
    expect(notice.textContent).toBe("");
    expect(notice.className).not.toMatch(/hidden/);
  });

  test("Use default empties the field, and the save clears the stored value", async () => {
    const { form, field, sent, notice } = await card(over(limitRows({ saved: { [UPLOAD]: "5" } })), {
      json: over(limitRows(), 4),
    });
    const button = within(form).getByRole("button", { name: "Use default for Largest upload" });
    button.focus();
    fireEvent.click(button);
    expect(field("Largest upload").value).toBe("");
    expect(document.activeElement).toBe(field("Largest upload"));
    expect(within(form).getByText("Not saved yet.")).not.toBeNull();
    expect(within(form).getByText("Saved now: 5 bytes")).not.toBeNull();
    expect(within(form).queryByRole("button", { name: /^Use default/ })).toBeNull();
    expect(sent).toEqual([]);
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [UPLOAD] }]);
    expect(field("Largest upload").value).toBe("");
  });

  test("Use default empties the field of a rate limit in the same way, and typing goes on from there", async () => {
    const { form, field, type, sent, notice } = await card(
      over(rateLimitRows({ saved: { RATE_LIMIT_AI_MAX: "7" } })),
      { json: over(rateLimitRows({ saved: { RATE_LIMIT_AI_MAX: "8" } }), 4) },
      "Rate limits",
    );
    fireEvent.click(within(form).getByRole("button", { name: "Use default for AI requests" }));
    expect(field("AI requests").value).toBe("");
    expect(sent).toEqual([]);
    type("AI requests", "8");
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: { RATE_LIMIT_AI_MAX: "8" }, unset: [] }]);
  });

  test("Use default clears also a stored value that is not shown", async () => {
    const stored = storedValue({ heldLeftOut: "its value cannot be used.", inForce: false });
    const rows = limitRows().map((row) => (row.name === UPLOAD ? { ...row, stored, problem: "Not usable." } : row));
    const { form, field, sent, notice } = await card(over(rows), { json: over(limitRows(), 4) });
    fireEvent.click(within(form).getByRole("button", { name: "Use default for Largest upload" }));
    expect(described(field("Largest upload"))).toContain("Not saved yet.");
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [UPLOAD] }]);
    expect(described(field("Largest upload"))).not.toContain("Not saved yet.");
  });

  describe("the keyboard after a refusal", () => {
    const rows = limitRows({ environment: { [DOWNLOAD]: "1" } });
    const refusal = (...names: string[]) => ({
      status: 400,
      json: {
        error: "Nothing was saved.",
        reason: "settings-invalid",
        problems: Object.fromEntries(names.map((name) => [name, "No."])),
      },
    });

    test("goes to the first refused field that can be used", async () => {
      const { form, field, type, save, notice } = await card(over(rows), refusal(DOWNLOAD, UPLOAD));
      type("Largest upload", "x");
      save.focus();
      fireEvent.submit(form);
      await waitFor(() => expect(notice.textContent).toBe("Nothing was saved."));
      expect(document.activeElement).toBe(field("Largest upload"));
    });

    test("goes to the notice where none can", async () => {
      const { form, type, save, notice } = await card(over(rows), refusal(DOWNLOAD));
      type("Largest upload", "x");
      save.focus();
      fireEvent.submit(form);
      await waitFor(() => expect(notice.textContent).toBe("Nothing was saved."));
      expect(document.activeElement).toBe(notice);
    });
  });

  test("an ended session offers to sign in beside the text, in a new tab", async () => {
    const json = { error: "Session expired. Sign in again.", code: "AUTH_REQUIRED" };
    const { form, field, type, notice } = await card(over(limitRows()), { status: 401, json });
    type("Largest upload", "5");
    fireEvent.submit(form);
    const link = await within(notice).findByRole("link", { name: "Sign in again in a new tab" });
    expect(link.getAttribute("href")).toBe("/login?next=%2Fadmin%2Fsettings");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(field("Largest upload").value).toBe("5");
  });

  test("a save with no known outcome offers to load the settings again", async () => {
    const silent = settingsAnswer({
      record: settingsRecord({ sentence: "The settings store did not answer." }),
    });
    const json = { error: "Nobody knows.", reason: "settings-store-unavailable" };
    const { form, field, type, notice } = await card(silent, { status: 503, json });
    type("Largest upload", "5");
    fireEvent.submit(form);
    const again = await within(notice).findByRole("button", { name: "Load again" });
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(document.activeElement).toBe(field("Largest upload")));
  });
});

describe("a field the environment locks", () => {
  const both = { environment: { [UPLOAD]: "9" }, saved: { [UPLOAD]: "5" } };

  test("shows the value in force and the variable, and cannot be typed in", async () => {
    const { form, field, type, sent, save } = await card(over(limitRows({ environment: { [UPLOAD]: "9" } })));
    expect(field("Largest upload").disabled).toBe(true);
    expect(field("Largest upload").value).toBe("9");
    expect(described(field("Largest upload"))).toContain("Set by OBJECT_UPLOAD_MAX_BYTES in the environment.");
    expect(within(form).queryByText(/Another value is saved here/)).toBeNull();
    // The other field of the card is saved alone.
    type("Largest download", "7");
    fireEvent.click(save);
    await waitFor(() => expect(sent).toEqual([{ baseVersion: 3, set: { [DOWNLOAD]: "7" }, unset: [] }]));
  });

  test("names a value Studio holds behind it, which can be removed", async () => {
    const after = over(limitRows({ environment: { [UPLOAD]: "9" } }), 4);
    const { form, sent, notice } = await card(over(limitRows(both)), { json: after });
    const sentence =
      "Another value is saved here. It is used once OBJECT_UPLOAD_MAX_BYTES is gone from the environment.";
    expect(within(form).getByText(sentence)).not.toBeNull();
    const button = within(form).getByRole("button", { name: /^Remove it/ });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(notice.textContent).toBe("Saved. Version 4 is in force."));
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [UPLOAD] }]);
    expect(within(form).queryByText(sentence)).toBeNull();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("File limits"));
  });

  test("keeps the keyboard on the card also when its button is pressed in the moment it appears", async () => {
    // Before React has run the effects of that drawing, which it does a little later.
    const pressed = new Promise<void>((resolve) => {
      const appears = new MutationObserver(() => {
        const button = document.querySelector<HTMLButtonElement>('button[aria-label^="Remove it"]');
        if (button === null) return;
        appears.disconnect();
        button.focus();
        button.click();
        resolve();
      });
      appears.observe(document.body, { childList: true, subtree: true });
    });
    const after = over(limitRows({ environment: { [UPLOAD]: "9" } }), 4);
    const { form, sent } = await card(over(limitRows(both)), { json: after });
    await pressed;
    await waitFor(() => expect(within(form).queryByRole("button", { name: /^Remove it/ })).toBeNull());
    expect(sent).toHaveLength(1);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("File limits"));
  });

  test("keeps what was typed before the lock was known, until it is dropped", async () => {
    const { form, type, save, notice, sent } = await card(over(limitRows()), {
      status: 409,
      json: {
        error: "Nothing was saved: it is set in the environment.",
        reason: "settings-locked",
        names: [UPLOAD],
      },
    });
    type("Largest upload", "5");
    const locked = over(limitRows({ environment: { [UPLOAD]: "9" } }));
    const refuse = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST" ? refuse(input, init) : Response.json(locked)) as typeof fetch;
    fireEvent.submit(form);
    await waitFor(() => expect(notice.textContent).toContain("Your text is still here."));
    expect(within(form).getByText('You typed "5". It was not saved.')).not.toBeNull();
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(sent).toHaveLength(1);
    fireEvent.click(within(form).getByRole("button", { name: "Remove it: what you typed for Largest upload" }));
    expect(within(form).queryByText(/You typed/)).toBeNull();
  });

  test("says why a value is not shown", async () => {
    const rows = limitRows({ environment: { [UPLOAD]: "9" } }).map((row) => ({
      ...row,
      value: null,
    }));
    const { field } = await card(over(rows));
    expect(described(field("Largest upload"))).toContain("Not shown, because it may hold a password or a key.");
  });
});

describe("a limit and its window", () => {
  const limits = (rows: readonly SettingRow[], reply?: MockFetchResponse) => card(over(rows), reply, "Rate limits");

  /** The child of the card that holds the field with each label. */
  function linesOf({ form, field }: Awaited<ReturnType<typeof card>>, labels: readonly string[]) {
    return labels.map((label) => [...form.children].findIndex((line) => line.contains(field(label))));
  }

  test("stand on one line, and each file limit on a line of its own", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const [limit, window] = linesOf(await limits(rateLimitRows()), ["AI requests", "Window of AI requests"]);
      expect(limit).toBeGreaterThan(0);
      expect(window).toBe(limit);
      cleanup();
      const [download, upload] = linesOf(await card(over(limitRows())), ["Largest download", "Largest upload"]);
      expect(upload).toBe(download + 1);
      // React says here that two lines of a card have the same key.
      expect(errors.mock.calls).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  test("say once in their card how to let a refused person in before the window ends", async () => {
    const sentence =
      "A window that is already running keeps its end, also when you shorten it. To let a refused person in now, raise the limit above what they have used, or save 0 until the window has ended.";
    const { view, form } = await limits(rateLimitRows());
    expect(view.getAllByText(/already running/).map((element) => element.textContent)).toEqual([sentence]);
    expect(form.textContent).toContain(sentence);
    cleanup();
    expect((await card(over(limitRows()))).view.queryByText(/already running/)).toBeNull();
  });

  test("say what their numbers mean, in requests and in time", async () => {
    const { field, type } = await limits(rateLimitRows());
    const meaning = (label: string) => described(field(label)).filter((line) => line !== "Not saved yet.")[1];
    expect(meaning("AI requests")).toBe("Default: 20 requests");
    expect(meaning("Window of AI requests")).toBe("Default: 60 seconds, 1 minute");
    for (const [typed, words] of [
      ["1", "1 request"],
      ["1048576", "1048576 requests"],
      ["0", "0: no limit"],
    ]) {
      type("AI requests", typed);
      expect(meaning("AI requests")).toBe(words);
    }
    for (const [typed, words] of [
      ["1", "1 second"],
      ["59", "59 seconds"],
      ["300", "300 seconds, 5 minutes"],
      ["3661", "3661 seconds, 1 hour 1 minute 1 second"],
      ["86400", "86400 seconds, 24 hours"],
      ["0", "Default: 60 seconds, 1 minute"],
      ["9".repeat(30), "Default: 60 seconds, 1 minute"],
    ]) {
      type("Window of AI requests", typed);
      expect(meaning("Window of AI requests")).toBe(words);
    }
  });

  test("failed sign-ins are counted in attempts", async () => {
    const { field, type } = await limits([signInLimitRow()]);
    expect(described(field("Failed sign-ins"))[1]).toBe("Default: 5 attempts");
    type("Failed sign-ins", "1");
    expect(described(field("Failed sign-ins"))).toContain("1 attempt");
  });

  test("the lifetime of a token is counted in days", async () => {
    const { field, type } = await card(over([tokenLifetimeRow()]), undefined, "MCP");
    expect(described(field("Token lifetime"))[1]).toBe("Default: 30 days");
    type("Token lifetime", "1");
    expect(described(field("Token lifetime"))).toContain("1 day");
  });

  test("a number of the environment that is not in use is not put in words", async () => {
    const problem = "Studio uses 86400 instead of this value.";
    const [limit, window] = rateLimitRows({ environment: { RATE_LIMIT_AI_WINDOW_SEC: "1000000" } });
    const { field } = await limits([limit, { ...window, problem }]);
    expect(field("Window of AI requests").value).toBe("1000000");
    expect(described(field("Window of AI requests"))).toEqual([
      "What Window of AI requests does.",
      "Default: 60 seconds, 1 minute",
      problem,
      "Set by RATE_LIMIT_AI_WINDOW_SEC in the environment.",
    ]);
  });

  test("a switch another variable holds off names it once, in the words of the server", async () => {
    const holding = "KUBERNETES_ACCESS_REVIEW";
    const problem = `${holding} is on, says the server.`;
    const held = settingRow({
      name: "LIBREDB_MCP_ENABLED",
      group: "mcp",
      label: "MCP server",
      control: { kind: "switch" },
      default: "false",
      lockedBy: holding,
      stored: storedValue({ value: "true", held: "true", inForce: false, usedOnce: `${holding} is off` }),
      problem,
    });
    const { form } = await card(settingsAnswer({ settings: [held] }), undefined, "MCP");
    expect(
      within(form)
        .getAllByText(new RegExp(`${holding} is on`))
        .map((line) => line.textContent),
    ).toEqual([problem]);
    expect(form.textContent).not.toContain("in the environment.");
    expect(within(form).getByText(`Another value is saved here. It is used once ${holding} is off.`)).not.toBeNull();
  });

  test("the card of MCP says what MCP needs and what ends its tokens", async () => {
    const { form } = await card(settingsAnswer({ settings: [tokenLifetimeRow()] }), undefined, "MCP");
    expect(form.textContent).toContain(
      "MCP runs once it is on and has an address and a label. Changing the address or the label ends every MCP token made before.",
    );
  });

  test("a variable locks its own field, and the other one is saved alone", async () => {
    const { field, type, save, sent } = await limits(rateLimitRows({ environment: { RATE_LIMIT_AI_MAX: "50" } }));
    expect(field("AI requests").disabled).toBe(true);
    expect(described(field("AI requests"))).toContain("Set by RATE_LIMIT_AI_MAX in the environment.");
    expect(field("Window of AI requests").disabled).toBe(false);
    type("Window of AI requests", "120");
    fireEvent.click(save);
    await waitFor(() =>
      expect(sent).toEqual([{ baseVersion: 3, set: { RATE_LIMIT_AI_WINDOW_SEC: "120" }, unset: [] }]),
    );
  });
});
