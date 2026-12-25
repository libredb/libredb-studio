/**
 * Studio's one entry into a provider package's function table (src/lib/provider-host/package-functions.ts):
 * `callPackageFunction` calls the function the admitted manifest names at a slot Studio binds, synchronously, with
 * frozen copies of its arguments, and holds the answer to the slot's form with the SDK's `checkFunctionAnswer`. A
 * refused answer or a throw is Studio's `PackageFunctionError` naming the engine and the slot, logged once by engine,
 * slot and kind, the thrown text in neither; a throw carrying a composed SQL reason code is Studio's
 * `AgentComposedSqlError` of that code, in Studio's words.
 *
 * `callCaptureBuilder` calls a catalog capture's builder through the same entry, with a copy of the rows by kind and a
 * resolver that answers only during the call, and refuses a table whose kind that resolver did not answer.
 *
 * `readPackageRequest` reads one request of a granted language through the same entry: the reader is handed the text
 * alone, an admitted answer is passed through, a refusal by a declared code answers that refusal, and every failure
 * answers the language's generic refusal, logged once by engine, slot and kind.
 *
 * `checkPackageSeed` runs a seed check through the same entry: its refusals of a field the engine's seed entry may write
 * are passed through, and every failure, a refusal of any other field among them, answers failed, logged once by
 * engine, slot and kind.
 *
 * `readPackageKeptStatement` runs a command redaction reader through the same entry: the reader is handed the statement
 * alone and its text is passed through, and every failure answers failed, logged once by engine, slot and kind.
 *
 * `readPackageConfirmation` runs a statement language's confirmation reader through the same entry: the reader is
 * handed the statement alone and its reading is passed through as Studio's frozen copy, and every failure, an operation
 * its language does not declare among them, reads unreadable, logged once by engine, slot and kind.
 *
 * `readPackageConnectionImport` runs a connection import's reader through the same entry: the reader is handed the
 * pasted text alone and its entries are passed through as Studio's frozen copy, and every failure, an entry filling a
 * field or a TLS mode its engine does not take among them, answers failed, logged once by engine, slot and kind.
 *
 * `readPackageCardCheck` runs a statement language's recommendation card check through the same entry: the check is
 * handed the card's values alone, a refusal by a declared code at a leaf path answers that refusal, and every failure
 * answers the card's generic refusal, logged once by engine, slot and kind.
 *
 * `readPackageDiscoveredConnection` runs a container discovery's function through the same entry: the function is
 * handed the container with only its engine's declared env keys, and its answer is passed through as Studio's frozen
 * copy, and every failure, a field its engine's connection does not take or a missing key it does not declare among
 * them, answers failed, logged once by engine, slot and kind.
 *
 * `readPackageInventoryCheck` runs a statement language's inventory check through the same entry: the check is handed
 * the text and Studio's frozen inventory, its answer is passed through as Studio's frozen copy, and every failure, a
 * throw of any value or an answer outside its form, answers failed, logged once by engine, slot and kind.
 *
 * `readPackageResourceConnection` runs a resource discovery's function through the same entry: the function is handed
 * the resource with only its kind's declared fields and kept Secret keys, its answer is passed through as Studio's
 * frozen copy, and every failure, a field its engine's connection does not take, a missing key its kind does not keep
 * or a refusal its engine does not declare among them, answers failed, logged once by engine, slot and kind.
 *
 * Engines are planted (`acme<case>` ids), built from the SDK's minimal manifest with an SQL overlay naming eight of the
 * ten overlay functions, and the capture builder where a case states one, or with a text language read by its
 * package's reader (tests/helpers/declared-agent-language.ts, `acmetextData`) and granted under its digest, served
 * through Studio's server catalog composer; every marker is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { CatalogRows, ComposedKindResolver } from "@libredb/provider-sdk/agent";
import {
  type ConfirmationConnection,
  type ConfirmationReading,
  confirmationConnection,
  type ConnectionImportEntry,
  type InventoryCheckInventory,
  PLAN_LABEL_MAX_CHARACTERS,
  type ProviderFunction,
} from "@libredb/provider-sdk/calls";
import type { AgentRequestTextForm, EngineDiscovery } from "@libredb/provider-sdk/manifest";
import { AgentComposedSqlError } from "@/lib/agent/composed-sql-primitives";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import {
  callCaptureBuilder,
  callPackageFunction,
  checkPackageSeed,
  readPackageDiscoveredConnection,
  PackageFunctionError,
  readPackageConfirmation,
  readPackageConnectionImport,
  readPackageCardCheck,
  readPackageInventoryCheck,
  readPackageKeptStatement,
  readPackagePlan,
  readPackagePlanSummary,
  readPackageRequest,
  readPackageResourceConnection,
} from "@/lib/provider-host/package-functions";
import { mcpPackageLanguageCatalog, offByOneByte } from "../../../helpers/agent-package-catalog";
import { acmecheckData, acmereadCardData, acmetextData } from "../../../helpers/declared-agent-language";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  withDialogFacts,
  withPlan,
} from "../../../helpers/package-catalog";
import {
  answering as answeringImport,
  importing,
  PLANTED_IMPORTER,
  throwing as throwingImport,
} from "../../../helpers/planted-connection-importers";
import {
  answering,
  commandRedactionRecord,
  echoing,
  PLANTED_REDACTION_READER,
} from "../../../helpers/planted-redaction-readers";
import { confirmationCatalog, namingDrop } from "../../../helpers/planted-confirmation-readers";
import { counting, readAcmeText } from "../../../helpers/planted-request-readers";
import { namingSeedCheck, PLANTED_SEED_CHECK, refusing, throwing } from "../../../helpers/planted-seed-checks";

const COLUMNS = "/agent/overlay/dialect/catalogRead/compose/columns";
const RELATIONS = "/agent/overlay/dialect/catalogRead/compose/relations";
const SCHEMA = "/agent/overlay/dialect/catalogRead/declaredSchema";
const EMAIL = "/agent/overlay/dialect/profileComposition/shapeTests/email";
const BUILD = "/agent/overlay/dialect/statistics/build";
const CAPTURE = "/agent/overlay/dialect/catalogCapture/build";

/**
 * The engine's agent overlay: an SQL dialect naming eight of the ten overlay functions, two composers under one name,
 * and the capture builder `captureBuild` where `capture` is true.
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
        },
        planEstimate: { kind: "prefix", prefix: "EXPLAIN QUERY PLAN" },
        profileComposition: {
          shapeTests: { email: "emailShapeTest", digitRun: "digitRunShapeTest" },
          incomparableType: { source: "\\bjson\\b", flags: "i" },
        },
        statistics: { build: "statisticsBuild" },
        catalogCapture: capture ? { kinds: ["columns", "indexes"], build: "captureBuild", kindWords: [] } : null,
      },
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

const PLAN_STATEMENT = "/editor/plan/statement";

/**
 * A planted SQL package engine that states an explain format, names its plan's statement function and renderer, and
 * names its overlay's plan reading, each answered by `functions` over defaults that answer within their forms; its
 * declared grammar holds one confirmation form, so its record's grammar holds a list.
 */
function planEngineWith(functions: Record<string, ProviderFunction> = {}): EngineRecord {
  counter += 1;
  const id = `acmeplan${counter}`;
  const table: Record<string, ProviderFunction> = {
    catalogColumns: () => "SELECT name FROM catalog",
    catalogIndexes: () => "SELECT name FROM indexes",
    catalogStatistics: () => "SELECT name FROM statistics",
    declaredSchema: (schema: string) => schema.toLowerCase(),
    emailShapeTest: (quoted: string) => `${quoted} LIKE '%@%'`,
    digitRunShapeTest: (quoted: string) => `${quoted} GLOB '*[0-9]*'`,
    statisticsBuild: () => new Map(),
    planStatement: (_format: string, statement: string) => ({ statement: `EXPLAIN ${statement}` }),
    renderPlan: () => ({ root: { label: "Query Plan", children: [] }, raw: null }),
    summarisePlan: () => ({ access: "index" }),
    ...functions,
  };
  const manifest = admittedManifest(id, (engine) => {
    withSqlOverlay(engine);
    withPlan()(engine);
    engine.editor.plan = { statement: "planStatement", render: "renderPlan" };
    const agent = engine.agent as { overlay: { dialect: Record<string, unknown> } };
    agent.overlay.dialect.planReading = { summarise: "summarisePlan" };
    (engine.sqlText.grammar as Record<string, unknown>).confirmForms = [["ALTER", "SESSION"]];
  });
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: table } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

/** The record's statement grammar, which a plan statement function is handed a copy of. */
function grammarOf(engine: EngineRecord) {
  if (engine.statementGrammar === null) throw new Error(`the planted engine ${engine.id} holds no grammar`);
  return engine.statementGrammar;
}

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

/** A Proxy over `target` each of whose traps throws, as a package's object that runs its own code when it is read. */
function trappedProxy<T extends object>(target: T): T {
  const trap = () => {
    throw new Error("the package's trap ran");
  };
  return new Proxy(target, {
    get: trap,
    has: trap,
    ownKeys: trap,
    getOwnPropertyDescriptor: trap,
    getPrototypeOf: trap,
  });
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
    const unbound = "/agent/overlay/dialect/catalogRead/mapRows" as typeof COLUMNS;
    expect(() => callPackageFunction(engine, unbound, [{}, quote])).toThrow(TypeError);
    expect(calls).toBe(0);
  });
});

describe("callCaptureBuilder", () => {
  test("a capture builder's answer is held to its form, and a refused answer, a throw, or a throw of a trap inside its answer names the engine and its catalog capture in Studio's words", () => {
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
        // A Proxy inside the answer runs the package's own trap while Studio checks it: a throw there is the package's.
        [
          "a table whose proxy's trap throws",
          () => new Map([["orders", trappedProxy(capturedTable("orders"))]]),
          "threw",
        ],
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

const READER = "/statementLanguageData/agent/request/reader";

/**
 * A planted package engine speaking a text language read by `reader`, granted under the digest of its data, or under a
 * digest one byte off where `granted` is false.
 */
function readingEngine(
  reader: ProviderFunction,
  granted = true,
): { engine: EngineRecord; data: ReturnType<typeof acmetextData> } {
  counter += 1;
  const id = `acmereader${counter}`;
  const data = acmetextData(`acmetext${counter}`, `run_acmetext${counter}_read`);
  const catalog = mcpPackageLanguageCatalog({
    id,
    data,
    functions: { readAcmeText: reader },
    ...(granted ? {} : { row: { languageSha256: offByOneByte("0".repeat(64)) } }),
  });
  return { engine: catalog.engines.get(id) as EngineRecord, data };
}

/** The reader refusals `data` declares. */
function readerRefusals(data: ReturnType<typeof acmetextData>) {
  const form = data.agent?.request;
  if (form?.kind !== "text") throw new Error("the planted data states no text form");
  return form.readerRefusals;
}

describe("readPackageRequest", () => {
  test("a request reader is handed the request text alone and its answer is passed through, or its declared refusal", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const counted = counting(readAcmeText as ProviderFunction);
      const { engine, data } = readingEngine(counted.reader as ProviderFunction);
      const declared = readerRefusals(data);

      expect(readPackageRequest(engine, "get sysname")).toEqual({ admitted: true, identity: "get:sysname" });
      expect(readPackageRequest(engine, "walk system")).toEqual({
        admitted: false,
        refusal: declared.answered[0],
      });
      expect(counted.calls).toEqual([
        { self: undefined, args: ["get sysname"] },
        { self: undefined, args: ["walk system"] },
      ]);
      expect(logged).not.toHaveBeenCalled();

      // A language its engine's grant did not review is a host defect, and its reader is never called.
      const ungranted = counting(readAcmeText as ProviderFunction);
      const unreviewed = readingEngine(ungranted.reader as ProviderFunction, false).engine;
      expect(unreviewed.grants.statementLanguage).toBeNull();
      expect(() => readPackageRequest(unreviewed, "get sysname")).toThrow(TypeError);
      expect(ungranted.calls).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });

  test("a failed request reading is the language's generic refusal, logged once by engine, slot and kind with nothing the package wrote", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    let getterCalls = 0;
    const getter = { admitted: true };
    Object.defineProperty(getter, "identity", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return marker;
      },
    });
    try {
      const cases: [string, ProviderFunction, string][] = [
        [
          "an Error",
          () => {
            throw new Error(marker);
          },
          "threw",
        ],
        [
          "a composed SQL reason code",
          () => {
            throw Object.assign(new Error(marker), { reasonCode: "INVALID_SELECTOR" });
          },
          "threw",
        ],
        ["an undeclared code", () => ({ admitted: false, refusal: "no-such-code" }), "undeclared-refusal"],
        ["the generic code", () => ({ admitted: false, refusal: "reader-failed" }), "undeclared-refusal"],
        ["a text", () => marker, "wrong-form"],
        ["a proxy", () => new Proxy({ admitted: true, identity: marker }, {}), "wrong-form"],
        ["a promise", () => Promise.reject(new Error(marker)), "thenable"],
        ["a getter", () => getter, "wrong-form"],
        [
          "an identity past the bound",
          () => ({ admitted: true, identity: `${marker}${"x".repeat(65_537)}` }),
          "over-bound",
        ],
        ["an empty identity", () => ({ admitted: true, identity: "" }), "empty"],
      ];
      for (const [name, reader, kind] of cases) {
        logged.mockClear();
        const { engine, data } = readingEngine(reader);
        const answer = readPackageRequest(engine, "get sysname");
        expect({ name, answer }).toEqual({ name, answer: { admitted: false, refusal: readerRefusals(data).failed } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          named: { engine: engine.id, slot: READER, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      expect(getterCalls).toBe(0);
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

const SEED_CHECK = "/connection/connectionString/seedCheck";

/** A planted package engine whose manifest names `PLANTED_SEED_CHECK`, exported as `check`. */
function seedCheckEngine(check: ProviderFunction): EngineRecord {
  counter += 1;
  const id = `acmeseedcheck${counter}`;
  const manifest = admittedManifest(id, namingSeedCheck);
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: { [PLANTED_SEED_CHECK]: check } } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

/** What a seed check is handed for an entry writing `host`, and the members its engine's seed entry may write. */
const SEED_ENTRY = Object.freeze({
  fields: Object.freeze({ host: "acme.internal" }),
  unjudged: Object.freeze([]),
  nonBlankSecrets: Object.freeze(["password"]),
});
const SEED_MEMBERS = Object.freeze(["host", "port", "user", "password", "database", "mcp", "agentUser"]);

describe("checkPackageSeed", () => {
  test("a seed check is handed the entry alone, and its refusals of the engine's seed members are passed through", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const refusals = [
        { field: "host", sentence: "Enter the host." },
        { field: "port", sentence: "The port is absent." },
      ];
      const counted = counting(refusing(...refusals) as ProviderFunction);
      const engine = seedCheckEngine(counted.reader as ProviderFunction);
      expect(checkPackageSeed(engine, SEED_ENTRY, SEED_MEMBERS)).toEqual({ kind: "read", refusals });
      expect(counted.calls).toEqual([{ self: undefined, args: [SEED_ENTRY] }]);
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  test("a seed check's failure is logged once by engine, slot and kind, and nothing it wrote", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const refusal = (field: string, sentence = `${marker} is refused.`) => ({ field, sentence });
    try {
      const cases: [string, ProviderFunction, string][] = [
        ["an Error", throwing(new Error(marker)), "threw"],
        ["a text thrown", throwing(marker), "threw"],
        [
          "a composed SQL reason code",
          throwing(Object.assign(new Error(marker), { reasonCode: "INVALID_SELECTOR" })),
          "threw",
        ],
        ["a promise", () => Promise.reject(new Error(marker)), "thenable"],
        ["a text", () => marker, "wrong-form"],
        ["a proxy", () => new Proxy([refusal("host")], {}), "wrong-form"],
        ["a field the engine does not declare", refusing(refusal("acmeUndeclared")), "undeclared-field"],
        [
          "a field among others it does not declare",
          refusing(refusal("host"), refusal("agentPassword")),
          "undeclared-field",
        ],
        ["65 refusals", () => Array.from({ length: 65 }, () => refusal("host")), "over-bound"],
        ["a sentence past the bound", refusing(refusal("host", `${marker}${"x".repeat(2_000)}`)), "over-bound"],
        ["an empty sentence", refusing(refusal("host", "")), "empty"],
        ["a sentence on two lines", refusing(refusal("host", `${marker}\nhere.`)), "control-character"],
        ["a sentence with a format character", refusing(refusal("host", `${marker}\u202ehere.`)), "format-character"],
      ];
      for (const [name, check, kind] of cases) {
        logged.mockClear();
        const engine = seedCheckEngine(check);
        const answer = checkPackageSeed(engine, SEED_ENTRY, SEED_MEMBERS);
        expect({ name, answer }).toEqual({ name, answer: { kind: "failed" } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: "[seed] A provider package's seed check failed, so Studio did not load the connection.",
          named: { engine: engine.id, slot: SEED_CHECK, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

const REDACTION_READER = "/sqlText/redaction/reader";

/** A planted package engine granted a command redaction whose manifest names `PLANTED_REDACTION_READER`, exported as `reader`. */
function redactionEngine(reader: ProviderFunction): EngineRecord {
  counter += 1;
  return commandRedactionRecord(`acmeredaction${counter}`, reader);
}

describe("readPackageKeptStatement", () => {
  test("a command redaction reader is handed the statement alone, and its text is passed through", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const statement = `GET ${randomUUID()}`;
      const counted = counting(answering("GET ?") as ProviderFunction);
      const engine = redactionEngine(counted.reader as ProviderFunction);
      expect(readPackageKeptStatement(engine, statement)).toEqual({ kind: "read", statement: "GET ?" });
      expect(counted.calls).toEqual([{ self: undefined, args: [statement] }]);
      // A reader that keeps the statement as it is, which a granted reader may, is passed through as it answered.
      expect(readPackageKeptStatement(redactionEngine(echoing as ProviderFunction), statement)).toEqual({
        kind: "read",
        statement,
      });
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  test("a command redaction reader's failure keeps nothing, logged once by engine, slot and kind, and nothing it wrote", async () => {
    const marker = `marker-${randomUUID()}`;
    const statement = `SET ${marker} ${marker}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const cases: [string, ProviderFunction, string][] = [
        ["an Error", throwing(new Error(marker)), "threw"],
        ["a text thrown", throwing(marker), "threw"],
        [
          "a composed SQL reason code",
          throwing(Object.assign(new Error(marker), { reasonCode: "INVALID_STATEMENT" })),
          "threw",
        ],
        ["a number", answering(42) as ProviderFunction, "wrong-form"],
        ["null", answering(null) as ProviderFunction, "wrong-form"],
        ["a record holding the marker", answering({ statement: marker }) as ProviderFunction, "wrong-form"],
        ["a proxy", answering(new Proxy({ statement: marker }, {})) as ProviderFunction, "wrong-form"],
        ["a promise of the statement", (text: string) => Promise.resolve(text), "thenable"],
        ["a rejected promise", () => Promise.reject(new Error(marker)), "thenable"],
        ["an empty text", answering("") as ProviderFunction, "empty"],
        ["a text past the bound", answering(marker.padEnd(65_537, "x")) as ProviderFunction, "over-bound"],
      ];
      for (const [name, reader, kind] of cases) {
        logged.mockClear();
        const engine = redactionEngine(reader);
        const answer = readPackageKeptStatement(engine, statement);
        expect({ name, answer }).toEqual({ name, answer: { kind: "failed" } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: "[query-events] A provider package's command redaction reader failed, so the query event log kept nothing of the statement.",
          named: { engine: engine.id, slot: REDACTION_READER, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a host defect is thrown before the reader is called", () => {
    const counted = counting(echoing as ProviderFunction);
    const engine = redactionEngine(counted.reader as ProviderFunction);
    const regranted = (redaction: unknown): EngineRecord =>
      Object.freeze({
        ...engine,
        grants: Object.freeze({ ...engine.grants, redaction: redaction as EngineRecord["grants"]["redaction"] }),
      });
    // A record granted no command redaction, and one whose grant names another reader than its manifest states.
    expect(() => readPackageKeptStatement(regranted({ kind: "none" }), "GET k")).toThrow(TypeError);
    expect(() =>
      readPackageKeptStatement(regranted({ kind: "command", reader: `${PLANTED_REDACTION_READER}Other` }), "GET k"),
    ).toThrow(TypeError);
    expect(counted.calls).toEqual([]);
  });
});

const CONFIRMATION_READER = "/statementLanguageData/confirmation/function";

/**
 * A planted package engine whose statement language data names `PLANTED_CONFIRMATION_FUNCTION` as its confirmation
 * reader, exported as `reader`, its language data reviewed by its register row.
 */
function confirmationEngine(reader: ProviderFunction): EngineRecord {
  counter += 1;
  return confirmationCatalog(`acmeconfirmation${counter}`, reader).record;
}

describe("readPackageConfirmation", () => {
  test("a confirmation reader is handed the statement alone, and its reading is Studio's frozen copy", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const statement = `drop ${randomUUID()}`;
      const answered = { kind: "operations", operations: ["drop"], typed: { type: "text", text: "all" } };
      const counted = counting(answering(answered) as ProviderFunction);
      const engine = confirmationEngine(counted.reader as ProviderFunction);
      const reading = readPackageConfirmation(engine, statement);
      expect(reading).toEqual(answered as ConfirmationReading);
      expect(reading).not.toBe(answered);
      expect(Object.isFrozen(reading)).toBe(true);
      expect(counted.calls).toEqual([{ self: undefined, args: [statement] }]);
      for (const other of [
        { kind: "operations", operations: [] },
        { kind: "unreadable" },
        { kind: "refusal", sentence: "Send one statement per run." },
      ]) {
        expect(readPackageConfirmation(confirmationEngine(answering(other) as ProviderFunction), statement)).toEqual(
          other as ConfirmationReading,
        );
      }
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  test("a confirmation reader's failure reads unreadable, logged once by engine, slot and kind, and nothing it wrote", async () => {
    const marker = `marker-${randomUUID()}`;
    const statement = `drop ${marker}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const accessor = { kind: "operations" };
    Object.defineProperty(accessor, "operations", { enumerable: true, get: () => [marker] });
    const operations = (names: unknown, typed?: unknown) =>
      answering(
        typed === undefined
          ? { kind: "operations", operations: names }
          : { kind: "operations", operations: names, typed },
      ) as ProviderFunction;
    try {
      const cases: [string, ProviderFunction, string][] = [
        ["an Error", throwing(new Error(marker)), "threw"],
        ["a text thrown", throwing(marker), "threw"],
        [
          "a composed SQL reason code",
          throwing(Object.assign(new Error(marker), { reasonCode: "INVALID_STATEMENT" })),
          "threw",
        ],
        ["a number", answering(42) as ProviderFunction, "wrong-form"],
        ["null", answering(null) as ProviderFunction, "wrong-form"],
        ["undefined", answering(undefined) as ProviderFunction, "wrong-form"],
        ["a list", answering([{ kind: "unreadable" }]) as ProviderFunction, "wrong-form"],
        ["a String object", answering(new String(marker)) as ProviderFunction, "wrong-form"],
        ["a proxy", answering(new Proxy({ kind: "unreadable" }, {})) as ProviderFunction, "wrong-form"],
        ["a resolved promise of a reading", () => Promise.resolve({ kind: "unreadable" }), "thenable"],
        ["a rejected promise", () => Promise.reject(new Error(marker)), "thenable"],
        ["an unknown kind", answering({ kind: marker }) as ProviderFunction, "wrong-form"],
        ["an extra key", answering({ kind: "unreadable", note: marker }) as ProviderFunction, "wrong-form"],
        ["an accessor member", answering(accessor) as ProviderFunction, "wrong-form"],
        ["an undeclared operation", operations(["drop", "truncate"]), "undeclared-operation"],
        ["a repeated operation", operations(["drop", "drop"]), "wrong-form"],
        ["an operation off the form", operations([`drop ${marker}!`]), "wrong-form"],
        ["257 operations", operations(Array.from({ length: 257 }, () => "drop")), "over-bound"],
        ["a typed ask beside no operation", operations([], { type: "text", text: marker }), "wrong-form"],
        [
          "a typed text past its bound",
          operations(["drop"], { type: "text", text: marker.padEnd(65_537, "x") }),
          "over-bound",
        ],
        [
          "257 targets",
          operations(["drop"], { type: "connection-name", targets: Array.from({ length: 257 }, () => marker) }),
          "over-bound",
        ],
        ["an empty sentence", answering({ kind: "refusal", sentence: "" }) as ProviderFunction, "empty"],
        [
          "a sentence past its bound",
          answering({ kind: "refusal", sentence: marker.padEnd(2_001, "x") }) as ProviderFunction,
          "over-bound",
        ],
        [
          "a sentence holding a right-to-left override",
          answering({ kind: "refusal", sentence: `${marker}\u202e` }) as ProviderFunction,
          "format-character",
        ],
        [
          "a sentence holding a line feed",
          answering({ kind: "refusal", sentence: `${marker}\n` }) as ProviderFunction,
          "control-character",
        ],
      ];
      for (const [name, reader, kind] of cases) {
        logged.mockClear();
        const engine = confirmationEngine(reader);
        const answer = readPackageConfirmation(engine, statement);
        expect({ name, answer }).toEqual({ name, answer: { kind: "unreadable" } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: "[confirmation] A provider package's confirmation reader failed, so Studio asks for a confirmation of the statement.",
          named: { engine: engine.id, slot: CONFIRMATION_READER, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a host defect is thrown before the reader is called", () => {
    const counted = counting(namingDrop as ProviderFunction);
    const engine = confirmationEngine(counted.reader as ProviderFunction);
    // An engine whose language names another reader, and one whose row did not review its language data.
    const data = engine.statementLanguageData;
    if (data === null) throw new Error("the planted engine states no language data");
    const otherReader = {
      ...engine,
      statementLanguageData: { ...data, confirmation: { ...data.confirmation, reader: "names-no-operation" } },
    } as EngineRecord;
    expect(() => readPackageConfirmation(otherReader, "drop x")).toThrow(TypeError);
    const unreviewed = { ...engine, grants: { ...engine.grants, reviewedLanguage: false } } as EngineRecord;
    expect(() => readPackageConfirmation(unreviewed, "drop x")).toThrow(TypeError);
    expect(counted.calls).toEqual([]);
  });

  test("a confirmation reader forwards the optional connection context as its second argument and preserves the one-argument shape without it", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const statement = `drop ${randomUUID()}`;
      const marker = randomUUID();
      const context: ConfirmationConnection = confirmationConnection({
        readOnly: true,
        seedId: "s1",
        fieldClasses: [
          { field: "mode", class: "public" },
          { field: "token", class: "secret" },
        ],
        hostPathFields: [],
        values: { mode: "refuse", token: marker, password: marker },
      });
      const counted = counting(((_text: string, connection?: ConfirmationConnection) =>
        connection?.readOnly === true && connection.fields.mode === "refuse"
          ? { kind: "refusal", sentence: "Writes are refused." }
          : { kind: "operations", operations: ["drop"] }) as ProviderFunction);
      const engine = confirmationEngine(counted.reader as ProviderFunction);

      expect(readPackageConfirmation(engine, statement, context)).toEqual({
        kind: "refusal",
        sentence: "Writes are refused.",
      });
      expect(readPackageConfirmation(engine, statement)).toEqual({
        kind: "operations",
        operations: ["drop"],
      });
      expect(counted.calls).toEqual([
        { self: undefined, args: [statement, context] },
        { self: undefined, args: [statement] },
      ]);
      const forwarded = counted.calls[0]?.args[1] as ConfirmationConnection;
      expect([
        Object.isFrozen(forwarded),
        Object.isFrozen(forwarded.fields),
        Object.isFrozen(forwarded.withheld),
      ]).toEqual([true, true, true]);
      expect(JSON.stringify(forwarded)).not.toContain(marker);

      // A failure when connection context is supplied still answers unreadable and logs safely without secrets.
      const failing = confirmationEngine(throwing(new Error(marker)) as ProviderFunction);
      expect(readPackageConfirmation(failing, statement, context)).toEqual({ kind: "unreadable" });
      expect(logged.mock.calls).toEqual([
        [
          "[confirmation] A provider package's confirmation reader failed, so Studio asks for a confirmation of the statement.",
          { engine: failing.id, slot: CONFIRMATION_READER, kind: "threw" },
        ],
      ]);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });
});

const IMPORTER = "/connection/import/importer";

/** The line a connection importer's failure is logged under. */
const IMPORT_FAILURE_LINE =
  "[connection-import] A provider package's connection importer failed, so Studio answered that the text could not be read.";

/**
 * A planted package engine with every dialog fact of `withDialogFacts`, its import naming `PLANTED_IMPORTER`, exported
 * as `importer`; `edit` changes its declaration after.
 */
function importEngine(importer: ProviderFunction, edit: (engine: EditableEngine) => void = () => undefined) {
  counter += 1;
  const id = `acmeimport${counter}`;
  const manifest = admittedManifest(id, (engine) => {
    withDialogFacts(engine);
    edit(engine);
  });
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: { [PLANTED_IMPORTER]: importer } } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

describe("readPackageConnectionImport", () => {
  test("the importer is handed the text alone, once, and its entries and refusals are Studio's frozen copy", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const text = `profile ${randomUUID()}`;
      const secret = randomUUID();
      const entries: ConnectionImportEntry[] = [
        {
          name: "staging",
          fields: { host: "acme.staging", port: "7443", user: "reader", password: secret },
          ssl: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----\nAA\n" },
          notices: ["The proxy setting was not imported."],
        },
        { name: "local", fields: {}, notices: [] },
      ];
      const refusals = ["The entry prod names no server, so it was not imported."];
      const counted = counting(importing(entries, refusals) as ProviderFunction);
      const engine = importEngine(counted.reader as ProviderFunction);
      const read = readPackageConnectionImport(engine, text);
      expect(read).toEqual({ kind: "read", entries, refusals });
      if (read.kind !== "read") throw new Error("the import was not read");
      expect([Object.isFrozen(read.entries), Object.isFrozen(read.entries[0]), Object.isFrozen(read.refusals)]).toEqual(
        [true, true, true],
      );
      expect(counted.calls).toEqual([{ self: undefined, args: [text] }]);
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  test("every failure of the importer answers failed, logged once by engine, slot and kind, and nothing it wrote or the text held", async () => {
    const marker = `marker-${randomUUID()}`;
    const text = `profile ${marker}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const entry = (change: Record<string, unknown>) => ({ name: "staging", fields: {}, notices: [], ...change });
    const one = (change: Record<string, unknown>) => importing([entry(change) as never]) as ProviderFunction;
    try {
      const cases: [string, ProviderFunction, string, ((engine: EditableEngine) => void)?][] = [
        ["an Error whose message is the text", throwingImport(new Error(text)), "threw"],
        ["a text thrown", throwingImport(text), "threw"],
        [
          "a composed SQL reason code",
          throwingImport(Object.assign(new Error(text), { reasonCode: "INVALID_STATEMENT" })),
          "threw",
        ],
        ["a proxy", () => new Proxy({ entries: [], refusals: [] }, {}), "wrong-form"],
        ["a promise", () => Promise.reject(new Error(text)), "thenable"],
        ["a text", answeringImport(text) as ProviderFunction, "wrong-form"],
        ["an entry of another form", one({ contexts: [marker] }), "wrong-form"],
        [
          "1,025 entries",
          importing(Array.from({ length: 1_025 }, () => entry({}) as never)) as ProviderFunction,
          "over-bound",
        ],
        ["an empty name", one({ name: "" }), "empty"],
        ["a notice on two lines", one({ notices: [`${marker}\nhere`] }), "control-character"],
        [
          "a refusal with a format character",
          importing([], [`${marker}\u202e`]) as ProviderFunction,
          "format-character",
        ],
        ["a field the engine does not take", one({ fields: { acmeUndeclared: marker } }), "undeclared-field"],
        [
          "the consent to send a password without TLS",
          one({ fields: { allowInsecureAuth: "true" } }),
          "undeclared-field",
        ],
        ["a field the engine declares for itself", one({ fields: { saslMechanism: "secret" } }), "undeclared-field"],
        ["a TLS mode the engine does not list", one({ ssl: { mode: "require" } }), "undeclared-field"],
        [
          "SSL settings on an engine that takes no TLS",
          one({ ssl: { caCert: marker } }),
          "undeclared-field",
          (engine) => {
            engine.connection.tls = { modes: [] };
          },
        ],
      ];
      for (const [name, importer, kind, edit] of cases) {
        logged.mockClear();
        const engine = importEngine(importer, edit);
        const answer = readPackageConnectionImport(engine, text);
        expect({ name, answer }).toEqual({ name, answer: { kind: "failed" } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: IMPORT_FAILURE_LINE,
          named: { engine: engine.id, slot: IMPORTER, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a host defect is thrown before the importer is called", () => {
    const counted = counting(importing([]) as ProviderFunction);
    // A package engine that leaves its import out.
    const silent = importEngine(counted.reader as ProviderFunction, (declaration) => {
      delete declaration.connection.import;
    });
    expect(() => readPackageConnectionImport(silent, "text")).toThrow(TypeError);
    expect(counted.calls).toEqual([]);
  });
});

const CARD_CHECK = "/statementLanguageData/agent/card/check";

/** The line a recommendation card check's failure is logged under. */
const CARD_FAILURE_LINE =
  "[agent] A provider package's recommendation card check failed, so Studio refused the card with its language's generic refusal.";

/**
 * A planted package engine whose granted language states the card of `acmereadCardData`, its check `check`, granted
 * under the digest of its data, or under a digest one byte off where `granted` is false.
 */
function cardEngine(
  check: ProviderFunction,
  granted = true,
): { engine: EngineRecord; data: ReturnType<typeof acmereadCardData> } {
  counter += 1;
  const id = `acmecard${counter}`;
  const data = acmereadCardData(`acmecard${counter}`, `run_acmecard${counter}_read`);
  const catalog = mcpPackageLanguageCatalog({
    id,
    data,
    functions: { checkResize: check },
    ...(granted ? {} : { row: { languageSha256: offByOneByte("0".repeat(64)) } }),
  });
  return { engine: catalog.engines.get(id) as EngineRecord, data };
}

/** The card `data` states. */
function cardOf(data: ReturnType<typeof acmereadCardData>) {
  const card = data.agent?.card;
  if (card === undefined) throw new Error("the planted data states no card");
  return card;
}

/** Values of the planted card, as the reader of a card's values reads them. */
const CARD_VALUES = Object.freeze({
  space: "team-a",
  ownerKind: "Deployment",
  current: Object.freeze({ limits: Object.freeze({ low: "1" }) }),
});

describe("readPackageCardCheck", () => {
  test("readPackageCardCheck answers a declared refusal by its code and field, and the generic refusal for every failure", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // Accepted, and refused by a declared code at a leaf path or with none, each answered with its declared row.
      const accepting = counting((() => ({ accepted: true })) as ProviderFunction);
      const accepted = cardEngine(accepting.reader as ProviderFunction);
      expect(readPackageCardCheck(accepted.engine, CARD_VALUES)).toEqual({ accepted: true });
      // The check is handed one argument, a frozen copy of the values, with this undefined.
      expect(accepting.calls).toEqual([{ self: undefined, args: [CARD_VALUES] }]);
      const handed = accepting.calls[0]?.args[0] as Record<string, Record<string, unknown>>;
      expect(handed).not.toBe(CARD_VALUES);
      expect([
        Object.isFrozen(handed),
        Object.isFrozen(handed.current),
        Object.isFrozen(handed.current?.limits),
      ]).toEqual([true, true, true]);
      const refusing = cardEngine((() => ({
        accepted: false,
        refusals: [{ code: "not-a-size", field: "current.limits.low" }, { code: "not-a-size" }],
      })) as ProviderFunction);
      const declared = cardOf(refusing.data).checkRefusals.answered[0];
      expect(readPackageCardCheck(refusing.engine, CARD_VALUES)).toEqual({
        accepted: false,
        refusals: [{ refusal: declared, field: "current.limits.low" }, { refusal: declared }],
      });
      expect(logged).not.toHaveBeenCalled();

      let getterCalls = 0;
      const getter = { accepted: false };
      Object.defineProperty(getter, "refusals", {
        enumerable: true,
        get() {
          getterCalls += 1;
          return [{ code: "not-a-size" }];
        },
      });
      const cases: [string, ProviderFunction, string][] = [
        [
          "an Error",
          (() => {
            throw new Error(marker);
          }) as ProviderFunction,
          "threw",
        ],
        ["a promise", (() => Promise.reject(new Error(marker))) as ProviderFunction, "thenable"],
        ["a text", (() => marker) as ProviderFunction, "wrong-form"],
        ["a proxy", (() => new Proxy({ accepted: true }, {})) as ProviderFunction, "wrong-form"],
        ["a getter", (() => getter) as ProviderFunction, "wrong-form"],
        [
          "an undeclared code",
          (() => ({ accepted: false, refusals: [{ code: "too-big" }] })) as ProviderFunction,
          "undeclared-refusal",
        ],
        [
          "the generic code",
          (() => ({ accepted: false, refusals: [{ code: "resize-unchecked" }] })) as ProviderFunction,
          "undeclared-refusal",
        ],
        [
          "a group's path",
          (() => ({
            accepted: false,
            refusals: [{ code: "not-a-size", field: "current.limits" }],
          })) as ProviderFunction,
          "undeclared-field",
        ],
        [
          "no path of the card",
          (() => ({
            accepted: false,
            refusals: [{ code: "not-a-size", field: "current.limits.high" }],
          })) as ProviderFunction,
          "undeclared-field",
        ],
      ];
      for (const [name, check, kind] of cases) {
        logged.mockClear();
        const { engine, data } = cardEngine(check);
        const answer = readPackageCardCheck(engine, CARD_VALUES);
        expect({ name, answer }).toEqual({
          name,
          answer: { accepted: false, refusals: [{ refusal: cardOf(data).checkRefusals.failed }] },
        });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: CARD_FAILURE_LINE,
          named: { engine: engine.id, slot: CARD_CHECK, kind },
        });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      expect(getterCalls).toBe(0);
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a host defect is thrown by name before the check is called", () => {
    const counted = counting((() => ({ accepted: true })) as ProviderFunction);
    const { engine } = cardEngine(counted.reader as ProviderFunction);
    // A language its grant did not review, and a granted language stating no card.
    const unreviewed = cardEngine(counted.reader as ProviderFunction, false).engine;
    expect(unreviewed.grants.statementLanguage).toBeNull();
    expect(() => readPackageCardCheck(unreviewed, CARD_VALUES)).toThrow("is granted no statement language it declares");
    const data = engine.statementLanguageData as NonNullable<EngineRecord["statementLanguageData"]>;
    const { card: _card, ...agent } = data.agent as NonNullable<typeof data.agent>;
    const cardless = { ...engine, statementLanguageData: { ...data, agent } } as EngineRecord;
    expect(() => readPackageCardCheck(cardless, CARD_VALUES)).toThrow("states no recommendation card");
    expect(counted.calls).toEqual([]);
  });
});

const DISCOVERED_CONNECTION = "/discovery/connection";

/** The line a discovery function's failure is logged under. */
const DISCOVERY_FAILURE_LINE =
  "[discovery] A provider package's discovery function failed, so Studio skipped the service.";

/** A planted package engine whose discovery reads `ACME_USER` and `ACME_PASSWORD` with `discovered`. */
function discoveryEngine(discovered: ProviderFunction): EngineRecord {
  counter += 1;
  const id = `acmediscovery${counter}`;
  const manifest = admittedManifest(id, (engine) => {
    engine.discovery = {
      variants: [{ label: "Acme", images: [`acme-${counter}/db`], envMatch: "ACME_PASSWORD" }],
      envKeys: ["ACME_USER", "ACME_PASSWORD"],
      connection: "acmeDiscovered",
    };
  });
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: { acmeDiscovered: discovered } } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

/** The container discovery `engine`'s declaration states, which a caller hands over with the container. */
function discoveryOf(engine: EngineRecord): EngineDiscovery {
  const { discovery } = engine.declaration;
  if (discovery === undefined) throw new Error(`the planted engine ${engine.id} states no discovery`);
  return discovery;
}

describe("readPackageDiscoveredConnection", () => {
  test("a discovery function is handed the container with only its engine's declared keys, and its answer is passed through", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const password = randomUUID();
      const counted = counting(((container: { env: Record<string, string> }) => ({
        kind: "connection",
        fields: { user: container.env.ACME_USER ?? "acme", password },
      })) as ProviderFunction);
      const engine = discoveryEngine(counted.reader as ProviderFunction);
      const other = randomUUID();
      const answer = readPackageDiscoveredConnection(engine, discoveryOf(engine), {
        variant: "Acme",
        matchedBy: "env",
        env: { ACME_USER: "", ACME_PASSWORD: password, OTHER_PASSWORD: other, REDIS_PASSWORD: other },
        commandPasswordVariable: "OTHER_PASSWORD",
      });
      expect(answer).toEqual({ kind: "connection", fields: { user: "acme", password } });
      expect(Object.isFrozen(answer)).toBe(true);
      // An empty value is handed as no value, a key the engine does not declare is never handed, and neither is a
      // command line's variable the engine does not declare.
      expect(counted.calls).toEqual([
        {
          self: undefined,
          args: [
            { variant: "Acme", matchedBy: "env", env: { ACME_PASSWORD: password }, commandPasswordVariable: null },
          ],
        },
      ]);
      const [handed] = (counted.calls[0] as unknown as { args: [{ env: object }] }).args;
      expect([Object.isFrozen(handed), Object.isFrozen(handed.env)]).toEqual([true, true]);
      expect(JSON.stringify(counted.calls)).not.toContain(other);

      // A declared command line variable is handed by name.
      readPackageDiscoveredConnection(engine, discoveryOf(engine), {
        variant: "Acme",
        matchedBy: "image",
        env: { ACME_USER: "admin" },
        commandPasswordVariable: "ACME_PASSWORD",
      });
      expect(counted.calls[1]).toEqual({
        self: undefined,
        args: [
          {
            variant: "Acme",
            matchedBy: "image",
            env: { ACME_USER: "admin" },
            commandPasswordVariable: "ACME_PASSWORD",
          },
        ],
      });

      // A missing declared key and a container that is none of the engine's are passed through.
      const container = { variant: "Acme", matchedBy: "image", env: {}, commandPasswordVariable: null } as const;
      const missing = discoveryEngine((() => ({ kind: "missing", key: "ACME_PASSWORD" })) as ProviderFunction);
      expect(readPackageDiscoveredConnection(missing, discoveryOf(missing), container)).toEqual({
        kind: "missing",
        key: "ACME_PASSWORD",
      });
      const unmatched = discoveryEngine((() => ({ kind: "not-matched" })) as ProviderFunction);
      expect(readPackageDiscoveredConnection(unmatched, discoveryOf(unmatched), container)).toEqual({
        kind: "not-matched",
      });
      expect(logged).not.toHaveBeenCalled();
      expect(counted.calls).toHaveLength(2);
    } finally {
      logged.mockRestore();
    }
  });

  test("a discovery function's failure is logged once by engine, slot and kind, and nothing it wrote or was handed", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const container = {
      variant: "Acme",
      matchedBy: "image",
      env: { ACME_PASSWORD: marker },
      commandPasswordVariable: null,
    } as const;
    try {
      const cases: [string, ProviderFunction, string][] = [
        ["an Error", throwing(new Error(marker)), "threw"],
        ["a text thrown", throwing(marker), "threw"],
        ["a promise", () => Promise.reject(new Error(marker)), "thenable"],
        ["a text", () => marker, "wrong-form"],
        ["a proxy", () => new Proxy({ kind: "not-matched" }, {}), "wrong-form"],
        ["the host", () => ({ kind: "connection", fields: { host: marker } }), "wrong-form"],
        ["an empty value", () => ({ kind: "connection", fields: { password: "" } }), "empty"],
        [
          "a field the engine's connection does not take",
          () => ({ kind: "connection", fields: { password: marker, authSource: "admin" } }),
          "undeclared-field",
        ],
        [
          "the consent to send a password without TLS",
          () => ({ kind: "connection", fields: { allowInsecureAuth: "true" } }),
          "undeclared-field",
        ],
        ["a missing key it does not declare", () => ({ kind: "missing", key: "OTHER_PASSWORD" }), "undeclared-key"],
      ];
      for (const [name, discovered, kind] of cases) {
        logged.mockClear();
        const engine = discoveryEngine(discovered);
        const answer = readPackageDiscoveredConnection(engine, discoveryOf(engine), container);
        expect({ name, answer }).toEqual({ name, answer: { kind: "failed" } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: DISCOVERY_FAILURE_LINE,
          named: { engine: engine.id, slot: DISCOVERED_CONNECTION, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

const INVENTORY_CHECK = "/statementLanguageData/agent/request/inventoryCheck";

/** The line an inventory check's failure is logged under. */
const INVENTORY_CHECK_FAILURE_LINE =
  "[agent] A provider package's inventory check failed, so Studio refused the request it was checking, or left the plan draft unchecked.";

/**
 * A planted package engine speaking the text language of `acmecheckData`, read by `readAcmeText` and checked against
 * the inventory by `check`, granted under the digest of its data, or under a digest one byte off where `granted` is
 * false.
 */
function inventoryCheckEngine(check: ProviderFunction, granted = true): EngineRecord {
  counter += 1;
  const id = `acmecheck${counter}`;
  const catalog = mcpPackageLanguageCatalog({
    id,
    data: acmecheckData(`acmecheck${counter}`, `run_acmecheck${counter}_read`),
    functions: { readAcmeText: readAcmeText as ProviderFunction, checkAcmeInventory: check },
    ...(granted ? {} : { row: { languageSha256: offByOneByte("0".repeat(64)) } }),
  });
  return catalog.engines.get(id) as EngineRecord;
}

/** An inventory as Studio hands it: deep-frozen, complete, listing `orders` with one column. */
const CHECKED_INVENTORY: InventoryCheckInventory = Object.freeze({
  complete: true,
  objects: Object.freeze([
    Object.freeze({
      name: "orders",
      path: Object.freeze(["orders"]),
      kind: null,
      columns: Object.freeze([Object.freeze({ name: "id", type: "int" })]),
    }),
  ]),
});

describe("readPackageInventoryCheck", () => {
  test("an inventory check is handed the text and a frozen inventory and answers its checked form", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const problem = `No collection orderz ${randomUUID()}. Nothing was sent.`;
      const counted = counting((() => ({ kind: "checked", notListed: ["orderz"], problem })) as ProviderFunction);
      const engine = inventoryCheckEngine(counted.reader as ProviderFunction);
      const answer = readPackageInventoryCheck(engine, "get orderz", CHECKED_INVENTORY);
      expect(answer).toEqual({ kind: "answered", answer: { kind: "checked", notListed: ["orderz"], problem } });
      // The answer is Studio's frozen copy.
      if (answer.kind !== "answered" || answer.answer.kind !== "checked") throw new Error("not a checked answer");
      expect([Object.isFrozen(answer.answer), Object.isFrozen(answer.answer.notListed)]).toEqual([true, true]);
      // The check is handed the text and the inventory, with this undefined; the inventory is a frozen copy.
      expect(counted.calls).toEqual([{ self: undefined, args: ["get orderz", CHECKED_INVENTORY] }]);
      const handed = counted.calls[0]?.args[1] as InventoryCheckInventory;
      expect(Object.isFrozen(handed)).toBe(true);
      expect(Object.isFrozen(handed.objects[0]?.columns)).toBe(true);

      // A check that reads nothing of the text is answered unread.
      const unread = inventoryCheckEngine((() => ({ kind: "unread" })) as ProviderFunction);
      expect(readPackageInventoryCheck(unread, "get orders", CHECKED_INVENTORY)).toEqual({
        kind: "answered",
        answer: { kind: "unread" },
      });
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  test("an inventory check that throws, answers a promise or answers outside its form is failed, logged once by engine, slot and kind, with nothing it wrote", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    let getterCalls = 0;
    const getter = { kind: "checked", problem: null };
    Object.defineProperty(getter, "notListed", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return [marker];
      },
    });
    try {
      const cases: [string, ProviderFunction, string][] = [
        [
          "an Error",
          (() => {
            throw new Error(marker);
          }) as ProviderFunction,
          "threw",
        ],
        [
          "a composed SQL reason code",
          (() => {
            throw Object.assign(new Error(marker), { reasonCode: "INVALID_SELECTOR" });
          }) as ProviderFunction,
          "threw",
        ],
        ["a promise", (() => Promise.reject(new Error(marker))) as ProviderFunction, "thenable"],
        ["a text", (() => marker) as ProviderFunction, "wrong-form"],
        ["a proxy", (() => new Proxy({ kind: "unread" }, {})) as ProviderFunction, "wrong-form"],
        ["a getter", (() => getter) as ProviderFunction, "wrong-form"],
        ["another kind", (() => ({ kind: marker })) as ProviderFunction, "wrong-form"],
        [
          "a problem past the bound",
          (() => ({ kind: "checked", notListed: [], problem: `${marker}${"x".repeat(4_096)}` })) as ProviderFunction,
          "over-bound",
        ],
        ["an empty name", (() => ({ kind: "checked", notListed: [""], problem: null })) as ProviderFunction, "empty"],
      ];
      for (const [name, check, kind] of cases) {
        logged.mockClear();
        const engine = inventoryCheckEngine(check);
        const answer = readPackageInventoryCheck(engine, `get ${marker.replaceAll("-", "")}`, CHECKED_INVENTORY);
        expect({ name, answer }).toEqual({ name, answer: { kind: "failed" } });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: INVENTORY_CHECK_FAILURE_LINE,
          named: { engine: engine.id, slot: INVENTORY_CHECK, kind },
        });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        // Nothing the check wrote, the text or the inventory held.
        const log = JSON.stringify(logged.mock.calls);
        for (const held of [marker, marker.replaceAll("-", ""), "orders"]) expect(log).not.toContain(held);
      }
      expect(getterCalls).toBe(0);
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a host defect is thrown by name before the inventory check is called", () => {
    const counted = counting((() => ({ kind: "unread" })) as ProviderFunction);
    const engine = inventoryCheckEngine(counted.reader as ProviderFunction);
    // A language its grant did not review, and a granted language whose request form states no inventory check.
    const unreviewed = inventoryCheckEngine(counted.reader as ProviderFunction, false);
    expect(unreviewed.grants.statementLanguage).toBeNull();
    expect(() => readPackageInventoryCheck(unreviewed, "get orders", CHECKED_INVENTORY)).toThrow(
      "is granted no statement language it declares",
    );
    const data = engine.statementLanguageData as NonNullable<EngineRecord["statementLanguageData"]>;
    const agent = data.agent as NonNullable<typeof data.agent>;
    const { inventoryCheck: _check, ...form } = agent.request as AgentRequestTextForm;
    const unchecked = { ...engine, statementLanguageData: { ...data, agent: { ...agent, request: form } } };
    expect(() => readPackageInventoryCheck(unchecked as EngineRecord, "get orders", CHECKED_INVENTORY)).toThrow(
      "request form states no inventory check",
    );
    expect(counted.calls).toEqual([]);
  });
});

const RESOURCE_CONNECTION = "/resourceDiscovery/connection";

/** The line a resource discovery function's failure is logged under. */
const RESOURCE_FAILURE_LINE =
  "[discovery] A provider package's resource discovery function failed, so Studio skipped the resource.";

/**
 * A planted package engine whose resource discovery states one kind, `widget`, read with `connect`: a resource-level
 * boolean field, two user fields (one a list), a Secret that keeps three keys, and one declared refusal.
 */
function resourceEngine(connect: ProviderFunction): EngineRecord {
  counter += 1;
  const id = `acmeresource${counter}`;
  const manifest = admittedManifest(id, (engine) => {
    engine.resourceDiscovery = {
      connection: "acmeResourceConnection",
      kinds: [
        {
          slug: "widget",
          label: "Acme Widget Operator",
          group: "widgets.acme.example",
          version: "v1",
          kind: "Widget",
          plural: "widgets",
          service: { name: "{name}-svc" },
          secret: { type: "example.test/basic", name: "{name}-{db}-{user}", kept: ["username", "password", "dbname"] },
          fields: [{ id: "tls", at: "/spec/tls/enabled", as: "boolean" }],
          users: {
            at: "/spec/users",
            name: "label",
            fields: [
              { id: "db", at: "/db", as: "word63", absent: "main" },
              { id: "roles", at: "/roles", as: "word63", each: "/db" },
            ],
          },
          tlsField: "tls",
        },
      ],
      refusals: [{ id: "host", sentence: "the credential Secret {secret} names a host outside {service}" }],
    };
  });
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, manifest, { functions: { [id]: { acmeResourceConnection: connect } } })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

/** A discovered resource of the `widget` kind, its Secret holding `password`. */
const appUser = "app";

function widgetResource(password: string) {
  return {
    kind: "widget",
    namespace: "team-a",
    name: "orders",
    user: "app",
    values: { tls: true, db: "main", roles: ["main", "reports"] },
    supplied: false,
    secret: { username: appUser, password, dbname: "orders" },
    service: "orders-svc.team-a.svc",
    clusterDomain: "cluster.local",
  } as const;
}

describe("readPackageResourceConnection", () => {
  test("a resource discovery's function is handed the kind, the names, the kept values and the kept Secret keys that hold a value, and nothing else", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const password = randomUUID();
      const other = randomUUID();
      const counted = counting(((resource: { secret: Record<string, string>; values: Record<string, unknown> }) => ({
        kind: "connection",
        fields: { user: resource.secret.username, password: resource.secret.password, database: resource.values.db },
        port: 7001,
        member: "orders-0",
      })) as ProviderFunction);
      const engine = resourceEngine(counted.reader as ProviderFunction);
      const widget = widgetResource(password);
      const answer = readPackageResourceConnection(engine, {
        ...widget,
        values: { ...widget.values, undeclared: other },
        secret: { username: appUser, password, dbname: "", uri: other },
      });
      expect(answer).toEqual({
        kind: "connection",
        fields: { user: appUser, password, database: "main" },
        port: 7001,
        member: "orders-0",
      });
      expect(Object.isFrozen(answer)).toBe(true);
      // A value of no declared field and a Secret key the kind does not keep are never handed, and an empty Secret
      // value is handed as no value.
      expect(counted.calls).toEqual([
        {
          self: undefined,
          args: [
            {
              kind: "widget",
              namespace: "team-a",
              name: "orders",
              user: "app",
              values: { tls: true, db: "main", roles: ["main", "reports"] },
              supplied: false,
              secret: { username: appUser, password },
              service: "orders-svc.team-a.svc",
              clusterDomain: "cluster.local",
            },
          ],
        },
      ]);
      const [handed] = (counted.calls[0] as unknown as { args: [{ values: { roles: object }; secret: object }] }).args;
      expect([handed, handed.values, handed.values.roles, handed.secret].map((part) => Object.isFrozen(part))).toEqual([
        true,
        true,
        true,
        true,
      ]);
      expect(JSON.stringify(counted.calls)).not.toContain(other);

      // A key the kind keeps and a refusal the engine declares are passed through.
      const missing = resourceEngine((() => ({ kind: "missing", key: "dbname" })) as ProviderFunction);
      expect(readPackageResourceConnection(missing, widget)).toEqual({ kind: "missing", key: "dbname" });
      const refused = resourceEngine((() => ({ kind: "refused", id: "host" })) as ProviderFunction);
      expect(readPackageResourceConnection(refused, widget)).toEqual({ kind: "refused", id: "host" });
      expect(logged).not.toHaveBeenCalled();
      expect(counted.calls).toHaveLength(1);
    } finally {
      logged.mockRestore();
    }
  });

  test("an answer with a field the engine's connection does not take, a host, a port field or a connection string, a missing key the kind does not keep, or a refusal the engine does not declare is failed and logged without the answer", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const resource = widgetResource(marker);
    try {
      const cases: [string, ProviderFunction, string][] = [
        [
          "a field the engine's connection does not take",
          () => ({ kind: "connection", fields: { password: marker, authSource: "admin" } }),
          "undeclared-field",
        ],
        [
          "the consent to send a password without TLS",
          () => ({ kind: "connection", fields: { allowInsecureAuth: "true" } }),
          "undeclared-field",
        ],
        ["the host", () => ({ kind: "connection", fields: { host: marker } }), "wrong-form"],
        ["the port as a field", () => ({ kind: "connection", fields: { port: "7001" } }), "wrong-form"],
        ["a connection string", () => ({ kind: "connection", fields: { connectionString: marker } }), "wrong-form"],
        ["a missing key the kind does not keep", () => ({ kind: "missing", key: "uri" }), "undeclared-key"],
        ["a refusal the engine does not declare", () => ({ kind: "refused", id: "user" }), "undeclared-refusal"],
        ["an Error", throwing(new Error(marker)), "threw"],
        ["a promise", () => Promise.reject(new Error(marker)), "thenable"],
        ["a proxy", () => new Proxy({ kind: "refused", id: "host" }, {}), "wrong-form"],
      ];
      for (const [name, connect, kind] of cases) {
        logged.mockClear();
        const engine = resourceEngine(connect);
        const answer = readPackageResourceConnection(engine, resource);
        expect({ name, answer }).toEqual({ name, answer: { kind: "failed" } });
        expect({ name, calls: logged.mock.calls.length }).toEqual({ name, calls: 1 });
        expect({ name, line: logged.mock.calls[0]?.[0], named: logged.mock.calls[0]?.[1] }).toEqual({
          name,
          line: RESOURCE_FAILURE_LINE,
          named: { engine: engine.id, slot: RESOURCE_CONNECTION, kind },
        });
        expect(JSON.stringify([logged.mock.calls, answer])).not.toContain(marker);
      }
      // A settled rejection that went unhandled is reported once the microtasks that follow it have run.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("a host defect is thrown by name before the function is called", () => {
    const counted = counting((() => ({ kind: "refused", id: "host" })) as ProviderFunction);
    const resource = widgetResource(randomUUID());
    const undiscovering = engineWith();
    expect(() => readPackageResourceConnection(undiscovering, resource)).toThrow(
      `the engine ${undiscovering.id} states no resource discovery`,
    );
    const engine = resourceEngine(counted.reader as ProviderFunction);
    expect(() => readPackageResourceConnection(engine, { ...resource, kind: "gadget" })).toThrow(
      `the engine ${engine.id} declares no resource kind gadget`,
    );
    expect(counted.calls).toEqual([]);
  });
});

describe("the plan's functions", () => {
  test("a plan statement function that throws, or answers outside its form, ends the call and is logged once with no value it wrote", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const marker = `marker-${randomUUID()}`;
      const handed: unknown[] = [];
      const building = planEngineWith({
        planStatement: (...args: unknown[]) => {
          handed.push(...args);
          return { statement: `EXPLAIN ${args[1] as string}` };
        },
      });
      const grammar = grammarOf(building);
      expect(callPackageFunction(building, PLAN_STATEMENT, ["acme-format", "SELECT 1", "analyze", grammar])).toEqual({
        statement: "EXPLAIN SELECT 1",
      });
      expect(handed.slice(0, 3)).toEqual(["acme-format", "SELECT 1", "analyze"]);
      expect(handed[3]).toEqual(grammar);
      expect(Object.isFrozen(handed[3])).toBe(true);
      expect(logged).not.toHaveBeenCalled();

      const failing: [ProviderFunction, string][] = [
        [
          () => {
            throw new Error(marker);
          },
          "threw",
        ],
        [() => ({ statement: `EXPLAIN SELECT 1; DROP TABLE ${marker}` }), "wrong-form"],
        [() => ({ statement: `SELECT ${marker}` }), "wrong-form"],
        [() => ({ statement: `EXPLAIN SELECT 1 -- ${marker}${" ".repeat(256)}` }), "over-bound"],
        [() => ({ declined: `No plan.\u0007${marker}` }), "control-character"],
        [() => marker, "wrong-form"],
      ];
      for (const [planStatement, kind] of failing) {
        logged.mockClear();
        const engine = planEngineWith({ planStatement });
        const { error } = outcomeOf(() =>
          callPackageFunction(engine, PLAN_STATEMENT, ["acme-format", "SELECT 1", "estimate", grammarOf(engine)]),
        );
        expect({ kind, error }).toEqual({
          kind,
          error: expect.objectContaining({
            name: "PackageFunctionError",
            engine: engine.id,
            slot: PLAN_STATEMENT,
            kind,
          }),
        });
        expect((error as Error).message).not.toContain(marker);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(logged.mock.calls[0]?.[1]).toEqual({ engine: engine.id, slot: PLAN_STATEMENT, kind });
        expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("a renderer that throws, or answers outside its form, answers no plan and is logged once", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const marker = `marker-${randomUUID()}`;
      const rows = [{ id: 2, parent: 0, detail: "SCAN orders" }];
      const drawn = { root: { label: "SCAN orders", children: [] }, raw: rows };
      const drawing = planEngineWith({ renderPlan: (_format: string, handed: unknown) => ({ ...drawn, raw: handed }) });
      expect(readPackagePlan(drawing, "acme-format", rows)).toEqual(drawn);
      expect(logged).not.toHaveBeenCalled();
      expect(readPackagePlan(planEngineWith({ renderPlan: () => null }), "acme-format", rows)).toBeNull();

      const failing: [ProviderFunction, string][] = [
        [
          () => {
            throw new Error(marker);
          },
          "threw",
        ],
        [() => ({ root: { label: marker }, raw: null }), "wrong-form"],
        [() => ({ root: null, raw: marker }), "wrong-form"],
        [() => Promise.resolve(drawn), "thenable"],
        [
          () => ({
            root: { label: marker.repeat(Math.ceil((PLAN_LABEL_MAX_CHARACTERS + 1) / marker.length)), children: [] },
            raw: null,
          }),
          "over-bound",
        ],
      ];
      for (const [renderPlan, kind] of failing) {
        logged.mockClear();
        const engine = planEngineWith({ renderPlan });
        expect({ kind, plan: readPackagePlan(engine, "acme-format", rows) }).toEqual({ kind, plan: null });
        expect(logged).toHaveBeenCalledTimes(1);
        expect(logged.mock.calls[0]?.[1]).toEqual({ engine: engine.id, slot: "/editor/plan/render", kind });
        expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("a summary function that throws, or answers outside its form, answers unknown and is logged once", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const marker = `marker-${randomUUID()}`;
      const rows = [{ detail: "SEARCH orders USING INDEX orders_pk" }];
      const reading = planEngineWith({ summarisePlan: () => ({ access: "index", estimatedRows: 3 }) });
      expect(readPackagePlanSummary(reading, rows)).toEqual({ access: "index", estimatedRows: 3 });
      expect(logged).not.toHaveBeenCalled();

      const failing: [ProviderFunction, string][] = [
        [
          () => {
            throw Object.assign(new Error(marker), { reasonCode: "INVALID_STATEMENT" });
          },
          "threw",
        ],
        [() => ({ access: marker }), "wrong-form"],
        [() => ({ access: "index", estimatedRows: Number.NaN }), "wrong-form"],
        [() => Promise.resolve({ access: "index" }), "thenable"],
      ];
      for (const [summarisePlan, kind] of failing) {
        logged.mockClear();
        const engine = planEngineWith({ summarisePlan });
        expect({ kind, summary: readPackagePlanSummary(engine, rows) }).toEqual({
          kind,
          summary: { access: "unknown" },
        });
        expect(logged).toHaveBeenCalledTimes(1);
        expect(logged.mock.calls[0]?.[1]).toEqual({
          engine: engine.id,
          slot: "/agent/overlay/dialect/planReading/summarise",
          kind,
        });
        expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("a function that writes into a list of the grammar it is handed throws, and the record's grammar is unchanged", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const writing = planEngineWith({
        planStatement: (_format: string, statement: string, _mode: string, grammar: { confirmForms: string[][] }) => {
          grammar.confirmForms.push(["DROP", "TABLE"]);
          (grammar.confirmForms[0] as string[]).push("SET");
          return { statement: `EXPLAIN ${statement}` };
        },
      });
      const grammar = grammarOf(writing);
      const before = JSON.stringify(grammar);
      const { error } = outcomeOf(() =>
        callPackageFunction(writing, PLAN_STATEMENT, ["acme-format", "SELECT 1", "estimate", grammar]),
      );
      expect(error).toEqual(expect.objectContaining({ name: "PackageFunctionError", kind: "threw" }));
      expect(grammar.confirmForms).toEqual([["ALTER", "SESSION"]]);
      expect(JSON.stringify(grammar)).toBe(before);
    } finally {
      logged.mockRestore();
    }
  });

  test("the renderer is handed frozen rows", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const rows = [{ id: 2, parent: 0, detail: "SCAN orders" }];
      const seen: unknown[] = [];
      const writing = planEngineWith({
        renderPlan: (format: string, handed: Record<string, unknown>[]) => {
          seen.push(format, handed);
          (handed[0] as Record<string, unknown>).detail = "SEARCH orders";
          return null;
        },
      });
      expect(readPackagePlan(writing, "acme-format", rows)).toBeNull();
      expect(seen[0]).toBe("acme-format");
      expect(seen[1]).not.toBe(rows);
      expect(Object.isFrozen(seen[1])).toBe(true);
      expect(Object.isFrozen((seen[1] as unknown[])[0])).toBe(true);
      expect(rows).toEqual([{ id: 2, parent: 0, detail: "SCAN orders" }]);
      expect(logged.mock.calls[0]?.[1]).toEqual({ engine: writing.id, slot: "/editor/plan/render", kind: "threw" });
    } finally {
      logged.mockRestore();
    }
  });
});
