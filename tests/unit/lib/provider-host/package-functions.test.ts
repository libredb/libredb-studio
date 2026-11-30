/**
 * Studio's one entry into a provider package's function table (src/lib/provider-host/package-functions.ts,
 * docs/providers/CONTRACT.md, clause M-32): `callPackageFunction` calls the function the admitted manifest names at a
 * slot Studio binds, synchronously, with frozen copies of its arguments, and holds the answer to the slot's form with
 * the SDK's `checkFunctionAnswer`. A refused answer or a throw is Studio's `PackageFunctionError` naming the engine and
 * the slot, logged once by engine, slot and kind, the thrown text in neither; a throw carrying a composed SQL reason code is Studio's
 * `AgentComposedSqlError` of that code, in Studio's words.
 *
 * Engines are planted (`acme<case>` ids), built from the SDK's minimal manifest with an SQL overlay naming the eight
 * functions Studio binds, served through Studio's server catalog composer; every marker is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { AgentComposedSqlError } from "@/lib/agent/composed-sql-primitives";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { callPackageFunction, PackageFunctionError } from "@/lib/provider-host/package-functions";
import { admittedFor, admittedManifest, type EditableEngine } from "../../../helpers/package-catalog";

const COLUMNS = "/agent/overlay/dialect/catalogRead/compose/columns";
const RELATIONS = "/agent/overlay/dialect/catalogRead/compose/relations";
const SCHEMA = "/agent/overlay/dialect/catalogRead/declaredSchema";
const EMAIL = "/agent/overlay/dialect/profileComposition/shapeTests/email";
const BUILD = "/agent/overlay/dialect/statistics/build";

/** The engine's agent overlay: an SQL dialect naming the eight functions Studio binds, two composers under one name. */
function withSqlOverlay(engine: EditableEngine): void {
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
        catalogCapture: null,
      },
      grounding: null,
    },
  };
}

let counter = 0;

/** A planted SQL package engine whose functions are `functions` over defaults that answer a fixed text. */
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
  const manifest = admittedManifest(id, withSqlOverlay);
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: table } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

const quote = (value: string): string => `'${value}'`;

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
