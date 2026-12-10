/**
 * Cypher generators (spec 6.5, E11, SR5).
 *
 * Pure. A tree click on a node label or a relationship type writes a bounded sample read; every
 * name goes through `quoteCypherName` and the limit is a literal integer, so the output lexes as one
 * statement and passes the read policy as allowed. Indexes and constraints have no generator in v1.
 */
import { parseGraphObjectSegment } from "./objects-model";
import { CypherNameError, quoteCypherName } from "./quote";

export const GRAPH_SAMPLE_LIMIT = 100;

function limitOf(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new RangeError(`A Cypher sample limit must be a positive safe integer; received ${limit}`);
  }
  return limit;
}

/** `MATCH (n:\`Label\`) RETURN n LIMIT 100` */
export function cypherSelectLabel(label: string, limit: number = GRAPH_SAMPLE_LIMIT): string {
  return `MATCH (n:${quoteCypherName(label)}) RETURN n LIMIT ${limitOf(limit)}`;
}

/** `MATCH (a)-[r:\`TYPE\`]->(b) RETURN a, r, b LIMIT 100` */
export function cypherSelectRelationship(type: string, limit: number = GRAPH_SAMPLE_LIMIT): string {
  return `MATCH (a)-[r:${quoteCypherName(type)}]->(b) RETURN a, r, b LIMIT ${limitOf(limit)}`;
}

/** From a kind-qualified path segment; undefined for an index, a constraint or an unknown segment (SR5). */
export function cypherForSegment(segment: string, limit?: number): string | undefined {
  const parsed = parseGraphObjectSegment(segment);
  if (parsed?.kind === "label") return cypherSelectLabel(parsed.name, limit);
  if (parsed?.kind === "relationship_type") return cypherSelectRelationship(parsed.name, limit);
  return undefined;
}

/**
 * The object a path addresses: its last segment. Studio refuses an empty address before it calls a request function,
 * so an empty path here is a defect of the caller, refused in the legacy row's words.
 */
function objectSegment(path: readonly string[]): string {
  const segment = path[path.length - 1];
  if (segment === undefined) throw new Error("Cannot generate a query: the object address has no segments.");
  return segment;
}

/**
 * The request a label's or a relationship type's path writes, or null where it writes none: an index, a constraint,
 * a segment no kind produced, or a name `quoteCypherName` refuses, which Studio answers with its own sentence for an
 * object no request is written for.
 */
function requestFor(path: readonly string[]): string | null {
  try {
    return cypherForSegment(objectSegment(path)) ?? null;
  } catch (error) {
    if (error instanceof CypherNameError) return null;
    throw error;
  }
}

/**
 * The tree click, the dialect's `table` request function (`editor.dialect.requestFunctions`). A label or a
 * relationship type is addressed by its kind-qualified segment, so the two of one name never read each other's rows: a
 * label reads a bounded sample of its nodes and a relationship type its relationships with their ends, each name
 * backticked, a backtick doubled. An index or a constraint has no generator in v1 and no click action (role `config`),
 * so its segment writes no request. Neither the columns nor the scope is read.
 */
export function cypherTableQuery(path: readonly string[]): string | null {
  return requestFor(path);
}

/**
 * Generate Query, the dialect's `select` request function: the click's read, which keeps its own `LIMIT 100`. The
 * columns are not spelled, because a node is returned whole, its properties in one cell.
 */
export function cypherSelectQuery(path: readonly string[]): string | null {
  return requestFor(path);
}
