/**
 * InfluxDB's and InfluxDB 3's providers under a handed egress decision: their two rows of the `providers` loop in the
 * shared test tests/unit/db/http/egress-policy-providers.test.ts, split out as a two-row loop with the loop's test body
 * copied, so the four printed titles ("InfluxDB plain HTTP ...", "InfluxDB TLS ...", "InfluxDB 3 plain HTTP ..." and
 * "InfluxDB 3 TLS keeps DNS policy refusals as configuration errors") are exact and the inputs, assertions and the
 * rows' comment are kept, with that file's `USERLESS` and flag reset copied. The rule over every provider that builds
 * its origin and its node transport with the decision it was handed stays in that file on its other rows. The pair's
 * switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { BLOCKED_HOST } from "@/lib/db/http/egress-policy";
import { InfluxDB3Provider, InfluxDBProvider } from "@/lib/db/providers/timeseries/influxdb/index";
import type { DatabaseConnection } from "@/lib/db/types";
import { BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const flag = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const original = process.env[flag];

afterEach(() => {
  setEgressFlag(original);
});

/**
 * The providers that build their origin (slice 2b-3b) and their node transport (slice 2b-4) with the decision they were
 * handed: at the name localhost the refusal comes from the node transport's checked lookup, so each is handed a
 * blocking decision while the variable is unset.
 */
const providers = [
  // No user (InfluxDB spec 3.3): InfluxDB 3 refuses one, and InfluxDB refuses a user without a password, each before
  // the guard is reached; with neither, the guard's DatabaseConfigError passes through toInfluxError unchanged.
  ["InfluxDB", "influxdb", InfluxDBProvider],
  ["InfluxDB 3", "influxdb3", InfluxDB3Provider],
] as const;

/** A user only where the provider takes one with no password: the two InfluxDB types refuse that before any guard. */
const USERLESS: ReadonlySet<string> = new Set(["influxdb", "influxdb3"]);

for (const [name, type, Provider] of providers) {
  for (const secure of [false, true]) {
    test(`${name} ${secure ? "TLS" : "plain HTTP"} keeps DNS policy refusals as configuration errors`, async () => {
      setEgressFlag(undefined);
      let hits = 0;
      const server = createServer((_request, response) => {
        hits += 1;
        response.end("unexpected request");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

      try {
        const connection: DatabaseConnection = {
          id: `blocked-${type}`,
          name: `Blocked ${name}`,
          type,
          host: "localhost",
          port: (server.address() as AddressInfo).port,
          ...(USERLESS.has(type) ? {} : { user: "tester" }),
          database: "test",
          createdAt: new Date(),
          ...(secure ? { ssl: { mode: "require" as const } } : {}),
        };
        const failure = await Promise.resolve()
          .then(() => new Provider(connection, {}, { egress: BLOCKS_PRIVATE_HOSTS }).connect())
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(DatabaseConfigError);
        expect((failure as Error).message).toBe(BLOCKED_HOST);
        expect(hits).toBe(0);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      }
    });
  }
}
