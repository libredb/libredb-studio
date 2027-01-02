/**
 * The connection dialog of Studio's own editor and the engines not in use: who finds them in it, what adding one asks
 * and sends, what stands at its line for each answer of GET and POST /api/admin/engines, where the keyboard is after
 * it, and what a screen reader hears. The dialog, its form hook and its picker are the real ones.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { StudioConnectionModal } from "@/components/studio/StudioConnectionModal";
import type { EngineRow, EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { renderWithEngineCatalog } from "../../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../../helpers/engine-not-in-use";
import {
  engineOfRow,
  engineRow,
  enginesAnswer,
  savedVersion,
  storedConnections,
  unusedRow,
} from "../../helpers/engines-page-ui";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";
import { jsonResponse } from "../../helpers/provider-install-screen-ui";

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

const SERVED = plantedClientCatalog(["acmeview"]).client;
const LEFT = { id: "acmeleft", name: "Acme Left", products: [], pastePrefixes: [] };
const RIGHT = { id: "acmeright", name: "Acme Right", products: [], pastePrefixes: [] };
const CATALOG = withNotInUse(SERVED, [IDLE, LEFT, RIGHT]);

const LATER = "An added engine can be used after Studio restarts.";
const MOVED = "Somebody else changed the engines just now. Press Add again.";
const ASKS = "The next restart also takes Gone out of use. 1 connection stops: gone 1 (ann@example.com).";
const IDLE_ALONE = "Acme Idle is on this server.";
const OUT_OF_DATE = "This page is out of date: Acme Idle is in use now. Load it again.";

interface Facts {
  readonly version?: number;
  /** Whether the saved version has the package of `IDLE`, and the one of the pair. */
  readonly idle?: boolean;
  readonly pair?: boolean;
  /** Whether the next restart takes an engine with a connection out of use. */
  readonly goes?: boolean;
  /** The engines not in use in the page's catalog that this server has in use by now. */
  readonly running?: readonly string[];
  readonly extra?: Partial<EnginesAnswer>;
}

/** An answer of the route: one engine in use, one that may go at the restart, and the packages of `CATALOG`. */
function answer(facts: Facts = {}): EnginesAnswer {
  const { version = 3, idle = false, pair = false, goes = false, running = [], extra } = facts;
  const rows: EngineRow[] = [
    engineRow("acmeview", { saved: true }),
    engineRow("gone", { saved: !goes }),
    unusedRow(IDLE.id, {
      package: "@x/idle",
      saved: idle,
      engines: [engineOfRow(IDLE.id, { name: IDLE.name, inUse: running.includes(IDLE.id) })],
    }),
    unusedRow("pair", {
      package: "@x/pair",
      saved: pair,
      engines: [LEFT, RIGHT].map(({ id, name }) => engineOfRow(id, { name, inUse: running.includes(id) })),
    }),
  ];
  return enginesAnswer(rows, {
    ...savedVersion(version),
    connections: { stored: storedConnections("gone", 1), unreadable: [], seeded: [], unreadableSources: [] },
    ...extra,
  });
}

const moved = (version: number) =>
  jsonResponse(409, {
    error: `Version ${version} was saved after this page was read.`,
    reason: "choice-moved",
    newest: { version, author: "bob", createdAt: null },
  });

type Answered = EnginesAnswer | Response | Error | Promise<Response>;
const realFetch = globalThis.fetch;
let calls: string[] = [];
let answers: Answered[] = [];

/** The answers of the route in the order they are asked for; one request more than these fails the test. */
const answering = (...next: Answered[]) => void (answers = next);

beforeEach(() => {
  calls = [];
  answers = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", String(input), ...(init?.body ? [String(init.body)] : [])].join(" "));
    const next = answers.shift();
    if (next === undefined) throw new Error("a request no test asked for");
    if (next instanceof Error) throw next;
    return next instanceof Response || next instanceof Promise ? next : jsonResponse(200, next);
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  expect(answers).toEqual([]);
});

const GET = "GET /api/admin/engines";
const post = (from: number, add: string) => `POST /api/admin/engines ${JSON.stringify({ from, add })}`;

function open({
  isAdmin = true,
  catalog = CATALOG,
  search,
}: Partial<Record<"isAdmin", boolean>> & {
  catalog?: typeof CATALOG;
  search?: string;
} = {}) {
  return renderWithEngineCatalog(
    <StudioConnectionModal
      isAdmin={isAdmin}
      initialSearch={search}
      isOpen
      onClose={() => {}}
      onConnect={() => {}}
      onTestConnection={async () => ({ success: true })}
    />,
    { catalog },
  );
}

const picker = () => within(screen.getByTestId("connection-engine-picker"));
const row = () => picker().getByRole("button", { name: /not in use$/ });
const list = () => picker().queryByRole("list", { name: "Engines not in use" });
const add = (name: string) => screen.getByRole("button", { name: `Add ${name}` });
const press = (element: HTMLElement) =>
  act(async () => {
    element.focus();
    fireEvent.click(element);
  });
const search = (text: string) =>
  act(async () => {
    fireEvent.change(picker().getByRole("searchbox", { name: "Search engines" }), { target: { value: text } });
  });
async function paste(text: string) {
  fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
  fireEvent.change(screen.getByPlaceholderText(/scheme:\/\/user:pass@host/), { target: { value: text } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Parse" })));
}
/** What the live regions hold, each once. */
const heard = () =>
  [...document.querySelectorAll("output")].map((output) => output.textContent).filter((text) => text !== "");
/** The person comes back to the tab of the page. */
const comeBack = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));
/** The line of the engine `name` as it reads. */
const line = (name: string) =>
  screen.getAllByRole("listitem").find((item) => item.textContent?.startsWith(name))?.textContent;

describe("who finds the engines not in use in the dialog", () => {
  test("draws nothing of them for a person who is no administrator, and asks nothing", async () => {
    open({ isAdmin: false });
    expect(picker().queryByText(/not in use/)).toBeNull();
    await search("acme idle");
    expect(heard()).toEqual([IDLE_SENTENCE]);
    expect(list()).toBeNull();
    await paste("acmeidle://db.example.test");
    expect(screen.getByTestId("connection-test-result").textContent).toBe(
      "This address is for Acme Idle, which is on this server and not in use. An administrator can add it.",
    );
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(calls).toEqual([]);
  });

  test("draws no row where every engine is in use", () => {
    open({ catalog: SERVED });
    expect(picker().queryByText(/not in use/)).toBeNull();
    cleanup();
    open({ catalog: withNotInUse(SERVED, []) });
    expect(picker().queryByText(/not in use/)).toBeNull();
    expect(calls).toEqual([]);
  });

  test("asks the server when the row opens, once", async () => {
    answering(answer());
    open();
    expect(row().textContent).toBe("3 engines not in use");
    expect(row().getAttribute("aria-expanded")).toBe("false");
    expect(row().hasAttribute("aria-controls")).toBe(false);
    expect(calls).toEqual([]);

    await press(row());
    expect(row().getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(row().getAttribute("aria-controls") ?? "")?.contains(list())).toBe(true);
    expect(picker().getByText(LATER)).toBeTruthy();
    expect(heard()).toEqual([LATER]);
    expect(
      within(list()!)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Add Acme Idle", "Add Acme Left", "Add Acme Right"]);
    await press(row());
    expect(list()).toBeNull();
    await press(row());
    expect(list()).not.toBeNull();
    expect(calls).toEqual([GET]);
  });

  test("says that it reads them until the server answered", async () => {
    let answerIt: (response: Response) => void = () => {};
    answering(new Promise<Response>((resolve) => (answerIt = resolve)));
    open();
    await press(row());
    expect(heard()).toEqual(["Reading the engines..."]);
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    await act(async () => answerIt(jsonResponse(200, answer())));
    expect(heard()).toEqual([LATER]);
  });
});

test("the engines not in use stand with the cards and go with them", async () => {
  open();
  await press(picker().getByRole("button", { name: "ExampleDB" }));
  expect(picker().queryByText(/not in use$/)).toBeNull();
  await press(picker().getByRole("button", { name: "Change engine" }));
  expect(row().textContent).toBe("3 engines not in use");
});

describe("a search", () => {
  test("shows the lines in place of the row, cards first", async () => {
    answering(answer());
    open();
    await search("acme");
    const card = picker().getByRole("group").querySelector("button");
    expect(card?.textContent).toContain("ExampleDB");
    expect(card!.compareDocumentPosition(list()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(picker().getByText("Not in use")).toBeTruthy();
    expect(picker().queryByRole("button", { name: /engines not in use$/ })).toBeNull();
    expect(heard()).toEqual([LATER]);

    await search("acme twin");
    expect(picker().queryByRole("group")).toBeNull();
    expect(line("Acme Idle")).toBe("Acme Idleserves Acme TwinAdd");
    expect(heard()).toEqual(["Acme Twin is opened with Acme Idle, which is on this server.", LATER]);

    await search("zzz");
    // What was said of the engines not in use stays, and is not said again.
    expect(heard()).toEqual(['No engine or compatible product matches "zzz".', LATER]);
    expect(picker().queryByText("Not in use")).toBeNull();
    expect(list()).toBeNull();
    await search("");
    expect(row().getAttribute("aria-expanded")).toBe("false");
    expect(calls).toEqual([GET]);
  });

  test("is filled when the dialog opens with one", async () => {
    answering(answer());
    await act(async () => {
      open({ search: "Acme Idle" });
    });
    expect((picker().getByRole("searchbox") as HTMLInputElement).value).toBe("Acme Idle");
    expect(heard()).toEqual([IDLE_ALONE, LATER]);
    expect(add("Acme Idle")).toBeTruthy();
  });

  test("is cleared by Escape, and the row stays open", async () => {
    answering(answer());
    open();
    await press(row());
    await search("acme idle");
    expect(picker().getAllByRole("listitem")).toHaveLength(1);
    await act(async () => fireEvent.keyDown(picker().getByRole("searchbox"), { key: "Escape" }));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(row().getAttribute("aria-expanded")).toBe("true");
    expect(picker().getAllByRole("listitem")).toHaveLength(3);
  });
});

describe("Add", () => {
  test("adds an engine and puts the keyboard on what it says", async () => {
    let answerIt: (response: Response) => void = () => {};
    answering(answer(), new Promise<Response>((resolve) => (answerIt = resolve)));
    open();
    await press(row());
    expect(add("Acme Idle").getAttribute("aria-disabled")).toBe("false");
    await press(add("Acme Idle"));
    const adding = screen.getByRole("button", { name: "Adding Acme Idle" });
    expect(adding.textContent).toBe("Adding...");
    expect(document.activeElement).toBe(adding);
    expect(add("Acme Left").getAttribute("aria-disabled")).toBe("true");
    await press(add("Acme Left"));
    expect(calls).toEqual([GET, post(3, "@x/idle")]);

    await act(async () => answerIt(jsonResponse(200, answer({ version: 4, idle: true }))));
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
    expect(screen.queryByRole("button", { name: /Acme Idle$/ })).toBeNull();
    const link = screen.getByRole("link", { name: "All engines" });
    expect(link.getAttribute("href")).toBe("/admin/providers");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(add("Acme Left").getAttribute("aria-disabled")).toBe("false");
    expect(heard()).toEqual([LATER]);
  });

  test("gives the keyboard to the text that took the place of the button", async () => {
    answering(answer(), answer({ version: 4, idle: true }));
    open();
    await press(row());
    await press(add("Acme Idle"));
    expect(document.activeElement?.textContent).toBe("Restart Studio to use Acme Idle. All engines");
  });

  test("shows an engine somebody added before as added", async () => {
    answering(answer({ idle: true }));
    open();
    await search("acme idle");
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
    expect(screen.queryByRole("button", { name: "Add Acme Idle" })).toBeNull();
  });

  test("adds both engines of one package", async () => {
    answering(answer(), answer({ version: 4, pair: true }));
    open();
    await press(row());
    await press(add("Acme Right"));
    expect(calls[1]).toBe(post(3, "@x/pair"));
    for (const name of ["Acme Left", "Acme Right"]) {
      expect(line(name)).toBe(`${name}AddedRestart Studio to use Acme Left and Acme Right. All engines`);
    }
    expect(add("Acme Idle")).toBeTruthy();
  });

  test("asks first where the restart takes engines out", async () => {
    answering(answer({ goes: true }), answer({ version: 4, goes: true, idle: true }));
    open();
    await press(row());
    await press(add("Acme Idle"));
    expect(line("Acme Idle")).toBe(`Acme Idle${ASKS} AddCancelAll engines`);
    expect(document.activeElement?.textContent?.trim()).toBe(ASKS);
    expect(calls).toEqual([GET]);
    expect(heard()).toEqual([LATER]);

    await press(screen.getByRole("button", { name: "Cancel adding Acme Idle" }));
    expect(line("Acme Idle")).toBe("Acme IdleAdd");
    expect(document.activeElement).toBe(add("Acme Idle"));

    await press(add("Acme Idle"));
    await press(add("Acme Idle"));
    expect(calls).toEqual([GET, post(3, "@x/idle")]);
    expect(document.activeElement?.textContent).toBe("Restart Studio to use Acme Idle. All engines");
  });

  test("keeps the question while it saves, and offers no way back from it", async () => {
    let answerIt: (response: Response) => void = () => {};
    answering(answer({ goes: true }), new Promise<Response>((resolve) => (answerIt = resolve)));
    open();
    await press(row());
    await press(add("Acme Idle"));
    await press(add("Acme Idle"));
    expect(line("Acme Idle")).toBe(`Acme Idle${ASKS} Adding...All engines`);
    await act(async () => answerIt(jsonResponse(403, { error: "Unauthorized. Admin access required." })));
    expect(line("Acme Idle")).toBe("Acme IdleAddNot added: Unauthorized. Admin access required. ");
    expect(document.activeElement).toBe(add("Acme Idle"));
  });
});

describe("a version saved in between", () => {
  async function addOver(next: EnginesAnswer) {
    answering(answer(), moved(4), next);
    open();
    await press(row());
    await press(add("Acme Idle"));
    expect(calls).toEqual([GET, post(3, "@x/idle"), GET]);
  }

  test("that takes nothing out asks for another press", async () => {
    await addOver(answer({ version: 4, pair: true }));
    expect(line("Acme Idle")).toBe(`Acme IdleAdd${MOVED} `);
    expect(heard()).toEqual([MOVED, LATER]);
    expect(document.activeElement).toBe(add("Acme Idle"));
    answering(answer({ version: 5, pair: true, idle: true }));
    await press(add("Acme Idle"));
    expect(calls.at(-1)).toBe(post(4, "@x/idle"));
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
  });

  test("that takes an engine out is asked about", async () => {
    await addOver(answer({ version: 4, goes: true }));
    expect(line("Acme Idle")).toBe(`Acme Idle${ASKS} AddCancelAll engines`);
    expect(document.activeElement?.textContent?.trim()).toBe(ASKS);
    expect(heard()).toEqual([LATER]);
  });

  test("that has the engine shows it as added", async () => {
    await addOver(answer({ version: 4, idle: true }));
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
    expect(document.activeElement?.textContent).toBe("Restart Studio to use Acme Idle. All engines");
  });

  test("that cannot be read leaves no Add and says so", async () => {
    await addOver(
      answer({ version: 4, extra: { saved: null, access: { writable: false, reason: "choice-unreadable" } } }),
    );
    const sentence =
      "Version 4 of the choice cannot be read, so no engine can be added here. An earlier version can be brought back under Admin, Engines.";
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(heard()).toEqual([sentence]);
    expect(document.activeElement?.textContent).toBe(sentence);
  });
});

describe("an answer that never came", () => {
  const LOST = new TypeError("Failed to fetch");

  test("is told as added where the engine was saved", async () => {
    answering(answer(), LOST, answer({ version: 4, idle: true }));
    open();
    await press(row());
    await press(add("Acme Idle"));
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
    expect(document.body.textContent).not.toContain("Not added");
    expect(calls).toHaveLength(3);
  });

  test("is told as not added where nothing was saved, and the next press sends again", async () => {
    answering(answer(), jsonResponse(503, { error: "x", reason: "engines-store-unavailable" }), answer());
    open();
    await press(row());
    await press(add("Acme Idle"));
    const sentence = "Not added: Studio did not confirm the save, and the saved choice is as it was.";
    expect(line("Acme Idle")).toBe(`Acme IdleAdd${sentence} `);
    expect(heard()).toEqual([sentence, LATER]);
    expect(document.activeElement).toBe(add("Acme Idle"));
    answering(answer({ version: 4, idle: true }));
    await press(add("Acme Idle"));
    expect(calls.at(-1)).toBe(post(3, "@x/idle"));
  });

  test("and where nobody can say what was saved there is no Add, and the keyboard is on the reason", async () => {
    answering(answer(), LOST, LOST);
    open();
    await press(row());
    await press(add("Acme Idle"));
    const sentence = "The engines could not be read: Studio could not be reached (Failed to fetch).";
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(document.body.textContent).not.toContain("Not added");
    expect(heard()).toEqual([sentence]);
    expect(document.activeElement?.textContent).toBe(sentence);
  });
});

describe("what keeps an engine from being added", () => {
  test("a refusal stays at the line, and the engines are not read again", async () => {
    const refusals = [
      jsonResponse(403, { error: "Unauthorized. Admin access required." }),
      jsonResponse(503, { error: "The server store did not answer, so nothing was saved.", nothingSaved: true }),
    ];
    answering(answer(), ...refusals);
    open();
    await press(row());
    for (const error of [
      "Unauthorized. Admin access required.",
      "The server store did not answer, so nothing was saved.",
    ]) {
      await press(add("Acme Idle"));
      expect(line("Acme Idle")).toBe(`Acme IdleAddNot added: ${error} `);
      expect(heard()).toEqual([`Not added: ${error}`, LATER]);
      expect(document.activeElement).toBe(add("Acme Idle"));
    }
    expect(calls.filter((call) => call === GET)).toHaveLength(1);
  });

  test("a choice that became read-only is read again, so the dialog says in its own words what decides", async () => {
    const readOnly = jsonResponse(409, { error: "Go back to an earlier version below.", reason: "choice-read-only" });
    answering(
      answer(),
      readOnly,
      answer({ extra: { access: { writable: false, reason: "variable", savesWithout: true } } }),
    );
    open();
    await press(row());
    await press(add("Acme Idle"));
    const sentence =
      "LIBREDB_ENABLED_PROVIDERS decides which engines are in use. Change it in the environment of the server and restart Studio.";
    expect(heard()).toEqual([sentence]);
    expect(document.activeElement?.textContent).toBe(sentence);
    expect(document.body.textContent).not.toContain("below");
    expect(line("Acme Idle")).toBe("Acme Idle");
  });

  test("the engines could not be read", async () => {
    const refused = () => jsonResponse(403, { error: "Unauthorized. Admin access required." });
    let answerIt: (response: Response) => void = () => {};
    answering(refused(), new Promise<Response>((resolve) => (answerIt = resolve)));
    open();
    await press(row());
    expect(heard()).toEqual(["The engines could not be read: Unauthorized. Admin access required."]);
    expect(line("Acme Idle")).toBe("Acme Idle");
    const again = screen.getByRole("button", { name: "Load again" });
    expect(again.getAttribute("aria-disabled")).toBe("false");
    await press(again);
    expect(again.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(again);
    await act(async () => answerIt(jsonResponse(200, answer())));
    expect(screen.queryByRole("button", { name: "Load again" })).toBeNull();
    expect(document.activeElement?.textContent).toBe(LATER);
    expect(add("Acme Idle")).toBeTruthy();
  });

  test("says what decides where nothing can be added", async () => {
    answering(answer({ extra: { access: { writable: false, reason: "variable", savesWithout: true } } }));
    open();
    await press(row());
    expect(heard()).toEqual([
      "LIBREDB_ENABLED_PROVIDERS decides which engines are in use. Change it in the environment of the server and restart Studio.",
    ]);
    expect(["Acme Idle", "Acme Left", "Acme Right"].map(line)).toEqual(["Acme Idle", "Acme Left", "Acme Right"]);
    expect(within(list()!).queryByRole("button")).toBeNull();
  });
});

describe("a page that is older than the engines in use", () => {
  test("says so in place of what it lists as not in use", async () => {
    answering(answer({ idle: true, running: [IDLE.id] }));
    open();
    await search("acme idle");
    expect(heard()).toEqual([IDLE_ALONE, OUT_OF_DATE]);
    expect(picker().queryByText("Not in use")).toBeNull();
    expect(list()).toBeNull();

    await search("");
    await press(row());
    expect(heard()).toEqual([OUT_OF_DATE]);
    expect(list()).toBeNull();
    await paste("acmeidle://db.example.test");
    expect(screen.getByTestId("connection-test-result").textContent).toBe(
      `This address is for Acme Idle, which is on this server.${OUT_OF_DATE}`,
    );
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(calls).toEqual([GET]);
  });

  test("names three engines and counts the rest", async () => {
    const ids = [IDLE.id, LEFT.id, RIGHT.id];
    const more = { id: "acmemore", name: "Acme More", products: [], pastePrefixes: [] };
    const all = answer({ running: ids, extra: { access: { writable: false, reason: "browser-storage" } } });
    answering(all, { ...all, rows: [...all.rows, engineRow(more.id, { package: "@x/more" })] });
    open();
    await press(row());
    expect(heard()).toEqual([
      "This page is out of date: Acme Idle, Acme Left and Acme Right are in use now. Load it again.",
    ]);
    cleanup();
    open({ catalog: withNotInUse(SERVED, [IDLE, LEFT, RIGHT, more]) });
    await press(row());
    expect(heard()).toEqual([
      "This page is out of date: Acme Idle, Acme Left, Acme Right and 1 more are in use now. Load it again.",
    ]);
  });

  test("finds out when the person comes back to its tab after the restart", async () => {
    answering(answer(), answer({ version: 4, idle: true }));
    open();
    await comeBack();
    await press(row());
    await comeBack();
    expect(calls).toEqual([GET]);
    await press(add("Acme Idle"));
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");

    // The server is starting: it says nothing, and what was read before stands.
    answering(new TypeError("Failed to fetch"), answer({ version: 4, idle: true, running: [IDLE.id] }));
    await comeBack();
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
    await comeBack();
    expect(heard()).toEqual([OUT_OF_DATE]);
    expect(list()).toBeNull();
    expect(calls.slice(2)).toEqual([GET, GET]);
  });

  test("keeps no question about a restart that takes nothing out any more", async () => {
    answering(answer({ idle: true, goes: true }), answer({ version: 4, idle: true }));
    open();
    await press(row());
    await press(add("Acme Left"));
    expect(line("Acme Left")).toBe(`Acme Left${ASKS} AddCancelAll engines`);
    await comeBack();
    expect(line("Acme Left")).toBe("Acme LeftAdd");
    expect(line("Acme Idle")).toBe("Acme IdleAddedRestart Studio to use Acme Idle. All engines");
  });
});

test("a pasted address of one brings the same line", async () => {
  answering(answer(), answer({ version: 4, idle: true }));
  open();
  await paste("acmeidle://db.example.test");
  const result = screen.getByTestId("connection-test-result");
  const sentence = "This address is for Acme Idle, which is on this server.";
  expect(screen.getByTestId("connection-test-message").textContent).toBe(sentence);
  expect(within(result).getByText("Not in use")).toBeTruthy();
  expect(within(result).getAllByRole("listitem")).toHaveLength(1);
  expect(heard()).toEqual([sentence, LATER]);
  await press(within(result).getByRole("button", { name: "Add Acme Idle" }));
  expect(calls).toEqual([GET, post(3, "@x/idle")]);
  expect(within(result).getByRole("listitem").textContent).toBe(
    "Acme IdleAddedRestart Studio to use Acme Idle. All engines",
  );
  expect(result.contains(document.activeElement)).toBe(true);
});

test("what an Add comes to is heard once, where two lists have its engine", async () => {
  const refusal = { error: "The server store did not answer, so nothing was saved.", nothingSaved: true };
  const said = `Not added: ${refusal.error}`;
  answering(answer(), jsonResponse(503, refusal), jsonResponse(503, refusal));
  open();
  await press(row());
  await paste("acmeidle://db.example.test");
  const result = within(screen.getByTestId("connection-test-result"));
  const message = screen.getByTestId("connection-test-message").textContent;
  for (const where of [result, picker()]) {
    await press(where.getByRole("button", { name: "Add Acme Idle" }));
    expect(heard().toSorted()).toEqual([LATER, said, message].toSorted());
    expect(document.activeElement).toBe(where.getByRole("button", { name: "Add Acme Idle" }));
  }
});
