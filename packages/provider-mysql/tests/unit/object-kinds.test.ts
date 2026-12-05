/**
 * The object model derivations the session's tree reads call, over a model shaped as MySQL states its own: one
 * container level, the schema MySQL calls a database, and kinds with and without source, the trigger attached to its
 * table. The sentences are those of Studio's kernel (src/lib/db/object-kinds.ts at a3e79b594), which the legacy
 * provider's suite asserted.
 */
import { describe, expect, test } from "bun:test";
import {
  assertContainerPathShape,
  assertObjectPathShape,
  callerBoundTruncationReason,
  containerDepth,
  declaredKinds,
  findKind,
  type ObjectModelView,
  requireSourceKind,
} from "../../src/object-kinds";

const MYSQL_CONTAINER = { label: "A MySQL", shapeNames: "label" } as const;
const MODEL: ObjectModelView = {
  containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
  containerPathShapes: "exact",
  objectKinds: [
    { id: "table", hasSource: false, sourceLanguage: null },
    { id: "view", hasSource: true, sourceLanguage: "sql" },
    { id: "trigger", hasSource: true, sourceLanguage: "sql", attachedTo: "table" },
    { id: "broken", hasSource: true, sourceLanguage: null },
  ],
};

describe("the model's depth and kinds", () => {
  test("two levels are depth two, one is one, none is nought", () => {
    expect(containerDepth(MODEL)).toBe(1);
    expect(
      containerDepth({
        containerLevels: [
          { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
          { id: "schema", label: "Schema", labelPlural: "Schemas" },
        ],
      }),
    ).toBe(2);
    expect(containerDepth({})).toBe(0);
  });

  test("kinds are found by id in declaration order", () => {
    expect(declaredKinds(MODEL).map((kind) => kind.id)).toEqual(["table", "view", "trigger", "broken"]);
    expect(findKind(MODEL, "view")?.sourceLanguage).toBe("sql");
    expect(findKind(MODEL, "nope")).toBeUndefined();
    expect(declaredKinds({})).toEqual([]);
  });
});

describe("assertContainerPathShape", () => {
  test("admits exactly the declared level, and refuses any other length naming the shape", () => {
    expect(() => assertContainerPathShape(MODEL, ["shop"], MYSQL_CONTAINER)).not.toThrow();
    expect(() => assertContainerPathShape(MODEL, [], MYSQL_CONTAINER)).toThrow(
      "A MySQL container path is [database], received []",
    );
    expect(() => assertContainerPathShape(MODEL, ["shop", "x"], { ...MYSQL_CONTAINER, shapeNames: "id" })).toThrow(
      'A MySQL container path is [schema], received ["shop","x"]',
    );
  });

  test("a model with no level accepts the empty path under exact and nothing under prefixes", () => {
    expect(() => assertContainerPathShape({}, ["x"], MYSQL_CONTAINER)).toThrow("container path is empty, received");
    expect(() => assertContainerPathShape({ containerPathShapes: "prefixes" }, [], MYSQL_CONTAINER)).toThrow(
      "container path is nothing: this declaration carries no container level",
    );
  });
});

describe("assertObjectPathShape", () => {
  const view = findKind(MODEL, "view") ?? never();
  const trigger = findKind(MODEL, "trigger") ?? never();

  test("a kind with no attachment admits its levels and its name alone", () => {
    expect(() =>
      assertObjectPathShape(MODEL, view, "view", ["shop", "v"], { label: "A MySQL", attachedSegment: "optional" }),
    ).not.toThrow();
    expect(() =>
      assertObjectPathShape(MODEL, view, "view", ["shop", "t", "v"], { label: "A MySQL", attachedSegment: "optional" }),
    ).toThrow('A MySQL "view" path is [database, name], received ["shop","t","v"]');
  });

  test("an optional attached segment admits both addresses and names both shapes", () => {
    const engine = { label: "A MySQL", attachedSegment: "optional" } as const;
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["shop", "orders", "t"], engine)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["shop", "t"], engine)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["t"], engine)).toThrow(
      'A MySQL "trigger" path is [database, table, name] or [database, name], received ["t"]',
    );
  });

  test("a required attached segment admits only the attached address", () => {
    const engine = { label: "A MySQL", attachedSegment: "required" } as const;
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["shop", "t"], engine)).toThrow(
      'A MySQL "trigger" path is [database, table, name], received ["shop","t"]',
    );
  });
});

describe("requireSourceKind and the batch bound sentence", () => {
  test("three facts, three sentences, and a source kind with its language", () => {
    const engine = { displayName: "MySQL" };
    expect(requireSourceKind(MODEL, "view", engine).sourceLanguage).toBe("sql");
    expect(() => requireSourceKind(MODEL, "nope", engine)).toThrow('MySQL declares no object kind "nope"');
    expect(() => requireSourceKind(MODEL, "table", engine)).toThrow(
      'MySQL publishes no definition text for the kind "table"',
    );
    expect(() => requireSourceKind(MODEL, "broken", engine)).toThrow(
      'MySQL declares readable source for the kind "broken" and no sourceLanguage to render it with',
    );
  });

  test("each refusal is the query kind", () => {
    try {
      requireSourceKind(MODEL, "nope", { displayName: "MySQL" });
      throw new Error("requireSourceKind admitted it");
    } catch (error) {
      expect((error as { kind?: string }).kind).toBe("query");
    }
  });

  test("a caller's bound names its count, singular for one", () => {
    expect(callerBoundTruncationReason(1)).toBe("the bulk column read was bounded at 1 object by its caller");
    expect(callerBoundTruncationReason(50)).toBe("the bulk column read was bounded at 50 objects by its caller");
  });
});

function never(): never {
  throw new Error("the fixture model states its kinds");
}
