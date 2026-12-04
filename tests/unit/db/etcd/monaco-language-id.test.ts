/**
 * etcd's editor language id is none the installed editor registers itself: describe "the installed editor's language
 * ids" > "no id the installed editor registers is named etcd, so the etcd language's tokens provider is the one in
 * charge (#1089)", moved out of the shared test tests/isolated/monaco-language-ids.test.ts with its title, describe
 * path and comment kept. One input changed: the three sets that file extracts from the installed editor (its basic,
 * rich and core languages) are read here as the generated list of the editor's own languages, which that file's "the
 * generated list of the editor's own languages is every id the served bundle registers" holds to those three sets.
 * The rule over the other custom languages stays in that file on the PromQL, Cypher, InfluxQL and console titles.
 * etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { ETCD_LANGUAGE_ID } from "@/lib/db/providers/keyvalue/etcd/editor-syntax";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";

describe("the installed editor's language ids", () => {
  test("no id the installed editor registers is named etcd, so the etcd language's tokens provider is the one in charge (#1089)", () => {
    // `registerEtcdLanguage` returns early when its id is already registered, as `registerPromqlLanguage`
    // does, so an etcd id in any of the three places would leave the provider's lexer out of the editor.
    expect(MONACO_OWN_LANGUAGES).not.toContain(ETCD_LANGUAGE_ID);
  });
});
