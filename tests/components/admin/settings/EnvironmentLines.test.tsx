/**
 * What Admin, Settings says about the variables that Studio could hold itself
 * (src/components/admin/settings/EnvironmentLines.tsx): which lines can go, which are not copied yet, which stay and why.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { SettingsDraftsProvider } from "@/components/admin/settings/SettingsDrafts";
import { SettingsTab } from "@/components/admin/tabs/SettingsTab";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";
import { mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import {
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

const HEADING = "From the environment into Studio";
const GONE = { stored: "same", problem: null, removable: true } as const;
const ai = { group: "ai" } as const;
const PROVIDER = { ...ai, name: "LLM_PROVIDER", label: "Model provider", value: "openai" } as const;
const ADDRESS = { ...ai, name: "LLM_API_URL", label: "API address", value: "https://api.test/v1" } as const;
const KEY = { ...ai, name: "LLM_API_KEY", label: "API key", secret: true } as const;
const LIMIT = { group: "file-limits", name: UPLOAD, label: "Largest upload", value: "5" } as const;
const KEY_FIRST =
  /^Delete LLM_API_KEY first, or together with LLM_PROVIDER and LLM_API_URL\. If the lines of LLM_PROVIDER and LLM_API_URL are gone while the line of LLM_API_KEY is still there, Studio does not use the saved values\. It could send the key to another server\.$/;

const over = (settings: readonly SettingRow[], more: Partial<SettingsAnswer> = {}) =>
  settingsAnswer({ settings, ...more });

async function page(answer: SettingsAnswer) {
  mockGlobalFetch({ [SETTINGS_PATH]: { json: answer } });
  const view = render(<SettingsTab />, { wrapper: SettingsDraftsProvider });
  await view.findByRole("searchbox");
  return view;
}

async function lines(...args: Parameters<typeof over>) {
  const view = await page(over(...args));
  return { view, region: view.getByRole("region", { name: HEADING }) };
}

/** The names in the block to copy, one from each line. */
const block = (region: HTMLElement) => region.querySelector("pre")?.textContent?.split("\n");

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("the variables Studio could hold", () => {
  test("are no subject where none is set, and where nobody can say what is stored", async () => {
    const view = await page(over(limitRows()));
    expect(view.queryByRole("region", { name: HEADING })).toBeNull();
    cleanup();
    const silent = settingsRecord({ sentence: "The settings store did not answer." });
    const unknown = await page(
      over([settingRow({ ...LIMIT, source: "environment", isSet: true })], { record: silent }),
    );
    expect(unknown.queryByRole("region", { name: HEADING })).toBeNull();
  });

  test("stand above all settings with the steps in their order and what a stop between them means", async () => {
    const { view, region } = await lines([environmentRow(LIMIT)]);
    const all = view.getByRole("heading", { name: "All settings" });
    expect(region.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const steps = within(within(region).getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent?.split(".")[0])).toEqual([
      "Copy the values to Studio",
      "Delete the lines named under Lines that can go, and only those",
      "Restart Studio once",
    ]);
    expect(steps[0].textContent).toBe(
      "Copy the values to Studio. Nothing changes by it, because a line in the environment wins over Studio's store.",
    );
    expect(region.textContent).toContain(
      "Several Studio servers can share one store. A server without these lines uses the copied values at once. Delete the lines of every server and restart them all.",
    );
    expect(region.textContent).toContain("In a container the lines change only with a new container.");
    expect(region.textContent).toContain("Studio's data directory has to be on a volume that lasts");
    expect(region.textContent).toContain("Keep the key somewhere until the model answers.");
    expect(within(region).getByText(/^You can stop after each step and go on another day\./)).not.toBeNull();
  });

  test("a line that can go is named in the block, and the clipboard gets the names one on each line", async () => {
    const { region } = await lines([
      environmentRow({ ...LIMIT, copy: GONE }),
      environmentRow({ ...LIMIT, name: DOWNLOAD, label: "Largest download", copy: GONE }),
    ]);
    expect(block(region)).toEqual([UPLOAD, DOWNLOAD]);
    const written: string[] = [];
    const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: mock(async (text: string) => void written.push(text)) },
    });
    try {
      const button = within(region).getByRole("button", { name: "Copy the names" });
      expect(button.tagName).toBe("BUTTON");
      fireEvent.click(button);
      await waitFor(() => expect(written).toEqual([`${UPLOAD}\n${DOWNLOAD}`]));
    } finally {
      if (before === undefined) Reflect.deleteProperty(navigator, "clipboard");
      else Object.defineProperty(navigator, "clipboard", before);
    }
    expect(within(region).queryByText(/^Delete LLM_API_KEY/)).toBeNull();
    expect(within(region).queryByRole("button", { name: /^Copy all/ })).toBeNull();
  });

  test("the key stands first, with the rule for its line, only beside a line that says where it goes", async () => {
    const all = [PROVIDER, KEY, ADDRESS].map((row) => environmentRow({ ...row, copy: GONE }));
    const { region } = await lines(all);
    expect(block(region)).toEqual(["LLM_API_KEY", "LLM_PROVIDER", "LLM_API_URL"]);
    expect(within(region).getByText(KEY_FIRST)).not.toBeNull();
    cleanup();
    for (const rows of [[KEY], [PROVIDER, ADDRESS]]) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      const { region: part } = await lines(rows.map((row) => environmentRow({ ...row, copy: GONE })));
      expect(within(part).queryByText(/^Delete LLM_API_KEY/)).toBeNull();
      cleanup();
    }
  });

  test("each other line says why it stays", async () => {
    const problem = "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address stays in the environment.";
    const { region } = await lines([
      environmentRow({ ...PROVIDER, copy: { stored: "same" } }),
      environmentRow({ ...ADDRESS, copy: { problem } }),
      environmentRow({ ...KEY, copy: { stored: "other" } }),
      environmentRow({ ...LIMIT, copy: { stored: "same", removable: true } }),
      settingRow({ name: "JWT_SECRET", group: "sign-in", label: "Session secret", source: "environment", isSet: true }),
      settingRow({ name: "HOSTNAME", group: "network", label: "Host" }),
      settingRow({
        name: "NEXT_PUBLIC_X",
        group: "network",
        label: "Built",
        source: "environment",
        isSet: true,
        fixedAtBuild: true,
      }),
    ]);
    const said = (list: string) =>
      within(within(region).getByRole("list", { name: list }))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    expect(block(region)).toEqual([UPLOAD]);
    expect(said("Lines to copy first")).toEqual(["API keyLLM_API_KEYStudio holds another one."]);
    expect(said("Lines that stay")).toEqual([
      "Model providerLLM_PROVIDERCopied. Its line stays until LLM_API_KEY is copied too.",
      `API addressLLM_API_URL${problem}`,
    ]);
    expect(region.textContent).toContain(
      "Studio reads these from the environment alone, also where the system sets them: JWT_SECRET.",
    );
    expect(region.textContent).toContain(
      "Keep every other line too. These lists are about the server that answered this page. Another server can have other lines, and then it has other lists.",
    );
    expect(region.textContent).not.toContain("HOSTNAME");
  });

  test("a line whose value cannot be used is one to correct, and no step is told with nothing to copy or to delete", async () => {
    const number = { kind: "number", min: 1, max: 9, zero: null, unit: "requests" } as const;
    const range = "Type a whole number of requests from 1 to 9.";
    const instead = "Studio uses 120 instead of this value.";
    const bad = { ...LIMIT, control: number, problem: instead, copy: { problem: range } } as const;
    const text = { kind: "text" } as const;
    const { region } = await lines([
      environmentRow(bad),
      environmentRow({ ...bad, name: DOWNLOAD, label: "Largest download", stored: storedValue({ held: "5" }) }),
      environmentRow({
        group: "agent",
        name: "LIBREDB_AGENT_ENABLED",
        label: "Agent",
        control: { kind: "switch" },
        copy: { problem: "Choose true or false." },
      }),
      environmentRow({ ...ADDRESS, control: text, problem: "It is no address.", copy: { problem: "Type one." } }),
      environmentRow({ ...KEY, copy: { problem: "The key is copied together with LLM_API_URL." } }),
      environmentRow({ ...PROVIDER, copy: { problem: "Write it without the space." } }),
    ]);
    const said = (list: string) =>
      within(within(region).getByRole("list", { name: list }))
        .getAllByRole("listitem")
        .map((item) => item.querySelector("p")?.textContent);
    expect(said("Lines to correct")).toEqual([
      `${instead} ${range} Correct the line in the environment, or delete it: the default applies then.`,
      `${instead} ${range} Correct the line in the environment, or delete it: the value saved in Studio applies then.`,
      "Choose true or false. Correct the line in the environment, or delete it: the default applies then.",
      // Without its line the key would go to the default address.
      "It is no address. Correct the line in the environment.",
    ]);
    expect(said("Lines that stay")).toEqual([
      "The key is copied together with LLM_API_URL.",
      "Write it without the space.",
    ]);
    expect(within(region).queryByRole("list", { name: "Steps" })).toBeNull();
    for (const taught of ["You can stop", "In a container", "Studio can keep", "Several Studio servers"]) {
      expect(region.textContent).not.toContain(taught);
    }
  });

  test("where the key's line was left behind, it says what to do and what copying again would do", async () => {
    const saved = (row: typeof PROVIDER | typeof ADDRESS) =>
      settingRow({
        ...row,
        value: null,
        lockedBy: "LLM_API_KEY",
        control: { kind: "text" },
        stored: storedValue({ value: row.value, held: row.value, inForce: false }),
      });
    const key = (stored: SettingRow["stored"]) => environmentRow({ ...KEY, stored, copy: { stored: "other" } });
    const { region } = await lines([saved(PROVIDER), key(storedValue({ inForce: false })), saved(ADDRESS)]);
    const said = within(region).getByText(
      /^LLM_PROVIDER and LLM_API_URL are saved in Studio, and their lines are gone from the environment\./,
    );
    expect(said.textContent).toContain(
      "While the line of LLM_API_KEY is there, Studio uses that key without the saved values.",
    );
    expect(said.textContent).toContain(
      "If you copied the key too, delete the line of LLM_API_KEY. Otherwise put the lines of LLM_PROVIDER and LLM_API_URL back. Then restart Studio.",
    );
    expect(said.textContent).toContain("A copy of the key now removes the saved values.");
    expect(within(region).getByRole("list", { name: "Lines to copy first" }).textContent).toContain(
      "Read the warning above first. A copy of the key removes the saved LLM_PROVIDER and LLM_API_URL.",
    );
    cleanup();
    const unsaved = await lines([saved(PROVIDER), key(null)]);
    const only = within(unsaved.region).getByText(
      /^LLM_PROVIDER is saved in Studio, and its line is gone from the environment\./,
    );
    expect(only.textContent).toContain(
      "To use the saved value with this key, put the line of LLM_PROVIDER back and restart Studio.",
    );
    expect(only.textContent).not.toContain("elete the line of LLM_API_KEY");
  });

  test("the store that may not last is said before the first step, and no value is in the text", async () => {
    const lasts = { id: "not-persistent", sentence: "Saved settings may not survive." } as const;
    const { region } = await lines([environmentRow({ ...ADDRESS, copy: GONE })], { warnings: [lasts] });
    const warning = within(region).getByText(lasts.sentence);
    const steps = within(region).getByRole("list", { name: "Steps" });
    expect(warning.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(region.textContent).not.toContain("api.test");
    cleanup();
    const before = await lines([environmentRow(ADDRESS)], { warnings: [lasts] });
    expect(within(before.region).getByText(lasts.sentence)).not.toBeNull();
  });
});

test("a locked field says that Studio holds the same value, once it does", async () => {
  const row = (copy: SettingRow["copy"]) =>
    limitRows({ saved: { [UPLOAD]: "5" }, environment: { [UPLOAD]: "5" } }).map((limit) =>
      limit.name === UPLOAD ? { ...limit, copy } : limit,
    );
  const view = await page(over(row(GONE)));
  const card = view.getByRole("form", { name: "File limits" });
  const once = `It is used once ${UPLOAD} is gone from the environment.`;
  expect(within(card).getByText(`Studio holds the same value. ${once}`)).not.toBeNull();
  expect(within(card).queryByRole("button", { name: /^Copy/ })).toBeNull();
  cleanup();
  const other = await page(over(row({ stored: "other", problem: null, removable: false })));
  expect(other.getByText(`"5" is saved here. ${once}`)).not.toBeNull();
});

test("a locked field names the saved value, unless it is the same or not shown, and says when it is used", async () => {
  const once = "LLM_API_KEY and LLM_PROVIDER are gone from the environment";
  for (const [stored, side, start] of [
    ["same", { held: "openai" }, "Studio holds the same value."],
    ["other", { held: "openai" }, '"OpenAI (openai)" is saved here.'],
    ["other", { heldLeftOut: "its value cannot be used." }, "Another value is saved here."],
  ] as const) {
    const saved = storedValue({ ...side, inForce: false, usedOnce: once });
    const row = environmentRow({ ...PROVIDER, copy: { stored }, stored: saved });
    // oxlint-disable-next-line no-await-in-loop -- one page after the other.
    const view = await page(over([row]));
    expect(
      within(view.getByRole("form", { name: "AI model" })).getByText(`${start} It is used once ${once}.`),
    ).not.toBeNull();
    cleanup();
  }
});
