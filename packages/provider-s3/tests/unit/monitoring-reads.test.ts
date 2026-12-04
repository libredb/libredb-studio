/**
 * The probe and health reads of monitoring-reads.ts, each called as a module over a fake surface: the probe is one
 * ListObjectsV2 on the pin, else one ListBuckets, its answer must parse as the S3 document, and its failures are worded
 * by the error table under the probe's own operation, so a 403 never claims the bucket exists. Health runs the probe
 * under its own bound, at most 5 s, the kept statement timeout and the call's time left, and answers the honest shape:
 * no figure, no connection count, and nothing of the server's answer or the connection's key pair.
 *
 * What the record does with a probe (the session it keeps or closes, the no-bucket caution it answers at the open) is
 * the record's, tested with it.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import type { S3CallOptions } from "../../src/client";
import { S3_HEALTH_DEADLINE_MS } from "../../src/constants";
import { toProviderError } from "../../src/errors";
import { AuthenticationError, ConnectionError, DatabaseConfigError, QueryError, TimeoutError } from "../../src/kinds";
import { probeOperation, probeS3, S3_NO_BUCKETS_WARNING, s3Health, s3HealthBudget } from "../../src/monitoring-reads";
import { TransportError } from "../../src/transport-failures";
import { testKeys } from "../helpers/connection";
import {
  bucketsXml,
  errorXml,
  type FakeS3Handler,
  fakeS3Surface,
  objectsXml,
  xmlAnswer,
} from "../helpers/fake-transport";

const PROBE_LINE = "GET /sales?delimiter=%2F&encoding-type=url&list-type=2&max-keys=1&prefix=";
const HTML = { status: 200, body: "<html><body>MinIO Console</body></html>", contentType: "text/html" };
const CALL: S3CallOptions = { signal: new AbortController().signal, deadline: Date.now() + 60_000 };

/** The probe over a fake surface, its failure worded as the record words it, by the error table under its operation. */
async function probeFailure(handler: FakeS3Handler, overrides: Readonly<Record<string, unknown>> = {}) {
  const { surface, fake } = fakeS3Surface(handler, overrides);
  const caught = await probeS3(surface, CALL).then(
    () => new Error("expected a failure"),
    (error: unknown) => error,
  );
  return { error: surface.fail(caught, probeOperation(surface.options)) as Error, fake };
}

describe("the probe", () => {
  test("the pinned probe is one ListObjectsV2 on the pin with max-keys=1, delimiter=/ and encoding-type=url, and counts no bucket", async () => {
    const { surface, fake } = fakeS3Surface(() => xmlAnswer(objectsXml({ keys: ["a.txt"] })), { database: "sales" });
    expect(await probeS3(surface, CALL)).toEqual({ listedBuckets: null });
    expect(fake.lines()).toEqual([PROBE_LINE]);
    expect(probeOperation(surface.options)).toBe("ListObjectsV2");
  });

  test("the unpinned probe is one ListBuckets and counts the buckets it lists, none included", async () => {
    const listed = fakeS3Surface(() => xmlAnswer(bucketsXml(["sales", "logs"])));
    expect(await probeS3(listed.surface, CALL)).toEqual({ listedBuckets: 2 });
    expect(listed.fake.lines()).toEqual(["GET /?max-buckets=10000"]);
    expect(probeOperation(listed.surface.options)).toBe("ListBuckets");
    const none = fakeS3Surface(() => xmlAnswer(bucketsXml([])));
    expect(await probeS3(none.surface, CALL)).toEqual({ listedBuckets: 0 });
  });

  test.each(["my.bucket", "Logs_2026", "a"])(
    "the probe sends the pinned bucket %p by its literal name",
    async (bucket) => {
      const { surface, fake } = fakeS3Surface(() => xmlAnswer(objectsXml({})), { database: bucket });
      await probeS3(surface, CALL);
      expect(fake.lines()).toEqual([`GET /${bucket}?delimiter=%2F&encoding-type=url&list-type=2&max-keys=1&prefix=`]);
    },
  );

  test("the probe's no-bucket warning is the manifest's no-buckets caution", () => {
    expect(manifestJson.engines[0]?.cautions).toEqual([{ id: "no-buckets", sentence: S3_NO_BUCKETS_WARNING }]);
  });
});

describe("the probe's failures, worded under its operation", () => {
  test("a probe answered 200 with HTML is not an S3 answer, pinned or not", async () => {
    const pinned = await probeFailure(() => HTML, { database: "sales" });
    expect(pinned.error).toBeInstanceOf(QueryError);
    expect(pinned.error.message).toBe(
      'The endpoint answered list bucket "sales" with something that is not an S3 answer: check that Port is the S3 API port (MinIO and RustFS serve their consoles on another port).',
    );
    const unpinned = await probeFailure(() => HTML);
    expect(unpinned.error.message).toBe(
      "The endpoint answered list buckets with something that is not an S3 answer: check that Port is the S3 API port (MinIO and RustFS serve their consoles on another port).",
    );
  });

  test("a redirect answered to the probe is never followed", async () => {
    const { error, fake } = await probeFailure(() => {
      throw new TransportError("redirect", "redirected", {
        redirect: { status: 307, headers: [], headersTruncated: false },
      });
    });
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toStartWith(
      "The endpoint answered list buckets with a redirect (HTTP 307), which Studio does not follow.",
    );
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000"]);
  });

  test("the probe of a pin the server does not have names the pin", async () => {
    const { error } = await probeFailure(
      () => xmlAnswer(errorXml("NoSuchBucket", "The specified bucket does not exist"), 404),
      { database: "slaes" },
    );
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe('The server has no bucket "slaes".');
  });

  test("a 403 to the pinned probe names s3:ListBucket and never claims the bucket exists, and to the unpinned one s3:ListAllMyBuckets", async () => {
    const denied = () => xmlAnswer(errorXml("AccessDenied", "Access Denied."), 403);
    const pinned = await probeFailure(denied, { database: "sales" });
    expect(pinned.error.message).toBe(
      'This access key may not list bucket "sales" (s3:ListBucket). The server answers the same way for a bucket that does not exist, so this does not say that bucket "sales" exists.',
    );
    const unpinned = await probeFailure(denied);
    expect(unpinned.error.message).toContain("(s3:ListAllMyBuckets)");
  });

  test("Garage's wrong-region 400 to the pinned probe names the region, and a wrong secret is an authentication failure", async () => {
    const region = await probeFailure(
      () =>
        xmlAnswer(
          errorXml("AuthorizationHeaderMalformed", "Authorization header malformed, unexpected scope", {
            region: "garage-probe",
          }),
          400,
        ),
      { database: "sales" },
    );
    expect(region.error).toBeInstanceOf(DatabaseConfigError);
    expect(region.error.message).toBe(
      "This server expects requests signed for region garage-probe, and this connection signs for us-east-1: set Region to garage-probe.",
    );
    const secret = await probeFailure(() => xmlAnswer(errorXml("SignatureDoesNotMatch", "no"), 403));
    expect(secret.error).toBeInstanceOf(AuthenticationError);
  });
});

describe("health", () => {
  test("health runs the probe and answers the honest shape: no figure, no connection count, nothing the server answered and no key", async () => {
    const bucket = `bucket-${randomUUID()}`;
    const { surface, fake } = fakeS3Surface(() => xmlAnswer(bucketsXml([bucket])));
    const health = await s3Health(surface, CALL);
    expect(health).toEqual({ databaseSize: "N/A", cacheHitRatio: "N/A", slowQueries: [], activeSessions: [] });
    expect(Object.hasOwn(health, "activeConnections")).toBe(false);
    const text = JSON.stringify(health);
    for (const withheld of [bucket, testKeys().accessKeyId, testKeys().secretAccessKey, "localhost"])
      expect(text).not.toContain(withheld);
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000"]);
  });

  test("health on a pinned connection probes the pin alone", async () => {
    const { surface, fake } = fakeS3Surface(() => xmlAnswer(objectsXml({ keys: ["secret-plan.txt"] })), {
      database: "sales",
    });
    expect(JSON.stringify(await s3Health(surface, CALL))).not.toContain("secret-plan");
    expect(fake.lines()).toEqual([PROBE_LINE]);
  });

  test("a failed probe fails health with the probe's failure, worded by the record", async () => {
    const { surface } = fakeS3Surface(() => HTML);
    const caught = await s3Health(surface, CALL).catch((error: unknown) => error);
    const worded = surface.fail(caught, probeOperation(surface.options)) as Error;
    expect(worded).toBeInstanceOf(QueryError);
    expect(worded.message).toStartWith("The endpoint answered list buckets with something that is not an S3 answer");
  });

  test("health's time is 5 s, the kept statement timeout or the call's time left, whichever is least", () => {
    const now = () => 1_000_000;
    const signal = new AbortController().signal;
    const budget = (callTimeoutMs: number | undefined, leftMs: number) =>
      s3HealthBudget(callTimeoutMs === undefined ? {} : { callTimeoutMs }, { signal, deadline: now() + leftMs }, now)
        .ms;
    expect(S3_HEALTH_DEADLINE_MS).toBe(5_000);
    expect(budget(30_000, 60_000)).toBe(5_000);
    expect(budget(undefined, 60_000)).toBe(5_000);
    expect(budget(2_000, 60_000)).toBe(2_000);
    expect(budget(30_000, 3_500)).toBe(3_000);
    expect(budget(30_000, 500)).toBe(0);
  });

  test("a probe the server never answers stops at health's time and is worded as its timeout", async () => {
    const { surface, context } = fakeS3Surface(() => new Promise<never>(() => {}));
    const budget = s3HealthBudget(
      { callTimeoutMs: 1_000 },
      { signal: new AbortController().signal, deadline: Date.now() + 60_000 },
      () => Date.now(),
    );
    expect(budget.ms).toBe(1_000);
    const caught = await s3Health(surface, { signal: budget.signal, deadline: Date.now() + budget.ms }).catch(
      (error: unknown) => error,
    );
    const worded = toProviderError(caught, "ListBuckets", context, { timeoutMs: budget.ms }) as Error;
    expect(worded).toBeInstanceOf(TimeoutError);
    expect(worded.message).toBe(
      "The S3 server at http://localhost:9000 did not answer list buckets within 1 second; nothing was retried.",
    );
    expect(budget.stoppedAtDeadline()).toBe(true);
  });
});
