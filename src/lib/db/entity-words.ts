/**
 * The words of the tables panel, on the Monitoring and the Operations page: what the engine calls the objects its table
 * statistics list, and what one of them holds, from its provider's labels.
 *
 * Without labels, they are the relational ones: a package that declares none, or /api/db/provider-meta in flight or failed.
 */
import type { ProviderLabels } from "@/lib/db/types";

export interface EntityWords {
  /** "Collections": the panel's title. */
  readonly title: string;
  /** "Collection": the heading of the names, and of the list. */
  readonly entityTitle: string;
  /** "Documents": the heading of the counts. */
  readonly rowsTitle: string;
  /** "collection", "collections", "document" and "documents", inside a sentence or after a figure. */
  readonly entity: string;
  readonly entities: string;
  readonly row: string;
  readonly rows: string;
}

/** A label as a heading: a package may write it in lower case. */
const heading = (label: string): string => label.charAt(0).toUpperCase() + label.slice(1);

export function entityWords(
  labels: Partial<Pick<ProviderLabels, "entityName" | "entityNamePlural" | "rowName" | "rowNamePlural">> | undefined,
): EntityWords {
  const { entityName = "Table", entityNamePlural = "Tables", rowName = "Row", rowNamePlural = "Rows" } = labels ?? {};
  return {
    title: heading(entityNamePlural),
    entityTitle: heading(entityName),
    rowsTitle: heading(rowNamePlural),
    entity: entityName.toLowerCase(),
    entities: entityNamePlural.toLowerCase(),
    row: rowName.toLowerCase(),
    rows: rowNamePlural.toLowerCase(),
  };
}

/** The noun after a count of what an object holds: "document" after one, "documents" after any other count. */
export const rowNoun = (count: number, words: EntityWords): string => (count === 1 ? words.row : words.rows);
