/**
 * The score column's text and cells (vector-family spec 3.3): one wording for every engine, the squared Euclidean
 * named, and a non-finite score written as a word with one warning. Each engine's captured fields and scores are held
 * by its own unit tests.
 */
import { describe, expect, test } from "bun:test";
import { nonFiniteScoreWarning, scoreCell, scoreColumnType } from "@libredb/provider-sdk/vector";
import type { ScoreSemantics } from "@libredb/provider-sdk/vector";

/**
 * Native metrics as a provider's score table describes them, and the text the column shows: the score tables are
 * each provider's (spec 5.5 and 6.5); the wording is this module's.
 */
const SCORES: Readonly<
  Record<string, { readonly semantics: Omit<ScoreSemantics, "metric" | "nativeName">; readonly text: string }>
> = {
  COSINE: { semantics: { kind: "similarity", better: "higher" }, text: "Float, COSINE, higher is closer" },
  IP: { semantics: { kind: "similarity", better: "higher" }, text: "Float, IP, higher is closer" },
  BM25: { semantics: { kind: "similarity", better: "higher" }, text: "Float, BM25, higher is closer" },
  L2: { semantics: { kind: "distance", better: "lower" }, text: "Float, L2 (squared Euclidean), lower is closer" },
  HAMMING: { semantics: { kind: "distance", better: "lower" }, text: "Float, HAMMING, lower is closer" },
  JACCARD: { semantics: { kind: "distance", better: "lower" }, text: "Float, JACCARD, lower is closer" },
  Cosine: { semantics: { kind: "similarity", better: "higher" }, text: "Float, Cosine, higher is closer" },
  Dot: { semantics: { kind: "similarity", better: "higher" }, text: "Float, Dot, higher is closer" },
  Euclid: { semantics: { kind: "distance", better: "lower" }, text: "Float, Euclid, lower is closer" },
  Manhattan: { semantics: { kind: "distance", better: "lower" }, text: "Float, Manhattan, lower is closer" },
  // An embedding list's MAX_SIM score is a sum of best matches, with no family metric and no stated direction.
  MAX_SIM_COSINE: {
    semantics: { kind: "similarity", better: null },
    text: "Float, MAX_SIM_COSINE, rows are in rank order",
  },
};

describe("scoreColumnType", () => {
  test.each([
    [
      { kind: "similarity", better: null, metric: "other", nativeName: "MAX_SIM_COSINE" },
      "Float, MAX_SIM_COSINE, rows are in rank order",
    ],
    [{ kind: "fused", better: "higher", metric: null, nativeName: "RRF" }, "Float, RRF fusion, higher ranks first"],
    [
      { kind: "fused", better: "higher", metric: null, nativeName: "weighted" },
      "Float, weighted fusion, higher ranks first",
    ],
    [{ kind: "fused", better: null, metric: null, nativeName: "DBSF" }, "Float, DBSF fusion, rows are in rank order"],
    [
      { kind: "computed", better: null, metric: null, nativeName: "formula" },
      "Float, formula score, rows are in rank order",
    ],
    [
      { kind: "computed", better: null, metric: null, nativeName: "recommend" },
      "Float, recommend score, rows are in rank order",
    ],
    [
      { kind: "computed", better: "higher", metric: null, nativeName: "relevance_feedback" },
      "Float, relevance_feedback score, higher ranks first",
    ],
    [{ kind: "unranked", better: null, metric: null, nativeName: null }, "Float, not a similarity (constant 1.0)"],
    [
      { kind: "distance", better: "lower", metric: "euclidean_squared", nativeName: null },
      "Float, euclidean_squared (squared Euclidean), lower is closer",
    ],
  ] as const)("%j is %p", (semantics, text) => {
    expect(scoreColumnType(semantics)).toBe(text);
  });

  test("a score with neither a native name nor a metric cannot be labelled, and says so", () => {
    expect(() => scoreColumnType({ kind: "similarity", better: "higher", metric: null, nativeName: null })).toThrow(
      "A similarity score needs a native name or a metric to be labelled",
    );
  });

  test("no text states a bound on a similarity", () => {
    for (const { text } of Object.values(SCORES)) expect(text).not.toMatch(/\b1(\.0)?\b|between|range/);
  });
});

describe("nonFiniteScoreWarning", () => {
  test("each carries one warning counting the rows", () => {
    expect(nonFiniteScoreWarning(1)).toEqual({
      message: "1 row has a score that is not a finite number; it is shown as a word, because JSON cannot carry it.",
    });
    expect(nonFiniteScoreWarning(3)).toEqual({
      message:
        "3 rows have scores that are not finite numbers; they are shown as words, because JSON cannot carry them.",
    });
  });
});

describe("scoreCell", () => {
  test.each([
    [0.5, 0.5],
    [-2, -2],
    [Number.POSITIVE_INFINITY, "Infinity"],
    [Number.NEGATIVE_INFINITY, "-Infinity"],
    [Number.NaN, "NaN"],
    [null, "not finite"],
  ] as const)("%p is %p", (raw, cell) => {
    expect(scoreCell(raw)).toBe(cell);
  });
});
