/**
 * Apache Druid's plan, in its explain format `druid-native`: the two functions its manifest names under `editor.plan`,
 * served in the record's function table (`DRUID_FUNCTIONS`, ./overlay), which Studio's server calls to build the
 * statement that asks a plan and to draw the plan from the rows it answered. Moved from Studio's `druid-native` explain
 * strategy with its readings unchanged.
 *
 * Druid's `EXPLAIN PLAN FOR` never executes the statement, so a plan asked as an estimate and one asked as an analyze
 * are built alike, and the manifest asks one beside a run (`background`).
 *
 * The statement's leading keyword is read under the SDK's default grammar, as Studio's strategy read it, and the
 * grammar handed is not read. Measured over Studio's plan statement corpus of 342 texts (2026-12-08): the two readings
 * differ on 40 texts. In the order Studio's route reads a request (one statement, then its own reading of the leading
 * keyword under the engine's grammar, then this function), 9 requests are answered differently: the texts led by a
 * `//` line comment, which Druid's grammar reads as a comment and the default one does not, are declined here where
 * Druid's grammar reads a SELECT.
 */
import type { PlanRenderFunction, PlanStatementFunction } from "@libredb/provider-sdk/calls";
import { isPlanRecord as isRecord, type Plan, type PlanNodeDraft } from "@libredb/provider-sdk/plan";
import { classifySelectPrefix } from "@libredb/provider-sdk/sql";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";

/** The explain format the manifest states (`editor.explainFormat`), the one format these functions read. */
const FORMAT = "druid-native";

/** @throws {TypeError} Naming the format, for a format other than the one the manifest states. */
function assertFormat(format: string): void {
  if (format !== FORMAT) {
    throw new TypeError(`Druid's plan functions read the explain format ${FORMAT}, not ${format}`);
  }
}

/**
 * Druid's EXPLAIN is a statement prefix, not a modifier with options, and it never
 * executes the statement. A trailing semicolon survives untouched:
 * `EXPLAIN PLAN FOR SELECT 1 AS c1;` is live-verified as accepted.
 */
const EXPLAIN_PREFIX = "EXPLAIN PLAN FOR ";

/**
 * The single result row carries three columns and every one of them is JSON *text*,
 * not JSON: the envelope parse leaves three escaped blobs behind and each needs a
 * second parse. Names are upper case on the wire.
 */
const EXPLAIN_COLUMNS = { plan: "PLAN", resources: "RESOURCES", attributes: "ATTRIBUTES" } as const;

/**
 * How many wrapper layers toPlanEntries peels before giving up. The deepest
 * legitimate chain is three hops - stored JSON text, the { plan } member, then the
 * entry array - so the extra layer only keeps a pathological chain from looping.
 */
const MAX_UNWRAP_DEPTH = 4;

/**
 * How deep the query -> dataSource -> query recursion may go. The deepest live plan
 * is three dataSource hops (a join whose right leg is a subquery over a table), so
 * this is far past anything real and fires only on a shape that nests without end.
 */
const MAX_PLAN_DEPTH = 32;

/** What the tree says where MAX_PLAN_DEPTH stopped it, so truncation is visible rather than silent. */
const TRUNCATED_LABEL = "plan truncated: nesting limit reached";

/** Stands in for a `type` Druid did not send at all; an unrecognised type labels itself. */
const UNKNOWN_TYPE = "unknown";

/**
 * The dataSource discriminators Druid emits. Anything absent from this list renders
 * as a leaf named by its own type rather than being dropped - Druid adds dataSource
 * types between releases, and a dropped node would make the tree quietly lie about
 * what runs.
 */
const DATA_SOURCE = {
  table: "table",
  query: "query",
  join: "join",
  union: "union",
  lookup: "lookup",
  inline: "inline",
  external: "external",
} as const;

/**
 * One entry of the PLAN array: `query` is the native query Druid will run, and
 * `signature`/`columnMappings` describe the output shape rather than the operator
 * tree, so only `query` is walked.
 */
interface DruidNativeQuery {
  queryType: string;
  [key: string]: unknown;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNativeQuery(value: unknown): value is DruidNativeQuery {
  return isRecord(value) && typeof value.queryType === "string";
}

/**
 * The statement that asks Druid's plan of `statement`: `EXPLAIN PLAN FOR` in front of it in both modes, or a decline
 * with no sentence where the statement is no SELECT under the SDK's default grammar; the grammar handed is not read.
 *
 * @throws {TypeError} For a format other than `druid-native`.
 */
export const planStatement: PlanStatementFunction = (format, statement) => {
  assertFormat(format);
  const built = buildSql(statement);
  return built === null ? { declined: null } : { statement: built };
};

/**
 * The plan drawn from the rows Druid's EXPLAIN answered: the native query tree of its `PLAN` column, with the columns
 * it read as the raw value; null for rows that hold no Druid plan.
 *
 * @throws {TypeError} For a format other than `druid-native`.
 */
export const renderPlan: PlanRenderFunction = (format, rows) => {
  assertFormat(format);
  return toPlan(extractPlan(rows));
};

// Druid's EXPLAIN never executes the statement, so there is nothing different to
// build for analyze. Declining that mode would disable the feature instead of
// narrowing it - the direct Explain action always asks with mode "analyze"
// (`useQueryExecution` in Studio's use-query-execution.ts), and the server declines it when the function declines -
// so both modes return the same plan, as SQLite's and Couchbase's plan statement functions do.
function buildSql(sql: string): string | null {
  // Druid's EXPLAIN never executes the statement, and its SQL cannot write at all
  // on this endpoint, so classification alone is the whole policy here. A CTE and a SELECT behind a comment were
  // both live-verified as accepted on Apache Druid 37 through this prefix.
  if (classifySelectPrefix(sql) === null) return null;
  return `${EXPLAIN_PREFIX}${sql}`;
}

/**
 * The plan columns are JSON TEXT inside an already-parsed body, so this is a second,
 * independent parse - and a second, independent chance to round a 64-bit integer.
 *
 * The transport's pass over the outer body cannot help here: relative to that body
 * the plan is a string literal, so its digits are correctly left alone. Without the
 * scanner a native filter on a BIGINT arrives rounded, live-verified:
 * `... "matchValue": 9007199254740993` in the raw text became `...992` in the stored
 * plan, which is what the raw-JSON tab and the AI analyzer then read.
 */
function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(quoteUnsafeIntegers(text));
  } catch {
    return undefined;
  }
}

/**
 * Accepts what extractPlan stores ({ plan, resources, attributes }, each column it read), the bare PLAN
 * array, and - because an older tab may hold the column text unparsed - JSON text of
 * either, in any nesting up to MAX_UNWRAP_DEPTH.
 */
function toPlanEntries(raw: unknown): unknown[] | null {
  let current = raw;
  for (let depth = 0; depth < MAX_UNWRAP_DEPTH; depth++) {
    if (Array.isArray(current)) return current.length > 0 ? current : null;
    if (typeof current === "string") {
      current = parseJsonText(current);
    } else if (isRecord(current) && "plan" in current) {
      current = current.plan;
    } else {
      return null;
    }
  }
  return null;
}

/** Each column holds JSON text; the text is kept when it will not parse so nothing is lost. */
function readColumn(row: Record<string, unknown> | undefined, column: string): unknown {
  const cell = row?.[column];
  if (typeof cell !== "string") return undefined;
  return parseJsonText(cell) ?? cell;
}

/**
 * `granularity` is `{ type: "all" }` on almost every plan, but TIME_FLOOR turns it
 * into a bare string ("DAY", "SIX_HOUR") and a period spec puts the ISO period in
 * `period` while `type` stays the uninformative "period" - so `period` wins.
 */
function readGranularity(value: unknown): string | undefined {
  if (isNonEmptyString(value)) return value;
  if (!isRecord(value)) return undefined;
  if (isNonEmptyString(value.period)) return value.period;
  return isNonEmptyString(value.type) ? value.type : undefined;
}

/**
 * A native filter is itself a tree (`and` over `equals` and `range`, live). Rendering
 * it as a second tree would compete with the operator tree for the reader's
 * attention, so one row names the filter type plus either the column it restricts or
 * how many clauses it combines.
 */
function buildFilterLabel(filter: Record<string, unknown>): string {
  const type = isNonEmptyString(filter.type) ? filter.type : UNKNOWN_TYPE;
  if (isNonEmptyString(filter.column)) return `filter: ${type} on ${filter.column}`;
  const fields = filter.fields;
  if (Array.isArray(fields)) return `filter: ${type} (${fields.length} clauses)`;
  return `filter: ${type}`;
}

/** `region AS d0`: the source column and the generated output name Druid gave it. */
function describeDimension(dimension: unknown): string | undefined {
  if (!isRecord(dimension)) return undefined;
  const source = isNonEmptyString(dimension.dimension) ? dimension.dimension : undefined;
  const output = isNonEmptyString(dimension.outputName) ? dimension.outputName : undefined;
  if (source === undefined) return output;
  return output === undefined || output === source ? source : `${source} AS ${output}`;
}

/** `longMax(qty) AS a0`; a count has no `fieldName` because it aggregates no column. */
function describeAggregation(aggregation: unknown): string | undefined {
  if (!isRecord(aggregation)) return undefined;
  const type = aggregation.type;
  if (!isNonEmptyString(type)) return undefined;
  const call = isNonEmptyString(aggregation.fieldName) ? `${type}(${aggregation.fieldName})` : type;
  return isNonEmptyString(aggregation.name) ? `${call} AS ${aggregation.name}` : call;
}

function describeAll(value: unknown, describe: (item: unknown) => string | undefined): string[] {
  return Array.isArray(value) ? value.map(describe).filter(isNonEmptyString) : [];
}

/** topN names its single grouping key `dimension`; groupBy uses the `dimensions` array. */
function readDimensions(query: DruidNativeQuery): string[] {
  return describeAll(Array.isArray(query.dimensions) ? query.dimensions : [query.dimension], describeDimension);
}

/**
 * The plan view's tree renderer shows the label and nothing else, so what a reader
 * needs to see has to be a label - hence child rows rather than one detail string.
 * These are attributes of the query, never metrics: Druid's planner emits no cost and
 * no row estimate anywhere in this payload.
 */
function collectAttributeRows(query: DruidNativeQuery): PlanNodeDraft[] {
  const rows: string[] = [];
  const granularity = readGranularity(query.granularity);
  if (granularity !== undefined) rows.push(`granularity: ${granularity}`);
  if (isRecord(query.filter)) rows.push(buildFilterLabel(query.filter));
  const dimensions = readDimensions(query);
  if (dimensions.length > 0) rows.push(`dimensions: ${dimensions.join(", ")}`);
  const aggregations = describeAll(query.aggregations, describeAggregation);
  if (aggregations.length > 0) rows.push(`aggregations: ${aggregations.join(", ")}`);
  return rows.map((label) => ({ label, children: [] }));
}

function buildJoinLabel(dataSource: Record<string, unknown>): string {
  const head = [DATA_SOURCE.join, dataSource.joinType].filter(isNonEmptyString).join(" ");
  return isNonEmptyString(dataSource.condition) ? `${head} on ${dataSource.condition}` : head;
}

function buildNamedLabel(type: string, name: unknown): string {
  return isNonEmptyString(name) ? `${type} ${name}` : type;
}

/**
 * "1 row" / "2 rows". The count is part of the label, which is the only thing the
 * tree renderer shows, so it has to read as English - live `SELECT 1 AS c1` plans a
 * one-row inline dataSource and reached the reader as "1 rows".
 */
function countLabel(value: unknown, noun: string): string {
  const count = Array.isArray(value) ? value.length : 0;
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function toDataSourceNodes(value: unknown, depth: number): PlanNodeDraft[] {
  const node = toDataSourceNode(value, depth);
  return node === null ? [] : [node];
}

/**
 * The recursion that IS the operator tree: a query's `dataSource` is either a leaf
 * (table, lookup, inline, external) or another layer of queries (query, join, union).
 */
function toDataSourceNode(value: unknown, depth: number): PlanNodeDraft | null {
  if (!isRecord(value)) return null;
  if (depth >= MAX_PLAN_DEPTH) return { label: TRUNCATED_LABEL, children: [] };
  const type = isNonEmptyString(value.type) ? value.type : UNKNOWN_TYPE;
  switch (type) {
    case DATA_SOURCE.table:
      return { label: buildNamedLabel(DATA_SOURCE.table, value.name), children: [] };
    case DATA_SOURCE.query:
      return {
        label: DATA_SOURCE.query,
        children: isNativeQuery(value.query) ? [toQueryNode(value.query, depth + 1)] : [],
      };
    case DATA_SOURCE.join: {
      // rightPrefix is what disambiguates the right leg's columns inside the join
      // condition ("j0." live), so it belongs beside the condition, not instead of it.
      const node: PlanNodeDraft = {
        label: buildJoinLabel(value),
        children: [...toDataSourceNodes(value.left, depth + 1), ...toDataSourceNodes(value.right, depth + 1)],
      };
      if (isNonEmptyString(value.rightPrefix)) node.detail = `rightPrefix: ${value.rightPrefix}`;
      return node;
    }
    case DATA_SOURCE.union: {
      const sources = Array.isArray(value.dataSources) ? value.dataSources : [];
      return {
        label: `${DATA_SOURCE.union} (${countLabel(sources, "source")})`,
        children: sources.flatMap((source) => toDataSourceNodes(source, depth + 1)),
      };
    }
    case DATA_SOURCE.lookup:
      return { label: buildNamedLabel(DATA_SOURCE.lookup, value.lookup), children: [] };
    case DATA_SOURCE.inline: {
      const node: PlanNodeDraft = {
        label: `${DATA_SOURCE.inline} (${countLabel(value.rows, "row")})`,
        children: [],
      };
      const columns = Array.isArray(value.columnNames) ? value.columnNames.filter(isNonEmptyString) : [];
      if (columns.length > 0) node.detail = `columns: ${columns.join(", ")}`;
      return node;
    }
    case DATA_SOURCE.external: {
      // The native engine rejects EXTERN outright ("Cannot use [EXTERN] with SQL
      // engine [native]"), so this only arrives from the MSQ task engine. Naming the
      // input source is what makes the node readable when it does.
      const inputSource = value.inputSource;
      const name = isRecord(inputSource) ? inputSource.type : undefined;
      return { label: buildNamedLabel(DATA_SOURCE.external, name), children: [] };
    }
    default:
      return { label: type, children: [] };
  }
}

/**
 * The dataSource subtree comes first and the attribute rows after, so following first
 * children down the tree follows the data - the same ordering ClickHouse uses for its
 * plan children ahead of its index rows.
 */
function toQueryNode(query: DruidNativeQuery, depth: number): PlanNodeDraft {
  return {
    label: query.queryType,
    children: [...toDataSourceNodes(query.dataSource, depth), ...collectAttributeRows(query)],
  };
}

function readEntryQuery(entry: unknown): unknown {
  return isRecord(entry) ? entry.query : undefined;
}

// Parsing all three columns into the raw value, rather than keeping their text, is
// what gives the raw JSON tab and the AI tab a structure to read instead of three
// escaped blobs.
function extractPlan(rows: readonly Record<string, unknown>[]): unknown {
  const row = rows[0];
  const plan = readColumn(row, EXPLAIN_COLUMNS.plan);
  const resources = readColumn(row, EXPLAIN_COLUMNS.resources);
  const attributes = readColumn(row, EXPLAIN_COLUMNS.attributes);
  // Nothing recognisable: hand the rows through so the raw tab still shows what the
  // server sent rather than an empty object.
  if (plan === undefined && resources === undefined && attributes === undefined) return rows;
  // The raw value holds the columns read alone: a column the row lacks, or whose cell is no text, is left out rather
  // than stated as undefined, which is no JSON value and which the SDK's plan form refuses. Its JSON text is the same.
  const stored: Record<string, unknown> = {};
  if (plan !== undefined) stored.plan = plan;
  if (resources !== undefined) stored.resources = resources;
  if (attributes !== undefined) stored.attributes = attributes;
  return stored;
}

function toPlan(raw: unknown): Plan | null {
  const entries = toPlanEntries(raw);
  if (entries === null) return null;
  const queries = entries.map(readEntryQuery).filter(isNativeQuery);
  if (queries.length === 0) return null;
  const roots = queries.map((query) => toQueryNode(query, 0));
  // PLAN is an array and it is not always length 1: two aggregating branches of a
  // UNION ALL come back as two independent native queries (live-verified). A
  // synthetic root is the only way to show both without pretending one is the
  // parent of the other; a single query is its own root.
  const root = roots.length === 1 ? roots[0] : { label: `${roots.length} native queries`, children: roots };
  return { root, raw };
}
