import { NextRequest } from "next/server";
import {
  assertContainerAddress,
  dedupePaths,
  handleObjectRequest,
  INVENTORY_LIMIT,
  INVENTORY_PAIR_LIMIT,
  INVENTORY_TRUNCATION_REASON,
  ObjectRouteError,
  optionalBoolean,
  optionalContainerList,
  optionalStringArray,
  PAIR_TRUNCATION_REASON,
  resolveKinds,
  type ObjectInventory,
} from "@/lib/api/object-route";
import { objectTree } from "@/lib/api/object-tree";
import {
  type ContainerEnumeration,
  type ContainerSource,
  describeNamedContainers,
  enumerateContainers,
  kindsByContainer,
  namedContainerListings,
} from "@/lib/db/container-walk";
import { assertNotWholeServer } from "@/lib/db/catalog-scope";
import { applicableKinds } from "@/lib/db/object-kinds";
import { providerSentence, scrubObjectDetail } from "@/lib/db/operations/provider-text";
import type { DatabaseObject, ObjectDetail } from "@/lib/db/types";

export const dynamic = "force-dynamic";

/**
 * The bulk inventory the agent, the diagram and the schema diff read (#789).
 *
 * A separate surface from the tree on purpose: conflating the two is what made a user browsing
 * 43,512 objects pay for the complete inventory only the agent wanted.
 *
 * Both limits are constants in `src/lib/api/object-route.ts` and neither is a caller parameter, so
 * no caller can ask for an unbounded read, and `truncated` is part of the contract rather than a
 * courtesy: a saturated slice handed over as a complete inventory makes its reader treat a missing
 * table as an absent one, which is the class of defect #414 measured against the agent.
 *
 * WHAT IS AND IS NOT BOUNDED, precisely, because an earlier version of this comment overstated it.
 * Bounded: the number of listings issued (`INVENTORY_PAIR_LIMIT`) and the number of objects
 * returned (`INVENTORY_LIMIT`).
 *
 * NOT bounded, and there are two of them. One listing: the loop awaits the whole array
 * `listObjects` answers before it can truncate anything, so a single kind holding 43,000 objects is
 * fully materialised in the provider and in this process whatever these limits say. Bounding that
 * needs a limit argument on the provider method itself, which is not something this route can do
 * from the outside; it is Task 24's open item, alongside bulk column reading.
 *
 * And the CONTAINER ENUMERATION, which neither limit reaches. `enumerateContainers` walks every
 * level before the first pair exists: one `listContainers()` at the top, then one call per parent
 * at every level below, so a two-level engine with 5,000 catalogs issues 5,001 round trips and only
 * then meets `INVENTORY_PAIR_LIMIT`. The pair limit truncates the SCAN, never the walk. Bounding
 * the walk belongs in `container-walk.ts`, which the agent's grounding inventory shares, so it is
 * one decision for both readers rather than a cap invented here. Filed rather than guessed at (#789).
 *
 * Named containers do not walk, but on an engine that declares `containersNameKinds` they cost one
 * `listContainers` call per distinct parent, before the first pair exists, because the kinds a
 * container holds are the provider's answer. That is one call on an engine with one container level.
 * Below that the count is the body's to choose, so it IS bounded: a body whose named containers sit
 * under more parents than `INVENTORY_PAIR_LIMIT` is refused before any listing, since a scan that
 * long would be cut by the pair limit anyway.
 *
 * `includeColumns` is back, and it is a DIFFERENT read from the one that was removed. The first
 * spelling called `describeObject` once per object, up to 5000 sequential round trips, and was
 * taken out as an N+1 this epic should not ship. This one calls `describeObjects` once per
 * container-and-kind PAIR: the same pairs the listing loop already walks, bounded by the same
 * `INVENTORY_PAIR_LIMIT`, so asking for columns at most doubles the round trips rather than
 * multiplying them by the object count. It exists because the flat schema reading that used to
 * carry columns is gone, and the object browser, the diagram, the docs page and the schema diff
 * all draw columns.
 *
 * The per-read bound handed to `describeObjects` is what is left of the object budget, so a
 * provider cannot return more detail than this route is willing to carry, and a provider that
 * bounded its own read says so in its own `truncated` - which is joined into this answer, because
 * a short column read is exactly as much a bounded inventory as a short listing.
 *
 * `includeDefaultSql` is the one read here that is NOT bounded by the pair count (#1031). It asks
 * each `describeObjects` for `defaultSql`, which on one shipped engine is one `SHOW CREATE TABLE` per table with
 * a default, because that catalog spells a default as a value rather than as SQL. SchemaDiff asks,
 * since a migration pastes the text and a snapshot must capture it when taken; every other reader
 * does not, and gets exactly the call it got before. It needs `includeColumns`, since the text is
 * carried on the columns, and asking for it alone is a caller mistake rather than a silent no-op.
 *
 * Every read of the inventory, each container listing of the walk, each object listing and each
 * bulk read, is a host core tree call (`objectTree`, src/lib/api/object-tree.ts) under a deadline of
 * its own, the statement timeout plus ten seconds from that read's start, and not one deadline for
 * the request: the whole walk is a sum of round trips that grows with the server's distance, so one
 * deadline for it would cut an inventory that answers. The request's signal ends the walk at its
 * next read.
 *
 * Every read of the inventory runs on the record's metadata session (`{ reads: "tree" }`), a provider package's
 * through its package, beside the editor's, so it never waits for the editor's statements, except on a connection that
 * serves one session (docs/providers/CONTRACT.md, clause C-66).
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/objects/inventory",
    async (target, body, ctx): Promise<ObjectInventory> => {
      const tree = objectTree(target, req.signal, ctx.route);
      const kinds = resolveKinds(tree.objectModel, ctx.engine.id, optionalStringArray(body, "kinds"));
      const named = optionalContainerList(body, "containers");
      named?.forEach((container) => assertContainerAddress(tree.objectModel, ctx.engine.id, "containers", container));

      // Deduplicated before the fan-out is built, not after: a repeated container costs one full
      // listing round trip per kind, and a body may name the same one any number of times.
      //
      // The enumeration also answers which container the SESSION is in, off the same walk and at
      // no extra round trip. A body that NAMED its containers skips the walk, so there is no
      // default to report and none is invented (#789). On an engine whose containers name their
      // kinds, the named ones are still asked of the provider, because which kinds a container
      // holds is the provider's answer: a caller naming a cluster's cluster-scoped container must
      // not have its namespaced kinds listed there. See `namedEnumeration`.
      if (named === undefined) assertNotWholeServer(target);
      const enumerated =
        named === undefined ? await enumerateContainers(tree) : await namedEnumeration(tree, dedupePaths(named));
      const containers = dedupePaths(enumerated.containers);
      const kindsOf = kindsByContainer(enumerated);
      const { listObjects } = tree;

      // Flattened to one loop so each limit is checked in one place. Nested loops would need a label
      // to leave both, and the outer check would otherwise re-enter for every later container.
      //
      // The scan below is sequential on purpose, and its awaits say so where they stand: a
      // `Promise.all` would take one pool client per pair, and it could not stop at either limit,
      // which is the whole point of the bounds.
      const pairs = containers.flatMap((container) =>
        applicableKinds(kinds, kindsOf.get(JSON.stringify(container))).map((kind) => ({ container, kind: kind.id })),
      );
      const scanned = pairs.slice(0, INVENTORY_PAIR_LIMIT);

      // Reported the same way an object overflow is, rather than as a 400, and the choice matters for
      // the enumerated case: an engine that genuinely has more containers than this is not a caller
      // mistake, and refusing to answer it at all is worse than answering part of it and saying so.
      // One answer shape for "this inventory is incomplete" is also the only thing its reader, the
      // agent, has to handle.
      const pairBound: ObjectInventory["truncated"] =
        pairs.length > scanned.length ? { limit: INVENTORY_PAIR_LIMIT, reason: PAIR_TRUNCATION_REASON } : undefined;
      /** Set when the object budget ran out, which is the bound the caller can see for itself. */
      let objectBound: ObjectInventory["truncated"];
      /** The provider's own bound on a column read, in the provider's own words. */
      let columnBound: ObjectInventory["truncated"];

      const includeColumns = optionalBoolean(body, "includeColumns");
      const includeDefaultSql = optionalBoolean(body, "includeDefaultSql");
      if (includeDefaultSql && !includeColumns) {
        throw new ObjectRouteError(
          '"includeDefaultSql" needs "includeColumns": default SQL is carried on the columns',
          400,
        );
      }
      const { describeObjects } = tree;

      const objects: DatabaseObject[] = [];
      const details: ObjectDetail[] = [];
      for (const pair of scanned) {
        if (objects.length >= INVENTORY_LIMIT) {
          objectBound = { limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON };
          break;
        }
        const before = objects.length;
        // oxlint-disable-next-line no-await-in-loop -- one pair at a time, so the scan stops at either limit.
        for (const object of await listObjects(pair.container, pair.kind)) {
          if (objects.length >= INVENTORY_LIMIT) {
            objectBound = { limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON };
            break;
          }
          objects.push(object);
        }
        // Only for a pair that actually named something, and bounded by what is left of the object
        // budget: describing a folder this read already had to cut short would buy columns for
        // objects the caller is not being given.
        if (includeColumns && objects.length > before) {
          const bound = objects.length - before;
          // oxlint-disable-next-line no-await-in-loop -- its bound is what this pair took of the object budget.
          const batch = await (includeDefaultSql
            ? describeObjects(pair.container, pair.kind, bound, { defaultSql: true })
            : describeObjects(pair.container, pair.kind, bound));
          details.push(...batch.details.map((detail) => scrubObjectDetail(ctx.words, detail)));
          // The provider's own bound, kept in the provider's own words as each detail's index sentence is:
          // through the connection's scrub where the record grants them, Studio's sentence where it does not. It is reported even when the listing above fitted,
          // because a complete list of objects whose columns were cut is still an incomplete answer,
          // and a reader that trusted it would read a missing column as an absent one. The LAST one wins among column bounds: they are all the same statement about
          // the same read, and only the precedence below decides whether any of them is reported.
          if (batch.truncated !== undefined) {
            columnBound = {
              limit: batch.truncated.limit,
              reason: providerSentence(ctx.words, batch.truncated.reason),
            };
          }
        }
      }

      /**
       * Which bound is REPORTED when more than one bit, in one expression rather than by whichever
       * assignment ran last (#789).
       *
       * A missing OBJECT outranks a missing COLUMN, and the reason is what the reader does with the
       * answer: the agent treats an object it was not shown as an object the database does not hold
       * (#414), while a short column read still names every object it holds. So the object limit
       * first, because it is the one the caller can see reflected in `objects.length`; then the pair
       * limit, which also means objects are missing, whole containers and kinds of them; then the
       * provider's own column bound, which costs columns only.
       *
       * Either way the answer says the inventory is incomplete, which is the one thing a reader must
       * act on; the precedence decides only which sentence explains it.
       */
      const truncated = objectBound ?? pairBound ?? columnBound;

      // `truncated` is reported when a limit lands exactly on a boundary with work still unread: what
      // was not scanned cannot be claimed as absent, and over-reporting incompleteness is the only
      // safe direction here. Both optional fields are SPREAD rather than assigned `undefined`, since
      // an omitted key and an explicit `undefined` are the same bytes on the wire and a reader
      // testing `"defaultContainer" in body` must see the absence.
      const { defaultContainer } = enumerated;
      return {
        objects,
        ...(includeColumns ? { details } : {}),
        ...(truncated === undefined ? {} : { truncated }),
        ...(defaultContainer === undefined ? {} : { defaultContainer }),
      };
    },
    { reads: "tree" },
  );
}

/**
 * The containers a body NAMED, with the kinds the provider answers for each, refusing one its listing
 * does not hold.
 *
 * Only an engine that declares `containersNameKinds` is asked, and only it can have such a container:
 * reading one for every kind would pair it with kinds it may not hold, the provider refuses an
 * inapplicable pair with a sentence, and that refusal would end the whole inventory. So the caller is
 * told before any listing, in a sentence naming what it sent. The paths arrive deduplicated, and the
 * sentence echoes the first few of them and counts the rest, so a large body never comes back whole.
 * The listings are read from `source`, the request's object tree, and counted from its object model.
 */
async function namedEnumeration(
  source: ContainerSource,
  named: readonly (readonly string[])[],
): Promise<ContainerEnumeration> {
  const listings = namedContainerListings(source, named);
  if (listings > INVENTORY_PAIR_LIMIT) {
    throw new ObjectRouteError(
      `"containers" names containers under ${listings} parents, and the kinds each holds take one container ` +
        `listing per parent, more than the ${INVENTORY_PAIR_LIMIT} one inventory may issue; name fewer containers`,
      400,
    );
  }
  const { enumeration, unlisted } = await describeNamedContainers(source, named);
  if (unlisted.length > 0) {
    const shown = unlisted.slice(0, UNLISTED_ECHO_LIMIT);
    const more = unlisted.length - shown.length;
    throw new ObjectRouteError(
      `"containers" names ${JSON.stringify(shown)}${more > 0 ? ` and ${more} more` : ""}, which the provider's ` +
        "container listing does not hold, so the kinds held there are unknown; name containers the containers route lists",
      400,
    );
  }
  return enumeration;
}

/** How many unlisted named containers a refusal names before it only counts the rest. */
const UNLISTED_ECHO_LIMIT = 5;
