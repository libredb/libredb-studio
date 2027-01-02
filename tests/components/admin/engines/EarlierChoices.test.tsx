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

/** The page over `shown`, or over one answer after the other with the last repeated. A way back reads once before it. */
async function page(shown: EnginesAnswer | readonly MockFetchResponse[], replies: readonly MockFetchResponse[] = []) {
  const sent: unknown[] = [];
  const reads = Array.isArray(shown) ? [...shown] : [{ json: shown }];
  mockGlobalFetch({
    "/api/admin/engines": async (request) => {
      if (request.method === "GET") return reads.length > 1 ? reads.shift() : reads[0];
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
    await waitFor(() => expect(document.activeElement).toBe(button));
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

  test("is asked over what the server holds then: a connection made after the page was read is named", async () => {
    const stored = [...connections.stored, ...storedConnections("kafka", 1, "zoe")];
    const now = answer({ connections: { ...connections, stored } });
    const { view, press } = await page([{ json: answer() }, { json: now }]);
    await press("Go back to version 2");
    const dialog = await view.findByRole("alertdialog");
    expect(said(dialog)).toContain("5 connections stop opening.");
    expect(said(dialog)).toContain("zoekafka 1 (Kafka)");
  });

  test("to a version that is the newest by then asks nothing, and the keyboard goes to the heading", async () => {
    const now = answer({ ...savedVersion(4), history: [line(4), line(3), line(2), line(1)] });
    const { view, press, region, offered } = await page([{ json: answer() }, { json: now }]);
    await press("Go back to version 2");
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(offered()).toEqual(["Go back to before version 1"]);
    expect(document.activeElement).toBe(within(region()).getByRole("heading", { name: "Earlier choices" }));
  });

  test("first settles a save nobody answered", async () => {
    const quiet = { connections: { stored: [], unreadable: [], seeded: [], unreadableSources: [] } };
    const saved = answer({ ...quiet, ...savedVersion(4), rows: [rows[0], unusedRow("hive", { saved: true })] });
    const silent = { status: 503, json: { error: "The server store did not answer.", reason: "x" } };
    const before = { json: answer(quiet) };
    const { view, press, sent } = await page([before, before, silent, { json: saved }], [{ status: 504, text: "-" }]);
    fireEvent.click(view.getByRole("checkbox", { name: "Hive" }));
    await press("Save");
    expect(view.getByText(/^Studio cannot tell whether the choice was saved/)).not.toBeNull();
    await press("Go back to version 1");
    // The save was there after all, and the way back is asked over it.
    expect(view.getByText(/^Version 4 is saved\./)).not.toBeNull();
    const dialog = await view.findByRole("alertdialog", { name: "Go back to version 1?" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(sent).toEqual([
      { from: 3, inUse: ["@x/kafka", "@x/hive"] },
      { from: 4, restore: 1 },
    ]);
  });

  test("before which the page cannot be read again asks nothing and says why", async () => {
    const silent = { status: 503, json: { error: "The server store did not answer.", reason: "x" } };
    const { view, press, region, sent } = await page([{ json: answer() }, silent]);
    await press("Go back to version 2");
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(
      within(region()).getByText("The engines could not be read again: The server store did not answer."),
    ).not.toBeNull();
    expect(sent).toEqual([]);
  });

  test("where a list cannot be read and no known connection stops, says what stops all the same", async () => {
    const unread = { stored: [], unreadable: ["eve"], seeded: [], unreadableSources: [] };
    const { view, press } = await page(answer({ connections: unread }));
    await press("Go back to version 2");
    const dialog = await view.findByRole("alertdialog", { name: "Go back to version 2?" });
    expect(said(dialog)).toContain(
      "Goes out of use: Kafka.A connection of an engine that goes out of use no longer opens after the next restart.",
    );
    expect(said(dialog)).toContain("The connections of eve could not be read.");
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
    const button = await press("Go back to version 1");
    const dialog = await view.findByRole("alertdialog");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Go back" })));
    expect(within(region()).getByText(/^Not saved\./).textContent).toContain("bob saved version 4");
    // The dialog gives the keyboard back a moment after it has closed.
    await waitFor(() => expect(document.activeElement).toBe(button));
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
    const dialog = await view.findByRole("alertdialog");
    expect(said(dialog)).toContain("The engines in use stay as they are.");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
    // This server still runs the version before it, without Hive.
    await press("Go back to before version 1");
    expect(said(await view.findByRole("alertdialog"))).toContain("Comes into use: Hive.");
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
