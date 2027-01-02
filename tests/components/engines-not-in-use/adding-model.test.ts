/** What the server's answer means for an engine the page's catalog lists as not in use (adding-model.ts). */
import { describe, expect, test } from "bun:test";
import { lineOf, restartStops } from "@/components/engines-not-in-use/adding-model";
import {
  engineOfRow,
  engineRow,
  enginesAnswer,
  savedVersion,
  storedConnections,
  unusedRow,
} from "../../helpers/engines-page-ui";

const SAVED = savedVersion(3);
const READ_ONLY = { writable: false, reason: "variable", savesWithout: true } as const;
const pair = (left: boolean, right: boolean, saved: boolean | null) =>
  engineRow("pair", {
    engines: [engineOfRow("left", { inUse: left }), engineOfRow("right", { inUse: right })],
    saved,
  });

describe("lineOf", () => {
  test("an engine of no package here, and one whose package was refused, has nothing to do", () => {
    expect(lineOf(enginesAnswer([unusedRow("kafka", { saved: false })], SAVED), "hive")).toEqual({ kind: "none" });
    const refused = enginesAnswer([unusedRow("kafka", { saved: true, state: "refused" })], SAVED);
    expect(lineOf(refused, "kafka")).toEqual({ kind: "none" });
  });

  test("one in use since the page was read, also where the choice is read-only", () => {
    const rows = [engineRow("kafka", { saved: true })];
    expect(lineOf(enginesAnswer(rows, SAVED), "kafka")).toEqual({ kind: "running" });
    expect(lineOf(enginesAnswer(rows, { access: READ_ONLY }), "kafka")).toEqual({ kind: "running" });
  });

  test("nothing where the choice is read-only, whatever was saved", () => {
    for (const saved of [true, false]) {
      const answer = enginesAnswer([unusedRow("kafka", { saved })], { ...SAVED, access: READ_ONLY });
      expect(lineOf(answer, "kafka")).toEqual({ kind: "none" });
    }
  });

  test("one in the saved version waits for the restart, with the other engine of its package", () => {
    expect(lineOf(enginesAnswer([unusedRow("kafka", { saved: true })], SAVED), "kafka")).toEqual({
      kind: "waits",
      names: ["Kafka"],
    });
    expect(lineOf(enginesAnswer([pair(false, false, true)], SAVED), "right")).toEqual({
      kind: "waits",
      names: ["Left", "Right"],
    });
    // The variable had one of the two in use, and was taken away since: only the other waits.
    expect(lineOf(enginesAnswer([pair(true, false, true)], SAVED), "right")).toEqual({
      kind: "waits",
      names: ["Right"],
    });
  });

  test("any other can be added, by its package", () => {
    expect(lineOf(enginesAnswer([unusedRow("kafka", { saved: false })], SAVED), "kafka")).toEqual({
      kind: "addable",
      package: "@x/kafka",
    });
    expect(lineOf(enginesAnswer([pair(false, false, null)], SAVED), "left")).toEqual({
      kind: "addable",
      package: "@x/pair",
    });
  });
});

describe("restartStops", () => {
  test("names what the next restart takes out of use and the connections that stop with it", () => {
    const stored = (id: string | null, name: string | null, engine = "hive") => ({
      owner: "ann@example.com",
      id,
      name,
      engine,
    });
    const answer = enginesAnswer(
      [engineRow("hive", { saved: false }), engineRow("redis", { saved: true }), unusedRow("kafka", { saved: false })],
      {
        ...SAVED,
        connections: {
          stored: [
            stored("h1", "Warehouse"),
            stored("h2", null),
            stored(null, null),
            stored("r1", "Cache", "redis"),
            ...storedConnections("kafka", 1),
          ],
          unreadable: [],
          seeded: [
            { id: "s1", name: "Lake", engine: "hive" },
            { id: "s2", name: "Shared cache", engine: "redis" },
          ],
          unreadableSources: [],
        },
      },
    );
    expect(restartStops(answer)).toEqual({
      goes: ["Hive"],
      connections: [
        { name: "Warehouse", owner: "ann@example.com" },
        { name: "h2", owner: "ann@example.com" },
        { name: "Without a name", owner: "ann@example.com" },
        { name: "Lake", owner: null },
      ],
    });
  });

  test("nothing where the restart only adds", () => {
    const answer = enginesAnswer([engineRow("redis", { saved: true }), unusedRow("kafka", { saved: true })], {
      ...SAVED,
      connections: { stored: storedConnections("redis", 2), unreadable: [], seeded: [], unreadableSources: [] },
    });
    expect(restartStops(answer)).toEqual({ goes: [], connections: [] });
  });
});
