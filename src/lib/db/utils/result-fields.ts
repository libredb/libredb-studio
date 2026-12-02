/**
 * The names a result's columns are keyed under, and the columns of a result whose rows need not share one shape: the
 * SDK's row helpers (`@libredb/provider-sdk/rows`), re-exported here so core, the legacy providers and client code
 * (the grid and masking read the names `uniqueFieldNames` makes) keep one import path and compute the answer a
 * provider package built on the same SDK version computes.
 */
export {
  numberedRepeatBase,
  UNNAMED_FIELD,
  unionFields,
  uniqueFieldNames,
  uniquelyKeyedRows,
} from "@libredb/provider-sdk/rows";
