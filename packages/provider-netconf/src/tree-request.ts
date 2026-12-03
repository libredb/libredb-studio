/**
 * The request a tree click writes and runs, and the one Generate Query writes into a tab: the dialect row's two
 * request functions (`editor.dialect.requestFunctions` in the manifest), both this one function, served from the
 * package's function table (`functions.ts`). Studio calls it on its server with the object's path alone.
 *
 * A node's path is `[datastore, module, node]`, what the record's tree lists (`provider.ts`), and that is what the
 * console's own parser needs (`parseReadRequest` in `read-request.ts`): the datastore by name, and the node written
 * `module:node`, the module-qualified form the parser reads. The bound goes into the text because the console applies
 * no outside limit; the number written is the parser's own default, so the line states what an omitted bound would
 * have done rather than changing it.
 *
 * A shorter path names no node. No object the record lists reaches that arm, every one carries all three segments, so
 * rather than inventing a datastore or a module it writes the request with an empty path, which the console refuses BY
 * NAME ("this read names no path"). The alternative, filling in a plausible module, would read a node nobody clicked.
 *
 * `offersCodeGeneration` is false, so Generate Query is never drawn; its slot answers the same request as the tree's,
 * because the request is correct wherever it lands.
 */

/** One JSON read request for the clicked node, pretty printed as the console shows it. */
export function netconfTreeRequest(path: readonly string[]): string {
  const datastore = path[0] ?? "";
  const moduleName = path[1];
  const node = path.length > 2 ? path[path.length - 1] : undefined;
  const addressed = moduleName === undefined || node === undefined ? "" : `${moduleName}:${node}`;
  return JSON.stringify({ datastore, path: addressed, limit: 1000 }, null, 2);
}
