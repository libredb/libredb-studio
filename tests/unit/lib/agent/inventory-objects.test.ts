import { describe, expect, test } from "bun:test";
import {
  addressableObjects,
  inventoryGaps,
  holdsEveryName,
  leavesNamesOut,
  leftOutCounts,
  unlistedInventoryReason,
} from "@/lib/agent/inventory-objects";
import type { AgentInventory, AgentInventoryKind, AgentInventoryObject } from "@/lib/agent/types";

/**
 * The one decision every agent consumer of the inventory makes, pinned by the objects it
 * must NOT admit (#789).
 *
 * Each test below names the entry the filter is there to keep out, because that is what a
 * mutation has to be able to kill: a filter deleted from a consumer leaves a green suite
 * unless a test asserts, by name, an object that reached something it must not reach.
 */

const object = (name: string, kind?: string): AgentInventoryObject => ({
  name,
  columns: [],
  indexes: [],
  ...(kind === undefined ? {} : { kind }),
});

const kind = (
  id: string,
  role: AgentInventoryKind["role"],
  extra: Partial<AgentInventoryKind> = {},
): AgentInventoryKind => ({
  id,
  role,
  label: id,
  labelPlural: `${id}s`,
  ...extra,
});

describe("addressableObjects", () => {
  test("a routine is refused while the relation beside it is kept", () => {
    const inventory: AgentInventory = {
      objects: [object("public.orders", "table"), object("public.sales_report(integer)", "function")],
      kinds: [kind("table", "relation"), kind("function", "routine")],
    };

    expect(addressableObjects(inventory).map((entry) => entry.name)).toEqual(["public.orders"]);
  });

  test("the gate is the DECLARED role and never the kind id, so a kind this repo never heard of is kept", () => {
    // Two relation kinds no consumer names anywhere, against an engine that declares the
    // id `table` for something whose role is not a relation. An allowlist of kind ids would
    // answer the opposite on all three, which is what makes this the role test and not one.
    const inventory: AgentInventory = {
      objects: [object("metrics", "hypertable"), object("wikipedia", "datasource"), object("orders_id_seq", "table")],
      kinds: [kind("hypertable", "relation"), kind("datasource", "relation"), kind("table", "config")],
    };

    expect(addressableObjects(inventory).map((entry) => entry.name)).toEqual(["metrics", "wikipedia"]);
  });

  test("a Redis key pattern is refused though its role is relation, because nothing derived can be named", () => {
    const inventory: AgentInventory = {
      objects: [object("user:*", "key-pattern")],
      kinds: [kind("key-pattern", "relation", { derivedGroupings: true, sampledFrom: "a bounded SCAN walk" })],
    };

    expect(addressableObjects(inventory)).toEqual([]);
  });

  test("an entry with no kind is kept, because the flat reading declares none and nothing said it is not a table", () => {
    const inventory: AgentInventory = {
      objects: [object("film"), object("public.sales_report(integer)", "function")],
      kinds: [kind("function", "routine")],
    };

    expect(addressableObjects(inventory).map((entry) => entry.name)).toEqual(["film"]);
  });

  test("an object carrying a kind the inventory declares nothing about is refused", () => {
    const inventory: AgentInventory = { objects: [object("orders", "table")], kinds: [kind("view", "relation")] };

    expect(addressableObjects(inventory)).toEqual([]);
  });

  test("an inventory recorded before kinds existed keeps every entry it holds", () => {
    const inventory: AgentInventory = { objects: [object("film"), object("actor")] };

    expect(addressableObjects(inventory).map((entry) => entry.name)).toEqual(["film", "actor"]);
  });
});

/**
 * U189: the provider's reason where nothing of an inventory was listed because the connection lacks the configuration
 * its provider needs to list one. Each case below is an inventory that must NOT be read as such.
 */
describe("unlistedInventoryReason", () => {
  const reason = "no map is kept";

  test("is the shared sentence where no object was listed and every kind carries it", () => {
    const inventory: AgentInventory = {
      objects: [],
      kinds: [kind("coil", "relation", { unavailable: reason }), kind("register", "relation", { unavailable: reason })],
    };
    expect(unlistedInventoryReason(inventory)).toBe(reason);
  });

  test("is nothing where an object was listed", () => {
    const inventory: AgentInventory = {
      objects: [object("run", "coil")],
      kinds: [kind("coil", "relation", { unavailable: reason })],
    };
    expect(unlistedInventoryReason(inventory)).toBeUndefined();
  });

  test("is nothing where one kind was read, or two kinds were refused for different reasons", () => {
    expect(
      unlistedInventoryReason({
        objects: [],
        kinds: [kind("coil", "relation", { unavailable: reason }), kind("register", "relation")],
      }),
    ).toBeUndefined();
    expect(
      unlistedInventoryReason({
        objects: [],
        kinds: [kind("user", "config", { unavailable: reason }), kind("role", "config", { unavailable: "other" })],
      }),
    ).toBeUndefined();
  });

  test("is nothing where no kind is declared, which is an inventory recorded before kinds existed", () => {
    expect(unlistedInventoryReason({ objects: [] })).toBeUndefined();
    expect(unlistedInventoryReason({ objects: [], kinds: [] })).toBeUndefined();
  });
});

/**
 * #3377: what a reading of the inventory did not read, as a run's prompt counts it and its rail names it. Three records
 * say it: a kind whose count was refused, a parent a scoped walk could not list, and a read the walk could not make.
 */
describe("inventoryGaps", () => {
  const library = kind("function", "routine", { label: "Function Library", labelPlural: "Function Libraries" });
  const table = kind("table", "relation", { label: "Table", labelPlural: "Tables" });

  test("names each part in Studio's words from the declared labels, with the reason it carries", () => {
    const inventory: AgentInventory = {
      objects: [object("orders", "table")],
      kinds: [table, library],
      unreadParts: [
        { read: "containers", container: "studio_unloaded", containerLabel: "Catalog", reason: "not loaded" },
        { read: "count", container: "3", containerLabel: "Database", reason: "count refused" },
        { read: "list", container: "0", containerLabel: "Database", kind: "function", reason: "NOPERM" },
        { read: "describeMany", container: "shop", containerLabel: "Database", kind: "table", reason: "slow" },
      ],
    };

    expect(inventoryGaps(inventory)).toStrictEqual({
      named: [
        { part: 'the Catalog "studio_unloaded"', reason: "not loaded" },
        { part: 'the Database "3"', reason: "count refused" },
        { part: 'the Function Libraries of the Database "0"', reason: "NOPERM" },
        { part: 'the columns of the Tables of the Database "shop"', reason: "slow" },
      ],
      notNamed: 0,
    });
  });

  test("a part of an engine with no container level is named by its kind alone, and an undeclared kind by its id", () => {
    const inventory: AgentInventory = {
      objects: [object("orders", "table")],
      kinds: [table],
      unreadParts: [
        { read: "list", kind: "dictionary", reason: "code 497" },
        { read: "describeMany", kind: "table", reason: "slow" },
      ],
    };

    expect(inventoryGaps(inventory).named).toStrictEqual([
      { part: "the dictionary", reason: "code 497" },
      { part: "the columns of the Tables", reason: "slow" },
    ]);
  });

  test("a refused kind comes first, then each unlisted parent, then each unread part, and the counted ones are summed", () => {
    const inventory: AgentInventory = {
      objects: [object("orders", "table")],
      kinds: [table, { ...library, unavailable: "the grant is missing" }],
      unreadContainers: {
        count: 0,
        label: "Namespace",
        labelPlural: "Namespaces",
        read: ["spark_catalog.default"],
        unlistedParents: [{ path: "lakehouse", label: "Catalog", reason: "cannot load" }],
        unlistedParentsNotNamed: { count: 2, label: "Catalog", labelPlural: "Catalogs" },
      },
      unreadParts: [{ read: "count", container: "shop", containerLabel: "Database", reason: "refused" }],
      unreadPartsNotNamed: 3,
    };

    expect(inventoryGaps(inventory)).toStrictEqual({
      named: [
        { part: "the Function Libraries", reason: "the grant is missing" },
        { part: 'the Catalog "lakehouse"', reason: "cannot load" },
        { part: 'the Database "shop"', reason: "refused" },
      ],
      notNamed: 5,
    });
  });

  test("an inventory that read everything has no gap, and one that needs configuration keeps its own wording", () => {
    expect(inventoryGaps({ objects: [object("orders", "table")], kinds: [table] })).toStrictEqual({
      named: [],
      notNamed: 0,
    });
    const reason = "no map is kept";
    expect(
      inventoryGaps({
        objects: [],
        kinds: [
          kind("coil", "relation", { unavailable: reason }),
          kind("register", "relation", { unavailable: reason }),
        ],
      }),
    ).toStrictEqual({ named: [], notNamed: 0 });
  });
});

describe("leftOutCounts", () => {
  const SCHEMAS = { label: "Schema", labelPlural: "Schemas" };
  const DATABASES = { label: "Database", labelPlural: "Databases" };
  const containers = Array.from({ length: 7 }, (_unused, at) => ({
    container: `Sales.s${at}`,
    kinds: [{ label: "Table", labelPlural: "Tables", count: 9, held: at === 6 ? 1 : 0 }],
  }));

  test("past the named ones, those nothing is held of are one number with the unreached, those held in part another", () => {
    const leftOut = {
      level: SCHEMAS,
      containers,
      notNamed: 4,
      notNamedInPart: 2,
      notReached: [
        { count: 10, ...SCHEMAS },
        { count: 3, ...DATABASES },
      ],
    };

    expect(leftOutCounts(leftOut, 5)).toEqual({
      whole: [
        { count: 15, ...SCHEMAS },
        { count: 3, ...DATABASES },
      ],
      inPart: { count: 3, ...SCHEMAS },
    });
  });

  test("nothing is counted where every one is named, and where the engine has no containers", () => {
    expect(leftOutCounts({ level: SCHEMAS, containers }, 7)).toEqual({ whole: [] });
    expect(leftOutCounts({ level: SCHEMAS, containers: [], notReached: [{ count: 1, ...DATABASES }] }, 5)).toEqual({
      whole: [{ count: 1, ...DATABASES }],
    });
    expect(leftOutCounts({ containers: [{ kinds: [] }] }, 0)).toEqual({ whole: [] });
  });
});

describe("holdsEveryName", () => {
  const whole: AgentInventory = { objects: [object("public.orders", "table")], kinds: [kind("table", "relation")] };
  const level = { label: "Schema", labelPlural: "Schemas" };

  test("a name can only be missing where a container is named or was not reached, not where columns are", () => {
    for (const leftOut of [
      { containers: [], columnsOf: 1 },
      { endedAfterMs: 10_000, containers: [], columnsOf: 1 },
    ]) {
      expect(leavesNamesOut(leftOut)).toBe(false);
      expect(holdsEveryName({ ...whole, leftOut })).toBe(true);
    }
    for (const leftOut of [
      { containers: [{ kinds: [] }] },
      { level, containers: [], notReached: [{ count: 1, ...level }] },
    ]) {
      expect(leavesNamesOut(leftOut)).toBe(true);
      expect(holdsEveryName({ ...whole, leftOut })).toBe(false);
    }
  });

  test("the older reasons a name can be missing, and the unread indexes that leave none out", () => {
    expect(holdsEveryName(whole)).toBe(true);
    expect(holdsEveryName({ ...whole, unreadCatalogParts: [{ part: "indexes", reason: "refused" }] })).toBe(true);
    expect(holdsEveryName({ ...whole, truncated: { limit: 1, reason: "bound" } })).toBe(false);
    expect(holdsEveryName({ ...whole, unreadParts: [{ read: "count", reason: "refused" }] })).toBe(false);
    expect(holdsEveryName({ ...whole, unreadPartsNotNamed: 1 })).toBe(false);
    expect(holdsEveryName({ ...whole, unreadContainers: { count: 1, ...level, read: ["public"] } })).toBe(false);
    expect(holdsEveryName({ ...whole, onlyIn: [["public"]] })).toBe(false);
  });
});
