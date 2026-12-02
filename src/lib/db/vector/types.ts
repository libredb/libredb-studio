/**
 * The vector family's shared types (vector-family spec 3.3): the SDK's vector entry (`@libredb/provider-sdk/vector`),
 * re-exported here so the legacy vector providers, their statement languages and Studio's readers keep one import path
 * and compute the answer a provider package built on the same SDK version computes.
 */
import type { VectorColumnShape } from "@libredb/provider-sdk/calls";

export {
  type CountKind,
  type ScoreKind,
  type ScoreSemantics,
  type SparseEncoding,
  VECTOR_DTYPES,
  type VectorDType,
  type VectorFieldInfo,
  type VectorIndexKind,
  type VectorKind,
  type VectorMetric,
} from "@libredb/provider-sdk/vector";

/**
 * A result column that holds vectors, as `QueryResult.vectorColumns` declares it: the calls' `VectorColumnShape`, the
 * shape a provider package's execute answer states as `Column.vector`.
 *
 * The results grid draws a cell as a vector only when its column is declared here, so a column nobody declared
 * keeps the JSON rendering it always had, and Copy Cell writes a declared cell whole, in the engine's own encoding.
 */
export type VectorColumn = VectorColumnShape;
