/**
 * The digest of a SQL grammar, `sqlText.grammar` of an engine declaration: the SHA-256, in lower-case hex, of the
 * grammar's canonical text. A grant register row states the digest of the grammar LibreDB reviewed the engine's SQL
 * text claims with, its `grammarSha256`, and the grant reader (./claim-grants) grants those claims only where the
 * digest of the grammar an engine declares is that one.
 *
 * The provider SDK computes it (libredb-studio-plugins/sdk/src/manifest/digests.ts, `@libredb/provider-sdk/digests`), so
 * the repository's key command (scripts/providers-key.ts) and a package author's own script answer the digest Studio
 * compares with one function, and this module re-exports it, as ./canonical-json re-exports the canonical text, so the
 * server catalog's composer (./server-catalog-compose), which computes a provider package's grammar digest when it
 * grants the package's engine, reads it here unchanged.
 *
 * Server-only: the SDK hashes with node:crypto. No module the browser loads imports it:
 * tests/unit/db/grammar-digest-boundary.test.ts holds the composer the one module of src that imports it, directly or
 * by a re-export, this module and ./language-digest the only modules of src that import the SDK's digest subpath, and
 * the grant reader's value imports free of both, of that subpath and of node:crypto.
 */
export { canonicalGrammarText, grammarSha256 } from "@libredb/provider-sdk/digests";
