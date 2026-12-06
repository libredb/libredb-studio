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
  FIX_STATEMENT_MAX_CHARS,
  isFixStatement,
  PROVIDER_ERROR_KEY,
  PROVIDER_ERROR_KINDS,
  PROVIDER_NOT_SENT_KINDS,
  PROVIDER_PROFILE_DENY_CODES,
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

  test("providerError carries a stated deny code on an execution-profile error as its record's reasonCode, and refuses a code outside PROVIDER_PROFILE_DENY_CODES or on another kind by member name", () => {
    // The provider-facing subset of Studio's deny codes, in the order Studio's type states them, frozen and reachable
    // from the package root.
    expect([...PROVIDER_PROFILE_DENY_CODES]).toEqual([
      "PROFILE_UNSUPPORTED_TARGET",
      "PROFILE_PRIVILEGES_TOO_BROAD",
      "PROFILE_PRIVILEGES_TOO_NARROW",
      "PROFILE_SERVER_UNENFORCED",
    ]);
    expect(Object.isFrozen(PROVIDER_PROFILE_DENY_CODES)).toBe(true);
    expect(root.PROVIDER_PROFILE_DENY_CODES).toBe(PROVIDER_PROFILE_DENY_CODES);

    // Each code rides in the frozen record as `reasonCode`, under the same non-enumerable, non-writable key.
    for (const reasonCode of PROVIDER_PROFILE_DENY_CODES) {
      const message = randomUUID();
      const error = providerError("execution-profile", { message, reasonCode });
      expect(error.message).toBe(message);
      const descriptor = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY);
      expect({ enumerable: descriptor?.enumerable, writable: descriptor?.writable }).toEqual({
        enumerable: false,
        writable: false,
      });
      expect(descriptor?.configurable).toBe(false);
      expect(descriptor?.value).toEqual({ kind: "execution-profile", reasonCode });
      expect(Object.isFrozen(descriptor?.value)).toBe(true);
    }
    // No code stated: the record is the kind alone, as before.
    const unstated = providerError("execution-profile", { message: randomUUID() });
    expect(Object.getOwnPropertyDescriptor(unstated, PROVIDER_ERROR_KEY)?.value).toEqual({ kind: "execution-profile" });

    // A code outside the set: a generated string, the codes only Studio's own code writes, and a value that is no
    // string, each refused as the member and never echoed.
    const unknownCode = randomUUID();
    for (const reasonCode of [unknownCode, "PROFILE_UNSUPPORTED_BY_PROVIDER", "PROFILE_ENGINE_NOT_REVIEWED", 7]) {
      refusal(
        () => providerError("execution-profile", { message: "m", reasonCode } as never),
        "reasonCode",
        unknownCode,
        "PROFILE_UNSUPPORTED_BY_PROVIDER",
        "PROFILE_ENGINE_NOT_REVIEWED",
      );
    }
    // A code of the set on any other kind.
    for (const kind of PROVIDER_ERROR_KINDS.filter((each) => each !== "execution-profile")) {
      refusal(
        () => providerError(kind, { message: "m", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" }),
        "reasonCode",
        "PROFILE_PRIVILEGES_TOO_BROAD",
      );
    }
  });

  test("a fix statement is stated only on an authentication refusal", () => {
    // A statement the person copies and runs to fix the refusal, its lines kept: it rides in the frozen record.
    const fixStatement = `ALTER USER <name> ADD KEY PAIR k\n  PUBLIC_KEY = '${randomUUID()}'`;
    const error = providerError("authentication", { message: randomUUID(), fixStatement });
    expect(Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value).toEqual({
      kind: "authentication",
      fixStatement,
    });
    expect(root.isFixStatement).toBe(isFixStatement);
    expect(FIX_STATEMENT_MAX_CHARS).toBe(4096);
    expect(isFixStatement("x".repeat(FIX_STATEMENT_MAX_CHARS))).toBe(true);
    const longest = providerError("authentication", {
      message: "m",
      fixStatement: "x".repeat(FIX_STATEMENT_MAX_CHARS),
    });
    expect(Object.getOwnPropertyDescriptor(longest, PROVIDER_ERROR_KEY)?.value).toMatchObject({
      kind: "authentication",
    });

    // On any other kind it is refused as the member, never echoed.
    for (const kind of PROVIDER_ERROR_KINDS.filter((each) => each !== "authentication")) {
      refusal(() => providerError(kind, { message: "m", fixStatement }), "fixStatement", fixStatement);
    }
    // Empty, over the bound, no string, or holding a control character other than a line feed, a format character
    // (a bidirectional override among them) or a line or paragraph separator, each written as an escape here.
    const value = randomUUID();
    for (const bad of [
      "",
      `${value}${"x".repeat(FIX_STATEMENT_MAX_CHARS)}`,
      `${value}\r\n`,
      `${value}\t`,
      `${value}\u0000`,
      `${value}\u001b[2J`,
      `${value}\u007f`,
      `${value}\u0085`,
      `${value}\u202e`,
      `${value}\u200b`,
      `${value}\u2028`,
      `${value}\u2029`,
    ]) {
      expect([JSON.stringify(bad.slice(-6)), isFixStatement(bad)]).toEqual([JSON.stringify(bad.slice(-6)), false]);
      refusal(() => providerError("authentication", { message: "m", fixStatement: bad }), "fixStatement", value);
    }
    refusal(() => providerError("authentication", { message: "m", fixStatement: 7 } as never), "fixStatement");
  });
});
