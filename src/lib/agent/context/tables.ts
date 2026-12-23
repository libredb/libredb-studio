/**
 * How the tables of an inventory are called in what the model reads, and which table a name means (#3885).
 *
 * The schema block, `search_schema` and `describe_tables` write a name in one way, so a name the model copies from one
 * of them is found by the others.
 */
import type { ForeignKeySchema } from "@/lib/types";
import { nameForPrompt, oneLineForPrompt } from "@/lib/ai/untrusted-content";
import { addressKeys } from "@/lib/db/object-address";
import {
  addressContainer,
  addressSegments,
  resolveInventoryAddress,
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
  /** The table a foreign key of `table` points to, where the inventory holds it. */
  target(table: AgentInventoryObject, key: ForeignKeySchema): AgentInventoryObject | undefined;
}

const dotted = (segments: readonly string[]): string => segments.join(".");

/**
 * The container the names leave out: the session's own where the reading knew it, since an unqualified name means a
 * table of that one, and otherwise the one container that holds every table, where no name can mean two of them.
 */
function homeContainer(inventory: AgentInventory): string | undefined {
  if (inventory.defaultContainer !== undefined) return dotted(inventory.defaultContainer);
  const containers = new Set(inventory.objects.map((table) => dotted(addressContainer(table))));
  return containers.size === 1 ? [...containers][0] : undefined;
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const held = map.get(key);
  if (held === undefined) map.set(key, [value]);
  else held.push(value);
}

export function tableNames(inventory: AgentInventory): TableNames {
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
  const bySpelling = new Map<string, AgentInventoryObject[]>();
  for (const table of inventory.objects) {
    for (const name of new Set([shown(table), table.name])) pushTo(written, name, table);
    for (const key of new Set(addressKeys(addressSegments(table)))) pushTo(bySpelling, key, table);
  }

  const resolve = (spelling: string, from?: AgentInventoryObject): InventoryAddressResolution => {
    const sameName = written.get(spelling) ?? [];
    const exact = sameName.length === 1 ? ({ kind: "resolved", object: sameName[0] } as const) : undefined;
    if (from === undefined && exact !== undefined) return exact;
    const container = from === undefined ? inventory.defaultContainer : addressContainer(from);
    const found = resolveInventoryAddress(bySpelling.get(spelling) ?? [], spelling, container);
    return found.kind === "absent" ? (exact ?? found) : found;
  };
  const target = (table: AgentInventoryObject, key: ForeignKeySchema): AgentInventoryObject | undefined => {
    const found = resolve(key.referencedPath === undefined ? key.referencedTable : dotted(key.referencedPath), table);
    return found.kind === "resolved" ? found.object : undefined;
  };

  const homeIsNamed = home !== undefined && home !== "" && inventory.objects.some(inHome);
  return { ...(homeIsNamed ? { home } : {}), prefix, shown, resolve, target };
}
