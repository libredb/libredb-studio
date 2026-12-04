/**
 * The AWS CLI's NextToken for ListObjectsV2: standard base64 with padding of the JSON object
 * {"ContinuationToken": <token>}, optionally with boto_truncate_amount. Studio writes the compact form and reads any
 * valid JSON, so a token resumes in either tool. The six vectors are the CLI's spelling: a service continuation
 * token, generated per run as MinIO shapes one, without and with boto_truncate_amount, built from the CLI's JSON
 * text at run time (`../helpers/cli-token.ts`); the plain word's and the null token's from their JSON text; then
 * three short tokens as the CLI's own encoder wrote them, holding a DEL character, non-ASCII text with a surrogate
 * pair, and a line feed with a control character.
 */
import { describe, expect, test } from "bun:test";
import { S3_CURSOR_TOKEN_MAX_CHARS } from "../../src/constants";
import { S3_MAX_TOKEN_CHARS } from "../../src/console/constants";
import { decodeS3StartingToken, encodeS3StartingToken } from "../../src/console/token";
import { cliToken, cliTokenOf, serviceToken } from "../helpers/cli-token";

/** The JSON a token holds, read back by base64 and JSON.parse as the CLI reads it. */
function jsonOf(token: string): unknown {
  const binary = atob(token);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
}

/** A service token as MinIO writes one, generated for this run. */
const SERVICE_TOKEN = serviceToken();

/**
 * Tokens the AWS CLI wrote, the service token each carries, and, where the token is generated, the fixed label a case
 * name prints in its place, so the runner's case names are the same on every run.
 */
const CLI_VECTORS: readonly (readonly [string, string, number | undefined, string | undefined])[] = [
  [cliToken(SERVICE_TOKEN), SERVICE_TOKEN, undefined, "token over a generated service token"],
  [cliToken(SERVICE_TOKEN, 2), SERVICE_TOKEN, 2, "token over a generated service token with a truncate amount of 2"],
  [cliTokenOf('{"ContinuationToken": "abc"}'), "abc", undefined, undefined],
  ["eyJDb250aW51YXRpb25Ub2tlbiI6ICJhXHUwMDdmYiJ9", "a\u007fb", undefined, undefined],
  ["eyJDb250aW51YXRpb25Ub2tlbiI6ICJcdTAwZTlcdWQ4M2RcdWRlMDAifQ==", "\u00e9\ud83d\ude00", undefined, undefined],
  ["eyJDb250aW51YXRpb25Ub2tlbiI6ICJ4XG55XHUwMDAxLyJ9", "x\ny\u0001/", undefined, undefined],
];

describe("encodeS3StartingToken", () => {
  test("writes the compact JSON object in standard base64 with padding", () => {
    expect(encodeS3StartingToken("abc")).toBe("eyJDb250aW51YXRpb25Ub2tlbiI6ImFiYyJ9");
  });

  test.each(CLI_VECTORS.map(([, token, , label]) => [label ?? token, token]))(
    "a token Studio writes for %j decodes to {ContinuationToken}",
    (_shown, token) => {
      const written = encodeS3StartingToken(token);
      expect(jsonOf(written)).toEqual({ ContinuationToken: token });
      expect(decodeS3StartingToken(written)).toEqual({ continuationToken: token });
    },
  );
});

describe("decodeS3StartingToken", () => {
  test.each(CLI_VECTORS.map(([text, token, amount, label]) => [label ?? text, text, token, amount] as const))(
    "the CLI's %s resumes in Studio",
    (_shown, text, token, amount) => {
      expect(decodeS3StartingToken(text)).toEqual(
        amount === undefined ? { continuationToken: token } : { continuationToken: token, truncateAmount: amount },
      );
    },
  );

  test("the CLI's token for --max-items inside the first page has a null token and a truncate amount", () => {
    // The JSON text as the AWS CLI writes it.
    expect(decodeS3StartingToken(cliTokenOf('{"ContinuationToken": null, "boto_truncate_amount": 2}'))).toEqual({
      truncateAmount: 2,
    });
  });

  test("a truncate amount from 0 to 1,000 is read", () => {
    expect(decodeS3StartingToken(btoa('{"ContinuationToken":"a","boto_truncate_amount":0}'))).toEqual({
      continuationToken: "a",
      truncateAmount: 0,
    });
    expect(decodeS3StartingToken(btoa('{"ContinuationToken":"a","boto_truncate_amount":1000}'))).toEqual({
      continuationToken: "a",
      truncateAmount: 1000,
    });
  });

  test.each([
    ["the empty text", ""],
    ["32,801 characters", "A".repeat(32_801)],
    ["text that is not base64", "not a token!"],
    ["the AWS CLI's legacy ___ form", "abc___2"],
    ["unpadded base64", "eyJDb250aW51YXRpb25Ub2tlbiI6ImFiYyJ"],
    ["bytes that are not UTF-8", btoa("\xff")],
    ["text that is not JSON", btoa('{"ContinuationToken":"a"')],
    ["JSON that is not an object", btoa('["a"]')],
    ["JSON null", btoa("null")],
    ["a JSON string", btoa('"a"')],
    ["boto_encoded_keys", btoa('{"ContinuationToken":"a","boto_encoded_keys":[["Marker"]]}')],
    [
      "a list-object-versions token (the CLI's KeyMarker vector)",
      "eyJLZXlNYXJrZXIiOiAiYS50eHQiLCAiVmVyc2lvbklkTWFya2VyIjogIm51bGwifQ==",
    ],
    ["an extra key", btoa('{"ContinuationToken":"a","Other":1}')],
    ["a __proto__ key", btoa('{"ContinuationToken":"a","__proto__":1}')],
    ["no ContinuationToken", btoa('{"boto_truncate_amount":1}')],
    ["an empty ContinuationToken", btoa('{"ContinuationToken":""}')],
    ["a ContinuationToken that is not a string", btoa('{"ContinuationToken":1}')],
    ["a null ContinuationToken with no truncate amount", btoa('{"ContinuationToken":null}')],
    [
      "a null ContinuationToken with a null truncate amount",
      btoa('{"ContinuationToken":null,"boto_truncate_amount":null}'),
    ],
    ["a null truncate amount", btoa('{"ContinuationToken":"a","boto_truncate_amount":null}')],
    ["a ContinuationToken holding a lone surrogate", "eyJDb250aW51YXRpb25Ub2tlbiI6Ilx1ZDgwMCJ9"],
    ["a negative truncate amount", btoa('{"ContinuationToken":"a","boto_truncate_amount":-1}')],
    ["a fractional truncate amount", btoa('{"ContinuationToken":"a","boto_truncate_amount":1.5}')],
    ["a truncate amount over 1,000", btoa('{"ContinuationToken":"a","boto_truncate_amount":1001}')],
    ["a truncate amount written as a string", btoa('{"ContinuationToken":"a","boto_truncate_amount":"2"}')],
  ])("refuses %s", (_name, text) => {
    expect(decodeS3StartingToken(text)).toBeUndefined();
  });

  test("a token wrapping the longest service token the client reads stays inside the bound", () => {
    const written = encodeS3StartingToken("t".repeat(4_096));
    expect(written.length).toBeLessThanOrEqual(S3_MAX_TOKEN_CHARS);
    expect(decodeS3StartingToken(written)).toEqual({ continuationToken: "t".repeat(4_096) });
  });

  test("a service token longer than the client reads is refused, though its written form fits the bound", () => {
    const written = encodeS3StartingToken("t".repeat(S3_CURSOR_TOKEN_MAX_CHARS + 1));
    expect(written.length).toBeLessThanOrEqual(S3_MAX_TOKEN_CHARS);
    expect(decodeS3StartingToken(written)).toBeUndefined();
    expect(decodeS3StartingToken(encodeS3StartingToken("t".repeat(20_000)))).toBeUndefined();
  });

  test.each([
    ["a control character JSON escapes in six characters", "\u0001"],
    ["a quote JSON escapes", '"'],
    ["a character UTF-8 widens to two bytes", "\u00e9"],
    ["a character UTF-8 widens to three bytes", "\u4e00"],
    ["a surrogate pair UTF-8 writes in four bytes", "\u{1f600}"],
  ])("a service token at the client's bound made of %s round-trips", (_name, unit) => {
    const token = unit.repeat(Math.floor(S3_CURSOR_TOKEN_MAX_CHARS / unit.length));
    const written = encodeS3StartingToken(token);
    expect(written.length).toBeLessThanOrEqual(S3_MAX_TOKEN_CHARS);
    expect(decodeS3StartingToken(written)).toEqual({ continuationToken: token });
  });

  test("the widest token at the client's bound fills the bound exactly, and one character more is refused", () => {
    expect(encodeS3StartingToken("\u0001".repeat(S3_CURSOR_TOKEN_MAX_CHARS))).toHaveLength(S3_MAX_TOKEN_CHARS);
    expect(
      decodeS3StartingToken(encodeS3StartingToken("\u0001".repeat(S3_CURSOR_TOKEN_MAX_CHARS + 1))),
    ).toBeUndefined();
  });
});
