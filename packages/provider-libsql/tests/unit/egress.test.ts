/**
 * libSQL dials only through the egress service its call is handed, in process under Bun (`dial-runtimes.test.ts`
 * holds the same on Node).
 *
 * Ported by title from Studio's legacy suite (tests/unit/db/libsql/egress.test.ts at the parent of the move), where the
 * provider took core's egress decision and its guarded `fetch` refused a server at `localhost` with a configuration
 * error, sending nothing. In the package the rule is Studio's socket egress service, which the host hands every call:
 * its refusal reaches the open as the very object it raised, on plain HTTP and over TLS, and the version read passes
 * it on as well, never reading it as a deployment that publishes no version. An open handed no service dials nothing.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { LookupFunction } from "node:net";
import { libsqlProviderImpl, LIBSQL_NO_EGRESS_SERVICE } from "../../src/provider";
import { LibSQLHranaTransport } from "../../src/hrana-transport";
import { type HranaServer, int, result, startHranaServer } from "../helpers/hrana-server";
import { openContext, refusalOf, rejection } from "../helpers/served";

let server: HranaServer;

beforeAll(async () => {
  server = await startHranaServer(() => result([["1", null]], [[int(1)]]));
});

afterAll(async () => {
  await server.close();
});

/** A stand-in egress service that refuses every host it is asked for, by throwing its own error. */
class StandInRefusal extends Error {
  override readonly name = "StandInRefusal";
}

function refusing(): { readonly lookup: (host: string) => LookupFunction } {
  return {
    lookup: (host) => {
      throw new StandInRefusal(`refused ${host}`);
    },
  };
}

for (const secure of [false, true]) {
  test(`${secure ? "TLS" : "plain HTTP"} keeps the egress service's refusal as the very object it raised`, async () => {
    server.received.length = 0;
    const ctx = {
      ...openContext(server.port, {
        connection: { host: "localhost" },
        ...(secure ? { tls: { mode: "require" } } : {}),
      }),
      socketEgress: refusing(),
    };

    const failure = await rejection(libsqlProviderImpl().open(ctx as never));

    expect(failure).toBeInstanceOf(StandInRefusal);
    expect((failure as Error).message).toBe("refused localhost");
    expect(server.received).toEqual([]);
  });
}

test("an open handed no egress service is refused before anything is sent", async () => {
  server.received.length = 0;
  // The context another host or a test builds with no egress service.
  const ctx = { ...openContext(server.port), socketEgress: undefined };

  expect(refusalOf(await rejection(libsqlProviderImpl().open(ctx)))).toEqual({
    kind: "config",
    message: LIBSQL_NO_EGRESS_SERVICE,
  });
  expect(server.received).toEqual([]);
});

test("version discovery also reports the egress service's refusal, which its lookup hands the socket", async () => {
  const refusal = new StandInRefusal("refused the answer for localhost");
  const transport = new LibSQLHranaTransport({
    host: "localhost",
    port: server.port,
    secure: false,
    identity: "localhost",
    lookup: () =>
      ((_hostname: string, _options: unknown, callback: (error: Error) => void) => callback(refusal)) as never,
  });

  await expect(transport.serverVersion(AbortSignal.timeout(5_000))).rejects.toBe(refusal);
  transport.close();
});
