/**
 * The decision about stored settings that are not in force (src/components/admin/settings/SettingsRecordPanel.tsx), on
 * the page that holds it: which ways are offered for each reason, what each sends, and the sign-in they need.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { SettingRow, SettingsAnswer, SettingsRecord, SettingsSave, StoredValue } from "@/lib/settings/answer";
import { withBasePathEnv } from "../../../helpers/base-path";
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
  revertPreview,
  SETTINGS_PATH,
  settingRow,
  settingsAnswer,
  settingsRecord,
  storedValue,
  strangeLine,
  UPLOAD,
} from "../../../helpers/settings-answer";

const KEEP = "Keep the values in force";
const PUT = "Put the values in the store in force";
const DISCARD = "Discard them";
const SENTENCE = "The stored settings were changed outside Studio.";

type Sides = Readonly<Record<string, Partial<StoredValue>>>;

/** A record that is not in force, over the texts of each limit in the store and in this Studio. */
function refused(sides: Sides, record: Partial<SettingsRecord> = {}, more: Partial<SettingsAnswer> = {}) {
  return settingsAnswer({
    record: settingsRecord({
      state: "refused",
      reason: "changed",
      version: 8,
      heldVersion: 7,
      at: null,
      by: null,
      sentence: SENTENCE,
      ...record,
    }),
    settings: [...limitRows(), settingRow({ name: "THIRD", group: "file-limits", label: "Third" })].map((row) => {
      const side = sides[row.name];
      return side === undefined ? row : { ...row, stored: storedValue(side) };
    }),
    ...more,
  });
}

const BOTH: Sides = { [UPLOAD]: { value: "9", held: "5" }, [DOWNLOAD]: { value: "3", held: null } };
/** After a restart: this Studio holds nothing. */
const RESTARTED: Sides = { [UPLOAD]: { value: "9", held: null } };

let sent: SettingsSave[];

async function panel(answer: SettingsAnswer, reply: MockFetchResponse = { json: settingsAnswer() }) {
  sent = [];
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return { json: answer };
      sent.push((await request.json()) as SettingsSave);
      return reply;
    },
    "/api/auth/logout": { json: { success: true } },
    "/api/storage/config": { json: { provider: "local", serverMode: false } },
  });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const region = await view.findByRole("region", { name: "The stored settings need your decision" });
  return { view, region };
}

const ways = (region: HTMLElement) =>
  within(within(region).getByRole("list"))
    .getAllByRole("button")
    .map((button) => button.textContent);

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("what is offered", () => {
  test("a Studio that holds a record shows both sides and every way out, and the cards are closed", async () => {
    const { view, region } = await panel(refused(BOTH));
    expect(ways(region)).toEqual([KEEP, PUT, DISCARD]);
    expect(within(region).getAllByText(SENTENCE)).toHaveLength(1);
    expect(view.getAllByText(SENTENCE)).toHaveLength(1);
    expect(within(region).getByText("They are not in force.")).not.toBeNull();
    expect(within(region).getByText(/Studio cannot tell who changed them/)).not.toBeNull();
    expect(within(region).getByText(/this Studio goes on with the values of version 7/)).not.toBeNull();
    const cells = within(region)
      .getAllByRole("row")
      .map((row) => [...row.children].map((cell) => cell.textContent));
    expect(cells).toEqual([
      ["Setting", "In the store", "In force now"],
      [`Largest download${DOWNLOAD}`, "3 bytes", ""],
      [`Largest upload${UPLOAD}`, "9 bytes", "5 bytes"],
    ]);
    expect((view.getByLabelText("Largest upload") as HTMLInputElement).disabled).toBe(true);
  });

  test("the values are said in the words of their fields", async () => {
    const agent = settingRow({
      name: "LIBREDB_AGENT_ENABLED",
      group: "agent",
      label: "Agent",
      control: { kind: "switch" },
      stored: storedValue({ value: "false", held: "constructor" }),
    });
    const { region } = await panel(refused({}, {}, { settings: [agent] }));
    const row = within(region).getByRole("row", { name: /LIBREDB_AGENT_ENABLED/ });
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["Off", "constructor"]);
  });

  test("a restarted Studio has nothing to keep", async () => {
    const { region } = await panel(refused(RESTARTED, { heldVersion: null }));
    expect(ways(region)).toEqual([PUT, DISCARD]);
    expect(within(region).queryByText("In force now")).toBeNull();
    expect(within(region).getByText(/a feature whose settings are not in the environment may be off/)).not.toBeNull();
  });

  test("over an empty store there is nothing to keep either", async () => {
    const { region } = await panel(refused(RESTARTED, { heldVersion: 0 }));
    expect(ways(region)).toEqual([PUT, DISCARD]);
    expect(within(region).getByText(/goes on without stored settings, as before/)).not.toBeNull();
  });

  test("deleted versions leave the values held here", async () => {
    const { region } = await panel(
      refused({ [UPLOAD]: { value: null, held: "5" } }, { reason: "deleted", version: 0 }),
    );
    expect(ways(region)).toEqual([KEEP, DISCARD]);
    expect(within(region).queryByText("In the store")).toBeNull();
    expect(within(region).queryByText(/Check the values below/)).toBeNull();
  });

  test("a record of a newer Studio says itself that it is not in force", async () => {
    const sentence = "Saved by a newer Studio. They are not in force.";
    const { region } = await panel(refused({}, { reason: "newer", heldVersion: null, sentence }));
    expect(ways(region)).toEqual([DISCARD]);
    expect(within(region).queryByText("They are not in force.")).toBeNull();
    expect(within(region).queryByRole("table")).toBeNull();
  });

  test("a value that cannot be saved again is left out, and each button says so with the reason", async () => {
    const hidden = "its value is not shown here.";
    const unusable = "its value cannot be used. Type a whole number of bytes, or 0: downloads are off.";
    const { view, region } = await panel(
      refused({
        [UPLOAD]: { valueLeftOut: hidden, held: "5" },
        [DOWNLOAD]: { value: "9 GB", valueLeftOut: unusable, held: "3" },
        THIRD: { value: "1" },
      }),
    );
    const said = (way: string) => {
      const button = within(region).getByRole("button", { name: way });
      return document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
    };
    expect(said(KEEP)).toBe("Saves the values of version 7, which this Studio still holds, as a new version.");
    expect(said(PUT)).toBe(
      `Saves the values in the store, as shown here, as a new version. Leaves out Largest download: ${unusable} Leaves out Largest upload: ${hidden}`,
    );
    expect(said(DISCARD)).toBe("Removes every saved value: only the environment and the defaults apply then.");
    expect(within(region).getAllByText("None to show")).toHaveLength(1);
    fireEvent.click(within(region).getByRole("button", { name: PUT }));
    expect(await view.findByText("Saved. Version 3 is in force.")).not.toBeNull();
    expect(sent).toEqual([{ baseVersion: 8, set: { THIRD: "1" }, startOver: true }]);
  });

  test("a button with nothing to send is not offered, and the panel says why", async () => {
    const hidden = "its value is not shown here.";
    const { region } = await panel(refused({ [UPLOAD]: { valueLeftOut: hidden, heldLeftOut: hidden } }));
    expect(ways(region)).toEqual([DISCARD]);
    expect(within(region).getAllByText("None to show")).toHaveLength(2);
    const why = (start: RegExp) => within(region).getByText(start).textContent;
    expect(why(/^Nothing of the store/)).toBe(`Nothing of the store can be put in force. Largest upload: ${hidden}`);
    expect(why(/^Nothing in force/)).toBe(`Nothing in force can be saved again. Largest upload: ${hidden}`);
  });

  test("names what else a decision drops, without a reason that is not true of all", async () => {
    const { region } = await panel(refused(BOTH, { unknownNames: ["A_NEW_LIMIT", "ANOTHER"] }));
    expect(within(region).getByText(/^These settings are dropped/).textContent).toBe(
      "These settings are dropped too: A_NEW_LIMIT, ANOTHER",
    );
  });
});

describe("the key of the AI model", () => {
  const STAYS =
    "The saved key stays only where Studio can tell that it was typed for the provider and the address that are put in force. Otherwise it is removed: type it again afterwards under AI model.";
  const GOES =
    "The saved key is removed with each of these, because Studio cannot tell that it belongs to these settings. Type it again afterwards under AI model.";
  const DISCARDS = "Removes every saved value and the saved key: only the environment and the defaults apply then.";

  function withKey(isNamed: boolean) {
    const rows = modelRows({ saved: { LLM_PROVIDER: "openai" }, key: isNamed });
    return refused({}, {}, { settings: [...rows, ...limitRows()] });
  }

  test("is named without a text, is no part of what is sent, and what becomes of it is said", async () => {
    const { view, region } = await panel(withKey(true), {
      json: settingsAnswer({ settings: modelRows({ saved: { LLM_PROVIDER: "openai" } }) }),
    });
    const row = within(region).getByText("LLM_API_KEY").closest("tr");
    expect(row?.textContent).toBe("API keyLLM_API_KEYNot shownNot shown");
    expect(within(region).getByText(STAYS)).not.toBeNull();
    expect(within(region).getByText(DISCARDS)).not.toBeNull();
    fireEvent.click(within(region).getByRole("button", { name: PUT }));
    expect(await view.findByText("Saved. Version 3 is in force. Removed with it: API key.")).not.toBeNull();
    expect(sent).toEqual([{ baseVersion: 8, set: { LLM_PROVIDER: "openai" }, startOver: true }]);
  });

  test("that is all there is can be kept, and Discard names it", async () => {
    const onlyKey = refused({}, {}, { settings: [...modelRows({ key: true }), ...limitRows()] });
    for (const [way, unset] of [
      [KEEP, undefined],
      [DISCARD, ["LLM_API_KEY"]],
    ] as const) {
      const { view, region } = await panel(onlyKey);
      fireEvent.click(within(region).getByRole("button", { name: way }));
      await view.findByText(/^Saved\. Version 3/);
      expect(sent).toEqual([{ baseVersion: 8, set: {}, startOver: true, ...(unset && { unset: [...unset] }) }]);
      cleanup();
    }
  });

  test("is not said to stay where the only way out removes it", async () => {
    const nothingHeld = modelRows({ key: true });
    const { region } = await panel(
      refused({}, { reason: "newer", heldVersion: null }, { settings: [...nothingHeld, ...limitRows()] }),
    );
    expect(ways(region)).toEqual([DISCARD]);
    expect(within(region).queryByText(STAYS)).toBeNull();
    expect(within(region).queryByText(GOES)).toBeNull();
    expect(within(region).getByText(DISCARDS)).not.toBeNull();
  });

  test("is lost with every choice on a Studio that started on the record, which is said before", async () => {
    const rows = modelRows({ saved: { LLM_PROVIDER: "openai" }, key: true });
    const settings = rows.map((row) => (row.stored === null ? row : { ...row, stored: { ...row.stored, held: null } }));
    const { region } = await panel(refused({}, { heldVersion: null }, { settings }));
    expect(ways(region)).toEqual([PUT, DISCARD]);
    expect(within(region).getByText(GOES)).not.toBeNull();
    expect(within(region).queryByText(STAYS)).toBeNull();
  });

  test("is not spoken of where none is stored", async () => {
    const rows = modelRows({ saved: { LLM_PROVIDER: "openai" } });
    const { region } = await panel(refused({}, {}, { settings: rows }));
    expect(within(region).queryByText(/saved key/)).toBeNull();
  });
});

describe("the way back to an earlier version", () => {
  const GENUINE = [historyLine({ version: 6, by: "ada@example.com" }), historyLine({ version: 5 })];
  const HELD_NOTHING = { heldVersion: null } as const;

  for (const reason of ["changed", "newer"] as const) {
    test(`over a ${reason} record it is the newest version that is as Studio saved it, and opens its preview`, async () => {
      const history = [strangeLine(8, reason), strangeLine(7, "changed"), ...GENUINE];
      const { view, region } = await panel(refused(RESTARTED, { ...HELD_NOTHING, reason }, { history }));
      expect(ways(region)).toEqual(["Go back to version 6", PUT, DISCARD]);
      const button = within(region).getByRole("button", { name: "Go back to version 6" });
      const what = document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
      expect(what).toMatch(
        /^Shows first what it would change\. Version 6 is the newest one as Studio saved it, by ada@example\.com on /,
      );
      button.focus();
      fireEvent.click(button);
      expect(view.getByRole("alertdialog", { name: "Go back to version 6?" })).not.toBeNull();
      expect(sent).toEqual([]);
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(document.activeElement).toBe(button));
    });
  }

  test("is open to an old sign-in, since the preview changes nothing", async () => {
    const { region } = await panel(refused(RESTARTED, HELD_NOTHING, { history: GENUINE, signedInRecently: false }));
    const isDisabled = (name: string) => (within(region).getByRole("button", { name }) as HTMLButtonElement).disabled;
    expect(isDisabled("Go back to version 6")).toBe(false);
    expect(isDisabled(DISCARD)).toBe(true);
  });

  test("carried out it closes the panel, says so at the top of the page and leaves the keyboard there", async () => {
    const history = [strangeLine(8, "changed"), ...GENUINE];
    const { view, region } = await panel(refused(RESTARTED, HELD_NOTHING, { history }));
    const after = settingsAnswer({
      record: settingsRecord({ version: 9 }),
      history: [historyLine({ version: 9, action: "revert", wentBackTo: 6 }), ...history],
    });
    mockGlobalFetch({
      [REVERT_PATH]: ({ method }) =>
        method === "POST" ? { json: after } : { json: revertPreview({ version: 6, base: 8 }) },
      [SETTINGS_PATH]: { json: refused(RESTARTED, HELD_NOTHING, { history }) },
    });
    fireEvent.click(within(region).getByRole("button", { name: "Go back to version 6" }));
    const dialog = view.getByRole("alertdialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Go back to version 6" }));
    const said = await view.findByText("Version 9 is in force, with the values of version 6.");
    expect(view.queryByRole("region", { name: "The stored settings need your decision" })).toBeNull();
    expect(view.getByRole("region", { name: "History" }).contains(said)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("heading", { level: 2, name: "Settings" })));
  });

  test("opens no preview while a decision is sent", async () => {
    const { view, region } = await panel(refused(RESTARTED, HELD_NOTHING, { history: GENUINE }));
    let answer = (_reply: { json: SettingsAnswer }) => {};
    mockGlobalFetch({ [SETTINGS_PATH]: () => new Promise((resolve) => (answer = resolve)) });
    fireEvent.click(within(region).getByRole("button", { name: DISCARD }));
    const button = within(region).getByRole("button", { name: "Go back to version 6" });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(button);
    expect(view.queryByRole("alertdialog")).toBeNull();
    await act(async () => answer({ json: settingsAnswer() }));
  });

  test("is not offered while this Studio holds a record, which can be kept", async () => {
    const { region } = await panel(refused(BOTH, {}, { history: [strangeLine(8, "changed"), ...GENUINE] }));
    expect(ways(region)).toEqual([KEEP, PUT, DISCARD]);
    expect(region.textContent).not.toMatch(/go back/i);
  });

  test("says why there is none", async () => {
    const strange = Array.from({ length: 20 }, (_, index) => strangeLine(20 - index, "changed"));
    const cut = await panel(refused(RESTARTED, HELD_NOTHING, { history: strange }));
    expect(ways(cut.region)).toEqual([PUT, DISCARD]);
    expect(
      within(cut.region).getByText(
        "None of the newest 20 versions is as this Studio saved it, so there is none to go back to.",
      ),
    ).not.toBeNull();
    cleanup();
    const all = await panel(refused(RESTARTED, HELD_NOTHING, { history: strange.slice(0, 2) }));
    expect(
      within(all.region).getByText(
        "None of the versions in the store is as this Studio saved it, so there is none to go back to.",
      ),
    ).not.toBeNull();
    cleanup();
    const unread = await panel(refused(RESTARTED, HELD_NOTHING, { history: null }));
    expect(ways(unread.region)).toEqual([PUT, DISCARD]);
    expect(
      within(unread.region).getByText(
        "The history could not be read this time, so no earlier version is offered here.",
      ),
    ).not.toBeNull();
  });

  test("is the only one that can keep the saved key, which the panel says before", async () => {
    const settings = [...modelRows({ key: true }), ...limitRows()];
    const { region } = await panel(refused({}, { ...HELD_NOTHING, reason: "newer" }, { settings, history: GENUINE }));
    expect(ways(region)).toEqual(["Go back to version 6", DISCARD]);
    expect(
      within(region).getByText(
        "Only going back can keep the saved key, and the preview says whether it does. Every other way removes it: type it again afterwards under AI model.",
      ),
    ).not.toBeNull();
    expect(within(region).queryByText(/^The saved key is removed with each of these/)).toBeNull();
  });

  test("may keep a name the other ways drop", async () => {
    const { region } = await panel(
      refused(RESTARTED, { ...HELD_NOTHING, unknownNames: ["A_NEW_LIMIT"] }, { history: GENUINE }),
    );
    expect(within(region).getByText(/A_NEW_LIMIT/).parentElement?.textContent).toBe(
      "These settings are dropped too, and going back keeps only what version 6 holds of them: A_NEW_LIMIT",
    );
  });
});

describe("the MCP token label", () => {
  const RENEWED = "The MCP token label is replaced by a new one, and every MCP token stops working.";
  const ONE = "https://one.test/api/mcp";
  /** A Studio that holds an address and the label "team-a". */
  const over = (label: Partial<StoredValue>, more: Partial<SettingRow> = {}) =>
    refused(
      BOTH,
      {},
      {
        settings: mcpRows({ saved: { [MCP_ADDRESS]: ONE, [MCP_LABEL]: "team-a" } }).map((row) =>
          row.name === MCP_LABEL ? { ...row, stored: storedValue(label), ...more } : row,
        ),
      },
    );
  const what = (region: HTMLElement, way: string) =>
    document.getElementById(within(region).getByRole("button", { name: way }).getAttribute("aria-describedby")!)!
      .textContent;

  test("is said to be replaced by both ways that keep one, where the record shows another than the one held", async () => {
    const { region } = await panel(over({ value: "team-b", held: "team-a" }));
    expect(what(region, PUT)).toEndWith(` ${RENEWED}`);
    expect(what(region, KEEP)).toEndWith(` ${RENEWED}`);
    expect(what(region, DISCARD)).not.toContain(RENEWED);
  });

  test("is not needed to end the tokens: each way that takes the label or the address away says that they end", async () => {
    const ENDED = " Every MCP token stops working.";
    const settings = mcpRows({ saved: { [MCP_ADDRESS]: ONE, [MCP_LABEL]: "team-a" } });
    const { region } = await panel(refused(BOTH, {}, { settings }));
    expect(what(region, DISCARD)).toEndWith(ENDED);
    expect(what(region, KEEP)).not.toContain("MCP token");
    expect(what(region, PUT)).not.toContain("MCP token");
    cleanup();
    const without = settings.map((row) =>
      row.name === MCP_LABEL ? { ...row, stored: storedValue({ value: null, held: "team-a" }) } : row,
    );
    const gone = await panel(refused(BOTH, {}, { settings: without }));
    expect(what(gone.region, PUT)).toEndWith(ENDED);
    expect(what(gone.region, PUT)).not.toContain(RENEWED);
  });

  test("is replaced where the record shows none, and by the way that puts another address in force", async () => {
    const newer = await panel(over({ value: null, held: "team-a" }));
    expect(what(newer.region, KEEP)).toEndWith(` ${RENEWED}`);
    cleanup();
    const other = { value: "https://two.test/api/mcp", held: ONE };
    const answer = over({ value: "team-a", held: "team-a" });
    const settings = answer.settings.map((row) =>
      row.name === MCP_ADDRESS ? { ...row, stored: storedValue(other) } : row,
    );
    const moved = await panel({ ...answer, settings });
    expect(what(moved.region, PUT)).toEndWith(` ${RENEWED}`);
    expect(what(moved.region, KEEP)).not.toContain(RENEWED);
  });

  test("may have been another one before a restart: no way out promises that the tokens stay", async () => {
    const settings = [
      ...refused(RESTARTED).settings,
      ...mcpRows().map((row) =>
        row.name === MCP_ADDRESS || row.name === MCP_LABEL ? { ...row, source: "unknown" as const } : row,
      ),
    ];
    const { region } = await panel(refused(RESTARTED, { heldVersion: null }, { settings }));
    for (const way of [PUT, DISCARD]) {
      expect(what(region, way), way).toEndWith(" MCP tokens made so far may stop working.");
    }
  });

  test("is not spoken of where it stays, or where its variable is what counts", async () => {
    const same = await panel(over({ value: "team-a", held: "team-a" }));
    expect(same.region.textContent).not.toContain(RENEWED);
    cleanup();
    const locked = await panel(over({ value: "team-b", held: "team-a" }, { lockedBy: MCP_LABEL }));
    expect(locked.region.textContent).not.toContain(RENEWED);
  });
});

describe("what is sent", () => {
  for (const [way, set] of [
    [KEEP, { [UPLOAD]: "5" }],
    [PUT, { [DOWNLOAD]: "3", [UPLOAD]: "9" }],
    [DISCARD, {}],
  ] as const) {
    test(`${way} replaces the record as a whole`, async () => {
      const { view, region } = await panel(refused(BOTH));
      const button = within(region).getByRole("button", { name: way });
      button.focus();
      fireEvent.click(button);
      expect(await view.findByText("Saved. Version 3 is in force.")).not.toBeNull();
      expect(sent).toEqual([{ baseVersion: 8, set, startOver: true }]);
      expect(view.queryByRole("region", { name: "The stored settings need your decision" })).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(view.getByRole("heading", { level: 2, name: "Settings" })),
      );
    });
  }

  test("a value that is not accepted is named in the panel", async () => {
    const problem = "Type a whole number of bytes, or 0: uploads are off.";
    const error = "Nothing was saved: some values cannot be used.";
    const json = { error, reason: "settings-invalid", problems: { [UPLOAD]: problem } };
    const { view, region } = await panel(refused(BOTH), { status: 400, json });
    fireEvent.click(within(region).getByRole("button", { name: PUT }));
    // Beside the button that was pressed, and only there.
    expect(await within(region).findByText(error)).not.toBeNull();
    expect(view.getAllByText(error)).toHaveLength(1);
    const row = within(region).getByText(problem).closest("tr");
    expect(row?.textContent).toContain(UPLOAD);
  });
});

describe("the sign-in a decision needs", () => {
  const locationOf = Object.getOwnPropertyDescriptor(window, "location");
  const visited = { href: "", pathname: "/admin/settings", search: "" };
  beforeEach(() => {
    visited.href = "";
    Object.defineProperty(window, "location", { value: visited, writable: true, configurable: true });
  });
  afterEach(() => {
    if (locationOf) Object.defineProperty(window, "location", locationOf);
  });

  const OLD = refused(BOTH, {}, { signedInRecently: false });
  const LOGOUT = "/api/auth/logout";
  const LOCAL = { "/api/storage/config": { json: { provider: "local", serverMode: false } } };

  function isClosed(region: HTMLElement): boolean[] {
    return [KEEP, PUT, DISCARD].map(
      (name) => (within(region).getByRole("button", { name }) as HTMLButtonElement).disabled,
    );
  }

  test("an old sign-in closes the ways, and Sign in again ends the session and comes back", async () => {
    await withBasePathEnv("/tools", async () => {
      const { region } = await panel(OLD);
      expect(isClosed(region)).toEqual([true, true, true]);
      expect(within(region).getByText("This needs a sign-in from the last 10 minutes.")).not.toBeNull();
      const signIn = within(region).getByRole("button", { name: "Sign in again" });
      fireEvent.click(signIn);
      fireEvent.click(signIn);
      await waitFor(() => expect(visited.href).toBe("/tools/login?next=%2Fadmin%2Fsettings"));
    });
  });

  test("with an identity provider the browser goes to its sign-out address", async () => {
    const { region } = await panel(OLD);
    mockGlobalFetch({ [LOGOUT]: { json: { redirectUrl: "https://idp.example.com/logout" } }, ...LOCAL });
    fireEvent.click(within(region).getByRole("button", { name: "Sign in again" }));
    await waitFor(() => expect(visited.href).toBe("https://idp.example.com/logout"));
  });

  test("a sign-out that fails says so and stays", async () => {
    const { region } = await panel(OLD);
    mockGlobalFetch({ [LOGOUT]: { status: 500, json: { error: "down" } }, "/api/auth/me": { json: {} }, ...LOCAL });
    fireEvent.click(within(region).getByRole("button", { name: "Sign in again" }));
    expect((await within(region).findByText(/^Studio could not sign you out/)).getAttribute("role")).toBe("alert");
    expect(visited.href).toBe("");
  });

  test("a page that grew old shows the same once Studio refuses it", async () => {
    const error = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
    const { region } = await panel(refused(BOTH), { status: 403, json: { error, reason: "settings-sign-in-again" } });
    expect(isClosed(region)).toEqual([false, false, false]);
    fireEvent.click(within(region).getByRole("button", { name: KEEP }));
    expect(await within(region).findByRole("button", { name: "Sign in again" })).not.toBeNull();
    expect(isClosed(region)).toEqual([true, true, true]);
  });
});
