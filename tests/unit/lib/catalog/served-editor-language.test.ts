/**
 * The server's reader of a connection's editor language (src/lib/catalog/served-editor-language.ts): the tab type the
 * capabilities ladder resolves, rendered in the Monaco id the served engines' records state for it, read by the
 * browser's own reader over the installed catalog's records, never from Studio's bundled tab type table. So a provider
 * package's engine is answered its package's Monaco id once no legacy declaration states its tab type, as the browser
 * answers it.
 *
 * The published catalog is the repository's packages as boot composes them (tests/helpers/planted-client-catalog.ts);
 * a crafted catalog changes record copies only (`withEngineRecord`), and every Monaco id a case invents is generated at
 * run time. No engine is named: the tab type a case changes is read from the bundled records by what their entries
 * state (`nonSqlTabLender`). Each case forgets the catalog it installs. No file mode, link, line ending or timer is
 * relied on.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { editorLanguageOfTabType } from "@/lib/catalog/editor-facts";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { servedEditorLanguageOf } from "@/lib/catalog/served-editor-language";
import type { EditorLanguage } from "@/lib/db/editor-language";
import { type EngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { ProviderCapabilities } from "@/lib/db/types";
import { resolveTabType } from "@/lib/editor/tab-language";
import { nonSqlTabLender, withCatalog, withEngineRecord } from "../../../helpers/package-catalog";
import { publishedServerCatalogWithFunctions } from "../../../helpers/planted-client-catalog";
import { valueImportsOf } from "../../../helpers/value-import-closure";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const MODULE = "src/lib/catalog/served-editor-language.ts";

/** Every name `module` imports by an import declaration, as `<specifier> :: <imported name>`, type imports included. */
function importedNames(module: string): string[] {
  const text = readFileSync(path.join(ROOT, module), "utf8");
  const source = ts.createSourceFile(module, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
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

/** The query language and dialect `record` declares, as the capabilities ladder reads them. */
function declaredPair(record: EngineRecord): Pick<ProviderCapabilities, "queryDialect" | "queryLanguage"> {
  const { queryLanguage, queryDialect } = record.client.editor;
  return {
    queryLanguage: queryLanguage as ProviderCapabilities["queryLanguage"],
    ...(queryDialect === null ? {} : { queryDialect: queryDialect as ProviderCapabilities["queryDialect"] }),
  };
}

describe("the server's reader of a connection's editor language", () => {
  test("the server reads a tab type's editor language with the browser's own reader, over the served records", async () => {
    expect(importedNames(MODULE)).toContain("@/lib/catalog/editor-facts :: editorLanguageOfTabType");
    const loaded = valueImportsOf(MODULE);
    expect(loaded.filter((module) => module.endsWith(".generated.ts"))).toEqual([]);
    expect(loaded).not.toContain("src/lib/editor/dialect-editors.ts");

    await withCatalog(await publishedServerCatalogWithFunctions(), () => {
      const browser = servedClientCatalog().catalog;
      let packages = 0;
      let nonSql = 0;
      for (const record of servedEngines().values()) {
        const pair = declaredPair(record);
        const answer = servedEditorLanguageOf(pair);
        expect([record.id, answer]).toEqual([record.id, editorLanguageOfTabType(browser, resolveTabType(pair))]);
        if (record.source.package !== null) packages += 1;
        if (answer !== "sql") nonSql += 1;
      }
      // Vacuity: the loop met a package's engine and an answer other than SQL.
      expect(packages).toBeGreaterThan(0);
      expect(nonSql).toBeGreaterThan(0);
    });
  });

  test("a tab type renders in the Monaco id the served records state for it, not Studio's bundled one", async () => {
    const lender = nonSqlTabLender();
    const { tabType } = lender.client.editor;
    const monacoId = `m${randomUUID().replaceAll("-", "")}` as EditorLanguage;
    let catalog = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
    const stating = [...catalog.engines.values()].filter(({ client }) => client.editor.tabType === tabType);
    for (const { id } of stating) {
      catalog = withEngineRecord(catalog, id, (record) => ({
        ...record,
        client: Object.freeze({
          ...record.client,
          editor: Object.freeze({
            ...record.client.editor,
            tabEditor: Object.freeze({ ...record.client.editor.tabEditor, monacoId }),
          }),
        }),
      }));
    }
    // Control: Studio's bundled table renders the tab type in the lender's own Monaco id, never the invented one.
    expect(lender.client.editor.tabEditor.monacoId).not.toBe(monacoId);
    expect(stating.map(({ id }) => id)).toContain(lender.id);

    await withCatalog(catalog, () => {
      expect(servedEditorLanguageOf(declaredPair(lender))).toBe(monacoId);
    });
  });
});
