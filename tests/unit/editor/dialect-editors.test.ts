import { describe, expect, test } from "bun:test";
import { EDITOR_LANGUAGES } from "@/lib/db/editor-language";
import { QUERY_LANGUAGE_TAB_TYPES } from "@/lib/db/engine-catalog/projection";
import { DIALECT_EDITORS } from "@/lib/editor/dialect-editors";
import { shippedEngines } from "../../helpers/shipped-engines";
import { legacyRows } from "../../helpers/legacy-rows";

/**
 * The tab type and Monaco language each legacy declaration states, read from its JSON: its dialect's name, or for a
 * declaration with no dialect the tab type Studio holds for its query language.
 */
const LEGACY_TABS = shippedEngines()
  .filter(({ layout }) => layout === "legacy")
  .map(({ declaration: { editor } }) => ({
    tabType:
      editor.dialect?.name ??
      QUERY_LANGUAGE_TAB_TYPES[editor.language.queryLanguage as keyof typeof QUERY_LANGUAGE_TAB_TYPES],
    monacoId: editor.language.monacoId,
  }));

describe("DIALECT_EDITORS", () => {
  // The record per tab type a legacy declaration states had LibreDB's as its last subject: no engine is served by the
  // legacy path since its move into its provider package (#3182), so the table holds no record and a tab type renders
  // in sql (backlog PP398).

  test("each tab type renders in the Monaco language its legacy declarations state", () => {
    const monacoIds: Readonly<Record<string, string>> = Object.fromEntries(
      Object.entries(legacyRows(DIALECT_EDITORS)).map(([type, editor]) => [type, editor.monacoId]),
    );
    expect(monacoIds).toEqual(Object.fromEntries(LEGACY_TABS.map(({ tabType, monacoId }) => [tabType, monacoId])));
  });

  test("every tab type renders in a language the editor language registry holds", () => {
    for (const [tabType, editor] of Object.entries(legacyRows(DIALECT_EDITORS))) {
      expect(Object.hasOwn(EDITOR_LANGUAGES, editor.monacoId), `the ${tabType} tab's language has no row`).toBe(true);
    }
  });

  test("is frozen", () => {
    expect(Object.isFrozen(DIALECT_EDITORS)).toBe(true);
  });

  test("freezes every record too, so no reader can change a tab type's language at run time", () => {
    for (const [tabType, editor] of Object.entries(legacyRows(DIALECT_EDITORS))) {
      expect(Object.isFrozen(editor), `the ${tabType} record is mutable`).toBe(true);
    }
  });
});
