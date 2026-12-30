/**
 * How the tables of an inventory are called in what the model reads, and which table a name means (#3885).
 *
 * The schema block, `search_schema` and `describe_tables` write a name in one way, so a name the model copies from one
 * of them is found by the others.
 */
import type { ForeignKeySchema } from "@/lib/types";
import { nameForPrompt, oneLineForPrompt } from "@/lib/ai/untrusted-content";
import {
  addressContainer,
  addressSegments,
  inventoryAddressResolver,
  type InventoryAddressResolution,
} from "../inventory-address";
import type { AgentInventory, AgentInventoryObject } from "../types";

export interface TableNames {
  /**
   * The container whose tables are written without it, as a prefix: `public`. Absent where every name is written whole,
   * and where the engine has no container to leave out.
   */
  readonly home?: string;
  /** The container an entry sits in, as its names are prefixed: "" for an entry of the home container. */
  prefix(table: AgentInventoryObject): string;
  /** The name of the table as the model reads it, always on one line. */
  shown(table: AgentInventoryObject): string;
  /** The table a spelling means: the written name first, then every spelling the shared address rule accepts. */
  resolve(spelling: string, from?: AgentInventoryObject): InventoryAddressResolution;
  /** What the target of a foreign key of `table` means, read from the container of `table` as the engine reads it. */
  reference(table: AgentInventoryObject, key: ForeignKeySchema): InventoryAddressResolution;
  /** The table a foreign key of `table` points to, where the inventory holds it. */
  target(table: AgentInventoryObject, key: ForeignKeySchema): AgentInventoryObject | undefined;
}

/**
 * Two objects by name, then by kind, then by address. A table and a function can have one name, and so can a table with
 * a dot in its name and a table of the container before that dot, so the name alone leaves their order to the reading.
 */
export function byName(left: AgentInventoryObject, right: AgentInventoryObject): number {
  const compare = (one: string, other: string): number => (one === other ? 0 : one < other ? -1 : 1);
  return (
    compare(left.name, right.name) ||
    compare(left.kind ?? "", right.kind ?? "") ||
    compare(JSON.stringify(addressSegments(left)), JSON.stringify(addressSegments(right)))
  );
}

const dotted = (segments: readonly string[]): string => segments.join(".");

/**
 * The container the names leave out: the session's own where the reading knew it, since an unqualified name means a
 * table of that one, and otherwise the one container that holds every table, where no name can mean two of them. Of a
 * question that covers only a part the second says nothing: the session can be in a container that was not read.
 */
function homeContainer(inventory: AgentInventory): string | undefined {
  if (inventory.defaultContainer !== undefined) return dotted(inventory.defaultContainer);
  if (inventory.onlyIn !== undefined) return undefined;
  const containers = new Set(inventory.objects.map((table) => dotted(addressContainer(table))));
  return containers.size === 1 ? [...containers][0] : undefined;
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const held = map.get(key);
  if (held === undefined) map.set(key, [value]);
  else held.push(value);
}

/**
 * @param among The tables a spelling may mean, where that is fewer than the inventory holds. They are called as the
 *   whole inventory calls them, so a name the model copied is found among them too.
 */
export function tableNames(inventory: AgentInventory, among = inventory.objects): TableNames {
  const home = homeContainer(inventory);
  // A name that is not the dotted path is the engine's own spelling (`addressInventory`), quoted by its own rule.
  const spelledByEngine = (table: AgentInventoryObject) =>
    table.path !== undefined && table.name !== dotted(table.path);
  const inHome = (table: AgentInventoryObject) => dotted(addressContainer(table)) === home;
  const prefix = (table: AgentInventoryObject): string =>
    inHome(table) ? "" : addressContainer(table).map(nameForPrompt).join(".");
  const shown = (table: AgentInventoryObject): string => {
    if (spelledByEngine(table)) return oneLineForPrompt(table.name);
    const own = nameForPrompt(addressSegments(table).at(-1)!);
    const container = prefix(table);
    return container === "" ? own : `${container}.${own}`;
  };

  const written = new Map<string, AgentInventoryObject[]>();
  const address = inventoryAddressResolver(among);
  for (const table of among) {
    // The third is how a refusal writes the whole name, which a model copies as well.
    for (const name of new Set([shown(table), table.name, nameForPrompt(table.name)])) pushTo(written, name, table);
  }

  const resolve = (spelling: string, from?: AgentInventoryObject): InventoryAddressResolution => {
    const sameName = written.get(spelling) ?? [];
    const exact = sameName.length === 1 ? ({ kind: "resolved", object: sameName[0] } as const) : undefined;
    if (from === undefined && exact !== undefined) return exact;
    const container = from === undefined ? inventory.defaultContainer : addressContainer(from);
    const found = address(spelling, container);
    if (from === undefined && sameName.length > 1) {
      // One table named so and another only written so, with quotes: a guess would read a table nobody named.
      const only = found.kind === "resolved" ? found.object : undefined;
      const writtenSo = sameName.filter((table) => table !== only && table.name !== spelling);
      if (only === undefined || writtenSo.length > 0) return { kind: "ambiguous", candidates: sameName };
    }
    return found.kind === "absent" ? (exact ?? found) : found;
  };
  const reference = (table: AgentInventoryObject, key: ForeignKeySchema): InventoryAddressResolution =>
    resolve(key.referencedPath === undefined ? key.referencedTable : dotted(key.referencedPath), table);
  const target = (table: AgentInventoryObject, key: ForeignKeySchema): AgentInventoryObject | undefined => {
    const found = reference(table, key);
    return found.kind === "resolved" ? found.object : undefined;
  };

  const homeIsNamed = home !== undefined && home !== "" && inventory.objects.some(inHome);
  return { ...(homeIsNamed ? { home } : {}), prefix, shown, resolve, reference, target };
}
