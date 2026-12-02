/**
 * The digest of an engine's statement language data, `statementLanguageData` of an engine declaration: the SHA-256, in
 * lower-case hex, of the data's canonical text (./canonical-json), the form the SQL grammar digest (./grammar-digest)
 * hashes too. Where the engine also states a console as data (`editor.language.consoleData`), the digest covers both
 * (`engineLanguageSha256`), so a route class the confirmation gate reads under the `console-route` reader is part of
 * what LibreDB reviewed: a class changed after review makes the language unreviewed, and every statement then asks.
 * A grant register row states the digest of the language data LibreDB reviewed, so that the grant reader grants the
 * language, and the claims that loosen the confirmation gate, only for the data that digests to it.
 * The server catalog's composer is the one module under src that imports it, to hand a package engine's digest to the
 * grant reader, and the repository's key command (scripts/providers-key.ts) prints it for a register row's author; a
 * legacy row states the digest of the data its declaration states, null for none, which the legacy request carries as
 * its row's own (tests/unit/db/grant-register-legacy-rows.test.ts holds the two equal).
 *
 * Server-only: it hashes with node:crypto. No module the browser loads imports it:
 * tests/unit/db/grammar-digest-boundary.test.ts holds the composer its one importer and the grant reader's value
 * imports free of it and of node:crypto.
 */
import { createHash } from "node:crypto";
import type { ConsoleData, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "./canonical-json";

/**
 * The canonical text of `data`.
 *
 * @throws {Error} Naming the type, for a value that is no JSON value anywhere in the data.
 */
export function canonicalLanguageDataText(data: NonNullable<StatementLanguageData>): string {
  return canonicalJsonText(data, "statement language");
}

/** The SHA-256 of `data`'s canonical text, 64 lower-case hex characters. */
export function languageDataSha256(data: NonNullable<StatementLanguageData>): string {
  return createHash("sha256").update(canonicalLanguageDataText(data)).digest("hex");
}

/** The members of an engine declaration its language digest reads: its statement language data and its console. */
export interface DigestedEngine {
  readonly statementLanguageData: StatementLanguageData;
  readonly editor: { readonly language: { readonly consoleData?: ConsoleData } };
}

/**
 * The language digest of `engine`, the one a register row's `languageSha256` is compared with: null where it states no
 * statement language data; the digest of the data alone where it states no console as data, so every digest of such
 * an engine is the data's own (`languageDataSha256`); else the SHA-256 of the canonical text of
 * `{ statementLanguageData, consoleData }`, both members as the declaration states them.
 *
 * @throws {Error} Naming the type, for a value that is no JSON value anywhere in either member.
 */
export function engineLanguageSha256(engine: DigestedEngine): string | null {
  const data = engine.statementLanguageData;
  if (data === null) return null;
  const { consoleData } = engine.editor.language;
  if (consoleData === undefined) return languageDataSha256(data);
  const text = canonicalJsonText({ statementLanguageData: data, consoleData }, "statement language");
  return createHash("sha256").update(text).digest("hex");
}
