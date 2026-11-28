/**
 * The inputs the dialect registries did not exist for, each answered as before them (vector-family spec 3.8):
 * a tab type a later release saved, and a dialect with no record of Studio's, which a host's own declaration or a
 * provider package's own dialect names. The capability ladder stays the server's reading; the browser reads each
 * editor fact from the served engine's catalog entry (src/lib/catalog/editor-facts.ts), and the last two describes
 * hold that reading: a package engine's facts are its entry's, and every bundled engine's entry equals what the ladder
 * and the generated records answer today.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { editorLanguageOfTabType, executionUiOf, languageAccent, tabTypeOf } from "@/lib/catalog/editor-facts";
import { EDITOR_LANGUAGES } from "@/lib/db/editor-language";
import { EXECUTION_UI } from "@/lib/db/execution-ui";
import { dialectSpec } from "@/lib/db/query-dialects";
import type { ProviderCapabilities } from "@/lib/db/types";
import { DIALECT_EDITORS } from "@/lib/editor/dialect-editors";
import { editorLanguageForTabType, resolveTabType } from "@/lib/editor/tab-language";
import { historyMaskOf } from "@/lib/history-mask";
import type { DatabaseType, QueryTab } from "@/lib/types";
import { readCensusCapabilities } from "../../helpers/census-capabilities";
import { bundledClientCatalog } from "../../helpers/engine-catalog";
import { craftedCatalog, engineIn, plantedEditorEngine } from "../../helpers/planted-editor-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "json",
    supportsExplain: false,
    supportsExternalQueryLimiting: false,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

describe("a tab restored from storage with a type this release has no record for", () => {
  test("renders in sql, as it did before the registry, and never throws", () => {
    // A later release persists tabs of a type this one lacks; a host on this package version may restore them.
    for (const type of ["a-later-engine", "another-later-engine", "", "constructor", "toString", "__proto__"]) {
      expect(editorLanguageForTabType(type as QueryTab["type"])).toBe("sql");
    }
  });
});

describe("a host declaring a dialect this release has no record for", () => {
  test("gets the tab type its language gives, as before the registry", () => {
    for (const dialect of ["a-later-engine", "constructor", "__proto__"]) {
      const caps = makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] });
      expect(resolveTabType(caps)).toBe("mongodb");
      expect(resolveTabType({ ...caps, queryLanguage: "promql" })).toBe("promql");
      expect(resolveTabType({ ...caps, queryLanguage: "influxql" })).toBe("influxql");
      expect(resolveTabType({ ...caps, queryLanguage: "sql" })).toBe("sql");
    }
  });
});

describe("a value that is not a string where a tab type or a dialect is expected", () => {
  // A restored tab's type is whatever JSON localStorage holds, and a host's capabilities whatever its code passes,
  // so neither is checked against the union at run time. Before the registries every such value missed every
  // `===` comparison; an own-key lookup would instead coerce it to a key, read `["etcd"]` as `etcd`, and throw on
  // an object whose `toString` is not callable, inside a render.
  const NOT_STRINGS: readonly unknown[] = [{ toString: 0 }, ["etcd"], ["redis"], 42, true, null];

  test("renders a restored tab in sql and never throws", () => {
    for (const type of NOT_STRINGS) {
      expect(editorLanguageForTabType(type as QueryTab["type"])).toBe("sql");
    }
  });

  test("gives the tab type its language gives, as a dialect with no record does", () => {
    for (const dialect of NOT_STRINGS) {
      const caps = makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] });
      expect(resolveTabType(caps)).toBe("mongodb");
      expect(resolveTabType({ ...caps, queryLanguage: "sql" })).toBe("sql");
    }
  });
});

describe("capabilities that have not arrived", () => {
  test("open an SQL tab that renders in sql, while provider-meta is in flight or after it failed", () => {
    expect(resolveTabType(undefined)).toBe("sql");
    expect(resolveTabType(null)).toBe("sql");
    expect(editorLanguageForTabType(resolveTabType(undefined))).toBe("sql");
  });
});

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

    // A crafted catalog in which one engine states a tab type no generated record holds, rendered in a Monaco id
    // whose accent every engine stating it changes to another language's: the readers answer the entry's values.
    const bundled = bundledClientCatalog();
    const [first] = bundled.engines;
    if (first === undefined) throw new Error("the bundled catalog serves no engine");
    const language = bundled.engines.find(
      (other) => other.client.editor.tabEditor.monacoId !== first.client.editor.tabEditor.monacoId,
    );
    const accentDonor = bundled.engines.find(
      (other) =>
        other.client.editor.tabEditor.monacoId !== first.client.editor.tabEditor.monacoId &&
        other.client.editor.tabEditor.monacoId !== language?.client.editor.tabEditor.monacoId,
    );
    if (language === undefined || accentDonor === undefined)
      throw new Error("the bundled catalog states too few languages");
    const monacoId = language.client.editor.tabEditor.monacoId;
    const accent = accentDonor.client.editor.language.accent;
    const tabType = `acme-tab-${randomUUID()}`;
    const crafted = craftedCatalog(bundled, (copy) => {
      const edited = engineIn(copy, first.id);
      edited.client.editor.tabType = tabType;
      edited.client.editor.tabEditor.monacoId = monacoId;
      for (const engine of copy.engines) {
        if (engine.client.editor.tabEditor.monacoId === monacoId) engine.client.editor.language.accent = accent;
      }
    });
    const craftedEngine = crafted.engines.find(({ id }) => id === first.id);
    if (craftedEngine === undefined) throw new Error("the crafted catalog lost an engine");
    expect(tabTypeOf(craftedEngine)).toBe(tabType as QueryTab["type"]);
    expect(editorLanguageOfTabType(crafted, tabType)).toBe(monacoId as ReturnType<typeof editorLanguageOfTabType>);
    expect(languageAccent(crafted, monacoId)).toBe(accent);
    expect(accent).not.toBe(language.client.editor.language.accent);
  });
});

/** What a fact read two ways answered for one engine: today's reading, and the entry's. */
type FactPair = readonly [unknown, unknown];

/**
 * Each editor fact of `id`, as today's reading answers it (the provider's pre-connect capabilities through the
 * capability ladder and the generated records) and as the entry readers answer it over `catalog`'s copy of the entry.
 * Neither side is computed from the other.
 */
function editorFactPairs(
  catalog: ClientCatalog,
  id: string,
  capabilities: ProviderCapabilities,
): Readonly<Record<string, FactPair>> {
  const engine = catalog.engines.find((served) => served.id === id);
  if (engine === undefined) throw new Error(`the catalog serves no ${id}`);
  const { editor } = engine.client;
  const tabType = resolveTabType(capabilities);
  const monacoId = editorLanguageForTabType(tabType);
  const dialect = dialectSpec(capabilities) ?? null;
  return {
    "tab type": [tabType, tabTypeOf(engine)],
    "Monaco id": [monacoId, editorLanguageOfTabType(catalog, tabTypeOf(engine))],
    accent: [EDITOR_LANGUAGES[monacoId].accent, languageAccent(catalog, editor.tabEditor.monacoId)],
    console: [EDITOR_LANGUAGES[monacoId].console !== undefined, editor.language.console],
    "dialect row": [dialect, editor.dialect],
    "query dialect": [capabilities.queryDialect ?? null, editor.queryDialect],
    "dialect tab type": [capabilities.queryDialect ?? null, editor.dialect === null ? null : editor.tabType],
    "query language": [capabilities.queryLanguage, editor.queryLanguage],
    "history mask": [dialect?.historyMask ?? undefined, historyMaskOf(editor.dialect)],
    "execution UI": [EXECUTION_UI[id as DatabaseType], executionUiOf(engine)],
    "explain format": [capabilities.explainFormat ?? null, editor.explainFormat],
    "explain support": [capabilities.supportsExplain, editor.explainFormat !== null],
  };
}

/** Every engine and fact of `catalog` whose two readings differ, as `<id>: <fact>`. */
function editorFactDifferences(
  catalog: ClientCatalog,
  capabilities: Readonly<Record<string, ProviderCapabilities>>,
): string[] {
  return catalog.engines.flatMap(({ id }) =>
    Object.entries(editorFactPairs(catalog, id, capabilities[id] as ProviderCapabilities))
      .filter(([, [today, entry]]) => !Bun.deepEquals(today, entry, true))
      .map(([fact]) => `${id}: ${fact}`),
  );
}

describe("every bundled engine's editor facts", () => {
  test(
    "every bundled engine's editor facts from its entry equal the generated records",
    async () => {
      const capabilities = await readCensusCapabilities();
      const catalog = bundledClientCatalog();
      expect(catalog.engines.map(({ id }) => id).sort()).toEqual(Object.keys(capabilities).sort());
      expect(editorFactDifferences(catalog, capabilities)).toEqual([]);

      // The key sets: the tab types the engines state are the tab types Studio's editors hold, and their Monaco ids
      // the languages Studio's code holds.
      expect(new Set(catalog.engines.map((engine) => engine.client.editor.tabType))).toEqual(
        new Set(Object.keys(DIALECT_EDITORS)),
      );
      expect(new Set(catalog.engines.map((engine) => engine.client.editor.tabEditor.monacoId))).toEqual(
        new Set(Object.keys(EDITOR_LANGUAGES)),
      );

      // The comparison is not vacuous: one fact changed for one engine in a crafted copy fails by that engine and fact.
      const [first] = catalog.engines;
      if (first === undefined) throw new Error("the bundled catalog serves no engine");
      const crafted = craftedCatalog(catalog, (copy) => {
        engineIn(copy, first.id).client.editor.executionUi.commitKeyword = `K${randomUUID().replaceAll("-", "")}`;
      });
      expect(editorFactDifferences(crafted, capabilities)).toEqual([`${first.id}: execution UI`]);

      // The stated dialect name is compared as stated, not inferred from the dialect row and the tab type.
      const renamed = craftedCatalog(catalog, (copy) => {
        engineIn(copy, first.id).client.editor.queryDialect = `acme-dialect-${randomUUID()}`;
      });
      expect(editorFactDifferences(renamed, capabilities)).toEqual([`${first.id}: query dialect`]);
    },
    { timeout: 120_000 },
  );
});
