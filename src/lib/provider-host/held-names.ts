/**
 * The names an engine declaration states that only Studio's own tables give meaning to: its explain format and each of
 * the other explain formats a session may state, its query
 * language, its Monaco language, unless it states that language's console or tokenizer as data, and, where it states SQL
 * text, its formatter language (docs/providers/CONTRACT.md, M-48, S-4 and S-23). The SDK's schema admits each by its form alone,
 * so the schema names no engine; Studio holds the membership rule here, on its own side. A query dialect is no held
 * name: an engine names its own (M-50), and the catalog's set rules refuse one another package states or Studio's held
 * editor tables hold (`catalogConflicts`, C-106).
 *
 * `unheldNamePointers` is pure and engine-neutral: it reads the tables it is handed (`HeldNames`), never one of
 * Studio's, so admission's import closure stays free of every table keyed by engine id. Boot hands admission Studio's
 * tables (`STUDIO_HELD_NAMES`, src/lib/db/studio-held-names.ts). Membership is `includes` over a frozen array, so an
 * inherited member of an object
 * (`constructor`, `toString`) is never a held name.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { composeSqlSegments } from "@/lib/db/sql-segments-compose";

/** The names Studio holds for each member, each a frozen array. */
export interface HeldNames {
  /** The formats Studio holds an explain strategy for. */
  readonly explainFormats: readonly string[];
  /** The query languages Studio holds a tab type for. */
  readonly queryLanguages: readonly string[];
  /** The Monaco languages Studio holds by its own editor code. */
  readonly monacoLanguages: readonly string[];
  /**
   * The Monaco languages the installed editor registers itself, which a language stated as data may not take: Monaco's
   * own registration of such an id would win over the data, silently.
   */
  readonly editorOwnLanguages: readonly string[];
  /** The languages Studio's SQL formatter formats. */
  readonly formatterLanguages: readonly string[];
}

type Editor = EngineDeclaration["editor"];

/** The members of an engine declaration the check reads. */
export interface NamingEngine {
  readonly editor: {
    readonly explainFormat?: Editor["explainFormat"];
    readonly explainFormatAlternatives?: Editor["explainFormatAlternatives"];
    readonly language: Pick<
      Editor["language"],
      "queryLanguage" | "monacoId" | "consoleData" | "tokenizerData" | "completionData"
    >;
  };
  readonly sqlText?: {
    readonly grammar: Pick<NonNullable<EngineDeclaration["sqlText"]>["grammar"], "formatterLanguage">;
  };
}

/**
 * The JSON Pointer, relative to the engine, of every name `engine` states that `held` does not hold, in the manifest's
 * member order: the explain format only where it is stated, then each of its other explain formats, then the query
 * language, the Monaco language and the
 * formatter language, which an engine that leaves its `sqlText` out does not state. A Monaco language whose console or
 * tokenizer the engine states as data (`editor.language.consoleData` or `tokenizerData`) is held by that data: the
 * editor draws it, and a console it completes and parses, from the data alone, so it names no code of Studio's. Such an
 * id is unheld where the installed editor registers it itself (`editorOwnLanguages`), since the browser's registration
 * of the data then finds the id taken and Monaco's own language would draw the tabs instead. The one exception is a
 * tokenizer stated with a completion table beside it under a language Studio holds (`monacoLanguages`): Studio's
 * language keeps drawing and formatting the tabs, and the tokenizer only reads the cursor's position for the table,
 * which completes that engine's editors alone (`declaredEngineCompletions` in src/lib/db/editor-language). A tokenizer
 * stated alone under a held language would neither draw nor complete anything, so it leaves the language unheld.
 */
export function unheldNamePointers(engine: NamingEngine, held: HeldNames): readonly string[] {
  const { language } = engine.editor;
  // Each member the engine leaves out is read at its absent reading (`absentReading`), its SQL text by its composer.
  const { sqlText } = composeSqlSegments(engine);
  const explainFormat = engine.editor.explainFormat ?? absentReading("engines[].editor.explainFormat");
  const alternatives: readonly string[] =
    engine.editor.explainFormatAlternatives ?? absentReading("engines[].editor.explainFormatAlternatives");
  const stated: [string | null, (name: string) => boolean, string][] = [
    [explainFormat, (name) => held.explainFormats.includes(name), "/editor/explainFormat"],
    ...alternatives.map((format, index): [string | null, (name: string) => boolean, string] => [
      format,
      (name) => held.explainFormats.includes(name),
      `/editor/explainFormatAlternatives/${index}`,
    ]),
    [language.queryLanguage, (name) => held.queryLanguages.includes(name), "/editor/language/queryLanguage"],
    [language.monacoId, (name) => monacoLanguageHeld(language, name, held), "/editor/language/monacoId"],
    [
      sqlText === null ? null : sqlText.grammar.formatterLanguage,
      (name) => held.formatterLanguages.includes(name),
      "/sqlText/grammar/formatterLanguage",
    ],
  ];
  return stated.filter(([name, isHeld]) => name !== null && !isHeld(name)).map(([, , pointer]) => pointer);
}

/**
 * Whether `held` holds the Monaco language `name` that `language` states: by the console stated as data where the
 * installed editor does not register `name` itself; by the tokenizer stated as data, under a language Studio holds only
 * with a completion table beside it and otherwise where the installed editor does not register `name` itself; and,
 * with no data, where Studio holds `name`.
 */
function monacoLanguageHeld(language: NamingEngine["editor"]["language"], name: string, held: HeldNames): boolean {
  if (language.consoleData !== undefined) return !held.editorOwnLanguages.includes(name);
  if (language.tokenizerData !== undefined) {
    return held.monacoLanguages.includes(name)
      ? language.completionData !== undefined
      : !held.editorOwnLanguages.includes(name);
  }
  return held.monacoLanguages.includes(name);
}
