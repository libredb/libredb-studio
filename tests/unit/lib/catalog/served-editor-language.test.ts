/**
 * The server's reader of an engine's editor language (src/lib/catalog/served-editor-language.ts): the tab type the
 * engine's record states, rendered in the Monaco id the served engines' records state for it, read by the browser's own
 * reader over the installed catalog's records, as the web editor's tab reads the same entry (`tabTypeOf`). So a provider
 * package's engine whose dialect and tab type are its own is answered its package's Monaco id (#3198).
 *
 * The published catalog is the repository's packages as boot composes them (tests/helpers/planted-client-catalog.ts);
 * a crafted catalog changes record copies only (`withEngineRecord`), and every dialect, tab type and Monaco id a case
 * invents is generated at run time. Each case forgets the catalog it installs. No file mode, link, line ending or timer
 * is relied on. */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { editorLanguageOfTabType, tabTypeOf } from "@/lib/catalog/editor-facts";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { servedEditorLanguageOf } from "@/lib/catalog/served-editor-language";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { servedEngines } from "@/lib/db/server-catalog";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";
import { withCatalog, withEngineRecord } from "../../../helpers/package-catalog";
import { publishedServerCatalogWithFunctions } from "../../../helpers/planted-client-catalog";
import { valueImportsOf } from "../../../helpers/value-import-closure";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const MODULE = "src/lib/catalog/served-editor-language.ts";

/** Every name `module` imports by an import declaration, as `<specifier> :: <imported name>`, type imports included. */
async function importedNames(module: string): Promise<string[]> {
  const text = readFileSync(path.join(ROOT, module), "utf8");
  const [source] = await parseSources([{ path: module, text, kind: ts.ScriptKind.TS }]);
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) return [];
    return bindings.elements.map(
      (element) =>
        `${statement.moduleSpecifier.getText(source).slice(1, -1)} :: ${(element.propertyName ?? element.name).text}`,
    );
  });
}

/** The browser's entry of engine `id` in `catalog`, which the test needs to exist. */
function entryOf(catalog: ReturnType<typeof servedClientCatalog>["catalog"], id: string) {
  const entry = catalog.engines.find((engine) => engine.id === id);
  if (entry === undefined) throw new Error(`the browser's catalog holds no entry of ${id}`);
  return entry;
}

describe("the server's reader of a connection's editor language", () => {
  test("the server reads a tab type's editor language with the browser's own reader, over the served records", async () => {
    expect(await importedNames(MODULE)).toContain("@/lib/catalog/editor-facts :: editorLanguageOfTabType");
    const loaded = valueImportsOf(MODULE);
    expect(loaded.filter((module) => module.endsWith(".generated.ts"))).toEqual([]);

    await withCatalog(await publishedServerCatalogWithFunctions(), () => {
      const browser = servedClientCatalog().catalog;
      let packages = 0;
      let nonSql = 0;
      for (const record of servedEngines().values()) {
        const answer = servedEditorLanguageOf(record);
        expect([record.id, answer]).toEqual([
          record.id,
          editorLanguageOfTabType(browser, tabTypeOf(entryOf(browser, record.id))),
        ]);
        if (record.source.package !== null) packages += 1;
        if (answer !== "sql") nonSql += 1;
      }
      // Vacuity: the loop met a package's engine and an answer other than SQL.
      expect(packages).toBeGreaterThan(0);
      expect(nonSql).toBeGreaterThan(0);
    });
  });

  test("a package engine whose dialect and tab type are its own is answered its record's Monaco id, as the web editor's tab answers it", async () => {
    const published = await publishedServerCatalogWithFunctions();
    const planted = [...published.engines.values()].find((record) => record.source.package !== null);
    if (planted === undefined) throw new Error("the published catalog serves no package engine");
    const dialect = `d-${randomUUID()}`;
    const tabType = `t-${randomUUID()}`;
    const monacoId = `m-${randomUUID()}` as EditorLanguage;
    const catalog = withEngineRecord(published, planted.id, (engine) => ({
      ...engine,
      client: {
        ...engine.client,
        editor: {
          ...engine.client.editor,
          queryDialect: dialect,
          tabType,
          tabEditor: { ...engine.client.editor.tabEditor, monacoId },
        },
      },
    }));

    await withCatalog(catalog, () => {
      const record = servedEngines().get(planted.id);
      if (record === undefined) throw new Error(`the installed catalog holds no record of ${planted.id}`);
      const answer = servedEditorLanguageOf(record);
      expect(answer).toBe(monacoId);
      const browser = servedClientCatalog().catalog;
      expect(answer).toBe(editorLanguageOfTabType(browser, tabTypeOf(entryOf(browser, planted.id))));
    });
  });
});
