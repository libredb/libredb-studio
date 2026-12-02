/**
 * The vector entry: the vector family's pure layer, in words no engine owns. What a vector field is, what a score
 * means and what a count claims (./types); the element checks of a dense vector and a multivector and the reader of
 * the numbers a console body types (./dense); the sparse vector's one form, its check and its readers of either cell
 * encoding (./sparse); a probe vector for a search template (./probe); a score column's text and cells (./score); a
 * count column's text (./count); and the float32 finiteness test (./float32). A result column's vector shape is the
 * calls' `VectorColumnShape`. Each export is pure and names no engine, and the entry imports nothing outside its own
 * directory but the tagged JSON values (`@libredb/provider-sdk/console`, whose module the readers share by identity)
 * and the calls' types, so it loads in a browser as on a server. Studio's vector engines and its results grid read the
 * same functions, so a provider package and Studio compute one answer for one SDK version.
 */
export { countLabel } from "./count";
export {
  checkDenseElements,
  checkMultiVector,
  DTYPE_RANGES,
  type DTypeRange,
  type VectorRefusal,
  type VectorTarget,
  vectorNumbers,
} from "./dense";
export { isFiniteFloat32 } from "./float32";
export { type ProbeVector, probeVector } from "./probe";
export { nonFiniteScoreWarning, type ScoreCell, scoreCell, scoreColumnType } from "./score";
export {
  checkSparse,
  type SparseVector,
  sparseFromCell,
  sparseFromIndexMap,
  sparseFromIndicesValues,
} from "./sparse";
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
} from "./types";
