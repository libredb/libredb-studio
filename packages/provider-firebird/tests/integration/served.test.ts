/**
 * The record as Studio's host reaches it: every call made through the SDK's `serve`, so each request and answer crosses
 * as a frame and is read back against the contract's closed shapes, over the stand-in driver of
 * ../helpers/fake-driver.ts. This half holds the object tree and the source: the count, a listing, one relation's
 * detail, every relation of a kind under a bound, and a view's stored definition, each read from the `RDB$` tables
 * through the driver and answered in the SDK's shapes.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { CallContext, TreeRequest } from "@libredb/provider-sdk/calls";
import { envReader } from "@libredb/provider-sdk/calls";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import { COUNTS_STATEMENT, detailStatements, listingStatement, sourceStatement } from "../../src/catalog";
import type { FirebirdColumn } from "../../src/driver";
import { SQL_TYPE_CODES as T } from "../../src/values";
import { blob, described, type FakeLog, type FakeResult, fakeDriver } from "../helpers/fake-driver";
import { openContext } from "../helpers/open-context";

/** A name as the catalog holds it: a CHAR(63), padded with spaces. */
function padded(name: string): string {
  return name.padEnd(63, " ");
}

/** A cursor's result over the columns `columns`, each a name and its description's type, and `rows`. */
function cursor(
  columns: readonly (readonly [string, number, Partial<FirebirdColumn>?])[],
  rows: unknown[][],
): FakeResult {
  return { type: 1, output: columns.map(([name, type, fields]) => described(name, type, fields)), rows };
}

const NAME = T.SQL_TEXT;
const SHORT = T.SQL_SHORT;

const TABLE_ONE = detailStatements("table", "one");
const TABLE_BOUNDED = detailStatements("table", "bounded");

/** The four answers of a detail read of `targets`, each with one key column. */
function detail(statements: ReturnType<typeof detailStatements>, targets: readonly string[]): [string, FakeResult][] {
  return [
    [
      statements.target,
      cursor(
        [["OBJECT_NAME", NAME]],
        targets.map((name) => [padded(name)]),
      ),
    ],
    [
      statements.columns,
      cursor(
        [
          ["OBJECT_NAME", NAME],
          ["COLUMN_NAME", NAME],
          ["FIELD_TYPE", SHORT],
          ["FIELD_SUB_TYPE", SHORT],
          ["FIELD_PRECISION", SHORT],
          ["FIELD_SCALE", SHORT],
          ["CHARACTER_LENGTH", SHORT],
          ["NOT_NULL", T.SQL_LONG],
          ["IS_PRIMARY", T.SQL_LONG],
          ["DEFAULT_SOURCE", T.SQL_VARYING],
        ],
        targets.map((name) => [padded(name), padded("ID"), 8, 0, 0, 0, null, 1, 1, null]),
      ),
    ],
    [
      statements.indexes,
      cursor(
        [
          ["OBJECT_NAME", NAME],
          ["INDEX_NAME", NAME],
          ["UNIQUE_FLAG", SHORT],
          ["COLUMN_NAME", NAME],
        ],
        targets.map((name) => [padded(name), padded(`PK_${name}`), 1, padded("ID")]),
      ),
    ],
    [
      statements.foreignKeys,
      cursor(
        [
          ["OBJECT_NAME", NAME],
          ["COLUMN_NAME", NAME],
          ["REFERENCED_TABLE", NAME],
          ["REFERENCED_COLUMN", NAME],
        ],
        [],
      ),
    ],
  ];
}

const VIEW_TEXT = "SELECT ID FROM ORDERS";

const RESULTS = new Map<string, FakeResult>([
  [
    COUNTS_STATEMENT,
    cursor(
      [
        ["KIND", NAME],
        ["N", T.SQL_INT64],
      ],
      [
        [padded("table").slice(0, 9), "2"],
        [padded("view").slice(0, 9), "1"],
      ],
    ),
  ],
  [listingStatement("table"), cursor([["NAME", NAME]], [[padded("PAYMENTS")], [padded("ORDERS")]])],
  ...detail(TABLE_ONE, ["ORDERS"]),
  ...detail(TABLE_BOUNDED, ["ORDERS", "PAYMENTS"]),
  [
    sourceStatement("view"),
    cursor(
      [
        ["TEXT_LENGTH", T.SQL_INT64],
        ["TEXT", T.SQL_BLOB, { subType: 1 }],
      ],
      [[String(VIEW_TEXT.length), blob(VIEW_TEXT)]],
    ),
  ],
]);

let log: FakeLog;
let provider: ReturnType<typeof serve>;

beforeAll(async () => {
  const fake = fakeDriver(RESULTS);
  log = fake.log;
  mock.module("node-firebird", () => fake.module);
  provider = serve((await import("../../src/index")).default);
});

function callContext(): CallContext {
  return { deadline: Date.now() + 60_000, signal: AbortSignal.timeout(60_000), env: envReader([], () => undefined) };
}

async function opened(): Promise<ServedHandle> {
  const answer = await provider.open(
    openContext({
      host: "db.example.invalid",
      database: "employee",
      user: "SYSDBA",
      password: crypto.randomUUID(),
    }),
  );
  return answer.handle;
}

async function tree(handle: ServedHandle, request: TreeRequest) {
  const objects = provider.objects;
  if (objects?.tree === undefined) throw new Error("The tree is not served.");
  return objects.tree(handle, request, callContext());
}

describe("the object tree, served", () => {
  test("the count and a listing answer each kind and each name in the SDK's shapes", async () => {
    const handle = await opened();
    const counts = await tree(handle, { action: "count", container: [] });
    expect(counts).toEqual({
      counts: {
        table: { count: 2 },
        view: { count: 1 },
        procedure: { count: 0 },
        function: { count: 0 },
        trigger: { count: 0 },
        sequence: { count: 0 },
      },
    });
    expect(await tree(handle, { action: "list", container: [], kind: "table" })).toEqual({
      objects: [
        { path: ["ORDERS"], name: "ORDERS", kind: "table" },
        { path: ["PAYMENTS"], name: "PAYMENTS", kind: "table" },
      ],
    });
  });

  test("one table's detail and every table's under a bound answer in the SDK's shapes", async () => {
    const handle = await opened();
    const key = { name: "ID", type: "INTEGER", nullable: false, isPrimary: true };
    expect(await tree(handle, { action: "describe", path: ["ORDERS"], kind: "table" })).toEqual({
      detail: {
        path: ["ORDERS"],
        columns: [key],
        indexes: [{ name: "PK_ORDERS", columns: ["ID"], unique: true }],
        foreignKeys: [],
      },
    });
    const batch = await tree(handle, { action: "describeMany", container: [], kind: "table", limit: 1 });
    expect(batch).toMatchObject({
      details: [{ path: ["ORDERS"], columns: [key] }],
      truncated: { limit: 1 },
    });
    // Each read ran in a transaction of its own that was committed, its statement dropped.
    expect(log.drops).toContain(TABLE_BOUNDED.foreignKeys);
  });

  test("a view's source reads its stored query through the BLOB's reader", async () => {
    const handle = await opened();
    const source = provider.objects?.source;
    if (source === undefined) throw new Error("The source is not served.");
    const document = await source(handle, { path: ["ORDERS_VIEW"], kind: "view" }, callContext());
    expect(document.parts).toEqual([
      { id: "definition", label: "Definition", text: VIEW_TEXT, language: "sql", form: "partial", origin: "stored" },
    ]);
    expect(log.params.at(-1)).toEqual(["ORDERS_VIEW"]);
  });
});
