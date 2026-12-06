/**
 * The names Studio holds (src/lib/db/studio-held-names.ts), the tables admission and the declaration generator hold a
 * declared explain format, query language, Monaco language and formatter language to: each is read from the table of
 * Studio's that gives the name its meaning, and every name an engine of a bundled provider package states is held,
 * since admission refuses a package naming one Studio does not hold and boot would then serve none of its engines. A query dialect is an engine's own name, held by none of them.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { supportedDialects } from "sql-formatter";
import { EDITOR_LANGUAGES } from "@/lib/db/editor-language";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { QUERY_LANGUAGE_TAB_TYPES } from "@/lib/db/engine-catalog/projection";
import { STUDIO_HELD_NAMES } from "@/lib/db/studio-held-names";
import { MONACO_OWN_LANGUAGES } from "@/lib/editor/monaco-languages.generated";
import { EXPLAIN_FORMATS, getExplainStrategy } from "@/lib/explain";
import { type NamingEngine, unheldNamePointers } from "@/lib/provider-host/held-names";

const REPOSITORY_ROOT = path.join(import.meta.dir, "../../../..");

const sorted = (names: Iterable<string>): string[] => [...names].sort();

/** The query language each engine of each bundled provider package states, read from its manifest. */
function bundledPackageQueryLanguages(): ReadonlySet<string> {
  const bundled: { readonly packages: readonly string[] } = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "distribution/bundled-providers.json"), "utf8"),
  );
  return new Set(
    bundled.packages.flatMap((directory) => {
      const manifest: {
        readonly engines: readonly { readonly editor: { readonly language: { readonly queryLanguage: string } } }[];
      } = JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, directory, "libredb-provider.json"), "utf8"));
      return manifest.engines.map((engine) => engine.editor.language.queryLanguage);
    }),
  );
}

describe("STUDIO_HELD_NAMES", () => {
  test("Studio's held names are its editor languages, the installed editor's own languages, the languages its SQL formatter formats, its explain strategies and its query languages' tab types", () => {
    expect(STUDIO_HELD_NAMES.monacoLanguages).toEqual(Object.keys(HELD_EDITOR_LANGUAGES));
    expect(sorted(STUDIO_HELD_NAMES.monacoLanguages)).toEqual(sorted(Object.keys(EDITOR_LANGUAGES)));
    expect(STUDIO_HELD_NAMES.formatterLanguages).toEqual(sorted(supportedDialects));
    expect(STUDIO_HELD_NAMES.explainFormats).toEqual(EXPLAIN_FORMATS);
    expect(EXPLAIN_FORMATS.length).toBeGreaterThan(0);
    expect(EXPLAIN_FORMATS.filter((format) => getExplainStrategy(format)?.format !== format)).toEqual([]);
    expect(STUDIO_HELD_NAMES.queryLanguages).toEqual(Object.keys(QUERY_LANGUAGE_TAB_TYPES));
    expect(STUDIO_HELD_NAMES.editorOwnLanguages).toBe(MONACO_OWN_LANGUAGES);
    // Every query language's tab type is drawn: an engine of a bundled provider package states the language, whose tabs
    // open under that tab type in the Monaco language it states.
    const packageLanguages = bundledPackageQueryLanguages();
    expect(STUDIO_HELD_NAMES.queryLanguages.filter((name) => !packageLanguages.has(name))).toEqual([]);
    expect(Object.isFrozen(STUDIO_HELD_NAMES)).toBe(true);
    for (const names of Object.values(STUDIO_HELD_NAMES)) expect(Object.isFrozen(names)).toBe(true);
  });

  test("the dialect is not a held name; the Monaco language and the query language are", () => {
    expect(Object.keys(STUDIO_HELD_NAMES)).toEqual([
      "explainFormats",
      "queryLanguages",
      "monacoLanguages",
      "editorOwnLanguages",
      "formatterLanguages",
    ]);
    expect(STUDIO_HELD_NAMES.monacoLanguages).toEqual(Object.keys(HELD_EDITOR_LANGUAGES));
    expect(STUDIO_HELD_NAMES.queryLanguages).toEqual(Object.keys(QUERY_LANGUAGE_TAB_TYPES));
  });

  test("Monaco's json is an editor language Studio holds of its own, with the facts every JSON declaration states", () => {
    const json = { accent: "border-hue-cyan/40", console: false };
    expect<unknown>(HELD_EDITOR_LANGUAGES.json).toEqual(json);
    expect(STUDIO_HELD_NAMES.monacoLanguages).toContain("json");
    expect(Object.hasOwn(EDITOR_LANGUAGES, "json")).toBe(true);
  });

  test("every name an engine of a bundled provider package states is one Studio holds", () => {
    const bundled: { readonly packages: readonly string[] } = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "distribution/bundled-providers.json"), "utf8"),
    );
    const unheld = bundled.packages.flatMap((directory) => {
      const manifest: { readonly engines: readonly (NamingEngine & { readonly id: string })[] } = JSON.parse(
        readFileSync(path.join(REPOSITORY_ROOT, directory, "libredb-provider.json"), "utf8"),
      );
      return manifest.engines.flatMap((engine) =>
        unheldNamePointers(engine, STUDIO_HELD_NAMES).map((pointer) => `${directory} ${engine.id}${pointer}`),
      );
    });

    expect(bundled.packages.length).toBeGreaterThan(0);
    expect(unheld).toEqual([]);
  });
});
