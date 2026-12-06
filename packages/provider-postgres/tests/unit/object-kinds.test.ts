/**
 * The object model derivations the session's tree and edit reads call, over a model shaped as PostgreSQL states its
 * own: one schema level with exact paths, kinds with and without source, an editable routine and a kind attached to a
 * table. The sentences are those of Studio's kernel (src/lib/db/object-kinds.ts at 704cd08d5), which the legacy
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
  kindAcceptsSourceEdits,
  type ObjectModelView,
  requireEditableKind,
  requireSourceKind,
} from "../../src/object-kinds";

const POSTGRES = { label: "A PostgreSQL", shapeNames: "id" } as const;
const PATHS = { label: "A PostgreSQL" } as const;
const ENGINE = { displayName: "PostgreSQL" } as const;
const SCHEMA = { id: "schema", label: "Schema", labelPlural: "Schemas" } as const;
const MODEL: ObjectModelView = {
  containerLevels: [SCHEMA],
  containerPathShapes: "exact",
  objectKinds: [
    { id: "table", hasSource: false, sourceLanguage: null },
    { id: "view", hasSource: true, sourceLanguage: "pgsql" },
    { id: "function", hasSource: true, sourceLanguage: "pgsql", acceptsSourceEdits: true },
    { id: "trigger", hasSource: true, sourceLanguage: "pgsql", attachedTo: "table" },
    { id: "broken", hasSource: true, sourceLanguage: null, acceptsSourceEdits: true },
  ],
};

describe("the model's depth and kinds", () => {
  test("one level is depth one, two are two, none is nought", () => {
    expect(containerDepth(MODEL)).toBe(1);
    expect(containerDepth({ containerLevels: [{ ...SCHEMA, id: "catalog" }, SCHEMA] })).toBe(2);
    expect(containerDepth({})).toBe(0);
  });

  test("kinds are found by id in declaration order, and only a kind that says so accepts an edit", () => {
    expect(declaredKinds(MODEL).map((kind) => kind.id)).toEqual(["table", "view", "function", "trigger", "broken"]);
    expect(findKind(MODEL, "view")?.sourceLanguage).toBe("pgsql");
    expect(findKind(MODEL, "nope")).toBeUndefined();
    expect(declaredKinds({})).toEqual([]);
    expect(kindAcceptsSourceEdits(MODEL, "function")).toBe(true);
    expect(kindAcceptsSourceEdits(MODEL, "view")).toBe(false);
    expect(kindAcceptsSourceEdits(MODEL, "nope")).toBe(false);
  });
});

describe("assertContainerPathShape", () => {
  test("admits exactly the declared level, and refuses any other length naming the shape by role", () => {
    expect(() => assertContainerPathShape(MODEL, ["public"], POSTGRES)).not.toThrow();
    expect(() => assertContainerPathShape(MODEL, ["shop", "public"], POSTGRES)).toThrow(
      'A PostgreSQL container path is [schema], received ["shop","public"]',
    );
  });

  test("a model with no level accepts the empty path under exact and nothing under prefixes", () => {
    expect(() => assertContainerPathShape({}, ["x"], POSTGRES)).toThrow("container path is empty, received");
    expect(() => assertContainerPathShape({ containerPathShapes: "prefixes" }, [], POSTGRES)).toThrow(
      "container path is nothing: this declaration carries no container level",
    );
  });
});

describe("assertObjectPathShape", () => {
  test("a kind is addressed by its level and its name, and an attached kind by the object it hangs off too", () => {
    const view = findKind(MODEL, "view") ?? never();
    const trigger = findKind(MODEL, "trigger") ?? never();
    expect(() => assertObjectPathShape(MODEL, view, "view", ["public", "v"], PATHS)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["public", "orders", "t"], PATHS)).not.toThrow();
    expect(() => assertObjectPathShape(MODEL, view, "view", ["v"], PATHS)).toThrow(
      'A PostgreSQL "view" path is [schema, name], received ["v"]',
    );
    // The attached segment is required on PostgreSQL: the bare shape is refused.
    expect(() => assertObjectPathShape(MODEL, trigger, "trigger", ["public", "t"], PATHS)).toThrow(
      'A PostgreSQL "trigger" path is [schema, table, name], received ["public","t"]',
    );
  });
});

describe("requireSourceKind, requireEditableKind and the batch bound sentence", () => {
  test("a source read: three facts, three sentences, and a source kind with its language", () => {
    expect(requireSourceKind(MODEL, "view", ENGINE).sourceLanguage).toBe("pgsql");
    expect(() => requireSourceKind(MODEL, "nope", ENGINE)).toThrow('PostgreSQL declares no object kind "nope"');
    expect(() => requireSourceKind(MODEL, "table", ENGINE)).toThrow(
      'PostgreSQL publishes no definition text for the kind "table"',
    );
    expect(() => requireSourceKind(MODEL, "broken", ENGINE)).toThrow(
      'PostgreSQL declares readable source for the kind "broken" and no sourceLanguage to render it with',
    );
  });

  test("an edit: three facts, three sentences, each the query kind, and an editable kind with its language", () => {
    expect(requireEditableKind(MODEL, "function", ENGINE).sourceLanguage).toBe("pgsql");
    expect(() => requireEditableKind(MODEL, "nope", ENGINE)).toThrow('PostgreSQL declares no object kind "nope"');
    expect(() => requireEditableKind(MODEL, "view", ENGINE)).toThrow(
      'PostgreSQL does not apply an edited definition for the kind "view"',
    );
    try {
      requireEditableKind(MODEL, "broken", ENGINE);
      throw new Error("requireEditableKind admitted it");
    } catch (error) {
      expect((error as { kind?: string }).kind).toBe("query");
      expect((error as Error).message).toBe(
        'PostgreSQL declares an editable kind "broken" and no sourceLanguage to render it with',
      );
    }
  });

  test("a caller's bound names its count, singular for one", () => {
    expect(callerBoundTruncationReason(1)).toBe("the bulk column read was bounded at 1 object by its caller");
    expect(callerBoundTruncationReason(50)).toBe("the bulk column read was bounded at 50 objects by its caller");
  });
});

function never(): never {
  throw new Error("the fixture model declares the kind");
}
