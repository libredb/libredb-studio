/**
 * Qdrant's vector fixtures as its own tests read them: the capture directory tests/fixtures/vector/qdrant/, read
 * through the shared readers of ./vector-fixtures, the bounds Qdrant's provider will declare, and Qdrant's key of
 * tests/fixtures/vector/expected-scores.json. Qdrant's switch removes this file with the rest of its own tests.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Qdrant's capture directory, as tests/live/vector-evidence.ts writes it. */
export const QDRANT_VECTOR_FIXTURES = join(import.meta.dir, "..", "fixtures", "vector", "qdrant");

/** The sparse index bound Qdrant's provider will declare, as test data until it does: indices below 2^32. */
export const QDRANT_SPARSE_INDEX_BOUND = 4_294_967_296;

/**
 * The multivector element bound Qdrant's provider will declare, as test data until it does: fewer than 1,048,576
 * elements per query vector.
 */
export const QDRANT_MULTIVECTOR_ELEMENTS = 1_048_575;

/** The score Qdrant prints for a search whose score is not finite, from its capture. */
export interface QdrantExpectedScore {
  readonly collection: string;
  readonly field: string;
  readonly printed: number | null;
}

export function qdrantExpectedScore(): QdrantExpectedScore {
  const file = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "fixtures", "vector", "expected-scores.json"), "utf8"),
  ) as { readonly qdrant?: QdrantExpectedScore };
  if (file.qdrant === undefined) throw new Error("tests/fixtures/vector/expected-scores.json holds no qdrant score");
  return file.qdrant;
}
