/**
 * A completion table compiled: its lists by name, its positions with the tokenizer's state indices, or its command
 * line with its commands and flags, made only by `compileCompletions` from a table `completionRefusals` refuses nothing
 * of, beside a tokenizer the tokenizer entry compiles.
 */
import { type CompiledTokenizer, compileTokenizer } from "../tokenizer/tokenize";
import type {
  EditorCompletion,
  EditorCompletionColumns,
  EditorCompletionNameList,
  EditorCompletionWordList,
  EditorTokenizer,
  EditorTokenName,
} from "../manifest/manifest-types.generated";
import { type ComposedCompletionCommandLine, composeCompletionData } from "./compose";
import { CompletionDataError, completionRefusals } from "./refusals";

/** What a position offers, its lists resolved. */
export type CompiledOffer =
  | { readonly kind: "words"; readonly list: EditorCompletionWordList }
  | { readonly kind: "names"; readonly list: EditorCompletionNameList }
  | {
      readonly kind: "columns";
      readonly columns: EditorCompletionColumns;
      readonly list: EditorCompletionNameList;
    };

/** A position, its states as the tokenizer's indices. */
export interface CompiledPosition {
  readonly states: ReadonlySet<number>;
  readonly tokens: ReadonlySet<EditorTokenName>;
  readonly texts: ReadonlySet<string>;
  readonly run: boolean;
  readonly open: ReadonlySet<number>;
  readonly offers: readonly CompiledOffer[];
}

/** A string argument, its lists resolved. */
export interface CompiledArgument {
  readonly calls: ReadonlySet<string>;
  readonly argument: number;
  readonly offers: readonly Exclude<CompiledOffer, { readonly kind: "columns" }>[];
}

/** A completion table compiled for `completionItemsAt`. */
export interface CompiledCompletions {
  /** The characters whose typing asks for completion besides a word's, as the table states them. */
  readonly triggerCharacters: readonly string[];
  readonly reader:
    | {
        readonly kind: "positions";
        readonly tokenizer: CompiledTokenizer;
        readonly positions: readonly CompiledPosition[];
        readonly arguments: readonly CompiledArgument[];
      }
    | {
        readonly kind: "command-line";
        readonly commandLine: ComposedCompletionCommandLine;
        readonly wordLists: ReadonlyMap<string, EditorCompletionWordList>;
        readonly nameLists: ReadonlyMap<string, EditorCompletionNameList>;
      };
}

/**
 * `authored`, a completion table as a manifest states it, composed once (`composeCompletionData`) and compiled beside
 * `tokenizerData`, the tokenizer its language states.
 *
 * @throws {TokenizerDataError} Where the tokenizer entry refuses the tokenizer.
 * @throws {CompletionDataError} Where `completionRefusals` refuses anything of `authored`, naming every refusal.
 */
export function compileCompletions(authored: EditorCompletion, tokenizerData: EditorTokenizer): CompiledCompletions {
  const tokenizer = compileTokenizer(tokenizerData);
  const refusals = completionRefusals(authored, tokenizerData);
  if (refusals.length > 0) throw new CompletionDataError(refusals);
  const data = composeCompletionData(authored);
  const wordLists = new Map(data.wordLists.map((list) => [list.name, list]));
  const nameLists = new Map(data.nameLists.map((list) => [list.name, list]));
  const triggerCharacters = [...data.triggerCharacters];
  if (data.commandLine !== undefined) {
    return {
      triggerCharacters,
      reader: { kind: "command-line", commandLine: data.commandLine, wordLists, nameLists },
    };
  }
  const stateIndex = new Map(tokenizerData.states.map((state, index) => [state.name, index]));
  const indices = (names: readonly string[]) => new Set(names.map((name) => stateIndex.get(name) as number));
  const words = (name: string) => ({ kind: "words", list: wordLists.get(name) as EditorCompletionWordList }) as const;
  const names = (name: string) => ({ kind: "names", list: nameLists.get(name) as EditorCompletionNameList }) as const;
  const positions = (data.positions ?? []).map(
    (position): CompiledPosition => ({
      states: indices(position.states),
      tokens: new Set(position.typed.tokens),
      texts: new Set(position.typed.texts),
      run: position.typed.run,
      open: indices(position.typed.open),
      offers: position.offers.map((offer): CompiledOffer => {
        if ("words" in offer) return words(offer.words);
        if ("names" in offer) return names(offer.names);
        return {
          kind: "columns",
          columns: offer.columns,
          list: nameLists.get(offer.columns.of) as EditorCompletionNameList,
        };
      }),
    }),
  );
  const stringArguments = data.arguments.map(
    (argument): CompiledArgument => ({
      calls: new Set(argument.calls),
      argument: argument.argument,
      offers: argument.offers.map((offer) => ("words" in offer ? words(offer.words) : names(offer.names))),
    }),
  );
  return { triggerCharacters, reader: { kind: "positions", tokenizer, positions, arguments: stringArguments } };
}
