/**
 * An object edit's bounds and the host's reading of what `objects.edit` answered.
 *
 * A package that offers `objects.edit` answers three things about one editable part of one object: what an apply would
 * send (a plan), what the part holds now, and what an apply did. Studio decides everything else, so an answer is data
 * Studio reads, never a decision it takes on trust. `checkEditAnswer` reads an answer once, against the SDK's form for
 * its request's action, every member by its own data descriptor, so no getter is called and no inherited member is
 * read, and answers a frozen copy Studio built from the values it read, so nothing the package keeps a reference to is
 * read after the check, or the refusals, each `edit-answer-unreadable` pointed into the answer and never carrying a
 * value of it. Any refusal refuses the whole answer, and nothing throws.
 *
 * What the check holds, beyond each record being exactly the members of the arm its discriminant names: every
 * discriminant and class a member of its closed list; a step's segments, laid end to end and rendered over the
 * request's text (a user segment its half-open range of the reader's text), equal to the step's text, so a preview of
 * the segments is the text an apply sends; a unit within `EDIT_PLAN_EXECUTABLE_LIMIT`; a plan's preimage within
 * `EDIT_CHARACTER_LIMIT` and never cut, since a plan is never built over a cut text; a current text within the same
 * bound, cut only with a filled reason; every sentence and one-line datum (a command's name, arguments, trailing tokens
 * and payload label, a pin's setting and value, a revision's token, basis and reason, a fact's source and observed
 * value, `wrote`, a code, a hint, a language) a single line holding no control character, line or paragraph separator,
 * or format character such as a bidi control or a zero-width character, since the preview claims to show what will be
 * sent and such a character is the one thing it cannot show; each list within its `ANSWER_LIST_MAX` bound. A step's
 * text and a preimage's or current text are the reader's and the database's, so they may hold any character.
 *
 * Browser-safe: it imports types, the defensive readers and the bounds only.
 */
import { ANSWER_LIST_MAX, type AnswerCheck } from "./answers";
import { isPlainRecord, pointerTo, readOwn } from "./records";
import type { CallRefusal } from "./refusals";
import { SOURCE_CHARACTER_LIMIT } from "./source";
import type {
  EditAnswerOf,
  EditConsequenceClass,
  EditRefusalClass,
  EditRequest,
  EditSegment,
  EditStep,
  EditStrategy,
  EditUnit,
} from "./types";

/**
 * The most UTF-16 code units a reader may submit for one part, and a plan's preimage or a current text may hold: equal
 * to `SOURCE_CHARACTER_LIMIT` by construction, since a readable part must be a submittable one.
 */
export const EDIT_CHARACTER_LIMIT = SOURCE_CHARACTER_LIMIT;

/**
 * The most UTF-16 code units one apply sends, counted by `editUnitExecutableLength`: the reader's text plus whatever the
 * package wraps around it, with room above `EDIT_CHARACTER_LIMIT` for that wrapping, and below the request body bound
 * the plan comes back to Studio through.
 */
export const EDIT_PLAN_EXECUTABLE_LIMIT = 1_200_000;

/**
 * How many UTF-16 code units `unit` sends: every step's text of a statement unit; a command unit's name, its arguments,
 * its payload's text and its trailing tokens. The payload's label is never sent, so it is not counted.
 */
export function editUnitExecutableLength(unit: EditUnit): number {
  if (unit.medium === "command") {
    const tokens = [...unit.arguments, ...(unit.trailing ?? [])];
    return unit.name.length + tokens.reduce((total, token) => total + token.length, 0) + unit.payload.text.length;
  }
  return unit.steps.reduce((total, step) => total + step.text.length, 0);
}

/**
 * The characters a sentence or a one-line datum never holds: the control characters (Cc), the format characters (Cf:
 * the bidi embeddings, overrides, isolates and marks, the zero-width characters, the byte order mark, the soft hyphen),
 * and the line and paragraph separators (Zl, Zp).
 */
const NOT_ONE_LINE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** How one value of an answer is read: its copy, or undefined with each way it is not its form refused into `out`. */
type Reader<T> = (value: unknown, pointer: string, out: CallRefusal[]) => T | undefined;

/** Refuses the member at `pointer`, or, where `name` is given, the key `name` there, which its form cannot have. */
function refuse(out: CallRefusal[], pointer: string, name?: string): undefined {
  out.push(
    name === undefined
      ? { rule: "edit-answer-unreadable", pointer }
      : { rule: "edit-answer-unreadable", pointer, name },
  );
  return undefined;
}

/** `reader`, with a throw while it reads, a revoked Proxy or a trap that throws, refused at the value's pointer. */
function guarded<T>(reader: Reader<T>): Reader<T> {
  return (value, pointer, out) => {
    try {
      return reader(value, pointer, out);
    } catch {
      return refuse(out, pointer);
    }
  };
}

/** A reader of the values `admits` answers true for, each copied as it is. */
function scalar<T>(admits: (value: unknown) => value is T): Reader<T> {
  return (value, pointer, out) => (admits(value) ? value : refuse(out, pointer));
}

/** Exactly `expected`. */
function exactly<T extends string | boolean>(expected: T): Reader<T> {
  return scalar((value): value is T => value === expected);
}

/** One of `words`, a closed list. */
function word<T extends string>(words: Readonly<Record<T, true>>): Reader<T> {
  return scalar((value): value is T => typeof value === "string" && Object.hasOwn(words, value));
}

/** Text of at most `bound` code units, any character and empty included. */
function textWithin(bound: number): Reader<string> {
  return scalar((value): value is string => typeof value === "string" && value.length <= bound);
}

/** A one-line datum: text of at most `SOURCE_CHARACTER_LIMIT` code units holding no `NOT_ONE_LINE` character. */
function isLine(value: unknown): value is string {
  return typeof value === "string" && value.length <= SOURCE_CHARACTER_LIMIT && !NOT_ONE_LINE.test(value);
}

const line = scalar(isLine);

/** A filled one-line datum or sentence: a one-line datum that is not empty or spaces only. */
const filledLine = scalar((value): value is string => isLine(value) && value.trim() !== "");

const flag = scalar((value): value is boolean => typeof value === "boolean");

/** A 1-based coordinate or a bound: a positive safe integer. */
const positive = scalar((value): value is number => Number.isSafeInteger(value) && (value as number) >= 1);

/** A 0-based offset: a non-negative safe integer. */
const offset = scalar((value): value is number => Number.isSafeInteger(value) && (value as number) >= 0);

/** One member of a record form: its reader, and whether the SDK type admits a value without it. */
interface Member {
  readonly read: Reader<unknown>;
  readonly optional?: true;
}

const req = (read: Reader<unknown>): Member => ({ read });
const opt = (read: Reader<unknown>): Member => ({ read, optional: true });

/**
 * A closed record of `members`, copied: a plain record, refused once at its pointer otherwise; each own key `members`
 * does not name refused by name, in the answer's order; then each member in the form's order, a required one absent
 * refused at its pointer, an optional one absent or `undefined` left out, an accessor refused, and a data value read by
 * its reader. Answers a frozen copy of the members read, where nothing was refused.
 */
function recordOf<T>(members: Readonly<Record<string, Member>>): Reader<T> {
  return guarded((value, pointer, out) => {
    if (!isPlainRecord(value)) return refuse(out, pointer);
    const before = out.length;
    for (const key of Object.getOwnPropertyNames(value)) {
      if (!Object.hasOwn(members, key)) refuse(out, pointerTo(pointer, key), key);
    }
    const copy: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(members)) {
      const at = pointerTo(pointer, key);
      const read = readOwn(value, key);
      if (read.kind === "absent" || (member.optional === true && read.kind === "data" && read.value === undefined)) {
        if (member.optional !== true) refuse(out, at);
        continue;
      }
      if (read.kind === "accessor") {
        refuse(out, at);
        continue;
      }
      const got = member.read(read.value, at, out);
      if (got !== undefined) copy[key] = got;
    }
    return out.length === before ? (Object.freeze(copy) as T) : undefined;
  });
}

/**
 * A record of one of `arms`, chosen by its own data member `key`, a text or a boolean, and read as that arm's form,
 * which names `key` too; a record whose `key` is absent, an accessor or no arm's is refused at `key`, and any other
 * value at its pointer.
 */
function armsBy<T>(key: string, arms: Readonly<Record<string, Reader<T>>>): Reader<T> {
  return guarded((value, pointer, out) => {
    if (!isPlainRecord(value)) return refuse(out, pointer);
    const read = readOwn(value, key);
    const chosen = read.kind === "data" ? read.value : undefined;
    const name = typeof chosen === "string" || typeof chosen === "boolean" ? String(chosen) : undefined;
    if (name === undefined || !Object.hasOwn(arms, name)) return refuse(out, pointerTo(pointer, key));
    return arms[name](value, pointer, out);
  });
}

/** Whether `key` is an index of a list of `length` items: a canonical array index below the length. */
function isIndexOf(key: string, length: number): boolean {
  return /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < length;
}

/**
 * A list of `item`, copied: an own data array, refused at the list otherwise, whose length is read once from its own
 * descriptor and refused at the list where it is no count, past `bound`, or 0 where the list is `filled`, before any
 * item is read; each index then read in order, the first hole refused at its index and ending the list, an accessor
 * refused at its index, and an own key that is neither an index nor `length` refused by name. Answers a frozen copy.
 */
function listOf<T>(item: Reader<T>, bound: number, filled = false): Reader<readonly T[]> {
  return guarded((value, pointer, out) => {
    if (!Array.isArray(value)) return refuse(out, pointer);
    const read = readOwn(value, "length");
    const length = read.kind === "data" ? read.value : undefined;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length > bound || (filled && length === 0)) {
      return refuse(out, pointer);
    }
    const before = out.length;
    const items: T[] = [];
    for (let index = 0; index < length; index += 1) {
      const at = pointerTo(pointer, index);
      const member = readOwn(value, String(index));
      if (member.kind === "absent") return refuse(out, at);
      if (member.kind === "accessor") {
        refuse(out, at);
        continue;
      }
      const got = item(member.value, at, out);
      if (got !== undefined) items.push(got);
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (key !== "length" && !isIndexOf(key, length)) refuse(out, pointerTo(pointer, key), key);
    }
    return out.length === before ? Object.freeze(items) : undefined;
  });
}

const STRATEGIES = Object.freeze<Record<EditStrategy, true>>({
  "guarded-atomic-batch": true,
  "transactional-replace": true,
  "replace-in-place-statement": true,
  "replace-in-place-command": true,
  "alter-in-place": true,
  "temp-name-test-create": true,
});

const CONSEQUENCE_CLASSES = Object.freeze<Record<EditConsequenceClass, true>>({
  "replaces-whole-container": true,
  "destroys-sibling-part": true,
  "destroys-overloads": true,
  "destroys-index": true,
  "destroys-comment": true,
  "forks-object": true,
  "transfers-security-principal": true,
  "changes-module-semantics": true,
});

const REFUSAL_CLASSES = Object.freeze<Record<EditRefusalClass, true>>({
  identity: true,
  privilege: true,
  definition: true,
  guard: true,
  unsupported: true,
});

const SCOPES = Object.freeze({ server: true, connection: true } as const);
const COMMITTED = Object.freeze({ unknown: true, "rolled-back": true } as const);

/** A user segment: a half-open range of the reader's text, refused at the segment where it starts after its end. */
const userSegment: Reader<EditSegment> = (value, pointer, out) => {
  const segment = recordOf<Extract<EditSegment, { readonly from: "user" }>>({
    from: req(exactly("user")),
    start: req(offset),
    end: req(offset),
  })(value, pointer, out);
  if (segment === undefined) return undefined;
  return segment.start <= segment.end ? segment : refuse(out, pointer);
};

const segment = armsBy<EditSegment>("from", {
  provider: recordOf({ from: req(exactly("provider")), text: req(textWithin(EDIT_PLAN_EXECUTABLE_LIMIT)) }),
  user: userSegment,
});

/**
 * A step of a plan over `userText`, the request's text: its text, language and segments, each user segment's range
 * within the reader's text, refused at the segment otherwise, and the segments rendered over the reader's text equal to
 * the step's text, refused at the step otherwise.
 */
function stepOver(userText: string): Reader<EditStep> {
  const read = recordOf<EditStep>({
    text: req(textWithin(EDIT_PLAN_EXECUTABLE_LIMIT)),
    language: req(filledLine),
    segments: req(listOf(segment, ANSWER_LIST_MAX.segments, true)),
  });
  return (value, pointer, out) => {
    const step = read(value, pointer, out);
    if (step === undefined) return undefined;
    const before = out.length;
    step.segments.forEach((piece, index) => {
      if (piece.from === "user" && piece.end > userText.length) refuse(out, pointerTo(`${pointer}/segments`, index));
    });
    if (out.length !== before) return undefined;
    let rendered = "";
    for (const piece of step.segments) {
      rendered += piece.from === "provider" ? piece.text : userText.slice(piece.start, piece.end);
      if (rendered.length > step.text.length) return refuse(out, pointer);
    }
    return rendered === step.text ? step : refuse(out, pointer);
  };
}

/** The unit of a plan over `userText`: a statement or command unit, within `EDIT_PLAN_EXECUTABLE_LIMIT`. */
function unitOver(userText: string): Reader<EditUnit> {
  const step = stepOver(userText);
  const read = armsBy<EditUnit>("medium", {
    statement: recordOf({
      medium: req(exactly("statement")),
      steps: req(listOf(step, ANSWER_LIST_MAX.steps, true)),
    }),
    command: recordOf({
      medium: req(exactly("command")),
      name: req(filledLine),
      arguments: req(listOf(line, ANSWER_LIST_MAX.arguments)),
      payload: req(step),
      trailing: opt(listOf(line, ANSWER_LIST_MAX.trailing)),
      payloadLabel: opt(filledLine),
    }),
  });
  return (value, pointer, out) => {
    const unit = read(value, pointer, out);
    if (unit === undefined) return undefined;
    return editUnitExecutableLength(unit) <= EDIT_PLAN_EXECUTABLE_LIMIT ? unit : refuse(out, pointer);
  };
}

const pin = armsBy("mode", {
  asserted: recordOf({ mode: req(exactly("asserted")), setting: req(filledLine), value: req(line) }),
  pinned: recordOf({ mode: req(exactly("pinned")), setting: req(filledLine), value: req(line) }),
});

const revision = armsBy("check", {
  guarded: recordOf({
    check: req(exactly("guarded")),
    token: req(filledLine),
    basis: req(filledLine),
    scope: req(word(SCOPES)),
  }),
  compared: recordOf({
    check: req(exactly("compared")),
    token: req(filledLine),
    basis: req(filledLine),
    scope: req(word(SCOPES)),
  }),
  unavailable: recordOf({ check: req(exactly("unavailable")), reason: req(filledLine) }),
});

const consequence = recordOf({
  loses: req(word(CONSEQUENCE_CLASSES)),
  fact: req(recordOf({ source: req(filledLine), observed: req(filledLine) })),
});

const position = armsBy("within", {
  user: recordOf({ within: req(exactly("user")), line: req(positive), column: req(positive) }),
  outside: recordOf({ within: req(exactly("outside")) }),
  none: recordOf({ within: req(exactly("none")) }),
});

const refusal = recordOf({
  refusal: req(word(REFUSAL_CLASSES)),
  sentence: req(filledLine),
  code: opt(filledLine),
  hint: opt(filledLine),
  at: req(position),
});

/** A plan's preimage: the whole text the plan read, within `EDIT_CHARACTER_LIMIT`, never cut, so no `truncated`. */
const preimage = recordOf({ text: req(textWithin(EDIT_CHARACTER_LIMIT)), language: req(filledLine) });

/** A current text: within `EDIT_CHARACTER_LIMIT`, cut only with the bound and a filled reason. */
const currentText = recordOf({
  text: req(textWithin(EDIT_CHARACTER_LIMIT)),
  language: req(filledLine),
  truncated: opt(recordOf({ limit: req(positive), reason: req(filledLine) })),
});

/** The form a plan answer to a request of the reader's text `userText` is read as. */
function planAnswerOver(userText: string): Reader<unknown> {
  return armsBy("built", {
    true: recordOf({
      built: req(exactly(true)),
      strategy: req(word(STRATEGIES)),
      unit: req(unitOver(userText)),
      session: req(listOf(pin, ANSWER_LIST_MAX.session)),
      revision: req(revision),
      consequences: req(listOf(consequence, ANSWER_LIST_MAX.consequences)),
      preimage: req(preimage),
    }),
    false: recordOf({ built: req(exactly(false)), refusal: req(refusal) }),
  });
}

const currentAnswer = recordOf({ current: req(currentText) });

const applyAnswer = armsBy("outcome", {
  applied: recordOf({ outcome: req(exactly("applied")), revision: req(revision) }),
  "applied-with-collateral": recordOf({
    outcome: req(exactly("applied-with-collateral")),
    lost: req(listOf(consequence, ANSWER_LIST_MAX.consequences, true)),
    revision: req(revision),
  }),
  "applied-elsewhere": recordOf({
    outcome: req(exactly("applied-elsewhere")),
    undone: req(flag),
    wrote: opt(filledLine),
  }),
  conflict: armsBy("conflict", {
    "object-changed": recordOf({
      outcome: req(exactly("conflict")),
      conflict: req(exactly("object-changed")),
      current: req(currentText),
    }),
    "engine-refused-concurrent": recordOf({
      outcome: req(exactly("conflict")),
      conflict: req(exactly("engine-refused-concurrent")),
      sentence: req(filledLine),
      code: opt(filledLine),
    }),
  }),
  refused: recordOf({ outcome: req(exactly("refused")), refusal: req(refusal) }),
  interrupted: recordOf({
    outcome: req(exactly("interrupted")),
    committed: req(word(COMMITTED)),
    sentence: req(filledLine),
  }),
});

/**
 * `answer`, what `objects.edit` answered to `request`, read against the form of the request's action (the module
 * docblock lists what each holds): a plan answer's steps against the request's text, a current answer, or an apply
 * outcome. Answers Studio's frozen copy of the answer, typed as its action's form, where it refuses nothing, and its
 * refusals, each `edit-answer-unreadable` at a pointer into the answer, otherwise. Never throws.
 */
export function checkEditAnswer<R extends EditRequest>(
  request: R,
  answer: unknown,
): AnswerCheck<EditAnswerOf<R["action"]>> {
  const reader =
    request.action === "plan"
      ? planAnswerOver(request.text)
      : request.action === "current"
        ? currentAnswer
        : applyAnswer;
  const out: CallRefusal[] = [];
  const copy = reader(answer, "", out);
  if (out.length > 0) return { kind: "refused", refusals: Object.freeze(out) };
  // The reader that refused nothing built this copy member by member as the action's form.
  return { kind: "read", answer: copy as EditAnswerOf<R["action"]> };
}
