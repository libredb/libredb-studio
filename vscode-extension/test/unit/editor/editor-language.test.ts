import assert from "node:assert/strict";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { vscodeLanguageOf } from "../../../src/host/editor/editor-language";

describe("vscodeLanguageOf", () => {
  it("maps sql to VS Code's sql", () => {
    assert.equal(vscodeLanguageOf("sql"), "sql");
  });

  it("maps json to VS Code's json", () => {
    assert.equal(vscodeLanguageOf("json"), "json");
  });

  it("maps a console a package states as data to plaintext", () => {
    // A package's console id is a string Studio's types do not list: it arrives in the engine's catalog entry.
    assert.equal(vscodeLanguageOf("acme-console" as EditorLanguage), "plaintext");
  });
});
