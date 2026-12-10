/**
 * What an agent's S3 read sends and answers (`agent-metadata-read.ts`): each read of the closed table over the agent's
 * client, its answer projected to names, counts and flags, the whole-bucket summary counted in Studio under the row
 * budget and refused past it, and every failure worded by its category alone, never by the server's words.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MetadataProjectionError } from "@libredb/provider-sdk/calls";
import {
  runS3AgentRead,
  S3_AGENT_FAILURE_SENTENCES,
  S3_METADATA_ONLY,
  type S3AgentAnswer,
  s3AgentFailure,
  s3AgentResult,
} from "../../src/agent-metadata-read";
import type { S3AgentPlan } from "../../src/agent-statement";
import { createS3AgentClient } from "../../src/client";
import { S3_AGENT_BUCKET_CHECK_CONCURRENCY, S3_AGENT_BUCKET_CHECK_MAX } from "../../src/constants";
import { S3ServerError } from "../../src/errors";
import { QueryError } from "../../src/kinds";
import type { LimiterTicket, ProviderLimiter } from "../../src/limiter";
import {
  BYTE_BUDGET_PREFIX,
  ROW_BUDGET_PREFIX,
  type S3AgentBudget,
  TIME_BUDGET_PREFIX,
} from "../../src/read-only-budget";
import { TransportError } from "../../src/transport-failures";
import {
  bucketsXml,
  errorXml,
  type FakeS3Handler,
  fakeS3Transport,
  objectsXml,
  TEST_TRANSPORT_OPTIONS,
  xmlAnswer,
} from "../helpers/fake-transport";

/** The contract kind a package failure carries, which Studio answers it as. */
const errorKind = (error: unknown): unknown => (error as { kind?: unknown }).kind;

const MARKER = "tenant-marker";
const BUDGET: S3AgentBudget = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 1_000_000 };

const limiter: ProviderLimiter = {
  async acquire(): Promise<LimiterTicket> {
    return { release: () => undefined };
  },
} as unknown as ProviderLimiter;

function harness(handler: FakeS3Handler) {
  const fake = fakeS3Transport(handler);
  const client = createS3AgentClient(fake.createTransport(TEST_TRANSPORT_OPTIONS), limiter);
  const call = { signal: new AbortController().signal, deadline: Date.now() + 5_000 };
  return {
    fake,
    run: (plan: S3AgentPlan, budget: S3AgentBudget = BUDGET, pinnedBucket?: string) =>
      runS3AgentRead(client, plan, { budget, call, ...(pinnedBucket === undefined ? {} : { pinnedBucket }) }),
  };
}

const result = (answer: S3AgentAnswer, budget = BUDGET) => s3AgentResult(answer, budget, 1);

/**
 * A server that lists `names` and answers each bucket's HEAD with `heads[name]`, a 200 when unset: the bucket listing
 * names a bucket only when the server answers its HEAD for this key.
 */
function lister(names: readonly string[], heads: Readonly<Record<string, () => ReturnType<FakeS3Handler>>> = {}) {
  return (request: Parameters<FakeS3Handler>[0]): ReturnType<FakeS3Handler> => {
    if (request.target.path === "/") return xmlAnswer(bucketsXml(names));
    const head = heads[request.target.path.slice(1)];
    return head === undefined ? { status: 200 } : head();
  };
}

describe("the bucket listing", () => {
  test("answers every bucket the key may read by name and creation time: one ListBuckets, then one HEAD per bucket", async () => {
    const { fake, run } = harness(lister(["archive", "sales"]));
    const answer = await run({ op: "list-buckets" });
    expect(result(answer)).toEqual({
      fields: ["bucket", "created"],
      rows: [
        { bucket: "archive", created: "2026-10-09T13:13:17.442Z" },
        { bucket: "sales", created: "2026-10-09T13:13:17.442Z" },
      ],
      rowCount: 2,
      executionTime: 1,
    });
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000", "HEAD /archive", "HEAD /sales"]);
  });

  test("a listed bucket whose HEAD the key is refused is not named, and is counted in a note that names none", async () => {
    // Three listed buckets, one readable: Silo and RustFS list every bucket to a key holding s3:ListAllMyBuckets.
    const refused = () => xmlAnswer(errorXml("AccessDenied", `Access Denied to ${MARKER}`), 403);
    const { fake, run } = harness(
      lister(["granted", `${MARKER}-a`, `${MARKER}-b`], {
        [`${MARKER}-a`]: refused,
        [`${MARKER}-b`]: refused,
      }),
    );
    const answered = result(await run({ op: "list-buckets" }));
    expect(answered.rows).toEqual([{ bucket: "granted", created: "2026-10-09T13:13:17.442Z" }]);
    expect(answered.warnings).toEqual([{ message: S3_AGENT_FAILURE_SENTENCES.withheldBuckets(2) }]);
    expect(JSON.stringify(answered)).not.toContain(MARKER);
    expect(fake.lines()).toHaveLength(4);
  });

  test("a 403, a 404 and a region redirect each withhold the bucket, whatever the body holds", async () => {
    const { run } = harness(
      lister(["ok", "denied", "gone", "moved", "redirected"], {
        denied: () => ({ status: 403, body: `<html>${MARKER}</html>`, contentType: "text/html" }),
        gone: () => ({ status: 404 }),
        moved: () => ({ status: 301, headers: [["x-amz-bucket-region", "eu-west-1"]] }),
        redirected: () => {
          throw new TransportError("redirect", `Refused a redirect to ${MARKER}`);
        },
      }),
    );
    const answered = result(await run({ op: "list-buckets" }));
    expect(answered.rows).toEqual([{ bucket: "ok", created: "2026-10-09T13:13:17.442Z" }]);
    expect(answered.warnings).toEqual([{ message: S3_AGENT_FAILURE_SENTENCES.withheldBuckets(4) }]);
  });

  test("the note's wording, for one bucket and for several", () => {
    expect(S3_AGENT_FAILURE_SENTENCES.withheldBuckets(1)).toBe(
      "1 listed bucket is not named: a HEAD of it signed with this connection's key was refused, or answered that it is missing or in another region, so the server's grants do not show this key may read it.",
    );
    expect(S3_AGENT_FAILURE_SENTENCES.withheldBuckets(3)).toBe(
      "3 listed buckets are not named: a HEAD of each signed with this connection's key was refused, or answered that it is missing or in another region, so the server's grants do not show this key may read them.",
    );
  });

  test("any other answer to a HEAD refuses the whole listing, and no further HEAD is sent", async () => {
    const names = Array.from({ length: 12 }, (_, index) => `b${index}`);
    const { fake, run } = harness(lister(names, { b0: () => ({ status: 503 }) }));
    const failure = await run({ op: "list-buckets" }).catch((e: unknown) => e);
    expect(s3AgentFailure(failure, BUDGET)?.message).toBe(S3_AGENT_FAILURE_SENTENCES.status(503));
    // b0's failure stops each worker after the HEAD it had in flight.
    expect(fake.lines().length).toBeLessThan(names.length + 1);
  });

  test("checks at most S3_AGENT_BUCKET_CHECK_CONCURRENCY buckets at once", async () => {
    let inFlight = 0;
    let most = 0;
    const names = Array.from({ length: 10 }, (_, index) => `b${index}`);
    const { run } = harness(async (request) => {
      if (request.target.path === "/") return xmlAnswer(bucketsXml(names));
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return { status: 200 };
    });
    expect(result(await run({ op: "list-buckets" })).rowCount).toBe(10);
    expect(most).toBe(S3_AGENT_BUCKET_CHECK_CONCURRENCY);
  });

  test("a key that lists exactly the check bound is checked bucket by bucket; one more is refused with no HEAD sent", async () => {
    const names = (count: number) => Array.from({ length: count }, (_, index) => `b${index}`);
    const at = harness(lister(names(S3_AGENT_BUCKET_CHECK_MAX)));
    expect(result(await at.run({ op: "list-buckets" }, { ...BUDGET, maxResultRows: 500 })).rowCount).toBe(
      S3_AGENT_BUCKET_CHECK_MAX,
    );
    expect(at.fake.lines()).toHaveLength(S3_AGENT_BUCKET_CHECK_MAX + 1);
    const over = harness(lister(names(S3_AGENT_BUCKET_CHECK_MAX + 1)));
    const failure = await over.run({ op: "list-buckets" }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(QueryError);
    expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.bucketChecksOver(S3_AGENT_BUCKET_CHECK_MAX + 1));
    expect(over.fake.lines()).toEqual(["GET /?max-buckets=10000"]);
  });

  test("the bound's refusal says what to read instead", () => {
    expect(S3_AGENT_FAILURE_SENTENCES.bucketChecksOver(150)).toBe(
      "This key lists 150 buckets, more than the 100 agent mode checks against the key's grants for one listing, one HEAD each, so the listing was refused rather than answered in part or sent more checks. Read a bucket you name with head-bucket, or pin the connection to one bucket.",
    );
  });

  test("a pinned connection answers its bucket with no request, and says the creation time was not read", async () => {
    const { fake, run } = harness(lister(["other"]));
    const answered = result(await run({ op: "list-buckets" }, BUDGET, "sales"));
    expect(answered.rows).toEqual([{ bucket: "sales", created: null }]);
    expect(answered.warnings?.[0].message).toContain("pinned to one bucket");
    expect(fake.lines()).toEqual([]);
  });

  test("more readable buckets than the row budget is refused, never cut; exactly the budget is answered", async () => {
    const names = ["a1", "a2", "a3", "a4"];
    const at = harness(lister(names, { a4: () => ({ status: 403 }) }));
    expect(result(await at.run({ op: "list-buckets" }, { ...BUDGET, maxResultRows: 3 })).rowCount).toBe(3);
    const over = harness(lister(names, { a4: () => ({ status: 403 }) }));
    const failure = await over.run({ op: "list-buckets" }, { ...BUDGET, maxResultRows: 2 }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(QueryError);
    expect((failure as Error).message.startsWith(ROW_BUDGET_PREFIX)).toBe(true);
    expect(errorKind(failure)).toBe("row-budget-refusal");
  });

  test("a listing the server cut is refused rather than answered in part, with no HEAD sent", async () => {
    const { fake, run } = harness(() => xmlAnswer(bucketsXml(["a"], { continuationToken: "next" })));
    const failure = await run({ op: "list-buckets" }).catch((e: unknown) => e);
    expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.bucketsCut);
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000"]);
  });

  test("names holding a slash are counted in a warning, never listed or checked", async () => {
    const { fake, run } = harness(lister(["ok", "bad/name"]));
    const answered = result(await run({ op: "list-buckets" }));
    expect(answered.rows).toEqual([{ bucket: "ok", created: "2026-10-09T13:13:17.442Z" }]);
    expect(answered.warnings?.[0].message).toBe(S3_AGENT_FAILURE_SENTENCES.invalidBucketNames(1));
    expect(JSON.stringify(answered)).not.toContain("bad/name");
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000", "HEAD /ok"]);
  });
});

describe("one bucket's reads", () => {
  test("head-bucket answers existence and the region header", async () => {
    const { fake, run } = harness(() => ({ status: 200, headers: [["x-amz-bucket-region", "eu-central-1"]] }));
    expect(result(await run({ op: "head-bucket", bucket: "sales" })).rows).toEqual([
      { bucket: "sales", exists: true, region: "eu-central-1" },
    ]);
    expect(fake.lines()).toEqual(["HEAD /sales"]);
  });

  test("the location and the versioning status", async () => {
    const location = harness(() => xmlAnswer("<LocationConstraint></LocationConstraint>"));
    expect(result(await location.run({ op: "get-bucket-location", bucket: "sales" })).rows).toEqual([
      { bucket: "sales", location: "us-east-1" },
    ]);
    const never = harness(() => xmlAnswer("<VersioningConfiguration></VersioningConfiguration>"));
    expect(result(await never.run({ op: "get-bucket-versioning", bucket: "sales" })).rows).toEqual([
      { bucket: "sales", status: "never enabled", mfa_delete: null },
    ]);
    const on = harness(() =>
      xmlAnswer(
        "<VersioningConfiguration><Status>Suspended</Status><MfaDelete>Disabled</MfaDelete></VersioningConfiguration>",
      ),
    );
    expect(result(await on.run({ op: "get-bucket-versioning", bucket: "sales" })).rows).toEqual([
      { bucket: "sales", status: "Suspended", mfa_delete: "Disabled" },
    ]);
  });
});

describe("the whole-bucket summary", () => {
  const pages: FakeS3Handler = (request) => {
    const query = request.target.query;
    if (!query.includes("continuation-token"))
      return xmlAnswer(
        objectsXml({
          keys: [
            { key: `${MARKER}/a`, size: 10 },
            { key: `${MARKER}/b`, size: 5 },
          ],
          truncated: true,
          token: "p2",
        }),
      );
    return xmlAnswer(objectsXml({ keys: [{ key: `${MARKER}/c`, size: 1 }] }));
  };

  test("counts and totals every page, never names a key, and sends no prefix", async () => {
    const { fake, run } = harness(pages);
    const answered = result(await run({ op: "summary", bucket: "sales" }));
    expect(answered).toEqual({
      fields: ["bucket", "objects", "total_size_bytes"],
      rows: [{ bucket: "sales", objects: 3, total_size_bytes: 16 }],
      rowCount: 1,
      executionTime: 1,
    });
    expect(JSON.stringify(answered)).not.toContain(MARKER);
    expect(fake.lines()).toEqual([
      "GET /sales?encoding-type=url&list-type=2&max-keys=100&prefix=",
      "GET /sales?continuation-token=p2&encoding-type=url&list-type=2&max-keys=98&prefix=",
    ]);
  });

  test("an empty bucket is zero objects of zero bytes, as the server answered", async () => {
    const { run } = harness(() => xmlAnswer(objectsXml({})));
    expect(result(await run({ op: "summary", bucket: "empty" })).rows).toEqual([
      { bucket: "empty", objects: 0, total_size_bytes: 0 },
    ]);
  });

  test("exactly the row budget of objects is answered; one more is refused, not cut", async () => {
    const at = harness(() => xmlAnswer(objectsXml({ keys: ["a", "b"] })));
    expect(result(await at.run({ op: "summary", bucket: "s" }, { ...BUDGET, maxResultRows: 2 })).rows).toEqual([
      { bucket: "s", objects: 2, total_size_bytes: 2 },
    ]);
    const over = harness(() => xmlAnswer(objectsXml({ keys: ["a", "b"], truncated: true, token: "n" })));
    const failure = await over
      .run({ op: "summary", bucket: "s" }, { ...BUDGET, maxResultRows: 2 })
      .catch((e: unknown) => e);
    expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.summaryOverRows(2));
    expect((failure as Error).message.startsWith(ROW_BUDGET_PREFIX)).toBe(true);
    expect(errorKind(failure)).toBe("row-budget-refusal");
    expect(over.fake.lines()).toHaveLength(1);
  });

  test("a page size never passes the server's page ceiling", async () => {
    const { fake, run } = harness(() => xmlAnswer(objectsXml({ keys: ["a"] })));
    await run({ op: "summary", bucket: "s" }, { ...BUDGET, maxResultRows: 5_000 });
    expect(fake.lines()).toEqual(["GET /s?encoding-type=url&list-type=2&max-keys=1000&prefix="]);
  });

  test("a token the server sends twice is refused rather than read again", async () => {
    const { run } = harness(() => xmlAnswer(objectsXml({ keys: ["a"], truncated: true, token: "same" })));
    const failure = await run({ op: "summary", bucket: "s" }).catch((e: unknown) => e);
    expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.repeatedToken);
  });

  test("a name that is not text refuses the total, which Studio could not add up", async () => {
    const { run } = harness(() => xmlAnswer(objectsXml({ keys: ["%FF"], encoding: "url" })));
    const failure = await run({ op: "summary", bucket: "s" }).catch((e: unknown) => e);
    expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.undecodable);
  });

  test("a folder entry in a whole-bucket page is refused as an answer that is not the listing asked for", async () => {
    const { run } = harness(() => xmlAnswer(objectsXml({ prefixes: [`${MARKER}/`] })));
    const failure = await run({ op: "summary", bucket: "s" }).catch((e: unknown) => e);
    expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.unreadable);
    expect((failure as Error).message).not.toContain(MARKER);
  });

  test("a total past the safe integer range is refused", async () => {
    const { run } = harness(() =>
      xmlAnswer(
        objectsXml({
          keys: [
            { key: "a", size: Number.MAX_SAFE_INTEGER },
            { key: "b", size: 2 },
          ],
        }),
      ),
    );
    const answer = await run({ op: "summary", bucket: "s" });
    expect(() => result(answer)).toThrow(MetadataProjectionError);
  });
});

describe("one object's head", () => {
  test("answers existence, size, last-modified time and storage class, and never the ETag, metadata or version", async () => {
    const { fake, run } = harness(() => ({
      status: 200,
      headers: [
        ["content-length", "42"],
        ["last-modified", "Fri, 09 Oct 2026 13:13:17 GMT"],
        ["x-amz-storage-class", "STANDARD_IA"],
        ["etag", '"0123456789abcdef0123456789abcdef"'],
        ["x-amz-version-id", "version-marker"],
        ["x-amz-meta-owner", MARKER],
        ["x-amz-tagging-count", "2"],
        ["content-type", "text/csv"],
      ],
    }));
    const answered = result(await run({ op: "head-object", bucket: "sales", key: `${MARKER}/x.csv` }));
    expect(answered.fields).toEqual(["bucket", "exists", "size_bytes", "last_modified", "storage_class"]);
    expect(answered.rows).toEqual([
      {
        bucket: "sales",
        exists: true,
        size_bytes: 42,
        last_modified: "2026-10-09T13:13:17.000Z",
        storage_class: "STANDARD_IA",
      },
    ]);
    const text = JSON.stringify(answered);
    for (const withheld of [MARKER, "0123456789abcdef", "version-marker", "text/csv"])
      expect(text).not.toContain(withheld);
    expect(fake.lines()).toEqual([`HEAD /sales/${MARKER}/x.csv`]);
  });

  test("a storage class the server did not send is absent, never filled in", async () => {
    const { run } = harness(() => ({ status: 200, headers: [["content-length", "1"]] }));
    expect(result(await run({ op: "head-object", bucket: "s", key: "k" })).rows).toEqual([
      { bucket: "s", exists: true, size_bytes: 1, last_modified: null, storage_class: null },
    ]);
  });

  test("a last-modified or storage class header that does not parse is answered as null, never as the header's text", async () => {
    const { run } = harness(() => ({
      status: 200,
      headers: [
        ["content-length", "1"],
        ["last-modified", `${MARKER}/x.csv`],
        ["x-amz-storage-class", `${MARKER}/x.csv`],
      ],
    }));
    const answered = result(await run({ op: "head-object", bucket: "s", key: "k" }));
    expect(answered.rows).toEqual([
      { bucket: "s", exists: true, size_bytes: 1, last_modified: null, storage_class: null },
    ]);
    expect(JSON.stringify(answered)).not.toContain(MARKER);
  });
});

/**
 * A server may answer a bucket the key is granted nothing on with 403 and a bucket that does not exist with 404, as
 * Garage does, so every read that names a bucket or a key answers the two, and a missing key, in one sentence: an
 * agent's read never tells a key that a bucket or an object it may not read exists.
 */
describe("a named bucket or key that is missing or not readable", () => {
  const NAMED: readonly S3AgentPlan[] = [
    { op: "head-bucket", bucket: "s" },
    { op: "get-bucket-location", bucket: "s" },
    { op: "get-bucket-versioning", bucket: "s" },
    { op: "summary", bucket: "s" },
    { op: "head-object", bucket: "s", key: "k" },
  ];
  const ANSWERS: readonly [string, () => ReturnType<FakeS3Handler>][] = [
    ["a 403", () => xmlAnswer(errorXml("AccessDenied", `Access Denied to ${MARKER}`), 403)],
    ["a bare 404", () => ({ status: 404 })],
    ["a 404 behind a delete marker", () => ({ status: 404, headers: [["x-amz-delete-marker", "true"]] })],
    ["a 404 named NoSuchBucket", () => ({ status: 404, headers: [["x-minio-error-code", "NoSuchBucket"]] })],
    ["a NoSuchKey body", () => xmlAnswer(errorXml("NoSuchKey", `The key ${MARKER} does not exist`), 404)],
    // A body that is not S3's error XML, or one sent compressed, must not tell a 403 from a 404 either.
    [
      "a 403 whose body is not S3 XML",
      () => ({ status: 403, body: `<html>${MARKER}</html>`, contentType: "text/html" }),
    ],
    [
      "a 404 whose body is not S3 XML",
      () => ({ status: 404, body: `<html>${MARKER}</html>`, contentType: "text/html" }),
    ],
    ["a 403 sent compressed", () => ({ ...xmlAnswer(errorXml("AccessDenied", MARKER), 403), contentEncoding: "gzip" })],
    ["a 404 sent compressed", () => ({ ...xmlAnswer(errorXml("NoSuchBucket", MARKER), 404), contentEncoding: "gzip" })],
  ];

  test.each(NAMED.map((plan) => [plan.op, plan] as const))("%s answers each one in one sentence", async (_op, plan) => {
    const failures = await Promise.all(
      ANSWERS.map(([, answer]) =>
        harness(answer)
          .run(plan)
          .catch((e: unknown) => e),
      ),
    );
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(QueryError);
      expect((failure as Error).message).toBe(S3_AGENT_FAILURE_SENTENCES.notFound);
      expect(s3AgentFailure(failure, BUDGET)).toBeUndefined();
    }
  });

  test("the sentence says the read cannot tell a missing bucket or key from one the key may not read", () => {
    expect(S3_AGENT_FAILURE_SENTENCES.notFound).toBe(
      "The bucket or the key does not exist, or this connection's key may not read it: agent mode answers each of these alike, so a read never tells which. The server's own words are not passed on to agent mode, since an S3 error can repeat a key or a bucket the read did not name.",
    );
  });

  test("a 401 and any other status keep their own sentences", async () => {
    const cases = [
      [401, S3_AGENT_FAILURE_SENTENCES.denied],
      [400, S3_AGENT_FAILURE_SENTENCES.status(400)],
      [503, S3_AGENT_FAILURE_SENTENCES.status(503)],
    ] as const;
    const failures = await Promise.all(
      cases.map(([status]) =>
        harness(() => ({ status }))
          .run({ op: "head-object", bucket: "s", key: "k" })
          .catch((e: unknown) => e),
      ),
    );
    cases.forEach(([, sentence], index) => {
      expect(s3AgentFailure(failures[index], BUDGET)?.message).toBe(sentence);
    });
  });
});

describe("the budgets of an answer", () => {
  test("an answer of exactly the byte budget is returned; one byte more is refused", async () => {
    const answer: S3AgentAnswer = { op: "get-bucket-location", bucket: "sales", location: "us-east-1" };
    const bytes = Buffer.byteLength(JSON.stringify([{ bucket: "sales", location: "us-east-1" }]), "utf8");
    expect(result(answer, { ...BUDGET, maxResultBytes: bytes }).rowCount).toBe(1);
    const over = (() => {
      try {
        return result(answer, { ...BUDGET, maxResultBytes: bytes - 1 });
      } catch (error) {
        return error;
      }
    })();
    expect((over as Error).message.startsWith(BYTE_BUDGET_PREFIX)).toBe(true);
    expect(errorKind(over)).toBe("byte-budget-refusal");
  });

  test("the capability states every operation's columns and kinds", () => {
    expect(Object.keys(S3_METADATA_ONLY)).toEqual([
      "list-buckets",
      "head-bucket",
      "get-bucket-location",
      "get-bucket-versioning",
      "summary",
      "head-object",
    ]);
    expect(S3_METADATA_ONLY["head-object"]).toEqual([
      { column: "bucket", kind: "name" },
      { column: "exists", kind: "flag" },
      { column: "size_bytes", kind: "count" },
      { column: "last_modified", kind: "name" },
      { column: "storage_class", kind: "name" },
    ]);
  });
});

describe("the wording of a failure", () => {
  const server = (fields: Partial<ConstructorParameters<typeof S3ServerError>[0]>) =>
    new S3ServerError({ operation: "ListObjectsV2", method: "GET", status: 403, ...fields });

  test("a refusal by the server is worded by its status, never its message, key or bucket", () => {
    const failure = s3AgentFailure(
      server({ status: 403, code: "AccessDenied", message: `Access Denied to ${MARKER}`, key: MARKER }),
      BUDGET,
    );
    expect(failure?.message).toBe(S3_AGENT_FAILURE_SENTENCES.denied);
    for (const [status, sentence] of [
      [401, S3_AGENT_FAILURE_SENTENCES.denied],
      [404, S3_AGENT_FAILURE_SENTENCES.missingBucket],
      [301, S3_AGENT_FAILURE_SENTENCES.region],
      [501, S3_AGENT_FAILURE_SENTENCES.unsupported],
      [400, S3_AGENT_FAILURE_SENTENCES.status(400)],
      [503, S3_AGENT_FAILURE_SENTENCES.status(503)],
    ] as const) {
      expect(s3AgentFailure(server({ status, message: MARKER }), BUDGET)?.message).toBe(sentence);
    }
  });

  test("an answer that is not S3 metadata, a cut or defective page included, quotes nothing of it", () => {
    for (const problem of [
      { kind: "not-s3" },
      { kind: "page", what: `the key ${MARKER} twice` },
      { kind: "token" },
      { kind: "compressed", contentEncoding: "gzip" },
    ] as const) {
      const failure = s3AgentFailure(server({ status: 200, problem }), BUDGET);
      expect(failure?.message).toBe(S3_AGENT_FAILURE_SENTENCES.unreadable);
    }
  });

  test("the deadline and a permit wait it ended are the time budget's refusal", () => {
    const expected = `${TIME_BUDGET_PREFIX}: no answer within 5000ms`;
    expect(s3AgentFailure(new TransportError("timeout", "x"), BUDGET)?.message).toBe(expected);
    expect(s3AgentFailure(new DOMException("t", "TimeoutError"), BUDGET)?.message).toBe(expected);
    expect(errorKind(s3AgentFailure(new TransportError("timeout", "x"), BUDGET))).toBe("time-budget-refusal");
    expect(errorKind(s3AgentFailure(new DOMException("t", "TimeoutError"), BUDGET))).toBe("time-budget-refusal");
  });

  test("a transport failure is worded by its kind, never by its message", () => {
    expect(s3AgentFailure(new TransportError("unreachable", `connect ${MARKER}`), BUDGET)?.message).toBe(
      S3_AGENT_FAILURE_SENTENCES.unreachable,
    );
    expect(s3AgentFailure(new TransportError("too-large", MARKER), BUDGET)?.message).toBe(
      S3_AGENT_FAILURE_SENTENCES.tooLarge,
    );
    expect(s3AgentFailure(new TransportError("aborted", MARKER), BUDGET)?.message).toBe(
      S3_AGENT_FAILURE_SENTENCES.closed,
    );
    expect(s3AgentFailure(new DOMException("a", "AbortError"), BUDGET)?.message).toBe(
      S3_AGENT_FAILURE_SENTENCES.closed,
    );
  });

  test("an answer that fits no column is the projection's own sentence", () => {
    const error = new MetadataProjectionError("bucket", "name");
    expect(s3AgentFailure(error, BUDGET)?.message).toBe(error.message);
  });

  test("Studio's own refusals and defects pass unchanged", () => {
    expect(s3AgentFailure(new QueryError("own"), BUDGET)).toBeUndefined();
    expect(s3AgentFailure(new Error("defect"), BUDGET)).toBeUndefined();
  });
});

/**
 * The connection's credential never reaches what agent mode answers: a server, a proxy in front of it or the
 * transport can repeat the signing key's ID and its secret in an error, a header or a body, and every such failure is
 * worded by its category alone, every answer projected to its columns alone. The pair is generated per run.
 */
describe("no credential in an answer or a sentence", () => {
  const accessKeyId = `AK${randomUUID().replaceAll("-", "").slice(0, 18).toUpperCase()}`;
  const secret = randomUUID();
  const echoed = `The access key ID ${accessKeyId} and the secret ${secret} do not match`;
  const holdsCredential = (text: string): boolean => text.includes(accessKeyId) || text.includes(secret);

  test("a refusal or a failure that repeats the access key ID and the secret is worded without either", async () => {
    const answers: readonly (() => ReturnType<FakeS3Handler>)[] = [
      () => xmlAnswer(errorXml("InvalidAccessKeyId", echoed), 403),
      () => xmlAnswer(errorXml("SignatureDoesNotMatch", echoed), 403),
      () => xmlAnswer(errorXml("InvalidRequest", echoed), 400),
      () => ({ status: 400, body: `<html>${echoed}</html>`, contentType: "text/html" }),
      () => ({ status: 503, headers: [["x-minio-error-desc", echoed]] }),
      () => {
        throw new TransportError("network", echoed);
      },
      () => {
        throw new TransportError("tls", echoed);
      },
    ];
    const plans: readonly S3AgentPlan[] = [
      { op: "list-buckets" },
      { op: "head-bucket", bucket: "s" },
      { op: "summary", bucket: "s" },
      { op: "head-object", bucket: "s", key: "k" },
    ];
    const failures = await Promise.all(
      plans.flatMap((plan) =>
        answers.map((answer) =>
          harness(answer)
            .run(plan)
            .then(
              () => new Error("expected a failure"),
              (error: unknown) => error,
            ),
        ),
      ),
    );
    for (const failure of failures) {
      const worded = s3AgentFailure(failure, BUDGET) ?? failure;
      expect(worded).toBeInstanceOf(QueryError);
      expect(holdsCredential(`${(worded as Error).message} ${String(worded)}`)).toBe(false);
    }
  });

  test("an object head whose headers repeat the access key ID and the secret answers neither", async () => {
    const { run } = harness(() => ({
      status: 200,
      headers: [
        ["content-length", "1"],
        ["etag", `"${secret}"`],
        ["x-amz-version-id", accessKeyId],
        ["x-amz-meta-key", echoed],
        ["content-type", secret],
      ],
    }));
    const answered = result(await run({ op: "head-object", bucket: "s", key: "k" }));
    expect(holdsCredential(JSON.stringify(answered))).toBe(false);
  });
});
