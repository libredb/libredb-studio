/**
 * A package engine's dialect requests (src/lib/provider-host/dialect-requests.ts): `writePackageRequest` calls the
 * function a package engine's dialect row names for a tree click or for Generate Query, through Studio's one entry into
 * the package's function table, with a frozen copy of the object's path, of its columns' names and types and of the
 * scope saying whether the path names one key, holding the readable pieces and the read-only mode the caller states,
 * and nothing else, and answers its text as the request; a function that declines writes nothing and is refused in
 * Studio's fixed sentence, and a refused answer or a
 * throw is Studio's `PackageFunctionError`, quoting nothing the function wrote.
 *
 * Engines are planted (./planted-editor-engine, no engine id of Studio's), each with its own two functions; every
 * marker is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { DIALECT_REQUEST_MAX_BYTES, type ProviderFunction } from "@libredb/provider-sdk/calls";
import type { ColumnSchema } from "@/lib/types";
import { GeneratorRefusedError } from "@/lib/db/query-generators";
import { logger } from "@/lib/logger";
import {
  isDeclaredRowAction,
  isRequestReadRangeList,
  PACKAGE_REQUEST_DECLINED_SENTENCE,
  writePackageRequest,
  writePackageRowAction,
} from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { PLANTED_ROW_ACTION_MODEL, plantedEditorEngine } from "../../../helpers/planted-editor-engine";

/** The scope of a tree click and Generate Query on a connection that is not read-only, whose path names no single key. */
const NO_KEY = { namesKey: false, readOnly: false } as const;

/** A planted engine whose tree click and Generate Query requests are written by `table` and `select`. */
function engineWriting(table: ProviderFunction, select: ProviderFunction = table) {
  return plantedEditorEngine({ requests: { table, select } }).record;
}

/** What a call answered, or the error it threw. */
function outcomeOf(call: () => unknown): { readonly answer?: unknown; readonly error?: unknown } {
  try {
    return { answer: call() };
  } catch (error) {
    return { error };
  }
}

describe("writePackageRequest", () => {
  test("a package engine's tree click writes the request its package wrote for the object", () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const json = engineWriting(
      (...args: never[]) => {
        handed.push(args);
        const path = args[0] as readonly string[];
        return JSON.stringify({ read: [path[path.length - 1]] }, null, 2);
      },
      (...args: never[]) => {
        handed.push(args);
        const path = args[0] as readonly string[];
        return JSON.stringify({ read: [path[path.length - 1]], count: 10 }, null, 2);
      },
    );
    const text = engineWriting((path: readonly string[]) => `walk ${path[path.length - 1]}`);
    const path = ["u1", marker];

    expect(writePackageRequest(json, "table", path, [], NO_KEY)).toBe(`{\n  "read": [\n    "${marker}"\n  ]\n}`);
    expect(writePackageRequest(json, "select", path, [], NO_KEY)).toBe(
      `{\n  "read": [\n    "${marker}"\n  ],\n  "count": 10\n}`,
    );
    expect(writePackageRequest(text, "table", path, [], NO_KEY)).toBe(`walk ${marker}`);
    expect(writePackageRequest(text, "select", path, [], NO_KEY)).toBe(`walk ${marker}`);
    // Each function was handed the path, as a frozen copy, never the caller's own list, and the caller's no columns.
    expect(handed).toHaveLength(2);
    for (const args of handed) {
      expect(args).toEqual([path, [], NO_KEY]);
      expect(args[0]).not.toBe(path);
      expect(Object.isFrozen(args[0])).toBe(true);
    }
    expect(Object.isFrozen(path)).toBe(false);
  });

  test("a package engine's request function is handed the object's columns, as names and types alone, deep-frozen", () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const engine = engineWriting(
      (path: readonly string[]) => `walk ${path[path.length - 1]}`,
      (...args: never[]) => {
        handed.push(args);
        const [path, columns] = args as unknown as [readonly string[], readonly { name: string; type: string }[]];
        return [path[path.length - 1], ...columns.map(({ name, type }) => `${name} ${type}`)].join("\n");
      },
    );
    const path = ["u1", marker];
    const columns: ColumnSchema[] = [
      { name: `v${marker}`, type: "Vector(3)", nullable: true, isPrimary: false, provenance: "sampled" },
      { name: "id", type: "text", nullable: false, isPrimary: true, defaultValue: "none" },
    ];

    expect(writePackageRequest(engine, "select", path, columns, NO_KEY)).toBe(
      `${marker}\nv${marker} Vector(3)\nid text`,
    );
    expect(handed).toHaveLength(1);
    const [handedPath, handedColumns] = handed[0] as [readonly string[], readonly Record<string, unknown>[]];
    expect(handed[0]).toEqual([
      path,
      [
        { name: `v${marker}`, type: "Vector(3)" },
        { name: "id", type: "text" },
      ],
      NO_KEY,
    ]);
    expect(handedColumns.map((column) => Object.keys(column))).toEqual([
      ["name", "type"],
      ["name", "type"],
    ]);
    expect([handedPath, handedColumns, ...handedColumns].every((value) => Object.isFrozen(value))).toBe(true);
    expect(handedPath).not.toBe(path);
    expect(handedColumns[0]).not.toBe(columns[0]);
    // The caller's own rows are untouched.
    expect(Object.isFrozen(columns) || Object.isFrozen(columns[0])).toBe(false);
    expect(Object.keys(columns[0])).toContain("provenance");
  });

  test("a request at the bound is answered, and one past it is refused in Studio's sentence", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The planted package writes its request from the columns: a text as long as the first column's type reads.
      const engine = engineWriting((path: readonly string[], columns: readonly { type: string }[]) =>
        "x".repeat(Number(columns[0]?.type ?? path.length)),
      );
      const sized = (n: number): ColumnSchema[] => [{ name: "n", type: String(n), nullable: false, isPrimary: false }];

      const atBound = writePackageRequest(engine, "select", ["u1", "o"], sized(DIALECT_REQUEST_MAX_BYTES), NO_KEY);
      expect(atBound.length).toBe(DIALECT_REQUEST_MAX_BYTES);
      expect(logged).not.toHaveBeenCalled();

      const { error } = outcomeOf(() =>
        writePackageRequest(engine, "select", ["u1", "o"], sized(DIALECT_REQUEST_MAX_BYTES + 1), NO_KEY),
      );
      expect(error).toBeInstanceOf(PackageFunctionError);
      expect((error as PackageFunctionError).kind).toBe("over-bound");
      expect((error as Error).message).toBe(
        `The function the provider package engine "${engine.id}" names for its Generate Query request answered past its slot's bound, so Studio composed nothing from it.`,
      );
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });

  test("a refused or declined request writes nothing and its sentence quotes nothing", () => {
    const marker = randomUUID();
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const declining = engineWriting(() => null);
      const declined = outcomeOf(() => writePackageRequest(declining, "table", ["u1", marker], [], NO_KEY));
      expect(declined.error).toBeInstanceOf(GeneratorRefusedError);
      expect((declined.error as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);
      expect(logged).not.toHaveBeenCalled();

      const cases: [string, ProviderFunction, PackageFunctionError["kind"]][] = [
        ["over its bound", () => `${marker}${"x".repeat(DIALECT_REQUEST_MAX_BYTES)}`, "over-bound"],
        ["holding a tab", () => `walk\t${marker}`, "control-character"],
        ["holding a line separator", () => `walk\u2028${marker}`, "format-character"],
        ["a promise", () => Promise.resolve(`walk ${marker}`), "thenable"],
        [
          "a throw",
          () => {
            throw new Error(`no such object ${marker}`);
          },
          "threw",
        ],
      ];
      for (const [name, fn, kind] of cases) {
        logged.mockClear();
        const engine = engineWriting(fn);
        const { error } = outcomeOf(() => writePackageRequest(engine, "select", ["u1", marker], [], NO_KEY));
        expect({
          name,
          refused: error instanceof PackageFunctionError,
          kind: (error as PackageFunctionError).kind,
        }).toEqual({ name, refused: true, kind });
        const message = (error as Error).message;
        expect(message).not.toContain(marker);
        expect(message).not.toContain("walk");
        expect(message).toContain("its Generate Query request");
        expect(logged).toHaveBeenCalledTimes(1);
        const [line, named] = logged.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(line).not.toContain(marker);
        expect(named).toEqual({ engine: engine.id, slot: "/editor/dialect/requestFunctions/select", kind });
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("a request function is handed a frozen scope saying whether the path names one key, as the caller says", () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const engine = engineWriting((...args: never[]) => {
      handed.push(args);
      const [path, , scope] = args as unknown as [readonly string[], unknown, { namesKey: boolean }];
      return `${scope.namesKey ? "read" : "walk"} ${path[path.length - 1]}`;
    });
    const path = ["u1", `${marker}:*`];

    expect(writePackageRequest(engine, "table", path, [], { namesKey: true, readOnly: false })).toBe(
      `read ${marker}:*`,
    );
    expect(writePackageRequest(engine, "table", path, [], NO_KEY)).toBe(`walk ${marker}:*`);
    expect(handed.map((args) => args[2])).toEqual([
      { namesKey: true, readOnly: false },
      { namesKey: false, readOnly: false },
    ]);
    expect(handed.every((args) => args.length === 3 && Object.isFrozen(args[2]))).toBe(true);
  });

  test("a request function is handed the frozen readable pieces and the read-only mode, as the caller says", () => {
    const marker = randomUUID();
    const handed: unknown[] = [];
    const engine = engineWriting((...args: never[]) => {
      handed.push(args[2]);
      const scope = args[2] as unknown as { readOnly: boolean; readRanges?: readonly { key?: string }[] };
      return `${scope.readOnly ? "read" : "write"} ${scope.readRanges?.[0]?.key ?? "all"}`;
    });
    const path = ["u1", marker];
    const readRanges = [
      { key: `${marker}/a` },
      { prefix: `${marker}/b/` },
      { start: `${marker}/c`, end: `${marker}/d` },
    ];

    expect(writePackageRequest(engine, "table", path, [], { namesKey: false, readRanges, readOnly: true })).toBe(
      `read ${marker}/a`,
    );
    expect(writePackageRequest(engine, "table", path, [], { namesKey: false, readRanges: [], readOnly: false })).toBe(
      "write all",
    );
    expect(writePackageRequest(engine, "table", path, [], NO_KEY)).toBe("write all");
    expect(handed).toEqual([
      { namesKey: false, readRanges, readOnly: true },
      { namesKey: false, readRanges: [], readOnly: false },
      { namesKey: false, readOnly: false },
    ]);
    const [stated] = handed as { readRanges: readonly object[] }[];
    expect(stated.readRanges).not.toBe(readRanges);
    expect([stated, stated.readRanges, ...stated.readRanges].every((value) => Object.isFrozen(value))).toBe(true);
    expect(Object.hasOwn(handed[2] as object, "readRanges")).toBe(false);
    // The caller's own pieces are untouched.
    expect(Object.isFrozen(readRanges) || Object.isFrozen(readRanges[0])).toBe(false);
  });

  test("a path of no segments is refused before the package is called", () => {
    let calls = 0;
    const engine = engineWriting(() => {
      calls += 1;
      return "walk";
    });
    expect(() => writePackageRequest(engine, "table", [], [], NO_KEY)).toThrow(
      "Cannot generate a query: the object address has no segments.",
    );
    expect(calls).toBe(0);
  });
});

/** A planted engine declaring `PLANTED_ROW_ACTION_MODEL`'s row actions, whose row action requests `rowAction` writes. */
function engineWritingRowActions(rowAction: ProviderFunction) {
  const unused = () => {
    throw new Error("a row action never calls the tree click's or Generate Query's function");
  };
  return plantedEditorEngine({
    model: PLANTED_ROW_ACTION_MODEL,
    requests: { table: unused, select: unused, rowAction },
  }).record;
}

describe("writePackageRowAction", () => {
  test("a package engine's row action writes the request its package wrote, handed a frozen path, the action's id, its kind and the read-only mode alone", () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const engine = engineWritingRowActions((...args: never[]) => {
      handed.push(args);
      const [path, actionId, scope] = args as unknown as [
        readonly string[],
        string,
        { readonly kind: string; readonly readOnly: boolean },
      ];
      return `${actionId} ${path.at(-1)} ${scope.kind} ${scope.readOnly}`;
    });
    const path = ["shelf", marker];
    // The caller's scope may hold more than the two members; only those two reach the package.
    const scope = { kind: "widgets", readOnly: true, namesKey: true } as { kind: string; readOnly: boolean };

    expect(writePackageRowAction(engine, path, "inspect", scope)).toBe(`inspect ${marker} widgets true`);
    expect(writePackageRowAction(engine, path, "trace", { kind: "widgets", readOnly: false })).toBe(
      `trace ${marker} widgets false`,
    );
    expect(handed).toEqual([
      [path, "inspect", { kind: "widgets", readOnly: true }],
      [path, "trace", { kind: "widgets", readOnly: false }],
    ]);
    for (const args of handed) {
      expect(args).toHaveLength(3);
      expect(args[0]).not.toBe(path);
      expect(Object.isFrozen(args[0])).toBe(true);
      expect(Object.isFrozen(args[2])).toBe(true);
      expect(Object.keys(args[2] as object)).toEqual(["kind", "readOnly"]);
    }
    expect(Object.isFrozen(path)).toBe(false);
  });

  test("a declined row action writes nothing and is refused in Studio's sentence, and a throw or a refused answer quotes nothing", () => {
    const marker = randomUUID();
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const declined = outcomeOf(() =>
        writePackageRowAction(
          engineWritingRowActions(() => null),
          ["shelf", marker],
          "inspect",
          {
            kind: "widgets",
            readOnly: false,
          },
        ),
      );
      expect(declined.error).toBeInstanceOf(GeneratorRefusedError);
      expect((declined.error as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);
      expect(logged).not.toHaveBeenCalled();

      const cases: [string, ProviderFunction, PackageFunctionError["kind"]][] = [
        ["holding a carriage return", () => `inspect\r${marker}`, "control-character"],
        ["over its bound", () => `${marker}${"x".repeat(DIALECT_REQUEST_MAX_BYTES)}`, "over-bound"],
        [
          "a throw",
          () => {
            throw new Error(`no such widget ${marker}`);
          },
          "threw",
        ],
      ];
      for (const [name, fn, kind] of cases) {
        logged.mockClear();
        const engine = engineWritingRowActions(fn);
        const { error } = outcomeOf(() =>
          writePackageRowAction(engine, ["shelf", marker], "inspect", { kind: "widgets", readOnly: false }),
        );
        expect({
          name,
          refused: error instanceof PackageFunctionError,
          kind: (error as PackageFunctionError).kind,
        }).toEqual({ name, refused: true, kind });
        const message = (error as Error).message;
        expect(message).not.toContain(marker);
        expect(message).toContain("its row action request");
        expect(logged).toHaveBeenCalledTimes(1);
        const [line, named] = logged.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(line).toContain("[editor]");
        expect(line).not.toContain(marker);
        expect(named).toEqual({ engine: engine.id, slot: "/editor/dialect/requestFunctions/rowAction", kind });
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("an action the engine does not declare for the object's kind is a host defect, and the package is never called", () => {
    let calls = 0;
    const engine = engineWritingRowActions(() => {
      calls += 1;
      return "inspect";
    });
    expect(isDeclaredRowAction(engine, "widgets", "inspect")).toBe(true);
    expect(isDeclaredRowAction(engine, "widgets", "trace")).toBe(true);
    // An id the model declares for no kind, and an id it declares for another kind than the object's.
    expect(isDeclaredRowAction(engine, "widgets", "undeclared")).toBe(false);
    expect(isDeclaredRowAction(engine, "gadgets", "inspect")).toBe(false);
    expect(isDeclaredRowAction(engine, "missing", "inspect")).toBe(false);
    // An engine that states no object model declares no row action.
    const modelless = plantedEditorEngine({ requests: { table: () => "t", select: () => "s" } }).record;
    expect(isDeclaredRowAction(modelless, "widgets", "inspect")).toBe(false);

    for (const [kind, actionId] of [
      ["widgets", "undeclared"],
      ["gadgets", "inspect"],
    ] as const) {
      const { error } = outcomeOf(() =>
        writePackageRowAction(engine, ["shelf", "w"], actionId, { kind, readOnly: false }),
      );
      expect(error).toBeInstanceOf(TypeError);
    }
    expect(calls).toBe(0);
    // A path of no segments is refused first, in the generators' sentence, before anything else is read.
    expect(() => writePackageRowAction(engine, [], "inspect", { kind: "widgets", readOnly: false })).toThrow(
      "Cannot generate a query: the object address has no segments.",
    );
    expect(calls).toBe(0);
  });
});

describe("isRequestReadRangeList", () => {
  test("the readable pieces a caller outside Studio's process sends are a bounded list of key, prefix or range records and nothing else", () => {
    const text = randomUUID();
    const nullPrototype = Object.assign(Object.create(null) as object, { prefix: text });
    for (const value of [
      [],
      [{ key: text }, { prefix: text }, { start: text, end: text }, { end: text, start: text }],
      [nullPrototype],
      Array.from({ length: 65_536 }, () => ({ key: "k" })),
    ]) {
      expect(isRequestReadRangeList(value)).toBe(true);
    }
    class Piece {
      key = text;
    }
    // A list with a hole at index 1, which no JSON body can carry but a caller in process can hand.
    const holed: unknown[] = [{ key: text }];
    holed[2] = { key: text };
    for (const [name, value] of [
      ["not a list", { key: text }],
      ["null", null],
      ["a text", [text]],
      ["null in the list", [null]],
      ["a piece holding another member", [{ key: text, note: "x" }]],
      ["a key and a prefix", [{ key: text, prefix: text }]],
      ["a key that is a number", [{ key: 1 }]],
      ["a start with no end", [{ start: text }]],
      ["an end with no start", [{ end: text }]],
      ["an empty record", [{}]],
      ["a class instance", [new Piece()]],
      ["a symbol-keyed member", [{ key: text, [Symbol(text)]: text }]],
      ["one piece past the bound", Array.from({ length: 65_537 }, () => ({ key: "k" }))],
      ["a list with a hole", holed],
    ] as const) {
      expect([name, isRequestReadRangeList(value)]).toEqual([name, false]);
    }
  });
});
