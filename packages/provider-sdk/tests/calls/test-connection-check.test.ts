/**
 * A package's Test Connection check answers a list of cautions in its own words, and the host reads that answer into a
 * frozen copy of its own with `checkTestConnectionAnswer`: at most `CHECK_CAUTIONS_MAX` cautions, each a text of 1 to
 * `CHECK_CAUTION_TEXT_MAX` UTF-16 code units holding none of a declared caution sentence's excluded characters, and an
 * optional id in a declared caution id's form. Anything else is refused by pointer, never by value, and no getter of
 * the answer is called.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallRefusal,
  CHECK_CAUTION_TEXT_MAX,
  CHECK_CAUTIONS_MAX,
  callRefusalSentence,
  checkTestConnectionAnswer,
  TEST_CONNECTION_CHECK_BUDGET_MS,
} from "@libredb/provider-sdk/calls";

function refused(pointer: string, name?: string): CallRefusal {
  return name === undefined
    ? { rule: "test-connection-answer-unreadable", pointer }
    : { rule: "test-connection-answer-unreadable", pointer, name };
}

/** The refusals of `answer`, or none where the check read it. */
function refusalsOf(answer: unknown): readonly CallRefusal[] {
  const check = checkTestConnectionAnswer(answer);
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

/** A marker generated at run time, planted where a refusal must never carry it. */
const marker = (): string => `m${randomUUID().replaceAll("-", "")}`;

describe("checkTestConnectionAnswer", () => {
  test("a check's answer is read into Studio's own frozen copy", () => {
    const empty = checkTestConnectionAnswer({ cautions: [] });
    expect(empty).toEqual({ kind: "read", answer: { cautions: [] } });
    if (empty.kind !== "read") return;
    expect(Object.isFrozen(empty.answer)).toBe(true);
    expect(Object.isFrozen(empty.answer.cautions)).toBe(true);

    const first = { text: `a ${marker()}` };
    const second = { id: "x-y", text: `b ${marker()}` };
    const list = [first, second];
    const answer = { cautions: list };
    const check = checkTestConnectionAnswer(answer);
    expect(check).toEqual({ kind: "read", answer: { cautions: [{ text: first.text }, second] } });
    if (check.kind !== "read") return;
    // A copy: nothing the package keeps a reference to is read after the check.
    expect(check.answer).not.toBe(answer);
    expect(check.answer.cautions).not.toBe(list);
    expect(check.answer.cautions[0]).not.toBe(first);
    expect(check.answer.cautions[1]).not.toBe(second);
    expect(Object.isFrozen(check.answer.cautions)).toBe(true);
    expect(Object.isFrozen(check.answer.cautions[0])).toBe(true);
    expect(Object.hasOwn(check.answer.cautions[0] as object, "id")).toBe(false);
    list.push({ text: "later" });
    first.text = "changed";
    expect(check.answer.cautions).toHaveLength(2);
    expect(check.answer.cautions[0]?.text).not.toBe("changed");
    // An id may repeat, and an own data id of undefined reads as absent.
    expect(
      refusalsOf({
        cautions: [
          { id: "same", text: "a" },
          { id: "same", text: "b" },
        ],
      }),
    ).toEqual([]);
    const unset = checkTestConnectionAnswer({ cautions: [{ id: undefined, text: "a" }] });
    expect(unset).toEqual({ kind: "read", answer: { cautions: [{ text: "a" }] } });
    // A record with no prototype is a plain record too.
    const bare = Object.assign(Object.create(null) as object, { cautions: [] });
    expect(refusalsOf(bare)).toEqual([]);
    expect(TEST_CONNECTION_CHECK_BUDGET_MS).toBe(15_000);
  });

  test("an over-long caution, a control or format character and a caution list past its bound are each refused", () => {
    expect(CHECK_CAUTION_TEXT_MAX).toBe(4_096);
    expect(CHECK_CAUTIONS_MAX).toBe(16);
    // The text's length, in UTF-16 code units, from 1 to its bound.
    expect(refusalsOf({ cautions: [{ text: "x".repeat(CHECK_CAUTION_TEXT_MAX) }] })).toEqual([]);
    expect(refusalsOf({ cautions: [{ text: "x".repeat(CHECK_CAUTION_TEXT_MAX + 1) }] })).toEqual([
      refused("/cautions/0/text"),
    ]);
    expect(refusalsOf({ cautions: [{ text: "" }] })).toEqual([refused("/cautions/0/text")]);
    // Each end of each excluded range, written as an escape, never as the character.
    const excluded = [
      "\u0000",
      "\u001f",
      "\u007f",
      "\u009f",
      "\u061c",
      "\u200e",
      "\u200f",
      "\u2028",
      "\u202e",
      "\u2066",
      "\u2069",
    ];
    for (const character of excluded) {
      expect(refusalsOf({ cautions: [{ text: "ok" }, { text: `a${character}b` }] })).toEqual([
        refused("/cautions/1/text"),
      ]);
    }
    // Their neighbours are read.
    for (const character of [" ", "\u00a0", "\u2027"]) {
      expect(refusalsOf({ cautions: [{ text: `a${character}b` }] })).toEqual([]);
    }
    // The list's length, read before any item: 16 is read, 17 refused at the list, its first item never read.
    const full = Array.from({ length: CHECK_CAUTIONS_MAX }, (_, index) => ({ text: `caution ${index}` }));
    expect(refusalsOf({ cautions: full })).toEqual([]);
    const over = [trap({}, "text"), ...full];
    expect(refusalsOf({ cautions: over })).toEqual([refused("/cautions")]);
  });

  test("an answer outside the form is refused by pointer, never by value, and no getter is called", () => {
    const planted = marker();
    const sparse: unknown[] = [{ text: "a" }];
    sparse[2] = { text: "c" };
    const cases: readonly (readonly [unknown, readonly CallRefusal[]])[] = [
      [undefined, [refused("")]],
      [null, [refused("")]],
      [planted, [refused("")]],
      [[{ text: planted }], [refused("")]],
      [
        new (class Answer {
          cautions = [];
        })(),
        [refused("")],
      ],
      [{}, [refused("/cautions")]],
      [trap({}, "cautions"), [refused("/cautions")]],
      [{ cautions: planted }, [refused("/cautions")]],
      [{ cautions: { 0: { text: planted }, length: 1 } }, [refused("/cautions")]],
      [{ cautions: sparse }, [refused("/cautions/1")]],
      [{ cautions: [planted] }, [refused("/cautions/0")]],
      [{ cautions: [[planted]] }, [refused("/cautions/0")]],
      [{ cautions: [trap({}, "text")] }, [refused("/cautions/0/text")]],
      [{ cautions: [{ text: 7 }] }, [refused("/cautions/0/text")]],
      [{ cautions: [{}] }, [refused("/cautions/0/text")]],
      [{ cautions: [{ text: "a", [planted]: 1 }] }, [refused(`/cautions/0/${planted}`, planted)]],
      [{ cautions: [{ text: "a", id: 7 }] }, [refused("/cautions/0/id")]],
      [{ cautions: [{ text: "a", id: `Upper-${planted}` }] }, [refused("/cautions/0/id")]],
      [{ cautions: [{ text: "a", id: "a".repeat(33) }] }, [refused("/cautions/0/id")]],
      [{ cautions: [{ text: "a", id: "-a" }] }, [refused("/cautions/0/id")]],
      [{ cautions: [trap({ text: "a" }, "id")] }, [refused("/cautions/0/id")]],
      [{ cautions: [], [planted]: true }, [refused(`/${planted}`, planted)]],
    ];
    for (const [answer, expected] of cases) {
      const found = refusalsOf(answer);
      expect(found).toEqual(expected);
    }
    // A revoked Proxy, at the answer or at an item, is refused at the pointer being read, and the check never throws.
    const revoked = Proxy.revocable({ cautions: [] }, {});
    revoked.revoke();
    expect(refusalsOf(revoked.proxy)).toEqual([refused("")]);
    const item = Proxy.revocable({ text: "a" }, {});
    item.revoke();
    expect(refusalsOf({ cautions: [item.proxy] })).toEqual([refused("/cautions/0")]);
    // No refusal, and no sentence of one, carries a value of the answer.
    const text = `${planted}\u0000`;
    for (const answer of [{ cautions: [{ text }] }, { cautions: [{ text, id: planted }] }, { cautions: text }]) {
      for (const refusal of refusalsOf(answer)) {
        expect(JSON.stringify(refusal)).not.toContain(planted);
        expect(callRefusalSentence(refusal)).not.toContain(planted);
      }
    }
    expect(callRefusalSentence(refused("/cautions/0/text"))).toBe(
      'The Test Connection check answer value at "/cautions/0/text" is missing, an accessor, or not what the provider contract allows there, so Studio did not read it.',
    );
    expect(callRefusalSentence(refused("/cautions/0/extra", "extra"))).toBe(
      'The Test Connection check answer has the key "extra" at "/cautions/0/extra", which the provider contract does not define there, so Studio did not read it.',
    );
  });
});
