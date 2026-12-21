/**
 * The keyword a SQL statement opens with: Studio's leading keyword reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/leading-keyword.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a
 * provider package type one statement with one implementation. This module re-exports the names
 * Studio's readers import, so they import them here unchanged.
 */
export { readLeadingKeyword } from "@libredb/provider-sdk/sql";
