/**
 * The keyword a SQL statement opens with: Studio's leading keyword reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/leading-keyword.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a
 * provider package type one statement with one implementation. This module re-exports every name it held before the
 * move, so Studio's readers import it here unchanged.
 */
export { type LeadingKeyword, readLeadingKeyword } from "@libredb/provider-sdk/sql";
