/**
 * An open's cautions (docs/providers/CONTRACT.md, clauses M-93 and C-120): `checkOpenCautions` reads what an open
 * answered as `cautions` against the cautions its engine declares, by own data property, and `cautionText` writes a
 * named caution's declared sentence with its counts, the text Test Connection shows.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallRefusal,
  callRefusalSentence,
  cautionText,
  checkOpenCautions,
  type NamedCaution,
} from "@libredb/provider-sdk/calls";
import type { Caution } from "@libredb/provider-sdk/manifest";

const QUIET: Caution = Object.freeze({
  id: "quiet-plant",
  sentence: "The broker sent nothing for {seconds} seconds.",
  sentenceOne: "The broker sent nothing for {seconds} second.",
  values: Object.freeze([Object.freeze({ name: "seconds", kind: "count" as const })]),
});
const EMPTY: Caution = Object.freeze({ id: "empty-map", sentence: "No register map is declared." });
const DECLARED: readonly Caution[] = Object.freeze([QUIET, EMPTY]);

function refused(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "open-answer-unreadable", pointer }
    : { rule: "open-answer-unreadable", pointer, name };
}

/** The refusals of `answered` against `declared`, or none where the check named cautions. */
function refusalsOf(answered: unknown, declared: readonly Caution[] | undefined = DECLARED): readonly CallRefusal[] {
  const check = checkOpenCautions(declared, answered);
  return check.kind === "refused" ? check.refusals : [];
}

/** A getter that fails the test when it is called, so a check that reads it is caught. */
function trap(target: object, key: string): object {
  Object.defineProperty(target, key, {
    enumerable: true,
    get() {
      throw new Error(`the getter of ${key} was called`);
    },
  });
  return target;
}

describe("checkOpenCautions", () => {
  test("an open answer's cautions name declared cautions with their declared values, and anything else is refused by rule", () => {
    const marker = `x${randomUUID().replaceAll("-", "")}`;
    const values = { seconds: 3 };
    const named = checkOpenCautions(DECLARED, [{ id: "empty-map" }, { id: "quiet-plant", values }]);
    expect(named.kind).toBe("named");
    if (named.kind !== "named") return;
    expect(named.named.map((item) => item.caution)).toEqual([EMPTY, QUIET]);
    expect(named.named[0]?.caution).toBe(EMPTY);
    expect(named.named[1]?.caution).toBe(QUIET);
    expect(named.named[1]?.values).toEqual({ seconds: 3 });
    expect(named.named[1]?.values).not.toBe(values);
    expect(Object.isFrozen(named.named[1]?.values)).toBe(true);
    expect(Object.isFrozen(named.named)).toBe(true);
    expect(named.named[0]?.values).toEqual({});
    expect(checkOpenCautions(DECLARED, [])).toEqual({ kind: "named", named: [] });
    expect(refusalsOf([{ id: "quiet-plant", values: { seconds: 2 ** 31 - 1 } }])).toEqual([]);
    expect(refusalsOf([{ id: "quiet-plant", values: { seconds: 0 } }])).toEqual([]);
    expect(refusalsOf([{ id: "empty-map", values: undefined }])).toEqual([]);

    // The list.
    for (const answered of ["quiet-plant", { id: "quiet-plant" }, null, 3]) {
      expect(refusalsOf(answered)).toEqual([refused("/cautions")]);
    }
    expect(refusalsOf([{ id: "quiet-plant", values }, { id: "empty-map" }, { id: "empty-map" }])).toEqual([
      refused("/cautions"),
    ]);
    const long: unknown[] = [];
    long.length = 2 ** 32 - 1;
    trap(long, "0");
    expect(refusalsOf(long)).toEqual([refused("/cautions")]);
    expect(refusalsOf(trap([], "0"))).toEqual([refused("/cautions/0")]);
    // biome-ignore lint/suspicious/noSparseArray: a hole is the case.
    expect(refusalsOf([, { id: "empty-map" }])).toEqual([refused("/cautions/0")]);

    // An item.
    for (const item of ["quiet-plant", ["quiet-plant"], new (class Caution {})(), null]) {
      expect(refusalsOf([item])).toEqual([refused("/cautions/0")]);
    }
    expect(refusalsOf([{ id: "empty-map", [marker]: true }])).toEqual([refused(`/cautions/0/${marker}`, marker)]);
    expect(refusalsOf([{}])).toEqual([refused("/cautions/0/id")]);
    expect(refusalsOf([trap({}, "id")])).toEqual([refused("/cautions/0/id")]);
    expect(refusalsOf([{ id: 3 }])).toEqual([refused("/cautions/0/id")]);
    expect(refusalsOf([{ id: marker }])).toEqual([refused("/cautions/0/id")]);
    // An engine that declares no caution: any list but an empty one is longer than its declared cautions.
    expect(checkOpenCautions(undefined, [{ id: "quiet-plant" }])).toEqual({
      kind: "refused",
      refusals: [refused("/cautions")],
    });
    expect(checkOpenCautions(undefined, [])).toEqual({ kind: "named", named: [] });
    expect(refusalsOf([{ id: "empty-map" }, { id: "empty-map" }])).toEqual([refused("/cautions/1/id")]);

    // Its values.
    expect(refusalsOf([{ id: "empty-map", values: {} }])).toEqual([refused("/cautions/0/values")]);
    expect(refusalsOf([{ id: "quiet-plant" }])).toEqual([refused("/cautions/0/values")]);
    expect(refusalsOf([{ id: "quiet-plant", values: [3] }])).toEqual([refused("/cautions/0/values")]);
    expect(refusalsOf([trap({ id: "quiet-plant" }, "values")])).toEqual([refused("/cautions/0/values")]);
    expect(refusalsOf([{ id: "quiet-plant", values: { seconds: 1, [marker]: 2 } }])).toEqual([
      refused(`/cautions/0/values/${marker}`, marker),
    ]);
    expect(refusalsOf([{ id: "quiet-plant", values: {} }])).toEqual([refused("/cautions/0/values/seconds")]);
    expect(refusalsOf([{ id: "quiet-plant", values: trap({}, "seconds") }])).toEqual([
      refused("/cautions/0/values/seconds"),
    ]);
    for (const seconds of [-1, 1.5, 2 ** 31, Number.NaN, Number.POSITIVE_INFINITY, "3", BigInt(3), null]) {
      expect(refusalsOf([{ id: "quiet-plant", values: { seconds } }])).toEqual([refused("/cautions/0/values/seconds")]);
    }

    // No refusal carries a value the answer holds.
    const refusals = refusalsOf([{ id: marker }, { id: "quiet-plant", values: { seconds: `${marker}` } }]);
    expect(refusals).toHaveLength(2);
    for (const refusal of refusals) expect(callRefusalSentence(refusal)).not.toContain(marker);
    expect(JSON.stringify(refusals)).not.toContain(marker);
    expect(callRefusalSentence(refused("/cautions/0/id"))).toBe(
      'The open answer value at "/cautions/0/id" is missing, an accessor, or not a caution or a value the engine\'s declaration states there, so Test Connection shows that its checks did not finish.',
    );
    expect(callRefusalSentence(refused("/cautions/0/extra", "extra"))).toBe(
      'The open answer has the key "extra" at "/cautions/0/extra", which the engine\'s declaration does not state there, so Test Connection shows that its checks did not finish.',
    );
  });
});

describe("cautionText", () => {
  const named = (caution: Caution, values: Readonly<Record<string, number>> = {}): NamedCaution => ({
    caution,
    values,
  });

  test("a named caution is the declared sentence with its counts written in, and the one-count sentence for exactly one", () => {
    expect(cautionText(named(QUIET, { seconds: 0 }))).toBe("The broker sent nothing for 0 seconds.");
    expect(cautionText(named(QUIET, { seconds: 1 }))).toBe("The broker sent nothing for 1 second.");
    expect(cautionText(named(QUIET, { seconds: 2 }))).toBe("The broker sent nothing for 2 seconds.");
    expect(cautionText(named(QUIET, { seconds: 2 ** 31 - 1 }))).toBe("The broker sent nothing for 2147483647 seconds.");
    expect(cautionText(named(EMPTY))).toBe("No register map is declared.");
    const { sentenceOne: _one, ...noOne } = QUIET;
    expect(cautionText(named(noOne, { seconds: 1 }))).toBe("The broker sent nothing for 1 seconds.");
    const two: Caution = {
      id: "dropped",
      sentence: "{dropped} of {total} dropped; {dropped} again.",
      values: [
        { name: "dropped", kind: "count" },
        { name: "total", kind: "count" },
      ],
    };
    expect(cautionText(named(two, { dropped: 1, total: 12 }))).toBe("1 of 12 dropped; 1 again.");
  });
});
