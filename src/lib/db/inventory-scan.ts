/**
 * The scan one inventory read runs over its container and kind pairs (#789), shared by its two readers so they cannot
 * drift: `POST /api/db/objects/inventory` (src/app/api/db/objects/inventory/route.ts), whose docblock states what is
 * and is not bounded, and the providers entry's `readSchemaObjects` (src/lib/provider-host/schema-objects.ts).
 *
 * Its reader describes the objects of a pair, right after the pair was listed, and keeps what that answers in a form of
 * its own (`DescribePair`), so the scan never holds the columns of a whole schema.
 *
 * It imports nothing from src/lib/api/object-route.ts, which imports `next/server`, for the reason
 * ./inventory-bounds exists: the library's server entry reads this scan, and the request layer is no part of it.
 *
 * The scan is sequential on purpose: a `Promise.all` would take one pool client per pair, and it could not stop at
 * either bound, which is the whole point of the bounds.
 */
import {
  INVENTORY_LIMIT,
  INVENTORY_PAIR_LIMIT,
  INVENTORY_TRUNCATION_REASON,
  PAIR_TRUNCATION_REASON,
} from "@/lib/db/inventory-bounds";
import type { DatabaseObject, ObjectDetailBatch } from "@/lib/db/types";

/** One listing of the scan: a container and one kind read in it. */
export interface InventoryPair {
  readonly container: readonly string[];
  readonly kind: string;
}

/** What the scan lists with: an object tree. */
export interface InventoryReader {
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
}

/**
 * Describes the objects of `pair`, at most `bound` of them, keeps what it was answered, and answers the bound the
 * provider's column read met, where it met one. The scan awaits it before it lists the next pair.
 */
export type DescribePair = (pair: InventoryPair, bound: number) => Promise<ObjectDetailBatch["truncated"]>;

/**
 * A bound the scan met, with the sentence it is reported with and who wrote that sentence: Studio for the object and
 * pair bounds, the provider for its own bound on a column read, whose sentence a reader holds in the provider's words.
 */
export interface InventoryBound {
  readonly limit: number;
  readonly reason: string;
  readonly writtenBy: "studio" | "provider";
}

/** What the scan read: the objects listed, and the bound that bit. */
export interface InventoryScan {
  readonly objects: readonly DatabaseObject[];
  /** Absent when the whole inventory fits. Never absent when it did not. */
  readonly truncated?: InventoryBound;
}

/**
 * Reads `pairs` in order: at most `INVENTORY_PAIR_LIMIT` listings, at most `INVENTORY_LIMIT` objects, and where a
 * reader brings `describe`, one description per pair that named something, bounded by what that pair took of the object
 * budget, so a provider cannot return more detail than the scan carries. A listing or a description that rejects is
 * the scan's rejection. A column bound's sentence is answered as the provider answered it: the route scrubs it through
 * the connection's words, and a provider of the providers entry answers it scrubbed.
 *
 * `truncated` is reported when a bound lands exactly on a boundary with work still unread: what was not scanned cannot
 * be claimed as absent, and over-reporting incompleteness is the only safe direction.
 */
export async function scanInventory(
  reader: InventoryReader,
  pairs: readonly InventoryPair[],
  describe?: DescribePair,
): Promise<InventoryScan> {
  const scanned = pairs.slice(0, INVENTORY_PAIR_LIMIT);

  // Reported the same way an object overflow is, rather than as a refusal: an engine that genuinely has more
  // containers than this is not a caller mistake, and refusing to answer it at all is worse than answering part of it
  // and saying so. One answer shape for "this inventory is incomplete" is also the only thing its reader has to handle.
  const pairBound: InventoryBound | undefined =
    pairs.length > scanned.length
      ? { limit: INVENTORY_PAIR_LIMIT, reason: PAIR_TRUNCATION_REASON, writtenBy: "studio" }
      : undefined;
  /** Set when the object budget ran out, which is the bound the caller can see for itself. */
  let objectBound: InventoryBound | undefined;
  /** The provider's own bound on a column read, as the provider answered it. */
  let columnBound: InventoryBound | undefined;

  const objects: DatabaseObject[] = [];
  // One flat loop, so each bound is checked in one place. Nested loops would need a label to leave both, and the outer
  // check would otherwise re-enter for every later container.
  for (const pair of scanned) {
    if (objects.length >= INVENTORY_LIMIT) {
      objectBound = { limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON, writtenBy: "studio" };
      break;
    }
    const before = objects.length;
    // oxlint-disable-next-line no-await-in-loop -- one pair at a time, so the scan stops at either limit.
    for (const object of await reader.listObjects(pair.container, pair.kind)) {
      if (objects.length >= INVENTORY_LIMIT) {
        objectBound = { limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON, writtenBy: "studio" };
        break;
      }
      objects.push(object);
    }
    // Only for a pair that actually named something, and bounded by what is left of the object budget: describing a
    // folder this read already had to cut short would buy columns for objects the caller is not being given.
    if (describe !== undefined && objects.length > before) {
      // oxlint-disable-next-line no-await-in-loop -- its bound is what this pair took of the object budget.
      const truncated = await describe(pair, objects.length - before);
      // The provider's own bound. It is reported even when the listing above fitted, because a complete list of objects
      // whose columns were cut is still an incomplete answer, and a reader that trusted it would read a missing column
      // as an absent one. Where several pairs answer a column bound, the last pair's bound is the one reported, and only
      // the precedence below decides whether it is reported at all.
      if (truncated !== undefined) {
        columnBound = { limit: truncated.limit, reason: truncated.reason, writtenBy: "provider" };
      }
    }
  }

  /**
   * Which bound is REPORTED when more than one bit, in one expression rather than by whichever assignment ran last.
   *
   * A missing OBJECT outranks a missing COLUMN, and the reason is what the reader does with the answer: the agent
   * treats an object it was not shown as an object the database does not hold (#414), while a short column read still
   * names every object it holds. So the object bound first, because it is the one the caller can see reflected in
   * `objects.length`; then the pair bound, which also means objects are missing, whole containers and kinds of them;
   * then the provider's own column bound, which costs columns only.
   */
  const truncated = objectBound ?? pairBound ?? columnBound;
  return { objects, ...(truncated === undefined ? {} : { truncated }) };
}
