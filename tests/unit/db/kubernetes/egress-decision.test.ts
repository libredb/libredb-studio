/**
 * Kubernetes' rows of describe "what the provider docs of InfluxDB, InfluxDB 3 and Kubernetes say about egress (FND-2
 * slice 2b-3a)", split out of the shared test tests/security/provider-egress-decision.test.ts under the same describe
 * name and titles: its member of the loopback table and the link-local table, whose one member it is, with their
 * inputs and assertions kept, and the file's `countingServer` and `factoryConnect` copied with the comment of the TLS
 * clause. The rule over every guarded engine, and InfluxDB's and InfluxDB 3's rows under the describe "what the provider
 * docs of InfluxDB and InfluxDB 3 say about egress (FND-2 slice 2b-3a)", stay in that file. Kubernetes' switch ports or
 * removes tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { BLOCKED_HOST, LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import type { DatabaseConnection } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(original);
});

/**
 * A local HTTP server on 127.0.0.1 that counts the requests it receives, with a twin on ::1 at the same port counting
 * into the same record, so a request to the name localhost reaches it whichever family the name resolves to first.
 */
async function countingServer(): Promise<{ port: number; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const handler = (_request: unknown, response: { end: (body: string) => void }) => {
    hits += 1;
    response.end("unexpected request");
  };
  const listen = (server: Server, port: number, host: string) =>
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.removeListener("error", reject);
        resolve((server.address() as AddressInfo).port);
      });
    });
  const close = (server: Server) =>
    new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });
  for (let attempt = 1; ; attempt += 1) {
    const v4 = createServer(handler);
    // oxlint-disable-next-line no-await-in-loop -- each attempt needs the previous one's port to be closed or kept
    const port = await listen(v4, 0, "127.0.0.1");
    const v6 = createServer(handler);
    // oxlint-disable-next-line no-await-in-loop -- the twin takes the port the line above was given
    const refused = await listen(v6, port, "::1").then(
      () => null,
      (error: NodeJS.ErrnoException) => error,
    );
    if (refused === null) {
      return { port, hits: () => hits, close: () => Promise.all([close(v4), close(v6)]).then(() => undefined) };
    }
    // oxlint-disable-next-line no-await-in-loop -- the next attempt starts after this port is released
    await close(v4);
    if (refused.code !== "EADDRINUSE" || attempt === 10) throw refused;
  }
}

/** Builds `type` at `host` through the factory and connects, resolving to the error connect() rejected with, or null. */
async function factoryConnect(type: DatabaseType, host: string, port: number): Promise<unknown> {
  const connection: DatabaseConnection = {
    id: `egress-n4-${type}`,
    name: `egress n4 ${type}`,
    type,
    host,
    port,
    // A short deadline, so a refusal that regressed fails inside the test's time budget instead of waiting out the
    // default one.
    queryTimeout: 1500,
    createdAt: new Date(),
    // Kubernetes over TLS, so its own refusal of plain HTTP to a loopback host never comes first and no
    // KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT is written.
    ...(type === "kubernetes" ? { ssl: { mode: "verify-full" as const } } : {}),
    // Databend with a user and Firestore with a valid project id, so the guard is the first refusal on both.
    ...(type === "databend" ? { user: "tester" } : {}),
    ...(type === "firestore" ? { database: "demo-project" } : {}),
  };
  return createDatabaseProvider(connection)
    .then((provider) => provider.connect())
    .then(
      () => null,
      (error: unknown) => error,
    );
}

/** Kubernetes, the member of the shared file's loopback table moved here. */
const KUBERNETES: readonly DatabaseType[] = ["kubernetes"];

describe("what the provider docs of InfluxDB, InfluxDB 3 and Kubernetes say about egress (FND-2 slice 2b-3a)", () => {
  test.each(KUBERNETES.flatMap((type) => ["127.0.0.1", "localhost"].map((host) => [type, host] as const)))(
    "%s built by createDatabaseProvider with DB_HTTP_BLOCK_PRIVATE_HOSTS true refuses %s before any request with the guard's sentence",
    async (type, host) => {
      setEgressFlag("true");
      const server = await countingServer();
      try {
        const failure = await factoryConnect(type, host, server.port);
        expect(failure).toBeInstanceOf(DatabaseConfigError);
        expect((failure as Error).message).toBe(BLOCKED_HOST);
        expect(server.hits()).toBe(0);
      } finally {
        await server.close();
      }
    },
  );

  // Unset, the link-local rule refuses with its own sentence; true, the blocking decision refuses first with the guard's.
  test.each(
    (["kubernetes"] as const).flatMap((type) =>
      ["169.254.169.254", "[fe80::1]", "[fd00:ec2::254]"].flatMap((host) => [
        [type, host, "unset", undefined, LINK_LOCAL_HOST] as const,
        [type, host, "true", "true", BLOCKED_HOST] as const,
      ]),
    ),
  )(
    "%s built by createDatabaseProvider never reaches the link-local literal %s with DB_HTTP_BLOCK_PRIVATE_HOSTS %s",
    async (type, host, _label, flag, sentence) => {
      setEgressFlag(flag);
      const failure = await factoryConnect(type, host, 6443);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(sentence);
    },
  );
});
