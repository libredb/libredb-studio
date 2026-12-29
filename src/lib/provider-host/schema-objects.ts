/**
 * The schema a host's server answers the embedded workspace's `onSchemaFetch` with (src/workspace/types.ts), read from
 * one provider as Studio's own connect-time schema reading reads it: `readSchema` in src/hooks/use-connection-manager.ts
 * and `POST /api/db/objects/inventory` behind it. The providers entry exports it as `readSchemaObjects`
 * (./library-admission), over the cached provider of a connection.
 *
 * `schemaObjects(provider)`:
 * 1. reads the provider's capabilities; a session that offers no object tree (`offersObjectTree`), or an engine that
 *    declares no relation kind (`relationKindIds`), is listed nothing after the open and answers no object, as
 *    standalone shows it;
 * 2. reads the containers: the root container on an engine with no container level, every listed container on an
 *    engine with one, and on an engine with two the schemas of the catalog the session is in where exactly one
 *    top-level container says so and it has schemas (#1402), otherwise every schema of every catalog
 *    (`enumerateContainers`); a container listed twice is read once (`dedupePaths`), as the inventory route reads it;
 * 3. scans each container for each relation kind it holds, with columns and their default SQL, through the inventory's
 *    own scan and bounds (`scanInventory` in src/lib/db/inventory-scan.ts), since the embedded Diff reads its current
 *    schema from `onSchemaFetch` and a migration writes a default from its SQL text;
 * 4. answers each object joined to its columns by path (`detailedObjects`), frozen. A read a bound cut answers what it
 *    read and logs the bound once at warn, as standalone's reading does.
 *
 * Each listing's and description's failure is the provider's own, answered as the read's rejection with no partial
 * answer. A provider from the providers entry answers each detail and a bound's sentence in its record's granted words,
 * so nothing here scrubs them again.
 *
 * Standalone's reading has one more arm, which this read has not: a server-level connection, which states catalog
 * sessions, reads the one database the user chose among the server's (#1530). A provider from the providers entry never
 * states catalog sessions and opens in the connection's own database, so the read has no server-level arm.
 */
import {
  type ContainerEnumeration,
  dedupePaths,
  enumerateContainers,
  enumerationOf,
  kindsByContainer,
  sessionDefaultContainer,
} from "@/lib/db/container-walk";
import { type DetailedObject, detailedObjects } from "@/lib/db/detailed-object";
import { scanInventory } from "@/lib/db/inventory-scan";
import { applicableKinds, containerDepth, declaredKinds, relationKindIds } from "@/lib/db/object-kinds";
import { type DatabaseProvider, type ObjectDetail, offersObjectTree, type ProviderCapabilities } from "@/lib/db/types";
import { logger } from "@/lib/logger";

/** The schema objects of `provider`'s connection; see the module's docblock. */
export async function schemaObjects(provider: DatabaseProvider): Promise<readonly DetailedObject[]> {
  const capabilities = provider.getCapabilities();
  if (!offersObjectTree(capabilities)) return Object.freeze([]);
  const relationIds = relationKindIds(capabilities);
  if (relationIds.length === 0) return Object.freeze([]);
  const relations = declaredKinds(capabilities).filter((kind) => relationIds.includes(kind.id));

  const enumerated = await schemaContainers(provider, capabilities);
  const kindsOf = kindsByContainer(enumerated);
  const pairs = dedupePaths(enumerated.containers).flatMap((container) =>
    applicableKinds(relations, kindsOf.get(JSON.stringify(container))).map((kind) => ({ container, kind: kind.id })),
  );
  const details: ObjectDetail[] = [];
  const scan = await scanInventory(provider, pairs, async ({ container, kind }, bound) => {
    const batch = await provider.describeObjects(container, kind, bound, { defaultSql: true });
    details.push(...batch.details);
    return batch.truncated;
  });
  if (scan.truncated !== undefined) {
    logger.warn("Object inventory truncated; objects beyond the limit are not listed", {
      route: "library/readSchemaObjects",
      limit: scan.truncated.limit,
      reason: scan.truncated.reason,
    });
  }
  return Object.freeze(detailedObjects(scan.objects, details));
}

/**
 * The containers the read scans, with the kinds each named: on an engine with two levels, the schemas of the
 * session-default catalog where the top level marks exactly one and it lists schemas, so a server of many catalogs is
 * not walked whole (`scopedContainers` in src/hooks/use-connection-manager.ts states the same rule); otherwise the
 * whole walk.
 */
async function schemaContainers(
  provider: DatabaseProvider,
  capabilities: ProviderCapabilities,
): Promise<ContainerEnumeration> {
  if (containerDepth(capabilities) === 2) {
    const catalog = sessionDefaultContainer(await provider.listContainers());
    if (catalog !== undefined) {
      const schemas = await provider.listContainers(catalog);
      if (schemas.length > 0) return enumerationOf(schemas);
    }
  }
  return await enumerateContainers({
    objectModel: capabilities,
    listContainers: (parent?: readonly string[]) =>
      parent === undefined ? provider.listContainers() : provider.listContainers(parent),
  });
}
