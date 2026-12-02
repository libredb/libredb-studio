/**
 * The column channels of a provider package's result: what a result built from the first result's columns a package's
 * execute answered serves beside its rows and fields. Both builders of a package's result read it, the editor's page
 * body (`packagePageBody` in ./editor-query) and a page's result on a package's session (`packagePageResult` in
 * ./session-target), so every result path serves the same channels for the same columns.
 */
import type { Column } from "@libredb/provider-sdk/calls";
import type { QueryResult } from "@/lib/types";
import type { VectorColumn } from "@/lib/db/vector/types";

/**
 * The declared types of `columns`, those that state one as text, as `columnTypes`, and the vector shapes of those that
 * state one, as `vectorColumns`, each keyed by the column's name. Each key is absent when no column states its member,
 * never an empty object, as `QueryResult` documents both. The host core read each vector shape as the SDK's closed
 * record before it pumped the page, and refused a vector a column inherits rather than owns (`checkExecuteAnswer`,
 * `@libredb/provider-sdk/calls`), so the `column.vector` read here finds only a shape that was read, and none is
 * checked again here; each is served as a fresh frozen copy of its members, `sparseEncoding` only where the column states it, so a
 * result holds none of the package's objects. Both records are built with `Object.fromEntries`, so a column named
 * `__proto__` stays a key.
 */
export function packageColumnChannels(columns: readonly Column[]): Pick<QueryResult, "columnTypes" | "vectorColumns"> {
  const typed = columns.filter((column) => typeof column.type === "string");
  const vectors = columns.filter((column) => column.vector !== undefined);
  return {
    ...(typed.length > 0 && {
      columnTypes: Object.fromEntries(typed.map((column) => [column.name, column.type as string])),
    }),
    ...(vectors.length > 0 && {
      vectorColumns: Object.freeze(Object.fromEntries(vectors.map((column) => [column.name, servedShape(column)]))),
    }),
  };
}

/** A fresh frozen copy of `column`'s vector shape. */
function servedShape(column: Column): VectorColumn {
  const { kind, dtype, dimension, sparseEncoding } = column.vector as NonNullable<Column["vector"]>;
  return Object.freeze({ kind, dtype, dimension, ...(sparseEncoding !== undefined && { sparseEncoding }) });
}
