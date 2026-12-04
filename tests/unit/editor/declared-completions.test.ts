/**
 * A served package engine's completion table stated as data (`editor.language.completionData`), offered in the browser
 * through the editor language registry's tokenizer row and Studio's one Monaco binding
 * (src/lib/editor/declared-completions.ts): its items, kinds, details, filter texts, ranges and trigger characters
 * equal, at every cursor position of a corpus, a reference provider's that answers with the SDK's interpreter and
 * writes Monaco's suggestions with code of its own (tests/helpers/planted-completions.ts), every provider registered
 * under a Monaco id of its own on one Monaco.
 *
 * The planted languages are Studio's test helper's, neither an engine's; Monaco ids and object names are generated at
 * run time. Text only, so every platform reaches the same step; the corpus holds CRLF, CR and LF line breaks, split as
 * Monaco splits them.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type * as Monaco from "monaco-editor";
import type { CompletionSchemaObject } from "@libredb/provider-sdk/completion";
import type { EditorCompletion, EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { declaredTokenizerLanguages, type EditorLanguage, registerEditorCompletions } from "@/lib/db/editor-language";
import type { EditorCompletionContext, EditorSchemaObject } from "@/lib/db/editor-language/types";
import {
  COMMAND_SEEDS,
  COMMAND_TRIGGERS,
  commandCompletion,
  commandTokenizer,
  completionRecordingMonaco,
  PLANTED_COMPLETION_MODEL,
  plantedCompletionObjects,
  plantedPositions,
  plantedTextModel,
  registerReferenceCompletions,
  STATEMENT_SEEDS,
  STATEMENT_TRIGGERS,
  statementCompletion,
  statementTokenizer,
} from "../../helpers/planted-completions";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

/** A Monaco id of the editor-language form, generated at run time. */
const generatedMonacoId = () => `acme-${randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** The completion context of an editor holding `objects`, and nothing an SQL source reads. */
function contextOf(objects: readonly CompletionSchemaObject[]): EditorCompletionContext {
  return {
    schemaCache: { tables: [], columns: new Map(), schemas: [] } as unknown as EditorCompletionContext["schemaCache"],
    schemaObjects: objects as readonly EditorSchemaObject[],
    sqlText: null,
  };
}

/** The declared tokenizer rows of a planted engine stating `tokenizerData` and, where given, `completion`. */
function plantedRows(monacoId: string, tokenizerData: EditorTokenizer, completion?: EditorCompletion) {
  const { catalog } = plantedEditorEngine({
    tokenizer: { monacoId, accent: "border-hue-teal/40", tokenizerData },
    ...(completion === undefined ? {} : { completion }),
    model: PLANTED_COMPLETION_MODEL,
  });
  return declaredTokenizerLanguages(catalog);
}

/** A provider's suggestions at `position` of `text`. */
function suggestionsAt(provider: Monaco.languages.CompletionItemProvider, text: string, position: Monaco.IPosition) {
  const answer = provider.provideCompletionItems(
    plantedTextModel(text),
    position as Monaco.Position,
    {} as Monaco.languages.CompletionContext,
    {} as Monaco.CancellationToken,
  ) as Monaco.languages.CompletionList;
  return answer.suggestions;
}

describe("a declared completion table in the browser", () => {
  const cases = [
    {
      what: "statement language",
      tokenizer: statementTokenizer,
      completion: statementCompletion,
      triggers: STATEMENT_TRIGGERS,
      seeds: STATEMENT_SEEDS,
      // Monaco's Keyword, Class and Field.
      kinds: [3, 5, 17],
    },
    {
      what: "command line",
      tokenizer: commandTokenizer,
      completion: commandCompletion,
      triggers: COMMAND_TRIGGERS,
      seeds: COMMAND_SEEDS,
      // Monaco's Property, EnumMember, Keyword and Folder.
      kinds: [9, 16, 17, 23],
    },
  ] as const;

  test("a package engine's declared completion table offers its words, flags and object names", () => {
    // Both languages, each declared and as the reference, under four Monaco ids on one Monaco.
    const objects = plantedCompletionObjects();
    const { monaco, providers } = completionRecordingMonaco();
    const registered = cases.map((planted) => {
      const declaredId = generatedMonacoId();
      const referenceId = generatedMonacoId();
      const rows = plantedRows(declaredId, planted.tokenizer(), planted.completion());
      const declared = registerEditorCompletions(monaco, declaredId as EditorLanguage, contextOf(objects), rows);
      expect(declared, planted.what).toBeDefined();
      registerReferenceCompletions(
        monaco,
        referenceId,
        planted.tokenizer(),
        planted.completion(),
        planted.triggers,
        objects,
      );
      return { planted, declaredId, referenceId };
    });
    expect(providers.map(({ monacoId }) => monacoId)).toEqual(
      registered.flatMap(({ declaredId, referenceId }) => [declaredId, referenceId]),
    );
    const providerOf = (id: string) => providers.find(({ monacoId }) => monacoId === id)?.provider;

    for (const { planted, declaredId, referenceId } of registered) {
      const mine = providerOf(declaredId) as Monaco.languages.CompletionItemProvider;
      const theirs = providerOf(referenceId) as Monaco.languages.CompletionItemProvider;
      expect(mine.triggerCharacters, planted.what).toEqual([...planted.triggers]);
      expect(mine.triggerCharacters, planted.what).toEqual(theirs.triggerCharacters);

      // Vacuity: the corpus offers items at many positions, of every kind the language's table states, with a detail,
      // a filter text and a range that starts before the cursor somewhere.
      let offered = 0;
      let widened = 0;
      const kinds = new Set<unknown>();
      const members = new Set<string>();
      for (const text of planted.seeds) {
        for (const position of plantedPositions(text)) {
          const at = `${planted.what} ${JSON.stringify(text)} at ${position.lineNumber}:${position.column}`;
          const items = suggestionsAt(mine, text, position);
          expect([at, items]).toEqual([at, suggestionsAt(theirs, text, position)]);
          if (items.length > 0) offered += 1;
          if (items.some(({ range }) => (range as Monaco.IRange).startColumn < position.column)) widened += 1;
          for (const item of items) {
            kinds.add(item.kind);
            if (item.detail !== undefined) members.add("detail");
            if (item.filterText !== undefined) members.add("filterText");
          }
        }
      }
      expect(offered, planted.what).toBeGreaterThan(10);
      expect(widened, planted.what).toBeGreaterThan(0);
      expect(
        [...kinds].sort((a, b) => Number(a) - Number(b)),
        planted.what,
      ).toEqual([...planted.kinds]);
      if (planted.what === "statement language") expect([...members].sort()).toEqual(["detail", "filterText"]);
    }
  });

  test("a package engine stating no completion table registers none", () => {
    const monacoId = generatedMonacoId();
    const rows = plantedRows(monacoId, statementTokenizer());
    expect(rows[monacoId]?.completions).toBeUndefined();
    const { monaco, providers } = completionRecordingMonaco();
    expect(
      registerEditorCompletions(monaco, monacoId as EditorLanguage, contextOf(plantedCompletionObjects()), rows),
    ).toBeUndefined();
    expect(providers).toEqual([]);
  });

  test("the completion source is disposed with its context", () => {
    const monacoId = generatedMonacoId();
    const rows = plantedRows(monacoId, statementTokenizer(), statementCompletion());
    const { monaco, providers } = completionRecordingMonaco();
    const first = plantedCompletionObjects();
    const disposable = registerEditorCompletions(monaco, monacoId as EditorLanguage, contextOf(first), rows);
    expect(providers.map(({ monacoId: id }) => id)).toEqual([monacoId]);
    disposable?.dispose();
    expect(providers).toEqual([]);

    // A context of other objects registers a source that offers those objects, not the first context's.
    const second = plantedCompletionObjects();
    registerEditorCompletions(monaco, monacoId as EditorLanguage, contextOf(second), rows);
    expect(providers).toHaveLength(1);
    const { provider } = providers[0] as (typeof providers)[number];
    const text = "PICK x FROM ";
    const labels = suggestionsAt(provider, text, { lineNumber: 1, column: text.length + 1 }).map(({ label }) => label);
    const segmentsOf = (objects: readonly CompletionSchemaObject[]) => (objects[0]?.path ?? []).join("].[");
    expect(labels).toContain(`[${segmentsOf(second)}]`);
    expect(labels).not.toContain(`[${segmentsOf(first)}]`);
  });
});
