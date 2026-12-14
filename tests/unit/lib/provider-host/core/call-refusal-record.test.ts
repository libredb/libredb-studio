/**
 * `callRefusalRecord` (src/lib/provider-host/core/call-refusal-record.ts): a call refusal is read by the record the
 * SDK's class carries under `CALL_REFUSAL_KEY`, through the SDK's own reader, so Studio's copy and a package's copy
 * read alike, whatever the value's name; a value without that record is no call refusal, and a malformed record is
 * refused with the SDK's `TypeError` naming the member.
 */
import { describe, expect, test } from "bun:test";
import { CALL_REFUSAL_KEY, type CallRefusal, CallRefusalError } from "@libredb/provider-sdk/calls";
import { callRefusalRecord } from "@/lib/provider-host/core/call-refusal-record";

const BUDGET: CallRefusal = { rule: "row-over-page", pointer: "/rows/0", limit: 16 };
const FIELD: CallRefusal = { rule: "request-field-not-honoured", pointer: "/offset", name: "offset" };

/** An `Error` named `name` that carries `record` under the SDK's key, as the SDK's class carries it. */
function branded(record: unknown, name = "CallRefusalError"): Error {
  const error = Object.assign(new Error("refused"), { name });
  return Object.defineProperty(error, CALL_REFUSAL_KEY, { value: record });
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
    const read = callRefusalRecord(Object.assign(branded({ refusals: [BUDGET] }), { cause: undefined }));
    expect(read).toEqual({ refusals: [BUDGET] });
    expect(read !== undefined && "cause" in read).toBe(false);
  });

  test("a cause behind a getter is never read: the record holds no cause key", () => {
    let reads = 0;
    const error = Object.defineProperty(branded({ refusals: [BUDGET] }), "cause", {
      get: () => {
        reads += 1;
        return new Error("a getter's cause");
      },
    });
    const read = callRefusalRecord(error);
    expect(read).toEqual({ refusals: [BUDGET] });
    expect(read !== undefined && "cause" in read).toBe(false);
    expect(reads).toBe(0);
  });

  test("a proxy is never read, so no trap of it runs, its prototype trap included", () => {
    const traps: string[] = [];
    const trapped = new Proxy(branded({ refusals: [BUDGET] }), {
      getPrototypeOf: () => {
        traps.push("getPrototypeOf");
        throw new Error("the proxy's prototype trap ran");
      },
      getOwnPropertyDescriptor: () => {
        traps.push("getOwnPropertyDescriptor");
        throw new Error("the proxy's descriptor trap ran");
      },
    });
    expect(callRefusalRecord(trapped)).toBeUndefined();
    expect(traps).toEqual([]);
  });

  test("a value that carries the record is read whatever its name or class, and no member of its own is kept", () => {
    const own = { ...FIELD };
    const read = callRefusalRecord(branded({ refusals: [own] }, "RefusalError"));
    expect(read).toEqual({ refusals: [FIELD] });
    expect(read?.refusals[0]).not.toBe(own);
    const plain = Object.defineProperty({}, CALL_REFUSAL_KEY, { value: { refusals: [BUDGET] } });
    expect(callRefusalRecord(plain)).toEqual({ refusals: [BUDGET] });
    expect(callRefusalRecord(branded({ refusals: [] }))).toEqual({ refusals: [] });
  });

  test("a value without the record is no call refusal, even one named and shaped as the SDK's class", () => {
    const named = Object.assign(new Error("refused"), { name: "CallRefusalError", refusals: [BUDGET] });
    const otherSymbol = Object.defineProperty(new Error("refused"), Symbol("libredb.call-refusal"), {
      value: { refusals: [BUDGET] },
    });
    const unread: [string, unknown][] = [
      ["the name and refusals without the record", named],
      ["a record under another symbol", otherSymbol],
      ["no object", "CallRefusalError"],
      ["null", null],
    ];
    for (const [what, value] of unread) expect([what, callRefusalRecord(value)]).toEqual([what, undefined]);
  });

  test("a malformed record is refused with the SDK's TypeError naming the member", () => {
    const refused: [unknown, string][] = [
      [branded([BUDGET]), "The call refusal record is not a plain object."],
      [branded({ refusals: [BUDGET], reason: "wide" }), "The call refusal record holds a member other than refusals."],
      [branded({ refusals: { 0: BUDGET, length: 1 } }), "The call refusal record's refusals is not an array."],
      [
        branded({ refusals: [{ ...BUDGET, rule: "row-too-wide" }] }),
        "The call refusal record's refusals[0].rule is not one of CALL_REFUSAL_RULES.",
      ],
    ];
    for (const [value, message] of refused) {
      expect(() => callRefusalRecord(value)).toThrow(TypeError);
      expect(() => callRefusalRecord(value)).toThrow(message);
    }
  });
});
