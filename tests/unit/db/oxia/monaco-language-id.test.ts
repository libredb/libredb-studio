/**
 * Oxia's editor language id is none the installed editor registers itself: the Oxia member of the shared title "no id
 * the installed editor registers is a console language an engine's census states, nor named ..." in
 * tests/isolated/monaco-language-ids.test.ts, split out here under a title naming Oxia. `registerOxiaLanguage` returns
 * early when its id is already registered, so a built-in id of that name would leave Oxia's lexer out of the editor.
 * The list of the editor's own languages is held to every id the served bundle registers by that file's "the generated
 * list of the editor's own languages is every id the served bundle registers", so this reads that list. The rule over
 * every console language stays in that file. Oxia's switch ports or retires the title here through its case table.
 */
import { describe, expect, test } from "bun:test";
import { OXIA_LANGUAGE_ID } from "@/lib/db/providers/keyvalue/oxia/editor-syntax";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";

describe("the installed editor's language ids", () => {
  test("no id the installed editor registers is oxia, so Oxia's tokens provider is the one in charge (SB2-4.5)", () => {
    expect(OXIA_LANGUAGE_ID).toBe("oxia");
    expect(MONACO_OWN_LANGUAGES).not.toContain(OXIA_LANGUAGE_ID);
  });
});
