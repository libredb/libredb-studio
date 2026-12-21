/**
 * The editor's facts read from the served engine's catalog entry (src/lib/catalog/editor-facts.ts): a package engine's
 * tab type, Monaco id, accent and execution UI are its entry's. A tab restored with a type no served engine states is
 * held in tests/unit/lib/catalog/editor-facts.test.ts, and the server's reading of the same entry in
 * tests/unit/lib/catalog/served-editor-language.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { editorLanguageOfTabType, executionUiOf, languageAccent, tabTypeOf } from "@/lib/catalog/editor-facts";
import type { QueryTab } from "@/lib/types";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

describe("the editor's facts from the served engine's catalog entry", () => {
  test("a package engine's tab type, Monaco id and accent come from its catalog entry", () => {
    const planted = plantedEditorEngine();
    const { catalog, engine } = planted;
    // The planted engine states a dialect of its own, which no generated record holds, rendered in the json language:
    // its tabs open under the dialect's name.
    expect(tabTypeOf(engine)).toBe(engine.client.editor.queryDialect as QueryTab["type"]);
    expect(editorLanguageOfTabType(catalog, tabTypeOf(engine))).toBe(
      engine.client.editor.tabEditor.monacoId as ReturnType<typeof editorLanguageOfTabType>,
    );
    expect(engine.client.editor.tabEditor.monacoId).toBe("json");
    expect(languageAccent(catalog, "json")).toBe(engine.client.editor.language.accent);
    expect(executionUiOf(engine)).toStrictEqual({
      commitKeyword: planted.commitKeyword,
      consentDeadline: planted.consentDeadline,
    });

    // The crafted catalog case left: it read three Monaco ids off the bundled engines, and MongoDB's move took the
    // last bundled engine rendering a language other than SQL and LibreDB's (backlog PP383).
  });
});

// "every bundled engine's editor facts from its entry equal the generated records" compared the bundled entries with the
// generated editor records: neither holds an engine since LibreDB, the last bundled engine, moved into its provider
// package (#3182), so the comparison and its crafted plant have no subject; a package engine's editor facts are its
// entry's, held by the cases above, and the generated records go with the legacy machinery in M18a (backlog PP398).
