/**
 * The tree's reads on one session (Neo4j provider spec 4.1 to 4.3; revisions SR4, SR5, SR16, SR17): the behaviour of
 * the legacy `GraphBaseProvider`'s object surface at 99045ca7a, answered as the record's `objects.tree` call.
 *
 * A connection is one database (SR4), so the one container is that database, and every other container is refused
 * with a check of the package's own. A kind's listing is one catalog read; a count reports a listing the catalog's row
 * bound cut as a floor and a refused read as the kind's sentence; a detail is refused when a property or index read it
 * rests on was cut, since an object with fewer columns than it has would read as whole; a bulk describe names each cut
 * once. The property and index reads are kept for a minute and shared by concurrent callers (SR17); listing the
 * containers starts the tree's refresh, so it drops them.
 *
 * A listing the catalog cut answers the rows read: the tree's list answer has no field to say so.
 */
import type {
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { GraphClientError } from "./client";
import { Neo4jFailure, QueryError } from "./kinds";
import {
  columnsOf,
  GRAPH_OBJECT_KINDS,
  type GraphIndexRow,
  type GraphKindId,
  type GraphPropertyRow,
  indexesOf,
  parseGraphObjectSegment,
  toDatabaseObjects,
} from "./objects-model";
import { type CachedRead, clearCatalogCache, mapped, type Neo4jSession, providerError } from "./session";

/** How long a property or index read is kept before it is read again (SR17). */
const CATALOG_CACHE_MS = 60_000;

/** A listing the catalog's row bound cut, phrased to follow "counted from" (`KindCount.sampledFrom`). */
const CATALOG_CUT_SAMPLE = "one catalog read that stopped at its row bound";
/** The same cut as a bulk describe's own bound, joined after the caller's one when both bit. */
const CATALOG_CUT_REASON = "the catalog's listing stopped at its row bound";
/** A property read the row bound cut: any object's columns may be missing some, or all. */
const PROPERTY_CUT_REASON = "the catalog's property read stopped at its row bound";
/** An index read the row bound cut: any object's indexes may be missing some, or all. */
const INDEX_CUT_REASON = "the catalog's index read stopped at its row bound";
/** An index read the server refused for the user's privileges, followed by the server's words. */
const INDEX_REFUSED = "The index listing was refused for this user's privileges, so no index is shown";

const RELATION_ENTITY = { label: "NODE", relationship_type: "RELATIONSHIP" } as const;

const GRAPH_KIND_IDS: ReadonlySet<string> = new Set(GRAPH_OBJECT_KINDS.map((kind) => kind.id));

type PropertyRead = { readonly rows: readonly GraphPropertyRow[]; readonly truncated: boolean };
/** The index rows, or the sentence of a listing the server refused for the user's privileges. */
type IndexRead =
  | { readonly rows: readonly GraphIndexRow[]; readonly truncated: boolean }
  | { readonly refused: string };

/** The sentence of a bulk describe its caller bounded, as Studio's other providers word it. */
export function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/** The one container's database; any other container is refused, since another database is another connection (SR4). */
function databaseOf(session: Neo4jSession, container: readonly string[]): string {
  const { database } = session;
  if (container.length !== 1 || container[0] !== database) {
    throw new QueryError(
      `A Neo4j connection has one container, the database ${JSON.stringify(database)}; received ${JSON.stringify(container)}`,
    );
  }
  return database;
}

function graphKind(kind: string): GraphKindId {
  if (!GRAPH_KIND_IDS.has(kind)) throw new QueryError(`Neo4j has no object kind ${JSON.stringify(kind)}`);
  return kind as GraphKindId;
}

/** A refused catalog read's sentence; a defect is not a refusal and is thrown. */
function refusedReadMessage(error: unknown): string {
  const failure = providerError(error);
  if (failure instanceof Neo4jFailure) return failure.message;
  throw failure;
}

/** A read kept for `CATALOG_CACHE_MS` and shared by concurrent callers; a rejected one is evicted. */
function cached<T>(
  session: Neo4jSession,
  cache: Map<string, CachedRead<unknown>>,
  key: string,
  read: () => Promise<T>,
): Promise<T> {
  const now = session.now();
  const kept = cache.get(key) as CachedRead<T> | undefined;
  if (kept !== undefined && now - kept.readAt < CATALOG_CACHE_MS) return kept.value;
  const entry: CachedRead<T> = { value: mapped(read), readAt: now };
  cache.set(key, entry);
  entry.value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return entry.value;
}

function propertyRows(
  session: Neo4jSession,
  database: string,
  kind: "label" | "relationship_type",
): Promise<PropertyRead> {
  return cached(session, session.propertyCache, JSON.stringify([database, kind]), () =>
    session.engine.catalog.propertyRows(session.client, database, kind),
  );
}

/** Kept like any read, a refusal included, so a privilege granted since shows within the cache's minute. */
function indexRows(session: Neo4jSession, database: string): Promise<IndexRead> {
  return cached(session, session.indexCache, database, async (): Promise<IndexRead> => {
    try {
      return await session.engine.catalog.indexRows(session.client, database);
    } catch (error) {
      if (error instanceof GraphClientError && error.category === "forbidden") {
        return { refused: `${INDEX_REFUSED}: ${error.message}` };
      }
      throw error;
    }
  });
}

/**
 * Columns and indexes for a label or a relationship type; an index or a constraint has neither. `cuts` names each read
 * the catalog's row bound cut, so the caller reports it (SR16). An index read the server refused for the user's
 * privileges leaves the columns standing, its indexes unavailable.
 */
async function detailOf(
  session: Neo4jSession,
  database: string,
  path: readonly string[],
  kind: GraphKindId,
  name: string,
): Promise<{ detail: ObjectDetail; cuts: readonly string[] }> {
  if (kind !== "label" && kind !== "relationship_type") {
    return { detail: { path: [...path], columns: [], indexes: [], foreignKeys: [] }, cuts: [] };
  }
  const [properties, indexes] = await Promise.all([
    propertyRows(session, database, kind),
    indexRows(session, database),
  ]);
  return {
    detail: {
      path: [...path],
      columns: columnsOf(name, properties.rows),
      indexes:
        "refused" in indexes ? { unavailable: indexes.refused } : indexesOf(name, RELATION_ENTITY[kind], indexes.rows),
      foreignKeys: [],
    },
    cuts: [
      ...(properties.truncated ? [PROPERTY_CUT_REASON] : []),
      ...("truncated" in indexes && indexes.truncated ? [INDEX_CUT_REASON] : []),
    ],
  };
}

/** One listing per kind; a refused read is that kind's sentence, a cut one a floor (SR16). */
async function countObjects(
  session: Neo4jSession,
  container: readonly string[],
): Promise<Readonly<Record<string, KindCount>>> {
  const database = databaseOf(session, container);
  const counts = await Promise.all(
    GRAPH_OBJECT_KINDS.map(async ({ id }): Promise<[string, KindCount]> => {
      try {
        const { entries, truncated } = await session.engine.catalog.listKind(
          session.client,
          database,
          id as GraphKindId,
        );
        const count = new Set(entries.map((entry) => entry.name)).size;
        return [id, truncated ? { count, sampledFrom: CATALOG_CUT_SAMPLE } : { count }];
      } catch (error) {
        return [id, { unavailable: refusedReadMessage(error) }];
      }
    }),
  );
  return Object.fromEntries(counts);
}

async function listObjects(
  session: Neo4jSession,
  container: readonly string[],
  kind: string,
): Promise<readonly DatabaseObject[]> {
  const id = graphKind(kind);
  const database = databaseOf(session, container);
  const { entries } = await mapped(() => session.engine.catalog.listKind(session.client, database, id));
  return toDatabaseObjects(container, id, entries);
}

async function describeObject(session: Neo4jSession, path: readonly string[], kind: string): Promise<ObjectDetail> {
  const id = graphKind(kind);
  const database = databaseOf(session, path.slice(0, -1));
  const segment = path[path.length - 1] as string;
  const parsed = parseGraphObjectSegment(segment);
  if (parsed === undefined || parsed.kind !== id) {
    throw new QueryError(`${JSON.stringify(segment)} does not address a ${kind}`);
  }
  const { detail, cuts } = await detailOf(session, database, path, id, parsed.name);
  // The object detail has no truncation form, so a detail a cut read may have shortened is refused rather than
  // answered as an object with fewer columns or indexes than it has (SR16).
  if (cuts.length > 0) {
    throw new QueryError(
      `The columns and indexes of ${JSON.stringify(segment)} cannot be listed whole: ${cuts.join("; ")}.`,
    );
  }
  return detail;
}

/** One listing, then every object from one read of each catalog call (the cache shares them). */
async function describeObjects(
  session: Neo4jSession,
  container: readonly string[],
  kind: string,
  limit: number | undefined,
): Promise<ObjectDetailBatch> {
  const id = graphKind(kind);
  const database = databaseOf(session, container);
  const listing = await mapped(() => session.engine.catalog.listKind(session.client, database, id));
  const objects = toDatabaseObjects(container, id, listing.entries);
  const kept = limit === undefined ? objects : objects.slice(0, limit);
  const described = await Promise.all(kept.map((object) => detailOf(session, database, object.path, id, object.name)));
  const details = described.map(({ detail }) => detail);
  const reasons = [
    ...(kept.length < objects.length ? [callerBoundTruncationReason(limit as number)] : []),
    ...(listing.truncated ? [CATALOG_CUT_REASON] : []),
    // Every object is read from the same cached reads, so a cut is named once, not per object.
    ...new Set(described.flatMap(({ cuts }) => cuts)),
  ];
  return reasons.length === 0
    ? { details }
    : { details, truncated: { limit: details.length, reason: reasons.join("; ") } };
}

/** The record's `objects.tree` call on one session, by the request's action. */
export async function neo4jTree(session: Neo4jSession, request: TreeRequest): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers": {
      // The one database (SR4); listing it starts the tree's refresh, so the catalog cache is dropped.
      if (request.parent !== undefined && request.parent.length > 0) return { containers: [] };
      clearCatalogCache(session);
      return {
        containers: [{ path: [session.database], name: session.database, level: 0, isSessionDefault: true }],
      };
    }
    case "count":
      return { counts: await countObjects(session, request.container) };
    case "list":
      return { objects: await listObjects(session, request.container, request.kind) };
    case "describe":
      return { detail: await describeObject(session, request.path, request.kind) };
    case "describeMany":
      return describeObjects(session, request.container, request.kind, request.limit);
  }
}
