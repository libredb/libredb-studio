/**
 * The inventory check a statement language an engine declares as data states for its text request form
 * (`statementLanguageData.agent.request.inventoryCheck`), composed into the two members of its server facet's adapter
 * that read a text against the run's captured inventory (`declared-server.ts`): `inventoryProblem`, which
 * `runReadQueryTool` in ../tools.ts asks after the language's admission admits a request and before anything is sent,
 * and `planDraftIdentifiers`, which a plan draft's validation asks (`validatePlanStatement` in ../plan-statement.ts).
 *
 * Studio hands the package's check two values and reads back a form the SDK holds: the text as written, and Studio's
 * deep-frozen view of the run's inventory (`inventoryCheckView`), the objects a statement can name
 * (`addressableObjects` in ../inventory-objects.ts), each its name, path, kind and columns' names and types, and
 * whether the inventory claims to be complete, false where the capture says a bound cut its listing (`truncated`),
 * the walk left something out (`leftOut`), a container went unread (`unreadContainers`) or a read of the walk was refused or failed (`unreadParts`), so the package
 * never reads an absence from a partial inventory as an absence in the database. No engine knowledge is here: what a
 * name is, and when a read would answer nothing, is the package's.
 *
 * - A request: with no inventory the check is not called and the request is sent. A problem the check states refuses
 *   the request in the package's sentence, which the caller scrubs and fences as the provider's text; a failed check
 *   (`failed`: a throw or an answer the SDK refuses, logged by the provider host) refuses it in Studio's sentence
 *   `DECLARED_INVENTORY_CHECK_FAILED`, since nothing tells Studio the request is sound; any other answer sends it.
 * - A plan draft: with no inventory the check is not called and the draft is `no-inventory`; a draft the check cannot
 *   read (`unread`) or a failed check is `not-applicable`; otherwise its identifiers are the names the check reports
 *   the inventory does not list.
 *
 * Its caller hands in the read of the package's check (`servedLanguageInventoryCheck` in
 * src/lib/db/operations/served-language-data.ts, through `readPackageInventoryCheck` of the provider host), so this
 * module reaches no provider host and no installed catalog, as `declared-server.ts` reaches none.
 */
import type { InventoryCheckInventory, InventoryCheckObject } from "@libredb/provider-sdk/calls";
import type { PackageInventoryCheck } from "@/lib/provider-host/package-functions";
import { addressableObjects } from "../inventory-objects";
import type { PlanStatementIdentifiers } from "../plan-statement";
import type { AgentInventory } from "../types";
import type { AgentInventoryProblem } from "./pack";

/** What Studio tells the model where the package's inventory check failed: Studio's sentence, nothing sent. */
export const DECLARED_INVENTORY_CHECK_FAILED =
  "Studio could not check this request against the inventory this run read: the engine's inventory check failed, so nothing was sent. Write the read again; if it is refused the same way, report what the run has established.";

/** The read of a package's inventory check of one text against Studio's view of the run's inventory. */
export type DeclaredInventoryCheckRead = (text: string, inventory: InventoryCheckInventory) => PackageInventoryCheck;

/** The two adapter members a declared language's inventory check composes. */
export interface DeclaredInventoryCheck {
  readonly inventoryProblem: (text: string, inventory: AgentInventory | null) => AgentInventoryProblem | null;
  readonly planDraftIdentifiers: (text: string, inventory: AgentInventory | null) => PlanStatementIdentifiers;
}

/**
 * Studio's deep-frozen view of `inventory` an inventory check is handed: its addressable objects, each its name, its
 * path or null, its kind or null and its columns' names and types, and whether it is complete, which it is only where
 * none of `truncated`, `leftOut`, `unreadContainers` and `unreadParts` is stated.
 */
function inventoryCheckView(inventory: AgentInventory): InventoryCheckInventory {
  const objects = addressableObjects(inventory).map((object): InventoryCheckObject =>
    Object.freeze({
      name: object.name,
      path: object.path === undefined ? null : Object.freeze([...object.path]),
      kind: object.kind ?? null,
      columns: Object.freeze(object.columns.map(({ name, type }) => Object.freeze({ name, type }))),
    }),
  );
  return Object.freeze({
    complete:
      inventory.truncated === undefined &&
      inventory.leftOut === undefined &&
      inventory.unreadContainers === undefined &&
      inventory.unreadParts === undefined,
    objects: Object.freeze(objects),
  });
}

/** The adapter members of a declared language whose package's inventory check `read` reads, frozen. */
export function composeDeclaredInventoryCheck(read: DeclaredInventoryCheckRead): DeclaredInventoryCheck {
  return Object.freeze({
    inventoryProblem(text: string, inventory: AgentInventory | null): AgentInventoryProblem | null {
      if (inventory === null) return null;
      const checked = read(text, inventoryCheckView(inventory));
      if (checked.kind === "failed") return { author: "studio", sentence: DECLARED_INVENTORY_CHECK_FAILED };
      const { answer } = checked;
      return answer.kind === "checked" && answer.problem !== null
        ? { author: "package", sentence: answer.problem }
        : null;
    },
    planDraftIdentifiers(text: string, inventory: AgentInventory | null): PlanStatementIdentifiers {
      if (inventory === null) return { kind: "no-inventory" };
      const checked = read(text, inventoryCheckView(inventory));
      if (checked.kind === "failed" || checked.answer.kind === "unread") return { kind: "not-applicable" };
      return { kind: "checked", unknownTables: checked.answer.notListed };
    },
  });
}
