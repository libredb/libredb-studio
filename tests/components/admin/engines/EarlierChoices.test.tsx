/** The earlier choices of engines, the way back to them, and the question before connections stop opening. */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { EarlierChoices } from "@/components/admin/engines/EarlierChoices";
import { EnginesCard } from "@/components/admin/engines/EnginesCard";
import { EngineTicksProvider } from "@/components/admin/engines/EngineTicks";
import { useEngines } from "@/hooks/use-engines";
import type { EnginesAnswer, EngineVersion } from "@/lib/provider-install/engines-answer-types";
import {
  AT,
  copy,
  engineRow,
  enginesAnswer,
  savedVersion,
  storedConnections,
  unusedRow,
} from "../../../helpers/engines-page-ui";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";

const line = (version: number, extra: Partial<Extract<EngineVersion, { author: string }>> = {}): EngineVersion => ({
  version,
  action: "choose",
  author: "ann@example.com",
  createdAt: AT,
  engines: 1,
  added: [],
  removed: [],
  from: null,
  back: { comes: [], goes: [] },
  ...extra,
});

const connections = {
  stored: [...storedConnections("kafka", 2), ...storedConnections("kafka", 1, "bob")],
  unreadable: ["eve"],
  seeded: [{ id: "s1", name: "Events", engine: "kafka" }],
  unreadableSources: [],
};
const rows = [engineRow("kafka", { saved: true }), unusedRow("hive", { saved: false })];
const answer = (extra: Partial<EnginesAnswer> = {}) =>
  enginesAnswer(rows, {
    ...savedVersion(3),
    connections,
    copies: [copy("studio-0", { version: 3 })],
    history: [
      line(3, { removed: ["Hive"] }),
      line(2, { engines: 1, added: ["Hive"], removed: ["Kafka"], back: { comes: ["hive"], goes: ["kafka"] } }),
      line(1, { engines: 2, back: { comes: ["hive"], goes: [] } }),
    ],
    ...extra,
  });

async function page(shown: EnginesAnswer, replies: readonly MockFetchResponse[] = []) {
  const sent: unknown[] = [];
  mockGlobalFetch({
    "/api/admin/engines": async (request) => {
      if (request.method === "GET") return { json: shown };
      sent.push(await request.json());
      return replies[sent.length - 1];
    },
  });
  function Page() {
    const engines = useEngines();
    return (
      <>
        <EnginesCard engines={engines} />
        <EarlierChoices engines={engines} />
      </>
    );
  }
  const view = render(<Page />, { wrapper: EngineTicksProvider });
  await waitFor(() => expect(view.queryByText("Reading the engines...")).toBeNull());
  const region = () => view.getByRole("region", { name: "Earlier choices" });
  return {
    view,
    sent,
    region,
    offered: () =>
      within(region())
        .queryAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    press: async (name: string) => {
      const button = view.getByRole("button", { name });
      button.focus();
      await act(async () => fireEvent.click(button));
      return button;
    },
  };
}

const said = (dialog: HTMLElement) => dialog.textContent ?? "";

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("the list", () => {
  test("is not there before the first choice", async () => {
    const { view } = await page(answer({ ...{ newest: 0, saved: null }, history: [] }));
    expect(view.queryByRole("region", { name: "Earlier choices" })).toBeNull();
  });

  test("says what each version has in use, by whom and when, and ends with the time before the first", async () => {
    const { region, offered } = await page(answer());
    const items = within(region()).getAllByRole("listitem");
    const time = new Date(AT).toLocaleString();
    expect(items.map((item) => item.textContent)).toEqual([
      `Version 31 engine. Hive removed.ann@example.com, ${time}`,
      `Version 21 engine. Hive added. Kafka removed.ann@example.com, ${time}Go back`,
      `Version 1Every engine.ann@example.com, ${time}Go back`,
      "Before version 1Every engine.Go back",
    ]);
    expect(offered()).toEqual(["Go back to version 2", "Go back to version 1", "Go back to before version 1"]);
  });

  test("names a version that cannot be read, without a way back to it", async () => {
    const { region, offered } = await page(answer({ history: [line(3), { version: 2, unreadable: true }] }));
    expect(within(region()).getByText("Version 2 cannot be read.")).not.toBeNull();
    expect(offered()).toEqual(["Go back to before version 1"]);
  });

  test("under the variable says what applies without it, and offers nothing", async () => {
    const access = { writable: false, reason: "variable", savesWithout: true } as const;
    const { region, offered } = await page(answer({ access, copies: [] }));
    expect(
      within(region()).getByText("Version 3 applies again when LIBREDB_ENABLED_PROVIDERS is removed."),
    ).not.toBeNull();
    expect(offered()).toEqual([]);
    cleanup();
    const other = await page(answer({ access: { ...access, savesWithout: false }, copies: [] }));
    expect(other.view.queryByText(/applies again/)).toBeNull();
  });
});

describe("going back", () => {
  test("says what changes and which connections stop, by person, and saves it as a new version", async () => {
    const after = answer({
      ...savedVersion(4),
      copies: [copy("studio-0", { version: 3, waits: true })],
      rows: [engineRow("kafka", { saved: false }), unusedRow("hive", { saved: true })],
    });
    const { view, press, sent, region } = await page(answer(), [{ json: after }]);
    const button = await press("Go back to version 2");
    const dialog = await view.findByRole("alertdialog", { name: "Go back to version 2?" });
    expect(said(dialog)).toContain("Comes into use: Hive. Goes out of use: Kafka.");
    expect(said(dialog)).toContain("4 connections stop opening.After the next restart they no longer open.");
    const people = [...dialog.querySelectorAll("dt")].map((name) => [name.textContent, name.nextSibling?.textContent]);
    expect(people).toEqual([
      ["ann@example.com", "kafka 1 (Kafka), kafka 2 (Kafka)"],
      ["bob", "kafka 1 (Kafka)"],
      ["Set up by the operator", "Events (Kafka)"],
    ]);
    expect(said(dialog)).toContain("The connections of eve could not be read.");
    expect(said(dialog)).toContain("Connections kept in a browser are not counted.");
    expect(document.activeElement?.textContent).toBe("Cancel");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(sent).toEqual([{ from: 3, restore: 2 }]);
    const live = region().querySelector("[aria-live]");
    expect(live?.textContent).toBe("Version 4 is saved. Restart Studio to apply it; until then version 3 is in use.");
    expect(document.activeElement).toBe(button);
  });

  test("gives the keyboard to the heading where its own button is gone with the answer", async () => {
    const after = answer({ ...savedVersion(4), history: [line(4), line(3), line(2)] });
    const { view, press, region } = await page(answer(), [{ json: after }]);
    await press("Go back to version 2");
    const dialog = await view.findByRole("alertdialog");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(view.queryByRole("button", { name: "Go back to version 2" })).toBeNull();
    expect(document.activeElement).toBe(within(region()).getByRole("heading", { name: "Earlier choices" }));
  });

  test("to every engine stops nothing and lists no connection; Cancel gives the keyboard back", async () => {
    const { view, press, sent } = await page(answer());
    const button = await press("Go back to before version 1");
    const dialog = await view.findByRole("alertdialog", { name: "Go back to every engine?" });
    expect(said(dialog)).toBe("Go back to every engine?Comes into use: Hive.CancelGo back");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(sent).toEqual([]);
  });

  test("warns of ticks that are not saved, and drops them", async () => {
    const after = answer({ ...savedVersion(4), rows: [rows[0], unusedRow("hive", { saved: true })] });
    const { view, press } = await page(answer(), [{ json: after }]);
    fireEvent.click(view.getByRole("checkbox", { name: "Hive" }));
    await press("Go back to version 1");
    const dialog = await view.findByRole("alertdialog");
    expect(said(dialog)).toContain("What you ticked and did not save is lost.");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(view.getByRole("checkbox", { name: "Hive" }).getAttribute("aria-checked")).toBe("true");
    expect(view.getByText("No change.")).not.toBeNull();
  });

  test("that is refused says so beside the list, and the ticks stay", async () => {
    const error = "No engine of version 2 can be used on this server.";
    const { view, press, region } = await page(answer(), [{ status: 400, json: { error, reason: "choice-empty" } }]);
    fireEvent.click(view.getByRole("checkbox", { name: "Hive" }));
    await press("Go back to version 2");
    const dialog = await view.findByRole("alertdialog");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(within(region()).getByText(`Not saved: ${error}`)).not.toBeNull();
    expect(view.getByText("2 of 2 engines ticked. 1 comes into use.")).not.toBeNull();
  });

  test("over somebody else's choice is read again there", async () => {
    const newest = { version: 4, author: "bob", createdAt: AT };
    const moved = { status: 409, json: { error: "moved", reason: "choice-moved", newest } };
    const { view, press, region } = await page(answer(), [moved]);
    await press("Go back to version 1");
    const dialog = await view.findByRole("alertdialog");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(within(region()).getByText(/^Not saved\./).textContent).toContain("bob saved version 4");
    await press("Load again");
    expect(view.queryByText(/^Not saved/)).toBeNull();
    expect(document.activeElement).toBe(view.getByRole("heading", { name: "Earlier choices" }));
  });

  test("is the way out of a newest version that cannot be read, whatever it changes", async () => {
    const access = { writable: false, reason: "choice-unreadable" } as const;
    const unread = answer({
      access,
      saved: null,
      newest: 4,
      history: [{ version: 4, unreadable: true }, line(3, { back: { comes: [], goes: [] } })],
    });
    const { view, offered, press } = await page(unread);
    expect(offered()).toEqual(["Go back to version 3", "Go back to before version 1"]);
    await press("Go back to version 3");
    expect(said(await view.findByRole("alertdialog"))).toContain("The engines in use stay as they are.");
  });
});

describe("a save that stops connections", () => {
  test("asks first and names them; Cancel saves nothing and gives the keyboard back to Save", async () => {
    const { view, press, sent } = await page(answer());
    fireEvent.click(view.getByRole("checkbox", { name: /^Kafka/ }));
    fireEvent.click(view.getByRole("checkbox", { name: "Hive" }));
    const save = await press("Save");
    const dialog = await view.findByRole("alertdialog", { name: "4 connections stop opening" });
    expect(document.activeElement?.textContent).toBe("Cancel");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    await waitFor(() => expect(document.activeElement).toBe(save));
    expect(sent).toEqual([]);
  });
});
