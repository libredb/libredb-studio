/** What the ticks of Admin, Engines are and come to (src/components/admin/engines/engines-model.ts). */
import { describe, expect, test } from "bun:test";
import {
  canGoBackTo,
  changeAtRestart,
  changeOfGoingBack,
  closedEngines,
  countTicks,
  drawnTicks,
  groupRows,
  hasMoved,
  isSavedAs,
  isSomethingToSave,
  needsConfirmation,
  searchRows,
  stoppedConnections,
  tickedPackages,
  ticksAfterRead,
  ticksAfterSave,
  withTick,
} from "@/components/admin/engines/engines-model";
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

const kafka = engineRow("kafka", { saved: true });
const hive = unusedRow("hive", { saved: false });
const late = unusedRow("late");
const own = engineRow("own", { origin: "operator" });
const odd = unusedRow("odd", { state: "refused", saved: true, origin: "operator" });
const chosen = (extra: Partial<EnginesAnswer> = {}) =>
  enginesAnswer([kafka, hive, late, own, odd], { ...savedVersion(4), ...extra });
const names = (answer: EnginesAnswer) =>
  groupRows(answer).map(({ kind, rows }) => [kind, rows.map((row) => row.engines[0].id)]);

describe("the groups", () => {
  test("a package of the operator without an entry is in use, one a later Studio brought is not", () => {
    expect(names(chosen())).toEqual([
      ["in-use", ["kafka", "own"]],
      ["not-in-use", ["hive", "late", "odd"]],
    ]);
  });

  test("say after the restart while a copy waits, and follow what runs where nothing is chosen here", () => {
    expect(names(chosen({ copies: [copy("a", { waits: true })] })).map(([kind]) => kind)).toEqual([
      "in-use-later",
      "not-in-use-later",
    ]);
    const access = { writable: false, reason: "variable", savesWithout: true } as const;
    const pair = engineRow("pair", { engines: [engineOfRow("left"), engineOfRow("right", { inUse: false })] });
    expect(names(enginesAnswer([pair, unusedRow("kafka", { saved: true })], { access, ...savedVersion(4) }))).toEqual([
      ["in-use", ["left"]],
      ["not-in-use", ["kafka"]],
    ]);
  });
});

describe("what a save sends and changes", () => {
  test("never a refused package, which no tick changes", () => {
    expect(tickedPackages(chosen(), {})).toEqual(["@x/kafka", "@x/own"]);
    const counts = countTicks(chosen(), { "@x/late": true, "@x/kafka": false });
    expect(counts).toEqual({ total: 5, ticked: 3, change: { comes: ["late"], goes: ["kafka"] }, hasUsable: true });
    const unticked = enginesAnswer([kafka, unusedRow("odd", { state: "refused" })]);
    expect(countTicks(unticked, { "@x/kafka": true }).change).toEqual({ comes: [], goes: [] });
  });

  test("the first choice whatever it changes, later only a change, and never one without an engine", () => {
    const first = enginesAnswer([engineRow("kafka", { proposed: true })]);
    expect(isSomethingToSave(first, {})).toBe(true);
    expect(isSomethingToSave(first, { "@x/kafka": false })).toBe(false);
    expect(isSomethingToSave(chosen(), {})).toBe(false);
    expect(isSomethingToSave(chosen(), { "@x/hive": true })).toBe(true);
    expect(isSomethingToSave(chosen(), { "@x/kafka": false, "@x/own": false })).toBe(false);
  });

  test("a refused package neither waits for a restart nor for its engine to come into use", () => {
    const stored = [...storedConnections("odd", 2), ...storedConnections("hive", 1)];
    const answer = chosen({ connections: { stored, unreadable: [], seeded: [], unreadableSources: [] } });
    expect(changeAtRestart(answer)).toEqual({ comes: [], goes: [] });
    expect(closedEngines(answer)).toEqual([{ name: "Hive", count: 1 }]);
  });
});

describe("the ticks that are held", () => {
  test("a tick taken back is none", () => {
    const answer = chosen();
    const held = withTick(answer, null, hive, true);
    expect(held).toMatchObject({ ticks: { "@x/hive": true }, version: 4 });
    expect(withTick(answer, held, hive, false)).toBeNull();
    expect(hasMoved(held, answer)).toBe(false);
    expect(hasMoved(null, answer)).toBe(false);
  });

  test("a save takes those it saved, and keeps one made while it ran", () => {
    const before = chosen();
    const after = enginesAnswer(
      [kafka, engineRow("hive", { saved: true }), unusedRow("late", { saved: false }), own],
      savedVersion(5),
    );
    expect(ticksAfterSave(before, { "@x/hive": true }, after)).toBeNull();
    expect(ticksAfterSave(before, { "@x/hive": true, "@x/late": true }, after)).toMatchObject({
      ticks: { "@x/late": true },
      version: 5,
    });
    // Ticked, saved, and unticked before the answer came.
    expect(ticksAfterSave(before, {}, after)).toMatchObject({ ticks: { "@x/hive": false }, version: 5 });
  });

  test("a read over another choice keeps them as they are drawn and says that it moved", () => {
    const held = withTick(chosen(), null, hive, true);
    const theirs = enginesAnswer([unusedRow("kafka", { saved: false }), hive, late, own], savedVersion(5));
    const kept = ticksAfterRead(held, theirs);
    expect(kept).toMatchObject({ ticks: { "@x/kafka": true, "@x/hive": true }, version: 4 });
    expect(hasMoved(kept, theirs)).toBe(true);
  });

  test("a read over a version that changed no tick, as an install, goes on over that", () => {
    const held = withTick(chosen(), null, hive, true);
    expect(ticksAfterRead(held, chosen(savedVersion(5)))).toMatchObject({ ticks: { "@x/hive": true }, version: 5 });
    expect(ticksAfterRead(held, chosen())).toMatchObject({ ticks: { "@x/hive": true }, version: 4 });
  });

  test("a press of Save keeps them as they were drawn, whatever is proposed by the time the page was read again", () => {
    const proposing = (...proposed: string[]) =>
      enginesAnswer(["kafka", "hive", "redis"].map((id) => engineRow(id, { proposed: proposed.includes(id) })));
    const before = proposing("kafka", "redis");
    expect(ticksAfterRead(drawnTicks(before, null), before)).toBeNull();
    // Somebody removed the connection of one and made one of another.
    expect(ticksAfterRead(drawnTicks(before, null), proposing("kafka", "hive"))).toMatchObject({
      ticks: { "@x/redis": true, "@x/hive": false },
      version: 0,
    });
    const held = withTick(before, null, before.rows[1], true);
    expect(ticksAfterRead(drawnTicks(before, held), proposing("kafka"))).toMatchObject({
      ticks: { "@x/redis": true, "@x/hive": true },
    });
    const theirs = (...saved: string[]) =>
      enginesAnswer(
        ["kafka", "hive", "redis"].map((id) => engineRow(id, { saved: saved.includes(id) })),
        savedVersion(1, "bob"),
      );
    expect(hasMoved(ticksAfterRead(drawnTicks(before, null), theirs("hive")), theirs("hive"))).toBe(true);
    expect(ticksAfterRead(drawnTicks(before, null), theirs("kafka", "redis"))).toBeNull();
  });

  test("are gone where nothing can be chosen any more, and where somebody saved the same", () => {
    const held = withTick(chosen(), null, hive, true);
    const access = { writable: false, reason: "choice-unreadable" } as const;
    expect(ticksAfterRead(held, chosen({ access, newest: 5, saved: null }))).toBeNull();
    const same = enginesAnswer([kafka, engineRow("hive", { saved: true }), late, own], savedVersion(5));
    expect(ticksAfterRead(held, same)).toBeNull();
    expect(ticksAfterRead(null, same)).toBeNull();
  });
});

describe("whether the newest version is the change nobody answered", () => {
  const answer = chosen(savedVersion(5));
  const wentBack = (from: number | null) => ({
    version: 5,
    action: "choose" as const,
    author: "ann",
    createdAt: AT,
    engines: 1,
    added: [],
    removed: [],
    from,
    back: { comes: [], goes: [] },
  });

  test("a save, by its entries", () => {
    const saved = enginesAnswer([kafka, hive, odd], savedVersion(5));
    expect(isSavedAs(saved, 4, { inUse: ["@x/kafka"] })).toBe(true);
    expect(isSavedAs(saved, 4, { inUse: ["@x/kafka", "@x/hive"] })).toBe(false);
    expect(isSavedAs(saved, 3, { inUse: ["@x/kafka"] })).toBe(false);
    expect(isSavedAs({ ...saved, saved: null }, 4, { inUse: ["@x/kafka"] })).toBe(false);
  });

  test("a way back, by where it came from", () => {
    expect(isSavedAs({ ...answer, history: [wentBack(2)] }, 4, { restore: 2 })).toBe(true);
    expect(isSavedAs({ ...answer, history: [wentBack(null)] }, 4, { restore: 2 })).toBe(false);
    expect(isSavedAs({ ...answer, history: [{ version: 5, unreadable: true }] }, 4, { restore: 2 })).toBe(false);
  });
});

describe("the way back", () => {
  const line = (version: number, back: { comes: string[]; goes: string[] }) => ({
    version,
    action: "choose" as const,
    author: "ann",
    createdAt: AT,
    engines: 1,
    added: [],
    removed: [],
    from: null,
    back,
  });
  const nothing = { comes: [], goes: [] };
  const history = [
    line(4, nothing),
    { version: 3, unreadable: true } as const,
    line(2, { comes: ["hive"], goes: [] }),
    line(1, nothing),
  ];
  const offered = (answer: EnginesAnswer) => [4, 3, 2, 1, 0].filter((version) => canGoBackTo(answer, version));

  test("is offered to a version that can be read and has other engines in use", () => {
    expect(offered(chosen({ history }))).toEqual([2, 0]);
    expect(changeOfGoingBack(chosen({ history }), 2)).toEqual({ comes: ["hive"], goes: [] });
    expect(changeOfGoingBack(chosen({ history }), 3)).toEqual(nothing);
    // Every engine: what the newest leaves out comes, the refused one does not.
    expect(changeOfGoingBack(chosen({ history }), 0)).toEqual({ comes: ["hive", "late"], goes: [] });
    const everything = enginesAnswer([kafka], { ...savedVersion(4), history });
    expect(offered(everything)).toEqual([2]);
  });

  test("to every engine, where the newest version cannot be read, is told against what runs", () => {
    const access = { writable: false, reason: "choice-unreadable" } as const;
    expect(changeOfGoingBack(chosen({ access, saved: null, history }), 0)).toEqual({
      comes: ["hive", "late"],
      goes: [],
    });
  });

  test("to every one that can be read where the newest cannot, and to none where the page saves nothing", () => {
    const access = { writable: false, reason: "choice-unreadable" } as const;
    const unread = [{ version: 4, unreadable: true } as const, ...history.slice(1)];
    expect(offered(chosen({ access, saved: null, history: unread }))).toEqual([2, 1, 0]);
    const variable = { writable: false, reason: "variable", savesWithout: true } as const;
    expect(offered(chosen({ access: variable, history }))).toEqual([]);
  });
});

test("a search finds a package by an engine's name, its id or a compatible product, which it names", () => {
  const rows = [
    engineRow("kafka", { engines: [engineOfRow("kafka", { products: ["Redpanda"] })] }),
    engineRow("pair", {
      engines: [engineOfRow("hive", { products: ["Spark"] }), engineOfRow("sparksql", { products: [] })],
    }),
  ];
  expect([...searchRows(rows, "redp")]).toEqual([["@x/kafka", "Redpanda"]]);
  // One of the two engines has the text in its own name.
  expect([...searchRows(rows, "spark")]).toEqual([["@x/pair", null]]);
  expect([...searchRows(rows, "")]).toEqual([
    ["@x/kafka", null],
    ["@x/pair", null],
  ]);
  expect(searchRows(rows, "zzz").size).toBe(0);
});

test("the connections that stop are those of an engine in use now, by who has them", () => {
  const stored = [
    ...storedConnections("kafka", 2),
    ...storedConnections("hive", 1),
    { owner: "bob", id: null, name: null, engine: "kafka" },
    { owner: "bob", id: "c9", name: null, engine: "kafka" },
  ];
  const seeded = [{ id: "s1", name: "Events", engine: "kafka" }];
  const answer = chosen({ connections: { stored, unreadable: [], seeded, unreadableSources: [] } });
  expect(stoppedConnections(answer, ["kafka", "hive"])).toEqual([
    { owner: "ann@example.com", connections: ["kafka 1 (Kafka)", "kafka 2 (Kafka)"] },
    { owner: "bob", connections: ["Without a name (Kafka)", "c9 (Kafka)"] },
    { owner: null, connections: ["Events (Kafka)"] },
  ]);
  expect(stoppedConnections(answer, ["hive"])).toEqual([]);
});

test("a save is asked about where a connection stops, and where nobody can say that none does", () => {
  const lists = { stored: storedConnections("kafka", 1), unreadable: [], seeded: [], unreadableSources: [] };
  expect(needsConfirmation(chosen({ connections: lists }), ["kafka"])).toBe(true);
  expect(needsConfirmation(chosen({ connections: lists }), ["own"])).toBe(false);
  for (const unread of [{ unreadable: ["bob"] }, { unreadableSources: ["seeds"] as const }]) {
    const answer = chosen({ connections: { ...lists, ...unread } });
    expect(needsConfirmation(answer, ["own"])).toBe(true);
    // Nothing goes, or only what has not been in use here.
    expect(needsConfirmation(answer, [])).toBe(false);
    expect(needsConfirmation(answer, ["hive"])).toBe(false);
  }
});
