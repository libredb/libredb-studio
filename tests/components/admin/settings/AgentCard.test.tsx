/**
 * The card of the agent on Admin, Settings (src/components/admin/settings/AgentCard.tsx) with its fields: whether the
 * agent works or the one thing in its way, what a switch does before it is saved, and what holds the agent off.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import { customConnectionsAllowed } from "@/lib/config/custom-connections";
import {
  ACCESS_REVIEW_HOLD_SENTENCE,
  GOVERNANCE_HOLD_SENTENCE,
  SIGN_IN_MODE_HOLD_SENTENCE,
} from "@/lib/own-connections/sentences";
import type { SettingRow, SettingsAnswer, SettingsSave } from "@/lib/settings/answer";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
  agentRows,
  type Limits,
  limitRows,
  modelRows,
  SETTINGS_PATH,
  settingRow,
  settingsAnswer,
  settingsRecord,
} from "../../../helpers/settings-answer";

const AGENT = "LIBREDB_AGENT_ENABLED";
const OWN = "LIBREDB_AI_ON_USER_CONNECTIONS";
const TIMEOUT = "AGENT_MODEL_TURN_TIMEOUT_MS";
const LABELS = ["Agent", "AI on users' connections", "Conversation context", "Model call timeout"] as const;
const READY = { on: true, sentence: null };
const SEEN_LATER = "People who have Studio open see the change to the agent after they load the page again.";

const over = (agent: Limits | readonly SettingRow[] = {}, more: Partial<SettingsAnswer> = {}) =>
  settingsAnswer({
    settings: [...("map" in agent ? agent : agentRows(agent)), ...modelRows(), ...limitRows()],
    ...more,
  });
const off = (sentence: string | null, ai: SettingsAnswer["states"]["ai"] = READY) => ({
  states: { ai, agent: { on: false, sentence }, mcp: { on: false, sentence: null } },
});
const version = (number: number) => ({ record: settingsRecord({ version: number }) });

let sent: SettingsSave[];
let reply: MockFetchResponse;

async function card(answer: SettingsAnswer) {
  mockGlobalFetch({
    [SETTINGS_PATH]: async (request) => {
      if (request.method !== "POST") return { json: answer };
      sent.push((await request.json()) as SettingsSave);
      return reply;
    },
  });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  const form = await view.findByRole("form", { name: "Agent" });
  const inside = within(form);
  const field = (label: string) => inside.getByLabelText(label) as HTMLInputElement;
  const choose = async (label: string, option: string) => {
    fireEvent.keyDown(field(label), { key: "ArrowDown" });
    fireEvent.click(await view.findByRole("option", { name: option }));
    await waitFor(() => expect(view.queryByRole("option")).toBeNull());
  };
  const submit = async () => {
    const before = sent.length;
    fireEvent.submit(form);
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    await waitFor(() => expect(form.querySelector(".animate-spin")).toBeNull());
  };
  const state = () => form.querySelector("h3 + p")?.textContent;
  return { view, form, inside, field, choose, submit, state };
}

/** What a screen reader reads after the name of the field. */
function described(field: HTMLElement): string {
  const ids = field.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? `(no element ${id})`).join("\n");
}

beforeEach(() => {
  sent = [];
  reply = { json: over({}, version(4)) };
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("the card", () => {
  test("stands behind the AI model with its four fields in the order the keyboard takes", async () => {
    const { view, form, inside } = await card(over());
    expect(view.getAllByRole("form").map((one) => one.getAttribute("aria-labelledby"))).toEqual([
      "settings-card-ai",
      "settings-card-agent",
      "settings-card-file-limits",
    ]);
    expect([...form.querySelectorAll("label")].map((label) => label.textContent)).toEqual([...LABELS]);
    const stops = [...form.querySelectorAll<HTMLElement>("button, input, a")].filter((one) => one.tabIndex >= 0);
    expect(stops.map((stop) => stop.id || stop.getAttribute("aria-label"))).toEqual([
      ...[AGENT, OWN, "LIBREDB_AGENT_THREAD_CONTEXT", TIMEOUT].map((name) => `setting-${name}`),
      "Save Agent",
    ]);
    expect(inside.queryByRole("switch")).toBeNull();
  });

  test("leaves the other settings of its group to the table", async () => {
    const other = settingRow({ name: "AGENT_MODEL_TUNING_PATH", group: "agent", label: "Model tuning file" });
    const { view, inside } = await card(over([...agentRows(), other]));
    expect(inside.queryByText("Model tuning file")).toBeNull();
    const table = within(view.getByRole("table", { name: "Agent" }));
    expect(table.getByText("Model tuning file").closest("tr")?.querySelector("a")).toBeNull();
    expect(table.getAllByRole("link", { name: "Change it under Agent" })).toHaveLength(4);
  });

  test("a switch says its default, On and Off", async () => {
    const { view, field } = await card(over({ saved: { LIBREDB_AGENT_THREAD_CONTEXT: "false" } }));
    expect(LABELS.slice(0, 3).map((label) => field(label).textContent)).toEqual(["Default: On", "Default: Off", "Off"]);
    fireEvent.keyDown(field("Agent"), { key: "ArrowDown" });
    expect((await view.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Default: On",
      "On",
      "Off",
    ]);
  });

  test("the wait says its unit and its bounds in words", async () => {
    const { field } = await card(over({ saved: { [TIMEOUT]: "150000" } }));
    const words = described(field("Model call timeout"));
    expect(words).toContain("150000 milliseconds, 2 minutes 30 seconds");
    expect(words).toContain("Default: 90000 milliseconds, 1 minute 30 seconds");
    expect(words).toContain("From 1 to 179999 milliseconds.");
  });
});

describe("the first line", () => {
  test("the agent works", async () => {
    expect((await card(over())).state()).toBe("Ready. Everybody who signs in can ask the agent.");
  });

  test("a missing model leads to its card, whose sentence is not repeated", async () => {
    const lacks = "Gemini API key is required.";
    const { view, form, state } = await card(
      over({}, off(`${lacks} An administrator sets it on Admin, Settings.`, { on: false, sentence: lacks })),
    );
    expect(state()).toBe("The agent does not run, because the AI model is not ready. Go to AI model");
    const link = within(form).getByRole("link", { name: "Go to AI model" });
    expect(view.container.querySelector(link.getAttribute("href") ?? "")?.textContent).toBe("AI model");
    expect(view.getAllByText(new RegExp(lacks))).toHaveLength(1);
  });

  test("the switch is off: saved here, in the environment, and on a page that cannot be changed", async () => {
    const saved = await card(over({ saved: { [AGENT]: "false" } }, off(null)));
    expect(saved.state()).toBe("The agent is off. Choose On and save to turn it on.");
    saved.view.unmount();
    const variable = await card(over({ environment: { [AGENT]: "false" } }, off(null)));
    expect(variable.state()).toBe("The agent is off: the environment of the server switches it off.");
    expect(variable.field("Agent").disabled).toBe(true);
    expect(described(variable.field("Agent"))).toContain(`Set by ${AGENT} in the environment.`);
    variable.view.unmount();
    const record = settingsRecord({ state: "refused", version: 4, heldVersion: 3 });
    const closed = await card(over({ saved: { [AGENT]: "false" } }, { ...off(null), record }));
    expect(closed.state()).toBe("The agent is off.");
  });

  test("a context window that is too small is said with the way to it", async () => {
    const small = "LLM_CONTEXT_WINDOW is set to 16,383 tokens. The agent starts at 16,384.";
    const { state } = await card(over({}, off(small)));
    expect(state()).toBe(`The agent does not run: ${small} Go to AI model`);
  });

  test("a context window whose field says what is wrong is only named", async () => {
    const problem = 'LLM_CONTEXT_WINDOW is "32k". It has to be a whole number.';
    const rows = modelRows().map((row) => (row.name === "LLM_CONTEXT_WINDOW" ? { ...row, problem } : row));
    const { state } = await card(settingsAnswer({ settings: [...rows, ...agentRows()], ...off(problem) }));
    expect(state()).toBe("The agent does not run, because of the value of Context window. Go to AI model");
  });

  test("anything else is said as the server says it, as a sentence", async () => {
    const { state } = await card(over({}, off("the agent's durable ledger cannot be written at /x")));
    expect(state()).toBe("The agent does not run: the agent's durable ledger cannot be written at /x.");
  });

  test("a switch whose stored value is not known says it at its field alone", async () => {
    const problem = `The stored value of ${AGENT} cannot be used. An administrator can change it on Admin, Settings.`;
    const rows = agentRows({ saved: { [AGENT]: "maybe" } }).map((row): SettingRow =>
      row.name === AGENT ? { ...row, source: "unknown", value: null, problem } : row,
    );
    const { state, field, form, choose, submit } = await card(over(rows, off(problem)));
    expect(state()).toBe("The agent does not run. Its switch below says why.");
    expect(form.textContent?.split(problem)).toHaveLength(2);
    expect(field("Agent").textContent).toBe("maybe");
    expect(field("Agent").disabled).toBe(false);
    await choose("Agent", "On");
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: { [AGENT]: "true" }, unset: [] }]);
  });
});

describe("what holds the agent off", () => {
  /** As the server answers it: the variable of the hold keeps the switch out of force, and what is saved stays shown. */
  const held = (hold: string, limits: Limits = {}) => {
    const lockedBy = hold.split(" ")[0]!;
    const rows = agentRows(limits).map((row) => (row.name === AGENT ? { ...row, lockedBy, problem: `${hold}.` } : row));
    return over(rows, off(hold));
  };

  test.each([[GOVERNANCE_HOLD_SENTENCE], [ACCESS_REVIEW_HOLD_SENTENCE], [SIGN_IN_MODE_HOLD_SENTENCE]])(
    "closes both switches and is said once: %s",
    async (hold) => {
      const { view, state, field, inside } = await card(held(hold));
      expect(state()).toBe("The agent does not run. Its switch below says why.");
      expect(described(field("Agent"))).toContain(`${hold}.`);
      expect(described(field("AI on users' connections"))).toContain("Without effect while the agent is held off.");
      expect(LABELS.map((label) => field(label).disabled)).toEqual([true, true, false, false]);
      expect(inside.queryByRole("button", { name: /^Remove it/ })).toBeNull();
      const words = view.getAllByRole("form")[1]?.textContent;
      expect(words?.split(hold)).toHaveLength(2);
      expect(words).not.toContain("Set by");
      expect(field("Agent").textContent).toBe("Default: On");
    },
  );

  test("a value saved behind it can be removed", async () => {
    const { inside, field } = await card(held(ACCESS_REVIEW_HOLD_SENTENCE, { saved: { [AGENT]: "false" } }));
    expect(field("Agent").textContent).toBe("Off");
    expect(inside.getByText("What is saved here is used once nothing holds the agent off.")).not.toBeNull();
    expect(inside.queryByText(/Another value is saved here/)).toBeNull();
    expect(inside.getAllByRole("button", { name: /^Remove it/ })).toHaveLength(1);
    reply = { json: { ...held(ACCESS_REVIEW_HOLD_SENTENCE), ...version(4) } };
    const button = inside.getByRole("button", { name: "Remove it: the saved value of Agent" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [AGENT] }]));
    // The field is closed, so the heading of the card takes the keyboard.
    await waitFor(() => expect(document.activeElement?.id).toBe("settings-card-agent"));
  });
});

describe("a switch before it is saved", () => {
  test("the agent off says what becomes of a question, in a region that was there before", async () => {
    const { field, choose, submit, inside } = await card(over());
    const region = inside.getByLabelText("Agent").closest(".p-4")?.querySelector("[aria-live]");
    expect(region?.textContent).toBe("");
    await choose("Agent", "Off");
    expect(region?.textContent).toBe(
      "Once saved, a question under way ends before its next request to the model or its next session on the database, what was answered stays, and everybody has the agent back when it is on again.",
    );
    expect(described(field("Agent"))).toContain("Once saved, a question under way ends");
    reply = { json: over({ saved: { [AGENT]: "false" } }, { ...version(4), ...off(null) }) };
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: { [AGENT]: "false" }, unset: [] }]);
    expect(region?.textContent).toBe("");
    expect(inside.getByText(SEEN_LATER).closest("[aria-live]")?.textContent).toStartWith("Saved. Version 4");
  });

  test("the agent on, and a choice that changes nothing, say nothing", async () => {
    const first = await card(over());
    await first.choose("Agent", "On");
    expect(described(first.field("Agent"))).not.toContain("Once saved");
    first.view.unmount();
    const { choose, field, submit } = await card(over({ saved: { [AGENT]: "false" } }, off(null)));
    await choose("Agent", "Default: On");
    expect(described(field("Agent"))).not.toContain("Once saved");
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [AGENT] }]);
  });

  test("AI on people's connections says what it opens and what goes to the model", async () => {
    const { choose, field } = await card(over());
    await choose("AI on users' connections", "On");
    const words = described(field("AI on users' connections"));
    expect(words).toContain("each for its owner alone");
    expect(words).toContain("names from the schema and, with Can read data, rows.");
  });

  test.each(["Off", "Default: Off"])("AI on people's connections says what it ends: %s", async (option) => {
    const { choose, field } = await card(over({ saved: { [OWN]: "true" } }));
    await choose("AI on users' connections", option);
    expect(described(field("AI on users' connections"))).toContain(
      "Once saved, the agent and MCP leave these connections alone",
    );
  });
});

describe("connections of people's own that this server does not open", () => {
  const NAME = "ALLOW_CUSTOM_CONNECTIONS";
  const HINT =
    "Without effect while ALLOW_CUSTOM_CONNECTIONS is off, because nobody can use a connection of their own.";
  const saved = process.env[NAME];
  afterEach(() => {
    if (saved === undefined) delete process.env[NAME];
    else process.env[NAME] = saved;
  });
  const allow = (value: string | null, isSet = value !== null) =>
    over([...agentRows(), settingRow({ name: NAME, group: "policy", label: "Connections of users", value, isSet })]);

  test.each([null, "false", " OFF ", "'no'", "0", "maybe", "true", "On", '""'])(
    "is said at the switch where the reader of the variable says off: %p",
    async (value) => {
      if (value === null) delete process.env[NAME];
      else process.env[NAME] = value;
      const { field, choose } = await card(allow(value));
      const own = () => described(field("AI on users' connections"));
      expect(own().includes(HINT)).toBe(!customConnectionsAllowed());
      await choose("AI on users' connections", "On");
      expect(own().includes("Once saved, the agent may use")).toBe(customConnectionsAllowed());
    },
  );

  test("is said for a value that is not shown, which no reader takes for on", async () => {
    const { field } = await card(allow(null, true));
    expect(described(field("AI on users' connections"))).toContain(HINT);
  });
});

describe("a save", () => {
  test("of the wait alone says nothing about people who have Studio open", async () => {
    const { field, submit, inside } = await card(over());
    fireEvent.change(field("Model call timeout"), { target: { value: "120000" } });
    reply = { json: over({ saved: { [TIMEOUT]: "120000" } }, version(4)) };
    await submit();
    expect(inside.getByText("Saved. Version 4 is in force.")).not.toBeNull();
    expect(inside.queryByText(SEEN_LATER)).toBeNull();
  });

  test("that is refused keeps the text and gives the keyboard to its field", async () => {
    const { field, submit } = await card(over());
    const problem = "Type a whole number of milliseconds from 1 to 179999.";
    fireEvent.change(field("Model call timeout"), { target: { value: "180000" } });
    reply = {
      status: 400,
      json: { error: "Nothing was saved.", reason: "settings-invalid", problems: { [TIMEOUT]: problem } },
    };
    field("Model call timeout").focus();
    await submit();
    expect(described(field("Model call timeout"))).toStartWith(`What Model call timeout does.\n${problem}`);
    expect(field("Model call timeout").value).toBe("180000");
    expect(document.activeElement).toBe(field("Model call timeout"));
  });

  test("using the default empties the field and waits for Save", async () => {
    const { field, inside, submit } = await card(over({ saved: { [TIMEOUT]: "150000" } }));
    fireEvent.click(inside.getByRole("button", { name: "Use default for Model call timeout" }));
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(field("Model call timeout"));
    await submit();
    expect(sent).toEqual([{ baseVersion: 3, set: {}, unset: [TIMEOUT] }]);
  });

  test("is not possible on a read-only page, whose fields are closed", async () => {
    const readOnly = { reason: "settings-local-storage", sentence: "Settings are read-only here." } as const;
    const { field, inside } = await card(over({}, { readOnly }));
    expect(LABELS.map((label) => field(label).disabled)).toEqual([true, true, true, true]);
    expect((inside.getByRole("button", { name: "Save Agent" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
