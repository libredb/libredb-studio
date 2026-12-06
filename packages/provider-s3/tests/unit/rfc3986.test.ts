/**
 * The strict encoders a byte request target is built with, ported from core's tests of the same functions
 * (tests/unit/db/http/endpoint-rfc3986.test.ts at d839b9ab4), each refusal the package's own class.
 *
 * The encoders percent-encode every UTF-8 byte outside the unreserved set with upper-case hex, which is SigV4's
 * UriEncode alphabet. That keeps the outputs below inside the request-target grammar the SDK's byte transport checks,
 * but it is not a guarantee for every input: an empty first path segment gives "//x", and the grammar check is the
 * transport's own.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseConfigError } from "../../src/kinds";
import { rfc3986Encode, rfc3986Path } from "../../src/rfc3986";

const LONE_SURROGATE = "Invalid text: expected well-formed Unicode, so it cannot be percent-encoded";
/** The byte transport's target grammar (byte transport design 3.4), written out again so the test owns it. */
const PATH_GRAMMAR = /^\/(?!\/)(?:[A-Za-z0-9._~/-]|%[0-9A-F]{2})*$/;

function refusal(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the call to throw");
}

describe("rfc3986Encode", () => {
  test.each([
    ["unreserved characters", "AZaz09-._~", "AZaz09-._~"],
    ["a space", " ", "%20"],
    ["a plus", "+", "%2B"],
    ["an asterisk", "*", "%2A"],
    ["a tilde", "~", "~"],
    ["the four marks encodeURIComponent keeps", "!'()", "%21%27%28%29"],
    ["a two-byte character", "é", "%C3%A9"],
    ["a slash", "/", "%2F"],
    ["a percent sign", "%", "%25"],
    ["the measured mix", "a b+c*~!'()é/%", "a%20b%2Bc%2A~%21%27%28%29%C3%A9%2F%25"],
    ["a valid astral pair, U+1F600", "😀", "%F0%9F%98%80"],
  ])("%s", (_label, text, encoded) => {
    expect(rfc3986Encode(text)).toBe(encoded);
  });

  test.each([
    ["high", "key\uD800"],
    ["low", "key\uDC00"],
  ])("a lone %s surrogate is refused with the sentence", (_label, text) => {
    const error = refusal(() => rfc3986Encode(text));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as DatabaseConfigError).kind).toBe("config");
    expect(error.message).toBe(LONE_SURROGATE);
  });
});

describe("rfc3986Path", () => {
  test.each([
    ["dot segments kept as given", ["b", "sp", ".", "dot.txt"], "/b/sp/./dot.txt"],
    ["an empty segment kept", ["b", "", "k"], "/b//k"],
    ["a slash inside one segment escaped", ["b", "a/b"], "/b/a%2Fb"],
    ["a double-dot segment kept", ["b", "x", "..", "dotdot.txt"], "/b/x/../dotdot.txt"],
  ])("%s", (_label, segments, path) => {
    expect(rfc3986Path(segments)).toBe(path);
  });
});

describe("encoder outputs and the byte transport's target grammar", () => {
  test.each([
    rfc3986Path(["b", "sp", ".", "dot.txt"]),
    rfc3986Path(["b", "", "k"]),
    rfc3986Path(["b", "a/b"]),
    rfc3986Path(["b", "a b+c*~!'()é/%"]),
  ])("path %s is in the grammar", (path) => {
    expect(path).toMatch(PATH_GRAMMAR);
  });

  test("an empty first segment is encoded, and falls outside the grammar", () => {
    expect(rfc3986Path(["", "x"])).toBe("//x");
    expect(rfc3986Path(["", "x"])).not.toMatch(PATH_GRAMMAR);
  });
});
