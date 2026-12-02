/**
 * The request a tree click writes and runs, and the one Generate Query writes into a tab: the dialect row's two
 * request functions (`editor.dialect.requestFunctions` in the manifest), both this one function, served from the
 * package's function table (`functions.ts`). Studio calls it on its server with the object's path alone.
 *
 * MTConnect writes one request line, the route MEASURED to answer the clicked row.
 *
 * A path is `[device]` for a device and `[device, dataItemId]` for an item under it, and the route
 * that answers either is the device's `current`: one row per observation of that device, the
 * clicked item's among them. The item is named in a comment above the line rather than written
 * into a `path=` filter, because the filter would be an XPath predicate on `@id` and THAT WAS NOT
 * MEASURED: `@type` and `@category` predicates were run against the pinned agent and answered 200,
 * an `@id` one was not, and a request function is not the place to find out. The comment marker is the
 * dialect's own `#`, which the guard drops before it reads the route.
 *
 * `offersCodeGeneration` is false, so Generate Query is never drawn; its slot answers the same line as the tree's
 * rather than a sentence, because the line is correct wherever it lands.
 */

/** The device's `current`, with the clicked item named in a comment where the path holds one. */
export function mtconnectCurrentRequest(path: readonly string[]): string {
  const device = path[0];
  if (device === undefined || device === "") {
    return "# A request names a device from the tree.\nGET /current";
  }
  const item = path.length > 1 ? path[path.length - 1] : undefined;
  const route = `GET /${encodeURIComponent(device)}/current`;
  return item === undefined ? route : `# ${item}: one row of this answer\n${route}`;
}
