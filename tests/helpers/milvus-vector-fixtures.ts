/**
 * Milvus's vector fixtures as its own tests read them: the capture directory tests/fixtures/vector/milvus/, read
 * through the shared readers of ./vector-fixtures, the bounds Milvus's provider will declare, and Milvus's key of
 * tests/fixtures/vector/expected-scores.json. Milvus's switch removes this file with the rest of its own tests.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Milvus's capture directory, as tests/live/vector-evidence.ts writes it. */
export const MILVUS_VECTOR_FIXTURES = join(import.meta.dir, "..", "fixtures", "vector", "milvus");

/** The sparse index bound Milvus's provider will declare, as test data until it does: indices below 2^32 - 1. */
export const MILVUS_SPARSE_INDEX_BOUND = 4_294_967_295;

/**
 * The multivector element bound Milvus's provider will declare, as test data until it does: at most 262,144
 * elements per query vector.
 */
export const MILVUS_MULTIVECTOR_ELEMENTS = 262_144;

/** The self-search score derived from Milvus's seed, which is not finite. */
export interface MilvusExpectedScore {
  readonly collection: string;
  readonly field: string;
  readonly score: number | "Infinity" | "-Infinity" | "NaN";
}

export function milvusExpectedScore(): MilvusExpectedScore {
  const file = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "fixtures", "vector", "expected-scores.json"), "utf8"),
  ) as { readonly milvus?: MilvusExpectedScore };
  if (file.milvus === undefined) throw new Error("tests/fixtures/vector/expected-scores.json holds no milvus score");
  return file.milvus;
}
