/**
 * The pattern subset of a declared tokenizer's rule: its parser, its empty-match check and its bounds.
 *
 * A pattern is written in JavaScript's pattern syntax, read without the unicode flag over UTF-16 code units, cut to
 * the constructs a matcher that never backtracks runs exactly as RegExp does (matcher.ts):
 * - a literal is a printable ASCII character, U+0020 to U+007E, other than one of `^ $ \ . * + ? ( ) [ ] { } |`;
 * - `.`; the escapes `\d \D \w \W \s \S \t`; an escaped ASCII punctuation character; `\xHH` up to `\x7F`;
 * - a class `[...]` or `[^...]` of literals, ranges and the same escapes, never empty and never a range whose end is
 *   a class escape or whose start is after its end;
 * - a group `( )` or `(?: )`, both read as grouping only, nested at most 8 deep, and alternation `|`;
 * - the greedy quantifiers `?`, `*`, `+`, `{m}`, `{m,}` and `{m,n}`, each count at most 64, over a sub-pattern that
 *   cannot match the empty string;
 * - the assertions `\b` and `\B`; `^` only as the first character, which marks the rule as tried only at the start of a
 *   line, as Monarch reads a leading `^`; and `$` only as the last, the end of the line.
 * Everything else is refused, each construct by its reason: lookahead and lookbehind, backreferences and named groups,
 * lazy quantifiers, group modifiers, the escapes `\p \u \c \0 \n \r \f \v` and every other letter or digit escape, a
 * character outside printable ASCII, an unescaped `]`, `{` or `}` outside its construct, a pattern that can match the
 * empty string (Monarch's "no progress"), and a pattern whose program exceeds `TOKENIZER_PROGRAM_LIMIT` instructions.
 * The source is 1 to `TOKENIZER_PATTERN_MAX_LENGTH` characters, read once from left to right.
 */

/** The longest pattern source, in UTF-16 code units. */
const TOKENIZER_PATTERN_MAX_LENGTH = 160;

/** The most instructions one pattern's program may hold, its final match included. */
const TOKENIZER_PROGRAM_LIMIT = 1024;

/** The deepest group nesting a pattern may write. */
const GROUP_DEPTH_LIMIT = 8;

/** The largest count of a counted repetition. */
const COUNT_LIMIT = 64;

/** Why a pattern is outside the subset: each construct the subset refuses has its own reason. */
export type TokenizerPatternReason =
  | "length"
  | "character"
  | "anchor"
  | "lookaround"
  | "backreference"
  | "named-group"
  | "group-modifier"
  | "lazy-quantifier"
  | "escape"
  | "bracket"
  | "brace"
  | "empty-class"
  | "class-range"
  | "quantifier"
  | "count"
  | "depth"
  | "unbalanced"
  | "repeated-empty"
  | "empty-match"
  | "too-large";

/**
 * What a character set holds outside ASCII: nothing, everything, the white space `\s` reads, everything but that, or
 * everything but the two line terminators `.` does not read. Every set a pattern writes is one of these outside ASCII,
 * and each is closed under case, so ignoreCase never changes it.
 */
export type NonAsciiPart = "none" | "all" | "space" | "not-space" | "not-line-terminator";

/**
 * A set of UTF-16 code units: its ASCII members by code and its part outside ASCII, and whether a class negates them.
 * The negation is applied after ignoreCase folds the members, as RegExp's negated class does (matcher.ts).
 */
export interface CharacterSet {
  /** 128 entries, true where the code is a member. */
  readonly ascii: readonly boolean[];
  readonly nonAscii: NonAsciiPart;
  readonly negated: boolean;
}

/** A parsed pattern's tree. A sequence of no item matches the empty string. */
export type PatternNode =
  | { readonly kind: "set"; readonly set: CharacterSet }
  | { readonly kind: "sequence"; readonly items: readonly PatternNode[] }
  | { readonly kind: "alternation"; readonly options: readonly PatternNode[] }
  | { readonly kind: "repeat"; readonly body: PatternNode; readonly min: number; readonly max: number | null }
  | { readonly kind: "assert"; readonly assertion: "word-boundary" | "not-word-boundary" | "line-end" };

export interface ParsedPattern {
  /** Whether the source opened with `^`: the rule is tried only at the start of a line. */
  readonly atLineStart: boolean;
  readonly node: PatternNode;
}

export type PatternParse =
  | { readonly ok: true; readonly pattern: ParsedPattern }
  | { readonly ok: false; readonly reason: TokenizerPatternReason };

/** A refusal thrown inside the parser and caught at its entry, so each check is one statement. */
class PatternRefusal {
  readonly reason: TokenizerPatternReason;
  constructor(reason: TokenizerPatternReason) {
    this.reason = reason;
  }
}

function refuse(reason: TokenizerPatternReason): never {
  throw new PatternRefusal(reason);
}

/** Whether `code` is ASCII punctuation, the characters an identity escape may name. */
function isPunctuation(code: number): boolean {
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function asciiSet(member: (code: number) => boolean, nonAscii: NonAsciiPart): CharacterSet {
  return { ascii: Array.from({ length: 128 }, (_, code) => member(code)), nonAscii, negated: false };
}

function singleSet(code: number): CharacterSet {
  return asciiSet((candidate) => candidate === code, "none");
}

/** The ASCII white space `\s` reads: tab, line feed, vertical tab, form feed, carriage return and space. */
function isAsciiSpace(code: number): boolean {
  return (code >= 0x09 && code <= 0x0d) || code === 0x20;
}

function isWordCode(code: number): boolean {
  return isDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
}

/** The set a class escape letter names, or null for a letter that names none. */
function classEscapeSet(letter: string): CharacterSet | null {
  switch (letter) {
    case "d":
      return asciiSet(isDigit, "none");
    case "D":
      return asciiSet((code) => !isDigit(code), "all");
    case "w":
      return asciiSet(isWordCode, "none");
    case "W":
      return asciiSet((code) => !isWordCode(code), "all");
    case "s":
      return asciiSet(isAsciiSpace, "space");
    case "S":
      return asciiSet((code) => !isAsciiSpace(code), "not-space");
    default:
      return null;
  }
}

/** The union of two parts outside ASCII; a class holds no `.`, so not-line-terminator never meets another. */
function unionPart(left: NonAsciiPart, right: NonAsciiPart): NonAsciiPart {
  if (left === right || right === "none") return left;
  if (left === "none") return right;
  return "all";
}

/** The parser's cursor over one source. */
class Reader {
  readonly source: string;
  at = 0;
  depth = 0;
  constructor(source: string) {
    this.source = source;
  }
  peek(offset = 0): string | undefined {
    return this.source[this.at + offset];
  }
  done(): boolean {
    return this.at >= this.source.length;
  }
}

/** `\xHH` after its `x`, the cursor on the first digit: the code, at most 0x7F. */
function readHex(reader: Reader): number {
  const digits = reader.source.slice(reader.at, reader.at + 2);
  if (!/^[0-9A-Fa-f]{2}$/.test(digits)) refuse("escape");
  const code = Number.parseInt(digits, 16);
  if (code > 0x7f) refuse("escape");
  reader.at += 2;
  return code;
}

/** An escape after its backslash, outside a class: a set, an assertion, or a literal. */
function readEscape(reader: Reader): PatternNode {
  const letter = reader.peek();
  if (letter === undefined) refuse("escape");
  reader.at++;
  const set = classEscapeSet(letter);
  if (set !== null) return { kind: "set", set };
  if (letter === "b") return { kind: "assert", assertion: "word-boundary" };
  if (letter === "B") return { kind: "assert", assertion: "not-word-boundary" };
  if (letter === "t") return { kind: "set", set: singleSet(0x09) };
  if (letter === "x") return { kind: "set", set: singleSet(readHex(reader)) };
  if (letter >= "1" && letter <= "9") refuse("backreference");
  if (letter === "k") refuse("backreference");
  if (isPunctuation(letter.charCodeAt(0))) return { kind: "set", set: singleSet(letter.charCodeAt(0)) };
  return refuse("escape");
}

/** One class atom: a code, or a class escape's set. */
function readClassAtom(reader: Reader): number | CharacterSet {
  const character = reader.peek() as string;
  reader.at++;
  if (character !== "\\") return character.charCodeAt(0);
  const letter = reader.peek();
  if (letter === undefined) refuse("unbalanced");
  reader.at++;
  const set = classEscapeSet(letter);
  if (set !== null) return set;
  if (letter === "t") return 0x09;
  if (letter === "x") return readHex(reader);
  if (isPunctuation(letter.charCodeAt(0))) return letter.charCodeAt(0);
  return refuse("escape");
}

/** A class after its `[`: its members, folded into one set, negated where it opens with `^`. */
function readClass(reader: Reader): CharacterSet {
  const negated = reader.peek() === "^";
  if (negated) reader.at++;
  if (reader.peek() === "]") refuse("empty-class");
  const ascii: boolean[] = Array.from({ length: 128 }, () => false);
  let nonAscii: NonAsciiPart = "none";
  const add = (item: number | CharacterSet): void => {
    if (typeof item === "number") ascii[item] = true;
    else {
      item.ascii.forEach((member, code) => {
        if (member) ascii[code] = true;
      });
      nonAscii = unionPart(nonAscii, item.nonAscii);
    }
  };
  for (;;) {
    if (reader.done()) refuse("unbalanced");
    if (reader.peek() === "]") {
      reader.at++;
      break;
    }
    const first = readClassAtom(reader);
    if (reader.peek() === "-" && reader.peek(1) !== undefined && reader.peek(1) !== "]") {
      reader.at++;
      const last = readClassAtom(reader);
      if (typeof first !== "number" || typeof last !== "number" || first > last) refuse("class-range");
      for (let code = first; code <= last; code++) ascii[code] = true;
    } else add(first);
  }
  return { ascii, nonAscii, negated };
}

/** Whether `node` can match the empty string; an assertion matches it wherever it holds. */
function matchesEmpty(node: PatternNode): boolean {
  switch (node.kind) {
    case "set":
      return false;
    case "assert":
      return true;
    case "sequence":
      return node.items.every(matchesEmpty);
    case "alternation":
      return node.options.some(matchesEmpty);
    case "repeat":
      return node.min === 0 || matchesEmpty(node.body);
  }
}

/** A quantifier after an atom, or null where none follows. */
function readQuantifier(reader: Reader): { min: number; max: number | null } | null {
  const character = reader.peek();
  let bounds: { min: number; max: number | null } | null = null;
  if (character === "?") bounds = { min: 0, max: 1 };
  else if (character === "*") bounds = { min: 0, max: null };
  else if (character === "+") bounds = { min: 1, max: null };
  if (bounds !== null) reader.at++;
  else if (character === "{") {
    const counted = /^\{(\d{1,3})(,(\d{1,3})?)?\}/.exec(reader.source.slice(reader.at));
    if (counted === null) refuse("brace");
    const min = Number(counted[1]);
    const max = counted[2] === undefined ? min : counted[3] === undefined ? null : Number(counted[3]);
    if (min > COUNT_LIMIT || (max !== null && (max > COUNT_LIMIT || max < min))) refuse("count");
    reader.at += counted[0].length;
    bounds = { min, max };
  } else return null;
  if (reader.peek() === "?") refuse("lazy-quantifier");
  return bounds;
}

/** A group after its `(`: its kind read and refused where it is not `(` or `(?:`. */
function readGroupOpening(reader: Reader): void {
  if (reader.peek() !== "?") return;
  const kind = reader.peek(1);
  if (kind === ":") {
    reader.at += 2;
    return;
  }
  if (kind === "=" || kind === "!") refuse("lookaround");
  if (kind === "<") refuse(reader.peek(2) === "=" || reader.peek(2) === "!" ? "lookaround" : "named-group");
  refuse("group-modifier");
}

/** One atom with its quantifier, or null at the end of a sequence. */
function readTerm(reader: Reader): PatternNode | null {
  const character = reader.peek();
  if (character === undefined || character === "|" || character === ")") return null;
  let atom: PatternNode;
  reader.at++;
  switch (character) {
    case "(": {
      readGroupOpening(reader);
      reader.depth++;
      if (reader.depth > GROUP_DEPTH_LIMIT) refuse("depth");
      atom = readAlternation(reader);
      if (reader.peek() !== ")") refuse("unbalanced");
      reader.at++;
      reader.depth--;
      break;
    }
    case "[":
      atom = { kind: "set", set: readClass(reader) };
      break;
    case ".":
      atom = {
        kind: "set",
        set: asciiSet((code) => code !== 0x0a && code !== 0x0d, "not-line-terminator"),
      };
      break;
    case "\\":
      atom = readEscape(reader);
      break;
    case "$":
      if (reader.at !== reader.source.length) refuse("anchor");
      return { kind: "assert", assertion: "line-end" };
    case "^":
      return refuse("anchor");
    case "]":
      return refuse("bracket");
    case "{":
    case "}":
      return refuse("brace");
    case "*":
    case "+":
    case "?":
      return refuse("quantifier");
    default:
      atom = { kind: "set", set: singleSet(character.charCodeAt(0)) };
  }
  const bounds = readQuantifier(reader);
  if (bounds === null) return atom;
  if (atom.kind === "assert") refuse("quantifier");
  if (matchesEmpty(atom)) refuse("repeated-empty");
  return { kind: "repeat", body: atom, ...bounds };
}

function readSequence(reader: Reader): PatternNode {
  const items: PatternNode[] = [];
  for (let term = readTerm(reader); term !== null; term = readTerm(reader)) items.push(term);
  return items.length === 1 ? (items[0] as PatternNode) : { kind: "sequence", items };
}

function readAlternation(reader: Reader): PatternNode {
  const options = [readSequence(reader)];
  while (reader.peek() === "|") {
    reader.at++;
    options.push(readSequence(reader));
  }
  return options.length === 1 ? (options[0] as PatternNode) : { kind: "alternation", options };
}

/**
 * The instructions `node` compiles to (matcher.ts): one per set and assertion, a split and a jump between options, the
 * body `min` times and then, for an open count, a split, the body and a jump, or for each optional copy a split and
 * the body. Capped once past the limit, so a nested count is never multiplied out.
 */
export function programSize(node: PatternNode): number {
  const cap = (size: number): number => Math.min(size, TOKENIZER_PROGRAM_LIMIT + 1);
  switch (node.kind) {
    case "set":
    case "assert":
      return 1;
    case "sequence":
      return cap(node.items.reduce((total, item) => total + programSize(item), 0));
    case "alternation":
      return cap(node.options.reduce((total, option) => total + programSize(option), 2 * (node.options.length - 1)));
    case "repeat": {
      const body = programSize(node.body);
      const optional = node.max === null ? body + 2 : (node.max - node.min) * (body + 1);
      return cap(node.min * body + optional);
    }
  }
}

/** The pattern `source` parsed, or the reason it is outside the subset. */
export function parseTokenizerPattern(source: string): PatternParse {
  if (source.length === 0 || source.length > TOKENIZER_PATTERN_MAX_LENGTH) return { ok: false, reason: "length" };
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) return { ok: false, reason: "character" };
  }
  const atLineStart = source.startsWith("^");
  const reader = new Reader(source);
  if (atLineStart) reader.at = 1;
  try {
    const node = readAlternation(reader);
    // A sequence stops only at "|", which the alternation reads, at ")" or at the end, so an unread rest opens at ")".
    if (!reader.done()) refuse("unbalanced");
    if (matchesEmpty(node)) refuse("empty-match");
    if (programSize(node) + 1 > TOKENIZER_PROGRAM_LIMIT) refuse("too-large");
    return { ok: true, pattern: { atLineStart, node } };
  } catch (error) {
    if (error instanceof PatternRefusal) return { ok: false, reason: error.reason };
    throw error;
  }
}
