/**
 * S3's provider under a handed egress decision: its loop at the end of the shared test
 * tests/unit/db/http/egress-policy-providers.test.ts, moved out with its comment, so the two printed titles
 * ("S3-compatible object storage plain HTTP ..." and "S3-compatible object storage TLS keeps DNS policy refusals as
 * configuration errors") are exact and the inputs and assertions are kept, with that file's `countingServer`,
 * `connectionTo`, `USERLESS` (S3's member alone) and flag reset copied. The rule over every provider whose origin and
 * transport take the decision stays in that file on its other rows. S3's switch ports or removes tests/unit/db/s3/ and
 * names each title here in its case table.
 */
import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST } from "@/lib/db/http/egress-policy";
import { S3Provider } from "@/lib/db/providers/objectstore/s3/index";
import type { DatabaseConnection } from "@/lib/db/types";
import { BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const flag = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const original = process.env[flag];

afterEach(() => {
  setEgressFlag(original);
});

/** A user only where the provider takes one with no password: S3 refuses that before any guard. */
const USERLESS: ReadonlySet<string> = new Set(["s3"]);

/** A local HTTP server that counts the requests it receives; `close` stops it. */
async function countingServer(): Promise<{ port: number; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.end("unexpected request");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    hits: () => hits,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function connectionTo(
  type: DatabaseConnection["type"],
  host: string,
  port: number,
  secure = false,
): DatabaseConnection {
  return {
    id: `blocked-${type}`,
    name: `Blocked ${type}`,
    type,
    host,
    port,
    ...(USERLESS.has(type) ? {} : { user: "tester" }),
    database: "test",
    createdAt: new Date(),
    ...(secure ? { ssl: { mode: "require" as const } } : {}),
  };
}

// S3 builds its origin (slice 2b-3a) and its byte transport (slice 2b-4) with the decision it was handed, so it is handed
// a blocking one while the variable is unset, and the refusal at the name localhost is the byte transport's lookup.
// No key pair (the user-less set): an unsigned connection, so the half-pair refusal does not fire first, and `localhost`
// is loopback, so the plain-HTTP refusal does not either; the pinned bucket "test" makes the probe one ListObjectsV2.
for (const secure of [false, true]) {
  test(`S3-compatible object storage ${secure ? "TLS" : "plain HTTP"} keeps DNS policy refusals as configuration errors`, async () => {
    setEgressFlag(undefined);
    const server = await countingServer();
    try {
      const failure = await Promise.resolve()
        .then(() =>
          new S3Provider(
            connectionTo("s3", "localhost", server.port, secure),
            {},
            { egress: BLOCKS_PRIVATE_HOSTS },
          ).connect(),
        )
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(server.hits()).toBe(0);
    } finally {
      await server.close();
    }
  });
}
