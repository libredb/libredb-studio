/**
 * A provider package raises an error kind as data (docs/providers/CONTRACT.md, clause E-9): `providerError` returns an
 * `Error` whose record, frozen, sits under the registered symbol `Symbol.for("libredb.provider-error")`, so a package's
 * bundled copy of the SDK and Studio's own read one key. It refuses anything outside the record's vocabulary with a
 * `TypeError` naming the member, never the value or a key the caller chose; every bad value here is generated at run
 * time, so a refusal that echoed it would be caught.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CORE_ERROR_KINDS,
  PROVIDER_ERROR_KEY,
  PROVIDER_ERROR_KINDS,
  PROVIDER_NOT_SENT_KINDS,
  providerError,
} from "@libredb/provider-sdk/errors";
import * as root from "@libredb/provider-sdk";

/** The `TypeError` `run` throws, which must name `member` and hold none of `withheld`. */
function refusal(run: () => unknown, member: string, ...withheld: string[]): TypeError {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(TypeError);
  const message = (thrown as TypeError).message;
  expect(message).toContain(member);
  for (const value of withheld) expect(message).not.toContain(value);
  return thrown as TypeError;
}

describe("providerError", () => {
  test("providerError carries one provider kind as a frozen record under the registered symbol, and refuses anything else by member name", () => {
    expect<symbol>(PROVIDER_ERROR_KEY).toBe(Symbol.for("libredb.provider-error"));
    expect(root.providerError).toBe(providerError);

    // Every provider kind: an Error of the given message, its record `{ kind }` frozen under the key, which is
    // non-enumerable, non-writable and non-configurable.
    for (const kind of PROVIDER_ERROR_KINDS) {
      const message = randomUUID();
      const error = providerError(kind, { message });
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(message);
      const descriptor = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY);
      expect({ kind, enumerable: descriptor?.enumerable, writable: descriptor?.writable }).toEqual({
        kind,
        enumerable: false,
        writable: false,
      });
      expect(descriptor?.configurable).toBe(false);
      expect(descriptor?.value).toEqual({ kind });
      expect(Object.isFrozen(descriptor?.value)).toBe(true);
      expect(Object.keys(error)).toEqual([]);
    }

    // The codes and the not-sent claim are carried where the vocabulary allows them; an absent member is left out.
    const carried = providerError("transaction-lost", {
      message: "the session ended",
      outcome: "not-sent",
      engineCode: "ORA-03113",
      sqlState: "08006",
    });
    expect(Object.getOwnPropertyDescriptor(carried, PROVIDER_ERROR_KEY)?.value).toEqual({
      kind: "transaction-lost",
      outcome: "not-sent",
      engineCode: "ORA-03113",
      sqlState: "08006",
    });
    expect([...PROVIDER_NOT_SENT_KINDS]).toEqual(["transaction-lost", "refused-before-send"]);
    const refused = providerError("refused-before-send", { message: "not run", outcome: "not-sent" });
    expect(Object.getOwnPropertyDescriptor(refused, PROVIDER_ERROR_KEY)?.value).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
    });

    // The kind: a core kind, an unknown string and a value that is no string are refused as the kind.
    const unknownKind = randomUUID();
    for (const kind of [...CORE_ERROR_KINDS, unknownKind, 7, null]) {
      refusal(() => providerError(kind as never, { message: "m" }), "kind", unknownKind);
    }

    // The details: not a plain object, a message that is no string, an outcome other than not-sent, not-sent on a kind
    // that may not claim it, a malformed engine code or SQLSTATE, and a member the record does not define.
    const value = randomUUID();
    refusal(() => providerError("query", null as never), "details");
    refusal(() => providerError("query", [value] as never), "details", value);
    refusal(() => providerError("query", new (class Details {})() as never), "details");
    refusal(() => providerError("query", { message: 7 } as never), "message");
    refusal(() => providerError("query", { message: "m", outcome: "unknown" } as never), "outcome");
    refusal(() => providerError("query", { message: "m", outcome: value } as never), "outcome", value);
    refusal(() => providerError("query", { message: "m", outcome: "not-sent" }), "outcome");
    refusal(() => providerError("query", { message: "m", engineCode: `${value} ${value}` }), "engineCode", value);
    refusal(() => providerError("query", { message: "m", sqlState: value }), "sqlState", value);
    refusal(() => providerError("query", { message: "m", sqlState: 42_000 } as never), "sqlState");
    refusal(() => providerError("query", { message: "m", [value]: true } as never), "details", value);
    refusal(() => providerError("query", { message: "m", [Symbol(value)]: true } as never), "details", value);
  });
});
