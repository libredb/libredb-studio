/**
 * The editor's entry readers (src/lib/catalog/editor-facts.ts): the tab type, the Monaco language, the accent and the
 * execution UI read from the served engines' catalog entries, never from a generated record; the inputs a restored tab
 * or an old ledger hands them; and the catalog defects they refuse by name.
 *
 * Every catalog here is the browser's copy of the published catalog, or a crafted copy of it.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  editorLanguageOfTabType,
  executionUiOf,
  languageAccent,
  planOfferOf,
  tabTypeOf,
} from "@/lib/catalog/editor-facts";
import { NO_CONNECTION_EXECUTION_UI } from "@/lib/db/execution-ui/no-connection";
import { craftedCatalog, engineIn } from "../../../helpers/planted-editor-engine";
import { publishedClientCatalog } from "../../../helpers/planted-client-catalog";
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

describe("the editor's entry readers", () => {
  test("the entry readers load no generated module", () => {
    const closure = valueImportClosure("src/lib/catalog/editor-facts.ts");
    expect(closure.unresolved).toEqual([]);
    expect(closure.modules.filter((path) => path.endsWith(".generated.ts"))).toEqual([]);
    for (const forbidden of [
      "src/lib/db/editor-language/index.ts",
      "src/lib/db/type-id.ts",
      "src/lib/db/compatibility.ts",
    ]) {
      expect([forbidden, closure.modules.includes(forbidden)]).toEqual([forbidden, false]);
    }
  });

  test("the editor's fact readers import no generated module", () => {
    for (const reader of FACT_READERS) {
      const imported = valueImportsOf(reader);
      expect([reader, imported.filter((path) => path.endsWith(".generated.ts"))]).toEqual([reader, []]);
    }
    // The answer card reads its accent from the entry, not from the editor language registry.
    expect(valueImportsOf("src/components/agent/AnswerCard.tsx")).not.toContain("src/lib/db/editor-language/index.ts");
  });

  test("a restored tab of a type no served engine states, or of a value that is not a string, renders in sql and never throws", () => {
    const catalog = publishedClientCatalog();
    const served = catalog.engines[0];
    if (served === undefined) throw new Error("the published client catalog serves no engine");
    // An array holding a served engine's tab type: an own-key lookup would coerce it to that tab type's key.
    const servedTabType = [served.client.editor.tabType];
    for (const type of ["a-later-engine", "", "constructor", "__proto__", { toString: 0 }, servedTabType, 42, null]) {
      expect([type, editorLanguageOfTabType(catalog, type)]).toEqual([type, "sql"]);
    }
  });

  test("a language no served engine states is drawn untinted", () => {
    const catalog = publishedClientCatalog();
    for (const language of [`acme-${randomUUID()}`, "", "constructor", "__proto__", "toString"]) {
      expect([language, languageAccent(catalog, language)]).toEqual([language, undefined]);
    }
  });

  test("a catalog stating two Monaco ids for one tab type, or two accents for one Monaco id, is refused by name", () => {
    // The published catalog, every package the distribution lists.
    const published = publishedClientCatalog();
    const first = published.engines.find((engine) =>
      published.engines.some(
        (other) => other !== engine && other.client.editor.tabType === engine.client.editor.tabType,
      ),
    );
    const second = published.engines.find(
      (other) => other !== first && other.client.editor.tabType === first?.client.editor.tabType,
    );
    if (first === undefined || second === undefined) throw new Error("no tab type is stated by two published engines");
    const otherLanguage = published.engines.find(
      (engine) => engine.client.editor.tabEditor.monacoId !== first.client.editor.tabEditor.monacoId,
    );
    if (otherLanguage === undefined) throw new Error("every published engine states one Monaco id");

    const twoLanguages = craftedCatalog(published, (catalog) => {
      engineIn(catalog, second.id).client.editor.tabEditor.monacoId = otherLanguage.client.editor.tabEditor.monacoId;
    });
    expect(() => editorLanguageOfTabType(twoLanguages, first.client.editor.tabType)).toThrow(
      new RegExp(`tab type ${JSON.stringify(first.client.editor.tabType)}`),
    );

    const twoAccents = craftedCatalog(published, (catalog) => {
      engineIn(catalog, second.id).client.editor.language.accent = otherLanguage.client.editor.language.accent;
    });
    expect(() => languageAccent(twoAccents, first.client.editor.tabEditor.monacoId)).toThrow(
      new RegExp(`Monaco id ${JSON.stringify(first.client.editor.tabEditor.monacoId)}`),
    );
  });

  test("no connection opens an sql tab with the no-connection execution UI", () => {
    expect(tabTypeOf(null)).toBe("sql");
    expect(executionUiOf(null)).toBe(NO_CONNECTION_EXECUTION_UI);
    const [engine] = publishedClientCatalog().engines;
    if (engine === undefined) throw new Error("the published catalog serves no engine");
    expect(tabTypeOf(engine)).toBe(engine.client.editor.tabType as ReturnType<typeof tabTypeOf>);
    expect(executionUiOf(engine)).toBe(engine.client.editor.executionUi);
  });

  test("an engine's plan is asked as its entry states, and no plan is asked with no connection open", () => {
    expect(planOfferOf(null)).toBeNull();
    const { engines } = publishedClientCatalog();
    for (const engine of engines) {
      expect([engine.id, planOfferOf(engine)]).toEqual([engine.id, engine.client.editor.plan]);
    }
    // Vacuity: the published catalog serves an engine whose entry states how its plan is asked, and one that states none.
    expect(engines.some((engine) => engine.client.editor.plan !== null)).toBe(true);
    expect(engines.some((engine) => engine.client.editor.plan === null)).toBe(true);
  });
});
