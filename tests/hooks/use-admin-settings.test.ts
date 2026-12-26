/**
 * What Admin, Settings sends and what it makes of each answer (src/hooks/use-admin-settings.ts): only what changed is
 * sent, one request at a time, and whatever the answer is, what was typed goes only once the server holds it.
 */
import "../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { type SettingsNotice, useAdminSettings } from "@/hooks/use-admin-settings";
import { ACCOUNT_STORE_UNAVAILABLE_BODY } from "@/lib/api/account-store-error";
import { onSessionEnded } from "@/lib/config/base-path";
import type { SettingsAnswer, SettingsSave } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import {
  DOWNLOAD,
  limitRows,
  type Model,
  modelRows,
  SETTINGS_PATH,
  settingRow,
  settingsAnswer,
  settingsRecord,
  UPLOAD,
} from "../helpers/settings-answer";

type Reply = MockFetchResponse | Error | (() => Promise<MockFetchResponse>);

const ok = (answer: SettingsAnswer): MockFetchResponse => ({ json: answer });
const refusal = (status: number, reason: string, error: string, more: object = {}): MockFetchResponse => ({
  status,
  json: { error, reason, ...more },
});
const ENDED = { status: 401, json: { error: "Authentication required", code: "AUTH_REQUIRED" } };
const HTML = { status: 504, text: "<html>Gateway Timeout</html>" };

const EMPTY = settingsAnswer();
const saved = (version: number, text: string, by = "admin@example.com") =>
  settingsAnswer({ record: settingsRecord({ version, by }), settings: limitRows({ saved: { [UPLOAD]: text } }) });
/** The store holds "05" for uploads, which is shown as "5" and is not in force. */
const respelled = settingsAnswer({
  settings: limitRows({ saved: { [UPLOAD]: "5" } }).map((row) =>
    row.stored === null ? row : { ...row, stored: { ...row.stored, inForce: false } },
  ),
});
const fromMemory = settingsAnswer({ record: settingsRecord({ sentence: "The settings store did not answer." }) });

const TYPED = { baseVersion: 3, set: { [UPLOAD]: "5" }, unset: [] };

let gets: Reply[];
let posts: Reply[];
let sent: SettingsSave[];

/** Answers the next request of each kind with the next reply given for it; the last GET reply is repeated. */
function serve() {
  const take = async (replies: Reply[]): Promise<MockFetchResponse> => {
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    if (reply === undefined) throw new Error("The test gave no answer for this request.");
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply() : reply;
  };
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return take(gets);
      sent.push((await request.json()) as SettingsSave);
      return take(posts);
    },
  });
}

async function page(...answers: Reply[]) {
  gets = answers;
  const { result, unmount } = renderHook(() => useAdminSettings(), { wrapper: SettingsDraftsProvider });
  await waitFor(() => expect(result.current.view.kind).toBe("ready"));
  return { result, unmount };
}

/** The page over nothing saved, "5" typed for uploads and saved: `posts[0]` answers it, `after` the read that follows. */
async function saveFive(post: Reply, after: Reply) {
  posts = [post];
  const { result, unmount } = await page(ok(EMPTY), after);
  act(() => result.current.setDraft(UPLOAD, "5"));
  await act(() => result.current.save([UPLOAD]));
  return { result, unmount };
}

beforeEach(() => {
  gets = [];
  posts = [];
  sent = [];
  serve();
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("what is sent", () => {
  test("the shown text of a stored one in another spelling is sent, typed again or not, until it is stored", async () => {
    posts = [ok(respelled), ok(respelled), ok(saved(4, "5"))];
    const { result } = await page(ok(respelled));
    await act(() => result.current.save([DOWNLOAD, UPLOAD]));
    for (const typed of ["56", "5"]) act(() => result.current.setDraft(UPLOAD, typed));
    await act(() => result.current.save([UPLOAD]));
    act(() => result.current.setDraft(DOWNLOAD, "9"));
    await act(() => result.current.save([DOWNLOAD]));
    expect(sent).toEqual([TYPED, TYPED, { ...TYPED, set: { [DOWNLOAD]: "9" } }]);
    await act(() => result.current.save([UPLOAD]));
    expect(sent).toHaveLength(3);
  });

  test("behind a variable a stored text in any spelling is not sent", async () => {
    const [download, upload] = limitRows({ saved: { [UPLOAD]: "5" }, environment: { [UPLOAD]: "7" } });
    const { result } = await page(ok(settingsAnswer({ settings: [download, upload] })));
    await act(() => result.current.save([UPLOAD]));
    expect(sent).toEqual([]);
  });

  test("saving sends only what changed, over the version the page shows", async () => {
    const { result } = await saveFive(ok(saved(4, "5")), ok(EMPTY));
    expect(sent).toEqual([TYPED]);
    expect(result.current.drafts).toEqual({});
    expect(result.current.notice).toEqual({
      kind: "saved",
      sentence: "Saved. Version 4 is in force.",
      next: null,
      names: [UPLOAD],
      before: EMPTY,
    });

    act(() => result.current.setDraft(UPLOAD, "6"));
    expect(result.current.notice).toBeNull();
    await act(() => result.current.save([DOWNLOAD, UPLOAD]));
    expect(sent[1]).toEqual({ baseVersion: 4, set: { [UPLOAD]: "6" }, unset: [] });
  });

  test("a text that is the saved one again is no change, and saving no change sends nothing", async () => {
    const { result } = await page(ok(saved(3, "5")));
    act(() => result.current.setDraft(UPLOAD, "56"));
    expect(result.current.drafts).toEqual({ [UPLOAD]: "56" });
    act(() => result.current.setDraft(UPLOAD, "5"));
    expect(result.current.drafts).toEqual({});
    act(() => result.current.setDraft(UPLOAD, "7"));
    act(() => result.current.setDraft(UPLOAD, null));
    expect(result.current.drafts).toEqual({});
    await act(() => result.current.save([UPLOAD]));
    expect(sent).toEqual([]);
  });

  test("two clicks send one request, and what is typed while it runs stays", async () => {
    let answer: (response: MockFetchResponse) => void = () => {};
    posts = [() => new Promise((resolve) => (answer = resolve))];
    const { result } = await page(ok(EMPTY));
    act(() => result.current.setDraft(UPLOAD, "5"));
    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.save([UPLOAD]);
      void result.current.save([UPLOAD]);
    });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(result.current.saving).toBe(true);
    act(() => result.current.setDraft(UPLOAD, "56"));
    await act(async () => {
      answer(ok(saved(4, "5")));
      await first;
    });
    expect(sent).toHaveLength(1);
    expect(result.current.saving).toBe(false);
    expect(result.current.drafts).toEqual({ [UPLOAD]: "56" });
  });

  test("a text put back to the saved one while a save runs stays until the answer decides", async () => {
    for (const [reply, left] of [
      [ok(saved(4, "2000")), { [UPLOAD]: "1001" }],
      [refusal(429, "x", "Too many requests."), {}],
    ] as const) {
      let answer: (response: MockFetchResponse) => void = () => {};
      posts = [() => new Promise((resolve) => (answer = resolve))];
      const { result, unmount } = await page(ok(saved(3, "1001")));
      act(() => result.current.setDraft(UPLOAD, "2000"));
      let save: Promise<void> = Promise.resolve();
      const before = sent.length;
      act(() => void (save = result.current.save([UPLOAD])));
      await waitFor(() => expect(sent).toHaveLength(before + 1));
      act(() => result.current.setDraft(UPLOAD, "1001"));
      expect(result.current.drafts).toEqual({ [UPLOAD]: "1001" });
      await act(async () => {
        answer(reply);
        await save;
      });
      expect(result.current.drafts).toEqual(left);
      unmount();
    }
  });

  test("after a confirmed save the text that was sent goes, in whatever form the server keeps it", async () => {
    const { result } = await saveFive(ok(saved(4, "five")), ok(EMPTY));
    expect(result.current.drafts).toEqual({});
  });

  test("clearing names the setting and drops what was typed for it", async () => {
    posts = [ok(settingsAnswer({ record: settingsRecord({ version: 4 }) }))];
    const { result } = await page(ok(saved(3, "5")));
    act(() => result.current.setDraft(UPLOAD, "7"));
    await act(() => result.current.clear(UPLOAD));
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [UPLOAD] }]);
    expect(result.current.drafts).toEqual({});
  });

  test("starting over sends the whole set, and is said to concern no single setting", async () => {
    posts = [ok(saved(4, "5"))];
    const { result } = await page(ok(EMPTY));
    await act(() => result.current.startOver({ [UPLOAD]: "5" }));
    expect(sent).toEqual([{ baseVersion: 3, set: { [UPLOAD]: "5" }, startOver: true }]);
    expect(result.current.notice).toMatchObject({ kind: "saved", names: [] });
  });
});

describe("a refusal keeps what was typed", () => {
  test("a value that cannot be used is named on its setting until it is typed again", async () => {
    const problems = { [UPLOAD]: "Type a whole number of bytes, or 0: uploads are off." };
    const error = "Nothing was saved: some values cannot be used.";
    const { result } = await saveFive(refusal(400, "settings-invalid", error, { problems }), ok(EMPTY));
    expect(result.current.problems).toEqual(problems);
    expect(result.current.notice).toEqual({
      kind: "failed",
      sentence: error,
      next: null,
      names: [UPLOAD],
      isAboutMarks: true,
    });
    expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
    act(() => result.current.setDraft(UPLOAD, "50"));
    expect(result.current.problems).toEqual({});
    expect(result.current.notice).toBeNull();
  });

  test("a problem of a setting without a field in the card is named in the notice", async () => {
    const problems = { [UPLOAD]: "Type a number.", LLM_MODEL: "Choose a model.", LATER: "This page does not edit it." };
    const rows = [...limitRows(), settingRow({ name: "LLM_MODEL", group: "ai", label: "Model" })];
    posts = [refusal(400, "settings-invalid", "Nothing was saved.", { problems })];
    const { result } = await page(ok(settingsAnswer({ settings: rows })));
    act(() => result.current.setDraft(UPLOAD, "5"));
    await act(() => result.current.save([UPLOAD]));
    expect(result.current.notice?.sentence).toBe(
      "Nothing was saved. Model: Choose a model. LATER: This page does not edit it.",
    );
  });

  test("over a decision, a problem is named where the panel has no row for it", async () => {
    const problems = { [UPLOAD]: "Type a number.", [DOWNLOAD]: "Type another." };
    posts = [refusal(400, "settings-invalid", "Nothing was saved.", { problems })];
    const { result } = await page(ok(saved(3, "5")));
    await act(() => result.current.startOver({ [UPLOAD]: "5" }));
    expect(result.current.notice?.sentence).toBe("Nothing was saved. Largest download: Type another.");
  });

  test("a notice about a refusal goes with the last text it was about", async () => {
    posts = [refusal(429, "rate-limited", "Too many requests.")];
    const { result } = await page(ok(EMPTY));
    act(() => result.current.setDraft(UPLOAD, "x"));
    act(() => result.current.setDraft(DOWNLOAD, "y"));
    await act(() => result.current.save([UPLOAD, DOWNLOAD]));
    act(() => result.current.setDraft(UPLOAD, ""));
    expect(result.current.notice?.kind).toBe("failed");
    act(() => result.current.setDraft(DOWNLOAD, null));
    expect(result.current.notice).toBeNull();

    // A save that may have arrived is still to be looked up, whatever became of its text.
    posts = [new Error("offline")];
    gets = [new Error("offline")];
    act(() => result.current.setDraft(UPLOAD, "5"));
    await act(() => result.current.save([UPLOAD]));
    act(() => result.current.setDraft(UPLOAD, null));
    expect(result.current.notice?.next).toBe("read-again");
  });

  test("the notice of an ended session goes only when nothing typed is left", async () => {
    posts = [ENDED];
    const { result } = await page(ok(saved(3, "5")));
    act(() => result.current.setDraft(DOWNLOAD, "26"));
    await act(() => result.current.clear(UPLOAD));
    act(() => result.current.setDraft(UPLOAD, "7"));
    act(() => result.current.setDraft(UPLOAD, null));
    expect(result.current.notice?.next).toBe("sign-in");
    act(() => result.current.setDraft(DOWNLOAD, null));
    expect(result.current.notice).toBeNull();
  });

  const LOCKED = "Nothing was saved: OBJECT_UPLOAD_MAX_BYTES is set in the environment of the server.";
  for (const [title, answer, sentence] of [
    ["too many requests", { status: 429, json: { error: "Too many requests." } }, "Too many requests."],
    ["no admin any more", { status: 403, json: { error: "Admin access required." } }, "Admin access required."],
    ["a lock the page did not show", refusal(409, "settings-locked", LOCKED, { names: [UPLOAD] }), LOCKED],
    ["read-only by now", refusal(409, "settings-switched-off", "Settings are read-only."), "Settings are read-only."],
    ["a record that is not in force", refusal(409, "settings-record-refused", "Decide first."), "Decide first."],
  ] as const) {
    test(title, async () => {
      const { result } = await saveFive(answer, ok(EMPTY));
      expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
      expect(result.current.notice).toEqual({
        kind: "failed",
        sentence: `${sentence} Your text is still here.`,
        next: null,
        names: [UPLOAD],
      });
    });
  }

  test("a lock the page did not show is shown once it is refused", async () => {
    const locked = settingsAnswer({ settings: limitRows({ environment: { [UPLOAD]: "9" } }) });
    const { result } = await saveFive(refusal(409, "settings-locked", LOCKED), ok(locked));
    expect(result.current.view).toEqual({ kind: "ready", answer: locked });
  });

  test("a decision that needs a new sign-in is shown as such, also where the page thought otherwise", async () => {
    posts = [refusal(403, "settings-sign-in-again", "Nothing was saved: this needs a sign-in.")];
    const { result } = await page(ok(EMPTY));
    await act(() => result.current.startOver({}));
    expect(result.current.view).toEqual({ kind: "ready", answer: { ...EMPTY, signedInRecently: false } });
    expect(result.current.notice?.sentence).toBe("Nothing was saved: this needs a sign-in.");
  });
});

describe("a conflict", () => {
  const conflict = refusal(409, "settings-conflict", "Nothing was saved: the stored settings are at version 8 now.", {
    version: 8,
  });

  test("over the same version it is in the server's words, since nobody saved", async () => {
    const error = "Nothing was saved: the stored settings are in force again.";
    const { result } = await saveFive(refusal(409, "settings-conflict", error, { version: 3 }), ok(saved(3, "77")));
    expect(result.current.notice).toMatchObject({ kind: "conflict", sentence: `${error} Your text is still here.` });
  });

  test("shows the other version, keeps the text and saves over the new version next", async () => {
    const { result } = await saveFive(conflict, ok(saved(8, "77", "ada@example.com")));
    expect(result.current.notice).toEqual({
      kind: "conflict",
      sentence:
        "Version 8 was saved by ada@example.com while you were typing. Your text is still here: check it and save again.",
      next: null,
      names: [UPLOAD],
    });
    expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
    posts = [ok(saved(9, "5"))];
    await act(() => result.current.save([UPLOAD]));
    expect(sent[1]?.baseVersion).toBe(8);
  });

  test("with the same text saved by the other, there is nothing left to save", async () => {
    const { result } = await saveFive(conflict, ok(saved(8, "5", "ada@example.com")));
    expect(result.current.drafts).toEqual({});
    expect(result.current.notice?.sentence).toBe(
      "Version 8 was saved by ada@example.com while you were typing. It holds what you typed.",
    );
  });

  test("without a text it asks to check the values, and names nobody where the store does not", async () => {
    posts = [conflict];
    const empty = settingsAnswer({ record: settingsRecord({ state: "empty", version: 0, at: null, by: null }) });
    const { result } = await page(ok(saved(3, "5")), ok(empty));
    await act(() => result.current.clear(UPLOAD));
    expect(result.current.notice?.sentence).toBe(
      "The stored settings changed while this page was open. Check the values and try again.",
    );
  });

  test("over a record that is not in force, or that could not be read again, Studio's own sentence stands", async () => {
    const refused = settingsAnswer({ record: settingsRecord({ state: "refused", reason: "changed", sentence: "x" }) });
    const sentence = "Nothing was saved: the stored settings are at version 8 now. Your text is still here.";
    const first = await saveFive(conflict, ok(refused));
    expect(first.result.current.notice).toMatchObject({ kind: "failed", sentence, next: null });
    first.unmount();
    const second = await saveFive(conflict, new Error("offline"));
    expect(second.result.current.notice).toMatchObject({ kind: "failed", sentence, next: "read-again" });
    expect(second.result.current.drafts).toEqual({ [UPLOAD]: "5" });
  });
});

describe("a save nobody confirmed is looked up", () => {
  const UNCONFIRMED = "The settings store did not confirm the save.";
  const answers: [string, Reply][] = [
    ["the store did not confirm it", refusal(503, "settings-store-unavailable", UNCONFIRMED)],
    ["the request got no answer", new Error("Failed to fetch")],
    ["something in front of Studio answered", HTML],
  ];
  for (const [title, answer] of answers) {
    test(`${title}: written`, async () => {
      const { result } = await saveFive(answer, ok(saved(4, "5")));
      expect(result.current.drafts).toEqual({});
      expect(result.current.notice).toMatchObject({ kind: "saved", sentence: "Saved. Version 4 is in force." });
    });

    test(`${title}: not written`, async () => {
      const { result } = await saveFive(answer, ok(EMPTY));
      expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
      expect(result.current.notice).toEqual({
        kind: "failed",
        sentence:
          "The save was not confirmed, and version 3 is still in force. Your text is still here: save it again.",
        next: null,
        names: [UPLOAD],
      });
    });
  }

  test("while the store does not answer, the text stays and the page can be read again until it does", async () => {
    const { result } = await saveFive(answers[0]![1], ok(fromMemory));
    const open: SettingsNotice = {
      kind: "failed",
      sentence: `${UNCONFIRMED} Your text is still here.`,
      next: "read-again",
      names: [UPLOAD],
    };
    expect(result.current.notice).toEqual(open);
    gets = [new Error("offline")];
    await act(() => result.current.readAgain());
    expect(result.current.notice).toEqual(open);
    gets = [ok(saved(4, "5"))];
    await act(() => result.current.readAgain());
    expect(result.current.notice).toMatchObject({ kind: "saved", names: [UPLOAD] });
    expect(result.current.drafts).toEqual({});
  });

  test("a save is never called confirmed from the memory of a store that does not answer", async () => {
    const remembered = settingsAnswer({
      record: settingsRecord({ version: 4, sentence: "The settings store did not answer the last check." }),
      settings: limitRows({ saved: { [UPLOAD]: "5" } }),
    });
    const { result } = await saveFive(new Error("offline"), ok(remembered));
    expect(result.current.notice).toMatchObject({ kind: "failed", next: "read-again" });
    expect(result.current.notice?.sentence).not.toContain("Saved");
  });

  test("a text in another spelling still stored is not the save", async () => {
    posts = [HTML];
    const { result } = await page(ok(respelled));
    await act(() => result.current.save([UPLOAD]));
    expect(result.current.notice).toMatchObject({
      kind: "failed",
      sentence: "The save was not confirmed, and version 3 is still in force. Try again.",
    });
  });

  test("a later version with the same number is the save", async () => {
    posts = [new Error("offline")];
    const { result } = await page(ok(EMPTY), ok(saved(4, "99")));
    act(() => result.current.setDraft(UPLOAD, " 0099"));
    await act(() => result.current.save([UPLOAD]));
    expect(result.current.notice).toMatchObject({ kind: "saved", sentence: "Saved. Version 4 is in force." });
    expect(result.current.drafts).toEqual({});
  });

  test("a later version that holds something else is named with who saved it", async () => {
    const { result } = await saveFive(new Error("offline"), ok(saved(8, "77", "ada@example.com")));
    expect(result.current.notice).toMatchObject({
      kind: "conflict",
      sentence:
        "The save was not confirmed. Version 8, saved by ada@example.com, is in force now: check the values, then save again if yours is missing.",
    });
    expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
  });

  test("a discarded record is not taken for saved while a version with values is in force", async () => {
    posts = [new Error("offline")];
    const { result } = await page(ok(EMPTY), ok(saved(8, "77", "ada@example.com")));
    await act(() => result.current.startOver({}));
    expect(result.current.notice?.kind).toBe("conflict");
  });

  test("over an empty store there is no version to name", async () => {
    const empty = settingsAnswer({ record: settingsRecord({ state: "empty", version: 0, at: null, by: null }) });
    posts = [new Error("offline")];
    const { result } = await page(ok(empty));
    act(() => result.current.setDraft(UPLOAD, "5"));
    await act(() => result.current.save([UPLOAD]));
    expect(result.current.notice?.sentence).toBe(
      "The save was not confirmed, and nothing is saved yet. Your text is still here: save it again.",
    );
  });

  test("a refusal without a full stop gets one, as that of the check of the account before every route", async () => {
    const silent = { status: 503, json: ACCOUNT_STORE_UNAVAILABLE_BODY };
    const { result, unmount } = await saveFive(silent, silent);
    expect(result.current.notice?.sentence).toBe("Account store unavailable. Your text is still here.");
    unmount();

    const shown = await page(ok(EMPTY), silent);
    await act(() => shown.result.current.readAgain());
    const sentence = "The settings could not be read. Account store unavailable.";
    expect(shown.result.current.notice?.sentence).toBe(sentence);
    gets = [silent];
    act(() => shown.result.current.refresh());
    await waitFor(() =>
      expect(shown.result.current.view).toEqual({ kind: "failed", sentence: "Account store unavailable.", next: null }),
    );
  });

  test("what is certain not to be saved stays certain after Load again", async () => {
    const error = "Nothing was saved: the settings store did not answer.";
    const { result } = await saveFive(
      refusal(503, "settings-store-unavailable", error, { nothingSaved: true }),
      ok(fromMemory),
    );
    expect(result.current.notice).toMatchObject({
      sentence: `${error} Your text is still here.`,
      next: "read-again",
    });
    gets = [ok(EMPTY)];
    await act(() => result.current.readAgain());
    expect(result.current.notice?.sentence).toBe(
      "Nothing was saved, and the settings store answers again. Your text is still here: save it again.",
    );
  });

  test("a cleared value is looked up too", async () => {
    posts = [new Error("offline")];
    const { result, unmount } = await page(ok(saved(3, "5")), ok(saved(3, "5")));
    await act(() => result.current.clear(UPLOAD));
    expect(result.current.notice?.sentence).toBe(
      "The save was not confirmed, and version 3 is still in force. Try again.",
    );
    unmount();
    const second = await page(ok(saved(3, "5")), ok(settingsAnswer({ record: settingsRecord({ version: 4 }) })));
    await act(() => second.result.current.clear(UPLOAD));
    expect(second.result.current.notice).toMatchObject({ kind: "saved" });
  });
});

describe("an answer that is no answer of this route", () => {
  const odd: Reply = { json: { ok: true } };
  const SENTENCE = "Studio's server did not answer as expected.";

  test("is told when the page opens", async () => {
    gets = [odd];
    const { result } = renderHook(() => useAdminSettings(), { wrapper: SettingsDraftsProvider });
    await waitFor(() => expect(result.current.view.kind).toBe("failed"));
    expect(result.current.view).toMatchObject({ sentence: SENTENCE });
  });

  test("keeps the page and the text after a save and after Load again", async () => {
    const { result } = await saveFive(odd, odd);
    expect(result.current.view.kind).toBe("ready");
    expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
    expect(result.current.notice).toMatchObject({
      kind: "failed",
      sentence: `${SENTENCE} Your text is still here.`,
      next: "read-again",
    });
  });
});

describe("reading again", () => {
  test("keeps the page and what was typed, whatever comes back", async () => {
    const { result } = await page(ok(fromMemory), HTML);
    act(() => result.current.setDraft(UPLOAD, "5"));
    await act(() => result.current.readAgain());
    expect(result.current.view.kind).toBe("ready");
    expect(result.current.notice).toMatchObject({ kind: "failed", next: "read-again", names: [] });
    expect(result.current.notice?.sentence).toStartWith("The settings could not be read. HTTP 504 came from");
    gets = [ok(saved(4, "77"))];
    await act(() => result.current.readAgain());
    expect(result.current.view).toEqual({ kind: "ready", answer: saved(4, "77") });
    expect(result.current.notice).toBeNull();
    expect(result.current.drafts).toEqual({ [UPLOAD]: "5" });
  });
});

describe("a session that has ended", () => {
  const redirect = mock(() => {});
  let unregister = () => {};
  beforeEach(() => {
    redirect.mockClear();
    unregister = onSessionEnded(redirect);
  });
  afterEach(() => unregister());

  const SIGN_IN: SettingsNotice = {
    kind: "failed",
    sentence:
      "Your session has ended. Your text is still here: sign in again in a new tab, then come back and save it.",
    next: "sign-in",
    names: [UPLOAD],
  };

  test("with something typed the page stays and says how to go on, from the save and from the look-up", async () => {
    const first = await saveFive(ENDED, ok(EMPTY));
    expect(first.result.current.notice).toEqual(SIGN_IN);
    expect(first.result.current.drafts).toEqual({ [UPLOAD]: "5" });
    first.unmount();
    const second = await saveFive(new Error("offline"), ENDED);
    expect(second.result.current.notice).toEqual(SIGN_IN);
    expect(redirect).not.toHaveBeenCalled();
  });

  test("the sentence asks whether something is typed, not whether the request carried it", async () => {
    posts = [ENDED];
    const { result } = await page(ok(saved(3, "5")));
    act(() => result.current.setDraft(DOWNLOAD, "26"));
    await act(() => result.current.clear(UPLOAD));
    expect(result.current.notice).toEqual(SIGN_IN);
  });

  test("a save whose look-up met the ended session is looked up after the sign-in", async () => {
    const { result } = await saveFive(new Error("offline"), ENDED);
    gets = [ok(saved(4, "5"))];
    await act(() => result.current.readAgain());
    expect(result.current.notice).toMatchObject({ kind: "saved", sentence: "Saved. Version 4 is in force." });
    expect(result.current.drafts).toEqual({});
  });

  test("with nothing typed the browser goes to sign in, as from every page", async () => {
    const { result } = await page(ok(EMPTY), ENDED);
    await act(() => result.current.readAgain());
    expect(redirect).toHaveBeenCalledTimes(1);
    expect(result.current.notice).toMatchObject({ sentence: "Your session has ended.", next: "sign-in" });
  });
});

test("the browser asks before the page goes while something typed is not saved", async () => {
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const { result, unmount } = await page(ok(EMPTY));
  expect(leave()).toBe(false);
  act(() => result.current.setDraft(UPLOAD, "5"));
  expect(leave()).toBe(true);
  act(() => result.current.setDraft(UPLOAD, null));
  expect(leave()).toBe(false);
  act(() => result.current.setDraft(UPLOAD, "5"));
  unmount();
  expect(leave()).toBe(false);
});

describe("the AI model and its key", () => {
  const KEY = "LLM_API_KEY";
  const ADDRESS = "LLM_API_URL";
  const typedKey = randomUUID();
  const model = (version: number, held: Model = {}) =>
    settingsAnswer({ record: settingsRecord({ version }), settings: modelRows(held) });

  /** The page over nothing saved, `texts` typed and saved. */
  async function saveModel(texts: Readonly<Record<string, string>>, post: Reply, ...after: Reply[]) {
    posts = [post];
    const { result, unmount } = await page(ok(model(3)), ...after);
    for (const [name, text] of Object.entries(texts)) act(() => result.current.setDraft(name, text));
    await act(() => result.current.save(Object.keys(texts)));
    return { result, unmount };
  }

  test("a saved key leaves its field, and one typed while the save ran stays", async () => {
    const first = await saveModel({ [KEY]: typedKey }, ok(model(4, { key: true })));
    const keyFor = { provider: "gemini", address: "" };
    expect(sent).toEqual([{ baseVersion: 3, set: { [KEY]: typedKey }, unset: [], keyFor }]);
    expect(first.result.current.drafts).toEqual({});
    first.unmount();

    let answer: (response: MockFetchResponse) => void = () => {};
    posts = [() => new Promise((resolve) => (answer = resolve))];
    const { result } = await page(ok(model(3)));
    act(() => result.current.setDraft(KEY, typedKey));
    let running: Promise<void> = Promise.resolve();
    act(() => {
      running = result.current.save([KEY]);
    });
    await waitFor(() => expect(sent).toHaveLength(2));
    const another = randomUUID();
    act(() => result.current.setDraft(KEY, another));
    await act(async () => {
      answer(ok(model(4, { key: true })));
      await running;
    });
    expect(result.current.drafts).toEqual({ [KEY]: another });
  });

  test("a text the server stores in another form is saved, also where the answer was lost", async () => {
    const texts = { [ADDRESS]: " HTTPS://Model.test:443/v1/ ", LLM_CONTEXT_WINDOW: "0900" };
    const stored = model(4, { saved: { [ADDRESS]: "https://model.test/v1", LLM_CONTEXT_WINDOW: "900" } });
    const first = await saveModel(texts, ok(stored));
    expect(first.result.current.drafts).toEqual({});
    first.unmount();
    const second = await saveModel(texts, new Error("offline"), ok(stored));
    expect(second.result.current.notice).toMatchObject({ kind: "saved" });
    expect(second.result.current.drafts).toEqual({});
  });

  test("a save nobody confirmed keeps the key and says that nobody can tell", async () => {
    const texts = { [KEY]: typedKey, LLM_MODEL: "model-a" };
    const held = { saved: { LLM_MODEL: "model-a" }, key: true };
    const { result, unmount } = await saveModel(texts, new Error("offline"), ok(model(4, held)));
    expect(result.current.notice).toEqual({
      kind: "conflict",
      sentence:
        "The save was not confirmed. Version 4, saved by admin@example.com, is in force now, and Studio cannot tell whether it holds the key you typed. Check who saved it and the values, then save the key again to be sure.",
      next: null,
      names: [KEY, "LLM_MODEL"],
    });
    expect(result.current.drafts).toEqual({ [KEY]: typedKey });
    unmount();

    // Nothing was written until now, and the save may still be on its way.
    const second = await saveModel({ [KEY]: typedKey }, new Error("offline"), ok(model(3, { key: true })));
    expect(second.result.current.notice?.sentence).toBe(
      "The save was not confirmed, and version 3 is still in force. Your text is still here: save it again.",
    );
    expect(second.result.current.drafts).toEqual({ [KEY]: typedKey });
    second.unmount();

    const written = refusal(503, "settings-store-unavailable", "Version 4 is saved.", { version: 4 });
    const third = await saveModel({ [KEY]: typedKey }, written, ok(model(4, { key: true })));
    expect(third.result.current.notice).toMatchObject({ kind: "saved" });
    expect(third.result.current.drafts).toEqual({});
  });

  test("a conflict never says that the other version holds a typed key", async () => {
    const conflict = refusal(409, "settings-conflict", "Nothing was saved.", { version: 8 });
    const { result } = await saveModel({ [KEY]: typedKey }, conflict, ok(model(8, { key: true })));
    expect(result.current.notice?.sentence).toEndWith("Your text is still here: check it and save again.");
    expect(result.current.drafts).toEqual({ [KEY]: typedKey });
  });

  test("a sign-in that grew too old keeps what was typed and says so", async () => {
    const error = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
    const { result } = await saveModel({ [KEY]: typedKey }, refusal(403, "settings-sign-in-again", error));
    expect(result.current.notice?.sentence).toBe(`${error} Your text is still here.`);
    expect(result.current.drafts).toEqual({ [KEY]: typedKey });
  });

  test("removing the saved key leaves another one that was typed", async () => {
    posts = [ok(model(4))];
    const { result } = await page(ok(model(3, { key: true })));
    act(() => result.current.setDraft(KEY, typedKey));
    await act(() => result.current.clear(KEY));
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [KEY] }]);
    expect(result.current.drafts).toEqual({ [KEY]: typedKey });
    expect(result.current.notice?.sentence).toBe("Saved. Version 4 is in force.");
  });

  test("a save that took the key with it says so", async () => {
    posts = [ok(model(4, { saved: { LLM_PROVIDER: "ollama" } }))];
    const { result } = await page(ok(model(3, { key: true })));
    act(() => result.current.setDraft("LLM_PROVIDER", "ollama"));
    await act(() => result.current.save(["LLM_PROVIDER"]));
    expect(result.current.notice?.sentence).toBe("Saved. Version 4 is in force. Removed with it: API key.");
  });

  test("an emptied field clears the saved value", async () => {
    posts = [ok(model(4))];
    const { result } = await page(ok(model(3, { saved: { LLM_MODEL: "model-a" } })));
    act(() => result.current.setDraft("LLM_MODEL", ""));
    await act(() => result.current.save(["LLM_MODEL"]));
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: ["LLM_MODEL"] }]);
    expect(result.current.drafts).toEqual({});
  });
});
