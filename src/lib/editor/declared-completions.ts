/**
 * One Monaco binding for every completion table an engine states as data (the manifest's
 * `editor.language.completionData`).
 *
 * No completion code of a language runs here: the provider hands the editor's text, the cursor's offset and the schema
 * objects the editor holds to the SDK's one interpreter (`completionItemsAt`, `@libredb/provider-sdk/completion`),
 * which reads the cursor's position through the language's own tokenizer or the SDK's shell word reader, and writes
 * its answer as Monaco's suggestions: each item's label, insert text, detail and filter text as the interpreter writes
 * them, its kind as `ITEM_KINDS` maps it, and the range from the answer's start to the cursor. The table arrives
 * compiled through its editor language row, or through its engine's row where the engine states it beside one of
 * Studio's languages (`src/lib/db/editor-language/`), and nothing here names a language.
 */
import type * as Monaco from "monaco-editor";
import {
  type CompiledCompletions,
  type CompletionItem,
  type CompletionSchemaObject,
  completionItemsAt,
} from "@libredb/provider-sdk/completion";

/** The Monaco completion item kind each item kind of a completion table is drawn as. */
const ITEM_KINDS = {
  keyword: "Keyword",
  property: "Property",
  value: "EnumMember",
  class: "Class",
  field: "Field",
  folder: "Folder",
  method: "Method",
  operator: "Operator",
} as const satisfies Readonly<Record<CompletionItem["kind"], keyof typeof Monaco.languages.CompletionItemKind>>;

/**
 * Register the completion source of the language `monacoId` on a Monaco instance: one completion item provider that
 * offers what `compiled` offers at the cursor with the editor's schema `objects`, asked for on a word's typing and on
 * each of the table's trigger characters. The caller disposes the answer when the language or the context changes.
 */
export function registerDeclaredCompletions(
  monaco: typeof Monaco,
  monacoId: string,
  compiled: CompiledCompletions,
  objects: readonly CompletionSchemaObject[],
): Monaco.IDisposable {
  const kinds = monaco.languages.CompletionItemKind;
  return monaco.languages.registerCompletionItemProvider(monacoId, {
    triggerCharacters: [...compiled.triggerCharacters],
    provideCompletionItems: (model, position) => {
      const answer = completionItemsAt(compiled, model.getValue(), model.getOffsetAt(position), objects);
      const from = model.getPositionAt(answer.start);
      const range = {
        startLineNumber: from.lineNumber,
        startColumn: from.column,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      };
      return {
        suggestions: answer.items.map((item) => {
          const suggestion: Monaco.languages.CompletionItem = {
            label: item.label,
            insertText: item.insertText,
            kind: kinds[ITEM_KINDS[item.kind]],
            range,
          };
          // The interpreter states a detail and a filter text only where the table gives one.
          if (item.detail !== undefined) suggestion.detail = item.detail;
          if (item.filterText !== undefined) suggestion.filterText = item.filterText;
          return suggestion;
        }),
      };
    },
  });
}
