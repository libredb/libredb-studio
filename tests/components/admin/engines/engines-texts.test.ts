/** The sentences of Admin, Engines for none, one and many (src/components/admin/engines/engines-texts.ts). */
import { describe, expect, test } from "bun:test";
import { countTicks } from "@/components/admin/engines/engines-model";
import {
  barText,
  changeText,
  copyTexts,
  headingText,
  missingTexts,
  neutralTexts,
  noticeText,
  proposalText,
  rowTexts,
  savedText,
  shownText,
  stopText,
  stopTitle,
  unreadTexts,
  variableTexts,
  versionText,
  waitingTexts,
} from "@/components/admin/engines/engines-texts";
import type { EngineRow } from "@/lib/provider-install/engines-answer-types";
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

const ids = (count: number) => Array.from({ length: count }, (_, index) => `e${index + 1}`);
const upper = (id: string) => id.toUpperCase();
const ago = (seconds: number) => new Date(Date.parse(AT) - seconds * 1000).toISOString();
const noConnections = { stored: [], unreadable: [], seeded: [], unreadableSources: [] };

describe("the line under the heading", () => {
  const rows = [engineRow("kafka", { proposed: true }), engineRow("hive")];
  const connected = { ...noConnections, stored: storedConnections("kafka", 1) };

  test("before anybody chose", () => {
    expect(headingText(enginesAnswer(rows, { connections: connected }))).toBe(
      "Every engine is in use. Tick the ones you need and save: after the next restart Studio starts faster and offers only these.",
    );
    expect(headingText(enginesAnswer([engineRow("hive")]))).toBe(
      "Every engine is in use. There is no connection on this server yet: tick the engines you need and save.",
    );
    // A list that cannot be read may hold connections, so nobody can say there are none.
    const unread = { ...noConnections, unreadable: ["bob"] };
    expect(headingText(enginesAnswer([engineRow("hive")], { connections: unread }))).toStartWith(
      "Every engine is in use. Tick the ones you need and save",
    );
    const refused = enginesAnswer([...rows, unusedRow("odd", { state: "refused" })], { connections: connected });
    expect(headingText(refused)).toStartWith("2 of 3 engines are in use. Tick the ones you need");
  });

  test("after a choice, for one and for several, and where nothing can be saved", () => {
    const chosen = (rest: EngineRow[]) => headingText(enginesAnswer([engineRow("kafka"), ...rest], savedVersion(3)));
    expect(chosen([unusedRow("hive")])).toBe("1 of 2 engines is in use. A change applies when Studio restarts.");
    expect(chosen([engineRow("hive"), unusedRow("impala")])).toBe(
      "2 of 3 engines are in use. A change applies when Studio restarts.",
    );
    expect(chosen([])).toBe("1 of 1 engine is in use. A change applies when Studio restarts.");
    const access = { writable: false, reason: "choice-unreadable" } as const;
    expect(headingText(enginesAnswer(rows, { access }))).toBe("Every engine is in use.");
    expect(headingText(enginesAnswer([...rows, unusedRow("impala")], { access }))).toBe("2 of 3 engines are in use.");
  });
});

describe("why engines are ticked before anybody chose", () => {
  const kafka = engineRow("kafka", { proposed: true });
  const sample = engineRow("lite", { proposed: true, samples: true });
  const own = engineRow("own", { proposed: true, origin: "operator" });
  const stored = { connections: { ...noConnections, stored: storedConnections("kafka", 1) } };
  const end = " Connections kept in a browser are not counted.";

  test.each([
    [
      [kafka, sample, own],
      stored,
      "The engines of the connections on this server, of the samples and of the packages Studio does not ship.",
    ],
    [[kafka, sample], stored, "The engines of the connections on this server and of the samples."],
    [[kafka], stored, "The engines of the connections on this server."],
    [[sample], {}, "There is no connection on this server yet, so only the engines of the samples are ticked."],
    [
      [sample, own],
      {},
      "There is no connection on this server yet, so only the engines of the samples and of the packages Studio does not ship are ticked.",
    ],
    [
      [own],
      {},
      "There is no connection on this server yet, so only the engines of the packages Studio does not ship are ticked.",
    ],
    [[sample], { connections: { ...noConnections, unreadable: ["bob"] } }, "The engines of the samples."],
    [
      [sample],
      { connections: { ...noConnections, stored: storedConnections("gone", 1) } },
      "The engines of the samples.",
    ],
  ])("%#", (rows, extra, sentence) => {
    expect(proposalText(enginesAnswer(rows, extra))).toBe(sentence + end);
  });

  test("names the lists that could not be read, one or many, and what of the page that leaves open", () => {
    expect(missingTexts(enginesAnswer([kafka]))).toEqual([]);
    const connections = {
      ...noConnections,
      unreadable: ["bob"],
      unreadableSources: ["seeds", "caprover-discovery", "kubernetes-discovery"],
    } as const;
    expect(missingTexts(enginesAnswer([kafka], { connections }))).toEqual([
      "The connections of bob could not be read, so their engines may be missing here.",
      "The operator's connections could not be read, so their engines may be missing here.",
      "The connections found by CapRover discovery could not be read, so their engines may be missing here.",
      "The connections found by Kubernetes discovery could not be read, so their engines may be missing here.",
    ]);
    expect(missingTexts(enginesAnswer([kafka], { ...savedVersion(3), connections })).slice(0, 2)).toEqual([
      "The connections of bob could not be read, so they are not counted here.",
      "The operator's connections could not be read, so they are not counted here.",
    ]);
    const owners = (count: number) => unreadTexts({ owners: ids(count), sources: [] })[0];
    expect(owners(2)).toBe("The connections of e1 and e2 could not be read.");
    expect(owners(5)).toBe("The connections of e1, e2, e3, e4 and e5 could not be read.");
    expect(owners(7)).toBe("The connections of e1, e2, e3, e4, e5 and 2 more could not be read.");
  });
});

describe("the bar", () => {
  const bar = (comes: number, goes: number, ticked: number, isFirst = false) =>
    barText({ total: 95, ticked, change: { comes: ids(comes), goes: ids(goes) }, hasUsable: ticked > 0 }, isFirst);

  test.each([
    [0, 89, 6, "6 of 95 engines ticked. 89 go out of use."],
    [1, 2, 8, "8 of 95 engines ticked. 1 comes into use, 2 go out of use."],
    [1, 0, 8, "8 of 95 engines ticked. 1 comes into use."],
    [2, 1, 8, "8 of 95 engines ticked. 2 come into use, 1 goes out of use."],
    [0, 0, 8, "No change."],
    [0, 8, 0, "Tick at least one engine."],
  ])("%d come, %d go, %d ticked", (comes, goes, ticked, sentence) => {
    expect(bar(comes, goes, ticked)).toBe(sentence);
  });

  test("a first save of every engine is a choice too", () => {
    expect(bar(0, 0, 95, true)).toBe("95 of 95 engines ticked. None goes out of use.");
  });

  test("counts engines, and an engine that cannot be used is no choice", () => {
    const pair = engineRow("pair", { engines: [engineOfRow("left"), engineOfRow("right")], proposed: true });
    const refused = unusedRow("odd", { state: "refused", origin: "operator", proposed: true });
    const answer = enginesAnswer([pair, engineRow("hive"), refused]);
    expect(countTicks(answer, {})).toEqual({
      total: 4,
      ticked: 3,
      change: { comes: [], goes: ["hive"] },
      hasUsable: true,
    });
    expect(countTicks(answer, { "@x/pair": false }).hasUsable).toBe(false);
  });
});

describe("what a change is called", () => {
  test.each([
    [0, 0, ""],
    [1, 0, "Comes into use: E1."],
    [0, 2, "Goes out of use: E1, E2."],
    [1, 5, "Comes into use: E1. Goes out of use: E1, E2, E3, E4, E5."],
    [6, 89, "6 engines come into use. 89 engines go out of use."],
  ])("%d come and %d go", (comes, goes, text) => {
    expect(changeText({ comes: ids(comes), goes: ids(goes) }, upper)).toBe(text);
  });
});

describe("what waits for a restart", () => {
  const rows = [engineRow("kafka", { saved: true }), engineRow("hive", { saved: false })];
  const waiting = (copies: ReturnType<typeof copy>[], extra = {}) =>
    enginesAnswer(rows, { ...savedVersion(5), copies, ...extra });

  test("one server: what is in use until then and what changes", () => {
    const from4 = waiting([copy("a", { version: 4, waits: true })]);
    expect(waitingTexts(from4)).toEqual([
      "Version 5 is saved. Restart Studio to apply it; until then version 4 is in use.",
      "Goes out of use: Hive.",
    ]);
    const first = waiting([copy("a", { waits: true })], { generatedSecrets: "JWT_SECRET was generated." });
    expect(waitingTexts(first)).toEqual([
      "Version 5 is saved. Restart Studio to apply it; until then every engine is in use.",
      "Goes out of use: Hive.",
      "JWT_SECRET was generated.",
    ]);
  });

  test("nothing waits: nothing is said, and a save says so once", () => {
    const same = waiting([copy("a", { version: 4 })]);
    expect(waitingTexts(same)).toEqual([]);
    expect(savedText(same)).toBe("Version 5 is saved. Nothing changes at the next restart.");
  });

  test("a start that could not read the store", () => {
    const silent = waiting([copy("a", { waits: true, problem: "store" })], {
      running: { source: "store-unreadable", version: null },
    });
    expect(waitingTexts(silent)[0]).toBe(
      "The saved choice could not be read when this server started, because its store did not answer for 35 seconds. Every engine is in use until Studio restarts.",
    );
    // Beside another copy the line of this one says it.
    const several = { ...silent, copies: [...silent.copies, copy("b", { version: 5 })] };
    expect(waitingTexts(several).slice(0, 1)).toEqual(["Version 5 is saved. 1 of 2 running copies of Studio uses it."]);
  });

  test("several copies: how many use it, and a line for each that does not", () => {
    const using = (count: number) => [
      ...Array.from({ length: count }, (_, index) => copy(`on-${index}`, { version: 5 })),
      copy("late", { version: 4, waits: true, seenAt: ago(20) }),
    ];
    // This copy runs the newest: what a restart changes here is nothing.
    const current = [engineRow("kafka", { saved: true }), unusedRow("hive", { saved: false })];
    expect(waitingTexts(enginesAnswer(current, { ...savedVersion(5), copies: using(2) }))).toEqual([
      "Version 5 is saved. 2 of 3 running copies of Studio use it.",
      "late uses version 4 until it restarts. Seen 20 seconds ago.",
    ]);
    expect(savedText(waiting(using(1)))).toBe("Version 5 is saved. 1 of 2 running copies of Studio uses it.");
    const none = [copy("a", { waits: true }), copy("b", { version: 4, waits: true })];
    expect(savedText(waiting(none))).toBe(
      "Version 5 is saved. It applies to each running copy of Studio when that copy restarts; none of 2 uses it yet.",
    );
  });

  test.each([
    [0, "Seen just now."],
    [1, "Seen 1 second ago."],
    [59, "Seen 59 seconds ago."],
    [60, "Seen 1 minute ago."],
    [420, "Seen 7 minutes ago."],
  ])("a copy seen %d seconds ago", (seconds, text) => {
    const copies = [copy("a"), copy("b", { waits: true, seenAt: ago(seconds) })];
    expect(copyTexts(waiting(copies))).toEqual([`b has every engine in use until it restarts. ${text}`]);
  });

  test("a copy that read no choice says so, and five lines stand for more", () => {
    const silent = [copy("a", { version: 5 }), copy("b", { waits: true, problem: "choice" })];
    expect(copyTexts(waiting(silent))).toEqual([
      "b could not read the saved choice when it started and has every engine in use until it restarts.",
    ]);
    const lines = (count: number) => copyTexts(waiting(ids(count).map((name) => copy(name, { waits: true }))));
    expect(lines(5)).toHaveLength(5);
    expect(lines(9)).toHaveLength(6);
    expect(lines(9).at(-1)).toBe("and 4 more");
  });
});

describe("what is wrong with the variable", () => {
  const variable = (rows: EngineRow[], unknownNames: string[], refusedNames: string[] = []) =>
    variableTexts(
      enginesAnswer(rows, {
        access: { writable: false, reason: "variable", savesWithout: true },
        unknownNames,
        refusedNames,
      }),
    );
  const one = [engineRow("kafka"), unusedRow("hive")];
  const two = [engineRow("kafka"), engineRow("hive")];

  test("nothing, a name nobody knows, several, and a refused one", () => {
    expect(variable(one, [])).toEqual([]);
    expect(variable(one, ["postgre"])).toEqual([
      {
        tone: "warning",
        text: "LIBREDB_ENABLED_PROVIDERS names an engine this server does not have: postgre. The other one is in use.",
      },
    ]);
    expect(variable(two, ["postgre", "mongo"], ["odd"])).toEqual([
      {
        tone: "warning",
        text: "LIBREDB_ENABLED_PROVIDERS names engines this server does not have: postgre, mongo. The other 2 are in use.",
      },
      { tone: "warning", text: "Refused at start: odd." },
    ]);
    expect(variableTexts(enginesAnswer(one, { unknownNames: ["x"] }))).toEqual([]);
  });

  test("a list that leaves no engine to open", () => {
    const none = [unusedRow("kafka")];
    const text = (...names: [string[], string[]?]) => variable(none, ...names).map((line) => [line.tone, line.text]);
    expect(text([])).toEqual([
      [
        "danger",
        "LIBREDB_ENABLED_PROVIDERS is set and names no engine, so no connection can be opened. Correct it or unset it, and restart Studio.",
      ],
    ]);
    expect(text(["postgre"])).toEqual([
      [
        "danger",
        "LIBREDB_ENABLED_PROVIDERS names no engine this server has (postgre), so no connection can be opened. Correct it and restart Studio.",
      ],
    ]);
    expect(text([], ["odd"])).toEqual([
      ["danger", "LIBREDB_ENABLED_PROVIDERS names no engine that can be opened. Refused at start: odd."],
    ]);
    expect(text(["postgre"], ["odd"])).toEqual([
      [
        "danger",
        "LIBREDB_ENABLED_PROVIDERS names no engine that can be opened. Refused at start: odd. Not on this server: postgre.",
      ],
    ]);
  });
});

describe("what is worth knowing", () => {
  const chosen = engineRow("kafka", { saved: true });
  const arrived = (count: number) =>
    neutralTexts(enginesAnswer([chosen, ...ids(count).map((id) => unusedRow(id))], savedVersion(2)));

  test("engines a later Studio brought", () => {
    expect(arrived(0)).toEqual([]);
    expect(arrived(1)).toEqual(["Came with this version of Studio and not in use: E1."]);
    expect(arrived(5)).toEqual(["Came with this version of Studio and not in use: E1, E2, E3, E4, E5."]);
    expect(arrived(6)).toEqual(["6 engines came with this version of Studio and are not in use."]);
    // Before a choice nothing is new, and until a restart they can be in use.
    expect(neutralTexts(enginesAnswer([unusedRow("hive")]))).toEqual([]);
    expect(neutralTexts(enginesAnswer([chosen, engineRow("hive")], savedVersion(2)))).toEqual([]);
  });

  test("connections without their engine", () => {
    const closed = (...stored: ReturnType<typeof storedConnections>[]) => {
      const rows = [chosen, ...ids(7).map((id) => unusedRow(id, { saved: false }))];
      const connections = { ...noConnections, stored: stored.flat() };
      return neutralTexts(enginesAnswer(rows, { ...savedVersion(2), connections }));
    };
    expect(closed(storedConnections("kafka", 3), storedConnections("gone", 1))).toEqual([]);
    expect(closed(storedConnections("e1", 1))).toEqual([
      "1 connection cannot be opened, because its engine is not in use: E1 (1).",
    ]);
    expect(closed(storedConnections("e1", 3))).toEqual([
      "3 connections cannot be opened, because their engine is not in use: E1 (3).",
    ]);
    expect(closed(storedConnections("e1", 3), storedConnections("e2", 1))).toEqual([
      "4 connections cannot be opened, because their engines are not in use: E1 (3), E2 (1).",
    ]);
    expect(closed(...ids(7).map((id) => storedConnections(id, 1)))).toEqual([
      "7 connections cannot be opened, because their engines are not in use: E1 (1), E2 (1), E3 (1), E4 (1), E5 (1) and 2 more.",
    ]);
  });

  test("packages of the choice that are gone", () => {
    const absent = (names: string[]) => neutralTexts(enginesAnswer([chosen], { ...savedVersion(2), absent: names }));
    expect(absent(["@z/gone"])).toEqual(["In the saved choice and not on this server: @z/gone."]);
    expect(absent(["@z/a", "@z/b"])).toEqual(["In the saved choice and not on this server: @z/a, @z/b."]);
  });
});

test("what stands beside the names of a row", () => {
  const counts = new Map([
    ["kafka", 12],
    ["left", 1],
  ]);
  const texts = (row: EngineRow, extra = {}) => rowTexts(enginesAnswer([row], extra), row, counts);
  expect(texts(engineRow("kafka", { samples: true }))).toEqual(["12 connections"]);
  expect(texts(engineRow("hive"))).toEqual([]);
  expect(texts(engineRow("lite", { samples: true }))).toEqual(["sample"]);
  const pair = engineRow("pair", { engines: [engineOfRow("left"), engineOfRow("right", { inUse: false })] });
  expect(texts(pair)).toEqual(["1 connection", "Right is not in use"]);
  expect(texts(unusedRow("hive"), savedVersion(1))).toEqual(["new"]);
  expect(texts(engineRow("own", { origin: "operator" }), savedVersion(1))).toEqual(["not shipped with Studio"]);
  const refused = { state: "refused", origin: "operator" } as const;
  const cannot = ["not shipped with Studio", "cannot be used, see Provider packages below"];
  expect(texts(unusedRow("odd", refused), savedVersion(1))).toEqual(cannot);
  // Its connections are those of its engine, which stand at the package that can be used where there is one.
  const second = unusedRow("second", { ...refused, samples: true, engines: [engineOfRow("kafka", { inUse: false })] });
  expect(rowTexts(enginesAnswer([second]), second, counts)).toEqual(["12 connections", ...cannot]);
  expect(rowTexts(enginesAnswer([engineRow("kafka"), second]), second, counts)).toEqual(cannot);
});

describe("what the other sections say where nobody chose", () => {
  const kafka = engineRow("kafka", { proposed: true });
  const lite = engineRow("lite", { proposed: true, samples: true });
  const own = engineRow("own", { proposed: true, origin: "operator" });
  const connections = { ...noConnections, stored: storedConnections("kafka", 1) };
  const only = "Every engine is in use on this server. You can keep only the ones you need";

  test.each([
    [
      "a connection's engine and a sample's",
      [kafka, lite, engineRow("hive")],
      { connections },
      `${only}: Studio proposes 2.`,
    ],
    [
      "a package of the operator's beside them",
      [kafka, own, engineRow("hive")],
      { connections },
      `${only}: Studio proposes 2.`,
    ],
    ["no connection, samples only", [lite, engineRow("hive")], {}, `${only}.`],
    ["a connection of an engine that is not here", [engineRow("hive")], { connections }, `${only}.`],
    ["a saved choice", [kafka], { connections, ...savedVersion(1) }, null],
    [
      "a page that cannot save",
      [kafka],
      { connections, access: { writable: false, reason: "governance" } as const },
      null,
    ],
    [
      "a start that did not read the store",
      [kafka],
      { connections, running: { source: "store-unreadable", version: null } as const },
      null,
    ],
  ])("%s", (_when, rows, extra, text) => {
    expect(noticeText(enginesAnswer(rows, extra))).toBe(text);
  });
});

test("how many engines are shown", () => {
  const rows = [engineRow("kafka"), engineRow("hive")];
  expect(shownText(rows, rows, false)).toBe("2 engines");
  expect(shownText(rows, rows.slice(1), true)).toBe("1 of 2 engines");
  expect(shownText(rows, [], true)).toBe("0 of 2 engines");
  expect(shownText(rows.slice(1), rows.slice(1), false)).toBe("1 engine");
});

test("the confirmation for one, for several and for those nobody can name", () => {
  expect([0, 1, 4].map(stopTitle)).toEqual([
    "Some connections may stop opening",
    "1 connection stops opening",
    "4 connections stop opening",
  ]);
  expect(stopText(0)).toBe(
    "A connection of an engine that goes out of use no longer opens after the next restart. It stays saved, and opens again when its engine is back in use.",
  );
  expect(stopText(1)).toBe(
    "After the next restart it no longer opens. It stays saved, and opens again when its engine is back in use.",
  );
  expect(stopText(4)).toBe(
    "After the next restart they no longer open. They stay saved, and open again when their engine is back in use.",
  );
});

describe("a line of the history", () => {
  const line = (engines: number, added: string[], removed: string[], from: number | null = null) =>
    versionText(
      {
        version: 5,
        action: "choose",
        author: "ann",
        createdAt: AT,
        engines,
        added,
        removed,
        from,
        back: { comes: [], goes: [] },
      },
      95,
    );

  test.each([
    [7, ["Kafka"], [], null, "7 engines. Kafka added."],
    [6, [], ["Hive", "Impala"], null, "6 engines. Hive, Impala removed."],
    [1, ["Kafka"], ids(6), null, "1 engine. Kafka added. 6 removed."],
    [8, ["Kafka"], [], 1, "8 engines, as in version 1."],
    [95, [], [], 1, "Every engine, as in version 1."],
    [95, ids(89), [], 0, "Every engine. 89 added."],
    [5, [], [], null, "5 engines."],
  ])("%d engines", (count, added, removed, from, text) => {
    expect(line(count, added, removed, from)).toBe(text);
  });

  test("the list a new server begins with, whatever was added to it since the time before", () => {
    const back = { comes: [], goes: [] };
    const first = {
      version: 1,
      action: "begin",
      author: "LibreDB Studio",
      createdAt: AT,
      added: [],
      removed: ids(89),
      from: null,
      back,
    } as const;
    expect(versionText({ ...first, engines: 6 }, 95)).toBe("6 engines, the list a new server begins with.");
  });
});
