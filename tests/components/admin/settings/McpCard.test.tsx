/**
 * The card of MCP on Admin, Settings (src/components/admin/settings/McpCard.tsx): turning it on in one save with what
 * is suggested, the question before a change that ends every token, what a hold and a variable close, and where the
 * keyboard goes. The rules are tests/unit/components/mcp-change.test.ts.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { SettingsAnswer, SettingsSave } from "@/lib/settings/answer";
import { withBasePathEnv } from "../../../helpers/base-path";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  limitRows,
  type Mcp,
  MCP_ADDRESS,
  MCP_ENABLED,
  MCP_LABEL,
  MCP_LIFETIME,
  mcpRows,
  SETTINGS_PATH,
  settingsAnswer,
  settingsRecord,
} from "../../../helpers/settings-answer";

const ONE = "https://one.test/api/mcp";
const TWO = "https://two.test/api/mcp";
const LAUNCHER = "http://127.0.0.1:3000/api/mcp";
const VALUES = { [MCP_ADDRESS]: ONE, [MCP_LABEL]: "team-a" };
const SET_UP = { ...VALUES, [MCP_ENABLED]: "true" };
const QUESTION = "Every MCP token made so far stops working. Change it?";
const NEW_LABEL = expect.stringMatching(/^studio-\d{4}-\d\d-\d\d-[a-z0-9]{4}$/);

const READY = { on: true, sentence: null };
const over = (mcp: Mcp, state: SettingsAnswer["states"]["mcp"] = READY, more: Partial<SettingsAnswer> = {}) => {
  const states = { ...settingsAnswer().states, mcp: state };
  return settingsAnswer({ settings: [...mcpRows(mcp), ...limitRows()], states, ...more });
};
const OFF = { on: false, sentence: null };
/** What a server says of MCP that is off and has neither address nor label. */
const NOTHING = { on: false, sentence: `${MCP_ENABLED} is off; ${MCP_ADDRESS} is not set; ${MCP_LABEL} is not set.` };

let sent: SettingsSave[];
let gets: MockFetchResponse[];
let posts: (MockFetchResponse | Promise<MockFetchResponse>)[];

const next = <Reply,>(replies: Reply[]) => (replies.length > 1 ? replies.shift()! : replies[0]!);

async function card(answer: SettingsAnswer) {
  gets = [{ json: answer }];
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const form = await view.findByRole("form", { name: "MCP" });
  const inside = within(form);
  const field = (label: string) => inside.getByLabelText(label) as HTMLInputElement;
  const type = (label: string, text: string) => fireEvent.change(field(label), { target: { value: text } });
  const button = (name: string) => inside.getByRole("button", { name }) as HTMLButtonElement;
  const settled = async (count: number) => {
    await waitFor(() => expect(sent).toHaveLength(count));
    await waitFor(() => expect(form.querySelector(".animate-spin")).toBeNull());
  };
  const press = async (name: string) => {
    const before = sent.length;
    button(name).focus();
    fireEvent.click(button(name));
    await settled(before + 1);
  };
  /** Presses `name` and answers with the question it asks. */
  const asked = async (name: string) => {
    button(name).focus();
    fireEvent.click(button(name));
    return within(await view.findByRole("alertdialog"));
  };
  return { view, form, inside, field, type, button, press, asked, settled };
}

function described(element: HTMLElement): string {
  const ids = element.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? `(no element ${id})`).join("\n");
}

const version = (number: number) => ({ record: settingsRecord({ version: number }) });

beforeEach(() => {
  sent = [];
  posts = [{ json: over({ saved: SET_UP }, READY, version(4)) }];
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return next(gets);
      sent.push((await request.json()) as SettingsSave);
      return next(posts);
    },
    "/api/storage/config": { json: { provider: "local", serverMode: false } },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

const suggested = () => `${window.location.origin}/api/mcp`;

describe("the first setup", () => {
  test("Turn on sends the switch, the suggested address and a new label in one save, and asks nothing", async () => {
    const { view, inside, button, press, field, type } = await card(over({}, NOTHING));
    expect(inside.getByText("MCP is off.")).not.toBeNull();
    expect(inside.queryByText(/is not set/)).toBeNull();
    expect(described(field("MCP address"))).toContain(`Suggested: ${suggested()}, the address in your browser.`);
    expect(field("MCP address").value).toBe("");
    expect(field("MCP address").placeholder).toBe(suggested());
    expect(described(field("Token label"))).toContain(`Suggested: ${field("Token label").placeholder}.`);
    expect(button("Save MCP").getAttribute("aria-disabled")).toBe("true");
    const label = field("Token label").placeholder;
    // Drawing the card again makes no other label.
    type("Token lifetime", "7");
    type("Token lifetime", "");
    expect(field("Token label").placeholder).toBe(label);

    await press("Turn on MCP");
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(sent).toEqual([
      {
        baseVersion: 3,
        set: { [MCP_ENABLED]: "true", [MCP_ADDRESS]: suggested(), [MCP_LABEL]: NEW_LABEL },
        unset: [],
      },
    ]);
    expect(sent[0]!.set![MCP_LABEL]).toBe(label);
    expect(inside.getByText(`Ready. Clients connect to ${ONE}.`)).not.toBeNull();
    // One button, which keeps the keyboard and now says the other word.
    expect(document.activeElement).toBe(button("Turn off MCP"));
  });

  test("what was typed goes in place of the suggestion, and a field of spaces does not", async () => {
    const { type, press, field } = await card(over({}, NOTHING));
    type("MCP address", TWO);
    type("Token label", "  ");
    expect(described(field("MCP address"))).not.toContain("Suggested:");
    await press("Turn on MCP");
    expect(sent[0]!.set).toEqual({ [MCP_ENABLED]: "true", [MCP_ADDRESS]: TWO, [MCP_LABEL]: NEW_LABEL });
    expect(field("Token label").value).toBe("team-a");
  });

  test("a suggestion is nothing typed: leaving the page asks nothing, and a refusal speaks of no text", async () => {
    const { view, press, inside } = await card(over({}, NOTHING));
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
    posts = [{ status: 409, json: { reason: "settings-conflict", error: "Another version is in force." } }];
    gets = [{ json: over({}, NOTHING, { record: settingsRecord({ version: 5, by: "b@example.com" }) }) }];
    await press("Turn on MCP");
    const said = "Version 5 was saved by b@example.com while this page was open. Check the values and try again.";
    expect(await inside.findByText(said)).not.toBeNull();
    expect(view.queryByText(/Your text/)).toBeNull();
  });

  test("the suggested address has the base path, and the way to the page of the tokens too", async () => {
    await withBasePathEnv("/tools", async () => {
      const { field, inside } = await card(over({}, NOTHING));
      expect(field("MCP address").placeholder).toBe(`${window.location.origin}/tools/api/mcp`);
      const way = inside.getByRole("link", { name: "MCP page" });
      expect(way.getAttribute("href")).toBe("/tools/settings/mcp");
      // In a tab of its own, so that what is typed here stays.
      expect(way.getAttribute("target")).toBe("_blank");
      expect(way.parentElement!.textContent).toContain("/tools/settings/mcp");
    });
  });

  test("the launcher's address is in force, so only the label is suggested", async () => {
    const { field, press } = await card(over({ launcher: LAUNCHER }, NOTHING));
    expect(field("MCP address").value).toBe("");
    expect(field("MCP address").placeholder).toBe(LAUNCHER);
    expect(described(field("MCP address"))).not.toContain("Suggested:");
    await press("Turn on MCP");
    expect(sent[0]!.set).toEqual({ [MCP_ENABLED]: "true", [MCP_LABEL]: NEW_LABEL });
  });

  test("where the environment switches it on, Save sends what is suggested", async () => {
    const missing = { on: false, sentence: "LIBREDB_MCP_URL is not set; LIBREDB_MCP_TOKEN_LABEL is not set." };
    const { inside, press, button, field } = await card(over({ environment: { [MCP_ENABLED]: "On" } }, missing));
    expect(inside.queryByRole("button", { name: /^Turn/ })).toBeNull();
    expect(inside.getByText("Set by LIBREDB_MCP_ENABLED in the environment.")).not.toBeNull();
    expect(inside.getByText(missing.sentence)).not.toBeNull();
    expect(described(field("Token label"))).toContain("Save takes it unless you type another one.");
    expect(button("Save MCP").getAttribute("aria-disabled")).toBe("false");
    await press("Save MCP");
    expect(sent[0]!.set).toEqual({ [MCP_ADDRESS]: suggested(), [MCP_LABEL]: NEW_LABEL });
  });

  test("where the environment switches it off, nothing is suggested and only what is typed is sent", async () => {
    const { inside, field, type, press } = await card(over({ environment: { [MCP_ENABLED]: "false" } }, NOTHING));
    expect(inside.getByText("MCP is off.")).not.toBeNull();
    expect(described(field("Token label"))).not.toContain("Suggested:");
    type("Token lifetime", "7");
    await press("Save MCP");
    expect(sent[0]).toEqual({ baseVersion: 3, set: { [MCP_LIFETIME]: "7" }, unset: [] });
  });
});

describe("the question", () => {
  test("Cancel sends nothing, keeps what was typed and gives the keyboard back", async () => {
    const { view, type, asked, field, button, form } = await card(over({ saved: SET_UP }));
    type("MCP address", TWO);
    const question = await asked("Save MCP");
    expect(question.getByText(QUESTION)).not.toBeNull();
    fireEvent.click(question.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(button("Save MCP")));
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(field("MCP address").value).toBe(TWO);
    expect(sent).toEqual([]);

    // Enter in the field asks the same.
    field("MCP address").focus();
    fireEvent.submit(form);
    fireEvent.keyDown(await view.findByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(field("MCP address")));
    expect(sent).toEqual([]);
  });

  test("confirming sends the change once, and the card shows the label the server made", async () => {
    const saved = { ...SET_UP, [MCP_ADDRESS]: TWO, [MCP_LABEL]: "studio-made" };
    posts = [{ json: over({ saved }, READY, version(4)) }];
    const { view, type, asked, field, settled, button } = await card(over({ saved: SET_UP }));
    type("MCP address", TWO);
    const confirm = (await asked("Save MCP")).getByRole("button", { name: "Change it" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await settled(1);
    expect(sent).toEqual([{ baseVersion: 3, set: { [MCP_ADDRESS]: TWO }, unset: [] }]);
    expect(field("Token label").value).toBe("studio-made");
    expect(view.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button("Save MCP")));
  });

  test("a saved address that goes back to the launcher's is asked about with the save", async () => {
    const { asked, inside, settled, view } = await card(over({ saved: SET_UP, launcher: LAUNCHER }));
    fireEvent.click(inside.getByRole("button", { name: "Use default for MCP address" }));
    expect(view.queryByRole("alertdialog")).toBeNull();
    fireEvent.click((await asked("Save MCP")).getByRole("button", { name: "Change it" }));
    await settled(1);
    expect(sent[0]).toEqual({ baseVersion: 3, set: {}, unset: [MCP_ADDRESS] });
  });

  test("also Turn on asks where the address it sends is another one", async () => {
    const { type, asked, settled } = await card(over({ saved: VALUES }, OFF));
    type("MCP address", TWO);
    fireEvent.click((await asked("Turn on MCP")).getByRole("button", { name: "Change it" }));
    await settled(1);
    expect(sent[0]!.set).toEqual({ [MCP_ENABLED]: "true", [MCP_ADDRESS]: TWO });
  });

  test("is not asked for the lifetime", async () => {
    const { type, press } = await card(over({ saved: SET_UP }));
    type("Token lifetime", "7");
    await press("Save MCP");
    expect(sent[0]!.set).toEqual({ [MCP_LIFETIME]: "7" });
  });

  test("Remove it of a value behind its variable acts at once", async () => {
    const { press, inside } = await card(over({ saved: SET_UP, environment: { [MCP_ADDRESS]: TWO } }));
    expect(inside.getByText("Set by LIBREDB_MCP_URL in the environment.")).not.toBeNull();
    await press("Remove it: the saved value of MCP address");
    expect(sent[0]).toEqual({ baseVersion: 3, set: {}, unset: [MCP_ADDRESS] });
  });

  test("the label says what typing an earlier one does", async () => {
    const { field } = await card(over({ saved: SET_UP }));
    const sentence = "A label used before makes its old tokens work again.";
    expect(described(field("Token label"))).toContain(sentence);
    cleanup();
    const locked = await card(over({ environment: { [MCP_LABEL]: "team-b" } }));
    expect(described(locked.field("Token label"))).not.toContain(sentence);
  });

  test("the address says what an earlier one does while the environment has the label", async () => {
    const sentence = "An address used before makes its old tokens work again.";
    const environment = { [MCP_LABEL]: "team-b" };
    const { field } = await card(over({ saved: SET_UP, environment }));
    expect(described(field("MCP address"))).toContain(sentence);
    cleanup();
    const own = await card(over({ saved: SET_UP }));
    expect(described(own.field("MCP address"))).not.toContain(sentence);
    cleanup();
    const locked = await card(over({ environment: { ...environment, [MCP_ADDRESS]: ONE } }));
    expect(described(locked.field("MCP address"))).not.toContain(sentence);
  });
});

describe("the switch", () => {
  test("Turn off sends false alone and leaves what was typed", async () => {
    posts = [{ json: over({ saved: { ...SET_UP, [MCP_ENABLED]: "false" } }, OFF, version(4)) }];
    const { type, press, field, button } = await card(over({ saved: SET_UP }));
    type("MCP address", TWO);
    await press("Turn off MCP");
    expect(sent).toEqual([{ baseVersion: 3, set: { [MCP_ENABLED]: "false" }, unset: [] }]);
    expect(field("MCP address").value).toBe(TWO);
    expect(document.activeElement).toBe(button("Turn on MCP"));
  });

  const TURNED_OFF = { ...SET_UP, [MCP_ENABLED]: "false" };
  test.each<[string, string, SettingsAnswer, SettingsAnswer, string]>([
    ["Turn off MCP", "Turn on MCP", over({ saved: SET_UP }), over({ saved: TURNED_OFF }, OFF, version(4)), "false"],
    [
      "Turn on MCP",
      "Turn off MCP",
      over({ saved: TURNED_OFF }, OFF),
      over({ saved: SET_UP }, READY, version(4)),
      "true",
    ],
  ])(
    "a double click on %s changes it once, also when the first click was answered before the second",
    async (...row) => {
      const [pressed, other, before, after, text] = row;
      posts = [{ json: after }];
      const { button, press } = await card(before);
      await press(pressed);
      // The keyboard and the pointer are on the same element, which has the other word now.
      fireEvent.click(button(other), { detail: 2 });
      await act(async () => {});
      expect(sent.map(({ set }) => set)).toEqual([{ [MCP_ENABLED]: text }]);
      // A click of its own counts, and so does the keyboard, which has none to count.
      fireEvent.click(button(other), { detail: 1 });
      await waitFor(() => expect(sent).toHaveLength(2));
    },
  );

  test("Enter held down on the switch presses it once", async () => {
    const { button } = await card(over({ saved: SET_UP }));
    const turnOff = button("Turn off MCP");
    expect(fireEvent.keyDown(turnOff, { key: "Enter" })).toBe(true);
    // The browser presses the button for each repeated keydown that nothing prevents.
    expect(fireEvent.keyDown(turnOff, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(turnOff, { key: "Tab", repeat: true })).toBe(true);
    cleanup();
    // It has the keyboard while Enter is still held on "Turn off".
    const off = await card(over({ saved: TURNED_OFF }, OFF));
    expect(fireEvent.keyDown(off.button("Turn on MCP"), { key: "Enter", repeat: true })).toBe(false);
  });

  test("refused while somebody else turned it over leaves the keyboard on the notice, so Enter again sends nothing", async () => {
    posts = [{ status: 409, json: { reason: "settings-conflict", error: "Another version is in force." } }];
    const { press, button, inside } = await card(over({ saved: TURNED_OFF }, OFF));
    gets = [{ json: over({ saved: SET_UP }, READY, { record: settingsRecord({ version: 5, by: "b@example.com" }) }) }];
    await press("Turn on MCP");
    const said = await inside.findByText(/^Version 5 was saved by b@example\.com/);
    await waitFor(() => expect(document.activeElement).toBe(said.parentElement));
    expect(button("Turn off MCP")).not.toBeNull();
    // What Enter does to a button that has the keyboard.
    (document.activeElement as HTMLElement).click();
    await act(async () => {});
    expect(sent).toHaveLength(1);
  });

  test("refused with nothing changed keeps the keyboard on its button", async () => {
    posts = [{ status: 429, json: { error: "Too many." } }];
    const { press, button, inside } = await card(over({ saved: SET_UP }));
    await press("Turn off MCP");
    await inside.findByText(/Too many/);
    expect(document.activeElement).toBe(button("Turn off MCP"));
  });

  test("has no list to choose from, and its saved value can be put on the default or kept", async () => {
    posts = [{ json: over({ saved: VALUES }, OFF, version(4)) }];
    const { inside, button, press } = await card(over({ saved: SET_UP }));
    expect(inside.queryByRole("combobox")).toBeNull();
    fireEvent.click(button("Use default for MCP server"));
    expect(document.activeElement).toBe(button("Turn off MCP"));
    expect(described(button("Turn off MCP"))).toContain("Not saved yet.\nSaved now: On\nDefault: Off");
    expect(inside.getByText("Off, the default")).not.toBeNull();
    expect(inside.queryByText("On")).toBeNull();
    button("Keep the saved MCP server").focus();
    fireEvent.click(button("Keep the saved MCP server"));
    expect(document.activeElement).toBe(button("Turn off MCP"));
    expect(described(button("Turn off MCP"))).not.toContain("Not saved yet.");
    expect(inside.getByText("On")).not.toBeNull();
    fireEvent.click(button("Use default for MCP server"));
    await press("Save MCP");
    expect(sent[0]).toEqual({ baseVersion: 3, set: {}, unset: [MCP_ENABLED] });
  });

  test("on its way to the default takes no suggestion along", async () => {
    const saved = { [MCP_ENABLED]: "true", [MCP_ADDRESS]: ONE };
    const missing = { on: false, sentence: "LIBREDB_MCP_TOKEN_LABEL is not set." };
    const { button, press, field } = await card(over({ saved }, missing));
    expect(described(field("Token label"))).toContain("Suggested:");
    fireEvent.click(button("Use default for MCP server"));
    expect(described(field("Token label"))).not.toContain("Suggested:");
    await press("Save MCP");
    expect(sent[0]).toEqual({ baseVersion: 3, set: {}, unset: [MCP_ENABLED] });
  });

  test("takes the default that was not saved yet with it", async () => {
    posts = [{ json: over({ saved: { ...VALUES, [MCP_ENABLED]: "false" } }, OFF, version(4)) }];
    const { inside, button, press } = await card(over({ saved: SET_UP }));
    fireEvent.click(button("Use default for MCP server"));
    await press("Turn off MCP");
    expect(sent[0]!.set).toEqual({ [MCP_ENABLED]: "false" });
    expect(inside.queryByText("Not saved yet.")).toBeNull();
  });

  test.each(["GOVERNANCE_SOURCE", "KUBERNETES_ACCESS_REVIEW", "NEXT_PUBLIC_AUTH_PROVIDER"])(
    "%s holds it off, which is said once, and the other fields stay open",
    async (hold) => {
      const sentence = `${hold} is on, so MCP stays off.`;
      const { inside, field, type, press } = await card(over({ saved: VALUES, hold }, { on: false, sentence }));
      expect(inside.getAllByText(new RegExp(hold))).toHaveLength(1);
      expect(inside.getByText(sentence)).not.toBeNull();
      expect(inside.queryByRole("button", { name: /^Turn/ })).toBeNull();
      expect(field("MCP address").disabled).toBe(false);
      type("Token lifetime", "7");
      await press("Save MCP");
      expect(sent[0]!.set).toEqual({ [MCP_LIFETIME]: "7" });
    },
  );

  test("a value saved behind a hold is used when the server says", async () => {
    const hold = "KUBERNETES_ACCESS_REVIEW";
    const { inside } = await card(
      over({ saved: SET_UP, hold }, { on: false, sentence: `${hold} is on, so MCP stays off.` }),
    );
    expect(inside.getByText(`"On" is saved here. It is used once ${hold} is off.`)).not.toBeNull();
  });

  test("a hold suggests nothing, also over a switch of the environment", async () => {
    const hold = "KUBERNETES_ACCESS_REVIEW";
    const sentence = `${hold} is on, so MCP stays off.`;
    const mcp = { hold, environment: { [MCP_ENABLED]: "true" } };
    const { inside, field, button } = await card(over(mcp, { on: false, sentence }));
    expect(described(field("Token label"))).not.toContain("Suggested:");
    expect(button("Save MCP").getAttribute("aria-disabled")).toBe("true");
    expect(inside.getAllByText(new RegExp(hold))).toHaveLength(1);
    // The row says what the variable is set to, and the state above that it does not count.
    expect(inside.getByText("On")).not.toBeNull();
    expect(inside.getByText("Set by LIBREDB_MCP_ENABLED in the environment.")).not.toBeNull();
  });

  test("a variable with another text shows that text and why it does not count", async () => {
    const problem = "LIBREDB_MCP_ENABLED has an unrecognized value.";
    const { inside } = await card(over({ environment: { [MCP_ENABLED]: "maybe" } }, { on: false, sentence: problem }));
    expect(inside.getByText("maybe")).not.toBeNull();
    expect(inside.queryByText("MCP is off.")).toBeNull();
    expect(inside.getAllByText(problem)).toHaveLength(1);
  });
});

test("a switch nobody knows is not said to be off", async () => {
  const sentence = "Studio could not read its stored settings. Try again in a moment.";
  const answer = over({}, { on: false, sentence });
  const unknown = { source: "unknown", value: null, isSet: false, problem: sentence } as const;
  const settings = answer.settings.map((row) => (row.name === MCP_ENABLED ? { ...row, ...unknown } : row));
  const { inside } = await card({ ...answer, settings });
  expect(inside.queryByText("MCP is off.")).toBeNull();
  expect(inside.getByText("Not on")).not.toBeNull();
  expect(inside.getAllByText(sentence)).toHaveLength(1);
});

describe("a sign-in that is too old", () => {
  const OLD = { signedInRecently: false };
  const SIGN_IN = "Changing the address or the label needs a sign-in from the last 10 minutes.";
  const WHY = "Turning it on now also saves the address or the label, which needs that sign-in.";
  const isClosed = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";

  test("closes the address and the label, and leaves the switch and the lifetime", async () => {
    const { inside, field, type, press, button } = await card(over({ saved: SET_UP }, READY, OLD));
    expect(inside.getByText(SIGN_IN)).not.toBeNull();
    expect(inside.getByRole("button", { name: "Sign in again" })).not.toBeNull();
    expect(["MCP address", "Token label", "Token lifetime"].map((label) => field(label).disabled)).toEqual([
      true,
      true,
      false,
    ]);
    type("Token lifetime", "7");
    await press("Save MCP");
    expect(sent[0]!.set).toEqual({ [MCP_LIFETIME]: "7" });
    posts = [{ json: over({ saved: { ...SET_UP, [MCP_ENABLED]: "false" } }, OFF, { ...version(5), ...OLD }) }];
    expect(isClosed(button("Turn off MCP"))).toBe(false);
    await press("Turn off MCP");
    expect(sent[1]!.set).toEqual({ [MCP_ENABLED]: "false" });
  });

  test("is over once the person comes back from a sign-in in another tab", async () => {
    const { field } = await card(over({ saved: SET_UP }, READY, OLD));
    expect(field("MCP address").disabled).toBe(true);
    gets = [{ json: over({ saved: SET_UP }) }];
    // What has just been drawn listens only once its effects have run.
    await act(async () => {});
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(field("MCP address").disabled).toBe(false));
  });

  test("Turn on works with a saved address and label", async () => {
    const { button, press } = await card(over({ saved: VALUES }, OFF, OLD));
    expect(described(button("Turn on MCP"))).not.toContain(WHY);
    await press("Turn on MCP");
    expect(sent[0]!.set).toEqual({ [MCP_ENABLED]: "true" });
  });

  test.each<[string, Mcp]>([
    ["both", {}],
    ["the label", { launcher: LAUNCHER }],
    ["the address", { environment: { [MCP_LABEL]: "x" } }],
  ])("Turn on is closed where it would save %s, and says why", async (_what, mcp) => {
    const { button, inside } = await card(over(mcp, NOTHING, OLD));
    expect(inside.getByText(SIGN_IN)).not.toBeNull();
    expect(isClosed(button("Turn on MCP"))).toBe(true);
    expect(described(button("Turn on MCP"))).toContain(WHY);
    fireEvent.click(button("Turn on MCP"));
    await act(async () => {});
    expect(sent).toEqual([]);
  });

  test("Save sends no suggestion then, and the lifetime alone is saved", async () => {
    const missing = { on: false, sentence: "LIBREDB_MCP_URL is not set." };
    const { field, type, press, button } = await card(over({ environment: { [MCP_ENABLED]: "true" } }, missing, OLD));
    expect(isClosed(button("Save MCP"))).toBe(true);
    expect(described(field("Token label"))).not.toContain("Suggested:");
    type("Token lifetime", "7");
    await press("Save MCP");
    expect(sent[0]!.set).toEqual({ [MCP_LIFETIME]: "7" });
  });

  test("that grew old over a typed address keeps it in its open field, and closes Turn on", async () => {
    posts = [{ status: 409, json: { reason: "settings-conflict", error: "Another version is in force." } }];
    const { type, press, field, inside, button } = await card(over({ saved: VALUES }, OFF));
    type("MCP address", TWO);
    type("Token lifetime", "7");
    gets = [{ json: over({ saved: VALUES }, OFF, { ...version(5), ...OLD }) }];
    fireEvent.click(button("Turn on MCP"));
    fireEvent.click(await within(document.body).findByRole("button", { name: "Change it" }));
    expect(await inside.findByText(SIGN_IN)).not.toBeNull();
    expect(field("MCP address").disabled).toBe(false);
    expect(field("MCP address").value).toBe(TWO);
    expect(isClosed(button("Turn on MCP"))).toBe(true);
    type("MCP address", ONE);
    posts = [{ json: over({ saved: SET_UP }, READY, version(6)) }];
    await press("Turn on MCP");
    expect(sent[1]!.set).toEqual({ [MCP_ENABLED]: "true", [MCP_LIFETIME]: "7" });
  });
});

describe("Turn on under an old sign-in", () => {
  const WHY = "Turning it on now also saves the address or the label, which needs that sign-in.";

  test("is closed too where it would remove the saved address", async () => {
    posts = [{ status: 409, json: { reason: "settings-conflict", error: "Another version is in force." } }];
    const { inside, button } = await card(over({ saved: VALUES, launcher: LAUNCHER }, OFF));
    fireEvent.click(button("Use default for MCP address"));
    gets = [{ json: over({ saved: VALUES, launcher: LAUNCHER }, OFF, { ...version(5), signedInRecently: false }) }];
    fireEvent.click(button("Turn on MCP"));
    fireEvent.click(await within(document.body).findByRole("button", { name: "Change it" }));
    await waitFor(() => expect(described(button("Turn on MCP"))).toContain(WHY));
    expect(button("Turn on MCP").getAttribute("aria-disabled")).toBe("true");
    expect(inside.getByRole("button", { name: "Sign in again" })).not.toBeNull();
    expect(sent).toHaveLength(1);
  });

  test("gives no reason of its own on a page that cannot be changed", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Settings are read-only here." } as const;
    // An address somebody typed before the page was closed.
    const { type, button } = await card(over({}, NOTHING, { readOnly, signedInRecently: false }));
    type("MCP address", TWO);
    expect(described(button("Turn on MCP"))).not.toContain(WHY);
  });
});

describe("what does not succeed", () => {
  test("a refused text stays with its reason, and its field has the keyboard", async () => {
    const problem = "LIBREDB_MCP_URL must use http or https";
    const refusal = { reason: "settings-invalid", error: "Nothing was saved.", problems: { [MCP_ADDRESS]: problem } };
    posts = [{ status: 400, json: refusal }];
    const { type, press, field } = await card(over({}, NOTHING));
    type("MCP address", "ftp://one.test/api/mcp");
    await press("Turn on MCP");
    await waitFor(() => expect(document.activeElement).toBe(field("MCP address")));
    expect(field("MCP address").value).toBe("ftp://one.test/api/mcp");
    expect(described(field("MCP address"))).toContain(problem);
  });

  test("a conflict keeps what was typed", async () => {
    posts = [{ status: 409, json: { reason: "settings-conflict", error: "Another version is in force." } }];
    const { type, press, field, inside } = await card(over({}, NOTHING));
    gets = [{ json: over({}, NOTHING, { record: settingsRecord({ version: 5, by: "b@example.com" }) }) }];
    type("MCP address", TWO);
    await press("Turn on MCP");
    expect(await inside.findByText(/Your text is still here: check it and save again\.$/)).not.toBeNull();
    expect(field("MCP address").value).toBe(TWO);
  });

  test("a page that cannot be changed suggests nothing and offers no switch that works", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Settings are read-only here." } as const;
    const { button, field } = await card(over({}, NOTHING, { readOnly }));
    expect(button("Turn on MCP").disabled).toBe(true);
    expect(described(field("Token label"))).not.toContain("Suggested:");
  });

  test("a refusal after the question gives the keyboard to the refused field", async () => {
    const problem = "LIBREDB_MCP_URL holds a character that cannot be seen.";
    let answer = (_reply: MockFetchResponse) => {};
    posts = [new Promise((resolve) => (answer = resolve))];
    const { type, asked, field, button } = await card(over({ saved: SET_UP }));
    type("MCP address", TWO);
    fireEvent.click((await asked("Save MCP")).getByRole("button", { name: "Change it" }));
    await waitFor(() => expect(document.activeElement).toBe(button("Save MCP")));
    const refusal = { reason: "settings-invalid", error: "Nothing was saved.", problems: { [MCP_ADDRESS]: problem } };
    await act(async () => answer({ status: 400, json: refusal }));
    await waitFor(() => expect(described(field("MCP address"))).toContain(problem));
    expect(document.activeElement).toBe(field("MCP address"));
  });

  test("Turn off says that it waits for the request that runs", async () => {
    let answer = (_reply: MockFetchResponse) => {};
    posts = [new Promise((resolve) => (answer = resolve))];
    const { button, settled } = await card(over({ saved: SET_UP }));
    fireEvent.click(button("Turn off MCP"));
    await waitFor(() => expect(button("Turn off MCP").getAttribute("aria-disabled")).toBe("true"));
    await act(async () => answer({ json: over({ saved: SET_UP }, READY, version(4)) }));
    await settled(1);
    expect(button("Turn off MCP").getAttribute("aria-disabled")).toBe("false");
  });

  test("the switch waits for the request that runs", async () => {
    let answer = (_reply: MockFetchResponse) => {};
    posts = [new Promise((resolve) => (answer = resolve))];
    const { button, settled } = await card(over({}, NOTHING));
    fireEvent.click(button("Turn on MCP"));
    await waitFor(() => expect(button("Turn on MCP").getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(button("Turn on MCP"));
    await act(async () => answer({ json: over({ saved: SET_UP }, READY, version(4)) }));
    await settled(1);
  });
});
