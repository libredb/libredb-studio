/**
 * A declared tokenizer (the manifest's `editor.language.tokenizerData`): its refusals, its compiler and its line
 * tokenizer.
 *
 * A line is read as Monaco's Monarch loop reads it. At each position the current state's rules are tried in order
 * against the rest of the line, so `\b` at the position sees no character before it and a rule whose pattern opens
 * with `^` is tried only at position 0; the first rule that matches wins, and its match is at least one character
 * long, since the subset refuses a pattern that can match the empty string. Where no rule matches, one UTF-16 code unit
 * is drawn `plain`. Then the rule's push, pop or switch applies, and at the end of the line the state's `lineEnd`.
 * A rule with words draws its match with the token of the first of its lists that holds the matched text, compared
 * lower-cased under ignoreCase as Monarch compares it, and with its own token where none does.
 *
 * States are a stack of at most two, by construction: a main state, and above it a nested state some main state's rule
 * pushed. A main state's rule may push a nested state or switch to a main state, a nested state's rule may pop, and
 * only a main state names a `lineEnd`, itself a main state; `tokenizerRefusals` refuses every other shape, so the line
 * tokenizer has no path for an overflow, an underflow or an undeclared state.
 *
 * The step budget: a line of n characters may cost `TOKENIZER_STEPS_PER_CHARACTER * (n + 1)` matcher steps over all
 * its attempts (matcher.ts counts one step per thread visited or moved). The matcher checks the count at the start of
 * each attempt and before each character it reads, and counts at most twice its program's length between two checks,
 * so a line's steps stay within its budget plus twice the longest program of the tokenizer. Past
 * the budget the rest of the line is one `plain` token, the state is the one reached, the line end applied, and the answer says
 * `exhausted: true`. That is a stated bound of a drawing function, as Monaco's own `maxTokenizationLineLength` is: an
 * honest grammar stays far below it (tests/tokenizer/backtracking-child.test.ts records the margin), and a package's
 * own tests can assert that its corpus never exhausts a line.
 */
import { absentReading } from "../manifest/absent-readings";
import type {
  EditorTokenizer,
  EditorTokenizerPair,
  EditorTokenizerRule,
  EditorTokenizerState,
  EditorTokenizerWordCase,
  EditorTokenizerWordList,
  EditorTokenName,
} from "../manifest/manifest-types.generated";
import { compilePattern, createMatchScratch, EXHAUSTED, matchPrefix, NO_MATCH, type PatternProgram } from "./matcher";
import { parseTokenizerPattern, type TokenizerPatternReason } from "./pattern";

/** The steps a line may cost per character, its budget being this times one more than its length. */
export const TOKENIZER_STEPS_PER_CHARACTER = 512;

/** A rule the tokenizer entry refuses a declared tokenizer under; the manifest validator refuses it under the same. */
export type TokenizerRefusalRule =
  | "tokenizer-pattern-outside-subset"
  | "tokenizer-pattern-matches-empty"
  | "tokenizer-pattern-too-large"
  | "tokenizer-state-duplicate"
  | "tokenizer-state-undeclared"
  | "tokenizer-state-shape"
  | "tokenizer-transition-twice"
  | "tokenizer-word-list-duplicate"
  | "tokenizer-word-list-undeclared"
  | "tokenizer-word-twice";

/** A refusal of a declared tokenizer: its rule, a JSON Pointer into the tokenizer, and for a pattern the reason. */
export interface TokenizerRefusal {
  readonly rule: TokenizerRefusalRule;
  readonly pointer: string;
  /** For a pattern refused, the construct it is refused by (pattern.ts). */
  readonly reason?: TokenizerPatternReason;
}

/** A declared tokenizer the entry refuses to compile, with every refusal. */
export class TokenizerDataError extends Error {
  readonly refusals: readonly TokenizerRefusal[];
  constructor(refusals: readonly TokenizerRefusal[]) {
    super(
      `The declared tokenizer is refused: ${refusals.map((refusal) => `${refusal.rule} at ${refusal.pointer}`).join(", ")}.`,
    );
    this.name = "TokenizerDataError";
    this.refusals = refusals;
  }
}

/**
 * Where a line starts and ends: the index of its main state among the tokenizer's states, and of the nested state
 * above it, or null for none. Frozen; two are the same state exactly when `tokenizerStatesEqual` says so.
 */
export interface TokenizerLineState {
  readonly main: number;
  readonly nested: number | null;
}

/** The state a text starts in: the first state, with nothing above it. */
export const INITIAL_TOKENIZER_STATE: TokenizerLineState = Object.freeze({ main: 0, nested: null });

export function tokenizerStatesEqual(left: TokenizerLineState, right: TokenizerLineState): boolean {
  return left.main === right.main && left.nested === right.nested;
}

/** Where a token starts in its line, and how it is drawn; it runs to the next token's start or the line's end. */
export interface TokenizerToken {
  readonly start: number;
  readonly token: EditorTokenName;
}

/** One line read: its tokens, adjacent equal tokens merged and the first at 0 on a non-empty line; and its cost. */
export interface TokenizedLine {
  readonly tokens: readonly TokenizerToken[];
  /** The state the next line starts in. */
  readonly state: TokenizerLineState;
  /** The matcher steps the line cost. */
  readonly steps: number;
  /** Whether the line's budget ran out, so its rest is one plain token. */
  readonly exhausted: boolean;
}

type Transition =
  | { readonly kind: "none" }
  | { readonly kind: "push"; readonly state: number }
  | { readonly kind: "pop" }
  | { readonly kind: "switch"; readonly state: number };

interface CompiledRule {
  readonly program: PatternProgram;
  readonly token: EditorTokenName;
  readonly words: readonly { readonly list: ReadonlySet<string>; readonly token: EditorTokenName }[];
  readonly transition: Transition;
}

interface CompiledState {
  readonly nested: boolean;
  readonly rules: readonly CompiledRule[];
  /** The main state the next line starts in, for a main state that names one. */
  readonly lineEnd: number | null;
}

/** A declared tokenizer compiled; made only by `compileTokenizer`, from a tokenizer it refuses nothing of. */
export interface CompiledTokenizer {
  readonly ignoreCase: boolean;
  readonly states: readonly CompiledState[];
  /** The length of the longest program of its rules, which sizes a line's scratch. */
  readonly longestProgram: number;
}

const PATTERN_RULE: Readonly<Record<TokenizerPatternReason, TokenizerRefusalRule>> = Object.freeze({
  "empty-match": "tokenizer-pattern-matches-empty",
  "too-large": "tokenizer-pattern-too-large",
  length: "tokenizer-pattern-outside-subset",
  character: "tokenizer-pattern-outside-subset",
  anchor: "tokenizer-pattern-outside-subset",
  lookaround: "tokenizer-pattern-outside-subset",
  backreference: "tokenizer-pattern-outside-subset",
  "named-group": "tokenizer-pattern-outside-subset",
  "group-modifier": "tokenizer-pattern-outside-subset",
  "lazy-quantifier": "tokenizer-pattern-outside-subset",
  escape: "tokenizer-pattern-outside-subset",
  bracket: "tokenizer-pattern-outside-subset",
  brace: "tokenizer-pattern-outside-subset",
  "empty-class": "tokenizer-pattern-outside-subset",
  "class-range": "tokenizer-pattern-outside-subset",
  quantifier: "tokenizer-pattern-outside-subset",
  count: "tokenizer-pattern-outside-subset",
  depth: "tokenizer-pattern-outside-subset",
  unbalanced: "tokenizer-pattern-outside-subset",
  "repeated-empty": "tokenizer-pattern-outside-subset",
});

/** A declared tokenizer rule with the word cases it may leave out composed: none where it reads no word list. */
interface ComposedTokenizerRule extends Omit<EditorTokenizerRule, "words"> {
  readonly words: readonly EditorTokenizerWordCase[];
}

/** A declared tokenizer state with its rules composed. */
interface ComposedTokenizerState extends Omit<EditorTokenizerState, "rules"> {
  readonly rules: readonly ComposedTokenizerRule[];
}

/**
 * A declared tokenizer with each member it may leave out composed (`composeTokenizerData`): its word lists, none where
 * no rule reads one; its comment marker, null where the editor's comment command writes none; its closing pairs, none
 * where the editor closes none; and each rule's word cases, none where the rule reads no word list.
 */
export interface ComposedEditorTokenizer {
  readonly ignoreCase: boolean;
  readonly wordLists: readonly EditorTokenizerWordList[];
  readonly states: readonly ComposedTokenizerState[];
  readonly lineComment: string | null;
  readonly autoClosingPairs: readonly EditorTokenizerPair[];
}

/**
 * `data` composed once: each member it leaves out read at its absent reading (`absentReading`), every member it states
 * kept as stated. Every reader of a declared tokenizer, the refusals and the compiler here and Studio's registration of
 * the language, reads this form, so no reader reads an authored member it may leave out.
 */
export function composeTokenizerData(data: EditorTokenizer): ComposedEditorTokenizer {
  return {
    ignoreCase: data.ignoreCase,
    wordLists: data.wordLists ?? absentReading("engines[].editor.language.tokenizerData.wordLists"),
    states: data.states.map((state) => ({
      ...state,
      rules: state.rules.map((rule) => ({
        ...rule,
        words: rule.words ?? absentReading("engines[].editor.language.tokenizerData.states[].rules[].words"),
      })),
    })),
    lineComment: data.lineComment ?? absentReading("engines[].editor.language.tokenizerData.lineComment"),
    autoClosingPairs:
      data.autoClosingPairs ?? absentReading("engines[].editor.language.tokenizerData.autoClosingPairs"),
  };
}

/** The transitions a rule states, by member name, in the order push, pop, switchTo. */
function statedTransitions(rule: ComposedTokenizerRule): ("push" | "pop" | "switchTo")[] {
  return (["push", "pop", "switchTo"] as const).filter((member) => rule[member] !== undefined);
}

/**
 * Every refusal of `data`, its pointers relative to the tokenizer: each pattern outside the subset; a state or a word
 * list named twice; a push, a switch, a line end or a word case naming no declared state or list; a rule stating more
 * than one of push, pop and switchTo; a shape the stack of two refuses (a first state some rule pushes, a pop from a
 * main state, a push or a switch from a nested state, a switch to a nested state, a line end on a nested state or
 * naming one); and a word in two places, compared lower-cased under ignoreCase. The bounds on counts and lengths are
 * the manifest schema's, which a caller validates the tokenizer against first.
 */
export function tokenizerRefusals(data: EditorTokenizer): readonly TokenizerRefusal[] {
  return composedRefusals(composeTokenizerData(data));
}

/** `tokenizerRefusals` of a tokenizer already composed. */
function composedRefusals(data: ComposedEditorTokenizer): readonly TokenizerRefusal[] {
  const refusals: TokenizerRefusal[] = [];
  const refuse = (rule: TokenizerRefusalRule, pointer: string): void => {
    refusals.push({ rule, pointer });
  };

  const lists = new Set<string>();
  const words = new Set<string>();
  data.wordLists.forEach((list, index) => {
    if (lists.has(list.name)) refuse("tokenizer-word-list-duplicate", `/wordLists/${index}/name`);
    lists.add(list.name);
    list.words.forEach((word, wordIndex) => {
      const key = data.ignoreCase ? word.toLowerCase() : word;
      if (words.has(key)) refuse("tokenizer-word-twice", `/wordLists/${index}/words/${wordIndex}`);
      words.add(key);
    });
  });

  const states = new Set<string>();
  const pushed = new Set<string>();
  data.states.forEach((state, index) => {
    if (states.has(state.name)) refuse("tokenizer-state-duplicate", `/states/${index}/name`);
    states.add(state.name);
    for (const rule of state.rules) if (rule.push !== undefined) pushed.add(rule.push);
  });

  if (pushed.has((data.states[0] as ComposedTokenizerState).name)) {
    refuse("tokenizer-state-shape", "/states/0/name");
  }
  data.states.forEach((state, index) => {
    const at = `/states/${index}`;
    const nested = pushed.has(state.name);
    if (state.lineEnd !== undefined) {
      if (!states.has(state.lineEnd)) refuse("tokenizer-state-undeclared", `${at}/lineEnd`);
      else if (nested || pushed.has(state.lineEnd)) refuse("tokenizer-state-shape", `${at}/lineEnd`);
    }
    state.rules.forEach((rule, ruleIndex) => {
      const pointer = `${at}/rules/${ruleIndex}`;
      const parsed = parseTokenizerPattern(rule.pattern);
      if (!parsed.ok) {
        refusals.push({ rule: PATTERN_RULE[parsed.reason], pointer: `${pointer}/pattern`, reason: parsed.reason });
      }
      rule.words.forEach((wordCase, caseIndex) => {
        if (!lists.has(wordCase.list)) refuse("tokenizer-word-list-undeclared", `${pointer}/words/${caseIndex}/list`);
      });
      const transitions = statedTransitions(rule);
      if (transitions.length > 1) {
        refuse("tokenizer-transition-twice", pointer);
        return;
      }
      const [transition] = transitions;
      if (transition === undefined) return;
      const target = transition === "pop" ? undefined : rule[transition];
      if (target !== undefined && !states.has(target)) {
        refuse("tokenizer-state-undeclared", `${pointer}/${transition}`);
        return;
      }
      const shapeRefused =
        transition === "pop" ? !nested : nested || (transition === "switchTo" && pushed.has(target as string));
      if (shapeRefused) refuse("tokenizer-state-shape", `${pointer}/${transition}`);
    });
  });
  return refusals;
}

/**
 * `authored`, a tokenizer as a manifest states it, composed once (`composeTokenizerData`) and compiled for
 * `tokenizeEditorLine`.
 *
 * @throws {TokenizerDataError} Where `tokenizerRefusals` refuses anything of `authored`, naming every refusal.
 */
export function compileTokenizer(authored: EditorTokenizer): CompiledTokenizer {
  const data = composeTokenizerData(authored);
  const refusals = composedRefusals(data);
  if (refusals.length > 0) throw new TokenizerDataError(refusals);
  const stateIndex = new Map(data.states.map((state, index) => [state.name, index]));
  const pushed = new Set(data.states.flatMap((state) => state.rules.flatMap((rule) => rule.push ?? [])));
  const lists = new Map(
    data.wordLists.map((list) => [
      list.name,
      new Set(list.words.map((word) => (data.ignoreCase ? word.toLowerCase() : word))),
    ]),
  );
  let longestProgram = 0;
  const states = data.states.map((state): CompiledState => {
    const rules = state.rules.map((rule): CompiledRule => {
      const parsed = parseTokenizerPattern(rule.pattern);
      if (!parsed.ok) throw new Error("A pattern tokenizerRefusals admitted does not parse.");
      const program = compilePattern(parsed.pattern, data.ignoreCase);
      longestProgram = Math.max(longestProgram, program.length);
      const transition: Transition =
        rule.push !== undefined
          ? { kind: "push", state: stateIndex.get(rule.push) as number }
          : rule.pop === true
            ? { kind: "pop" }
            : rule.switchTo !== undefined
              ? { kind: "switch", state: stateIndex.get(rule.switchTo) as number }
              : { kind: "none" };
      return {
        program,
        token: rule.token,
        words: rule.words.map((wordCase) => ({
          list: lists.get(wordCase.list) as ReadonlySet<string>,
          token: wordCase.token,
        })),
        transition,
      };
    });
    return {
      nested: pushed.has(state.name),
      rules,
      lineEnd: state.lineEnd === undefined ? null : (stateIndex.get(state.lineEnd) as number),
    };
  });
  return { ignoreCase: data.ignoreCase, states, longestProgram };
}

/** Whether `state` is one of `tokenizer`'s: a main state, and a nested state or none above it. */
function isStateOf(tokenizer: CompiledTokenizer, state: TokenizerLineState): boolean {
  const main = tokenizer.states[state.main];
  if (!Number.isInteger(state.main) || main === undefined || main.nested) return false;
  if (state.nested === null) return true;
  return Number.isInteger(state.nested) && tokenizer.states[state.nested]?.nested === true;
}

/** One match of a line read: where it starts and ends, how it is drawn, and the states before and after it. */
export interface TokenizerMatch {
  readonly start: number;
  readonly end: number;
  readonly token: EditorTokenName;
  readonly before: TokenizerLineState;
  /** The state after the match, before the line end is applied. */
  readonly after: TokenizerLineState;
}

/**
 * One line read match by match: every match in order, unmerged, covering the line from 0 to its end; and the state the
 * next line starts in, its steps and its budget, as `tokenizeEditorLine` answers them.
 */
export interface TracedLine {
  readonly matches: readonly TokenizerMatch[];
  readonly state: TokenizerLineState;
  readonly steps: number;
  readonly exhausted: boolean;
}

/** Called for each match of a line, in order, with the main and nested state indices before and after it. */
type MatchVisitor = (
  start: number,
  end: number,
  token: EditorTokenName,
  beforeMain: number,
  beforeNested: number | null,
  afterMain: number,
  afterNested: number | null,
) => void;

/**
 * The one loop both readers of a line run, so a line's tokens and its trace cannot differ: Monarch's loop within the
 * line's step budget, as the entry's docblock states, each match handed to `visit`. A code unit no rule matches is a
 * plain match of its own, and past the budget the rest of the line is one plain match.
 */
function readLine(
  tokenizer: CompiledTokenizer,
  line: string,
  state: TokenizerLineState,
  visit: MatchVisitor,
): Omit<TokenizedLine, "tokens"> {
  if (!isStateOf(tokenizer, state)) throw new TypeError("The line state is not one of this tokenizer's states.");
  const scratch = createMatchScratch(tokenizer.longestProgram, TOKENIZER_STEPS_PER_CHARACTER * (line.length + 1));
  let main = state.main;
  let nested = state.nested;
  let exhausted = false;
  let position = 0;
  reading: while (position < line.length) {
    const current = tokenizer.states[nested ?? main] as CompiledState;
    for (const rule of current.rules) {
      if (rule.program.atLineStart && position !== 0) continue;
      const length = matchPrefix(rule.program, line, position, scratch);
      if (length === EXHAUSTED) {
        exhausted = true;
        visit(position, line.length, "plain", main, nested, main, nested);
        break reading;
      }
      if (length === NO_MATCH) continue;
      let token = rule.token;
      if (rule.words.length > 0) {
        const text = line.slice(position, position + length);
        const key = tokenizer.ignoreCase ? text.toLowerCase() : text;
        token = rule.words.find((wordCase) => wordCase.list.has(key))?.token ?? rule.token;
      }
      const beforeMain = main;
      const beforeNested = nested;
      const { transition } = rule;
      if (transition.kind === "push") nested = transition.state;
      else if (transition.kind === "pop") nested = null;
      else if (transition.kind === "switch") main = transition.state;
      visit(position, position + length, token, beforeMain, beforeNested, main, nested);
      position += length;
      continue reading;
    }
    visit(position, position + 1, "plain", main, nested, main, nested);
    position++;
  }
  if (nested === null) main = (tokenizer.states[main] as CompiledState).lineEnd ?? main;
  return { state: Object.freeze({ main, nested }), steps: scratch.steps, exhausted };
}

/**
 * One line of text read from `state`: its tokens and the state the next line starts in, within the line's step
 * budget, as the entry's docblock states.
 *
 * @throws {TypeError} Where `state` is not one of the tokenizer's states.
 */
export function tokenizeEditorLine(
  tokenizer: CompiledTokenizer,
  line: string,
  state: TokenizerLineState,
): TokenizedLine {
  const tokens: TokenizerToken[] = [];
  const read = readLine(tokenizer, line, state, (start, _end, token) => {
    if (tokens.at(-1)?.token !== token) tokens.push({ start, token });
  });
  return { tokens, ...read };
}

/**
 * One line of text read from `state` match by match, as `tokenizeEditorLine` reads it: merging adjacent matches drawn
 * alike gives its tokens. The completion entry reads where the cursor stands from it: the state after the last match
 * is the state at the line's end before the line end applies.
 *
 * @throws {TypeError} Where `state` is not one of the tokenizer's states.
 */
export function traceEditorLine(tokenizer: CompiledTokenizer, line: string, state: TokenizerLineState): TracedLine {
  const matches: TokenizerMatch[] = [];
  const read = readLine(
    tokenizer,
    line,
    state,
    (start, end, token, beforeMain, beforeNested, afterMain, afterNested) => {
      matches.push({
        start,
        end,
        token,
        before: Object.freeze({ main: beforeMain, nested: beforeNested }),
        after: Object.freeze({ main: afterMain, nested: afterNested }),
      });
    },
  );
  return { matches, ...read };
}
