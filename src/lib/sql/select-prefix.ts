/**
 * Which of SELECT and WITH a statement leads with: Studio's query prefix reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/select-prefix.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a
 * provider package's plan reader screen one statement with one implementation. The query route and the editor's hook
 * read it here before they ask for a built plan.
 */
export { classifySelectPrefix } from "@libredb/provider-sdk/sql";
