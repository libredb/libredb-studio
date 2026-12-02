/**
 * The names an engine declaration states that only Studio's own tables give meaning to: its explain format, its query
 * language, its Monaco language, unless it states that language's console as data, and, where it states SQL text, its
 * formatter language (docs/providers/CONTRACT.md, M-48, S-4 and S-23). The SDK's schema admits each by its form alone,
 * so the schema names no engine; Studio holds the membership rule here, on its own side. A query dialect is no held
 * name: an engine names its own (M-50), and the catalog's set rules keep it from shadowing a bundled one
 * (`catalogConflicts`, C-106).
 *
 * `unheldNamePointers` is pure and engine-neutral: it reads the tables it is handed (`HeldNames`), never one of
 * Studio's, so admission's import closure stays free of every table keyed by engine id. Boot hands admission Studio's
 * tables (`STUDIO_HELD_NAMES`, src/lib/db/studio-held-names.ts), and the declaration generator holds every legacy
 * declaration to the same tables. Membership is `includes` over a frozen array, so an inherited member of an object
 * (`constructor`, `toString`) is never a held name.
 */
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";

/** The names Studio holds for each member, each a frozen array. */
export interface HeldNames {
  /** The formats Studio holds an explain strategy for. */
  readonly explainFormats: readonly string[];
  /** The query languages Studio holds a tab type for. */
  readonly queryLanguages: readonly string[];
  /** The Monaco languages Studio holds, by its own editor code or by a bundled declaration's console data. */
  readonly monacoLanguages: readonly string[];
  /** The sql-formatter languages Studio's own engines state. */
  readonly formatterLanguages: readonly string[];
}

type Editor = EngineDeclaration["editor"];

/** The members of an engine declaration the check reads. */
export interface NamingEngine {
  readonly editor: {
    readonly explainFormat: Editor["explainFormat"];
    readonly language: Pick<Editor["language"], "queryLanguage" | "monacoId" | "consoleData">;
  };
  readonly sqlText: {
    readonly grammar: Pick<NonNullable<EngineDeclaration["sqlText"]>["grammar"], "formatterLanguage">;
  } | null;
}

/**
 * The JSON Pointer, relative to the engine, of every name `engine` states that `held` does not hold, in the manifest's
 * member order: the explain format only where it is not null, then the query language, the Monaco language and the
 * formatter language, which an engine whose `sqlText` is null does not state. A Monaco language whose console the
 * engine states as data (`editor.language.consoleData`) is held by that data: the editor draws, completes and parses it
 * from the data alone, so it names no code of Studio's.
 */
export function unheldNamePointers(engine: NamingEngine, held: HeldNames): readonly string[] {
  const { explainFormat, language } = engine.editor;
  const stated: [string | null, readonly string[], string][] = [
    [explainFormat, held.explainFormats, "/editor/explainFormat"],
    [language.queryLanguage, held.queryLanguages, "/editor/language/queryLanguage"],
    [language.consoleData === undefined ? language.monacoId : null, held.monacoLanguages, "/editor/language/monacoId"],
    [
      engine.sqlText === null ? null : engine.sqlText.grammar.formatterLanguage,
      held.formatterLanguages,
      "/sqlText/grammar/formatterLanguage",
    ],
  ];
  return stated.filter(([name, names]) => name !== null && !names.includes(name)).map(([, , pointer]) => pointer);
}
