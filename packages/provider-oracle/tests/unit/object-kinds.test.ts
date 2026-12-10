/**
 * The object model derivations the session's tree reads call, over a model shaped as Oracle states its own: one schema
 * level, kinds with and without source, and a trigger attached to its table. The sentences are those of Studio's kernel
 * (src/lib/db/object-kinds.ts at 06446c4c0), which the legacy provider's suite asserted.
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
} from "../../src/object-kinds";

const ORACLE_CONTAINERS = { label: "An Oracle", shapeNames: "label" } as const;
const ORACLE_OBJECTS = { label: "An Oracle", attachedSegment: "optional" } as const;
const MODEL: ObjectModelView = {
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  containerPathShapes: "exact",
  objectKinds: [
    { id: "table", hasSource: false, sourceLanguage: null, attachedTo: null },
    { id: "view", hasSource: true, sourceLanguage: "sql" },
    { id: "trigger", hasSource: true, sourceLanguage: "plsql", attachedTo: "table" },
  ],
};

describe("the model's depth and kinds", () => {
  test("one level is depth one, two are two, none is nought", () => {
    expect(containerDepth(MODEL)).toBe(1);
    const level = MODEL.containerLevels?.[0] ?? never();
    expect(containerDepth({ containerLevels: [{ ...level, id: "catalog" }, level] })).toBe(2);
    expect(containerDepth({})).toBe(0);
  });

  test("kinds are found by id in declaration order", () => {
    expect(declaredKinds(MODEL).map((kind) => kind.id)).toEqual(["table", "view", "trigger"]);
    expect(findKind(MODEL, "view")?.sourceLanguage).toBe("sql");
    expect(findKind(MODEL, "nope")).toBeUndefined();
    expect(declaredKinds({})).toEqual([]);
  });
});

describe("assertContainerPathShape", () => {
  test("admits exactly the schema, and refuses any other length naming the shape", () => {
    expect(() => assertContainerPathShape(MODEL, ["HR"], ORACLE_CONTAINERS)).not.toThrow();
    expect(() => assertContainerPathShape(MODEL, [], ORACLE_CONTAINERS)).toThrow(
      "An Oracle container path is [schema], received []",
    );
    expect(() => assertContainerPathShape(MODEL, ["HR", "EMP"], ORACLE_CONTAINERS)).toThrow(
      'An Oracle container path is [schema], received ["HR","EMP"]',
    );
  });

  test("a model with no level accepts the empty path under exact and nothing under prefixes, as the query kind", () => {
    expect(() => assertContainerPathShape({}, ["x"], ORACLE_CONTAINERS)).toThrow("container path is empty, received");
    try {
      assertContainerPathShape({ containerPathShapes: "prefixes" }, [], ORACLE_CONTAINERS);
      throw new Error("assertContainerPathShape admitted it");
    } catch (error) {
      expect((error as Error).message).toContain("nothing: this declaration carries no container level");
      expect((error as { kind?: string }).kind).toBe("query");
    }
  });
});

describe("assertObjectPathShape", () => {
  test("a kind with no attachment takes the schema and its name", () => {
    const view = findKind(MODEL, "view") ?? never();
    expect(() => assertObjectPathShape(MODEL, view, "view", ["HR", "V"], ORACLE_OBJECTS)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, view, "view", ["V"], ORACLE_OBJECTS)).toThrow(
      'An Oracle "view" path is [schema, name], received ["V"]',
    );
  });

  test("an attached kind takes its table's segment or the bare shape, and names both when refused", () => {
    const trigger = findKind(MODEL, "trigger") ?? never();
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["HR", "EMP", "T1"], ORACLE_OBJECTS)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["HR", "T1"], ORACLE_OBJECTS)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["T1"], ORACLE_OBJECTS)).toThrow(
      'An Oracle "trigger" path is [schema, table, name] or [schema, name], received ["T1"]',
    );
  });

  test("an engine that requires the attached segment refuses the bare shape", () => {
    const trigger = findKind(MODEL, "trigger") ?? never();
    expect(() =>
      assertObjectPathShape(MODEL, trigger, "trigger", ["HR", "T1"], {
        ...ORACLE_OBJECTS,
        attachedSegment: "required",
      }),
    ).toThrow('An Oracle "trigger" path is [schema, table, name], received ["HR","T1"]');
  });
});

describe("the batch bound sentence", () => {
  test("a caller's bound names its count, singular for one", () => {
    expect(callerBoundTruncationReason(1)).toBe("the bulk column read was bounded at 1 object by its caller");
    expect(callerBoundTruncationReason(50)).toBe("the bulk column read was bounded at 50 objects by its caller");
  });
});

function never(): never {
  throw new Error("the fixture model states its levels and kinds");
}
