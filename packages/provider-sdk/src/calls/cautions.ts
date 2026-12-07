/**
 * An open's cautions (docs/providers/CONTRACT.md, clauses M-93 and C-120).
 *
 * An engine declares its Test Connection cautions in its manifest, each a sentence in the package's own words with a
 * slot `{name}` for each count it carries (`cautions` of its declaration); its `open` names the ones that apply, with
 * their counts (`OpenAnswer.cautions`). `checkOpenCautions` reads what an open answered there against the engine's
 * declared cautions, every member by its own data descriptor, so no getter is called, and answers each named caution
 * with the declaration itself and a frozen copy of its counts, or the refusals, each `open-answer-unreadable` pointed
 * into the open answer and never carrying a value of it. Never throws. `cautionText` writes a named caution's sentence
 * with its counts, the text Test Connection shows, so a package's own test reads what Studio shows.
 *
 * Browser-safe: it imports types, the leaf table of absent readings and the defensive readers only.
 */
import { absentReading } from "../manifest/absent-readings";
import type { Caution } from "../manifest/manifest-types.generated";
import { isPlainRecord, pointerTo, readOwn } from "./records";
import type { CallRefusal } from "./refusals";

/** One caution an open named: the engine's declaration of it, by reference, and the counts the open answered. */
export interface NamedCaution {
  readonly caution: Caution;
  /** The open's value of each value the caution declares, by its name; empty for a caution that declares none. */
  readonly values: Readonly<Record<string, number>>;
}

/** What `checkOpenCautions` answers: the named cautions in the answer's order, or the refusals. */
export type OpenCautionsCheck =
  | { readonly kind: "named"; readonly named: readonly NamedCaution[] }
  | { readonly kind: "refused"; readonly refusals: readonly CallRefusal[] };

/** The greatest count a caution's value holds, 2^31 - 1. */
const COUNT_MAX = 2_147_483_647;

/** Whether `value` is a count a caution carries: an integer from 0 to `COUNT_MAX`. */
function isCautionCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= COUNT_MAX;
}

/** A refusal of the open answer at `pointer`, or of the key `name` there, which the declaration does not state. */
function unreadable(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "open-answer-unreadable", pointer }
    : { rule: "open-answer-unreadable", pointer, name };
}

/**
 * The counts `answered` holds for `caution`, at `pointer`, the item's `values`: absent, or present with the value
 * `undefined`, where the caution declares no value, and otherwise a plain record whose own keys are exactly the
 * declared names, each an own data count (`isCautionCount`). A key the caution does not declare is refused by name,
 * then each declared name the record does not hold as a count at its pointer.
 */
function countsOf(
  caution: Caution,
  item: object,
  pointer: string,
  refusals: CallRefusal[],
): Readonly<Record<string, number>> | undefined {
  const declared = caution.values ?? absentReading("engines[].cautions[].values");
  const read = readOwn(item, "values");
  const absent = read.kind === "absent" || (read.kind === "data" && read.value === undefined);
  if (declared.length === 0) {
    if (absent) return Object.freeze({});
    refusals.push(unreadable(pointer));
    return undefined;
  }
  if (read.kind !== "data" || !isPlainRecord(read.value)) {
    refusals.push(unreadable(pointer));
    return undefined;
  }
  const record = read.value;
  const names = declared.map((value) => value.name);
  const before = refusals.length;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!names.includes(key)) refusals.push(unreadable(pointerTo(pointer, key), key));
  }
  const counts: Record<string, number> = {};
  for (const name of names) {
    const value = readOwn(record, name);
    if (value.kind === "data" && isCautionCount(value.value)) counts[name] = value.value;
    else refusals.push(unreadable(pointerTo(pointer, name)));
  }
  return refusals.length === before ? Object.freeze(counts) : undefined;
}

/**
 * `answered`, an open answer's `cautions`, read against `declared`, the cautions its engine declares (none where
 * undefined): an own data array, refused at `/cautions` otherwise, whose length is read once and refused there where it
 * is no count or longer than `declared`, before any item is read; then each index in order, a hole or an accessor
 * refused at it, each item a plain record of `id` and, where its caution declares values, `values`: a key other than
 * those two refused by name; an `id` that is missing, an accessor, no text, no declared caution's or one an earlier item
 * named, refused at `/cautions/<i>/id`; and its counts read by `countsOf`. Never throws.
 */
export function checkOpenCautions(declared: readonly Caution[] | undefined, answered: unknown): OpenCautionsCheck {
  const list = "/cautions";
  const cautions = declared ?? [];
  const refusals: CallRefusal[] = [];
  const named: NamedCaution[] = [];
  try {
    if (!Array.isArray(answered)) return { kind: "refused", refusals: [unreadable(list)] };
    const length = readOwn(answered, "length");
    if (length.kind !== "data" || typeof length.value !== "number" || length.value > cautions.length) {
      return { kind: "refused", refusals: [unreadable(list)] };
    }
    const seen = new Set<string>();
    for (let index = 0; index < length.value; index += 1) {
      const at = pointerTo(list, index);
      const read = readOwn(answered, String(index));
      if (read.kind !== "data" || !isPlainRecord(read.value)) {
        refusals.push(unreadable(at));
        continue;
      }
      const item = read.value;
      for (const key of Object.getOwnPropertyNames(item)) {
        if (key !== "id" && key !== "values") refusals.push(unreadable(pointerTo(at, key), key));
      }
      const id = readOwn(item, "id");
      const caution =
        id.kind === "data" && typeof id.value === "string" && !seen.has(id.value)
          ? cautions.find((candidate) => candidate.id === id.value)
          : undefined;
      if (caution === undefined) {
        refusals.push(unreadable(`${at}/id`));
        continue;
      }
      seen.add(caution.id);
      const values = countsOf(caution, item, `${at}/values`, refusals);
      if (values !== undefined) named.push(Object.freeze({ caution, values }));
    }
  } catch {
    // A revoked Proxy or a trap that throws: the list is unreadable as a whole.
    return { kind: "refused", refusals: [unreadable(list)] };
  }
  return refusals.length > 0
    ? { kind: "refused", refusals: Object.freeze(refusals) }
    : { kind: "named", named: Object.freeze(named) };
}

/**
 * The text of `named`, as Test Connection shows it: its caution's `sentenceOne` where the caution declares exactly one
 * value, a count, and that count is 1, and its `sentence` otherwise, each slot `{name}` written as its count in decimal
 * digits with no grouping.
 *
 * @throws {TypeError} For a slot whose value `named` does not hold: the validator admits no slot its caution does not
 * declare and `checkOpenCautions` answers every declared value, so only a caller that built `named` itself reaches it.
 */
export function cautionText(named: NamedCaution): string {
  const { caution, values } = named;
  const declared = caution.values ?? absentReading("engines[].cautions[].values");
  const one = declared.length === 1 && declared[0]?.kind === "count" && values[declared[0].name] === 1;
  const sentence = one && caution.sentenceOne !== undefined ? caution.sentenceOne : caution.sentence;
  return sentence.replace(/\{([a-z][a-z0-9]*)\}/g, (_slot, name: string) => {
    if (!Object.hasOwn(values, name)) {
      throw new TypeError(`The named caution holds no value for its slot ${JSON.stringify(name)}.`);
    }
    return String(values[name]);
  });
}
