/**
 * Firebird's object surface (src/objects.ts) over a stand-in catalog reader: the count of each kind in one statement,
 * each kind's listing with its names unpadded and a trigger nested under the relation it fires on, a relation's
 * columns, indexes and foreign keys, one at a time or every one of a kind under the caller's bound, and the stored
 * definition of a view, a routine and a trigger.
 *
 * Firebird has no container level, so every container path is the empty one and every object is addressed by its name,
 * a trigger by its relation's name and its own, or its own alone where it fires on no relation (a database or DDL
 * trigger). A name the catalog does not hold is raised, never answered as an empty object.
 */
import { describe, expect, test } from "bun:test";
import { SOURCE_CHARACTER_LIMIT } from "@libredb/provider-sdk/calls";
import { COUNTS_STATEMENT, detailStatements, listingStatement, sourceStatement } from "../../src/catalog";
import { QueryError } from "../../src/errors";
import {
  type CatalogReader,
  countObjects,
  describeObject,
  describeObjects,
  listObjects,
  readObjectSource,
} from "../../src/objects";

/** A name as the catalog holds it: a CHAR(63), padded with spaces. */
function padded(name: string): string {
  return name.padEnd(63, " ");
}

interface Read {
  readonly statement: string;
  readonly params: readonly unknown[];
  readonly byteLimit: number;
}

/** A reader answering each statement's rows from `answers`, recording every read; a statement not named is refused. */
function reader(answers: ReadonlyMap<string, Record<string, unknown>[]>): { read: CatalogReader; reads: Read[] } {
  const reads: Read[] = [];
  return {
    reads,
    read: async (statement, params, byteLimit) => {
      reads.push({ statement, params, byteLimit });
      const rows = answers.get(statement);
      if (rows === undefined) throw new Error(`No answer for: ${statement}`);
      return rows;
    },
  };
}

/** What `work` rejected with, or a failure of the test when it settled. */
async function rejected(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was raised.");
}

describe("counts and listings", () => {
  test("each kind's count is read in one statement, and a kind the statement does not name is 0", async () => {
    const { read, reads } = reader(
      new Map([
        [
          COUNTS_STATEMENT,
          [
            { KIND: "table    ", N: "3" },
            { KIND: "view     ", N: "1" },
            { KIND: "trigger  ", N: "2" },
          ],
        ],
      ]),
    );
    expect(await countObjects(read)).toEqual({
      table: { count: 3 },
      view: { count: 1 },
      procedure: { count: 0 },
      function: { count: 0 },
      trigger: { count: 2 },
      sequence: { count: 0 },
    });
    expect(reads.map(({ statement, params }) => [statement, params])).toEqual([[COUNTS_STATEMENT, []]]);
  });

  test("a kind's listing answers each name unpadded, ordered by path", async () => {
    const { read } = reader(
      new Map([[listingStatement("table"), [{ NAME: padded("ORDERS") }, { NAME: padded("CUSTOMERS") }]]]),
    );
    expect(await listObjects(read, [], "table")).toEqual([
      { path: ["CUSTOMERS"], name: "CUSTOMERS", kind: "table" },
      { path: ["ORDERS"], name: "ORDERS", kind: "table" },
    ]);
  });

  test("a trigger is nested under the relation it fires on, and one that fires on none is addressed by its name", async () => {
    const { read } = reader(
      new Map([
        [
          listingStatement("trigger"),
          [
            { NAME: padded("ORDERS_BI"), PARENT: padded("ORDERS") },
            { NAME: padded("ON_CONNECT"), PARENT: null },
          ],
        ],
      ]),
    );
    expect(await listObjects(read, [], "trigger")).toEqual([
      { path: ["ON_CONNECT"], name: "ON_CONNECT", kind: "trigger" },
      { path: ["ORDERS", "ORDERS_BI"], name: "ORDERS_BI", kind: "trigger" },
    ]);
  });

  test("a name the catalog answers as no text is refused rather than listed", async () => {
    const { read } = reader(new Map([[listingStatement("sequence"), [{ NAME: null }]]]));
    expect(await rejected(listObjects(read, [], "sequence"))).toBeInstanceOf(QueryError);
  });
});

/** The four answers of one relation's detail read, under `statements`. */
function detailAnswers(
  statements: ReturnType<typeof detailStatements>,
  targets: readonly string[],
): Map<string, Record<string, unknown>[]> {
  const column = (object: string, name: string, extra: Record<string, unknown>) => ({
    OBJECT_NAME: padded(object),
    COLUMN_NAME: padded(name),
    FIELD_TYPE: 8,
    FIELD_SUB_TYPE: 0,
    FIELD_PRECISION: 0,
    FIELD_SCALE: 0,
    CHARACTER_LENGTH: null,
    NOT_NULL: 0,
    IS_PRIMARY: 0,
    DEFAULT_SOURCE: null,
    ...extra,
  });
  return new Map([
    [statements.target, targets.map((name) => ({ OBJECT_NAME: padded(name) }))],
    [
      statements.columns,
      targets.flatMap((name) => [
        column(name, "ID", { NOT_NULL: 1, IS_PRIMARY: 1 }),
        column(name, "CUSTOMER_ID", { DEFAULT_SOURCE: "DEFAULT 0" }),
      ]),
    ],
    [
      statements.indexes,
      targets.flatMap((name) => [
        { OBJECT_NAME: padded(name), INDEX_NAME: padded("RDB$PRIMARY1"), UNIQUE_FLAG: 1, COLUMN_NAME: padded("ID") },
        { OBJECT_NAME: padded(name), INDEX_NAME: padded("BY_LOWER"), UNIQUE_FLAG: null, COLUMN_NAME: null },
      ]),
    ],
    [
      statements.foreignKeys,
      targets.map((name) => ({
        OBJECT_NAME: padded(name),
        COLUMN_NAME: padded("CUSTOMER_ID"),
        REFERENCED_TABLE: padded("CUSTOMERS"),
        REFERENCED_COLUMN: padded("ID"),
      })),
    ],
  ]);
}

const ORDERS_DETAIL = {
  path: ["ORDERS"],
  columns: [
    { name: "ID", type: "INTEGER", nullable: false, isPrimary: true },
    {
      name: "CUSTOMER_ID",
      type: "INTEGER",
      nullable: true,
      isPrimary: false,
      defaultValue: "0",
      defaultExpression: "0",
    },
  ],
  indexes: [
    { name: "RDB$PRIMARY1", columns: ["ID"], unique: true },
    { name: "BY_LOWER", columns: [], unique: false },
  ],
  foreignKeys: [{ columnName: "CUSTOMER_ID", referencedTable: "CUSTOMERS", referencedColumn: "ID" }],
};

describe("a relation's detail", () => {
  test("one relation's columns, indexes and foreign keys are read in four statements bound to its name", async () => {
    const statements = detailStatements("table", "one");
    const { read, reads } = reader(detailAnswers(statements, ["ORDERS"]));
    expect(await describeObject(read, ["ORDERS"], "table")).toEqual(ORDERS_DETAIL);
    expect(reads.map(({ params }) => params)).toEqual([["ORDERS"], ["ORDERS"], ["ORDERS"], ["ORDERS"]]);
  });

  test("a relation the catalog does not hold is raised, naming it, after the target read alone", async () => {
    const statements = detailStatements("view", "one");
    const { read, reads } = reader(new Map([[statements.target, []]]));
    const error = await rejected(describeObject(read, ["GONE"], "view"));
    expect(error).toEqual(new QueryError('Firebird holds no view named "GONE".'));
    expect(reads).toHaveLength(1);
  });

  test("a kind with no columns answers an empty detail and reads nothing", async () => {
    const { read, reads } = reader(new Map());
    expect(await describeObject(read, ["ORDERS", "ORDERS_BI"], "trigger")).toEqual({
      path: ["ORDERS", "ORDERS_BI"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    expect(reads).toEqual([]);
  });

  test("a path no shape of its kind admits is refused before any read", async () => {
    const { read, reads } = reader(new Map());
    expect(await rejected(describeObject(read, ["APP", "ORDERS"], "table"))).toEqual(
      new QueryError('A Firebird "table" path is [name], received ["APP","ORDERS"]'),
    );
    expect(await rejected(describeObject(read, ["A", "B", "C"], "trigger"))).toEqual(
      new QueryError('A Firebird "trigger" path is [table, name] or [name], received ["A","B","C"]'),
    );
    expect(reads).toEqual([]);
  });

  test("every relation of a kind is read in four statements, and a bound reads one more to say it cut the read", async () => {
    const statements = detailStatements("table", "bounded");
    const { read, reads } = reader(detailAnswers(statements, ["ORDERS", "PAYMENTS"]));
    const batch = await describeObjects(read, [], "table", 1);
    expect(batch).toEqual({
      details: [ORDERS_DETAIL],
      truncated: { limit: 1, reason: "the bulk column read was bounded at 1 object by its caller" },
    });
    expect(reads.map(({ params }) => params)).toEqual([[2], [2], [2], [2]]);
  });

  test("an unbounded read binds nothing and answers every relation, ordered by path", async () => {
    const statements = detailStatements("table", "all");
    const { read } = reader(detailAnswers(statements, ["PAYMENTS", "ORDERS"]));
    const batch = await describeObjects(read, [], "table", undefined);
    expect(batch.details.map((detail) => detail.path)).toEqual([["ORDERS"], ["PAYMENTS"]]);
    expect(batch.truncated).toBeUndefined();
  });

  test("a bound that is not a positive whole number is refused, and a kind with no columns reads nothing", async () => {
    const { read, reads } = reader(new Map());
    expect(await rejected(describeObjects(read, [], "table", 0))).toEqual(
      new QueryError("A Firebird bulk column read limit must be a positive whole number, received 0"),
    );
    expect(await describeObjects(read, [], "sequence", 5)).toEqual({ details: [] });
    expect(reads).toEqual([]);
  });
});

describe("a definition", () => {
  const SOURCE_BYTES = SOURCE_CHARACTER_LIMIT * 4;

  test("a view's definition is its stored query, partial since it is no CREATE statement", async () => {
    const { read, reads } = reader(
      new Map([[sourceStatement("view"), [{ TEXT_LENGTH: 18, TEXT: "SELECT 1 FROM T" }]]]),
    );
    expect(await readObjectSource(read, ["V"], "view")).toEqual({
      path: ["V"],
      kind: "view",
      parts: [
        {
          id: "definition",
          label: "Definition",
          text: "SELECT 1 FROM T",
          language: "sql",
          form: "partial",
          origin: "stored",
        },
      ],
    });
    expect(reads).toEqual([{ statement: sourceStatement("view"), params: ["V"], byteLimit: SOURCE_BYTES }]);
  });

  test("a definition longer than the read's bound says where it was cut", async () => {
    const length = SOURCE_CHARACTER_LIMIT + 5;
    const { read } = reader(new Map([[sourceStatement("procedure"), [{ TEXT_LENGTH: length, TEXT: "AS BEGIN" }]]]));
    const document = await readObjectSource(read, ["P"], "procedure");
    expect(document.parts[0]).toMatchObject({
      text: "AS BEGIN",
      form: "partial",
      truncated: {
        limit: SOURCE_CHARACTER_LIMIT,
        reason: `Firebird stores this definition as a text of ${length} characters, and this provider reads at most the first ${SOURCE_CHARACTER_LIMIT}, so only those are shown.`,
      },
    });
  });

  test("a routine with no stored text says why: an external engine's, a legacy UDF, or none kept", async () => {
    const { read } = reader(
      new Map([
        [sourceStatement("procedure"), [{ TEXT_LENGTH: null, TEXT: null, ENGINE_NAME: padded("UDR") }]],
        [sourceStatement("function"), [{ TEXT_LENGTH: null, TEXT: null, ENGINE_NAME: null, LEGACY_FLAG: 1 }]],
      ]),
    );
    expect((await readObjectSource(read, ["P"], "procedure")).parts).toEqual([
      {
        id: "definition",
        label: "Definition",
        unavailable: "This procedure is external: the engine UDR runs its body, which is code outside the database.",
      },
    ]);
    expect((await readObjectSource(read, ["F"], "function")).parts).toEqual([
      {
        id: "definition",
        label: "Definition",
        unavailable:
          "This function is a legacy external function (UDF) declared from a library: its body is code outside the database.",
      },
    ]);
    const kept = reader(
      new Map([[sourceStatement("function"), [{ TEXT_LENGTH: null, TEXT: null, ENGINE_NAME: null, LEGACY_FLAG: 0 }]]]),
    );
    expect((await readObjectSource(kept.read, ["F"], "function")).parts).toEqual([
      {
        id: "definition",
        label: "Definition",
        unavailable: "Firebird holds no source text for this function: the database keeps only its compiled form.",
      },
    ]);
  });

  test("a trigger is read by its name, and a path naming another relation than its own is raised", async () => {
    const { read, reads } = reader(
      new Map([[sourceStatement("trigger"), [{ TEXT_LENGTH: 12, TEXT: "AS BEGIN END", PARENT: padded("ORDERS") }]]]),
    );
    expect((await readObjectSource(read, ["ORDERS", "ORDERS_BI"], "trigger")).parts[0]).toMatchObject({
      text: "AS BEGIN END",
    });
    expect(reads.at(-1)?.params).toEqual(["ORDERS_BI"]);
    expect(await rejected(readObjectSource(read, ["PAYMENTS", "ORDERS_BI"], "trigger"))).toEqual(
      new QueryError('Firebird holds no trigger named "ORDERS_BI" on PAYMENTS.'),
    );
    expect(await rejected(readObjectSource(read, ["ORDERS_BI"], "trigger"))).toEqual(
      new QueryError('Firebird holds no trigger named "ORDERS_BI" that fires on no relation.'),
    );
  });

  test("an object the catalog does not hold is raised, naming it", async () => {
    const { read } = reader(new Map([[sourceStatement("view"), []]]));
    expect(await rejected(readObjectSource(read, ["GONE"], "view"))).toEqual(
      new QueryError('Firebird holds no view named "GONE".'),
    );
  });

  test("a kind with no stored source is refused", async () => {
    const { read } = reader(new Map());
    expect(await rejected(readObjectSource(read, ["T"], "table"))).toEqual(
      new QueryError('Firebird declares no readable source for the kind "table".'),
    );
  });
});
