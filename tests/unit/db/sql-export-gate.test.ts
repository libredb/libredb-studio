/**
 * `offersSqlExport`, the one reader of a dialect row's `offersSqlExport` (vector-family spec 3.10, backlog U69).
 *
 * The gate reads the row its reader passes, the engine's catalog entry's `client.editor.dialect`, and no capabilities:
 * the row is known before provider-meta answers. The shipped rows are
 * passed as the generated registry holds them, and Qdrant's, Milvus's and Oxia's are the shipped rows that decline the
 * SQL formats; two rows crafted here, which no shipped dialect states, stand in for one that declines them and one that
 * offers them, so the rule is pinned apart from any engine.
 */
import { describe, expect, test } from "bun:test";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { type DialectOffers, offersSqlExport } from "@/lib/db/types";
import { shippedEngines } from "../../helpers/shipped-engines";

const ROW: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: false,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: null,
};

describe("offersSqlExport", () => {
  test("offers both formats where the engine states no dialect row", () => {
    expect(offersSqlExport(null)).toBe(true);
  });

  test("offers them to every shipped dialect whose record offers them", () => {
    // The dialects whose legacy declaration's row offers the SQL formats, read from the JSON.
    const offering = shippedEngines().flatMap(({ layout, declaration: { editor } }) =>
      layout === "legacy" && editor.dialect?.offersSqlExport ? [editor.dialect.name] : [],
    );
    expect(offering.length).toBeGreaterThan(0);
    for (const dialect of offering) {
      expect(offersSqlExport(QUERY_DIALECTS[dialect as keyof typeof QUERY_DIALECTS]), dialect).toBe(true);
    }
  });

  test("withholds them from milvus, whose record declines them (vector-family spec 5.7)", () => {
    expect(offersSqlExport(QUERY_DIALECTS.milvus)).toBe(false);
  });

  test("withholds them from qdrant, whose record declines them (vector-family spec 3.10)", () => {
    expect(offersSqlExport(QUERY_DIALECTS.qdrant)).toBe(false);
  });

  test("withholds them from oxia, whose record declines them (SB2-4.4)", () => {
    expect(offersSqlExport(QUERY_DIALECTS.oxia)).toBe(false);
  });

  test("withholds them only from a record that declines them", () => {
    expect(offersSqlExport({ ...ROW, offersSqlExport: false })).toBe(false);
    expect(offersSqlExport({ ...ROW, offersSqlExport: true })).toBe(true);
  });
});
