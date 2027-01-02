/** The choice of engines on Admin, Engines (src/components/admin/engines/EnginesCard.tsx, src/hooks/use-engines.ts). */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { EnginesCard } from "@/components/admin/engines/EnginesCard";
import { EngineTicksProvider } from "@/components/admin/engines/EngineTicks";
import { useEngines } from "@/hooks/use-engines";
import { onSessionEnded } from "@/lib/config/base-path";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import {
  AT,
  copy,
  engineOfRow,
  engineRow,
  enginesAnswer,
  savedVersion,
  storedConnections,
  unusedRow,
} from "../../../helpers/engines-page-ui";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";

const noConnections = { stored: [], unreadable: [], seeded: [], unreadableSources: [] };
const connected = { ...noConnections, stored: storedConnections("kafka", 2) };
const kafka = engineRow("kafka", { proposed: true, engines: [engineOfRow("kafka", { products: ["Redpanda"] })] });
const lite = engineRow("lite", { proposed: true, samples: true });
const hive = engineRow("hive");
const first = enginesAnswer([hive, kafka, lite], { connections: connected });

/** Version 4 with Kafka in use, running. */
const chosen = (extra: Partial<EnginesAnswer> = {}) =>
  enginesAnswer([unusedRow("hive", { saved: false }), { ...kafka, saved: true }], {
    ...savedVersion(4),
    connections: connected,
    copies: [copy("studio-0", { version: 4 })],
    ...extra,
  });
/** The same after Hive was saved too: it waits for the restart. */
const savedFive = (extra: Partial<EnginesAnswer> = {}) =>
  enginesAnswer([unusedRow("hive", { saved: true }), { ...kafka, saved: true }], {
    ...savedVersion(5),
    connections: connected,
    copies: [copy("studio-0", { version: 4, waits: true })],
    ...extra,
  });

type Reply = MockFetchResponse | (() => MockFetchResponse | Promise<MockFetchResponse>);
const down = (error: string, extra = {}) => ({
  status: 503,
  json: { error, reason: "engines-store-unavailable", ...extra },
});

/** The page over the replies of its reads, the last of them repeated, and of its saves. */
async function page(reads: readonly Reply[], saves: readonly Reply[] = []) {
  const sent: unknown[] = [];
  const count = { reads: 0 };
  const answerWith = (reply: Reply) => (typeof reply === "function" ? reply() : reply);
  mockGlobalFetch({
    "/api/admin/engines": async (request) => {
      if (request.method === "GET") return answerWith(reads[Math.min(count.reads++, reads.length - 1)]);
      sent.push(await request.json());
      return answerWith(saves[sent.length - 1]);
    },
  });
  function Page() {
    const engines = useEngines();
    return (
      <>
        <EnginesCard engines={engines} />
        <output>{engines.changes}</output>
      </>
    );
  }
  const view = render(<Page />, { wrapper: EngineTicksProvider });
  await waitFor(() => expect(view.queryByText("Reading the engines...")).toBeNull());
  const save = () => view.getByRole("button", { name: "Save" });
  return {
    view,
    sent,
    requests: () => ({ reads: count.reads, saved: view.getByRole("status").textContent }),
    save,
    card: () => view.getByRole("region", { name: "Engines" }),
    box: (name: RegExp | string) => view.getByRole("checkbox", { name }),
    press: async (name: string) => {
      const button = view.getByRole("button", { name });
      button.focus();
      await act(async () => fireEvent.click(button));
    },
    isOff: () => save().getAttribute("aria-disabled") === "true",
  };
}

const states = (region: HTMLElement) =>
  within(region)
    .getAllByRole("checkbox")
    .map((box) => [box.closest("label")?.textContent, box.getAttribute("aria-checked")]);

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("before anybody chose", () => {
  test("says that every engine is in use and ticks those of the connections and the samples", async () => {
    const { card, isOff } = await page([{ json: first }]);
    expect(within(card()).getByText(/^Every engine is in use\. Tick the ones you need/)).not.toBeNull();
    expect(states(within(card()).getByRole("region", { name: "Ticked for you" }))).toEqual([
      ["Kafka 2 connections", "true"],
      ["Lite sample", "true"],
    ]);
    expect(states(within(card()).getByRole("region", { name: "Every other engine" }))).toEqual([["Hive", "false"]]);
    expect(within(card()).getByText("2 of 3 engines ticked. 1 goes out of use.")).not.toBeNull();
    expect(isOff()).toBe(false);
  });

  test("names the lists it could not read beside the proposal, and above where it proposes nothing", async () => {
    const connections = { ...noConnections, unreadable: ["bob"] };
    const proposing = await page([{ json: enginesAnswer([hive, kafka], { connections }) }]);
    const group = proposing.view.getByRole("region", { name: "Ticked for you" });
    const text = "The connections of bob could not be read, so their engines may be missing here.";
    expect(within(group).getByText(text)).not.toBeNull();
    expect(proposing.view.getAllByText(text)).toHaveLength(1);
    cleanup();
    const { view, isOff } = await page([{ json: enginesAnswer([hive], { connections }) }]);
    expect(view.getByText(text)).not.toBeNull();
    expect(view.queryByRole("heading", { name: "Ticked for you" })).toBeNull();
    expect(view.getByText("Tick at least one engine.")).not.toBeNull();
    expect(isOff()).toBe(true);
  });
});

describe("the ticks", () => {
  test("move no row, count in the bar, and are no change once they are taken back", async () => {
    const { view, card, box, isOff } = await page([{ json: chosen() }]);
    expect(view.getByText("No change.")).not.toBeNull();
    expect(isOff()).toBe(true);
    const before = within(card()).getAllByRole("checkbox");
    fireEvent.click(box("Hive"));
    expect(within(card()).getAllByRole("checkbox")).toEqual(before);
    expect(within(view.getByRole("region", { name: "Not in use" })).getByRole("checkbox", { name: "Hive" })).toBe(
      box("Hive"),
    );
    expect(view.getByText("2 of 2 engines ticked. 1 comes into use.")).not.toBeNull();
    expect(isOff()).toBe(false);
    fireEvent.click(box("Hive"));
    expect(view.getByText("No change.")).not.toBeNull();
    fireEvent.click(box(/^Kafka/));
    expect(view.getByText("Tick at least one engine.")).not.toBeNull();
    expect(isOff()).toBe(true);
  });

  test("outside what a search finds they stay and count, and a product that was found is named", async () => {
    const { view, box, card } = await page([{ json: chosen() }]);
    fireEvent.click(box("Hive"));
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "redpanda" } });
    expect(states(card())).toEqual([["Kafka 2 connections, Redpanda", "true"]]);
    expect(view.queryByRole("heading", { name: "Not in use" })).toBeNull();
    expect(view.getByText("1 of 2 engines")).not.toBeNull();
    expect(view.getByText("2 of 2 engines ticked. 1 comes into use.")).not.toBeNull();
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(view.getByText('No engine or compatible product matches "zzz".')).not.toBeNull();
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "" } });
    expect(box("Hive").getAttribute("aria-checked")).toBe("true");
  });

  test("a refused package cannot be changed", async () => {
    const odd = unusedRow("odd", { state: "refused", saved: true, origin: "operator" });
    const { box } = await page([{ json: chosen({ rows: [...chosen().rows, odd] }) }]);
    expect(box(/^Odd not shipped with Studio, cannot be used/).hasAttribute("disabled")).toBe(true);
  });

  test("have the browser ask before the page is closed, and an ended session drops them and goes on", async () => {
    const ended: string[] = [];
    const remove = onSessionEnded(() => void ended.push("sign-in"));
    const isAsked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const signedOut = { status: 401, json: { error: "Sign in.", code: "AUTH_REQUIRED" } };
    const { box, press, view } = await page([{ json: chosen() }], [signedOut]);
    expect(isAsked()).toBe(false);
    fireEvent.click(box("Hive"));
    expect(isAsked()).toBe(true);
    await press("Save");
    await waitFor(() => expect(ended).toEqual(["sign-in"]));
    expect(view.getByText("No change.")).not.toBeNull();
    expect(isAsked()).toBe(false);
    remove();
  });
});

describe("a save", () => {
  test("sends the ticked packages over the version the page shows, says once what was saved and keeps the keyboard", async () => {
    const { view, box, press, sent, save, requests, isOff } = await page([{ json: chosen() }], [{ json: savedFive() }]);
    fireEvent.click(box("Hive"));
    await press("Save");
    expect(sent).toEqual([{ from: 4, inUse: ["@x/hive", "@x/kafka"] }]);
    const text = "Version 5 is saved. Restart Studio to apply it; until then version 4 is in use.";
    const live = view.getAllByText(text).filter((line) => line.closest("[aria-live]") !== null);
    expect(live).toHaveLength(1);
    expect(document.activeElement).toBe(save());
    expect(isOff()).toBe(true);
    expect(view.getByRole("region", { name: "Waits for a restart" }).textContent).toBe(`${text}Comes into use: Hive.`);
    expect(view.queryByText(/engines are in use/)).toBeNull();
    expect(view.getByRole("heading", { name: "In use after the restart" })).not.toBeNull();
    expect(requests()).toEqual({ reads: 1, saved: "1" });
    // The next tick is a new change, so the line about the last one goes.
    fireEvent.click(box("Hive"));
    expect(view.getAllByText(text)).toHaveLength(1);
  });

  test("the first of every engine is a choice", async () => {
    const all = { json: enginesAnswer([{ ...kafka, saved: true }], { ...savedVersion(1), connections: connected }) };
    const { view, press, sent } = await page([{ json: enginesAnswer([kafka], { connections: connected }) }], [all]);
    expect(view.getByText("1 of 1 engine ticked. None goes out of use.")).not.toBeNull();
    await press("Save");
    expect(sent).toEqual([{ from: 0, inUse: ["@x/kafka"] }]);
    expect(view.getByText("Version 1 is saved. Nothing changes at the next restart.")).not.toBeNull();
  });

  test("pressed twice is sent once", async () => {
    const { promise, resolve } = Promise.withResolvers<MockFetchResponse>();
    const { box, save, press, sent, isOff } = await page([{ json: chosen() }], [() => promise]);
    fireEvent.click(box("Hive"));
    // Both before the page is drawn again.
    await act(async () => {
      fireEvent.click(save());
      fireEvent.click(save());
    });
    await press("Save");
    expect(isOff()).toBe(true);
    await act(async () => resolve({ json: savedFive() }));
    expect(sent).toHaveLength(1);
  });

  test("that is refused keeps every tick and can be asked again", async () => {
    const nothing = down("The server store did not answer, so nothing was saved.", { nothingSaved: true });
    const { view, box, press, requests, isOff, save } = await page([{ json: chosen() }], [nothing]);
    fireEvent.click(box("Hive"));
    await press("Save");
    expect(view.getByText("Not saved: The server store did not answer, so nothing was saved.")).not.toBeNull();
    expect(box("Hive").getAttribute("aria-checked")).toBe("true");
    expect(isOff()).toBe(false);
    expect(document.activeElement).toBe(save());
    expect(requests()).toEqual({ reads: 1, saved: "0" });
  });

  test("over somebody else's choice says whose it is, keeps the ticks, and Load again takes that choice", async () => {
    const newest = { version: 5, author: "bob", createdAt: AT };
    const moved = { status: 409, json: { error: "moved", reason: "choice-moved", newest } };
    const theirs = savedFive({ saved: { version: 5, author: "bob", createdAt: AT } });
    const { view, box, press, save, isOff } = await page([{ json: chosen() }, { json: theirs }], [moved]);
    fireEvent.click(box("Hive"));
    fireEvent.click(box(/^Kafka/));
    await press("Save");
    const dialog = await view.findByRole("alertdialog");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    const said = view.getByText(/^Not saved\./);
    expect(said.textContent).toBe(
      `Not saved. bob saved version 5 at ${new Date(AT).toLocaleString()}, after this page was read. Load it, then make your change again.`,
    );
    expect(box(/^Kafka/).getAttribute("aria-checked")).toBe("false");
    expect(isOff()).toBe(true);
    await press("Load again");
    expect(box(/^Kafka/).getAttribute("aria-checked")).toBe("true");
    expect(view.queryByText(/^Not saved/)).toBeNull();
    expect(document.activeElement).toBe(save());
  });

  test("over somebody else's choice that cannot be loaded keeps the ticks and says why", async () => {
    const newest = { version: 5, author: "bob", createdAt: AT };
    const moved = { status: 409, json: { error: "moved", reason: "choice-moved", newest } };
    const { view, box, press } = await page([{ json: chosen() }, down("The server store did not answer.")], [moved]);
    fireEvent.click(box("Hive"));
    await press("Save");
    await press("Load again");
    expect(view.getByText("The engines could not be read again: The server store did not answer.")).not.toBeNull();
    expect(box("Hive").getAttribute("aria-checked")).toBe("true");
  });

  test("over a version nobody can read names no author", async () => {
    const newest = { version: 5, author: null, createdAt: null };
    const moved = { status: 409, json: { error: "moved", reason: "choice-moved", newest } };
    const { view, box, press } = await page([{ json: chosen() }], [moved]);
    fireEvent.click(box("Hive"));
    await press("Save");
    expect(view.getByText(/^Not saved\./).textContent).toBe(
      "Not saved. Version 5 was saved after this page was read. Load it, then make your change again.",
    );
  });
});

describe("a save whose answer never came", () => {
  const lost = { status: 504, text: "<html>Gateway Timeout</html>" };
  async function saved(reads: readonly Reply[], reply: Reply = lost) {
    const opened = await page([{ json: chosen() }, ...reads], [reply]);
    fireEvent.click(opened.box("Hive"));
    await opened.press("Save");
    return opened;
  }

  test("and landed is a save", async () => {
    const { view, requests, box } = await saved([{ json: savedFive() }]);
    expect(view.getAllByText(/^Version 5 is saved\. Restart Studio/)).toHaveLength(2);
    expect(requests()).toEqual({ reads: 2, saved: "1" });
    expect(box("Hive").getAttribute("aria-checked")).toBe("true");
    expect(view.getByText("No change.")).not.toBeNull();
  });

  test("and did not land keeps the ticks and says so", async () => {
    const { view, box, isOff } = await saved([{ json: chosen() }]);
    expect(
      view.getByText("Not saved: Studio did not confirm the save, and the saved choice is as it was."),
    ).not.toBeNull();
    expect(box("Hive").getAttribute("aria-checked")).toBe("true");
    expect(isOff()).toBe(false);
  });

  test("and did not land on a server that takes no choice any more is said without a button to save", async () => {
    const decided = chosen({ access: { writable: false, reason: "variable", savesWithout: true } });
    const { view } = await saved([{ json: decided }]);
    expect(view.getByText(/^Not saved: Studio did not confirm/)).not.toBeNull();
    expect(view.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("and came after somebody else's is not taken for it", async () => {
    const theirs = chosen({
      ...savedVersion(5, "bob"),
      rows: [unusedRow("hive", { saved: false }), { ...kafka, saved: false }],
    });
    const { view, box, isOff } = await saved([{ json: theirs }]);
    expect(view.getByText(/^Not saved\./).textContent).toContain("bob saved version 5");
    expect(box("Hive").getAttribute("aria-checked")).toBe("true");
    expect(box(/^Kafka/).getAttribute("aria-checked")).toBe("true");
    expect(isOff()).toBe(true);
  });

  test("and cannot be looked for is said to be open until Load again finds it", async () => {
    const silent = down("The server store did not answer.");
    const { view, press, isOff, save } = await saved([silent, { json: savedFive() }]);
    expect(
      view.getByText("Studio cannot tell whether the choice was saved: The server store did not answer."),
    ).not.toBeNull();
    expect(isOff()).toBe(true);
    await press("Load again");
    expect(view.getAllByText(/^Version 5 is saved\. Restart Studio/)).toHaveLength(2);
    expect(document.activeElement).toBe(save());
  });

  test("where the request never reached Studio it is looked for too", async () => {
    const { view } = await saved([{ json: chosen() }], () => {
      throw new Error("offline");
    });
    expect(view.getByText(/^Not saved: Studio did not confirm/)).not.toBeNull();
  });
});

describe("a read", () => {
  test("that fails says why, and Load again reads", async () => {
    const { view, press } = await page([down("The server store did not answer."), { json: chosen() }]);
    expect(view.getByRole("alert").textContent).toContain(
      "The engines could not be read: The server store did not answer.",
    );
    await press("Load again");
    expect(view.getByText("1 of 2 engines is in use. A change applies when Studio restarts.")).not.toBeNull();
    expect(document.activeElement).toBe(view.getByRole("heading", { name: "Engines" }));
  });

  test("of an answer that is not the page's is a failure", async () => {
    const { view } = await page([{ json: {} }]);
    expect(view.getByText(/Studio's server did not answer as expected\.$/)).not.toBeNull();
  });
});

describe("where nothing can be chosen", () => {
  test("the variable: why, what it names wrongly, closed ticks and no button", async () => {
    const answer = chosen({
      access: { writable: false, reason: "variable", savesWithout: true },
      running: { source: "variable", version: null },
      unknownNames: ["postgre"],
      copies: [],
    });
    const { view, card } = await page([{ json: answer }]);
    expect(
      view.getByText(
        "LIBREDB_ENABLED_PROVIDERS decides which engines are in use: 1 of 2. To choose them here, remove it from the environment of the server and restart Studio.",
      ),
    ).not.toBeNull();
    expect(view.getByText(/names an engine this server does not have: postgre\./)).not.toBeNull();
    for (const box of within(card()).getAllByRole("checkbox")) expect(box.hasAttribute("disabled")).toBe(true);
    expect(view.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("a variable that leaves no engine says that alone", async () => {
    const answer = enginesAnswer([unusedRow("kafka")], {
      access: { writable: false, reason: "variable", savesWithout: true },
    });
    const { view } = await page([{ json: answer }]);
    expect(view.getByText(/is set and names no engine/)).not.toBeNull();
    expect(view.queryByText(/decides which engines/)).toBeNull();
  });

  test.each([
    ["governance", /^Every engine is in use, because GOVERNANCE_SOURCE is set/],
    ["browser-storage", /^Every engine is in use\. This server keeps connections in each person's browser/],
  ] as const)("%s", async (reason, sentence) => {
    const { view } = await page([{ json: enginesAnswer([kafka], { access: { writable: false, reason } }) }]);
    expect(view.getByText(sentence)).not.toBeNull();
    expect(view.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test.each([
    ["stored", 5, "so every engine is in use after the next restart; until then the engines chosen before are."],
    ["stored", 4, "so every engine is in use after the next restart; until then version 4 is in use."],
    ["choice-unreadable", 4, "so every engine is in use."],
  ] as const)("a choice nobody can read, while this server runs by %s %i", async (source, version, effect) => {
    const answer = enginesAnswer([kafka], {
      access: { writable: false, reason: "choice-unreadable" },
      running: { source, version },
      newest: 5,
    });
    const { view } = await page([{ json: answer }]);
    expect(
      view.getByText((text) => text.startsWith(`Version 5 of the choice cannot be read, ${effect} A newer`)),
    ).not.toBeNull();
  });

  test("a choice nobody can read: names without ticks", async () => {
    const answer = enginesAnswer([kafka, hive], {
      access: { writable: false, reason: "choice-unreadable" },
      running: { source: "choice-unreadable", version: null },
      newest: 5,
    });
    const { view } = await page([{ json: answer }]);
    expect(view.getByText(/^Version 5 of the choice cannot be read, so every engine is in use\./)).not.toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(view.getByText("Kafka")).not.toBeNull();
    expect(view.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

test("a start that could not read the store is said in place of what waits", async () => {
  const silent = savedFive({
    running: { source: "store-unreadable", version: null },
    copies: [copy("studio-0", { waits: true, problem: "store" })],
  });
  const { view } = await page([{ json: silent }]);
  expect(view.getByText(/its store did not answer for 30 seconds\./)).not.toBeNull();
  expect(view.queryByText(/is saved\. Restart/)).toBeNull();
});
