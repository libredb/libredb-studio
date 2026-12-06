/**
 * The endpoint an open resolves its connection into (src/connection.ts): the host and port dialled, whether TLS is on,
 * the name the server's certificate is checked against, the credential, and the lookup every socket is opened through.
 *
 * Two titles come from Studio's tests/unit/db/druid/http-transport.test.ts at the parent of the move (0ebdf19d0), where
 * the legacy transport read the connection itself: the default port and an explicit `disable`. The package's request
 * takes the resolved endpoint instead, so those facts are asserted on it here.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { LookupFunction } from "node:net";
import {
  DEFAULT_PORT,
  DRUID_NO_EGRESS_SERVICE,
  egressLookup,
  HOST_REQUIRED,
  resolveConnection,
} from "../../src/connection";
import { DruidConfigError } from "../../src/errors";

/** The refusal a run threw, or a failed expectation if it threw none. */
function refusal(run: () => unknown): DruidConfigError {
  try {
    run();
  } catch (caught) {
    expect(caught).toBeInstanceOf(DruidConfigError);
    return caught as DruidConfigError;
  }
  throw new Error("the resolution answered where it should have refused");
}

describe("the connection's endpoint", () => {
  test("defaults to the Router's port on localhost", () => {
    expect(resolveConnection({ connection: { host: "localhost" } })).toEqual({
      host: "localhost",
      port: DEFAULT_PORT,
      secure: false,
      identity: "localhost",
      tunnelled: false,
    });
    expect(DEFAULT_PORT).toBe(8888);
  });

  // The legacy provider's `validate()`: a host is the only requirement.
  test("requires a host", () => {
    expect(refusal(() => resolveConnection({ connection: { port: 8888 } })).message).toBe(HOST_REQUIRED);
    expect(refusal(() => resolveConnection({ connection: { host: "" } })).message).toBe("Druid requires a host");
  });

  test("uses TLS for every mode but disable", () => {
    for (const mode of ["require", "verify-system", "verify-ca", "verify-full"] as const) {
      expect(resolveConnection({ connection: { host: "druid.example.test" }, tls: { mode } }).secure).toBe(true);
    }
  });

  // The #264 lesson: the scheme must be able to turn TLS OFF as well as on, or a
  // connection that explicitly disables it still tries to handshake.
  test("keeps plain HTTP when SSL is explicitly disabled", () => {
    expect(resolveConnection({ connection: { host: "127.0.0.1" }, tls: { mode: "disable" } }).secure).toBe(false);
  });

  // Through an SSH tunnel the host and port are the tunnel's local forward, so the
  // certificate is checked against the far end it forwards to, never the forward.
  test("checks the certificate against the tunnel's far end, and against the host directly", () => {
    expect(
      resolveConnection({
        connection: { host: "127.0.0.1", port: 40123 },
        tls: { mode: "verify-full" },
        tunnelFarEnd: { host: "druid.internal.test", port: 8888 },
      }),
    ).toEqual({ host: "127.0.0.1", port: 40123, secure: true, identity: "druid.internal.test", tunnelled: true });
    expect(resolveConnection({ connection: { host: "[::1]" } }).identity).toBe("::1");
  });

  test("carries the credential of a named user, and none for a connection that names no user", () => {
    const password = randomUUID();

    expect(resolveConnection({ connection: { host: "h", user: "admin", password } })).toMatchObject({
      user: "admin",
      password,
    });
    expect(resolveConnection({ connection: { host: "h", user: "" } })).not.toHaveProperty("user");
  });

  test("refuses a field of the wrong type by name, never by its value", () => {
    expect(refusal(() => resolveConnection({ connection: { host: "h", port: "8888" } })).message).toBe(
      "The Druid connection's port is not a number",
    );
    expect(refusal(() => resolveConnection({ connection: { host: "h", user: 7 } })).message).toBe(
      "The Druid connection's user is not text",
    );
  });
});

describe("the egress lookup", () => {
  test("a request with no egress service is refused by name before any socket", () => {
    expect(refusal(() => egressLookup({})).message).toBe(DRUID_NO_EGRESS_SERVICE);
  });

  test("every host is resolved through the lookup the egress service answers", () => {
    const asked: string[] = [];
    const answer = (() => undefined) as unknown as LookupFunction;

    const lookup = egressLookup({
      socketEgress: {
        lookup: (host) => {
          asked.push(host);
          return answer;
        },
      },
    });

    expect(lookup("druid.example.test")).toBe(answer);
    expect(asked).toEqual(["druid.example.test"]);
  });
});
