/**
 * Kubernetes' editor language id is none the installed editor registers itself: describe "the installed editor's
 * language ids" > "no id the installed editor registers is a console language an engine's census states, nor named
 * kubectl or firestore, so each console's tokens provider is the one in charge (vector-family spec 3.5, SB2-4.5)",
 * Kubernetes' member split out of the shared test tests/isolated/monaco-language-ids.test.ts under the same describe
 * path and title, as S3's member was split out before it and then left core with S3's provider package. One input
 * changed: the basic, rich and core languages the shared test extracts from the installed editor are read here as the
 * generated list of the editor's own languages, which that file's "the generated list of the editor's own languages
 * is every id the served bundle registers" holds to the bundle's three places; the controls `lua` and `pgsql` are read from the same list. The rule
 * over the other custom languages stays in that file on the Cypher and console titles, whose title no longer
 * names kubectl. Kubernetes' switch ports or removes tests/unit/db/kubernetes/ and names each title here in its case
 * table.
 */
import { describe, expect, test } from "bun:test";
import { KUBECTL_LANGUAGE_ID } from "@/lib/db/providers/platform/kubernetes/editor-syntax";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";

describe("the installed editor's language ids", () => {
  test("no id the installed editor registers is a console language an engine's census states, nor named kubectl or firestore, so each console's tokens provider is the one in charge (vector-family spec 3.5, SB2-4.5)", () => {
    // `registerKubectlLanguage` returns early when its id is already registered, so a built-in id of this name would
    // leave the console lexer out of the editor. The control is an id the bundle does ship, read through the same list.
    expect(KUBECTL_LANGUAGE_ID).toBe("kubectl");
    expect(MONACO_OWN_LANGUAGES).not.toContain(KUBECTL_LANGUAGE_ID);
    expect(MONACO_OWN_LANGUAGES).toContain("lua");
    expect(MONACO_OWN_LANGUAGES).toContain("pgsql");
  });
});
