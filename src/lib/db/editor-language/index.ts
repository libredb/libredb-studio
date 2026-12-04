import type * as Monaco from "monaco-editor";
import { MONGODB_JSON_COMPLETIONS } from "@/lib/db/providers/document/mongodb/editor-language";
import { FIRESTORE_EDITOR_LANGUAGE } from "@/lib/db/providers/document/firestore/editor-language";
import { LIBREDB_EDITOR_LANGUAGE } from "@/lib/db/providers/embedded/libredb-editor-language";
import { CYPHER_EDITOR_LANGUAGE } from "@/lib/db/providers/graph/neo4j/editor-language";
import { ETCD_EDITOR_LANGUAGE } from "@/lib/db/providers/keyvalue/etcd/editor-language";
import { S3_EDITOR_LANGUAGE } from "@/lib/db/providers/objectstore/s3/editor-language";
import { KUBECTL_EDITOR_LANGUAGE } from "@/lib/db/providers/platform/kubernetes/editor-language";
import { INFLUXQL_EDITOR_LANGUAGE } from "@/lib/db/providers/timeseries/influxdb/influxql-editor-language";
import { PROMQL_EDITOR_LANGUAGE } from "@/lib/db/providers/timeseries/prometheus/editor-language";
import { BUNDLED_EDITOR_LANGUAGES } from "@/lib/db/engine-catalog/query-editor.generated";
import type { EditorLanguageEntry } from "@/lib/db/engine-catalog/projection";
import { compileCompletions } from "@libredb/provider-sdk/completion";
import type { ConsoleData, EditorCompletion, EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { compileTokenizer } from "@libredb/provider-sdk/tokenizer";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { formatConsole } from "@/lib/db/console/format";
import { registerConsoleLanguage } from "@/lib/editor/console-language";
import { registerDeclaredCompletions } from "@/lib/editor/declared-completions";
import { registerTokenizerLanguage } from "@/lib/editor/tokenizer-language";
import { declaredConsoleLanguage } from "./declared-console";
import { JSON_EDITOR_LANGUAGE } from "./json";
import { SQL_EDITOR_LANGUAGE } from "./sql";
import type { EditorCompletionContext, EditorLanguageCode, EditorLanguageContribution } from "./types";

/**
 * Studio's code of the Monaco languages a query tab renders in, each declared beside its owner, keyed by its Monaco id:
 * how the editor registers, completes and formats it, and a console dialect's grammar and routes. A console whose
 * declaration states its dialect and routes as data (`editor.language.consoleData`) has no row here: the registry
 * composes it from that data.
 *
 * The editor registers, completes and formats from the composed rows alone, so a new language is one row here and its
 * code beside its provider, or a console its declaration states as data. `sql` and `json`, which Monaco ships and no
 * one engine owns, are declared in this directory, and an engine's completion source joins the shared row here. The
 * order is the order the languages register in before an editor mounts, the custom languages first, then the console
 * dialects, which no registration depends on, and after them the consoles stated as data. A served package engine's
 * console or tokenizer stated as data, with the completion table stated beside a tokenizer, has no row here either:
 * the editor composes it from the page's catalog (`declaredConsoleLanguages`, `declaredTokenizerLanguages`), registers
 * it after these and completes it from that row (`registerEditorCompletions`).
 */
const EDITOR_LANGUAGE_CODE = Object.freeze({
  sql: SQL_EDITOR_LANGUAGE,
  json: Object.freeze<EditorLanguageCode>({ ...JSON_EDITOR_LANGUAGE, completions: MONGODB_JSON_COMPLETIONS }),
  libredb: LIBREDB_EDITOR_LANGUAGE,
  promql: PROMQL_EDITOR_LANGUAGE,
  etcd: ETCD_EDITOR_LANGUAGE,
  s3: S3_EDITOR_LANGUAGE,
  kubectl: KUBECTL_EDITOR_LANGUAGE,
  firestore: FIRESTORE_EDITOR_LANGUAGE,
  "graph-cypher": CYPHER_EDITOR_LANGUAGE,
  influxql: INFLUXQL_EDITOR_LANGUAGE,
} satisfies Readonly<Record<string, EditorLanguageCode>>);

/** The Monaco ids of the consoles the admitted declarations state as data (`editor.language.consoleData`). */
type DeclaredConsoleLanguage = {
  [Id in keyof typeof BUNDLED_EDITOR_LANGUAGES]: (typeof BUNDLED_EDITOR_LANGUAGES)[Id] extends {
    readonly consoleData: ConsoleData;
  }
    ? Id
    : never;
}[keyof typeof BUNDLED_EDITOR_LANGUAGES];

/**
 * The Monaco language ids a query tab renders in, `QueryEditor`'s `language` prop: the keys of Studio's code and the
 * consoles the admitted declarations state as data, the two sources `EDITOR_LANGUAGES` composes. Keying it by Studio's
 * code keeps that code's row type, and with it `EditorCompletionContext`, in the published declarations, as they were
 * before a console could be stated as data (tests/unit/exports-database-type.test.ts).
 */
export type EditorLanguage = keyof typeof EDITOR_LANGUAGE_CODE | DeclaredConsoleLanguage;

/**
 * Throws an error naming the first Monaco id `facts` states that `code` holds no row for, a console stated as data
 * needing none.
 */
function refuseStatedWithoutCode(
  facts: Readonly<Record<string, EditorLanguageEntry>>,
  code: Readonly<Record<string, EditorLanguageCode>>,
): void {
  for (const [monacoId, stated] of Object.entries(facts)) {
    if (stated.consoleData === undefined && !Object.hasOwn(code, monacoId)) {
      throw new Error(
        `The editor language ${JSON.stringify(monacoId)} is stated by an admitted declaration, and Studio holds no code for it.`,
      );
    }
  }
}

/** Throws an error naming `key` when its code row names another Monaco id, or its console registers under another. */
function refuseOtherIds(key: string, row: EditorLanguageCode): void {
  if (row.monacoId !== key) {
    throw new Error(
      `Studio's code for the editor language ${JSON.stringify(key)} names the Monaco id ${JSON.stringify(row.monacoId)}.`,
    );
  }
  if (row.console !== undefined && row.console.spec.id !== key) {
    throw new Error(
      `Studio's console for the editor language ${JSON.stringify(key)} registers under ${JSON.stringify(row.console.spec.id)}, not its Monaco id.`,
    );
  }
}

/**
 * The facts `facts` states for the language `key`, refusing by name a language no declaration states and a console
 * that `facts` and the code row disagree on.
 */
function statedFactsOf(
  facts: Readonly<Record<string, EditorLanguageEntry>>,
  key: string,
  row: EditorLanguageCode,
): EditorLanguageEntry {
  if (!Object.hasOwn(facts, key)) {
    throw new Error(
      `Studio holds the editor language ${JSON.stringify(key)}, and no admitted declaration states its accent.`,
    );
  }
  const stated = facts[key];
  if (stated.consoleData !== undefined) {
    throw new Error(
      `The editor language ${JSON.stringify(key)} is stated as console data, and Studio's code holds a row for it too.`,
    );
  }
  if (stated.console && row.console === undefined) {
    throw new Error(
      `The editor language ${JSON.stringify(key)} is stated as a console dialect, and Studio's code for it registers none.`,
    );
  }
  if (!stated.console && row.console !== undefined) {
    throw new Error(
      `The editor language ${JSON.stringify(key)} is stated as no console dialect, and Studio's code for it registers one.`,
    );
  }
  return stated;
}

/**
 * Each language of Studio's `code`, in the code's order, composed with the accent the admitted declarations state for
 * it in `facts` (docs/providers/CONTRACT.md, clause M-77), each row frozen, the code's own functions and console as
 * they are; then, in the order of `facts`, each console a declaration states as data
 * (`editor.language.consoleData`), composed by `declaredConsoleLanguage` under its Monaco id with its accent. There is
 * no default: every language must have its stated facts and either its code or its console data.
 *
 * @throws {Error} Before answering, naming the language: for a language `facts` states that `code` holds no row for
 * and states no console data for, a code row whose Monaco id is not its key, a console registering under another id
 * than its key, a code row no declaration states, a console the declarations state that the code does not register,
 * or the reverse, and a language stated as console data that the code holds a row for too.
 */
export function composeEditorLanguages<Id extends string>(
  facts: Readonly<Record<Id, EditorLanguageEntry>>,
  code: Readonly<Record<string, EditorLanguageCode>>,
): Readonly<Record<Id, Readonly<EditorLanguageContribution>>> {
  refuseStatedWithoutCode(facts, code);
  const rows = Object.entries<EditorLanguageCode>(code).map(([key, row]) => {
    refuseOtherIds(key, row);
    const { accent } = statedFactsOf(facts, key, row);
    return [key, Object.freeze<EditorLanguageContribution>({ ...row, accent })] as const;
  });
  const declared = Object.entries<EditorLanguageEntry>(facts).flatMap(([key, stated]) =>
    stated.consoleData === undefined || Object.hasOwn(code, key)
      ? []
      : [[key, declaredContribution(key, stated.consoleData, stated.accent)] as const],
  );
  return Object.freeze(Object.fromEntries([...rows, ...declared])) as Readonly<
    Record<Id, Readonly<EditorLanguageContribution>>
  >;
}

/**
 * The frozen row of a console stated as data under `monacoId`: its console language, its accent, and the console
 * formatter bound to its dialect where a route of the data takes a body, since Format re-indents a body and leaves
 * every other byte as typed. A console whose routes all take none has nothing to format, so no Format button.
 */
function declaredContribution(
  monacoId: string,
  data: ConsoleData,
  accent: string,
): Readonly<EditorLanguageContribution> {
  const language = declaredConsoleLanguage(monacoId, data);
  const formats = data.routes.some((route) => route.body !== "none");
  return Object.freeze<EditorLanguageContribution>({
    monacoId,
    console: language,
    accent,
    ...(formats ? { format: (text: string) => formatConsole(language.spec, text) } : {}),
  });
}

/**
 * Every Monaco language a query tab renders in, keyed by its Monaco id: Studio's code of each, composed when this module
 * loads with the accent and console the admitted declarations state, projected into the generated query editor module,
 * and each console a declaration states as data. A language either side lacks, or a console they disagree on, stops
 * this module from loading, naming it.
 */
export const EDITOR_LANGUAGES: Readonly<Record<EditorLanguage, Readonly<EditorLanguageContribution>>> =
  composeEditorLanguages(BUNDLED_EDITOR_LANGUAGES, EDITOR_LANGUAGE_CODE);

/**
 * Register every language that Monaco does not ship, before an editor mounts (`QueryEditor`'s `handleBeforeMount`).
 * Each registration is idempotent, so every mount may call this; the rows are the only input, so nothing here names a
 * language.
 */
export function registerEditorLanguages(
  monaco: typeof Monaco,
  languages: Readonly<Record<string, EditorLanguageContribution>> = EDITOR_LANGUAGES,
): void {
  for (const language of Object.values(languages)) {
    language.register?.(monaco);
    if (language.console !== undefined) registerConsoleLanguage(monaco, language.console);
  }
}

/**
 * The consoles the served engines of `catalog` state as data, as rows `registerEditorLanguages` registers, keyed by
 * Monaco id in catalog order: each served engine whose entry states `editor.language.consoleData`, under its tab
 * editor's Monaco id, where `EDITOR_LANGUAGES` holds no row for that id. A held id's row is composed from the same
 * declaration, and the server's catalog refuses a package that states it otherwise. A package console formats as a
 * console stated as data does (`declaredContribution`), and has no completion row: its route completion is registered
 * with its console language.
 *
 * @throws {Error} Naming the id and both engines, where two served engines state one console id with different facts,
 * which the server's catalog refuses before it serves them, so a host defect.
 */
export function declaredConsoleLanguages(catalog: ClientCatalog): Readonly<Record<string, EditorLanguageContribution>> {
  const stated = new Map<
    string,
    { readonly engine: string; readonly language: EditorLanguageEntry; readonly data: ConsoleData }
  >();
  for (const { id, client } of catalog.engines) {
    const { language, tabEditor } = client.editor;
    const data = language.consoleData;
    if (data === undefined || Object.hasOwn(EDITOR_LANGUAGES, tabEditor.monacoId)) continue;
    const earlier = stated.get(tabEditor.monacoId);
    if (earlier === undefined) stated.set(tabEditor.monacoId, { engine: id, language, data });
    else if (JSON.stringify(earlier.language) !== JSON.stringify(language)) {
      throw new Error(
        `The console ${JSON.stringify(tabEditor.monacoId)} is stated with different data by ${earlier.engine} and ${id}.`,
      );
    }
  }
  return Object.freeze(
    Object.fromEntries(
      [...stated].map(([monacoId, { language, data }]) => [
        monacoId,
        declaredContribution(monacoId, data, language.accent),
      ]),
    ),
  );
}

/**
 * The tokenizers the served engines of `catalog` state as data, as rows `registerEditorLanguages` registers, keyed by
 * Monaco id in catalog order: each served engine whose entry states `editor.language.tokenizerData`, under its tab
 * editor's Monaco id. A row holds its accent and a `register` that registers the tokenizer, compiled once here, through
 * `registerTokenizerLanguage`; where the entry states `editor.language.completionData` beside it, a `completions` that
 * registers the table, compiled once here, through `registerDeclaredCompletions` over the editor's schema objects, and
 * no completion source where it states none. It has no formatter, so the tab has no Format button, and no console. No
 * bundled declaration states a tokenizer as data: `composeEditorLanguages` refuses one at load as a language Studio
 * holds no code for.
 *
 * @throws {Error} Naming the id and both engines, where two served engines state one tokenizer id with different
 * facts; naming the id and the engine, where an engine states a tokenizer under an id `EDITOR_LANGUAGES` holds. The
 * server's catalog refuses both before it serves them (its `editor-language` set rule), so each is a host defect.
 * @throws {TokenizerDataError} Where a stated tokenizer is one the SDK's validator refuses, which admission refuses
 * before it is served, so a host defect too.
 * @throws {CompletionDataError} Where a stated completion table is one the SDK's validator refuses beside its
 * tokenizer, which admission refuses before it is served, so a host defect too.
 */
export function declaredTokenizerLanguages(
  catalog: ClientCatalog,
): Readonly<Record<string, EditorLanguageContribution>> {
  const stated = new Map<
    string,
    { readonly engine: string; readonly language: EditorLanguageEntry; readonly data: EditorTokenizer }
  >();
  for (const { id, client } of catalog.engines) {
    const { language, tabEditor } = client.editor;
    const data = language.tokenizerData;
    if (data === undefined) continue;
    if (Object.hasOwn(EDITOR_LANGUAGES, tabEditor.monacoId)) {
      throw new Error(
        `The tokenizer ${JSON.stringify(tabEditor.monacoId)} stated by ${id} is under a Monaco id Studio's editor registry holds.`,
      );
    }
    const earlier = stated.get(tabEditor.monacoId);
    if (earlier === undefined) stated.set(tabEditor.monacoId, { engine: id, language, data });
    else if (JSON.stringify(earlier.language) !== JSON.stringify(language)) {
      throw new Error(
        `The tokenizer ${JSON.stringify(tabEditor.monacoId)} is stated with different data by ${earlier.engine} and ${id}.`,
      );
    }
  }
  return Object.freeze(
    Object.fromEntries(
      [...stated].map(([monacoId, { language, data }]) => [
        monacoId,
        declaredTokenizerContribution(monacoId, data, language.completionData, language.accent),
      ]),
    ),
  );
}

/**
 * The frozen row of a tokenizer stated as data under `monacoId`: its accent, its registration, and, where `completion`
 * states a completion table beside it, its completion source over the editor's schema objects.
 */
function declaredTokenizerContribution(
  monacoId: string,
  data: EditorTokenizer,
  completion: EditorCompletion | undefined,
  accent: string,
): Readonly<EditorLanguageContribution> {
  const tokenizer = compileTokenizer(data);
  const compiled = completion === undefined ? undefined : compileCompletions(completion, data);
  return Object.freeze<EditorLanguageContribution>({
    monacoId,
    accent,
    register: (monaco) => registerTokenizerLanguage(monaco, monacoId, tokenizer, data),
    ...(compiled === undefined
      ? {}
      : {
          completions: (monaco, context) =>
            registerDeclaredCompletions(monaco, monacoId, compiled, context.schemaObjects),
        }),
  });
}

/**
 * Register the completion source of an editor in `language`, or answer undefined where the language has none or the
 * context gives it nothing to complete. A language `EDITOR_LANGUAGES` holds answers from its row; any other answers
 * from the row `declared` holds under its id, the tokenizers and completion tables the page's catalog states as data
 * (`declaredTokenizerLanguages`). The caller disposes the answer when the language or the context changes.
 */
export function registerEditorCompletions(
  monaco: typeof Monaco,
  language: EditorLanguage,
  context: EditorCompletionContext,
  declared: Readonly<Record<string, EditorLanguageContribution>> = {},
): Monaco.IDisposable | undefined {
  const held = contributionOf(language);
  if (held !== undefined) return held.completions?.(monaco, context);
  return Object.hasOwn(declared, language) ? declared[language].completions?.(monaco, context) : undefined;
}

/**
 * The formatter of `language`, or undefined where it has none: the tab then has no Format button. A language
 * `EDITOR_LANGUAGES` holds answers from its row; any other answers from the row `declared` holds under its id, the
 * consoles the page's catalog states as data (`declaredConsoleLanguages`).
 */
export function formatterForLanguage(
  language: EditorLanguage,
  declared: Readonly<Record<string, EditorLanguageContribution>> = {},
): EditorLanguageContribution["format"] {
  const held = contributionOf(language);
  if (held !== undefined) return held.format;
  return Object.hasOwn(declared, language) ? declared[language].format : undefined;
}

/**
 * The row of `language`, or undefined for an id that is not a key: a host of the published component can hand the
 * editor any string at run time, and an inherited key such as `toString` is no language either.
 */
function contributionOf(language: string): EditorLanguageContribution | undefined {
  return Object.hasOwn(EDITOR_LANGUAGES, language)
    ? (EDITOR_LANGUAGES as Readonly<Record<string, EditorLanguageContribution>>)[language]
    : undefined;
}
