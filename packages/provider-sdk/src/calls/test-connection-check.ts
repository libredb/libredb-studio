/**
 * A Test Connection check's answer and its bounds.
 *
 * A package that offers `testConnection.check` answers the cautions a user's Test Connection shows beside a successful
 * open, each a text in its own words, so a caution can name the server's own objects (`TestConnectionImpl.check`).
 * `checkTestConnectionAnswer` reads what a check answered, every member by its own data descriptor, so no getter is
 * called and no inherited member is read, and answers a frozen copy Studio built, so nothing the package keeps a
 * reference to is read after the check, or the refusals, each `test-connection-answer-unreadable` pointed into the
 * answer and never carrying a value of it. Any refusal refuses the whole answer. Never throws.
 *
 * Browser-safe: it imports types and the defensive readers only.
 */
import type { AnswerCheck } from "./answers";
import { isPlainRecord, pointerTo, readOwn } from "./records";
import type { CallRefusal } from "./refusals";
import type { CheckCaution, TestConnectionCheckAnswer } from "./types";

/** The most cautions one check answers: the bound of the cautions an engine declares. */
export const CHECK_CAUTIONS_MAX = 16;

/**
 * The longest caution text a check answers, in UTF-16 code units: room for a caution that names a server's objects,
 * each quoted and escaped, of which the longest a legacy check writes was measured at 2,569 code units.
 */
export const CHECK_CAUTION_TEXT_MAX = 4_096;

/**
 * How long, in milliseconds, Studio waits for a Test Connection check, from the moment it calls it, at most: the
 * check's `ctx.deadline` is the earlier of this bound and the test's own deadline. A check sizes its own probes by it.
 */
export const TEST_CONNECTION_CHECK_BUDGET_MS = 15_000;

/**
 * The characters a caution's text never holds, the ones a declared caution sentence excludes: the control characters
 * (U+0000 to U+001F, U+007F to U+009F), the line and paragraph separators, the bidi embeddings, overrides and isolates,
 * and the direction marks.
 */
const EXCLUDED = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

/** The form of a caution's id: a declared caution id's. */
const ID_FORM = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** The longest id. */
const ID_MAX = 32;

/** A refusal of the answer at `pointer`, or of the key `name` there, which the form does not define. */
function unreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "test-connection-answer-unreadable", pointer }
    : { rule: "test-connection-answer-unreadable", pointer, name };
}

/** Whether `value` is a caution's text: a string of 1 to `CHECK_CAUTION_TEXT_MAX` code units, length first. */
function isCautionText(value: unknown): value is string {
  return (
    typeof value === "string" && value.length >= 1 && value.length <= CHECK_CAUTION_TEXT_MAX && !EXCLUDED.test(value)
  );
}

/** Whether `value` is a caution's id. */
function isCautionId(value: unknown): value is string {
  return typeof value === "string" && value.length <= ID_MAX && ID_FORM.test(value);
}

/**
 * The caution at `at`, read into a frozen copy, or undefined with its refusals: a plain record of an own data `text`
 * and, optionally, an own data `id`, an own `id` of `undefined` reading as absent; any other key refused by name.
 */
function readCaution(item: object, at: string, refusals: CallRefusal[]): CheckCaution | undefined {
  const before = refusals.length;
  for (const key of Object.getOwnPropertyNames(item)) {
    if (key !== "text" && key !== "id") refusals.push(unreadable(pointerTo(at, key), key));
  }
  const text = readOwn(item, "text");
  if (text.kind !== "data" || !isCautionText(text.value)) refusals.push(unreadable(`${at}/text`));
  const id = readOwn(item, "id");
  const absent = id.kind === "absent" || (id.kind === "data" && id.value === undefined);
  if (!absent && (id.kind !== "data" || !isCautionId(id.value))) refusals.push(unreadable(`${at}/id`));
  if (refusals.length > before) return undefined;
  const copy = absent
    ? { text: (text as { value: string }).value }
    : { text: (text as { value: string }).value, id: (id as { value: string }).value };
  return Object.freeze(copy);
}

/**
 * `answer`, what a Test Connection check answered, read against the form: a plain record of exactly one own data key,
 * `cautions`, any other key refused by name; an own data array, refused at `/cautions` otherwise, whose length is read
 * once and refused there where it is no count or past `CHECK_CAUTIONS_MAX`, before any item is read; then each index in
 * order, the first hole refused at it and ending the list, an accessor or an item that is no plain record refused at
 * it, and each caution read by `readCaution`. A reading that throws, a revoked Proxy or a trap that throws, is refused
 * at the pointer being read. Answers Studio's frozen copy of every caution, in order, where it refuses nothing.
 */
export function checkTestConnectionAnswer(answer: unknown): AnswerCheck<TestConnectionCheckAnswer> {
  const refusals: CallRefusal[] = [];
  const cautions: CheckCaution[] = [];
  let at = "";
  try {
    if (!isPlainRecord(answer)) return { kind: "refused", refusals: [unreadable("")] };
    for (const key of Object.getOwnPropertyNames(answer)) {
      if (key !== "cautions") refusals.push(unreadable(pointerTo("", key), key));
    }
    at = "/cautions";
    const read = readOwn(answer, "cautions");
    const list = read.kind === "data" ? read.value : undefined;
    if (!Array.isArray(list)) return { kind: "refused", refusals: [...refusals, unreadable(at)] };
    const length = readOwn(list, "length");
    if (
      length.kind !== "data" ||
      typeof length.value !== "number" ||
      !Number.isInteger(length.value) ||
      length.value > CHECK_CAUTIONS_MAX
    ) {
      return { kind: "refused", refusals: [...refusals, unreadable(at)] };
    }
    for (let index = 0; index < length.value; index += 1) {
      at = pointerTo("/cautions", index);
      const item = readOwn(list, String(index));
      if (item.kind === "absent") {
        refusals.push(unreadable(at));
        break;
      }
      if (item.kind !== "data" || !isPlainRecord(item.value)) {
        refusals.push(unreadable(at));
        continue;
      }
      const caution = readCaution(item.value, at, refusals);
      if (caution !== undefined) cautions.push(caution);
    }
  } catch {
    // A revoked Proxy or a trap that throws: refused where it was being read.
    refusals.push(unreadable(at));
  }
  if (refusals.length > 0) return { kind: "refused", refusals: Object.freeze(refusals) };
  return { kind: "read", answer: Object.freeze({ cautions: Object.freeze(cautions) }) };
}
