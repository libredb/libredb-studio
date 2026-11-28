/**
 * The fence tags of a client catalog (`ClientCatalog`, ./client-catalog): every served engine's id and each of its
 * declared `editor.fenceAliases`, each naming that engine (docs/providers/CONTRACT.md, clause M-46). The fence tag
 * readers (src/lib/sql/fence-tags.ts) read this map: the browser's "Apply to editor" control composes it from the
 * page's engine catalog (`useEngineCatalog`), and plan mode's draft reader from the catalog the server serves the
 * browser (src/lib/agent/served-plan-draft.ts), so both sides read one composition of one catalog.
 *
 * An unavailable engine is no fence tag: only refused packages name it, so nothing serves it. Each catalog's map is
 * composed on its first read and kept for the catalog object, which is fixed for the life of the value that holds it
 * (src/hooks/use-client-catalog.ts) and, on the server, for the installed catalog (`servedClientCatalog`).
 *
 * Browser-safe: besides type imports it loads only src/lib/sql/fence-tags.ts.
 */
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { type FenceTags, isGenericFenceTag } from "@/lib/sql/fence-tags";

/**
 * A client catalog whose engines name one fence tag twice (an id twice, an alias equal to an id, an alias two engines
 * state), or name a generic fence tag as an id or an alias: a host defect, since the SDK's validator and the catalog's
 * set rules refuse each before a catalog is served.
 */
export class FenceTagConflictError extends Error {
  constructor(message: string) {
    super(`${message}: a host defect, since the provider validator and the catalog's set rules refuse it.`);
    this.name = "FenceTagConflictError";
  }
}

/** Each catalog's fence tags, composed on its first read. */
const COMPOSED = new WeakMap<ClientCatalog, FenceTags>();

/**
 * `catalog`'s fence tags: each served engine's id and declared aliases, mapped to that engine's id.
 *
 * @throws {FenceTagConflictError} For a tag two engines name, or a generic fence tag an engine names.
 */
export function clientFenceTags(catalog: ClientCatalog): FenceTags {
  const known = COMPOSED.get(catalog);
  if (known !== undefined) return known;
  const tags = new Map<string, string>();
  for (const engine of catalog.engines) {
    for (const tag of [engine.id, ...engine.client.editor.fenceAliases]) {
      if (isGenericFenceTag(tag)) {
        throw new FenceTagConflictError(
          `The engine catalog's engine ${JSON.stringify(engine.id)} names the generic fence tag ${JSON.stringify(tag)}`,
        );
      }
      const named = tags.get(tag);
      if (named !== undefined) {
        throw new FenceTagConflictError(
          `The engine catalog names the fence tag ${JSON.stringify(tag)} for both ${JSON.stringify(named)} and ${JSON.stringify(engine.id)}`,
        );
      }
      tags.set(tag, engine.id);
    }
  }
  COMPOSED.set(catalog, tags);
  return tags;
}
