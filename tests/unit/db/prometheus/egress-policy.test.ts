/**
 * Prometheus's provider under a handed egress decision: its row of the `handedDecision` loop in the shared test
 * tests/unit/db/http/egress-policy-providers.test.ts, split out as a one-row loop with the loop's test body copied, so
 * the two printed titles ("Prometheus plain HTTP ..." and "Prometheus TLS keeps DNS policy refusals as configuration
 * errors") are exact and the inputs and assertions are kept, with that file's `countingServer`, `connectionTo`,
 * `USERLESS` and flag reset copied. The rule over every provider whose fetch path takes the decision as an argument
 * stays in that file on its other rows. Prometheus's switch ports or removes tests/unit/db/prometheus/ and names each
 * title here in its case table.
 */
import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { PrometheusProvider } from "@/lib/db/providers/timeseries/prometheus";
import type { DatabaseConnection, ProviderBuildContext } from "@/lib/db/types";
import { BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const flag = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const original = process.env[flag];

afterEach(() => {
  setEgressFlag(original);
});

/**
 * The provider whose fetch path takes the egress decision as an argument (FND-2 slice 2b): it is handed a blocking
 * decision while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset, so a refusal shows the handed decision decided, not the variable.
 * `localhost` is a name, which `httpOrigin` lets through whatever the decision, so the refusal comes from the guarded
 * fetch's lookup.
 */
const handedDecision = [["Prometheus", "prometheus", PrometheusProvider]] as const;

/** A user only where the provider takes one with no password: the two InfluxDB types and S3 refuse that before any guard. */
const USERLESS: ReadonlySet<string> = new Set(["influxdb", "influxdb3", "s3"]);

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

for (const [name, type, Provider] of handedDecision) {
  for (const secure of [false, true]) {
    test(`${name} ${secure ? "TLS" : "plain HTTP"} keeps DNS policy refusals as configuration errors`, async () => {
      setEgressFlag(undefined);
      const server = await countingServer();
      try {
        const context: ProviderBuildContext = { egress: BLOCKS_PRIVATE_HOSTS };
        const failure = await Promise.resolve()
          .then(() => new Provider(connectionTo(type, "localhost", server.port, secure), {}, context).connect())
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(DatabaseConfigError);
        expect((failure as Error).message).toContain("blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS");
        expect(server.hits()).toBe(0);
      } finally {
        await server.close();
      }
    });
  }
}
