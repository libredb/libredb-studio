import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallRefusal,
  callRefusalSentence,
  checkMetadataOnlyColumns,
  checkMetadataOnlyRows,
  declareMetadataOnly,
  MetadataProjectionError,
  type MetadataProjection,
  projectMetadata,
} from "@libredb/provider-sdk/calls";
import type { MetadataOnlyOperation } from "@libredb/provider-sdk/manifest";

interface Shard {
  readonly name?: unknown;
  readonly objectCount?: unknown;
  readonly loaded?: unknown;
}

const SHARDS: MetadataProjection<Shard> = Object.freeze([
  { column: "shard", kind: "name", read: (shard: Shard) => shard.name },
  { column: "objects", kind: "count", read: (shard: Shard) => shard.objectCount },
  { column: "loaded", kind: "flag", read: (shard: Shard) => shard.loaded, optional: true },
]);

describe("projectMetadata", () => {
  test("keeps exactly the declared columns, in order, whatever else a source holds", () => {
    const projected = projectMetadata(SHARDS, [
      { name: "s1", objectCount: 3, loaded: true, secret: "stored-value" } as Shard,
      { name: "s2", objectCount: 0 },
    ]);
    expect(projected).toEqual({
      fields: ["shard", "objects", "loaded"],
      rows: [
        { shard: "s1", objects: 3, loaded: true },
        { shard: "s2", objects: 0, loaded: null },
      ],
    });
    expect(JSON.stringify(projected)).not.toContain("stored-value");
  });

  test("column names come from the declaration, never from a source's keys", () => {
    const projected = projectMetadata(SHARDS, [{ name: "s1", objectCount: 1, "stored-key": 1 } as Shard]);
    expect(projected.fields).toEqual(["shard", "objects", "loaded"]);
    expect(Object.keys(projected.rows[0])).toEqual(["shard", "objects", "loaded"]);
  });

  test("an empty source list answers the columns and no row", () => {
    expect(projectMetadata(SHARDS, [])).toEqual({ fields: ["shard", "objects", "loaded"], rows: [] });
  });

  const refusals: readonly [string, Shard, string][] = [
    ["a name that is an object", { name: { nested: "stored-value" }, objectCount: 1 }, "shard"],
    ["a name that is a list", { name: ["stored-value"], objectCount: 1 }, "shard"],
    ["a name that is a number", { name: 7, objectCount: 1 }, "shard"],
    ["an empty name", { name: "", objectCount: 1 }, "shard"],
    ["a name with a line break", { name: "a\nstored-value", objectCount: 1 }, "shard"],
    ["a name with a control character", { name: "a\u0000b", objectCount: 1 }, "shard"],
    ["a name with a unit separator", { name: "a\u001fb", objectCount: 1 }, "shard"],
    ["a name with DEL", { name: "a\u007fb", objectCount: 1 }, "shard"],
    ["a name with a C1 next line", { name: "a\u0085b", objectCount: 1 }, "shard"],
    ["a name with the last C1 control", { name: "a\u009fb", objectCount: 1 }, "shard"],
    ["a name with a line separator", { name: "a\u2028stored-value", objectCount: 1 }, "shard"],
    ["a name with a paragraph separator", { name: "a\u2029stored-value", objectCount: 1 }, "shard"],
    ["a name past 512 characters", { name: "n".repeat(513), objectCount: 1 }, "shard"],
    ["a count that is text", { name: "s", objectCount: "stored-value" }, "objects"],
    ["a negative count", { name: "s", objectCount: -1 }, "objects"],
    ["a fractional count", { name: "s", objectCount: 1.5 }, "objects"],
    ["a count past the safe integers", { name: "s", objectCount: 2 ** 53 }, "objects"],
    ["a flag that is text", { name: "s", objectCount: 1, loaded: "true" }, "loaded"],
    ["a required column absent", { objectCount: 1 }, "shard"],
    ["a required column null", { name: null, objectCount: 1 }, "shard"],
  ];
  for (const [what, source, column] of refusals) {
    test(`refuses the whole answer for ${what}, naming the column and never the value`, () => {
      let thrown: unknown;
      try {
        projectMetadata(SHARDS, [{ name: "ok", objectCount: 1 }, source]);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(MetadataProjectionError);
      const message = (thrown as Error).message;
      expect(message).toContain(`"${column}"`);
      expect(message).not.toContain("stored-value");
      expect((thrown as MetadataProjectionError).column).toBe(column);
    });
  }

  test("the printable neighbours of every refused range are kept", () => {
    const name = "a b~\u00a0\u2027\u202a";
    expect(projectMetadata(SHARDS, [{ name, objectCount: 1 }]).rows).toEqual([
      { shard: name, objects: 1, loaded: null },
    ]);
  });

  test("a name at exactly 512 printable characters is kept", () => {
    const name = "n".repeat(512);
    expect(projectMetadata(SHARDS, [{ name, objectCount: 1 }]).rows[0].shard).toBe(name);
  });

  test("a non-ASCII name is kept: names are not limited to ASCII", () => {
    expect(projectMetadata(SHARDS, [{ name: "Größe", objectCount: 1 }]).rows[0].shard).toBe("Größe");
  });

  test("refuses a projection that declares one column twice", () => {
    const twice: MetadataProjection<Shard> = [
      { column: "shard", kind: "name", read: (shard) => shard.name },
      { column: "shard", kind: "count", read: (shard) => shard.objectCount },
    ];
    expect(() => projectMetadata(twice, [])).toThrow('declares the column "shard" twice');
  });
});

describe("declareMetadataOnly", () => {
  test("states each operation's columns and kinds, field by field, without the readers", () => {
    const declared = declareMetadataOnly({ shards: SHARDS });
    expect(declared).toEqual({
      shards: [
        { column: "shard", kind: "name" },
        { column: "objects", kind: "count" },
        { column: "loaded", kind: "flag" },
      ],
    });
    expect(Object.isFrozen(declared)).toBe(true);
    expect(Object.isFrozen(declared.shards)).toBe(true);
  });
});

/** Three stated operations, the first two with one column list, as a declaration's `safeguards.metadataOnly` states them. */
const OPERATIONS: readonly MetadataOnlyOperation[] = Object.freeze([
  Object.freeze({
    operation: "things",
    columns: Object.freeze([
      Object.freeze({ column: "label", kind: "name" as const }),
      Object.freeze({ column: "total", kind: "count" as const }),
      Object.freeze({ column: "live", kind: "flag" as const }),
    ]),
  }),
  Object.freeze({
    operation: "sameThings",
    columns: Object.freeze([
      Object.freeze({ column: "label", kind: "name" as const }),
      Object.freeze({ column: "total", kind: "count" as const }),
      Object.freeze({ column: "live", kind: "flag" as const }),
    ]),
  }),
  Object.freeze({
    operation: "sizes",
    columns: Object.freeze([Object.freeze({ column: "size", kind: "count" as const })]),
  }),
]);

const THINGS = OPERATIONS[0] as MetadataOnlyOperation;

/** A result list whose first result has columns named `names`, and a second result. */
function resultsNamed(names: readonly string[]): readonly unknown[] {
  return [{ columns: names.map((name) => ({ name, type: "text" })) }, { columns: [] }];
}

const unreadable = (pointer: string, name?: string): CallRefusal =>
  name === undefined
    ? { rule: "metadata-only-answer-unreadable", pointer }
    : { rule: "metadata-only-answer-unreadable", pointer, name };

describe("the metadata-only answer check (clause M-62)", () => {
  test("an answer whose columns are one stated operation's columns in order is held to that operation, the first stated where two share them", () => {
    const things = checkMetadataOnlyColumns(OPERATIONS, resultsNamed(["label", "total", "live"]));
    const sizes = checkMetadataOnlyColumns(OPERATIONS, resultsNamed(["size"]));

    expect(things).toEqual({ kind: "read", answer: THINGS });
    expect(things.kind === "read" && things.answer).toBe(THINGS);
    expect(sizes.kind === "read" && sizes.answer).toBe(OPERATIONS[2] as MetadataOnlyOperation);
  });

  test("an answer with a column out of order, an extra or a missing column, or no first result is refused at its columns as metadata-only-answer-unreadable, naming no column the answer wrote", () => {
    const planted = randomUUID();
    const cases: readonly (readonly [readonly unknown[], CallRefusal])[] = [
      [resultsNamed(["total", "label", "live"]), unreadable("/results/0/columns")],
      [resultsNamed(["label", "total", "live", planted]), unreadable("/results/0/columns")],
      [resultsNamed(["label", "total"]), unreadable("/results/0/columns")],
      [resultsNamed(["label", "total", planted]), unreadable("/results/0/columns")],
      [resultsNamed([]), unreadable("/results/0/columns")],
      [[], unreadable("/results")],
    ];
    for (const [results, refusal] of cases) {
      const check = checkMetadataOnlyColumns(OPERATIONS, results);

      expect(check).toEqual({ kind: "refused", refusals: [refusal] });
      expect(JSON.stringify(check)).not.toContain(planted);
      expect(callRefusalSentence(refusal)).not.toContain(planted);
    }
  });

  test("a cell that is neither null nor of its column's kind, an accessor or a hole is refused at its pointer naming the declared column, the getter never called and no value in the refusal or its sentence", () => {
    const planted = randomUUID();
    let getterCalls = 0;
    const accessorRow: unknown[] = ["a", 1, true];
    Object.defineProperty(accessorRow, 1, {
      get: () => {
        getterCalls += 1;
        return 1;
      },
      enumerable: true,
    });
    const holeRow: unknown[] = ["a", 1, true];
    delete holeRow[2];
    const revoked = Proxy.revocable(["a", 1, true], {});
    revoked.revoke();
    const cases: readonly (readonly [readonly unknown[], CallRefusal])[] = [
      [["a", planted, true], unreadable("/rows/1/1", "total")],
      [["a", 1, planted], unreadable("/rows/1/2", "live")],
      [[`${planted}${"n".repeat(513)}`, 1, true], unreadable("/rows/1/0", "label")],
      [[`${planted}\u0007`, 1, true], unreadable("/rows/1/0", "label")],
      [["", 1, true], unreadable("/rows/1/0", "label")],
      [["a", -1, true], unreadable("/rows/1/1", "total")],
      [["a", 2 ** 53, true], unreadable("/rows/1/1", "total")],
      [["a", 1.5, true], unreadable("/rows/1/1", "total")],
      [["a", 1, undefined], unreadable("/rows/1/2", "live")],
      [[[planted], 1, true], unreadable("/rows/1/0", "label")],
      [[{ value: planted }, 1, true], unreadable("/rows/1/0", "label")],
      [accessorRow, unreadable("/rows/1/1", "total")],
      [holeRow, unreadable("/rows/1/2", "live")],
      [revoked.proxy, unreadable("/rows/1/0", "label")],
    ];
    for (const [row, refusal] of cases) {
      const check = checkMetadataOnlyRows(THINGS, [["first", 0, false], row, ["last", 2, true]]);

      expect(check).toEqual({ kind: "refused", refusals: [refusal] });
      expect(JSON.stringify(check)).not.toContain(planted);
      expect(callRefusalSentence(refusal)).not.toContain(planted);
    }
    expect(getterCalls).toBe(0);
  });

  test("a page whose every cell fits is answered as fresh frozen rows, null admitted in every kind", () => {
    const rows: readonly (readonly unknown[])[] = [
      ["first", 0, false],
      [null, null, null],
      ["Größe", Number.MAX_SAFE_INTEGER, true],
    ];
    const check = checkMetadataOnlyRows(THINGS, rows);
    if (check.kind !== "read") throw new Error(`the page was refused: ${JSON.stringify(check.refusals)}`);

    expect(check.answer as readonly (readonly unknown[])[]).toEqual(rows);
    expect(Object.isFrozen(check.answer)).toBe(true);
    check.answer.forEach((row, index) => {
      expect(row).not.toBe(rows[index]);
      expect(Object.isFrozen(row)).toBe(true);
    });
    expect(checkMetadataOnlyRows(THINGS, [])).toEqual({ kind: "read", answer: [] });
  });
});
