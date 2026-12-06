/**
 * The vector family's dense and multivector element checks (vector-family spec 3.3): the SDK's vector entry (`@libredb/provider-sdk/vector`),
 * re-exported here so the legacy vector providers, their statement languages and Studio's readers keep one import path
 * and compute the answer a provider package built on the same SDK version computes.
 */
export {
  checkDenseElements,
  checkMultiVector,
  DTYPE_RANGES,
  type DTypeRange,
  type VectorRefusal,
  type VectorTarget,
  vectorNumbers,
} from "@libredb/provider-sdk/vector";
