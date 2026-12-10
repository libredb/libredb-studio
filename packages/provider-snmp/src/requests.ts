/**
 * The request a tree click writes and runs, and the one Generate Query writes into a tab: the dialect row's two
 * request functions (`editor.dialect.requestFunctions` in the manifest), both this one function, served from the
 * package's function table (`functions.ts`). Studio calls it on its server with the object's path alone.
 *
 * A click writes the statement this provider's own grammar reads, and nothing else: `walk` and the numbered name the
 * click landed on, the path's last segment. `walk` rather than `get`, because a click lands on a subtree and a Get of
 * a subtree answers one object or nothing at all.
 *
 * `offersCodeGeneration` is false, so Generate Query is never drawn; its slot answers the same statement as the
 * tree's, because the statement is correct wherever it lands.
 */

/** A walk of the object the click landed on: the path's last segment, which is the numbered name itself. */
export function snmpTreeRequest(path: readonly string[]): string {
  return `walk ${path[path.length - 1] ?? ""}`;
}
