/**
 * The canonical text of a JSON value, the one form both of the grant register's digests hash, the SQL grammar digest
 * and the statement language data digest (the provider SDK's libredb-studio-plugins/sdk/src/manifest/digests.ts, which
 * ./grammar-digest and ./language-digest re-export), and the form the grammar compiler
 * compares a declared fact with its absent reading by. It lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/canonical-json.ts), exported from `@libredb/provider-sdk/sql` beside the compiler that
 * reads it, and this module re-exports it, so its importers read it here unchanged.
 */
export { canonicalJsonText } from "@libredb/provider-sdk/sql";
