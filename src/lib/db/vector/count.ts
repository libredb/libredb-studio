/**
 * The vector family's count column text (vector-family spec 3.3): the SDK's vector entry (`@libredb/provider-sdk/vector`),
 * re-exported here so the legacy vector providers, their statement languages and Studio's readers keep one import path
 * and compute the answer a provider package built on the same SDK version computes.
 */
export { countLabel } from "@libredb/provider-sdk/vector";
