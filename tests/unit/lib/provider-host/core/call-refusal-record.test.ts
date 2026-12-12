/**
 * `callRefusalRecord` (src/lib/provider-host/core/call-refusal-record.ts): a call refusal is read by what the SDK's
 * class puts on its instance, own data only, so Studio's copy and a package's copy read alike, and a value that states
 * the class's name without its record is no call refusal.
 */
import { describe, expect, test } from "bun:test";
import { type CallRefusal, CallRefusalError } from "@libredb/provider-sdk/calls";
import { callRefusalRecord } from "@/lib/provider-host/core/call-refusal-record";

const BUDGET: CallRefusal = { rule: "row-over-page", pointer: "/rows/0", limit: 16 };
const FIELD: CallRefusal = { rule: "request-field-not-honoured", pointer: "/offset", name: "offset" };

/** An `Error` named as the SDK names its call refusal, with `refusals` as its own data. */
function named(refusals: unknown, name: unknown = "CallRefusalError"): Error {
  return Object.assign(new Error("refused"), { name, refusals });
}

describe("a call refusal read by its record", () => {
  test("Studio's own refusal reads as its refusals, fresh and frozen, with its cause where it has one", () => {
    const cause = new Error("the signal's reason");
    const read = callRefusalRecord(new CallRefusalError([BUDGET, FIELD], { cause }));
    expect(read).toEqual({ refusals: [BUDGET, FIELD], cause });
    expect(Object.isFrozen(read?.refusals)).toBe(true);
    expect(read?.refusals.every((refusal) => Object.isFrozen(refusal))).toBe(true);
    expect(callRefusalRecord(new CallRefusalError([BUDGET]))).toEqual({ refusals: [BUDGET] });
  });

  test("a cause stated as undefined is no cause: the record holds no cause key", () => {
    const read = callRefusalRecord(Object.assign(named([BUDGET]), { cause: undefined }));
    expect(read).toEqual({ refusals: [BUDGET] });
    expect(read !== undefined && "cause" in read).toBe(false);
  });

  test("a proxy is never read, so no trap of it runs, its prototype trap included", () => {
    const traps: string[] = [];
    const trapped = new Proxy(named([BUDGET]), {
      getPrototypeOf: () => {
        traps.push("getPrototypeOf");
        throw new Error("the proxy's prototype trap ran");
      },
    });
    expect(callRefusalRecord(trapped)).toBeUndefined();
    expect(traps).toEqual([]);
  });

  test("an error of another class that carries the same record reads the same, and no member of its own is kept", () => {
    const own = { ...FIELD };
    const read = callRefusalRecord(named([own]));
    expect(read).toEqual({ refusals: [FIELD] });
    expect(read?.refusals[0]).not.toBe(own);
    expect(callRefusalRecord(named([Object.assign(Object.create(null), BUDGET)]))).toEqual({ refusals: [BUDGET] });
    expect(callRefusalRecord(named([]))).toEqual({ refusals: [] });
  });

  test("a value without the record is no call refusal", () => {
    const getter = Object.defineProperty({ ...BUDGET }, "pointer", { get: () => "/rows/0", enumerable: true });
    const refusalsGetter = Object.defineProperty(new Error("refused"), "refusals", { get: () => [BUDGET] });
    refusalsGetter.name = "CallRefusalError";
    const limitGetter = Object.defineProperty({ ...FIELD }, "limit", { get: () => 16, enumerable: true });
    class Inherited extends Error {}
    Object.defineProperty(Inherited.prototype, "name", { value: "CallRefusalError" });
    const inheritedName = Object.assign(new Inherited("refused"), { refusals: [BUDGET] });
    const holed: unknown[] = new Array(2);
    holed[1] = FIELD;
    const unread: [string, unknown][] = [
      ["no error", { name: "CallRefusalError", refusals: [BUDGET] }],
      ["another name", named([BUDGET], "RefusalError")],
      ["an inherited name", Object.assign(new (class CallRefusalError extends Error {})(), { refusals: [BUDGET] })],
      ["a name on the prototype", inheritedName],
      ["a proxy", new Proxy(named([BUDGET]), {})],
      ["refusals that are no array", named({ 0: BUDGET, length: 1 })],
      ["refusals read by a getter", refusalsGetter],
      ["refusals behind a proxy", named(new Proxy([BUDGET], {}))],
      ["a hole", named(holed)],
      ["a refusal that is no object", named(["row-over-page"])],
      ["a refusal behind a proxy", named([new Proxy({ ...BUDGET }, {})])],
      ["a refusal of a class", named([Object.assign(new (class Refusal {})(), BUDGET)])],
      ["an unknown rule", named([{ ...BUDGET, rule: "row-too-wide" }])],
      ["a pointer that is no string", named([{ ...BUDGET, pointer: 0 }])],
      ["a name that is no string", named([{ ...FIELD, name: 1 }])],
      ["a limit that is no number", named([{ ...BUDGET, limit: "16" }])],
      ["a size that is no number", named([{ ...BUDGET, size: "16" }])],
      ["a member no refusal has", named([{ ...BUDGET, reason: "wide" }])],
      ["a symbol member", named([{ ...BUDGET, [Symbol("extra")]: true }])],
      ["a member read by a getter", named([getter])],
      ["an optional member read by a getter", named([limitGetter])],
    ];
    for (const [what, value] of unread) expect([what, callRefusalRecord(value)]).toEqual([what, undefined]);
  });
});
