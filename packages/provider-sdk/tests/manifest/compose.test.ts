/**
 * An engine's declared object model composed once (`composeObjectModel` in packages/provider-sdk/src/manifest/compose.ts,
 * exported from `@libredb/provider-sdk/manifest`): each fact the declaration may leave out, its row actions, whether a
 * bare table name needs a container, each kind's group and the containers its agent walk reads besides the default, is
 * read at its none where the model leaves it out and as stated where it states it (#3247).
 */
import { describe, expect, test } from "bun:test";
import { composeObjectModel, type ObjectModel } from "@libredb/provider-sdk/manifest";

/** A kind `id`, a relation with columns, then `rest`; it leaves its group out. */
function kind(id: string, rest: Partial<ObjectModel["objectKinds"][number]> = {}): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: "Item",
    labelPlural: "Items",
    hasSource: false,
    sourceLanguage: null,
    hasColumns: true,
    acceptsSourceEdits: false,
    childKinds: [],
    attachedTo: null,
    acceptsRowWrites: false,
    enumeratedBy: null,
    countIsListing: false,
    machineNames: null,
    ...rest,
  };
}

/** A model of one schema level and the kind `item` that states none of the facts it may leave out, then `rest`. */
function model(rest: Partial<ObjectModel> = {}): ObjectModel {
  return {
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: [kind("item")],
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: { mode: "session-default", whenNoDefault: null },
    schemaDiffScope: null,
    maskedNameKinds: [],
    ...rest,
  };
}

describe("the composed object model", () => {
  test("a model that states no row actions, kind group, container need or extra walk composes each at its none", () => {
    const composed = composeObjectModel(model());

    expect(composed.rowActions).toEqual([]);
    expect(composed.tablesNeedContainer).toBe(false);
    expect(composed.objectKinds.map(({ id, group }) => [id, group])).toEqual([["item", null]]);
    expect(composed.agentWalkScope).toEqual({ mode: "session-default", alsoWalk: [], whenNoDefault: null });
    expect(Object.isFrozen(composed)).toBe(true);
  });

  test("a model that states each of them composes it as stated, and a model with no walk scope composes none", () => {
    const action = { id: "inspect", label: "Inspect", kinds: ["item"], activates: false };
    const group = { id: "stored", label: "Stored" };
    const composed = composeObjectModel(
      model({
        rowActions: [action],
        tablesNeedContainer: true,
        objectKinds: [kind("item", { group })],
        agentWalkScope: { mode: "session-default", alsoWalk: [["main"]], whenNoDefault: null },
      }),
    );

    expect(composed.rowActions).toEqual([action]);
    expect(composed.tablesNeedContainer).toBe(true);
    expect(composed.objectKinds.map(({ group: stated }) => stated)).toEqual([group]);
    expect(composed.agentWalkScope?.alsoWalk).toEqual([["main"]]);
    expect(composeObjectModel(model({ agentWalkScope: null })).agentWalkScope).toBeNull();
  });
});
