/**
 * The digest of an engine's statement language data, `statementLanguageData` of an engine declaration: the SHA-256, in
 * lower-case hex, of the data's canonical text, the form the SQL grammar digest (./grammar-digest) hashes too. Where
 * the engine also states a console as data (`editor.language.consoleData`), the digest covers both
 * (`engineLanguageSha256`), so a route class the confirmation gate reads under the `console-route` reader is part of
 * what LibreDB reviewed: a class changed after review makes the language unreviewed, and every statement then asks.
 * A grant register row states the digest of the language data LibreDB reviewed, so that the grant reader grants the
 * language, and the claims that loosen the confirmation gate, only for the data that digests to it.
 *
 * The provider SDK computes it (libredb-studio-plugins/sdk/src/manifest/digests.ts, `@libredb/provider-sdk/digests`), and
 * this module re-exports it: the server catalog's composer is the one module under src that imports it, to hand a
 * package engine's digest to the grant reader, and the repository's key command (scripts/providers-key.ts) calls the
 * SDK's `engineDigests` for a register row's author.
 *
 * Server-only: the SDK hashes with node:crypto. No module the browser loads imports it:
 * tests/unit/db/grammar-digest-boundary.test.ts holds the composer its one importer and the grant reader's value
 * imports free of it, of the SDK's digest subpath and of node:crypto.
 */
export { canonicalLanguageDataText, engineLanguageSha256, languageDataSha256 } from "@libredb/provider-sdk/digests";
