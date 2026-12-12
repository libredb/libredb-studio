/**
 * Studio's two digest modules, src/lib/db/grammar-digest.ts and src/lib/db/language-digest.ts, are the door the server
 * catalog's composer reads the grant register's digests through, and the SDK computes them
 * (libredb-studio-plugins/sdk/src/manifest/digests.ts), so the key command, Studio and a package author's own script answer
 * one digest from one function. Each name either module exports is the SDK's own value.
 */
import { describe, expect, test } from "bun:test";
import * as sdk from "@libredb/provider-sdk/digests";
import * as grammarDigest from "@/lib/db/grammar-digest";
import * as languageDigest from "@/lib/db/language-digest";

/** Each name `module` exports, with whether it is the SDK's value of that name. */
function sameAsSdk(module: Readonly<Record<string, unknown>>): { name: string; same: boolean }[] {
  return Object.keys(module)
    .sort()
    .map((name) => ({ name, same: module[name] === (sdk as Record<string, unknown>)[name] }));
}

describe("Studio's digest modules", () => {
  test("Studio's grammar and language digest modules re-export the SDK's functions", () => {
    expect(sameAsSdk(grammarDigest)).toEqual([
      { name: "canonicalGrammarText", same: true },
      { name: "grammarSha256", same: true },
    ]);
    expect(sameAsSdk(languageDigest)).toEqual([
      { name: "canonicalLanguageDataText", same: true },
      { name: "engineLanguageSha256", same: true },
      { name: "languageDataSha256", same: true },
    ]);
  });
});
