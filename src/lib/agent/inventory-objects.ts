/**
 * Which entries of a run's inventory a consumer may treat as something a statement can
 * NAME (#789).
 *
 * The inventory a run reasons over stopped being a list of tables when the object surface
 * landed: a composed capture now carries its views, its sequences and its functions
 * beside its tables, each under the kind the engine declared it. Every consumer below this
 * that speaks the word "table" therefore has to say which of those it means, and the
 * answer is the DECLARED ROLE and never a kind id and never the database type id. A kind
 * this repository has never heard of - an extension's hypertable, an analytics engine's datasource - is
 * admitted because the provider declared `role: "relation"` for it, and a sequence is
 * refused on the same one line, so a new engine needs no change here.
 *
 * Two absences are KEPT rather than refused, for the reason `src/lib/db/detailed-object.ts`
 * states about the component side of the same migration: an inventory recorded before
 * kinds existed declares none, and an entry that reached a run through the flat schema
 * reading has a qualified NAME and no kind. Nothing has said either is not a relation, and
 * dropping an object because a declaration never arrived reads to a model as a database
 * that does not hold it. An object carrying a kind the inventory declares NOTHING about is
 * the other way round and is refused: a kind with no declaration is exactly what the tree
 * draws no folder for (standing ruling 4 of #789).
 *
 * A DERIVED GROUPING is refused although its role is `relation`, and that is the one part
 * of this that is not a role test. `AgentInventoryKind.derivedGroupings` carries
 * `ProviderCapabilities.tablesAreDerivedGroupings`, which says the rows of that kind are
 * prefix groupings this server derived out of a bounded scan rather than objects anybody
 * named - key patterns and keyspaces of key-value engines - so no statement can be written
 * against one. #414 measured a run drafting a command against exactly such a row. The old
 * flat row menu withheld Generate Query and Profile whenever the flag was set, and this is
 * where that refusal is carried now that the flag's readers have moved to the object
 * model.
 */
import type {
  AgentInventory,
  AgentInventoryGap,
  AgentInventoryGaps,
  AgentInventoryObject,
  AgentUnreadCatalogPart,
  AgentUnreadPart,
} from "./types";

/**
 * An inventory as a reader of its gaps needs it: with its objects, or with their number alone, which is what the stream
 * route sends the browser (`streamedLedgerEntry` in streamed-entry.ts).
 */
export type InventoryReading = Omit<AgentInventory, "objects"> &
  (Pick<AgentInventory, "objects"> | { readonly objectCount: number });

export function addressableObjects(inventory: AgentInventory): readonly AgentInventoryObject[] {
  const addressable = new Set(
    (inventory.kinds ?? [])
      .filter((kind) => kind.role === "relation" && kind.derivedGroupings !== true)
      .map((kind) => kind.id),
  );
  return inventory.objects.filter((object) => object.kind === undefined || addressable.has(object.kind));
}

/**
 * The provider's reason where nothing of an inventory was listed because the connection lacks the configuration its
 * provider needs to list one (U189): no object, and every declared kind carrying the one `unavailable` sentence the
 * walk wrote from `DatabaseProvider.inventoryNeedsConfiguration`. `undefined` for every other inventory, an empty one
 * included, so "reported no tables" stays the answer where the engine was asked and answered none.
 *
 * Here rather than beside the packing because the rail reads it too, and this module imports nothing but types.
 */
export function unlistedInventoryReason(inventory: InventoryReading): string | undefined {
  const kinds = inventory.kinds ?? [];
  const listed = "objects" in inventory ? inventory.objects.length : inventory.objectCount;
  if (listed > 0 || kinds.length === 0) return undefined;
  const reason = kinds[0].unavailable;
  return kinds.every((kind) => kind.unavailable === reason) ? reason : undefined;
}

/**
 * What `part` was of, in Studio's words from the declared labels, a container's path quoted as database content:
 * `the Catalog "studio_unloaded"` for a parent whose listing failed or a container whose count failed, `this database` for
 * the count of an engine with no container level, and `the Function Libraries of the Database "0"` (`the Function
 * Libraries` with no container level) for a kind's listing or bulk description. A kind id the inventory declares
 * nothing about is named by its id. Here, beside `inventoryGaps`, because the packing's note of each part says it too.
 */
export function unreadPartSubject(inventory: InventoryReading, part: AgentUnreadPart): string {
  const where =
    part.container === undefined ? undefined : `the ${part.containerLabel} ${JSON.stringify(part.container)}`;
  if (part.read === "containers" || part.read === "count") return where ?? "this database";
  if (part.kind === undefined) throw new Error(`an unread ${part.read} part names no kind`);
  const kind = part.kind;
  const plural = (inventory.kinds ?? []).find((declared) => declared.id === kind)?.labelPlural ?? kind;
  return where === undefined ? `the ${plural}` : `the ${plural} of ${where}`;
}

/** What an unread part of a composed catalog reading is called, in the prompt and in the panel. */
export const UNREAD_CATALOG_PART_NAMES: Readonly<Record<AgentUnreadCatalogPart["part"], string>> = Object.freeze({
  "foreign-keys": "the foreign keys",
  indexes: "the indexes",
});

/**
 * What a reading of `inventory` did not read (#3377), as a Plan run's preface counts it, a reuse entry records it and
 * the rail names it: each kind whose count was refused, each parent a scoped walk could not list, then each read the walk
 * could not make, then each part of a composed catalog reading, in that order and each with the sentence it carries;
 * `notNamed` is how many of the parents and the reads of the walk the inventory only counted.
 * A kind refused because nothing could be listed without configuration the connection lacks
 * (`unlistedInventoryReason`) is no gap here: that inventory has its own wording, and asking it named nothing.
 */
export function inventoryGaps(inventory: InventoryReading): AgentInventoryGaps {
  const named: AgentInventoryGap[] = [];
  if (unlistedInventoryReason(inventory) === undefined) {
    for (const kind of inventory.kinds ?? []) {
      if (kind.unavailable !== undefined) named.push({ part: `the ${kind.labelPlural}`, reason: kind.unavailable });
    }
  }
  for (const parent of inventory.unreadContainers?.unlistedParents ?? []) {
    named.push({ part: `the ${parent.label} ${JSON.stringify(parent.path)}`, reason: parent.reason });
  }
  for (const part of inventory.unreadParts ?? []) {
    const subject = unreadPartSubject(inventory, part);
    named.push({ part: part.read === "describeMany" ? `the columns of ${subject}` : subject, reason: part.reason });
  }
  for (const { part, reason } of inventory.unreadCatalogParts ?? []) {
    named.push({ part: UNREAD_CATALOG_PART_NAMES[part], reason });
  }
  return {
    named,
    notNamed: (inventory.unreadContainers?.unlistedParentsNotNamed?.count ?? 0) + (inventory.unreadPartsNotNamed ?? 0),
  };
}
