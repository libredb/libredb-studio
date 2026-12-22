/**
 * The scan one inventory read runs over its container and kind pairs (src/lib/db/inventory-scan.ts), shared by
 * `POST /api/db/objects/inventory` and the providers entry's `readSchemaObjects`: at most `INVENTORY_PAIR_LIMIT`
 * listings, at most `INVENTORY_LIMIT` objects, one `describeObjects` per pair that named something, bounded by what
 * that pair took, and one reported bound, the object bound before the pair bound before a column bound, marked by who
 * wrote its sentence.
 *
 * The reader is a fake of the two members the scan reads, recording each call; no engine of Studio's is named.
 */
import { describe, expect, test } from "bun:test";
import {
  INVENTORY_LIMIT,
  INVENTORY_PAIR_LIMIT,
  INVENTORY_TRUNCATION_REASON,
  PAIR_TRUNCATION_REASON,
} from "@/lib/db/inventory-bounds";
import { type InventoryPair, type InventoryReader, scanInventory } from "@/lib/db/inventory-scan";
import type { DatabaseObject, ObjectDetail, ObjectDetailBatch } from "@/lib/db/types";

/** `count` objects of `kind` in `container`, named `<kind>_<n>`. */
function objectsOf(container: readonly string[], kind: string, count: number): DatabaseObject[] {
  return Array.from({ length: count }, (_, index) => {
    const name = `${kind}_${index}`;
    return { name, kind, path: [...container, name] };
  });
}

/** One column `id` for the object at `path`. */
function detailOf(path: readonly string[]): ObjectDetail {
  return {
    path,
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
    foreignKeys: [],
  };
}

interface Recorded {
  readonly listed: string[];
  readonly described: unknown[][];
}

/**
 * A reader whose `listObjects` answers `counts[kind]` objects in every container (none for a kind it does not name),
 * and whose `describeObjects` answers one detail per object up to its limit, with `truncated` where a case sets it.
 */
function reader(
  counts: Readonly<Record<string, number>>,
  truncated?: ObjectDetailBatch["truncated"],
): InventoryReader & Recorded {
  const listed: string[] = [];
  const described: unknown[][] = [];
  return {
    listed,
    described,
    listObjects: async (container, kind) => {
      listed.push(`${container.join(".")}:${kind}`);
      return objectsOf(container, kind, counts[kind] ?? 0);
    },
    describeObjects: async (...args) => {
      described.push(args);
      const [container, kind, limit] = args;
      const details = objectsOf(container, kind, Math.min(counts[kind] ?? 0, limit ?? Infinity)).map((object) =>
        detailOf(object.path),
      );
      return truncated === undefined ? { details } : { details, truncated };
    },
  };
}

/** One pair per container `c0` .. `c<count - 1>`, each of `kind`. */
function pairs(count: number, kind = "table"): InventoryPair[] {
  return Array.from({ length: count }, (_, index) => ({ container: [`c${index}`], kind }));
}

const COLUMNS = { includeColumns: true, includeDefaultSql: false } as const;

describe("the inventory scan", () => {
  test("lists every pair in order, describes each pair that named something, and reports no bound when all fits", async () => {
    const fake = reader({ table: 2, view: 0 });
    const scan = await scanInventory(
      fake,
      [
        { container: ["a"], kind: "table" },
        { container: ["a"], kind: "view" },
        { container: ["b"], kind: "table" },
      ],
      COLUMNS,
    );

    expect(fake.listed).toEqual(["a:table", "a:view", "b:table"]);
    // The empty pair is not described, and each description is bounded by what its pair took.
    expect(fake.described).toEqual([
      [["a"], "table", 2],
      [["b"], "table", 2],
    ]);
    expect(scan.objects.map((object) => object.path.join("."))).toEqual([
      "a.table_0",
      "a.table_1",
      "b.table_0",
      "b.table_1",
    ]);
    expect(scan.details.map((detail) => detail.path.join("."))).toEqual([
      "a.table_0",
      "a.table_1",
      "b.table_0",
      "b.table_1",
    ]);
    expect("truncated" in scan).toBe(false);
  });

  test("asks for default SQL only where the caller asks, and describes nothing where it asks for no columns", async () => {
    const withDefaults = reader({ table: 1 });
    await scanInventory(withDefaults, pairs(1), { includeColumns: true, includeDefaultSql: true });
    expect(withDefaults.described).toEqual([[["c0"], "table", 1, { defaultSql: true }]]);

    const without = reader({ table: 1 });
    const scan = await scanInventory(without, pairs(1), { includeColumns: false });
    expect(without.listed).toEqual(["c0:table"]);
    expect(without.described).toEqual([]);
    expect(scan.details).toEqual([]);
  });

  test("stops at the object bound inside a pair, describes only what that pair took, and lists no later pair", async () => {
    const fake = reader({ table: INVENTORY_LIMIT - 3 });
    const scan = await scanInventory(fake, pairs(3), COLUMNS);

    expect(scan.objects).toHaveLength(INVENTORY_LIMIT);
    expect(fake.listed).toEqual(["c0:table", "c1:table"]);
    expect(fake.described.map((call) => call[2])).toEqual([INVENTORY_LIMIT - 3, 3]);
    expect(scan.truncated).toEqual({
      limit: INVENTORY_LIMIT,
      reason: INVENTORY_TRUNCATION_REASON,
      writtenBy: "studio",
    });
  });

  test("reports the object bound when it lands exactly on a pair's end with a pair still unread", async () => {
    const fake = reader({ table: INVENTORY_LIMIT });
    const scan = await scanInventory(fake, pairs(2), COLUMNS);

    expect(fake.listed).toEqual(["c0:table"]);
    expect(scan.truncated).toEqual({
      limit: INVENTORY_LIMIT,
      reason: INVENTORY_TRUNCATION_REASON,
      writtenBy: "studio",
    });
  });

  test("issues at most the pair bound of listings and reports the pair bound", async () => {
    const fake = reader({ table: 0 });
    const scan = await scanInventory(fake, pairs(INVENTORY_PAIR_LIMIT + 1), COLUMNS);

    expect(fake.listed).toHaveLength(INVENTORY_PAIR_LIMIT);
    expect(scan.truncated).toEqual({
      limit: INVENTORY_PAIR_LIMIT,
      reason: PAIR_TRUNCATION_REASON,
      writtenBy: "studio",
    });
  });

  test("answers each detail and a column bound as the reader answered them, the bound marked as the provider's", async () => {
    const fake = reader({ table: 1 }, { limit: 1, reason: "the reader stopped" });
    const scan = await scanInventory(fake, pairs(1), COLUMNS);

    expect(scan.truncated).toEqual({ limit: 1, reason: "the reader stopped", writtenBy: "provider" });
    expect(scan.details).toEqual([detailOf(["c0", "table_0"])]);
  });

  test("reports the pair bound over a column bound, and the object bound over both", async () => {
    const columnBound = { limit: 1, reason: "the reader stopped" };
    const pairAndColumn = await scanInventory(
      reader({ table: 1 }, columnBound),
      pairs(INVENTORY_PAIR_LIMIT + 1),
      COLUMNS,
    );
    expect(pairAndColumn.truncated).toEqual({
      limit: INVENTORY_PAIR_LIMIT,
      reason: PAIR_TRUNCATION_REASON,
      writtenBy: "studio",
    });

    const all = await scanInventory(reader({ table: 10 }, columnBound), pairs(INVENTORY_PAIR_LIMIT + 1), COLUMNS);
    expect(all.objects).toHaveLength(INVENTORY_LIMIT);
    expect(all.truncated).toEqual({ limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON, writtenBy: "studio" });
  });

  test("a listing's rejection is the scan's rejection", async () => {
    const failing: InventoryReader = {
      listObjects: async () => {
        throw new Error("the listing failed");
      },
      describeObjects: async () => ({ details: [] }),
    };
    await expect(scanInventory(failing, pairs(1), COLUMNS)).rejects.toThrow("the listing failed");
  });
});
