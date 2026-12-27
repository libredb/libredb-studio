/** The button and the dialog a person chooses schemas with, driven by presses and keys, over lists each case decides. */
import "../../setup-dom";

import React, { useEffect, useState } from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ContainerChoice } from "@/components/agent/chosen-containers";
import { ContainerChooser } from "@/components/agent/ContainerChooser";
import { ContainerLists, type ContainerReads } from "@/components/agent/container-lists";
import { failureOfCause } from "@/components/agent/conversation-wire";
import type { AgentContainerCounts, AgentContainerListing } from "@/lib/agent/container-lists";
import type { ClientAgentContainers } from "@/lib/catalog/client-catalog";

const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
  cleanup();
});

type Path = readonly string[];
const SCHEMA = { label: "Schema", labelPlural: "Schemas" };
const ONE: ClientAgentContainers = { levels: [SCHEMA], reads: "all" };
const TWO: ClientAgentContainers = { levels: [{ label: "Database", labelPlural: "Databases" }, SCHEMA], reads: "all" };

/** A list in the words of the routes: `*` marks where the session is. */
const listing = (parent: Path, ...names: string[]): AgentContainerListing => ({
  parent,
  containers: names.map((name) => ({
    path: [...parent, name.endsWith("*") ? name.slice(0, -1) : name],
    ...(name.endsWith("*") ? { isDefault: true as const } : {}),
  })),
});
const tables = (container: Path, count: number, views = 0): AgentContainerCounts => ({
  container,
  kinds: [
    { label: "Table", labelPlural: "Tables", count, held: 0 },
    { label: "View", labelPlural: "Views", count: views, held: 0 },
  ],
});

/** What each case answers in place of the server. */
type Lists = (parents: readonly Path[] | null) => readonly AgentContainerListing[] | string;
const SHOP: Lists = () => [listing([], "crm", "erp", "public*")];
const PLANT: Lists = (parents) => {
  const below: Record<string, string[]> = { Sales: ["dbo*", "crm", "erp"], Accounting: ["audit", "ledger"], Wide: [] };
  const lists = (parents ?? [["Sales"]]).map((parent) => listing(parent, ...(below[parent[0]] ?? [])));
  return parents === null ? [listing([], "Accounting", "Sales*", "Wide"), ...lists] : lists;
};

function chooser({
  containers = ONE,
  lists = SHOP,
  counts = (paths) => paths.map((path) => tables(path, 1)),
  choice: first = null,
}: {
  containers?: ClientAgentContainers;
  lists?: Lists | ((parents: readonly Path[] | null) => Promise<readonly AgentContainerListing[]>);
  counts?: (paths: readonly Path[]) => readonly AgentContainerCounts[] | string | Promise<AgentContainerCounts[]>;
  choice?: ContainerChoice;
} = {}) {
  const refusal = (sentence: string) => ({ refusal: failureOfCause("refused", sentence) });
  const signals: AbortSignal[] = [];
  const reads = {
    listContainers: mock(async (parents: readonly Path[] | null, signal: AbortSignal) => {
      signals.push(signal);
      const answer = await lists(parents);
      return typeof answer === "string" ? refusal(answer) : { value: answer };
    }),
    countContainers: mock(async (paths: readonly Path[], signal: AbortSignal) => {
      signals.push(signal);
      const answer = await counts(paths);
      return typeof answer === "string" ? refusal(answer) : { value: answer };
    }),
  } satisfies ContainerReads;
  const chosen: ContainerChoice[] = [];
  function Held({ working }: { readonly working: boolean }) {
    const [choice, setChoice] = useState<ContainerChoice>(first);
    const [open, setOpen] = useState(false);
    // As the panel does, so that the dialog does not come back with the end of the answer.
    useEffect(() => {
      if (working) setOpen(false);
    }, [working]);
    return (
      <ContainerChooser
        about="seed:shop"
        containers={containers}
        choice={choice}
        locked={working}
        open={open}
        reads={reads}
        onOpenChange={setOpen}
        onChoose={(next) => {
          chosen.push(next);
          setChoice(next);
        }}
      />
    );
  }
  const user = userEvent.setup();
  const view = render(<Held working={false} />);
  const button = () => view.getByTestId("agent-containers");
  const dialog = () => within(view.getByRole("dialog"));
  const row = (name: string) => dialog().getByRole("checkbox", { name });
  return {
    ...view,
    user,
    reads,
    signals,
    chosen,
    button,
    dialog,
    row,
    works: (working: boolean) => view.rerender(<Held working={working} />),
    open: async () => {
      await user.click(button());
      await act(async () => {});
    },
    press: async (name: string) => {
      await user.click(row(name));
      await act(async () => {});
    },
    search: async (text: string) => {
      await user.clear(dialog().getByRole("textbox"));
      if (text !== "") await user.type(dialog().getByRole("textbox"), text);
      await act(async () => {});
    },
    /** Each row as it reads: its tick, its name and what stands beside it. */
    rows: () =>
      dialog()
        .getAllByRole("checkbox")
        .map((box) => {
          const text = box.closest("li")?.textContent ?? "";
          return `${box.getAttribute("aria-checked") === "true" ? "x" : "-"} ${text}`;
        }),
    says: () => view.getByTestId("agent-containers-status").textContent,
  };
}
type Chooser = ReturnType<typeof chooser>;
const isLocked = (view: Chooser, name: string) => view.row(name).getAttribute("aria-disabled") === "true";

describe("one level", () => {
  test("the button opens the list, the default one first, each with what it holds", async () => {
    const view = chooser({ counts: (paths) => paths.map((path) => tables(path, 1_000, path[0] === "crm" ? 40 : 0)) });
    expect(view.button().textContent).toBe("All schemas");
    expect(view.button().getAttribute("aria-label")).toBe("What the agent is asked about: All schemas");
    await view.open();
    expect(view.dialog().getByRole("heading").textContent).toBe("Schemas to ask about");
    expect(view.dialog().getByPlaceholderText("Search schemas")).toBeTruthy();
    expect(view.rows()).toEqual([
      "x All schemas",
      "- publicdefault, 1,000 tables",
      "- crm1,000 tables, 40 views",
      "- erp1,000 tables",
    ]);
  });

  test("a press chooses at once, another takes away, and the last one out is all of them again", async () => {
    const view = chooser();
    await view.open();
    await view.press("erp");
    await view.press("crm");
    expect(view.rows().map((row) => row[0])).toEqual(["-", "-", "x", "x"]);
    expect(view.button().textContent).toBe("Schemas: erp, crm");
    expect(view.button().getAttribute("title")).toBe("Schemas: erp, crm");
    await view.press("erp");
    await view.press("crm");
    expect(view.chosen).toEqual([[["erp"]], [["erp"], ["crm"]], [["crm"]], null]);
    expect(view.rows()[0]).toBe("x All schemas");
  });

  test("All schemas takes the others away, and cannot be pressed off", async () => {
    const view = chooser({ choice: [["erp"]] });
    await view.open();
    await view.press("All schemas");
    expect(view.chosen).toEqual([null]);
    expect(isLocked(view, "All schemas")).toBe(true);
    await view.press("All schemas");
    expect(view.chosen).toEqual([null]);
  });

  test("an engine that reads only its default says so", async () => {
    const view = chooser({ containers: { ...ONE, reads: "default" } });
    expect(view.button().textContent).toBe("Default schemas only");
    await view.open();
    expect(view.rows()[0]).toBe("x Default schemas only");
  });

  test("what is chosen stands first when the dialog opens, and nothing moves while it is open", async () => {
    const view = chooser({ choice: [["erp"]] });
    await view.open();
    const names = () => view.rows().map((row) => row.slice(2, 5));
    expect(names()).toEqual(["All", "erp", "pub", "crm"]);
    await view.press("crm");
    await view.press("erp");
    expect(names()).toEqual(["All", "erp", "pub", "crm"]);
  });

  test("a chosen one that is gone stands on top and can only be taken away", async () => {
    const view = chooser({ choice: [["old"], ["erp"]] });
    await view.open();
    expect(view.rows().slice(0, 3)).toEqual(["- All schemas", "x oldnot found", "x erp1 table"]);
    expect(view.reads.countContainers.mock.calls.flatMap(([paths]) => paths)).not.toContainEqual(["old"]);
    expect(view.says()).toBe("");
    await view.press("old");
    expect(view.rows()[1]).toBe("- oldnot found");
    await view.press("old");
    expect(view.chosen).toEqual([[["erp"]]]);
  });

  test("a character that is not seen is written out in the row, on the button and in the foot", async () => {
    const view = chooser({ lists: () => [listing([], "e\u200brp")] });
    await view.open();
    const name = view.rows()[1].slice(2).replaceAll("1 table", "");
    expect(name).toContain("200b");
    await view.press(name);
    expect(view.button().textContent).toBe(`Schema: ${name}`);
    // The foot says it too, where the box is behind the dialog.
    expect(view.dialog().getByTitle(`Schema: ${name}`).textContent).toBe(`Schema: ${name}`);
  });

  test("a list that was cut calls none of its names gone, and says that a search does not find the rest", async () => {
    const cut: Lists = () => [{ ...listing([], "crm"), notNamed: 311 } as AgentContainerListing];
    const view = chooser({ lists: cut, choice: [["old"]] });
    await view.open();
    // It may be one of the rest, so it has a row to be taken out with, and can be chosen again.
    expect(view.rows()).toEqual(["- All schemas", "x old1 table", "- crm1 table"]);
    expect(view.says()).toBe("311 more were not listed, so a search does not find them.");
    await view.press("old");
    await view.press("old");
    expect(view.chosen).toEqual([null, [["old"]]]);
    await view.search("nothing");
    expect(view.says()).toBe("311 more were not listed, so a search does not find them.");
  });
});

describe("two levels", () => {
  test("the default one is open, another is read when it is opened, once", async () => {
    const view = chooser({ containers: TWO, lists: PLANT });
    await view.open();
    expect(view.dialog().getByPlaceholderText("Search databases and schemas")).toBeTruthy();
    expect(view.rows()).toEqual([
      "x All schemas",
      "- Salesdefault, 3 schemas",
      "- dbodefault, 1 table",
      "- crm1 table",
      "- erp1 table",
      "- Accounting",
      "- Wide",
    ]);
    const opener = view.dialog().getByRole("button", { name: "Schemas in Accounting" });
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    await view.user.click(opener);
    expect(view.rows().slice(5, 8)).toEqual(["- Accounting2 schemas", "- audit1 table", "- ledger1 table"]);
    await view.user.click(opener);
    expect(view.rows()[6]).toBe("- Wide");
    await view.user.click(opener);
    expect(view.reads.listContainers.mock.calls.map(([parents]) => parents)).toEqual([null, [["Accounting"]]]);
    await view.user.click(view.dialog().getByRole("button", { name: "Schemas in Wide" }));
    expect(view.dialog().getByText("The agent sees no schemas here.")).toBeTruthy();
  });

  test("one whose names had no room in the answer is not called empty", async () => {
    const lists: Lists = () => [listing([], "Sales*"), { ...listing(["Sales"]), notNamed: 3 } as AgentContainerListing];
    const view = chooser({ containers: TWO, lists });
    await view.open();
    expect(view.rows()).toEqual(["x All schemas", "- Salesdefault, 3 schemas"]);
    expect(view.dialog().queryByText("The agent sees no schemas here.")).toBeNull();
    expect(view.says()).toBe("3 more were not listed, so a search does not find them.");
  });

  test("the list is shown once the databases that hold a chosen one are read, so that no row moves", async () => {
    const accounting = Promise.withResolvers<void>();
    const view = chooser({
      containers: TWO,
      choice: [["Accounting", "gone"]],
      lists: async (parents) => {
        if (parents !== null) await accounting.promise;
        return PLANT(parents) as readonly AgentContainerListing[];
      },
    });
    await view.open();
    expect(view.rows()).toEqual(["- All schemas"]);
    expect(view.dialog().getByText("Reading the databases.")).toBeTruthy();
    await act(async () => accounting.resolve());
    expect(view.rows().slice(1, 3)).toEqual(["x Accounting.gonenot found", "- Accounting2 schemas"]);
  });

  test("a lower one is named with its database, and drawn without it", async () => {
    const lists: Lists = (parents) =>
      parents === null
        ? [listing([], "Sales", "Accounting")]
        : parents.map((parent) => ({ ...listing(parent, "dbo"), ...(parent[0] === "Sales" ? { notNamed: 1 } : {}) }));
    const view = chooser({
      containers: TWO,
      lists,
      choice: [
        ["Sales", "dbo"],
        ["Accounting", "dbo"],
      ],
    });
    await view.open();
    expect(view.row("dbo in Sales").closest("li")?.textContent).toBe("dbo1 table");
    expect(view.row("dbo in Accounting").closest("li")?.textContent).toBe("dbo1 table");
    expect(view.says()).toBe("1 more was not listed, so a search does not find it.");
  });

  test("a whole one takes the place of those in it, which then cannot be changed one by one", async () => {
    const view = chooser({ containers: TWO, lists: PLANT });
    await view.open();
    await view.press("erp in Sales");
    await view.press("crm in Sales");
    expect(view.button().textContent).toBe("Schemas: erp, crm in Sales");
    await view.press("Sales");
    expect(view.chosen.at(-1)).toEqual([["Sales"]]);
    expect(view.button().textContent).toBe("Database: Sales");
    expect(view.rows().slice(1, 5)).toEqual([
      "x Salesdefault, 3 schemas",
      "x dbodefault, 1 table",
      "x crm1 table",
      "x erp1 table",
    ]);
    expect(isLocked(view, "erp in Sales")).toBe(true);
    await view.press("erp in Sales");
    expect(view.chosen).toHaveLength(3);
  });

  test("a closed one says how many of it are chosen, and one that holds a chosen one is open from the start", async () => {
    const view = chooser({
      containers: TWO,
      lists: PLANT,
      choice: [
        ["Accounting", "ledger"],
        ["Accounting", "gone"],
      ],
    });
    await view.open();
    expect(view.reads.listContainers.mock.calls.map(([parents]) => parents)).toEqual([null, [["Accounting"]]]);
    expect(view.rows().slice(0, 5)).toEqual([
      "- All schemas",
      "x Accounting.gonenot found",
      "- Accounting2 schemas",
      "x ledger1 table",
      "- audit1 table",
    ]);
    await view.press("audit in Accounting");
    await view.user.click(view.dialog().getByRole("button", { name: "Schemas in Accounting" }));
    expect(view.rows()[2]).toBe("- Accounting2 schemas, 3 chosen");
  });

  test("one below a database that is gone is gone, and is not asked for", async () => {
    const view = chooser({ containers: TWO, lists: PLANT, choice: [["Old", "dbo"]] });
    await view.open();
    expect(view.rows()[1]).toBe("x Old.dbonot found");
    expect(view.reads.listContainers).toHaveBeenCalledTimes(1);
  });

  test("one that cannot be listed says why under its row, and is asked for again", async () => {
    let failing = true;
    const lists: Lists = (parents) =>
      parents?.[0][0] === "Accounting" && failing
        ? [{ parent: ["Accounting"], failure: "no right to list" }]
        : PLANT(parents);
    const view = chooser({
      containers: TWO,
      lists,
      counts: (paths) =>
        paths.map((container) => (failing ? { container, failure: "it is being restored" } : tables(container, 1))),
      choice: [["Accounting", "ledger"]],
    });
    await view.open();
    expect(view.dialog().getByText("The schemas could not be listed.")).toBeTruthy();
    expect(view.dialog().getByText("no right to list").tagName).toBe("BLOCKQUOTE");
    // Nothing says that the chosen one is gone, and it can still be taken out. It is counted once its list is read.
    expect(view.rows()[1]).toBe("x Accounting.ledger");
    expect(view.reads.countContainers.mock.calls.flatMap(([paths]) => paths)).not.toContainEqual([
      "Accounting",
      "ledger",
    ]);
    failing = false;
    await view.user.click(view.dialog().getByRole("button", { name: "Check again" }));
    expect(view.rows().filter((row) => row.includes("ledger"))).toEqual(["x ledger1 table"]);
    expect(document.activeElement).toBe(view.dialog().getByRole("textbox"));
  });
});

describe("search", () => {
  test("shows the names that hold the text, without case", async () => {
    const view = chooser();
    await view.open();
    await view.search("R");
    expect(view.rows().map((row) => row.slice(2))).toEqual(["All schemas", "crm1 table", "erp1 table"]);
    await view.search("nothing");
    expect(view.dialog().getByText("No name here has this text.")).toBeTruthy();
  });

  test("a database that holds it shows everything below it, and can be closed", async () => {
    const view = chooser({ containers: TWO, lists: PLANT });
    await view.open();
    await view.search("sal");
    expect(view.rows().map((row) => row.slice(2, 5))).toEqual(["All", "Sal", "dbo", "crm", "erp"]);
    await view.user.click(view.dialog().getByRole("button", { name: "Schemas in Sales" }));
    expect(view.rows()).toHaveLength(2);
    await view.user.click(view.dialog().getByRole("button", { name: "Schemas in Sales" }));
    expect(view.rows()).toHaveLength(5);
  });

  test("a match in a database that the person closed is shown", async () => {
    const view = chooser({ containers: TWO, lists: PLANT });
    await view.open();
    await view.user.click(view.dialog().getByRole("button", { name: "Schemas in Sales" }));
    expect(view.rows().join()).not.toContain("erp");
    await view.search("erp");
    expect(view.rows().map((row) => row.slice(2, 5))).toEqual(["All", "Sal", "erp"]);
  });

  test("looks into databases that were not read by a press, twenty at a time, and says so", async () => {
    const names = Array.from({ length: 25 }, (_, at) => `db${at}`);
    const second = Promise.withResolvers<void>();
    const lists = async (parents: readonly Path[] | null) => {
      if (parents === null) return [listing([], ...names)];
      if (parents.length < 20) await second.promise;
      return parents.map((parent) => listing(parent, "dbo", ...(parent[0] === "db7" ? ["ledger"] : [])));
    };
    const view = chooser({ containers: TWO, lists });
    await view.open();
    await view.search("led");
    expect(view.reads.listContainers).toHaveBeenCalledTimes(1);
    await view.user.click(view.getByRole("button", { name: "Look in 25 more databases" }));
    expect(view.rows().map((row) => row.slice(2))).toEqual(["All schemas", "db72 schemas", "ledger1 table"]);
    expect(view.says()).toBe("Looking in 5 more databases.");
    expect(document.activeElement).toBe(view.dialog().getByRole("textbox"));
    await act(async () => second.resolve());
    expect(view.says()).toBe("");
    expect(view.reads.listContainers.mock.calls.map(([parents]) => parents?.length)).toEqual([undefined, 20, 5]);
  });

  test("one look runs at a time: the button is gone, and Enter starts no other beside it", async () => {
    const names = Array.from({ length: 25 }, (_, at) => `db${at}`);
    const first = Promise.withResolvers<void>();
    const lists = async (parents: readonly Path[] | null) => {
      if (parents === null) return [listing([], ...names)];
      await first.promise;
      return parents.map((parent) => listing(parent, "dbo"));
    };
    const view = chooser({ containers: TWO, lists });
    await view.open();
    await view.search("led");
    await view.user.click(view.getByRole("button", { name: "Look in 25 more databases" }));
    // Five are not asked for yet.
    expect(view.queryByRole("button", { name: /^Look in/ })).toBeNull();
    await view.user.keyboard("{Enter}");
    expect(view.reads.listContainers).toHaveBeenCalledTimes(2);
    await act(async () => first.resolve());
    expect(view.reads.listContainers.mock.calls.map(([parents]) => parents?.length)).toEqual([undefined, 20, 5]);
    expect(view.says()).toBe("");
  });

  test("Enter looks too, and those that could not be read are counted", async () => {
    const lists: Lists = (parents) =>
      parents === null ? PLANT(null) : parents.map((parent) => ({ parent, failure: "no right" }));
    const view = chooser({ containers: TWO, lists });
    await view.open();
    await view.search("led");
    // An Enter that ends a composition, also as Safari sends it, writes a word and asks for nothing.
    fireEvent.keyDown(view.dialog().getByRole("textbox"), { key: "Enter", isComposing: true });
    fireEvent.keyDown(view.dialog().getByRole("textbox"), { key: "Enter", keyCode: 229 });
    expect(view.reads.listContainers).toHaveBeenCalledTimes(1);
    await view.user.keyboard("{Enter}");
    expect(view.reads.listContainers.mock.calls.at(-1)?.[0]).toEqual([["Accounting"], ["Wide"]]);
    expect(view.says()).toBe("2 databases could not be read.");
    await view.search("");
    expect(view.says()).toBe("");
  });

  test("a refused request ends the looking", async () => {
    const names = Array.from({ length: 45 }, (_, at) => `db${at}`);
    const view = chooser({
      containers: TWO,
      lists: (parents) => (parents === null ? [listing([], ...names)] : "Too many requests."),
    });
    await view.open();
    await view.search("led");
    await view.user.keyboard("{Enter}");
    expect(view.reads.listContainers).toHaveBeenCalledTimes(2);
    expect(view.says()).toContain("20 databases could not be read.");
    expect(view.getByRole("button", { name: "Look in 25 more databases" })).toBeTruthy();
  });
});

describe("the bounds", () => {
  const many = (count: number) => Array.from({ length: count }, (_, at) => `s${String(at).padStart(3, "0")}`);

  test("a hundred rows are drawn and counted ten at a time, one request after the other, each once", async () => {
    let running = 0;
    let most = 0;
    const counts = async (paths: readonly Path[]) => {
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      return paths.map((path) => tables(path, 2));
    };
    const view = chooser({ lists: () => [listing([], ...many(312))], counts });
    await view.open();
    await waitFor(() => expect(view.reads.countContainers).toHaveBeenCalledTimes(10));
    expect(view.rows()).toHaveLength(101);
    expect(view.says()).toBe("100 of 312 are shown. Search to find the others.");
    expect(most).toBe(1);
    expect(view.reads.countContainers.mock.calls[0][0]).toHaveLength(10);
    fireEvent.change(view.dialog().getByRole("textbox"), { target: { value: "s31" } });
    await waitFor(() => expect(view.reads.countContainers).toHaveBeenCalledTimes(11));
    expect(view.reads.countContainers.mock.calls[10][0]).toEqual([["s310"], ["s311"]]);
    fireEvent.change(view.dialog().getByRole("textbox"), { target: { value: "" } });
    await act(async () => {});
    expect(view.reads.countContainers).toHaveBeenCalledTimes(11);
  });

  test("at a hundred chosen the others are locked, and one can still go out", async () => {
    const names = many(101);
    const choice = names.slice(0, 100).map((name) => [name]);
    const view = chooser({ lists: () => [listing([], ...names.toReversed())], choice });
    await view.open();
    fireEvent.change(view.dialog().getByRole("textbox"), { target: { value: "s1" } });
    expect(isLocked(view, "s100")).toBe(true);
    expect(view.says()).toContain("You can choose at most 100.");
    await view.press("s100");
    expect(view.chosen).toEqual([]);
    fireEvent.change(view.dialog().getByRole("textbox"), { target: { value: "s099" } });
    await view.press("s099");
    expect(view.chosen[0]).toHaveLength(99);
  });
});

describe("the counts", () => {
  test("arrive in parts; one that failed shows none and one line says why", async () => {
    const names = Array.from({ length: 12 }, (_, at) => `s${at}`);
    const second = Promise.withResolvers<AgentContainerCounts[]>();
    const view = chooser({
      lists: () => [listing([], ...names)],
      counts: (paths) =>
        paths.length === 10
          ? paths.map((path) =>
              path[0] === "s1" ? { container: path, failure: "no right to count" } : tables(path, 3),
            )
          : second.promise,
    });
    await view.open();
    expect([view.rows()[1], view.rows()[2], view.rows()[12]]).toEqual(["- s03 tables", "- s1", "- s11"]);
    await act(async () => second.resolve([tables(["s10"], 1), tables(["s11"], 0)]));
    expect(view.rows()[12]).toBe("- s110 tables");
    expect(view.says()).toBe("Some were not counted.no right to count");
    expect(view.getByText("no right to count").tagName).toBe("BLOCKQUOTE");
  });

  test("a number that is a floor says so, and a kind without one is left out", async () => {
    const kinds = [
      { label: "Table", labelPlural: "Tables", count: 17, atLeast: true as const, held: 0 },
      { label: "View", labelPlural: "Views", held: 0 },
    ];
    const none = [{ label: "Table", labelPlural: "Tables", held: 0 }];
    const view = chooser({
      counts: (paths) => paths.map((container) => ({ container, kinds: container[0] === "erp" ? none : kinds })),
    });
    await view.open();
    expect(view.rows().slice(2)).toEqual(["- crmat least 17 tables", "- erp"]);
    expect(view.says()).toBe("Some were not counted.");
  });

  test("a row with a kind that was not counted is one of those, and one with nothing to count is not", async () => {
    let kinds: AgentContainerCounts = { container: [], kinds: [] };
    const view = chooser({ counts: (paths) => paths.map((container) => ({ ...kinds, container })) });
    await view.open();
    expect(view.rows().slice(2)).toEqual(["- crm", "- erp"]);
    expect(view.says()).toBe("");
    await view.user.keyboard("{Escape}");
    kinds = {
      container: [],
      kinds: [
        { label: "Table", labelPlural: "Tables", held: 0 },
        { label: "View", labelPlural: "Views", count: 2, held: 0 },
      ],
    };
    await view.open();
    expect(view.rows().slice(2)).toEqual(["- crm2 views", "- erp2 views"]);
    expect(view.says()).toBe("Some were not counted.");
  });

  test("a refused request ends the counting", async () => {
    const names = Array.from({ length: 30 }, (_, at) => `s${at}`);
    const view = chooser({ lists: () => [listing([], ...names)], counts: () => "Too many requests." });
    await view.open();
    expect(view.reads.countContainers).toHaveBeenCalledTimes(1);
    expect(view.says()).toBe("Some were not counted.Too many requests.");
  });
});

describe("the dialog", () => {
  test("reading, a failure with its reason, and Check again", async () => {
    const first = Promise.withResolvers<readonly AgentContainerListing[]>();
    let answer: () => ReturnType<Lists> = () => "Name a project first.";
    const view = chooser({ lists: ((parents) => (parents === null ? answer() : [])) as Lists });
    await view.open();
    expect(view.dialog().getByText("The schemas could not be listed.")).toBeTruthy();
    expect(view.dialog().getByText("Name a project first.").tagName).toBe("BLOCKQUOTE");
    answer = () => first.promise as never;
    await view.user.click(view.dialog().getByRole("button", { name: "Check again" }));
    expect(view.dialog().getByText("Reading the schemas.")).toBeTruthy();
    expect(document.activeElement).toBe(view.dialog().getByRole("textbox"));
    await act(async () => first.resolve([listing([])]));
    expect(view.dialog().getByText("The agent sees no schemas here.")).toBeTruthy();
  });

  test("closing ends the reading, and opening again reads again", async () => {
    const waits = Promise.withResolvers<AgentContainerCounts[]>();
    const view = chooser({ counts: () => waits.promise });
    await view.open();
    expect(view.signals.map(({ aborted }) => aborted)).toEqual([false, false]);
    await view.user.click(view.dialog().getByRole("button", { name: "Done" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.signals.every(({ aborted }) => aborted)).toBe(true);
    expect(document.activeElement).toBe(view.button());
    await view.open();
    expect(view.reads.listContainers).toHaveBeenCalledTimes(2);
  });

  test("a reading that closing cut off is over, and one that breaks by itself is not hidden", async () => {
    const reads = (listContainers: ContainerReads["listContainers"]) =>
      new ContainerLists({ listContainers, countContainers: mock() }, null);
    const cut = reads(
      (_, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const close = cut.open();
    const reading = cut.readTop();
    close();
    expect(await reading).toBeUndefined();
    expect(cut.snapshot().top.state).toBe("reading");
    await expect(reads(() => Promise.reject(new Error("broken"))).readTop()).rejects.toThrow("broken");
  });

  test("is worked with the keys alone, from the search field on", async () => {
    const view = chooser();
    act(() => view.button().focus());
    await view.user.keyboard("{Enter}");
    await act(async () => {});
    expect(document.activeElement).toBe(view.dialog().getByRole("textbox"));
    await view.user.tab();
    await view.user.tab();
    expect(document.activeElement).toBe(view.row("public"));
    await view.user.keyboard(" ");
    expect(view.chosen).toEqual([[["public"]]]);
    expect(document.activeElement).toBe(view.row("public"));
    await view.user.keyboard("{Escape}");
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(view.button());
  });

  test("a keyboard on the glass is not called up, nor by a press that takes its button away", async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("coarse") })) as typeof window.matchMedia;
    let answer: ReturnType<Lists> = "Name a project first.";
    const view = chooser({ lists: () => answer });
    await view.open();
    expect(document.activeElement).toBe(view.getByRole("dialog"));
    answer = [listing([], "erp")];
    await view.user.click(view.dialog().getByRole("button", { name: "Check again" }));
    expect(view.rows()).toHaveLength(2);
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("dialog")));
  });

  test("while a question is answered the button is locked, and an open dialog closes for good", async () => {
    const view = chooser({ choice: [["erp"]] });
    await view.open();
    view.works(true);
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.button().getAttribute("aria-disabled")).toBe("true");
    expect(view.button().getAttribute("aria-label")).toBe(
      "What the agent is asked about: Schema: erp. You can change it when this answer is done.",
    );
    view.works(false);
    await act(async () => {});
    expect(view.queryByRole("dialog")).toBeNull();
  });
});
