/**
 * The package's SigV4 functions held to the AWS Signature Version 4 test suite: the 23 vectors of the suite that carry
 * no session token, kept at tests/fixtures/aws-sigv4/sigv4-suite.json, whose `header` names the suite's provenance
 * (smithy-typescript's vendored copy, Apache-2.0), the core file it was derived from with that file's SHA-256, and the
 * one vector it leaves out. Each vector's canonical URI is its path's segments encoded by `rfc3986Path`, and its
 * canonical query its pairs encoded by `rfc3986Encode` and sorted by `canonicalQueryOf`, as the signer sorts the query
 * a request sends. The key pair in the file is AWS's published documentation example, not a credential.
 *
 * Beside the vectors, the helpers' own titles of core's SigV4 tests (tests/unit/db/auth/aws/sigv4.test.ts at
 * d839b9ab4), ported for the package's copy with generated keys.
 */
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import suite from "../fixtures/aws-sigv4/sigv4-suite.json" with { type: "json" };
import { rfc3986Encode, rfc3986Path } from "../../src/rfc3986";
import {
  amzDateOf,
  type CanonicalRequest,
  canonicalQueryOf,
  compareEncodedPairs,
  EMPTY_PAYLOAD_SHA256,
  signatureV4,
} from "../../src/sigv4";

interface SuiteVector {
  readonly name: string;
  readonly request: {
    readonly method: string;
    readonly path: string;
    readonly query: Readonly<Record<string, string | null | readonly (string | null)[]>>;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
  };
  readonly authorization: string;
}

const vectors = suite.vectors as unknown as readonly SuiteVector[];
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function canonicalOf(vector: SuiteVector): CanonicalRequest {
  // The pairs in the suite's order, each side encoded, as a request target's query is sent; canonicalQueryOf sorts them
  // as the signer does.
  const query = Object.entries(vector.request.query)
    .flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value]).map((one) => `${rfc3986Encode(name)}=${rfc3986Encode(one ?? "")}`),
    )
    .join("&");
  return {
    method: vector.request.method,
    canonicalUri: rfc3986Path(vector.request.path.slice(1).split("/")),
    canonicalQuery: canonicalQueryOf(query),
    headers: Object.fromEntries(
      Object.entries(vector.request.headers).map(([name, value]) => [name.toLowerCase(), String(value)]),
    ),
    payloadHash: sha256(vector.request.body ?? ""),
  };
}

describe("the AWS SigV4 suite", () => {
  test.each(vectors.map((vector) => [vector.name, vector] as const))(
    "every AWS suite vector without a session token signs to its published Authorization: %s",
    (_name, vector) => {
      const { header } = suite;
      expect(
        signatureV4(canonicalOf(vector), header, {
          region: header.region,
          service: header.service,
          amzDate: header.amzDate,
        }),
      ).toBe(vector.authorization);
    },
  );

  test("the vector file names its source's digest and the one vector it leaves out", () => {
    expect(vectors).toHaveLength(23);
    expect(
      vectors.filter((vector) =>
        Object.keys(vector.request.headers).some((name) => name.toLowerCase() === "x-amz-security-token"),
      ),
    ).toEqual([]);
    expect(suite.header.source).toEqual({
      path: "tests/fixtures/aws-sigv4/sigv4-suite.json",
      repository: "https://github.com/libredb/libredb-studio",
      commit: "d839b9ab4",
      sha256: "312e9d37bb98671bed85243c1ba200b96de9e4907a262828df10a8298489cace",
    });
    expect(suite.header.leftOut.map((vector) => vector.name)).toEqual(["post-sts-header-before"]);
    expect(vectors.map((vector) => vector.name)).not.toContain("post-sts-header-before");
    expect(suite.header.license).toBe("Apache-2.0");
    expect(suite.header.repository).toBe("https://github.com/smithy-lang/smithy-typescript");
  });
});

test("signs header names in code-unit order, where a locale order would put a~ before ab", () => {
  const authorization = signatureV4(
    {
      method: "GET",
      canonicalUri: "/",
      canonicalQuery: "",
      headers: { "a~": "2", host: "127.0.0.1:9000", ab: "1" },
      payloadHash: EMPTY_PAYLOAD_SHA256,
    },
    { accessKeyId: "reader", secretAccessKey: randomUUID() },
    { region: "us-east-1", service: "s3", amzDate: "20261009T131443Z" },
  );
  expect(["ab", "a~"].sort((a, b) => a.localeCompare(b))).toEqual(["a~", "ab"]);
  expect(authorization).toContain("SignedHeaders=ab;a~;host, Signature=");
});

test("the empty-payload hash is the SHA-256 of nothing", () => {
  expect(EMPTY_PAYLOAD_SHA256).toBe(sha256(""));
});

describe("helpers", () => {
  test("amzDateOf writes YYYYMMDDTHHMMSSZ in UTC", () => {
    expect(amzDateOf(new Date("2015-08-30T12:36:00.123Z"))).toBe("20150830T123600Z");
  });

  test("compareEncodedPairs orders by code unit, name first, and an equal pair is 0", () => {
    expect(compareEncodedPairs(["B", "1"], ["a", "0"])).toBe(-1);
    expect(compareEncodedPairs(["a", "1"], ["a", "0"])).toBe(1);
    expect(compareEncodedPairs(["a", "1"], ["a", "1"])).toBe(0);
  });

  test("canonicalQueryOf sorts pairs by encoded name then value and keeps the empty query", () => {
    expect(canonicalQueryOf("")).toBe("");
    expect(canonicalQueryOf("prefix=&max-keys=1&list-type=2&a=2&a=1")).toBe("a=1&a=2&list-type=2&max-keys=1&prefix=");
  });

  test("canonicalQueryOf orders by the encoded text, where the decoded text would put a letter before a non-ASCII character", () => {
    // U+00FC is %C3%BC once encoded, and "%" sorts before every letter; decoded, "ü" sorts after them.
    expect(canonicalQueryOf("a=b&a=%C3%BC")).toBe("a=%C3%BC&a=b");
    expect(canonicalQueryOf("b=1&%C3%BC=2")).toBe("%C3%BC=2&b=1");
  });

  test("canonicalQueryOf throws an Error naming a pair with no =", () => {
    expect(() => canonicalQueryOf("a=1&versions")).toThrow(
      'The request query holds a pair with no "=", so it cannot be signed',
    );
  });
});
