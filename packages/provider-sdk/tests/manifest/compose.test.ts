/**
 * An engine's declared object model composed once (`composeObjectModel` in packages/provider-sdk/src/manifest/compose.ts,
 * exported from `@libredb/provider-sdk/manifest`): each fact the declaration may leave out, its row actions, whether a
 * bare table name needs a container, each kind's group and the containers its agent walk reads besides the default, is
 * read at its none where the model leaves it out and as stated where it states it (#3247). An engine's maintenance is
 * composed there too (`composeMaintenance`): its two lists, and each spec's placements, title and description, at their
 * none where the facets leave them out (#3252).
 */
import { describe, expect, test } from "bun:test";
import { composeMaintenance, composeObjectModel, type Facets, type ObjectModel } from "@libredb/provider-sdk/manifest";

/** A kind `id`, a relation with columns, then `rest`; it leaves out every member it has none of. */
function kind(id: string, rest: Partial<ObjectModel["objectKinds"][number]> = {}): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: "Item",
    labelPlural: "Items",
    hasColumns: true,
    enumeratedBy: null,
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
    agentWalkScope: { mode: "session-default" },
    schemaDiffScope: null,
    ...rest,
  };
}

describe("the composed object model", () => {
  test("a kind that states only its id and role composes every other member at its default, and has a source exactly where it states a source language", () => {
    // The kind states only the members a declaration must; the model leaves its masked kinds out, and its walk scope
    // the extra containers and the fallback where no default is marked.
    const bare: ObjectModel["objectKinds"][number] = {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      enumeratedBy: null,
      machineNames: null,
    };
    const sourced: typeof bare = { ...bare, id: "routine", role: "routine", sourceLanguage: "sql" };
    const composed = composeObjectModel(model({ objectKinds: [bare, sourced] }));

    expect(composed.objectKinds[0]).toEqual({
      ...bare,
      hasSource: false,
      sourceLanguage: null,
      hasColumns: false,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      countIsListing: false,
      group: null,
    });
    expect(composed.objectKinds[1]).toMatchObject({ hasSource: true, sourceLanguage: "sql" });
    expect(composed.maskedNameKinds).toEqual([]);
    expect(composed.agentWalkScope).toEqual({ mode: "session-default", alsoWalk: [], whenNoDefault: null });
    expect(composed.objectKinds.every((kind) => Object.isFrozen(kind))).toBe(true);
  });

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
        agentWalkScope: { mode: "session-default", alsoWalk: [["main"]] },
      }),
    );

    expect(composed.rowActions).toEqual([action]);
    expect(composed.tablesNeedContainer).toBe(true);
    expect(composed.objectKinds.map(({ group: stated }) => stated)).toEqual([group]);
    expect(composed.agentWalkScope?.alsoWalk).toEqual([["main"]]);
    expect(composeObjectModel(model({ agentWalkScope: null })).agentWalkScope).toBeNull();
  });
});

describe("the composed maintenance", () => {
  /** Facets offering no monitoring panel, then `rest`. */
  const facets = (rest: Partial<Facets> = {}): Facets => ({
    monitoring: {
      overview: "not-offered",
      performance: "not-offered",
      slowQueries: "not-offered",
      activeSessions: "not-offered",
      tables: "not-offered",
      indexes: "not-offered",
      storage: "not-offered",
    },
    ...rest,
  });

  test("facets that leave the maintenance lists out compose two empty lists, and a spec that leaves its placements and description out composes neither placement and no description", () => {
    expect(composeMaintenance(facets())).toEqual({ maintenance: [], maintenanceSpecs: [] });

    const kill = { operation: "kill", label: "Kill", confirmation: null, preview: false, kinds: null } as const;
    const composed = composeMaintenance(facets({ maintenance: ["kill"], maintenanceSpecs: [kill] }));

    expect(composed).toEqual({
      maintenance: ["kill"],
      maintenanceSpecs: [{ ...kill, perEntity: false, global: false, title: null, description: null }],
    });
    expect(Object.isFrozen(composed)).toBe(true);
    expect(Object.isFrozen(composed.maintenance)).toBe(true);
    expect(Object.isFrozen(composed.maintenanceSpecs)).toBe(true);
    expect(Object.isFrozen(composed.maintenanceSpecs[0])).toBe(true);
  });

  test("a spec that states its placements, title and description composes each as stated", () => {
    const compact = {
      operation: "compact",
      label: "Compact",
      perEntity: true,
      global: true,
      title: "Compact Revisions",
      description: "Discards every revision older than the current one.",
      confirmation: null,
      preview: false,
      kinds: ["table"],
    } as const;

    expect(composeMaintenance(facets({ maintenance: ["compact"], maintenanceSpecs: [compact] }))).toEqual({
      maintenance: ["compact"],
      maintenanceSpecs: [compact],
    });
  });
});
