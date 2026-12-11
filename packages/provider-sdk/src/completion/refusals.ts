/**
 * The rules of an editor completion table (the manifest's `editor.language.completionData`) the manifest schema cannot
 * state, each refused by name at a JSON Pointer into the table. The manifest validator refuses a manifest by the same
 * rules through `completionRefusals`, so the two cannot disagree; it adds the two rules only a whole engine declaration
 * can read, a table with no tokenizer beside it and an object kind the engine's object model does not declare.
 */
import { canonicalJsonText } from "../sql/canonical-json";
import { exceedsUtf8Bytes } from "../console/bounds";
import type {
  EditorCompletion,
  EditorCompletionFlag,
  EditorCompletionQuote,
  EditorTokenizer,
} from "../manifest/manifest-types.generated";
import { type ComposedCompletionCommandLine, composeCompletionData } from "./compose";

/** The most UTF-8 bytes a completion table's canonical JSON text may hold. */
export const COMPLETION_MAX_BYTES = 32_768;

/** A rule the completion entry refuses a table under; the manifest validator refuses it under the same. */
export type CompletionRefusalRule =
  | "completion-reader-count"
  | "completion-arguments-reader"
  | "completion-list-duplicate"
  | "completion-list-undeclared"
  | "completion-state-undeclared"
  | "completion-state-shape"
  | "completion-join-shape"
  | "completion-escape-twice"
  | "completion-command-duplicate"
  | "completion-flag-value-shape"
  | "completion-too-large";

/** A refusal of a completion table: its rule and a JSON Pointer into the table, the empty string for the table. */
export interface CompletionRefusal {
  readonly rule: CompletionRefusalRule;
  readonly pointer: string;
}

/** A completion table the entry refuses to compile, with every refusal. */
export class CompletionDataError extends Error {
  readonly refusals: readonly CompletionRefusal[];
  constructor(refusals: readonly CompletionRefusal[]) {
    super(
      `The declared completion table is refused: ${refusals.map((refusal) => `${refusal.rule} at ${refusal.pointer === "" ? "the table" : refusal.pointer}`).join(", ")}.`,
    );
    this.name = "CompletionDataError";
    this.refusals = refusals;
  }
}

type Flag = EditorCompletionFlag | ComposedCompletionCommandLine["globalFlags"][number];

/**
 * Every refusal of `authored`, read beside the tokenizer its language states, its pointers relative to the table:
 * - `completion-too-large`: the table's canonical JSON text is over `COMPLETION_MAX_BYTES` UTF-8 bytes; no other rule
 *   is read then;
 * - `completion-reader-count`: both or neither of `positions` and `commandLine`;
 * - `completion-arguments-reader`: `arguments` with no `positions` beside it;
 * - `completion-list-duplicate`: a word list or a name list named as an earlier list of either sort;
 * - `completion-list-undeclared`: a words offer or `starts` naming no word list, or a names offer, a columns offer's
 *   `of`, a positional or a flag's `names` naming no name list;
 * - `completion-state-undeclared` and `completion-state-shape`: a position's state or a typed text's open state the
 *   tokenizer does not declare, and a nested state among a position's states or a main state among its open states;
 * - `completion-join-shape`: a name list writing all segments with no `join`, refused at the list, or one writing one
 *   segment or the object's own name (`name`) with a `join`, refused at the join;
 * - `completion-escape-twice`: a delimited quote escaping one character twice, refused at the later escape, or
 *   escaping a character that is neither its close character, a character another of its escapes writes with, nor a
 *   line feed, refused at its `of`;
 * - `completion-command-duplicate`: a command whose path repeats or begins an earlier command's, or begins with an
 *   earlier one's, refused at the later path, and a flag named twice in one command or among the global flags;
 * - `completion-flag-value-shape`: `values` or `names` on a flag that takes no value, refused at the member, and both
 *   on one flag, refused at the flag.
 * The bounds on counts and lengths are the manifest schema's, which a caller validates the table against first. The
 * size is read from `authored`, the table as the manifest states it, and every other rule from the table composed
 * (`composeCompletionData`).
 */
export function completionRefusals(
  authored: EditorCompletion,
  tokenizer: EditorTokenizer,
): readonly CompletionRefusal[] {
  if (exceedsUtf8Bytes(canonicalJsonText(authored, "completion table"), COMPLETION_MAX_BYTES)) {
    return [{ rule: "completion-too-large", pointer: "" }];
  }
  const data = composeCompletionData(authored);
  const refusals: CompletionRefusal[] = [];
  const refuse = (rule: CompletionRefusalRule, pointer: string): void => {
    refusals.push({ rule, pointer });
  };

  if ((data.positions === undefined) === (data.commandLine === undefined)) refuse("completion-reader-count", "");
  if (data.arguments.length > 0 && data.positions === undefined) refuse("completion-arguments-reader", "/arguments");

  const words = new Set<string>();
  const names = new Set<string>();
  data.wordLists.forEach((list, index) => {
    if (words.has(list.name)) refuse("completion-list-duplicate", `/wordLists/${index}/name`);
    words.add(list.name);
  });
  data.nameLists.forEach((list, index) => {
    if (words.has(list.name) || names.has(list.name)) refuse("completion-list-duplicate", `/nameLists/${index}/name`);
    names.add(list.name);
    const all = list.segments === "all";
    if (all && list.join === undefined) refuse("completion-join-shape", `/nameLists/${index}`);
    if (!all && list.join !== undefined) refuse("completion-join-shape", `/nameLists/${index}/join`);
    quoteRefusals(list.quote, `/nameLists/${index}/quote`, refuse);
  });
  const wordList = (name: string, pointer: string): void => {
    if (!words.has(name)) refuse("completion-list-undeclared", pointer);
  };
  const nameList = (name: string | undefined, pointer: string): void => {
    if (name !== undefined && !names.has(name)) refuse("completion-list-undeclared", pointer);
  };

  const stateNames = new Set(tokenizer.states.map((state) => state.name));
  const pushed = new Set(tokenizer.states.flatMap((state) => state.rules.flatMap((rule) => rule.push ?? [])));
  data.positions?.forEach((position, index) => {
    const at = `/positions/${index}`;
    position.states.forEach((state, stateIndex) => {
      const pointer = `${at}/states/${stateIndex}`;
      if (!stateNames.has(state)) refuse("completion-state-undeclared", pointer);
      else if (pushed.has(state)) refuse("completion-state-shape", pointer);
    });
    position.typed.open.forEach((state, stateIndex) => {
      const pointer = `${at}/typed/open/${stateIndex}`;
      if (!stateNames.has(state)) refuse("completion-state-undeclared", pointer);
      else if (!pushed.has(state)) refuse("completion-state-shape", pointer);
    });
    position.offers.forEach((offer, offerIndex) => {
      const pointer = `${at}/offers/${offerIndex}`;
      if ("words" in offer) wordList(offer.words, `${pointer}/words`);
      else if ("names" in offer) nameList(offer.names, `${pointer}/names`);
      else {
        nameList(offer.columns.of, `${pointer}/columns/of`);
        quoteRefusals(offer.columns.quote, `${pointer}/columns/quote`, refuse);
      }
    });
  });

  data.arguments.forEach((argument, index) => {
    argument.offers.forEach((offer, offerIndex) => {
      const pointer = `/arguments/${index}/offers/${offerIndex}`;
      if ("words" in offer) wordList(offer.words, `${pointer}/words`);
      else nameList(offer.names, `${pointer}/names`);
    });
  });

  const line = data.commandLine;
  if (line !== undefined) {
    wordList(line.starts, "/commandLine/starts");
    const flagRefusals = (flags: readonly Flag[], at: string): void => {
      const named = new Set<string>();
      flags.forEach((flag, index) => {
        const pointer = `${at}/${index}`;
        if (named.has(flag.name)) refuse("completion-command-duplicate", `${pointer}/name`);
        named.add(flag.name);
        if (flag.values !== undefined && flag.names !== undefined) refuse("completion-flag-value-shape", pointer);
        else if (!flag.takesValue) {
          if (flag.values !== undefined) refuse("completion-flag-value-shape", `${pointer}/values`);
          if (flag.names !== undefined) refuse("completion-flag-value-shape", `${pointer}/names`);
        }
        nameList(flag.names, `${pointer}/names`);
      });
    };
    line.commands.forEach((command, index) => {
      const at = `/commandLine/commands/${index}`;
      const begins = (longer: readonly string[], shorter: readonly string[]) =>
        shorter.every((word, position) => longer[position] === word);
      const overlaps = line.commands
        .slice(0, index)
        .some(({ path }) => begins(command.path, path) || begins(path, command.path));
      if (overlaps) refuse("completion-command-duplicate", `${at}/path`);
      flagRefusals(command.flags, `${at}/flags`);
      nameList(command.positional, `${at}/positional`);
    });
    flagRefusals(line.globalFlags, "/commandLine/globalFlags");
  }
  return refusals;
}

/** The refusals of a delimited quote's escapes, at `at`, the quote's pointer; shell-word quoting has none. */
function quoteRefusals(
  quote: EditorCompletionQuote,
  at: string,
  refuse: (rule: CompletionRefusalRule, pointer: string) => void,
): void {
  if (quote === "shell-word") return;
  const escaped = new Set<string>();
  quote.escapes.forEach((escape, index) => {
    const pointer = `${at}/escapes/${index}`;
    const writtenByAnother = quote.escapes.some(
      (other, otherIndex) => otherIndex !== index && other.as.includes(escape.of),
    );
    if (escaped.has(escape.of)) refuse("completion-escape-twice", pointer);
    else if (escape.of !== quote.close && escape.of !== "\n" && !writtenByAnother) {
      refuse("completion-escape-twice", `${pointer}/of`);
    }
    escaped.add(escape.of);
  });
}
