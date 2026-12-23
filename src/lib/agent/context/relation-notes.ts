/**
 * What the lines of a schema cannot say about its foreign keys (#3885).
 *
 * A line shows a key at its column: `project_id int8 > projects.id`. A list with no key in it reads as a schema that
 * declares none, and a key whose target or whose pairing is unknown reads as one that is known. Each note closes one of
 * these readings.
 */
import type { AgentInventoryNoun } from "../inventory-noun";
import type { AgentInventory } from "../types";
import type { TableNames } from "./tables";

const keys = (count: number): string => `${count.toLocaleString("en-US")} foreign ${count === 1 ? "key" : "keys"}`;

/**
 * @param engineDeclares Whether the engine has foreign keys at all, by its own declaration. Only `false` is one: an
 *   engine that states nothing gets the sentence that claims least.
 */
export function relationNotes(
  inventory: AgentInventory,
  names: TableNames,
  noun: AgentInventoryNoun,
  engineDeclares: boolean | undefined,
): readonly string[] {
  let read = 0;
  let absent = 0;
  let ambiguous = 0;
  let unpaired = false;
  for (const table of inventory.objects) {
    const targets = new Map<string, string>();
    for (const key of table.foreignKeys ?? []) {
      read += 1;
      const found = names.reference(table, key);
      if (found.kind === "absent") absent += 1;
      if (found.kind === "ambiguous") ambiguous += 1;
      // A key of several columns arrives from some readings as every column paired with every other (#463).
      const pair = JSON.stringify([
        key.columnName,
        found.kind === "resolved" ? found.object.name : key.referencedTable,
      ]);
      const earlier = targets.get(pair);
      if (earlier !== undefined && earlier !== key.referencedColumn) unpaired = true;
      targets.set(pair, key.referencedColumn);
    }
  }

  if (read === 0) {
    if (engineDeclares === false) {
      return [
        `This engine does not declare foreign keys, so none is shown. What relates these ${noun.plural} to each other is enforced outside the database, and this run has not seen it.`,
      ];
    }
    // Said by the note of the part itself where the reading knows that it did not read them.
    if ((inventory.unreadCatalogParts ?? []).some(({ part }) => part === "foreign-keys")) return [];
    return [
      "No foreign key was read, and that is not the same as there being none: this reading sees only what the role it connected as may see. Do not report that this database has no foreign keys. Report that none could be read on this connection, and treat a join you rely on as inferred from names.",
    ];
  }
  return [
    ...(absent === 0
      ? []
      : [
          `${keys(absent)} in this inventory ${absent === 1 ? "refers" : "refer"} to a ${noun.singular} that it does not hold.`,
        ]),
    ...(ambiguous === 0
      ? []
      : [
          `${keys(ambiguous)} in this inventory ${ambiguous === 1 ? "refers" : "refer"} to a name that more than one ${noun.singular} has, and this run cannot say which one is meant.`,
        ]),
    ...(unpaired
      ? [
          `Where one column refers to several columns of the same ${noun.singular}, the key has several columns and this inventory cannot pair them: do not state which column joins which.`,
        ]
      : []),
  ];
}
