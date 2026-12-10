/**
 * The digests a grant register row keys an engine's claims by: the SHA-256, in lower-case hex, of the canonical text
 * (../sql/canonical-json) of the engine's SQL grammar, `sqlText.grammar`, and of its statement language data,
 * `statementLanguageData`, with the console it states as data beside it. A row states the digest of the grammar and of
 * the language data LibreDB reviewed the engine's claims with, its `grammarSha256` and `languageSha256`, and Studio's
 * grant reader grants those claims only where the digest of what the engine declares is that one.
 *
 * The canonical text is the value as JSON with no white space, every object's members in ascending code-unit order and
 * every list in its own order, so two declarations stating the same facts in another member order have one digest and
 * any changed fact another. Where the engine also states a console as data (`editor.language.consoleData`), the
 * language digest covers both (`engineLanguageSha256`), so a route class the confirmation gate reads under the
 * `console-route` reader is part of what LibreDB reviewed: a class changed after review makes the language unreviewed,
 * and every statement then asks.
 *
 * A digest is taken over the declaration as authored, before any composition, so this module reads no absent reading
 * and no composer: its value imports are node:crypto and the canonical text alone
 * (tests/manifest/engine-digests.test.ts holds them). The SDK computes them so that Studio (its
 * src/lib/db/grammar-digest.ts and src/lib/db/language-digest.ts re-export these functions for its server catalog's
 * composer), the repository's key command (scripts/providers-key.ts, which calls `engineDigests`) and a package
 * author's own script outside the repository answer one digest from one function. It hashes with node:crypto, so a
 * module the browser loads does not import it.
 */
import { createHash } from "node:crypto";
import { canonicalJsonText } from "../sql/canonical-json";
import type { ConsoleData, EngineDeclaration, StatementLanguageData } from "./manifest-types.generated";

/**
 * The canonical text of `grammar`.
 *
 * @throws {Error} Naming the type, for a value that is no JSON value: `undefined`, a function, a symbol, a bigint or a
 * number that is not finite, anywhere in the grammar.
 */
export function canonicalGrammarText(grammar: unknown): string {
  return canonicalJsonText(grammar, "grammar");
}

/** The SHA-256 of `grammar`'s canonical text, 64 lower-case hex characters. */
export function grammarSha256(grammar: unknown): string {
  return createHash("sha256").update(canonicalGrammarText(grammar)).digest("hex");
}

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

/**
 * The members of an engine declaration its language digest reads: its statement language data, left out where it
 * states none, and its console.
 */
export interface DigestedEngine {
  readonly statementLanguageData?: StatementLanguageData;
  readonly editor: { readonly language: { readonly consoleData?: ConsoleData } };
}

/**
 * The members of an engine declaration its two digests read: its SQL text, left out where it states none, its language
 * data and its console.
 */
export interface DigestedDeclaration extends DigestedEngine {
  readonly sqlText?: EngineDeclaration["sqlText"];
}

/**
 * The language digest of `engine`, the one a register row's `languageSha256` is compared with: null where it leaves
 * its statement language data out; the digest of the data alone where it states no console as data, so every digest
 * of such an engine is the data's own (`languageDataSha256`); else the SHA-256 of the canonical text of
 * `{ statementLanguageData, consoleData }`, both members as the declaration states them.
 *
 * @throws {Error} Naming the type, for a value that is no JSON value anywhere in either member.
 */
export function engineLanguageSha256(engine: DigestedEngine): string | null {
  const data = engine.statementLanguageData;
  if (data === undefined) return null;
  const { consoleData } = engine.editor.language;
  if (consoleData === undefined) return languageDataSha256(data);
  const text = canonicalJsonText({ statementLanguageData: data, consoleData }, "statement language");
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The two digests of one validated engine declaration, in a register row's member names: `grammarSha256`, the digest
 * of its `sqlText.grammar`, null where it leaves its `sqlText` out; and `languageSha256`, `engineLanguageSha256` of the
 * declaration, null where it leaves its statement language data out.
 *
 * @throws {Error} Naming the type, for a value that is no JSON value anywhere in a digested member.
 */
export function engineDigests(engine: DigestedDeclaration): {
  readonly grammarSha256: string | null;
  readonly languageSha256: string | null;
} {
  return {
    grammarSha256: engine.sqlText === undefined ? null : grammarSha256(engine.sqlText.grammar),
    languageSha256: engineLanguageSha256(engine),
  };
}
