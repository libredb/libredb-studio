/**
 * `providerConnection`, the connection a provider is built from (FND-2, docs/SECURITY.md control 3.41).
 *
 * Core decides and opens the SSH tunnel with the record's tunnel fields, so the provider is handed the record without
 * its `sshTunnel` and with the tunnel's route under `TUNNEL_ROUTE` (slice 5b). What stays here are its refusals of a
 * record or a tunnel that is not plain data, which it makes before reading any engine's record.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseConfigError } from "@/lib/db/errors";
import { assertTunnelRecordIsPlainData, providerConnection } from "@/lib/db/provider-connection";
import type { DatabaseConnection } from "@/lib/db/types";
import { type WithLiteralSeedFile, type WithTunnelFarEnd, type WithTunnelRoute } from "@/lib/types";

const TUNNEL_MARKER_ONE = "not-a-real-tunnel-marker-7f3a";
const TUNNEL_MARKER_TWO = "not-a-real-tunnel-marker-91c2";
const TUNNEL_MARKER_THREE = "not-a-real-tunnel-marker-5d0e";
const CLIENT_MARKER = "not-a-real-client-marker-0a9f";
const BASTION_FINGERPRINT = "SHA256:bm90LWEtcmVhbC1iYXN0aW9uLWZpbmdlcnByaW50";

type MarkedConnection = DatabaseConnection & WithTunnelFarEnd & WithLiteralSeedFile & WithTunnelRoute;

/** A record whose tunnel holds all nine fields, a marker in each secret one; no case reads its engine's record. */
function record(overrides: Record<string, unknown> = {}): MarkedConnection {
  return {
    id: "fnd2",
    name: "fnd2",
    type: "libredb",
    host: "db.internal",
    port: 5432,
    database: "app",
    createdAt: new Date(0),
    ssl: { mode: "verify-full", clientKey: CLIENT_MARKER },
    sshTunnel: {
      enabled: true,
      host: "bastion.example",
      port: 22,
      username: "jump",
      authMethod: "privateKey",
      password: TUNNEL_MARKER_ONE,
      privateKey: TUNNEL_MARKER_TWO,
      passphrase: TUNNEL_MARKER_THREE,
      hostKeyFingerprint: BASTION_FINGERPRINT,
    },
    ...overrides,
  } as MarkedConnection;
}

const PLAIN_DATA_REFUSAL = "A connection must be a plain object of data fields; no provider was built.";

/** `providerConnection` refuses `given` by naming its `sshTunnel`, and quotes none of the tunnel's values. */
function expectTunnelRefused(given: DatabaseConnection): void {
  const refusal = refusalOf(given);
  expect(refusal.message).toBe(
    "The connection's sshTunnel must be a plain object of data fields; no provider was built.",
  );
}

/** `providerConnection` refuses `given` by naming the connection, and quotes none of its values. */
function expectConnectionRefused(given: unknown): void {
  const refusal = refusalOf(given as DatabaseConnection);
  expect(refusal.message).toBe(
    "A connection with an sshTunnel must be a plain object of data fields; no provider was built.",
  );
}

function refusalOf(given: DatabaseConnection): DatabaseConfigError {
  let caught: unknown;
  try {
    providerConnection(given);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DatabaseConfigError);
  const refusal = caught as DatabaseConfigError;
  expect(refusal.message).not.toContain(TUNNEL_MARKER_ONE);
  return refusal;
}

describe("providerConnection, the connection a provider is built from (FND-2)", () => {
  // The cases of the copy itself (the received fields, the route under core's marker, the markers kept and dropped,
  // the seal framed on the copy, the seed-only and read-roots rows) left with the last legacy engine's move into its
  // provider package (#3182): `providerConnection` builds only a legacy provider's connection (`openLegacyEngine`), and
  // `providerFields` reads a legacy record, which no engine has now; the legacy open goes with PP398. Its refusals of
  // a record that is not plain data run before any record is read, so they stay here.

  test.each([
    ["a string", "on"],
    ["a number", 5],
    ["a boolean", true],
    ["an array", [{ enabled: true, host: "bastion.example", port: 22, password: TUNNEL_MARKER_ONE }]],
    ["a function", () => TUNNEL_MARKER_ONE],
  ])("refuses by name a record whose sshTunnel is %s, never quoting it", (_case, sshTunnel) => {
    expectTunnelRefused(record({ sshTunnel }));
  });

  test("refuses a tunnel whose public field is an accessor: a copy drops a prototype getter and reads an own one once", () => {
    class Tunnel {
      host = "bastion.example";
      port = 22;
      username = "jump";
      password = TUNNEL_MARKER_ONE;
      get enabled(): boolean {
        return true;
      }
    }
    expectTunnelRefused(record({ sshTunnel: new Tunnel() }));
    const ownGetter = { host: "bastion.example", password: TUNNEL_MARKER_ONE };
    Object.defineProperty(ownGetter, "enabled", { get: () => true, enumerable: true });
    expectTunnelRefused(record({ sshTunnel: ownGetter }));
  });

  test("refuses a tunnel with a field that is not enumerable", () => {
    const tunnel = { enabled: true, host: "bastion.example", password: TUNNEL_MARKER_ONE };
    Object.defineProperty(tunnel, "port", { value: 22, enumerable: false });
    expectTunnelRefused(record({ sshTunnel: tunnel }));
  });

  test("refuses a record with a tunnel whose own fields a copy would drop, and refuses it without one too", () => {
    // A copy loses a prototype getter, so `readOnly` would reach the provider as undefined.
    class Connection {
      id = "fnd2";
      name = "fnd2";
      type = "libredb" as const;
      host = "db.internal";
      port = 5432;
      createdAt = new Date(0);
      sshTunnel: unknown;
      constructor(sshTunnel: unknown) {
        this.sshTunnel = sshTunnel;
      }
      get readOnly(): boolean {
        return true;
      }
    }
    expectConnectionRefused(new Connection({ enabled: false, host: "bastion.example", password: TUNNEL_MARKER_ONE }));
    const withoutTunnel = new Connection(undefined) as unknown as DatabaseConnection;
    expect(() => providerConnection(withoutTunnel)).toThrow(PLAIN_DATA_REFUSAL);

    const hidden = record();
    Object.defineProperty(hidden, "readOnly", { value: true, enumerable: false });
    expectConnectionRefused(hidden);

    const accessor = record();
    Object.defineProperty(accessor, "readOnly", { get: () => true, enumerable: true });
    expectConnectionRefused(accessor);
  });

  test("assertTunnelRecordIsPlainData passes a record without a tunnel whatever its shape, and refuses as providerConnection does", () => {
    class Connection {
      type = "libredb" as const;
      sshTunnel: unknown;
      constructor(sshTunnel: unknown) {
        this.sshTunnel = sshTunnel;
      }
    }
    expect(() =>
      assertTunnelRecordIsPlainData(new Connection(undefined) as unknown as DatabaseConnection),
    ).not.toThrow();
    expect(() => assertTunnelRecordIsPlainData(new Connection(null) as unknown as DatabaseConnection)).not.toThrow();
    expect(() => assertTunnelRecordIsPlainData(record())).not.toThrow();
    expect(() => assertTunnelRecordIsPlainData(record({ sshTunnel: "on" }))).toThrow(
      "The connection's sshTunnel must be a plain object of data fields; no provider was built.",
    );
    expect(() =>
      assertTunnelRecordIsPlainData(new Connection({ enabled: true }) as unknown as DatabaseConnection),
    ).toThrow("A connection with an sshTunnel must be a plain object of data fields; no provider was built.");
  });

  test("refuses a record that is not plain data, with or without a tunnel, quoting no value", () => {
    const marker = crypto.randomUUID();
    class Connection {
      id = "fnd2";
      name = "fnd2";
      type = "libredb" as const;
      password = marker;
    }
    const inherited = Object.assign(Object.create({ readOnly: true }) as object, record({ sshTunnel: undefined }));
    const accessor = record({ sshTunnel: undefined });
    Object.defineProperty(accessor, "password", { get: () => marker, enumerable: true });
    const hidden = record({ sshTunnel: null });
    Object.defineProperty(hidden, "readOnly", { value: true, enumerable: false });
    for (const given of [new Connection(), inherited, accessor, hidden]) {
      let caught: unknown;
      try {
        providerConnection(given as DatabaseConnection);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DatabaseConfigError);
      expect((caught as Error).message).toBe(PLAIN_DATA_REFUSAL);
      expect((caught as Error).message).not.toContain(marker);
    }
  });
});
