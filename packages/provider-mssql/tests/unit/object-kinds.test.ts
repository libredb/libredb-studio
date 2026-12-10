/**
 * The object model derivations the session's tree reads call, over a model shaped as SQL Server states its own:
 * database then schema, kinds with and without source. The sentences are those of Studio's kernel
 * (src/lib/db/object-kinds.ts at 99045ca7a), which the legacy provider's suite asserted.
 */
import { describe, expect, test } from "bun:test";
import {
  assertContainerPathShape,
  callerBoundTruncationReason,
  containerDepth,
  declaredKinds,
  findKind,
  type ObjectModelView,
  requireSourceKind,
} from "../../src/object-kinds";

const SQL_SERVER = { label: "A SQL Server", shapeNames: "label" } as const;
const MODEL: ObjectModelView = {
  containerLevels: [
    { id: "catalog", label: "Database", labelPlural: "Databases" },
    { id: "schema", label: "Schema", labelPlural: "Schemas" },
  ],
  containerPathShapes: "exact",
  objectKinds: [
    { id: "table", hasSource: false, sourceLanguage: null },
    { id: "view", hasSource: true, sourceLanguage: "sql" },
    { id: "broken", hasSource: true, sourceLanguage: null },
  ],
};

describe("the model's depth and kinds", () => {
  test("two levels are depth two, one is one, none is nought", () => {
    expect(containerDepth(MODEL)).toBe(2);
    expect(containerDepth({ containerLevels: [MODEL.containerLevels?.[0] ?? never()] })).toBe(1);
    expect(containerDepth({})).toBe(0);
  });

  test("kinds are found by id in declaration order", () => {
    expect(declaredKinds(MODEL).map((kind) => kind.id)).toEqual(["table", "view", "broken"]);
    expect(findKind(MODEL, "view")?.sourceLanguage).toBe("sql");
    expect(findKind(MODEL, "nope")).toBeUndefined();
    expect(declaredKinds({})).toEqual([]);
  });
});

describe("assertContainerPathShape", () => {
  test("admits exactly the declared levels, and refuses any other length naming the shape", () => {
    expect(() => assertContainerPathShape(MODEL, ["shop", "dbo"], SQL_SERVER)).not.toThrow();
    expect(() => assertContainerPathShape(MODEL, ["shop"], SQL_SERVER)).toThrow(
      'A SQL Server container path is [database, schema], received ["shop"]',
    );
  });

  test("prefixes admit every leading slice, spelled by role where asked", () => {
    const prefixes: ObjectModelView = { ...MODEL, containerPathShapes: "prefixes" };
    expect(() => assertContainerPathShape(prefixes, ["shop"], SQL_SERVER)).not.toThrow();
    expect(() => assertContainerPathShape(prefixes, [], { ...SQL_SERVER, shapeNames: "id" })).toThrow(
      "A SQL Server container path is [catalog] or [catalog, schema], received []",
    );
  });

  test("a model with no level accepts the empty path under exact and nothing under prefixes", () => {
    expect(() => assertContainerPathShape({}, ["x"], SQL_SERVER)).toThrow("container path is empty, received");
    expect(() => assertContainerPathShape({ containerPathShapes: "prefixes" }, [], SQL_SERVER)).toThrow(
      "container path is nothing: this declaration carries no container level",
    );
  });
});

describe("requireSourceKind and the batch bound sentence", () => {
  test("three facts, three sentences, and a source kind with its language", () => {
    const engine = { displayName: "SQL Server" };
    expect(requireSourceKind(MODEL, "view", engine).sourceLanguage).toBe("sql");
    expect(() => requireSourceKind(MODEL, "nope", engine)).toThrow('SQL Server declares no object kind "nope"');
    expect(() => requireSourceKind(MODEL, "table", engine)).toThrow(
      'SQL Server publishes no definition text for the kind "table"',
    );
    expect(() => requireSourceKind(MODEL, "broken", engine)).toThrow(
      'SQL Server declares readable source for the kind "broken" and no sourceLanguage to render it with',
    );
  });

  test("a caller's bound names its count, singular for one", () => {
    expect(callerBoundTruncationReason(1)).toBe("the bulk column read was bounded at 1 object by its caller");
    expect(callerBoundTruncationReason(50)).toBe("the bulk column read was bounded at 50 objects by its caller");
  });
});

function never(): never {
  throw new Error("the fixture model states its levels");
}
