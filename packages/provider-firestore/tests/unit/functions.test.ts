/**
 * The tree click, Generate Query and Generate Count Query for a Firestore collection: the dialect row's three request
 * functions, which the manifest names at `editor.dialect.requestFunctions` and the function table serves; and the name
 * the table serves the inventory check under (`src/inventory-check.ts`, whose answers its own test holds).
 *
 * The titles of Studio's tests/unit/lib/firestore-query-generators.test.ts at the parent of the move (e2f35740b) are
 * ported here over the package's functions, called as Studio's host calls them (`dialectRequestArguments`). tests/fixtures/legacy-generators.json is
 * Studio's own `generateTableQuery`, `generateSelectQuery` and `generateCountQuery` for the bundled firestore engine
 * over the generator corpus's paths, column sets and scopes plus the collection ids listed in it, written by the lane's
 * generator from Studio's tree at that commit, never typed; the legacy row read neither the columns nor the scope, so
 * the fixture holds one text per path and form, and every character past ASCII is written as an escape.
 *
 * One answer changes, an S8 parity row: a collection id holding a format character (a zero width space, a bidi
 * override, a tag character) reaches the text as its `\u` escape, which the console reads back as the same id, where
 * legacy wrote the character itself, which Studio's request form refuses.
 */
import { describe, expect, test } from "bun:test";
import {
  type ColumnSchema,
  checkFunctionAnswer,
  type DialectRequestFunction,
  type DialectRequestScope,
  dialectRequestArguments,
  readFunctionSlots,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { firestoreCountQuery, firestoreSelectQuery, firestoreTableQuery } from "../../src/console/generators";
import { parseStatement } from "../../src/console/parser";
import record from "../../src/index";
import { fsqueryInventoryCheck } from "../../src/inventory-check";
import legacyGenerators from "../fixtures/legacy-generators.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
if (engine === undefined) throw new Error("The manifest declares no engine.");

const TABLE: DialectRequestFunction = firestoreTableQuery;
const SELECT: DialectRequestFunction = firestoreSelectQuery;
const COUNT: DialectRequestFunction = firestoreCountQuery;

/** The tree click's text for `path`, as Studio's host calls the function. */
const click = (path: readonly string[], columns: readonly ColumnSchema[] = [], scope?: DialectRequestScope) =>
  TABLE(...dialectRequestArguments(path, columns, scope));

/** Generate Query's text for `path`, as Studio's host calls the function. */
const generate = (path: readonly string[], columns: readonly ColumnSchema[] = [], scope?: DialectRequestScope) =>
  SELECT(...dialectRequestArguments(path, columns, scope));

/** Generate Count Query's text for `path`, as Studio's host calls the function. */
const count = (path: readonly string[], columns: readonly ColumnSchema[] = [], scope?: DialectRequestScope) =>
  COUNT(...dialectRequestArguments(path, columns, scope));

/** A function's answer for `path`, or the sentence it throws, as the fixture records a legacy refusal. */
function attempt(write: () => string | null): string | null {
  try {
    return write();
  } catch (error) {
    return `THROWS ${(error as Error).message}`;
  }
}

/** Every scope Studio's host can hand: none named, read-only, a key, readable pieces, an empty list of pieces. */
const SCOPES: readonly (DialectRequestScope | undefined)[] = [
  undefined,
  { namesKey: false, readOnly: true },
  { namesKey: true, readOnly: false },
  { namesKey: false, readOnly: false, readRanges: [{ prefix: "a/" }] },
  { namesKey: false, readOnly: false, readRanges: [] },
];

const COLUMN_SETS: readonly (readonly ColumnSchema[])[] = [
  [],
  [
    { name: "__name__", type: "string", nullable: false, isPrimary: true },
    { name: 'q"t\nx', type: "map", nullable: true, isPrimary: false },
  ],
];

/** A format character, which the legacy row wrote as itself and the package writes as its escape. */
const FORMAT = /[\p{Cf}]/u;

describe("the dialect row's request functions", () => {
  test("the manifest names the three functions at the request slots, and the table serves them", () => {
    expect(engine.editor.dialect?.requestFunctions).toEqual({
      table: "firestoreTableQuery",
      select: "firestoreSelectQuery",
      count: "firestoreCountQuery",
    });
    expect(readFunctionSlots(engine).names).toEqual(
      expect.arrayContaining([
        { slot: "/editor/dialect/requestFunctions/table", name: "firestoreTableQuery" },
        { slot: "/editor/dialect/requestFunctions/select", name: "firestoreSelectQuery" },
        { slot: "/editor/dialect/requestFunctions/count", name: "firestoreCountQuery" },
      ]),
    );
    expect(record.functions?.firestore?.firestoreTableQuery).toBe(firestoreTableQuery);
    expect(record.functions?.firestore?.firestoreSelectQuery).toBe(firestoreSelectQuery);
    expect(record.functions?.firestore?.firestoreCountQuery).toBe(firestoreCountQuery);
  });

  test("the manifest names the inventory check at its slot of the text request form, and the table serves it", () => {
    expect(engine.statementLanguageData?.agent?.request).toMatchObject({
      kind: "text",
      inventoryCheck: "inventoryCheck",
    });
    expect(readFunctionSlots(engine).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/inventoryCheck",
      name: "inventoryCheck",
    });
    expect(record.functions?.firestore?.inventoryCheck).toBe(fsqueryInventoryCheck);
  });

  test("Generate Count Query is offered through the count function, and no generator row is stated", () => {
    expect(engine.editor.dialect?.offersCountQuery).toBe(true);
    expect(engine.editor.dialect?.generators).toBeNull();
  });
});

describe("the firestore record of DIALECT_GENERATORS (Firestore spec 3.2, 5.4)", () => {
  test("a tree click and Generate Query write the 100-document preview of the clicked collection", () => {
    expect(click(["users"])).toBe('db.collection("users").limit(100)');
    expect(generate(["users"])).toBe('db.collection("users").limit(100)');
    expect(click(['Order"Items'])).toBe('db.collection("Order\\"Items").limit(100)');
  });

  test("only the object's own segment is addressed, the collection id the tree lists", () => {
    expect(click(["c0", "users"])).toBe('db.collection("users").limit(100)');
    expect(generate(["c0", "users"])).toBe('db.collection("users").limit(100)');
  });
});

describe("the legacy row's answers", () => {
  const requests = legacyGenerators.requests as readonly {
    readonly path: readonly string[];
    readonly table: string;
    readonly select: string;
    readonly count: string;
  }[];

  test("every path, column set and scope answers the legacy text, but a format character written as its escape", () => {
    expect(legacyGenerators.columnSets).toBeGreaterThan(1);
    expect(legacyGenerators.scopes).toBeGreaterThan(1);
    const differing = requests.flatMap((legacy) =>
      COLUMN_SETS.flatMap((columns) =>
        SCOPES.flatMap((scope) => {
          const table = attempt(() => click(legacy.path, columns, scope));
          const select = attempt(() => generate(legacy.path, columns, scope));
          const counted = attempt(() => count(legacy.path, columns, scope));
          const formatted = FORMAT.test(legacy.table);
          const same = formatted
            ? table !== legacy.table && !FORMAT.test(table ?? "") && select === table && !FORMAT.test(counted ?? "")
            : table === legacy.table && select === legacy.select && counted === legacy.count;
          return same ? [] : [{ path: legacy.path, table, select, counted }];
        }),
      ),
    );
    expect(differing).toEqual([]);
    expect(requests.filter((legacy) => FORMAT.test(legacy.table)).length).toBe(3);
  });

  test("a format character's escape reads back as the same collection id", () => {
    for (const legacy of requests) {
      if (!FORMAT.test(legacy.table)) continue;
      const text = click(legacy.path) as string;
      expect(parseStatement(text)).toMatchObject({ source: { path: [legacy.path.at(-1)] } });
      expect(parseStatement(legacy.table)).toMatchObject({ source: { path: [legacy.path.at(-1)] } });
    }
  });

  test("every answer passes the SDK's check at its request slot", () => {
    const refused = requests.flatMap((legacy) => {
      if (legacy.path.length === 0) return [];
      return (
        [
          ["/editor/dialect/requestFunctions/table", click(legacy.path)],
          ["/editor/dialect/requestFunctions/select", generate(legacy.path)],
          ["/editor/dialect/requestFunctions/count", count(legacy.path)],
        ] as const
      ).flatMap(([slot, answer]) => {
        const held = checkFunctionAnswer(slot, answer, dialectRequestArguments(legacy.path, []));
        return held.kind === "read" ? [] : [{ path: legacy.path, slot, refusal: held.refusal }];
      });
    });
    expect(refused).toEqual([]);
  });

  test("an empty address is refused in the legacy row's words, which Studio refuses before it calls", () => {
    const empty = requests.find((legacy) => legacy.path.length === 0);
    expect(empty?.table).toBe("THROWS Cannot generate a query: the object address has no segments.");
    expect(attempt(() => click([]))).toBe(empty?.table as string);
    expect(attempt(() => generate([]))).toBe(empty?.select as string);
  });
});
