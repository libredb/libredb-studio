/**
 * Core's console readers are the SDK's (`@libredb/provider-sdk/console`) with core's error class added: every refusal
 * the SDK's grammar raises reaches a legacy provider as core's `ConsoleRefusal`, a `QueryError` with the same reason,
 * message, place and key, and the SDK's refusal as its `cause`; any other throw passes as it is.
 */
import { describe, expect, test } from "bun:test";
import * as sdk from "@libredb/provider-sdk/console";
import type { ConsoleDialectSpec, RouteSpec } from "@/lib/db/console/dialect";
import { RequestRefusal } from "@/lib/db/console/dialect";
import {
  ConsoleRefusal,
  type ConsoleRefusalCode,
  consoleTokens,
  parseConsole,
  readConsoleBody,
} from "@/lib/db/console/parser";
import { QueryError } from "@/lib/db/errors";
import {
  GET_POST_STAND_IN,
  GET_POST_STAND_IN_ROUTES,
  POST_STAND_IN,
  POST_STAND_IN_ROUTES,
} from "../../../helpers/console-stand-ins";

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

/** One text per refusal reason, with the dialect and table it is read against. */
const CASES: readonly [ConsoleRefusalCode, ConsoleDialectSpec, readonly RouteSpec[], string][] = [
  ["empty", SMALL, GET_POST_STAND_IN_ROUTES, " \n\t"],
  ["too-large", SMALL, GET_POST_STAND_IN_ROUTES, `GET collections\n${" ".repeat(5_000)}`],
  ["too-deep", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": [[[1]]]}`],
  [
    "too-many-nodes",
    SMALL,
    GET_POST_STAND_IN_ROUTES,
    `${QUERY}{"a": {}, "b": {}, "c": {}, "d": {}, "e": {}, "f": {}, "g": {}, "h": {}}`,
  ],
  ["too-many-numbers", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": [1, 2, 3, 4, 5]}`],
  ["too-many-scalars", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": ["a", "b", "c", "d", "e"]}`],
  ["no-request", SMALL, GET_POST_STAND_IN_ROUTES, "# only a comment"],
  ["second-request", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections\nGET collections"],
  ["comment-position", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections # note"],
  ["body-comment", POST_STAND_IN, POST_STAND_IN_ROUTES, "POST entities/search\n{} // note"],
  ["unknown-method", SMALL, GET_POST_STAND_IN_ROUTES, "DELETE collections"],
  ["unknown-route", SMALL, GET_POST_STAND_IN_ROUTES, "POST collections"],
  ["absolute-url", SMALL, GET_POST_STAND_IN_ROUTES, "GET //elsewhere.example/collections"],
  ["header-line", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}Accept: anything\n{}`],
  ["fragment", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections#top"],
  ["query-key", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections?x=1"],
  ["query-value", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections/c/points/1?timeout=0"],
  ["path-template", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections/{collection_name}"],
  ["path-param", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections/c/points/abc"],
  ["body-not-allowed", SMALL, GET_POST_STAND_IN_ROUTES, "GET collections\n{}"],
  ["body-required", SMALL, GET_POST_STAND_IN_ROUTES, "POST collections/c/points/query"],
  ["malformed-json", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a" 1}`],
  ["unterminated-string", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": "x\n}`],
  ["ellipsis", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": ...}`],
  ["trailing-comma", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": 1,}`],
  ["duplicate-key", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"a": 1, "a": 2}`],
  ["prototype-key", SMALL, GET_POST_STAND_IN_ROUTES, `${QUERY}{"__proto__": 1}`],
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
    for (const [reason, spec, routes, text] of CASES) {
      const fromSdk = thrownBy(() => sdk.parseConsole(spec, routes, text));
      const fromCore = thrownBy(() => parseConsole(spec, routes, text));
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
    const hostile = [{ method: "GET", template: undefined }] as unknown as readonly RouteSpec[];
    const thrown = thrownBy(() => parseConsole(SMALL, hostile, "GET collections"));
    expect([thrown instanceof TypeError, thrown instanceof QueryError]).toEqual([true, false]);
  });
});
