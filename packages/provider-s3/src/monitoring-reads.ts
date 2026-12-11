/**
 * Test Connection's probe, the health read and the overview panel of an S3 connection.
 *
 * The probe proves the endpoint speaks S3: with a pin, one ListObjectsV2 on the pinned bucket with `max-keys=1`,
 * `delimiter=/` and `encoding-type=url`, whose answer must parse as `ListBucketResult`; without a pin, one ListBuckets,
 * whose answer must parse as `ListAllMyBucketsResult`. A HEAD that any HTTP server answers 200 never proved that, and
 * the package shows the bodies of GET answers. Health runs the same probe, so a dead server fails health instead of
 * answering a quiet one. The probe's failures are the caller's to word, under `probeOperation`'s operation, so a
 * refusal names `s3:ListBucket` or `s3:ListAllMyBuckets`.
 *
 * Health's time is at most `S3_HEALTH_DEADLINE_MS`, the statement timeout the session kept from its open and the
 * call's time left, whichever is least (`s3HealthBudget`). Nothing is measured, so its answer is the honest shape:
 * every figure "N/A", no slow query, no session and no connection count, and it carries nothing of the server's answer
 * or the connection, never a bucket name, a key or the endpoint. The overview panel, the one panel the manifest offers,
 * runs the same probe and answers what 1.3's `s3Overview` answered.
 */
import type { DatabaseOverview, HealthInfo } from "@libredb/provider-sdk/calls";
import type { S3CallOptions, S3Operation, S3Surface } from "./client";
import type { S3ConnectionOptions } from "./connection-options";
import { S3_HEALTH_DEADLINE_MS } from "./constants";
import { type CallBudget, type CallTimeSource, callBudget } from "./time";

/** The caution an unpinned probe that lists no bucket answers: the manifest's `no-buckets` caution. */
export const S3_NO_BUCKETS_WARNING =
  "This key lists no bucket. A key limited to one bucket may list none: put that bucket under Bucket.";

/** The probe's own operation, so a refusal names `s3:ListBucket` or `s3:ListAllMyBuckets`. */
export function probeOperation(options: Pick<S3ConnectionOptions, "pinnedBucket">): S3Operation {
  return options.pinnedBucket === undefined ? "ListBuckets" : "ListObjectsV2";
}

/**
 * The probe; how many buckets an unpinned probe listed, null on a pinned connection. Failures are the caller's to
 * word.
 */
export async function probeS3(
  surface: S3Surface,
  call: S3CallOptions,
): Promise<{ readonly listedBuckets: number | null }> {
  const pin = surface.options.pinnedBucket;
  if (pin !== undefined) {
    await surface.client.listObjectsV2({ bucket: pin, prefix: "", delimiter: "/", maxKeys: 1 }, call);
    return { listedBuckets: null };
  }
  const listing = await surface.client.listBuckets(call);
  return { listedBuckets: listing.buckets.length };
}

/**
 * Health's time over `ctx`: D is `S3_HEALTH_DEADLINE_MS`, capped by the statement timeout the session kept from its
 * open, when it kept one, and by the call's time left (`callBudget`).
 */
export function s3HealthBudget(
  options: Pick<S3ConnectionOptions, "callTimeoutMs">,
  ctx: CallTimeSource,
  now: () => number,
): CallBudget {
  return callBudget(ctx, Math.min(S3_HEALTH_DEADLINE_MS, options.callTimeoutMs ?? S3_HEALTH_DEADLINE_MS), now);
}

/** Runs the probe under `call` and answers the honest shape; a failed probe fails health with its own failure. */
export async function s3Health(surface: S3Surface, call: S3CallOptions): Promise<HealthInfo> {
  await probeS3(surface, call);
  return { databaseSize: "N/A", cacheHitRatio: "N/A", slowQueries: [], activeSessions: [] };
}

/** Runs the probe and answers 1.3's overview: S3 reports no version, uptime, connection figure or size. */
export async function s3Overview(surface: S3Surface, call: S3CallOptions): Promise<DatabaseOverview> {
  await probeS3(surface, call);
  return { version: "N/A", uptime: "N/A", maxConnections: 0, databaseSize: "N/A", tableCount: 0, indexCount: 0 };
}
