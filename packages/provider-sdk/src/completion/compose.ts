/**
 * A completion table composed once (`composeCompletionData`): each member the manifest may leave out read at its absent
 * reading (`absentReading`), every member it states kept as stated, so the refusals, the compiler and the command
 * line's reader here, and Studio's readers of a table, read no authored member a table may leave out.
 */
import { absentReading } from "../manifest/absent-readings";
import type {
  EditorCompletion,
  EditorCompletionArgument,
  EditorCompletionCommandLine,
  EditorCompletionGlobalFlag,
  EditorCompletionLead,
  EditorCompletionNameList,
  EditorCompletionPosition,
  EditorCompletionTyped,
  EditorCompletionWordList,
  EditorTokenizerName,
  EditorTokenName,
} from "../manifest/manifest-types.generated";

/** A position's typed text with its tokens, texts and open states composed: none where it lists none. */
interface ComposedCompletionTyped extends Omit<EditorCompletionTyped, "tokens" | "texts" | "open"> {
  readonly tokens: readonly EditorTokenName[];
  readonly texts: readonly string[];
  readonly open: readonly EditorTokenizerName[];
}

/** A position with its typed text composed. */
interface ComposedCompletionPosition extends Omit<EditorCompletionPosition, "typed"> {
  readonly typed: ComposedCompletionTyped;
}

/** A global flag with whether it is offered composed: false where it states no offer. */
interface ComposedCompletionGlobalFlag extends Omit<EditorCompletionGlobalFlag, "offered"> {
  readonly offered: boolean;
}

/** A lead with its prompt words composed: none where the line opens with no prompt word. */
interface ComposedCompletionLead extends Omit<EditorCompletionLead, "prompts"> {
  readonly prompts: readonly string[];
}

/** A command line with its lead and its global flags composed. */
export interface ComposedCompletionCommandLine extends Omit<EditorCompletionCommandLine, "lead" | "globalFlags"> {
  readonly lead?: ComposedCompletionLead;
  readonly globalFlags: readonly ComposedCompletionGlobalFlag[];
}

/**
 * A declared completion table with each member it may leave out composed: its word lists and its name lists, none
 * where it offers no fixed word or no name; its string arguments, none where it offers nothing there; each position's typed tokens, texts and open states, none where it lists
 * none; its command line's prompt words, none where the line opens with no prompt word; and whether each global flag is
 * offered, false where it states no offer. `positions` and `commandLine` stay exactly as stated, since a table states
 * exactly one of them.
 */
export interface ComposedEditorCompletion
  extends Omit<EditorCompletion, "wordLists" | "nameLists" | "positions" | "arguments" | "commandLine"> {
  readonly wordLists: readonly EditorCompletionWordList[];
  readonly nameLists: readonly EditorCompletionNameList[];
  readonly positions?: readonly ComposedCompletionPosition[];
  readonly arguments: readonly EditorCompletionArgument[];
  readonly commandLine?: ComposedCompletionCommandLine;
}

/** `line` composed: its lead's prompt words and each global flag's offer. */
function composeCommandLine(line: EditorCompletionCommandLine): ComposedCompletionCommandLine {
  const { lead, globalFlags, ...rest } = line;
  return {
    ...rest,
    ...(lead === undefined
      ? {}
      : {
          lead: {
            ...lead,
            prompts: lead.prompts ?? absentReading("engines[].editor.language.completionData.commandLine.lead.prompts"),
          },
        }),
    globalFlags: globalFlags.map((flag) => ({
      ...flag,
      offered:
        flag.offered ?? absentReading("engines[].editor.language.completionData.commandLine.globalFlags[].offered"),
    })),
  };
}

/** `data`, a completion table as a manifest states it, composed once. */
export function composeCompletionData(data: EditorCompletion): ComposedEditorCompletion {
  const { wordLists, nameLists, positions, arguments: stringArguments, commandLine, ...rest } = data;
  return {
    ...rest,
    wordLists: wordLists ?? absentReading("engines[].editor.language.completionData.wordLists"),
    nameLists: nameLists ?? absentReading("engines[].editor.language.completionData.nameLists"),
    arguments: stringArguments ?? absentReading("engines[].editor.language.completionData.arguments"),
    ...(positions === undefined
      ? {}
      : {
          positions: positions.map((position) => ({
            ...position,
            typed: {
              ...position.typed,
              tokens:
                position.typed.tokens ??
                absentReading("engines[].editor.language.completionData.positions[].typed.tokens"),
              texts:
                position.typed.texts ??
                absentReading("engines[].editor.language.completionData.positions[].typed.texts"),
              open:
                position.typed.open ?? absentReading("engines[].editor.language.completionData.positions[].typed.open"),
            },
          })),
        }),
    ...(commandLine === undefined ? {} : { commandLine: composeCommandLine(commandLine) }),
  };
}
