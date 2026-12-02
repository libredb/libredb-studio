/**
 * The matcher of a declared tokenizer's patterns: a parsed pattern (pattern.ts) compiled to a program, and a Pike VM
 * that runs the program over a text from a position and answers the length of the prefix it takes there.
 *
 * The VM never backtracks. It keeps the threads alive at one position in priority order, each program counter at most
 * once, and moves them all one character on; the first thread to reach the match, in priority order, cuts every
 * thread after it. That is RegExp's leftmost-first answer for every pattern of the subset, since the subset holds no
 * backreference, no lookaround and no quantifier over a sub-pattern that can match the empty string
 * (tests/tokenizer/matcher-differential.test.ts holds the two together). One attempt costs at most twice the program's
 * length per character of the rest of the text.
 *
 * Every step, one thread visited or moved, is counted on the caller's scratch, and the VM stops with `EXHAUSTED` at the
 * start of an attempt or at the first position where the count is past the scratch's limit; so a caller bounds the
 * work of many attempts together, attempts whose opening closure dies on an assertion included.
 *
 * Characters are UTF-16 code units, as RegExp reads them without the unicode flag. Under ignoreCase an ASCII letter
 * matches a set holding either of its cases; nothing outside ASCII folds, which is RegExp's non-unicode case folding
 * for a pattern written in ASCII alone: it never folds a character at or above U+0080 onto one below it, and every set
 * the subset writes holds, outside ASCII, both cases of a character or neither.
 */
import type { CharacterSet, NonAsciiPart, ParsedPattern, PatternNode } from "./pattern";
import { programSize } from "./pattern";

/** The answer of an attempt that matched nothing. */
export const NO_MATCH = -1;

/** The answer of an attempt stopped because the scratch's step count passed its limit. */
export const EXHAUSTED = -2;

const CHARACTER = 0;
const SPLIT = 1;
const JUMP = 2;
const WORD_BOUNDARY = 3;
const NOT_WORD_BOUNDARY = 4;
const LINE_END = 5;
const MATCH = 6;

/** A set compiled for one ignoreCase: its ASCII members by code, folded and negated, and its part outside ASCII. */
interface CompiledSet {
  readonly ascii: Uint8Array;
  readonly nonAscii: NonAsciiPart;
}

/**
 * A pattern's program. Each instruction is an operation and up to two operands: a set's index for a character, the
 * preferred and the other target for a split, the target for a jump.
 */
export interface PatternProgram {
  /** The number of instructions, the final match included. */
  readonly length: number;
  /** Whether the pattern is tried only at the start of a line. */
  readonly atLineStart: boolean;
  readonly operations: Uint8Array;
  readonly first: Int32Array;
  readonly second: Int32Array;
  readonly sets: readonly CompiledSet[];
}

/**
 * The working memory of attempts, reused across them: the marks, the two thread lists and the closure stack, sized
 * for the longest program the caller runs, and the step count and its limit. Never shared between two callers at once.
 */
export interface MatchScratch {
  readonly marks: Float64Array;
  readonly current: Int32Array;
  readonly next: Int32Array;
  readonly stack: Int32Array;
  /** The mark of the position being read; it only grows, so no mark of an earlier position is ever taken for it. */
  generation: number;
  /** The steps counted so far. */
  steps: number;
  /** The count past which an attempt stops with `EXHAUSTED`. */
  readonly limit: number;
}

export function createMatchScratch(longestProgram: number, limit: number): MatchScratch {
  return {
    marks: new Float64Array(longestProgram),
    current: new Int32Array(longestProgram),
    next: new Int32Array(longestProgram),
    stack: new Int32Array(2 * longestProgram + 1),
    generation: 0,
    steps: 0,
    limit,
  };
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

/** The part outside ASCII of a negated class. A class holds no `.`, so its part is never not-line-terminator. */
function negatedPart(part: NonAsciiPart): NonAsciiPart {
  switch (part) {
    case "none":
      return "all";
    case "all":
      return "none";
    case "space":
      return "not-space";
    case "not-space":
      return "space";
    case "not-line-terminator":
      throw new Error("A class holds no `.`, so no class has the part not-line-terminator to negate.");
  }
}

function compileSet(set: CharacterSet, ignoreCase: boolean): CompiledSet {
  const ascii = new Uint8Array(128);
  for (let code = 0; code < 128; code++) {
    const member = set.ascii[code] === true || (ignoreCase && isAsciiLetter(code) && set.ascii[code ^ 0x20] === true);
    ascii[code] = member !== set.negated ? 1 : 0;
  }
  return { ascii, nonAscii: set.negated ? negatedPart(set.nonAscii) : set.nonAscii };
}

/** Whether `code`, at or above U+0080, is white space as `\s` reads it. */
function isNonAsciiSpace(code: number): boolean {
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function setHas(set: CompiledSet, code: number): boolean {
  if (code < 128) return set.ascii[code] === 1;
  switch (set.nonAscii) {
    case "none":
      return false;
    case "all":
      return true;
    case "space":
      return isNonAsciiSpace(code);
    case "not-space":
      return !isNonAsciiSpace(code);
    case "not-line-terminator":
      return code !== 0x2028 && code !== 0x2029;
  }
}

/** `pattern` compiled for `ignoreCase`. */
export function compilePattern(pattern: ParsedPattern, ignoreCase: boolean): PatternProgram {
  const operations: number[] = [];
  const first: number[] = [];
  const second: number[] = [];
  const sets: CompiledSet[] = [];
  const push = (operation: number, target = 0, other = 0): number => {
    operations.push(operation);
    first.push(target);
    second.push(other);
    return operations.length - 1;
  };
  const emit = (node: PatternNode): void => {
    switch (node.kind) {
      case "set":
        sets.push(compileSet(node.set, ignoreCase));
        push(CHARACTER, sets.length - 1);
        return;
      case "assert":
        push(
          node.assertion === "word-boundary"
            ? WORD_BOUNDARY
            : node.assertion === "not-word-boundary"
              ? NOT_WORD_BOUNDARY
              : LINE_END,
        );
        return;
      case "sequence":
        for (const item of node.items) emit(item);
        return;
      case "alternation": {
        const jumps: number[] = [];
        node.options.forEach((option, index) => {
          if (index === node.options.length - 1) {
            emit(option);
            return;
          }
          const split = push(SPLIT, operations.length + 1);
          emit(option);
          jumps.push(push(JUMP));
          second[split] = operations.length;
        });
        for (const jump of jumps) first[jump] = operations.length;
        return;
      }
      case "repeat": {
        for (let copy = 0; copy < node.min; copy++) emit(node.body);
        if (node.max === null) {
          const loop = push(SPLIT, operations.length + 1);
          emit(node.body);
          push(JUMP, loop);
          second[loop] = operations.length;
          return;
        }
        const splits: number[] = [];
        for (let copy = node.min; copy < node.max; copy++) {
          splits.push(push(SPLIT, operations.length + 1));
          emit(node.body);
        }
        for (const split of splits) second[split] = operations.length;
        return;
      }
    }
  };
  emit(pattern.node);
  push(MATCH);
  if (operations.length !== programSize(pattern.node) + 1) {
    throw new Error("The pattern's program does not have the size programSize states for it.");
  }
  return {
    length: operations.length,
    atLineStart: pattern.atLineStart,
    operations: Uint8Array.from(operations),
    first: Int32Array.from(first),
    second: Int32Array.from(second),
    sets,
  };
}

function isWordCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f
  );
}

/**
 * The threads `from` reaches at `at` without reading a character, appended to `list` after its `count` threads in
 * priority order, each program counter once per generation; answers the new count. An assertion is read here: `\b`
 * sees no character before `start`, as an attempt on the rest of a line sees none.
 */
function addThreads(
  program: PatternProgram,
  scratch: MatchScratch,
  list: Int32Array,
  count: number,
  from: number,
  text: string,
  start: number,
  at: number,
  generation: number,
): number {
  const { operations, first, second } = program;
  const { marks, stack } = scratch;
  let top = 0;
  let added = count;
  stack[top++] = from;
  while (top > 0) {
    const pc = stack[--top] as number;
    if (marks[pc] === generation) continue;
    marks[pc] = generation;
    scratch.steps++;
    switch (operations[pc]) {
      case JUMP:
        stack[top++] = first[pc] as number;
        break;
      case SPLIT:
        stack[top++] = second[pc] as number;
        stack[top++] = first[pc] as number;
        break;
      case WORD_BOUNDARY:
      case NOT_WORD_BOUNDARY: {
        const before = at > start && isWordCode(text.charCodeAt(at - 1));
        const after = at < text.length && isWordCode(text.charCodeAt(at));
        if ((before !== after) === (operations[pc] === WORD_BOUNDARY)) stack[top++] = pc + 1;
        break;
      }
      case LINE_END:
        if (at === text.length) stack[top++] = pc + 1;
        break;
      default:
        list[added++] = pc;
    }
  }
  return added;
}

/**
 * The length of the prefix of `text` from `start` that `program` takes, as RegExp's `^(?:pattern)` takes it from the
 * same rest of the text, or `NO_MATCH`; or `EXHAUSTED` once the scratch's steps pass its limit, checked before the
 * opening closure and before each character is read. Between two checks an attempt counts at most twice the program's
 * length: the opening closure visits each instruction once, and one character moves each live thread once and visits
 * each instruction once more.
 */
export function matchPrefix(program: PatternProgram, text: string, start: number, scratch: MatchScratch): number {
  const { operations, first, sets } = program;
  if (scratch.steps > scratch.limit) return EXHAUSTED;
  let current = scratch.current;
  let next = scratch.next;
  let count = addThreads(program, scratch, current, 0, 0, text, start, start, ++scratch.generation);
  let matched = NO_MATCH;
  for (let at = start; count > 0; at++) {
    if (scratch.steps > scratch.limit) return EXHAUSTED;
    const code = at < text.length ? text.charCodeAt(at) : -1;
    const generation = ++scratch.generation;
    let nextCount = 0;
    for (let index = 0; index < count; index++) {
      scratch.steps++;
      const pc = current[index] as number;
      if (operations[pc] === MATCH) {
        matched = at - start;
        break;
      }
      if (code !== -1 && setHas(sets[first[pc] as number] as CompiledSet, code)) {
        nextCount = addThreads(program, scratch, next, nextCount, pc + 1, text, start, at + 1, generation);
      }
    }
    if (code === -1) break;
    [current, next] = [next, current];
    count = nextCount;
  }
  return matched;
}
