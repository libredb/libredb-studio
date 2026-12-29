/**
 * The schema a host's server answers the embedded workspace's `onSchemaFetch` with (src/lib/provider-host/schema-objects.ts,
 * exported as `readSchemaObjects` by `@libredb/studio/providers`): read from one provider as Studio's own connect-time
 * reading reads it (`readSchema` in src/hooks/use-connection-manager.ts and `POST /api/db/objects/inventory`), the
 * relation kinds only, each with its columns and their default SQL, under the root container on an engine with no
 * container level, every container on an engine with one, and the session-default catalog's schemas on an engine with
 * two where one catalog is the session's.
 *
 * Each provider is a fake of the members the read calls, recording each call; no engine of Studio's is named.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { INVENTORY_LIMIT, INVENTORY_TRUNCATION_REASON } from "@/lib/db/inventory-bounds";
import type { Container, DatabaseObject, DatabaseProvider, ObjectDetail, ProviderCapabilities } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { schemaObjects } from "@/lib/provider-host/schema-objects";

/** A kind of `role`, listed by the object surface. */
function kind(id: string, role: "relation" | "routine") {
  return { id, role, label: id, labelPlural: `${id}s`, hasColumns: role === "relation" };
}

const KINDS = [kind("table", "relation"), kind("view", "relation"), kind("routine", "routine")];

function level(id: string) {
  return { id, label: id, labelPlural: `${id}s` };
}

/** The objects a container holds: `counts[kind]` of each kind, named `<container>_<kind>_<n>`. */
function objectsOf(container: readonly string[], kindId: string, count: number): DatabaseObject[] {
  return Array.from({ length: count }, (_, index) => {
    const name = `${[...container, kindId].join("_")}_${index}`;
    return { name, kind: kindId, path: [...container, name] };
  });
}

interface FakeProvider {
  readonly provider: DatabaseProvider;
  /** Each call, as `<member> <arguments as JSON>`. */
  readonly calls: string[];
}

/**
 * A provider stating `capabilities`, whose `listContainers` answers `tree[<parent path joined by "/">]` ("" for the top),
 * whose `listObjects` answers `counts[kind]` objects in every container, and whose `describeObjects` answers one column
 * `id` with a default for each object up to its limit.
 */
function fakeProvider(
  capabilities: Partial<ProviderCapabilities>,
  tree: Readonly<Record<string, readonly Container[]>> = {},
  counts: Readonly<Record<string, number>> = { table: 1, view: 1, routine: 1 },
): FakeProvider {
  const calls: string[] = [];
  const record = (member: string, args: readonly unknown[]) => calls.push(`${member} ${JSON.stringify(args)}`);
  const provider = {
    getCapabilities: () => capabilities as ProviderCapabilities,
    listContainers: async (...args: [parent?: readonly string[]]) => {
      record("listContainers", args);
      return [...(tree[(args[0] ?? []).join("/")] ?? [])];
    },
    listObjects: async (container: readonly string[], kindId: string) => {
      record("listObjects", [container, kindId]);
      return objectsOf(container, kindId, counts[kindId] ?? 0);
    },
    describeObjects: async (container: readonly string[], kindId: string, limit?: number, options?: unknown) => {
      record("describeObjects", [container, kindId, limit, options]);
      const details: ObjectDetail[] = objectsOf(
        container,
        kindId,
        Math.min(counts[kindId] ?? 0, limit ?? Infinity),
      ).map((object) => ({
        path: object.path,
        columns: [
          { name: "id", type: "integer", nullable: false, isPrimary: true, defaultValue: "1", defaultExpression: "1" },
        ],
        indexes: [],
        foreignKeys: [],
      }));
      return { details };
    },
  };
  return { provider: provider as unknown as DatabaseProvider, calls };
}

function container(path: readonly string[], extra: Partial<Container> = {}): Container {
  return { path, name: path[path.length - 1], level: path.length - 1, ...extra };
}

/** The `listObjects` calls among `calls`, as `<container joined by ".">:<kind>`. */
function listings(calls: readonly string[]): string[] {
  return calls
    .filter((call) => call.startsWith("listObjects "))
    .map((call) => {
      const [path, kindId] = JSON.parse(call.slice("listObjects ".length)) as [string[], string];
      return `${path.join(".")}:${kindId}`;
    });
}

const TWO_LEVELS = { objectKinds: KINDS, containerLevels: [level("catalog"), level("schema")] } as never;

afterEach(() => {
  // A spy a case left in place would swallow the next case's lines.
  (logger.warn as { mockRestore?: () => void }).mockRestore?.();
});

describe("the schema objects a host's server answers onSchemaFetch with", () => {
  test("an engine with no container level reads its relations under the root container, each with its columns", async () => {
    const fake = fakeProvider({ objectKinds: KINDS } as never);
    const objects = await schemaObjects(fake.provider);

    // No container listing: the root container is the connection itself.
    expect(fake.calls.filter((call) => call.startsWith("listContainers"))).toEqual([]);
    // The relation kinds only, never the routine.
    expect(listings(fake.calls)).toEqual([":table", ":view"]);
    // Each pair is described once, bounded by what it took, with its default SQL asked for.
    expect(fake.calls.filter((call) => call.startsWith("describeObjects"))).toEqual([
      `describeObjects [[],"table",1,{"defaultSql":true}]`,
      `describeObjects [[],"view",1,{"defaultSql":true}]`,
    ]);
    expect(objects).toEqual([
      {
        name: "table_0",
        kind: "table",
        path: ["table_0"],
        columns: [
          { name: "id", type: "integer", nullable: false, isPrimary: true, defaultValue: "1", defaultExpression: "1" },
        ],
        indexes: [],
        foreignKeys: [],
      },
      {
        name: "view_0",
        kind: "view",
        path: ["view_0"],
        columns: [
          { name: "id", type: "integer", nullable: false, isPrimary: true, defaultValue: "1", defaultExpression: "1" },
        ],
        indexes: [],
        foreignKeys: [],
      },
    ]);
    expect(Object.isFrozen(objects)).toBe(true);
  });

  test("an engine with one container level reads every container it lists, each for the kinds it holds", async () => {
    const fake = fakeProvider({ objectKinds: KINDS, containerLevels: [level("schema")] } as never, {
      "": [container(["main"], { isSessionDefault: true }), container(["views_only"], { kinds: ["view"] })],
    });
    const objects = await schemaObjects(fake.provider);

    expect(fake.calls.filter((call) => call.startsWith("listContainers"))).toEqual(["listContainers []"]);
    expect(listings(fake.calls)).toEqual(["main:table", "main:view", "views_only:view"]);
    expect(objects.map((object) => object.path.join("."))).toEqual([
      "main.main_table_0",
      "main.main_view_0",
      "views_only.views_only_view_0",
    ]);
  });

  test("a container the provider lists twice is read once, as the inventory route reads it", async () => {
    const fake = fakeProvider({ objectKinds: KINDS, containerLevels: [level("schema")] } as never, {
      "": [container(["main"]), container(["main"])],
    });
    const objects = await schemaObjects(fake.provider);

    expect(listings(fake.calls)).toEqual(["main:table", "main:view"]);
    expect(objects.map((object) => object.path.join("."))).toEqual(["main.main_table_0", "main.main_view_0"]);
  });

  test("an engine with two container levels reads only the schemas of the session-default catalog", async () => {
    const fake = fakeProvider(TWO_LEVELS, {
      "": [container(["shop"], { isSessionDefault: true }), container(["other"])],
      shop: [container(["shop", "archive"]), container(["shop", "main"], { isSessionDefault: true })],
      other: [container(["other", "main"])],
    });
    const objects = await schemaObjects(fake.provider);

    expect(fake.calls.filter((call) => call.startsWith("listContainers"))).toEqual([
      "listContainers []",
      `listContainers [["shop"]]`,
    ]);
    expect(listings(fake.calls)).toEqual([
      "shop.archive:table",
      "shop.archive:view",
      "shop.main:table",
      "shop.main:view",
    ]);
    expect(objects).toHaveLength(4);
  });

  test("an engine with two container levels and no session-default catalog reads every schema of every catalog", async () => {
    const fake = fakeProvider(TWO_LEVELS, {
      "": [container(["shop"]), container(["other"])],
      shop: [container(["shop", "main"])],
      other: [container(["other", "main"])],
    });
    await schemaObjects(fake.provider);

    expect(listings(fake.calls)).toEqual(["shop.main:table", "shop.main:view", "other.main:table", "other.main:view"]);
  });

  test("a session-default catalog with no schema of its own reads every schema of every catalog", async () => {
    const fake = fakeProvider(TWO_LEVELS, {
      "": [container(["empty"], { isSessionDefault: true }), container(["other"])],
      other: [container(["other", "main"])],
    });
    await schemaObjects(fake.provider);

    expect(listings(fake.calls)).toEqual(["other.main:table", "other.main:view"]);
  });

  test("an engine whose session offers no object tree, or that declares no relation kind, is read nothing", async () => {
    const noTree = fakeProvider({ objectKinds: KINDS, supportsObjectTree: false } as never);
    expect(await schemaObjects(noTree.provider)).toEqual([]);
    expect(noTree.calls).toEqual([]);

    const noRelation = fakeProvider({
      objectKinds: [kind("routine", "routine")],
      containerLevels: [level("schema")],
    } as never);
    expect(await schemaObjects(noRelation.provider)).toEqual([]);
    expect(noRelation.calls).toEqual([]);
  });

  test("a read the inventory bound cut answers what it read and logs the bound once at warn", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const fake = fakeProvider({ objectKinds: KINDS } as never, {}, { table: INVENTORY_LIMIT, view: 1 });
    const objects = await schemaObjects(fake.provider);

    expect(objects).toHaveLength(INVENTORY_LIMIT);
    expect(objects.every((object) => object.kind === "table" && object.columns.length === 1)).toBe(true);
    expect(warn.mock.calls).toEqual([
      [
        "Object inventory truncated; objects beyond the limit are not listed",
        { route: "library/readSchemaObjects", limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON },
      ],
    ]);
  });

  test("a read that fits logs nothing", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    await schemaObjects(fakeProvider({ objectKinds: KINDS } as never).provider);
    expect(warn).not.toHaveBeenCalled();
  });

  test("a listing's rejection is the read's rejection, with no partial answer", async () => {
    const fake = fakeProvider({ objectKinds: KINDS, containerLevels: [level("schema")] } as never);
    const failure = new Error("the container listing failed");
    (fake.provider as { listContainers: unknown }).listContainers = async () => {
      throw failure;
    };
    await expect(schemaObjects(fake.provider)).rejects.toBe(failure);
  });
});
