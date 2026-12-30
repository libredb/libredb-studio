import { describe, expect, test } from "bun:test";
import { entityWords, rowNoun } from "@/lib/db/entity-words";
import type { ProviderLabels } from "@/lib/db/types";
import { TABLE_LABELS } from "../../../fixtures/provider-labels";

const DOCUMENT_LABELS: ProviderLabels = {
  ...TABLE_LABELS,
  entityName: "Collection",
  entityNamePlural: "Collections",
  rowName: "document",
  rowNamePlural: "documents",
};

describe("entityWords", () => {
  test("returns document nouns and heading-cased titles for document labels", () => {
    expect(entityWords(DOCUMENT_LABELS)).toEqual({
      title: "Collections",
      entityTitle: "Collection",
      rowsTitle: "Documents",
      entity: "collection",
      entities: "collections",
      row: "document",
      rows: "documents",
    });
  });

  test("returns relational nouns and heading-cased titles for relational labels", () => {
    expect(entityWords(TABLE_LABELS)).toEqual({
      title: "Tables",
      entityTitle: "Table",
      rowsTitle: "Rows",
      entity: "table",
      entities: "tables",
      row: "row",
      rows: "rows",
    });
  });

  test("defaults to relational singular and plural words when labels are undefined", () => {
    expect(entityWords(undefined)).toEqual({
      title: "Tables",
      entityTitle: "Table",
      rowsTitle: "Rows",
      entity: "table",
      entities: "tables",
      row: "row",
      rows: "rows",
    });
  });

  test("defaults missing singular and plural fields independently", () => {
    expect(entityWords({ entityName: "graph object", entityNamePlural: "graph objects" })).toEqual({
      title: "Graph objects",
      entityTitle: "Graph object",
      rowsTitle: "Rows",
      entity: "graph object",
      entities: "graph objects",
      row: "row",
      rows: "rows",
    });

    expect(entityWords({ rowName: "Document" })).toEqual({
      title: "Tables",
      entityTitle: "Table",
      rowsTitle: "Rows",
      entity: "table",
      entities: "tables",
      row: "document",
      rows: "rows",
    });

    expect(entityWords({ rowNamePlural: "Documents" })).toEqual({
      title: "Tables",
      entityTitle: "Table",
      rowsTitle: "Documents",
      entity: "table",
      entities: "tables",
      row: "row",
      rows: "documents",
    });
  });
});

describe("rowNoun", () => {
  test("is the singular for one and the plural for any other count", () => {
    const words = entityWords(DOCUMENT_LABELS);
    expect(rowNoun(1, words)).toBe("document");
    expect(rowNoun(0, words)).toBe("documents");
    expect(rowNoun(1200, words)).toBe("documents");
  });
});
