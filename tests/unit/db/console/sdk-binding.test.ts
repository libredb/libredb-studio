/**
 * Core's console readers are the SDK's (`@libredb/provider-sdk/console`) with core's error class added: every refusal
 * the SDK's grammar raises through them reaches core as `ConsoleRefusal`, a `QueryError` with the same reason,
 * message, place and key, and the SDK's refusal as its `cause`; any other throw passes as it is.
 */
import { describe, expect, test } from "bun:test";
import * as sdk from "@libredb/provider-sdk/console";
import type { ConsoleDialectSpec } from "@/lib/db/console/dialect";
import { RequestRefusal } from "@/lib/db/console/dialect";
import { ConsoleRefusal, type ConsoleRefusalCode, consoleTokens, readConsoleBody } from "@/lib/db/console/parser";
import { QueryError } from "@/lib/db/errors";
import { GET_POST_STAND_IN, POST_STAND_IN } from "../../../helpers/console-stand-ins";

/** The GET and POST stand-in with bounds small enough to cross in one line. */
const SMALL: ConsoleDialectSpec = {
  ...GET_POST_STAND_IN,
  maxTextBytes: 4_096,
  maxDepth: 3,
  maxNodes: 8,
  maxNumericLeaves: 4,
  maxScalarLeaves: 4,
};
const QUERY = "POST collections/c/points/query\n";

/** One text per refusal reason the two readers raise, with the dialect it is read against. */
const CASES: readonly [ConsoleRefusalCode, ConsoleDialectSpec, string][] = [
  ["empty", SMALL, " \n\t"],
  ["too-large", SMALL, `GET collections\n${" ".repeat(5_000)}`],
  ["too-deep", SMALL, `${QUERY}{"a": [[[1]]]}`],
  ["too-many-nodes", SMALL, `${QUERY}{"a": {}, "b": {}, "c": {}, "d": {}, "e": {}, "f": {}, "g": {}, "h": {}}`],
  ["too-many-numbers", SMALL, `${QUERY}{"a": [1, 2, 3, 4, 5]}`],
  ["too-many-scalars", SMALL, `${QUERY}{"a": ["a", "b", "c", "d", "e"]}`],
  ["no-request", SMALL, "# only a comment"],
  ["second-request", SMALL, "GET collections\nGET collections"],
  ["comment-position", SMALL, "GET collections # note"],
  ["body-comment", POST_STAND_IN, "POST entities/search\n{} // note"],
  ["header-line", SMALL, `${QUERY}Accept: anything\n{}`],
  ["malformed-json", SMALL, `${QUERY}{"a" 1}`],
  ["unterminated-string", SMALL, `${QUERY}{"a": "x\n}`],
  ["ellipsis", SMALL, `${QUERY}{"a": ...}`],
  ["trailing-comma", SMALL, `${QUERY}{"a": 1,}`],
  ["duplicate-key", SMALL, `${QUERY}{"a": 1, "a": 2}`],
  ["prototype-key", SMALL, `${QUERY}{"__proto__": 1}`],
];

/** What `read` threw. */
function thrownBy(read: () => unknown): unknown {
  try {
    read();
  } catch (error) {
    return error;
  }
  throw new Error("the text was read, not refused");
}

/** A refusal's observable members. */
function shape(error: sdk.ConsoleRefusal | ConsoleRefusal) {
  return {
    name: error.name,
    reason: error.reason,
    message: error.message,
    line: error.line,
    column: error.column,
    key: error.key,
    phase: error.phase,
  };
}

describe("core's console readers bind the SDK's grammar", () => {
  test("core's console readers raise the SDK's refusal as core's ConsoleRefusal, a QueryError with the same reason, message, place and key, over one text per refusal reason", () => {
    for (const [reason, spec, text] of CASES) {
      const fromSdk = thrownBy(() => sdk.readConsoleBody(spec, sdk.consoleTokens(spec, text)));
      const fromCore = thrownBy(() => readConsoleBody(spec, consoleTokens(spec, text)));
      if (!(fromSdk instanceof sdk.ConsoleRefusal) || !(fromCore instanceof ConsoleRefusal)) {
        throw new Error(`${reason}: expected a refusal from both, found ${String(fromSdk)} and ${String(fromCore)}`);
      }
      expect({ reason, sdk: fromSdk.reason }).toEqual({ reason, sdk: reason });
      expect({ reason, core: shape(fromCore) }).toEqual({ reason, core: shape(fromSdk) });
      expect({
        reason,
        queryError: fromCore instanceof QueryError,
        requestRefusal: fromCore instanceof RequestRefusal,
        sdkClass: fromCore instanceof sdk.RequestRefusal,
        causeIsSdk: fromCore.cause instanceof sdk.ConsoleRefusal,
        causeMessage: (fromCore.cause as Error).message,
      }).toEqual({
        reason,
        queryError: true,
        requestRefusal: true,
        sdkClass: false,
        causeIsSdk: true,
        causeMessage: fromSdk.message,
      });
    }
    expect(new Set(CASES.map(([reason]) => reason)).size).toBe(CASES.length);
  });

  test("core's consoleTokens and readConsoleBody raise as core's class too", () => {
    const large = thrownBy(() => consoleTokens(SMALL, `GET collections\n${" ".repeat(5_000)}`));
    const tokens = consoleTokens(SMALL, `${QUERY}{"a": 1,}`);
    const body = thrownBy(() => readConsoleBody(SMALL, tokens));
    expect([large, body].map((error) => (error instanceof ConsoleRefusal ? error.reason : String(error)))).toEqual([
      "too-large",
      "trailing-comma",
    ]);
    expect(readConsoleBody(SMALL, consoleTokens(SMALL, "GET collections"))).toBeNull();
  });

  test("a throw that is not the grammar's refusal passes untranslated", () => {
    const thrown = thrownBy(() => consoleTokens(SMALL, undefined as unknown as string));
    expect([thrown instanceof TypeError, thrown instanceof QueryError]).toEqual([true, false]);
  });
});
