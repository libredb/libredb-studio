/**
 * The function table's slots and the check of a function's answer (docs/providers/CONTRACT.md, clause M-32):
 * `readFunctionSlots` reads the names an engine states at the table's slots by their descriptors, and
 * `checkFunctionAnswer` holds what a function Studio calls answered to its slot's form and bound, answering Studio's own
 * copy of a container. Each case builds its answers in memory; no function of an answer is called.
 */
import { describe, expect, test } from "bun:test";
import {
  type AnsweredFunctionSlot,
  checkFunctionAnswer,
  COMPOSED_STATEMENT_MAX_BYTES,
  ESTIMATE_NAME_MAX_CHARACTERS,
  FUNCTION_ANSWER_FORMS,
  FUNCTION_TABLE_SLOTS,
  readFunctionSlots,
  SHAPE_TEST_MAX_BYTES,
} from "@libredb/provider-sdk/calls";

const COLUMNS = "/agent/overlay/dialect/catalogRead/compose/columns";
const SCHEMA = "/agent/overlay/dialect/catalogRead/declaredSchema";
const EMAIL = "/agent/overlay/dialect/profileComposition/shapeTests/email";
const BUILD = "/agent/overlay/dialect/statistics/build";

/** What `checkFunctionAnswer` answered for `answer` at `slot`, as `read` or the refusal. */
function verdict(slot: AnsweredFunctionSlot, answer: unknown, handed: readonly unknown[] = []): string {
  const check = checkFunctionAnswer(slot, answer, handed);
  return check.kind === "read" ? "read" : check.refusal;
}

describe("readFunctionSlots", () => {
  test("reads the names an engine states at the table's thirteen slots in their order, once at each slot", () => {
    expect(FUNCTION_TABLE_SLOTS).toHaveLength(13);
    const engine = {
      agent: {
        overlay: {
          dialect: {
            catalogRead: {
              compose: { columns: "catalog", relations: "catalog", indexes: "indexes", statistics: "stats" },
              declaredSchema: null,
              retry: null,
              mapRows: "mapRows",
            },
            profileComposition: null,
            statistics: { build: "build" },
            catalogCapture: null,
          },
          grounding: "grounding",
        },
      },
    };

    expect(readFunctionSlots(engine)).toEqual({
      names: [
        { slot: COLUMNS, name: "catalog" },
        { slot: "/agent/overlay/dialect/catalogRead/compose/relations", name: "catalog" },
        { slot: "/agent/overlay/dialect/catalogRead/compose/indexes", name: "indexes" },
        { slot: "/agent/overlay/dialect/catalogRead/compose/statistics", name: "stats" },
        { slot: "/agent/overlay/dialect/catalogRead/mapRows", name: "mapRows" },
        { slot: BUILD, name: "build" },
        { slot: "/agent/overlay/grounding", name: "grounding" },
      ],
      unread: [],
    });
    expect(readFunctionSlots({ agent: { statementLanguage: null, overlay: null } })).toEqual({ names: [], unread: [] });
  });

  test("an accessor is reported once and its getter never called, and a value of another type is reported unread", () => {
    let calls = 0;
    const dialect = { catalogRead: "catalogRead", statistics: { build: 5 } };
    Object.defineProperty(dialect, "profileComposition", {
      enumerable: true,
      get() {
        calls += 1;
        return null;
      },
    });

    expect(readFunctionSlots({ agent: { overlay: { dialect, grounding: null } } })).toEqual({
      names: [],
      unread: [
        { kind: "unreadable", pointer: "/agent/overlay/dialect/catalogRead" },
        { kind: "accessor", pointer: "/agent/overlay/dialect/profileComposition" },
        { kind: "unreadable", pointer: BUILD },
      ],
    });
    expect(calls).toBe(0);
  });
});

describe("checkFunctionAnswer", () => {
  test("a text slot's answer is held to its form and bound, a promise refused whatever the slot", () => {
    const rows: [AnsweredFunctionSlot, number, boolean][] = [
      [COLUMNS, COMPOSED_STATEMENT_MAX_BYTES, false],
      [EMAIL, SHAPE_TEST_MAX_BYTES, false],
      [SCHEMA, 128, true],
    ];
    for (const [slot, bound, characters] of rows) {
      const promise = Promise.resolve("SELECT 1");
      expect({
        slot,
        within: verdict(slot, "x".repeat(bound)),
        past: verdict(slot, "x".repeat(bound + 1)),
        empty: verdict(slot, ""),
        number: verdict(slot, 42),
        object: verdict(slot, { toString: () => "SELECT 1" }),
        promise: verdict(slot, promise),
      }).toEqual({
        slot,
        within: "read",
        past: "over-bound",
        empty: "empty",
        number: "wrong-form",
        object: "wrong-form",
        promise: "thenable",
      });
      // A byte bound counts UTF-8 bytes, a character bound characters: two bytes each, half the bound in characters.
      expect({ slot, wide: verdict(slot, "é".repeat(bound / 2 + 1)) }).toEqual({
        slot,
        wide: characters ? "read" : "over-bound",
      });
    }
    const read = checkFunctionAnswer(COLUMNS, "SELECT 1", []);
    expect(read).toEqual({ kind: "read", answer: "SELECT 1" });
  });

  test("a statistics builder's answer is copied into Studio's own map of frozen plain objects, held to the rows it was handed", () => {
    const rows = [{ t: "a" }, { t: "b" }, { t: "c" }];
    const answer = new Map([
      ["main.a", { estimatedRows: 10, columns: [{ column: "id", distinct: -1, nullFraction: 0 }], extra: "dropped" }],
      ["main.b", { estimatedRows: null, columns: [] }],
    ]);
    const check = checkFunctionAnswer(BUILD, answer, [rows]);

    expect(check.kind).toBe("read");
    if (check.kind !== "read") return;
    expect(check.answer).not.toBe(answer);
    expect([...check.answer]).toEqual([
      ["main.a", { estimatedRows: 10, columns: [{ column: "id", distinct: -1, nullFraction: 0 }] }],
      ["main.b", { estimatedRows: null, columns: [] }],
    ]);
    const first = check.answer.get("main.a");
    expect([Object.isFrozen(first), Object.isFrozen(first?.columns), Object.isFrozen(first?.columns[0])]).toEqual([
      true,
      true,
      true,
    ]);
    // The package's own objects are left as they were.
    expect(Object.isFrozen(answer.get("main.a"))).toBe(false);
  });

  test("a statistics builder's answer that is no Map, is past its bound or holds a member of another form is refused", () => {
    const rows = [{}, {}];
    const estimate = { estimatedRows: 1, columns: [] };
    class Estimates extends Map<string, unknown> {}
    let calls = 0;
    const accessor = Object.defineProperty({ columns: [] }, "estimatedRows", {
      enumerable: true,
      get() {
        calls += 1;
        return 1;
      },
    });
    const cases: [string, unknown, string][] = [
      ["a plain object", { "main.a": estimate }, "wrong-form"],
      ["a subclass of Map", new Estimates([["main.a", estimate]]), "wrong-form"],
      [
        "more tables than rows",
        new Map([
          ["a", estimate],
          ["b", estimate],
          ["c", estimate],
        ]),
        "over-bound",
      ],
      [
        "more column estimates than rows",
        new Map([
          ["a", { estimatedRows: 1, columns: [0, 1, 2].map(() => ({ column: "c", distinct: 1, nullFraction: 0 })) }],
        ]),
        "over-bound",
      ],
      ["a non-finite row estimate", new Map([["a", { estimatedRows: Number.NaN, columns: [] }]]), "wrong-form"],
      [
        "an infinite distinct count",
        new Map([
          ["a", { estimatedRows: 1, columns: [{ column: "c", distinct: Number.POSITIVE_INFINITY, nullFraction: 0 }] }],
        ]),
        "wrong-form",
      ],
      [
        "a table name past its bound",
        new Map([["t".repeat(ESTIMATE_NAME_MAX_CHARACTERS + 1), estimate]]),
        "wrong-form",
      ],
      ["a key that is no text", new Map([[1, estimate]]), "wrong-form"],
      ["a value that is no record", new Map([["a", [1, []]]]), "wrong-form"],
      ["columns that are no list", new Map([["a", { estimatedRows: 1, columns: {} }]]), "wrong-form"],
      ["a row estimate behind a getter", new Map([["a", accessor]]), "wrong-form"],
      ["a promise", Promise.resolve(new Map()), "thenable"],
    ];
    for (const [name, answer, refusal] of cases) {
      expect({ name, verdict: verdict(BUILD, answer, [rows]) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
    expect(Object.keys(FUNCTION_ANSWER_FORMS)).toHaveLength(8);
  });
});
