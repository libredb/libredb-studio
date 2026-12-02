/**
 * The names an engine declaration states that only Studio's own tables give meaning to: its explain format, its query
 * language, its Monaco language, unless it states that language's console or tokenizer as data, and, where it states SQL
 * text, its formatter language (docs/providers/CONTRACT.md, M-48, S-4 and S-23). The SDK's schema admits each by its form alone,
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
  /**
   * The Monaco languages the installed editor registers itself, which a language stated as data may not take: Monaco's
   * own registration of such an id would win over the data, silently.
   */
  readonly editorOwnLanguages: readonly string[];
  /** The sql-formatter languages Studio's own engines state. */
  readonly formatterLanguages: readonly string[];
}

type Editor = EngineDeclaration["editor"];

/** The members of an engine declaration the check reads. */
export interface NamingEngine {
  readonly editor: {
    readonly explainFormat: Editor["explainFormat"];
    readonly language: Pick<Editor["language"], "queryLanguage" | "monacoId" | "consoleData" | "tokenizerData">;
  };
  readonly sqlText: {
    readonly grammar: Pick<NonNullable<EngineDeclaration["sqlText"]>["grammar"], "formatterLanguage">;
  } | null;
}

/**
 * The JSON Pointer, relative to the engine, of every name `engine` states that `held` does not hold, in the manifest's
 * member order: the explain format only where it is not null, then the query language, the Monaco language and the
 * formatter language, which an engine whose `sqlText` is null does not state. A Monaco language whose console or
 * tokenizer the engine states as data (`editor.language.consoleData` or `tokenizerData`) is held by that data: the
 * editor draws it, and a console it completes and parses, from the data alone, so it names no code of Studio's. Such an
 * id is unheld where the installed editor registers it itself (`editorOwnLanguages`), since the browser's registration
 * of the data then finds the id taken and Monaco's own language would draw the tabs instead.
 */
export function unheldNamePointers(engine: NamingEngine, held: HeldNames): readonly string[] {
  const { explainFormat, language } = engine.editor;
  const statedAsData = language.consoleData !== undefined || language.tokenizerData !== undefined;
  const stated: [string | null, (name: string) => boolean, string][] = [
    [explainFormat, (name) => held.explainFormats.includes(name), "/editor/explainFormat"],
    [language.queryLanguage, (name) => held.queryLanguages.includes(name), "/editor/language/queryLanguage"],
    [
      language.monacoId,
      (name) => (statedAsData ? !held.editorOwnLanguages.includes(name) : held.monacoLanguages.includes(name)),
      "/editor/language/monacoId",
    ],
    [
      engine.sqlText === null ? null : engine.sqlText.grammar.formatterLanguage,
      (name) => held.formatterLanguages.includes(name),
      "/sqlText/grammar/formatterLanguage",
    ],
  ];
  return stated.filter(([name, isHeld]) => name !== null && !isHeld(name)).map(([, , pointer]) => pointer);
}
