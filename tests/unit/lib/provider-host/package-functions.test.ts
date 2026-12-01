/**
 * Studio's one entry into a provider package's function table (src/lib/provider-host/package-functions.ts,
 * docs/providers/CONTRACT.md, clause M-32): `callPackageFunction` calls the function the admitted manifest names at a
 * slot Studio binds, synchronously, with frozen copies of its arguments, and holds the answer to the slot's form with
 * the SDK's `checkFunctionAnswer`. A refused answer or a throw is Studio's `PackageFunctionError` naming the engine and
 * the slot, logged once by engine, slot and kind, the thrown text in neither; a throw carrying a composed SQL reason code is Studio's
 * `AgentComposedSqlError` of that code, in Studio's words.
 *
 * `callCaptureBuilder` calls a catalog capture's builder through the same entry, with a copy of the rows by kind and a
 * resolver that answers only during the call, and refuses a table whose kind that resolver did not answer.
 *
 * Engines are planted (`acme<case>` ids), built from the SDK's minimal manifest with an SQL overlay naming eight of the
 * nine functions Studio binds, and the capture builder where a case states one, served through Studio's server catalog
 * composer; every marker is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { CatalogRows, ComposedKindResolver } from "@libredb/provider-sdk/agent";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { AgentComposedSqlError } from "@/lib/agent/composed-sql-primitives";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { callCaptureBuilder, callPackageFunction, PackageFunctionError } from "@/lib/provider-host/package-functions";
import { admittedFor, admittedManifest, type EditableEngine } from "../../../helpers/package-catalog";

const COLUMNS = "/agent/overlay/dialect/catalogRead/compose/columns";
const RELATIONS = "/agent/overlay/dialect/catalogRead/compose/relations";
const SCHEMA = "/agent/overlay/dialect/catalogRead/declaredSchema";
const EMAIL = "/agent/overlay/dialect/profileComposition/shapeTests/email";
const BUILD = "/agent/overlay/dialect/statistics/build";
const CAPTURE = "/agent/overlay/dialect/catalogCapture/build";

/**
 * The engine's agent overlay: an SQL dialect naming eight of the nine functions Studio binds, two composers under one
 * name, and the capture builder `captureBuild` where `capture` is true.
 */
function withSqlOverlay(engine: EditableEngine, capture = false): void {
  (engine as Record<string, unknown>).agent = {
    statementLanguage: "sql",
    overlay: {
      dialect: {
        catalogRead: {
          compose: {
            columns: "catalogColumns",
            relations: "catalogColumns",
            indexes: "catalogIndexes",
            statistics: "catalogStatistics",
          },
          declaredSchema: "declaredSchema",
          retry: null,
          commandShaped: false,
          mapRows: null,
        },
        planEstimate: { kind: "prefix", prefix: "EXPLAIN QUERY PLAN" },
        profileComposition: {
          shapeTests: { email: "emailShapeTest", digitRun: "digitRunShapeTest" },
          incomparableType: { source: "\\bjson\\b", flags: "i" },
          uncountableType: null,
        },
        statistics: { probe: null, build: "statisticsBuild", limitNote: null },
        catalogCapture: capture ? { kinds: ["columns", "indexes"], build: "captureBuild", kindWords: [] } : null,
      },
      grounding: null,
    },
  };
}

let counter = 0;

/**
 * A planted SQL package engine whose functions are `functions` over defaults that answer a fixed text; it states the
 * capture builder where `functions` holds one.
 */
function engineWith(functions: Record<string, ProviderFunction> = {}): EngineRecord {
  counter += 1;
  const id = `acmefn${counter}`;
  const table: Record<string, ProviderFunction> = {
    catalogColumns: () => "SELECT name FROM catalog",
    catalogIndexes: () => "SELECT name FROM indexes",
    catalogStatistics: () => "SELECT name FROM statistics",
    declaredSchema: (schema: string) => schema.toLowerCase(),
    emailShapeTest: (quoted: string) => `${quoted} LIKE '%@%'`,
    digitRunShapeTest: (quoted: string) => `${quoted} GLOB '*[0-9]*'`,
    statisticsBuild: () => new Map(),
    ...functions,
  };
  const manifest = admittedManifest(id, (engine) => withSqlOverlay(engine, "captureBuild" in functions));
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: table } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

const quote = (value: string): string => `'${value}'`;

/** The rows a capture read, two of `columns` and one of `indexes`, each a fresh record. */
function capturedRows(): Map<"columns" | "indexes", Record<string, unknown>[]> {
  return new Map([
    [
      "columns",
      [
        { table_name: "orders", column_name: "id", word: "table" },
        { table_name: "orders", column_name: "total", word: "table" },
      ],
    ],
    ["indexes", [{ table_name: "orders", index_name: "orders_pk" }]],
  ]);
}

/** A resolver answering `table` for the word `table` and nothing for any other word. */
const tableResolver: ComposedKindResolver = (word) => (word === "table" ? "table" : undefined);

/** One table of a capture's answer, named `name`, its members empty but for `extra`. */
function capturedTable(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name, columns: [], indexes: [], foreignKeys: [], ...extra };
}

/** What a call answered, or the error it threw. */
function outcomeOf(call: () => unknown): { readonly answer?: unknown; readonly error?: unknown } {
  try {
    return { answer: call() };
  } catch (error) {
    return { error };
  }
}

describe("callPackageFunction", () => {
  test("each slot's answer is held to its form and bound, and a refused answer or a throw names the engine and the slot in Studio's words", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const cases: [string, string, ProviderFunction, string | undefined][] = [
        [COLUMNS, "catalogColumns", () => "SELECT 1", undefined],
        [COLUMNS, "catalogColumns", () => 42, "wrong-form"],
        [COLUMNS, "catalogColumns", () => ({ sql: "SELECT 1" }), "wrong-form"],
        [COLUMNS, "catalogColumns", () => "", "empty"],
        [COLUMNS, "catalogColumns", () => "x".repeat(16_385), "over-bound"],
        [EMAIL, "emailShapeTest", () => "x".repeat(1_025), "over-bound"],
        [SCHEMA, "declaredSchema", () => "s".repeat(129), "over-bound"],
        [BUILD, "statisticsBuild", () => ({ "main.a": { estimatedRows: 1, columns: [] } }), "wrong-form"],
        [
          BUILD,
          "statisticsBuild",
          () => new Map([["main.a", { estimatedRows: Number.NaN, columns: [] }]]),
          "wrong-form",
        ],
        [
          BUILD,
          "statisticsBuild",
          () =>
            new Map([
              ["a", { estimatedRows: 1, columns: [] }],
              ["b", { estimatedRows: 1, columns: [] }],
            ]),
          "over-bound",
        ],
      ];
      const argumentsOf = (slot: string): never =>
        (slot === COLUMNS
          ? [{ table: "orders" }, quote]
          : slot === EMAIL
            ? ['"email"', "%@%"]
            : slot === SCHEMA
              ? ["MAIN"]
              : [[{ table_name: "a" }]]) as never;
      for (const [slot, name, fn, refusal] of cases) {
        const engine = engineWith({ [name]: fn });
        const outcome = outcomeOf(() => callPackageFunction(engine, slot as typeof COLUMNS, argumentsOf(slot)));
        if (refusal === undefined) {
          expect({ slot, answer: outcome.answer }).toEqual({ slot, answer: "SELECT 1" });
          continue;
        }
        expect({ slot, error: outcome.error }).toEqual({
          slot,
          error: expect.objectContaining({ name: "PackageFunctionError", engine: engine.id, slot, kind: refusal }),
        });
        expect(outcome.error).toBeInstanceOf(PackageFunctionError);
        expect((outcome.error as Error).message).toContain(`"${engine.id}"`);
      }
      // Each refusal is logged once, by engine, slot and kind.
      expect(logged).toHaveBeenCalledTimes(cases.length - 1);
    } finally {
      logged.mockRestore();
    }
  });

  test("a thrown composed SQL reason code is Studio's refusal of that code in Studio's words, and any other throw's text reaches neither the error nor the log", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const marker = `marker-${randomUUID()}`;
      const known = engineWith({
        catalogColumns: () => {
          throw Object.assign(new Error(marker), { reasonCode: "SELECTOR_UNSUPPORTED_BY_DIALECT" });
        },
      });
      const knownError = outcomeOf(() => callPackageFunction(known, COLUMNS, [{ schema: "other" }, quote])).error;
      expect(knownError).toBeInstanceOf(AgentComposedSqlError);
      expect((knownError as AgentComposedSqlError).reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
      expect((knownError as Error).message).toContain(`"${known.id}"`);
      expect((knownError as Error).message).not.toContain(marker);
      expect(logged).not.toHaveBeenCalled();

      const unknown = engineWith({
        catalogColumns: () => {
          throw Object.assign(new Error(marker), { reasonCode: "NOT_A_CODE" });
        },
      });
      const unknownError = outcomeOf(() => callPackageFunction(unknown, RELATIONS, [{}, quote])).error;
      expect(unknownError).toEqual(
        expect.objectContaining({ name: "PackageFunctionError", engine: unknown.id, slot: RELATIONS, kind: "threw" }),
      );

      const plain = engineWith({
        catalogColumns: () => {
          throw new Error(marker);
        },
      });
      const plainError = outcomeOf(() => callPackageFunction(plain, COLUMNS, [{}, quote])).error as Error;
      expect(plainError).toBeInstanceOf(PackageFunctionError);
      expect(`${plainError.message} ${plainError.stack} ${JSON.stringify(plainError)}`).not.toContain(marker);
      expect(plainError.cause).toBeUndefined();
      // The two package throws, each logged once by engine, slot and kind; the marker reaches no log call.
      expect(logged).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls[1]?.[1]).toEqual({ engine: plain.id, slot: COLUMNS, kind: "threw" });
      expect(
        JSON.stringify(logged.mock.calls, (_key, value) => (value instanceof Error ? value.message : value)),
      ).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });

  test("a function is called with this undefined and frozen copies of its arguments, so a write into its rows fails and leaves them as they were", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const seen: { self?: unknown; selector?: unknown; writer?: unknown } = {};
      const selector = { table: "orders" };
      const reading = engineWith({
        catalogColumns: function (this: unknown, handed: unknown, writer: unknown) {
          seen.self = this;
          seen.selector = handed;
          seen.writer = writer;
          return "SELECT 1";
        } as ProviderFunction,
      });
      expect(callPackageFunction(reading, COLUMNS, [selector, quote])).toBe("SELECT 1");
      expect(seen.self).toBeUndefined();
      expect(seen.selector).toEqual(selector);
      expect(seen.selector).not.toBe(selector);
      expect(Object.isFrozen(seen.selector)).toBe(true);
      expect(seen.writer).toBe(quote);

      const rows = [{ table_name: "a", stat: "10" }];
      const writing = engineWith({
        statisticsBuild: ((handed: Record<string, unknown>[]) => {
          (handed[0] as Record<string, unknown>).stat = "0";
          return new Map();
        }) as ProviderFunction,
      });
      const error = outcomeOf(() => callPackageFunction(writing, BUILD, [rows])).error;
      expect(error).toEqual(expect.objectContaining({ name: "PackageFunctionError", kind: "threw" }));
      expect(rows).toEqual([{ table_name: "a", stat: "10" }]);

      // A rejected promise is refused as thenable, and its rejection never goes unhandled.
      const rejecting = engineWith({ catalogColumns: () => Promise.reject(new Error(`late-${randomUUID()}`)) });
      expect(outcomeOf(() => callPackageFunction(rejecting, COLUMNS, [{}, quote])).error).toEqual(
        expect.objectContaining({ kind: "thenable" }),
      );

      // A statistics answer is Studio's own copy.
      const answer = new Map([["main.a", { estimatedRows: 3, columns: [] }]]);
      const building = engineWith({ statisticsBuild: () => answer });
      const read = callPackageFunction(building, BUILD, [rows]);
      expect(read).not.toBe(answer);
      expect([...read]).toEqual([["main.a", { estimatedRows: 3, columns: [] }]]);
    } finally {
      logged.mockRestore();
    }
  });

  test("an engine served by no package, or a slot whose engine states no name, is a host defect, and no function runs", () => {
    let calls = 0;
    const engine = engineWith({
      catalogColumns: () => {
        calls += 1;
        return "SELECT 1";
      },
    });
    const legacy = { ...engine, source: { ...engine.source, package: null } } as EngineRecord;
    expect(() => callPackageFunction(legacy, COLUMNS, [{}, quote])).toThrow(TypeError);
    const unbound = "/agent/overlay/dialect/catalogRead/mapRows" as typeof COLUMNS;
    expect(() => callPackageFunction(engine, unbound, [{}, quote])).toThrow(TypeError);
    expect(calls).toBe(0);
  });
});

describe("callCaptureBuilder", () => {
  test("a capture builder's answer is held to its form, and a refused answer or a throw names the engine and its catalog capture in Studio's words", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const read = engineWith({
        captureBuild: ((rows: CatalogRows, kindOf: ComposedKindResolver) =>
          new Map([
            [
              "orders",
              {
                ...capturedTable("orders", { kind: kindOf(rows.get("columns")?.[0]?.word) }),
                columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
              },
            ],
          ])) as ProviderFunction,
      });
      const tables = callCaptureBuilder(read, capturedRows(), tableResolver);
      expect([...tables]).toEqual([
        [
          "orders",
          {
            name: "orders",
            kind: "table",
            columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
            indexes: [],
            foreignKeys: [],
          },
        ],
      ]);
      expect(Object.isFrozen(tables.get("orders"))).toBe(true);

      const cases: [string, ProviderFunction, string][] = [
        ["no map", () => ({ orders: capturedTable("orders") }), "wrong-form"],
        ["a promise", () => Promise.resolve(new Map()), "thenable"],
        ["a proxy", () => new Proxy(new Map(), {}), "wrong-form"],
        [
          "more tables than rows",
          () => new Map(["a", "b", "c", "d"].map((name) => [name, capturedTable(name)])),
          "over-bound",
        ],
        ["a name other than its key", () => new Map([["orders", capturedTable("other")]]), "wrong-form"],
        [
          "a throw",
          () => {
            throw new Error("thrown");
          },
          "threw",
        ],
      ];
      for (const [label, fn, refusal] of cases) {
        const engine = engineWith({ captureBuild: fn });
        const error = outcomeOf(() => callCaptureBuilder(engine, capturedRows(), tableResolver)).error;
        expect({ label, error }).toEqual({
          label,
          error: expect.objectContaining({
            name: "PackageFunctionError",
            engine: engine.id,
            slot: CAPTURE,
            kind: refusal,
          }),
        });
        expect((error as Error).message).toContain(`"${engine.id}" names for its catalog capture`);
      }
      expect(logged).toHaveBeenCalledTimes(cases.length);
    } finally {
      logged.mockRestore();
    }
  });

  test("a capture builder is handed a copy of the rows by kind and a resolver that answers only until it returns, so a write into the rows fails and leaves the run's as they were", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const rows = capturedRows();
      const seen: { rows?: unknown; self?: unknown } = {};
      let kept: ComposedKindResolver | undefined;
      const reading = engineWith({
        captureBuild: function (this: unknown, handed: CatalogRows, kindOf: ComposedKindResolver) {
          seen.rows = handed;
          seen.self = this;
          kept = kindOf;
          // A write into the handed map reaches no map of the run.
          (handed as Map<string, unknown>).delete("indexes");
          return new Map();
        } as ProviderFunction,
      });
      expect([...callCaptureBuilder(reading, rows, tableResolver)]).toEqual([]);
      expect(seen.self).toBeUndefined();
      expect(seen.rows).not.toBe(rows);
      expect(rows.get("indexes")).toEqual([{ table_name: "orders", index_name: "orders_pk" }]);
      expect(rows.get("columns")?.[0]).toEqual({ table_name: "orders", column_name: "id", word: "table" });
      // The resolver kept past the call answers nothing: it throws Studio's TypeError.
      expect(() => kept?.("table")).toThrow(TypeError);

      // A write into a handed row, or into a handed list, throws inside the builder: the copies are frozen.
      const writes: [string, (handed: CatalogRows) => void][] = [
        [
          "row",
          (handed) => {
            const [row] = handed.get("columns") ?? [];
            (row as Record<string, unknown>).word = "view";
          },
        ],
        [
          "list",
          (handed) => {
            (handed.get("columns") as Record<string, unknown>[]).push({ table_name: "planted" });
          },
        ],
      ];
      for (const [label, write] of writes) {
        const writing = engineWith({
          captureBuild: ((handed: CatalogRows) => {
            write(handed);
            return new Map();
          }) as ProviderFunction,
        });
        const error = outcomeOf(() => callCaptureBuilder(writing, rows, tableResolver)).error;
        expect({ label, error }).toEqual({ label, error: expect.objectContaining({ kind: "threw" }) });
      }
      expect(rows).toEqual(capturedRows());

      // A resolver kept from a first call and called inside a second throws there, so the second call fails.
      let first: ComposedKindResolver | undefined;
      const keeping = engineWith({
        captureBuild: ((_handed: CatalogRows, kindOf: ComposedKindResolver) => {
          if (first === undefined) {
            first = kindOf;
            return new Map();
          }
          first("table");
          return new Map();
        }) as ProviderFunction,
      });
      expect([...callCaptureBuilder(keeping, rows, tableResolver)]).toEqual([]);
      expect(outcomeOf(() => callCaptureBuilder(keeping, rows, tableResolver)).error).toEqual(
        expect.objectContaining({ name: "PackageFunctionError", slot: CAPTURE, kind: "threw" }),
      );
    } finally {
      logged.mockRestore();
    }
  });

  test("a capture's table bound is the count of rows Studio read, so a builder that writes into the handed map neither raises nor lowers it", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // Three rows were read; a builder that sets a longer list into its copy and answers five tables is refused.
      const growing = engineWith({
        captureBuild: ((handed: CatalogRows) => {
          const planted: unknown[] = [];
          planted.length = 1_000_000;
          (handed as Map<string, unknown>).set("planted", planted);
          return new Map(["a", "b", "c", "d", "e"].map((name) => [name, capturedTable(name)]));
        }) as ProviderFunction,
      });
      expect(outcomeOf(() => callCaptureBuilder(growing, capturedRows(), tableResolver)).error).toEqual(
        expect.objectContaining({ name: "PackageFunctionError", slot: CAPTURE, kind: "over-bound" }),
      );

      // A builder that empties its copy and answers one table is admitted.
      const clearing = engineWith({
        captureBuild: ((handed: CatalogRows) => {
          (handed as Map<string, unknown>).clear();
          return new Map([["orders", capturedTable("orders")]]);
        }) as ProviderFunction,
      });
      expect([...callCaptureBuilder(clearing, capturedRows(), tableResolver).keys()]).toEqual(["orders"]);
    } finally {
      logged.mockRestore();
    }
  });

  test("a table whose kind the resolver did not answer in that call is refused", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // A kind the connection never declared, written by the builder itself.
      const forged = engineWith({
        captureBuild: (() => new Map([["orders", capturedTable("orders", { kind: "view" })]])) as ProviderFunction,
      });
      expect(outcomeOf(() => callCaptureBuilder(forged, capturedRows(), tableResolver)).error).toEqual(
        expect.objectContaining({ name: "PackageFunctionError", slot: CAPTURE, kind: "wrong-form" }),
      );

      // A kind the resolver answered in an earlier call only, carried into a later one.
      let calls = 0;
      const carrying = engineWith({
        captureBuild: ((_handed: CatalogRows, kindOf: ComposedKindResolver) => {
          calls += 1;
          const kind = calls === 1 ? kindOf("table") : "table";
          return new Map([["orders", capturedTable("orders", { kind })]]);
        }) as ProviderFunction,
      });
      expect(callCaptureBuilder(carrying, capturedRows(), tableResolver).get("orders")?.kind).toBe("table");
      expect(outcomeOf(() => callCaptureBuilder(carrying, capturedRows(), tableResolver)).error).toEqual(
        expect.objectContaining({ kind: "wrong-form" }),
      );

      // A table with no kind is admitted whatever the resolver answered.
      const kindless = engineWith({
        captureBuild: (() => new Map([["orders", capturedTable("orders")]])) as ProviderFunction,
      });
      const kindlessTable: unknown = callCaptureBuilder(kindless, capturedRows(), tableResolver).get("orders");
      expect(kindlessTable).toEqual(capturedTable("orders"));
    } finally {
      logged.mockRestore();
    }
  });

  test("the text of a capture builder's throw, and a value of its refused answer or of its rows, reaches neither the error nor the log", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const marker = `marker-${randomUUID()}`;
      const rows: CatalogRows = new Map([["columns", [{ table_name: marker }]]] as const);
      const throwing = engineWith({
        captureBuild: () => {
          throw new Error(marker);
        },
      });
      const refusing = engineWith({
        captureBuild: (() => new Map([[marker, capturedTable(`${marker}-other`)]])) as ProviderFunction,
      });
      const errors = [throwing, refusing].map(
        (engine) => outcomeOf(() => callCaptureBuilder(engine, rows, tableResolver)).error as Error,
      );
      expect(errors.map((error) => (error as PackageFunctionError).kind)).toEqual(["threw", "wrong-form"]);
      for (const error of errors) {
        expect(error).toBeInstanceOf(PackageFunctionError);
        expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toContain(marker);
        expect(error.cause).toBeUndefined();
      }
      expect(logged).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls[0]?.[1]).toEqual({ engine: throwing.id, slot: CAPTURE, kind: "threw" });
      expect(
        JSON.stringify(logged.mock.calls, (_key, value) => (value instanceof Error ? value.message : value)),
      ).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });
});
