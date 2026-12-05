/**
 * The editor's entry readers (src/lib/catalog/editor-facts.ts): the tab type, the Monaco language, the accent and the
 * execution UI read from the served engines' catalog entries, never from a generated record; the inputs a restored tab
 * or an old ledger hands them; and the catalog defects they refuse by name.
 *
 * Every catalog here is the browser's copy of the bundled catalog, or a crafted copy of it.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { editorLanguageOfTabType, executionUiOf, languageAccent, tabTypeOf } from "@/lib/catalog/editor-facts";
import { NO_CONNECTION_EXECUTION_UI } from "@/lib/db/execution-ui/no-connection";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { craftedCatalog, engineIn } from "../../../helpers/planted-editor-engine";
import { valueImportClosure, valueImportsOf } from "../../../helpers/value-import-closure";

/** The editor's per-engine fact readers this change moves onto the catalog entry. */
const FACT_READERS: readonly string[] = [
  "src/components/agent/AnswerCard.tsx",
  "src/components/agent/ConsentCard.tsx",
  "src/hooks/use-tab-manager.ts",
  "src/hooks/use-query-execution.ts",
  "src/components/Studio.tsx",
  "src/workspace/StudioWorkspace.tsx",
  "src/lib/history-mask.ts",
];

/** The modules that hold the editor facts as generated records, keyed by type or by tab type. */
const EDITOR_RECORDS: readonly string[] = [
  "src/lib/editor/tab-language.ts",
  "src/lib/editor/dialect-editors.ts",
  "src/lib/db/query-dialects.ts",
  "src/lib/db/execution-ui/index.ts",
];

describe("the editor's entry readers", () => {
  test("the entry readers load no generated module", () => {
    const closure = valueImportClosure("src/lib/catalog/editor-facts.ts");
    expect(closure.unresolved).toEqual([]);
    expect(closure.modules.filter((path) => path.endsWith(".generated.ts"))).toEqual([]);
    for (const forbidden of [
      ...EDITOR_RECORDS,
      "src/lib/db/editor-language/index.ts",
      "src/lib/db/type-id.ts",
      "src/lib/db/compatibility.ts",
    ]) {
      expect([forbidden, closure.modules.includes(forbidden)]).toEqual([forbidden, false]);
    }
  });

  test("the editor's fact readers import none of the editor records", () => {
    for (const reader of FACT_READERS) {
      const imported = valueImportsOf(reader);
      expect([reader, imported.filter((path) => EDITOR_RECORDS.includes(path))]).toEqual([reader, []]);
    }
    // The answer card reads its accent from the entry, not from the editor language registry.
    expect(valueImportsOf("src/components/agent/AnswerCard.tsx")).not.toContain("src/lib/db/editor-language/index.ts");
  });

  test("a restored tab of a type no served engine states, or of a value that is not a string, renders in sql and never throws", () => {
    const catalog = bundledClientCatalog();
    const served = catalog.engines[0];
    if (served === undefined) throw new Error("the bundled client catalog serves no engine");
    // An array holding a served engine's tab type: an own-key lookup would coerce it to that tab type's key.
    const servedTabType = [served.client.editor.tabType];
    for (const type of ["a-later-engine", "", "constructor", "__proto__", { toString: 0 }, servedTabType, 42, null]) {
      expect([type, editorLanguageOfTabType(catalog, type)]).toEqual([type, "sql"]);
    }
  });

  test("a language no served engine states is drawn untinted", () => {
    const catalog = bundledClientCatalog();
    for (const language of [`acme-${randomUUID()}`, "", "constructor", "__proto__", "toString"]) {
      expect([language, languageAccent(catalog, language)]).toEqual([language, undefined]);
    }
  });

  test("a catalog stating two Monaco ids for one tab type, or two accents for one Monaco id, is refused by name", () => {
    // No two bundled engines state one tab type since DuckDB's move into its provider package, so LibreDB's entry is
    // crafted to state PostgreSQL's tab type, Monaco id and accent; LibreDB's own Monaco id and accent are the others.
    const base = bundledClientCatalog();
    const first = base.engines.find((engine) => engine.id === "postgres");
    const otherLanguage = base.engines.find((engine) => engine.id === "libredb");
    if (first === undefined || otherLanguage === undefined)
      throw new Error("the bundled catalog serves no postgres or libredb");
    expect(otherLanguage.client.editor.tabEditor.monacoId).not.toBe(first.client.editor.tabEditor.monacoId);
    expect(otherLanguage.client.editor.language.accent).not.toBe(first.client.editor.language.accent);
    const second = otherLanguage;
    const bundled = craftedCatalog(base, (catalog) => {
      const editor = engineIn(catalog, second.id).client.editor;
      editor.tabType = first.client.editor.tabType;
      editor.tabEditor.monacoId = first.client.editor.tabEditor.monacoId;
      editor.language.accent = first.client.editor.language.accent;
    });

    const twoLanguages = craftedCatalog(bundled, (catalog) => {
      engineIn(catalog, second.id).client.editor.tabEditor.monacoId = otherLanguage.client.editor.tabEditor.monacoId;
    });
    expect(() => editorLanguageOfTabType(twoLanguages, first.client.editor.tabType)).toThrow(
      new RegExp(`tab type ${JSON.stringify(first.client.editor.tabType)}`),
    );

    const twoAccents = craftedCatalog(bundled, (catalog) => {
      engineIn(catalog, second.id).client.editor.language.accent = otherLanguage.client.editor.language.accent;
    });
    expect(() => languageAccent(twoAccents, first.client.editor.tabEditor.monacoId)).toThrow(
      new RegExp(`Monaco id ${JSON.stringify(first.client.editor.tabEditor.monacoId)}`),
    );
  });

  test("no connection opens an sql tab with the no-connection execution UI", () => {
    expect(tabTypeOf(null)).toBe("sql");
    expect(executionUiOf(null)).toBe(NO_CONNECTION_EXECUTION_UI);
    const [engine] = bundledClientCatalog().engines;
    if (engine === undefined) throw new Error("the bundled catalog serves no engine");
    expect(tabTypeOf(engine)).toBe(engine.client.editor.tabType as ReturnType<typeof tabTypeOf>);
    expect(executionUiOf(engine)).toBe(engine.client.editor.executionUi);
  });
});
