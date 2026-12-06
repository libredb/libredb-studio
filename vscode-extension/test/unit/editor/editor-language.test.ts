import assert from "node:assert/strict";
import { BUNDLED_EDITOR_LANGUAGES } from "@/lib/db/engine-catalog/query-editor.generated";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { vscodeLanguageOf } from "../../../src/host/editor/editor-language";

// Every language the admitted declarations state, read from the generated record, so an engine's move edits nothing here.
const EVERY_LANGUAGE = Object.keys(BUNDLED_EDITOR_LANGUAGES) as EditorLanguage[];

describe("vscodeLanguageOf", () => {
  it("maps sql to VS Code's sql", () => {
    assert.equal(vscodeLanguageOf("sql"), "sql");
  });

  it("maps json to VS Code's json", () => {
    assert.equal(vscodeLanguageOf("json"), "json");
  });

  const others = EVERY_LANGUAGE.filter((language) => language !== "sql" && language !== "json");
  for (const language of others) {
    it(`maps ${language} to plaintext`, () => {
      assert.equal(vscodeLanguageOf(language), "plaintext");
    });
  }

  it("maps a console a package states as data to plaintext, as every bundled console", () => {
    // A package's console id is a string Studio's types do not list: it arrives in the engine's catalog entry. Since
    // LibreDB moved into its package (#3182) every bundled language is sql or json, so `others` may be empty.
    assert.equal(vscodeLanguageOf("acme-console" as EditorLanguage), "plaintext");
  });
});
