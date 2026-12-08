/**
 * The digests a grant register row keys an engine's claims by, computed by the SDK (src/manifest/digests.ts), so a
 * package built outside the repository computes the digest its grant states with the SDK it builds against: the
 * grammar digest of the engine's `sqlText.grammar` and the language digest of its `statementLanguageData`, with its
 * console data where it states one, each null where the engine states no such segment. The digests are read here on
 * hand-made declarations against node's SHA-256 of the canonical text; the module's value imports are read with Bun's
 * transpiler, which leaves a type-only import out, so the test compares specifiers only and reaches the same step on
 * Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as digests from "@libredb/provider-sdk/digests";
import { type DigestedDeclaration, engineDigests } from "@libredb/provider-sdk/digests";
import * as manifest from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";

const MODULE = path.join(import.meta.dir, "../../src/manifest/digests.ts");

/** The SHA-256 of `text`, in lower-case hex. */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A grammar whose members are in no code-unit order, so the canonical text is seen to order them. */
const GRAMMAR = { hash: "none", alternateQuoting: false, bracket: "identifier" };

/** Statement language data, members out of order. */
const LANGUAGE_DATA = {
  name: "acmeql",
  confirmation: { reader: "names-no-operation", operations: [], decidesAlone: true },
  agent: null,
};

/** A console as data. */
const CONSOLE_DATA = { dialect: { shortForm: false }, routes: [] };

/**
 * An engine declaration stating the given segments and leaving out the SQL text and the statement language data it is
 * not given, cast: the digests read these three members alone.
 */
function engine(segments: { grammar?: unknown; data?: unknown; console?: unknown }): DigestedDeclaration {
  return {
    ...(segments.grammar === undefined ? {} : { sqlText: { grammar: segments.grammar } }),
    ...(segments.data === undefined ? {} : { statementLanguageData: segments.data }),
    editor: { language: segments.console === undefined ? {} : { consoleData: segments.console } },
  } as unknown as DigestedDeclaration;
}

describe("the engine digests", () => {
  test("an engine's digests are the SHA-256 of the canonical text of the grammar it states and of its statement language data, with its console data where it states one, and null where it states neither", () => {
    const grammarDigest = sha256(canonicalJsonText(GRAMMAR, "grammar"));
    const dataDigest = sha256(canonicalJsonText(LANGUAGE_DATA, "statement language"));
    const withConsole = sha256(
      canonicalJsonText({ statementLanguageData: LANGUAGE_DATA, consoleData: CONSOLE_DATA }, "statement language"),
    );
    expect(canonicalJsonText(GRAMMAR, "grammar")).toBe(
      '{"alternateQuoting":false,"bracket":"identifier","hash":"none"}',
    );

    expect(engineDigests(engine({ grammar: GRAMMAR, data: LANGUAGE_DATA }))).toEqual({
      grammarSha256: grammarDigest,
      languageSha256: dataDigest,
    });
    expect(engineDigests(engine({ grammar: GRAMMAR, data: LANGUAGE_DATA, console: CONSOLE_DATA }))).toEqual({
      grammarSha256: grammarDigest,
      languageSha256: withConsole,
    });
    expect(withConsole).not.toBe(dataDigest);
    expect(engineDigests(engine({ data: LANGUAGE_DATA }))).toEqual({ grammarSha256: null, languageSha256: dataDigest });
    expect(engineDigests(engine({ grammar: GRAMMAR }))).toEqual({ grammarSha256: grammarDigest, languageSha256: null });
    // A console with no statement language data beside it digests nothing.
    expect(engineDigests(engine({ console: CONSOLE_DATA }))).toEqual({ grammarSha256: null, languageSha256: null });
    // Each digest is the one the segment's own function answers.
    expect(digests.grammarSha256(GRAMMAR)).toBe(grammarDigest);
    expect(digests.engineLanguageSha256(engine({ data: LANGUAGE_DATA, console: CONSOLE_DATA }))).toBe(withConsole);
  });

  test("an engine that leaves its statement language data out has no language digest", () => {
    const leftOut = engine({ grammar: GRAMMAR, console: CONSOLE_DATA });
    expect(Object.hasOwn(leftOut, "statementLanguageData")).toBe(false);

    expect(engineDigests(leftOut)).toEqual({
      grammarSha256: sha256(canonicalJsonText(GRAMMAR, "grammar")),
      languageSha256: null,
    });
    expect(digests.engineLanguageSha256(leftOut)).toBeNull();
  });

  test("an engine that leaves its SQL text out has no grammar digest", () => {
    const leftOut = engine({ data: LANGUAGE_DATA });
    expect(Object.hasOwn(leftOut, "sqlText")).toBe(false);

    expect(engineDigests(leftOut)).toEqual({
      grammarSha256: null,
      languageSha256: sha256(canonicalJsonText(LANGUAGE_DATA, "statement language")),
    });
  });

  test("the digest functions are exported from their own subpath and from the manifest entry, one function each", () => {
    expect(Object.keys(digests).sort()).toEqual([
      "canonicalGrammarText",
      "canonicalLanguageDataText",
      "engineDigests",
      "engineLanguageSha256",
      "grammarSha256",
      "languageDataSha256",
    ]);
    for (const name of Object.keys(digests)) {
      expect({
        name,
        same: (manifest as Record<string, unknown>)[name] === (digests as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }
  });

  test("the digest module's value imports are node:crypto and the canonical text alone, so it reads no absent reading and no composer", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const specifiers = transpiler
      .scanImports(readFileSync(MODULE, "utf8"))
      .map(({ path: specifier }) => specifier)
      .sort();
    expect(specifiers).toEqual(["../sql/canonical-json", "node:crypto"]);
  });
});
