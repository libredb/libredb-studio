/**
 * The scan one inventory read runs over its container and kind pairs (src/lib/db/inventory-scan.ts), shared by
 * `POST /api/db/objects/inventory` and the providers entry's `readSchemaObjects`: at most `INVENTORY_PAIR_LIMIT`
 * listings, at most `INVENTORY_LIMIT` objects, one description per pair that named something, bounded by what that pair
 * took and kept by its reader, and one reported bound, the object bound before the pair bound before a column bound,
 * marked by who wrote its sentence.
 *
 * The reader is a fake of the listing the scan reads and of the description its caller does, recording each call; no
 * engine of Studio's is named.
 */
import { describe, expect, test } from "bun:test";
import {
  INVENTORY_LIMIT,
  INVENTORY_PAIR_LIMIT,
  INVENTORY_TRUNCATION_REASON,
  PAIR_TRUNCATION_REASON,
} from "@/lib/db/inventory-bounds";
import { type DescribePair, type InventoryPair, type InventoryReader, scanInventory } from "@/lib/db/inventory-scan";
import type { DatabaseObject, ObjectDetailBatch } from "@/lib/db/types";

/** `count` objects of `kind` in `container`, named `<kind>_<n>`. */
function objectsOf(container: readonly string[], kind: string, count: number): DatabaseObject[] {
  return Array.from({ length: count }, (_, index) => {
    const name = `${kind}_${index}`;
    return { name, kind, path: [...container, name] };
  });
}

interface Fake extends InventoryReader {
  readonly describe: DescribePair;
  readonly listed: string[];
  readonly described: string[];
}

/**
 * A reader whose `listObjects` answers `counts[kind]` objects in every container (none for a kind it does not name),
 * and whose `describe` answers `truncated` where a case sets it.
 */
function reader(counts: Readonly<Record<string, number>>, truncated?: ObjectDetailBatch["truncated"]): Fake {
  const listed: string[] = [];
  const described: string[] = [];
  return {
    listed,
    described,
    listObjects: async (container, kind) => {
      listed.push(`${container.join(".")}:${kind}`);
      return objectsOf(container, kind, counts[kind] ?? 0);
    },
    describe: async ({ container, kind }, bound) => {
      described.push(`${container.join(".")}:${kind}:${bound}`);
      return truncated;
    },
  };
}

/** One pair per container `c0` .. `c<count - 1>`, each of `kind`. */
function pairs(count: number, kind = "table"): InventoryPair[] {
  return Array.from({ length: count }, (_, index) => ({ container: [`c${index}`], kind }));
}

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
      fake.describe,
    );

    expect(fake.listed).toEqual(["a:table", "a:view", "b:table"]);
    // The empty pair is not described, and each description is bounded by what its pair took.
    expect(fake.described).toEqual(["a:table:2", "b:table:2"]);
    expect(scan.objects.map((object) => object.path.join("."))).toEqual([
      "a.table_0",
      "a.table_1",
      "b.table_0",
      "b.table_1",
    ]);
    expect("truncated" in scan).toBe(false);
  });

  test("lists alone where its caller describes nothing", async () => {
    const fake = reader({ table: 1 });
    const scan = await scanInventory(fake, pairs(1));
    expect(fake.listed).toEqual(["c0:table"]);
    expect(scan).toEqual({ objects: objectsOf(["c0"], "table", 1) });
  });

  test("lists a pair once the one before it is described", async () => {
    const order: string[] = [];
    const fake = reader({ table: 1 });
    await scanInventory(
      {
        listObjects: (container, kind) => {
          order.push(`list ${container.join(".")}`);
          return fake.listObjects(container, kind);
        },
      },
      pairs(2),
      async ({ container }) => {
        await new Promise((resolve) => setImmediate(resolve));
        order.push(`described ${container.join(".")}`);
        return undefined;
      },
    );
    expect(order).toEqual(["list c0", "described c0", "list c1", "described c1"]);
  });

  test("stops at the object bound inside a pair, describes only what that pair took, and lists no later pair", async () => {
    const fake = reader({ table: INVENTORY_LIMIT - 3 });
    const scan = await scanInventory(fake, pairs(3), fake.describe);

    expect(scan.objects).toHaveLength(INVENTORY_LIMIT);
    expect(fake.listed).toEqual(["c0:table", "c1:table"]);
    expect(fake.described).toEqual([`c0:table:${INVENTORY_LIMIT - 3}`, "c1:table:3"]);
    expect(scan.truncated).toEqual({
      limit: INVENTORY_LIMIT,
      reason: INVENTORY_TRUNCATION_REASON,
      writtenBy: "studio",
    });
  });

  test("reports the object bound when it lands exactly on a pair's end with a pair still unread", async () => {
    const fake = reader({ table: INVENTORY_LIMIT });
    const scan = await scanInventory(fake, pairs(2), fake.describe);

    expect(fake.listed).toEqual(["c0:table"]);
    expect(scan.truncated).toEqual({
      limit: INVENTORY_LIMIT,
      reason: INVENTORY_TRUNCATION_REASON,
      writtenBy: "studio",
    });
  });

  test("issues at most the pair bound of listings and reports the pair bound", async () => {
    const fake = reader({ table: 0 });
    const scan = await scanInventory(fake, pairs(INVENTORY_PAIR_LIMIT + 1), fake.describe);

    expect(fake.listed).toHaveLength(INVENTORY_PAIR_LIMIT);
    expect(scan.truncated).toEqual({
      limit: INVENTORY_PAIR_LIMIT,
      reason: PAIR_TRUNCATION_REASON,
      writtenBy: "studio",
    });
  });

  test("answers a column bound as the description answered it, marked as the provider's", async () => {
    const fake = reader({ table: 1 }, { limit: 1, reason: "the reader stopped" });
    const scan = await scanInventory(fake, pairs(1), fake.describe);

    expect(scan.truncated).toEqual({ limit: 1, reason: "the reader stopped", writtenBy: "provider" });
  });

  test("reports the pair bound over a column bound, and the object bound over both", async () => {
    const columnBound = { limit: 1, reason: "the reader stopped" };
    const few = reader({ table: 1 }, columnBound);
    const pairAndColumn = await scanInventory(few, pairs(INVENTORY_PAIR_LIMIT + 1), few.describe);
    expect(pairAndColumn.truncated).toEqual({
      limit: INVENTORY_PAIR_LIMIT,
      reason: PAIR_TRUNCATION_REASON,
      writtenBy: "studio",
    });

    const many = reader({ table: 10 }, columnBound);
    const all = await scanInventory(many, pairs(INVENTORY_PAIR_LIMIT + 1), many.describe);
    expect(all.objects).toHaveLength(INVENTORY_LIMIT);
    expect(all.truncated).toEqual({ limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON, writtenBy: "studio" });
  });

  test("a listing's rejection is the scan's rejection, and so is a description's", async () => {
    const failing = (what: string) => async () => {
      throw new Error(`the ${what} failed`);
    };
    const fake = reader({ table: 1 });
    await expect(scanInventory({ listObjects: failing("listing") }, pairs(1), fake.describe)).rejects.toThrow(
      "the listing failed",
    );
    await expect(scanInventory(fake, pairs(1), failing("description"))).rejects.toThrow("the description failed");
  });
});
