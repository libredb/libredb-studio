/**
 * BigQuery's object surface: datasets -> tables / views, read over REST (free, no bytes scanned), with the project's
 * region INFORMATION_SCHEMA catalog read once and cached for every listing, count and bulk column read.
 *
 * One `BigQueryCatalog` per session holds the session's catalog and table listings; the open builds it and the close,
 * or a statement that changes the schema, drops what it holds. The declared model (one level, Dataset; tables, views
 * and materialized views) is the manifest's `objects`, which Studio's host reads; the reads here check a request
 * against it in the legacy provider's words, since Studio's host does not read a describe's object path.
 *
 * A copy of the legacy provider's object surface (src/lib/db/providers/sql/bigquery/index.ts at 99045ca7a), its
 * caches, deadlines and fallbacks unchanged: the legacy read its model through Studio's shared shape checks and raised
 * Studio's query error; this reads the manifest's model and raises the package's own, in the sentences Studio's checks
 * wrote for it.
 */
import type {
  Container,
  ColumnSchema,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
} from "@libredb/provider-sdk/calls";
import type { ObjectKind, ObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import manifest from "../libredb-provider.json" with { type: "json" };
import { QueryError } from "./errors";
import type { BigQueryField, BigQueryTableRef, BigQueryTransport } from "./transport";

/** The time a request gets beyond the timeout it was given, so the server's own timeout answers first. */
export const CLIENT_GRACE_MS = 5_000;
export const CATALOG_TIMEOUT_MS = 30_000;
// The inventory lists each dataset once per kind and again per bulk read; one REST listing serves them all.
const TABLE_LIST_TTL_MS = 30_000;
const DESCRIBE_CONCURRENCY = 8;
const CATALOG_TTL_MS = 5 * 60_000;
/** A catalog no region could be read for: kept shorter, but kept, since every retry bills two 10 MB jobs per region. */
const NULL_CATALOG_TTL_MS = 60_000;
/** A mutable object so a test can lower the cap; a region that reaches it is treated as unread, never truncated. */
export const catalogLimits = { maxRows: 2_000_000 };

/** The object model the manifest states, which the host reads: one level, Dataset, and three relation kinds. */
const OBJECT_MODEL = manifest.engines[0].objects as ObjectModel;

/**
 * Every table and column of the project, read with two INFORMATION_SCHEMA queries per region.
 * `tables` holds only the datasets of regions that were read in full; any other dataset is answered over REST.
 */
interface Catalog {
  readonly tables: ReadonlyMap<string, BigQueryTableRef[]>;
  readonly columns: ReadonlyMap<string, ColumnSchema[]>;
}

/** A GoogleSQL identifier: backticks, with a backslash and a backtick escaped by a backslash. */
export function bigQueryIdentifier(identifier: string): string {
  return `\`${identifier.replace(/\\/g, "\\\\").replace(/`/g, "\\`")}\``;
}

/** A signal that aborts `ms` plus the client grace from now. */
export function deadline(ms: number): AbortSignal {
  return AbortSignal.timeout(ms + CLIENT_GRACE_MS);
}

const tableKey = (dataset: string, table: string) => `${dataset}\u0000${table}`;

/** REST `tables.list` type -> declared kind. TABLE also covers EXTERNAL, SNAPSHOT and CLONE. */
function kindOf(restType: string): string {
  if (restType === "VIEW") return "view";
  if (restType === "MATERIALIZED_VIEW") return "materialized_view";
  return "table";
}

/** The promise, or the signal's reason once it aborts first; the listener is removed when either settles. */
function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** `tables.get` uses legacy type names; INFORMATION_SCHEMA uses these. */
const LEGACY_TYPES: Readonly<Record<string, string>> = { INTEGER: "INT64", FLOAT: "FLOAT64", BOOLEAN: "BOOL" };

/** A field's GoogleSQL type: a record as STRUCT<...> of its fields, a repeated field as ARRAY<...>. */
export function columnType(field: BigQueryField): string {
  const base =
    field.fields && field.fields.length > 0
      ? `STRUCT<${field.fields.map((f) => `${f.name} ${columnType(f)}`).join(", ")}>`
      : (LEGACY_TYPES[field.type] ?? field.type);
  return field.mode === "REPEATED" ? `ARRAY<${base}>` : base;
}

/**
 * The truncation sentence of a bulk column read the caller bounded: a copy of Studio's own sentence for a caller's
 * bound, which a package imports nothing of Studio to reach.
 */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/** The declared kind `kind`, or the refusal of one the model does not state. */
function requireKind(kind: string): ObjectKind {
  const spec = OBJECT_MODEL.objectKinds.find((candidate) => candidate.id === kind);
  if (spec === undefined) throw new QueryError(`BigQuery declares no object kind "${kind}"`);
  return spec;
}

/** The levels' labels in lower case, as Studio's shared shape checks spelled a BigQuery shape. */
const levelNames = () => OBJECT_MODEL.containerLevels.map((level) => level.label.toLowerCase());

/** The one dataset a container path names, or the refusal of a path of another depth. */
function datasetOf(container: readonly string[]): string {
  const levels = levelNames();
  if (container.length !== levels.length) {
    throw new QueryError(`A BigQuery container path is [${levels.join(", ")}], received ${JSON.stringify(container)}`);
  }
  return container[0];
}

/** The refusal of an object path that is not a dataset and a name; no BigQuery kind is attached to another. */
function assertObjectPath(kind: string, path: readonly string[]): void {
  const shape = [...levelNames(), "name"];
  if (path.length === shape.length) return;
  throw new QueryError(`A BigQuery "${kind}" path is [${shape.join(", ")}], received ${JSON.stringify(path)}`);
}

/**
 * The object surface of one session: its project, its default dataset, its transport and its caches. Every read is
 * bounded by a deadline of its own (CATALOG_TIMEOUT_MS plus the client grace), since a catalog or a listing one read
 * starts serves every read that follows within its TTL; an error a read raises is the transport's own, which the
 * record maps at its edge.
 */
export class BigQueryCatalog {
  private readonly tableLists = new Map<string, { at: number; tables: Promise<BigQueryTableRef[]> }>();
  private catalogCache: { at: number; ttl: number; catalog: Promise<Catalog | null> } | null = null;

  constructor(
    private readonly transport: BigQueryTransport,
    private readonly project: string,
    private readonly defaultDataset: string | undefined,
  ) {}

  /** Drops the catalog and every table listing: a statement changed the schema, or the session closed. */
  invalidate(): void {
    this.catalogCache = null;
    this.tableLists.clear();
  }

  /**
   * The project's catalog, or null when no region could be read (REST answers instead). Metadata queries bill the 10 MB
   * minimum each, so it is cached rather than read per dataset; a null for a shorter time.
   */
  private readCatalog(): Promise<Catalog | null> {
    if (this.catalogCache && Date.now() - this.catalogCache.at < this.catalogCache.ttl)
      return this.catalogCache.catalog;
    const catalog = this.loadCatalog().catch(() => null);
    const entry = { at: Date.now(), ttl: CATALOG_TTL_MS, catalog };
    this.catalogCache = entry;
    void catalog.then((loaded) => {
      if (!loaded) entry.ttl = NULL_CATALOG_TTL_MS;
    });
    return catalog;
  }

  private async loadCatalog(): Promise<Catalog | null> {
    const transport = this.transport;
    const signal = deadline(CATALOG_TIMEOUT_MS * 4);
    const datasets = await transport.listDatasets(signal);
    const tables = new Map<string, BigQueryTableRef[]>();
    const columns = new Map<string, ColumnSchema[]>();
    const project = bigQueryIdentifier(this.project);
    const cap = catalogLimits.maxRows;
    // ponytail: the transport stops paging at cap + 1 rows, so an over-cap region decodes up to 2M rows before it is
    // dropped; a smaller per-location cap would trade that memory for catalogs of large projects.
    const read = async (sql: string) => {
      const result = await transport.query(sql, { jobTimeoutMs: CATALOG_TIMEOUT_MS * 4, maxRows: cap + 1, signal });
      if (result.rows.length > cap) throw new QueryError("INFORMATION_SCHEMA read exceeds the catalog row cap");
      return result.rows;
    };

    const locations = [...new Set(datasets.flatMap((d) => (d.location ? [d.location.toLowerCase()] : [])))];
    const outcomes = await Promise.all(
      locations.map(async (location) => {
        const schema = `${project}.${bigQueryIdentifier(`region-${location}`)}.INFORMATION_SCHEMA`;
        try {
          const [tableRows, columnRows] = await Promise.all([
            read(`SELECT table_schema, table_name, table_type FROM ${schema}.TABLES`),
            read(
              `SELECT table_schema, table_name, column_name, data_type, is_nullable FROM ${schema}.COLUMNS ` +
                "ORDER BY table_schema, table_name, ordinal_position",
            ),
          ]);
          for (const d of datasets) if (d.location?.toLowerCase() === location) tables.set(d.id, []);
          for (const row of tableRows) {
            const dataset = String(row.table_schema);
            const list = tables.get(dataset) ?? [];
            list.push({ id: String(row.table_name), type: String(row.table_type).replace(/ /g, "_") });
            tables.set(dataset, list);
          }
          for (const row of columnRows) {
            const key = tableKey(String(row.table_schema), String(row.table_name));
            const list = columns.get(key) ?? [];
            list.push({
              name: String(row.column_name),
              type: String(row.data_type),
              nullable: row.is_nullable === "YES",
              isPrimary: false,
            });
            columns.set(key, list);
          }
          return true;
        } catch {
          return false;
        }
      }),
    );
    return outcomes.some(Boolean) ? { tables, columns } : null;
  }

  /**
   * The tables of `dataset`: a listing cached within its TTL, else the catalog's, else one REST listing shared by
   * every concurrent caller. `signal` ends this caller's wait only.
   */
  async listTables(dataset: string, signal: AbortSignal): Promise<BigQueryTableRef[]> {
    const cached = () => {
      const hit = this.tableLists.get(dataset);
      return hit && Date.now() - hit.at < TABLE_LIST_TTL_MS ? hit.tables : undefined;
    };
    const early = cached();
    if (early) return raceSignal(early, signal);
    const known = (await raceSignal(this.readCatalog(), signal))?.tables.get(dataset);
    if (known) return known;
    // A concurrent caller may have started the listing while this one read the catalog.
    let tables = cached();
    if (!tables) {
      // Shared by concurrent callers, so it runs on its own deadline: one caller's abort must not fail the others.
      tables = this.transport.listTables(dataset, deadline(CATALOG_TIMEOUT_MS));
      this.tableLists.set(dataset, { at: Date.now(), tables });
      tables.catch(() => this.tableLists.delete(dataset));
    }
    return raceSignal(tables, signal);
  }

  /** The project's datasets, the connection's default marked; a parent names no deeper level, so it lists nothing. */
  async listContainers(parent?: readonly string[]): Promise<Container[]> {
    if (parent !== undefined && parent.length > 0) return [];
    const datasets = await this.transport.listDatasets(deadline(CATALOG_TIMEOUT_MS));
    return datasets
      .map((d) => d.id)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((id) => ({ path: [id], name: id, level: 0, isSessionDefault: id === this.defaultDataset }));
  }

  /** Each kind's count in the dataset; a listing that failed makes every kind unavailable, with its reason. */
  async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    const dataset = datasetOf(container);
    const kinds = OBJECT_MODEL.objectKinds;
    try {
      const tables = await this.listTables(dataset, deadline(CATALOG_TIMEOUT_MS));
      const counts: Record<string, KindCount> = Object.fromEntries(kinds.map((k) => [k.id, { count: 0 }]));
      for (const t of tables) {
        const kind = kindOf(t.type);
        counts[kind] = { count: (counts[kind] as { count: number }).count + 1 };
      }
      return counts;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return Object.fromEntries(kinds.map((k) => [k.id, { unavailable: reason }]));
    }
  }

  async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    requireKind(kind);
    const dataset = datasetOf(container);
    const tables = await this.listTables(dataset, deadline(CATALOG_TIMEOUT_MS));
    return tables
      .filter((t) => kindOf(t.type) === kind)
      .map((t) => ({ path: [dataset, t.id], name: t.id, kind }))
      .sort((a, b) => comparePaths(a.path, b.path));
  }

  async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    requireKind(kind);
    assertObjectPath(kind, path);
    const table = await this.transport.getTable(path[0], path[1], deadline(CATALOG_TIMEOUT_MS));
    return {
      path: [...path],
      columns: table.fields.map((f) => ({
        name: f.name,
        type: columnType(f),
        nullable: f.mode !== "REQUIRED",
        isPrimary: false,
      })),
      indexes: [],
      foreignKeys: [],
    };
  }

  async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new QueryError(`A BigQuery bulk column read limit must be a positive whole number, received ${limit}`);
    }
    const objects = await this.listObjects(container, kind);
    const truncated = limit !== undefined && objects.length > limit;
    const targets = truncated ? objects.slice(0, limit) : objects;
    const bound = (details: ObjectDetail[]): ObjectDetailBatch =>
      truncated ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };

    const catalog = await this.readCatalog();
    if (catalog?.tables.has(container[0])) {
      return bound(
        targets.map((o) => ({
          path: [...o.path],
          columns: catalog.columns.get(tableKey(o.path[0], o.path[1])) ?? [],
          indexes: [],
          foreignKeys: [],
        })),
      );
    }

    // A table that cannot be read (permission, dropped since the listing, rate limit) loses its columns, not the whole
    // inventory: the route reads datasets sequentially and one throw would leave the editor with no schema at all.
    const details: ObjectDetail[] = new Array(targets.length);
    let next = 0;
    const worker = async () => {
      while (next < targets.length) {
        const index = next++;
        const object = targets[index];
        // oxlint-disable-next-line no-await-in-loop -- each worker reads its next table in turn.
        details[index] = await this.describeObject(object.path, kind).catch(() => ({
          path: [...object.path],
          columns: [],
          indexes: [],
          foreignKeys: [],
        }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(DESCRIBE_CONCURRENCY, targets.length) }, worker));
    return bound(details);
  }
}
