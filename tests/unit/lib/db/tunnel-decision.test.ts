/**
 * `decideTunnel`, the one decision core takes about a connection's SSH tunnel (FND-2 slice 5), and the engine record's
 * `grants.sshTunnel` it reads, which for a shipped engine is its legacy row of the grant register, and the rules a
 * tunnel's far end meets before it forwards: the host form rule and the egress policy's always-on link-local refusal,
 * on every engine granted a tunnel, legacy or a planted package's.
 *
 * Every expected sentence and every refused engine below is written out by hand, never derived from the module under
 * test, so a change to what core refuses, or to the words it refuses with, fails here by name.
 */
import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { DatabaseConfigError } from "@/lib/db/errors";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { decideTunnel as decideWithRecord } from "@/lib/db/tunnel-decision";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import { randomUUID } from "node:crypto";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { legacyRegisterTable } from "../../../helpers/legacy-register";
import { admittedFor, admittedManifest, packageRow, withHostEndpoint } from "../../../helpers/package-catalog";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds, shippedEngines } from "../../../helpers/shipped-engines";

const sshTunnel = legacyRegisterTable("sshTunnel");

/** The legacy engines whose declaration offers no SSH tunnel, read from the committed JSON. */
const REFUSED_ENGINES: readonly DatabaseType[] = shippedEngines()
  .filter(({ layout, declaration }) => layout === "legacy" && !declaration.connection.sshTunnel.offered)
  .map(({ id }) => id as DatabaseType);

const UNOPENABLE =
  "This connection's SSH tunnel is on, but the connection names no Host and Port for the tunnel to forward to, so no tunnel was opened and nothing was sent. Fill in Host and Port, or turn the tunnel off.";

/** A record of `type` whose tunnel is on and well formed, with a host and a port to forward to. */
function tunnelled(type: DatabaseType = "libredb", tunnel: Record<string, unknown> = {}): DatabaseConnection {
  return {
    id: "fnd2-s5",
    name: "fnd2-s5",
    type,
    host: "db.internal",
    port: 5432,
    createdAt: new Date(0),
    sshTunnel: {
      enabled: true,
      host: "bastion.example",
      port: 22,
      username: "jump",
      authMethod: "password",
      ...tunnel,
    },
  } as DatabaseConnection;
}

/**
 * `decideTunnel`'s answer for `connection`, read with `record`, by default its engine's legacy record, as the factory
 * reads it.
 */
function decide(
  connection: DatabaseConnection,
  record = LEGACY_ENGINES.get(connection.type) as EngineRecord,
): ReturnType<typeof decideWithRecord> {
  return decideWithRecord(connection, record);
}

/** `decideTunnel`'s answer as one word, `none` or `open`. */
function decideTunnel(connection: DatabaseConnection, record?: EngineRecord): "none" | "open" {
  return decide(connection, record).open ? "open" : "none";
}

/** The `DatabaseConfigError` `decideTunnel` refuses `connection` with, read with `record` when one is named. */
function refusalOf(connection: DatabaseConnection, record?: EngineRecord): DatabaseConfigError {
  try {
    decideTunnel(connection, record);
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    return error as DatabaseConfigError;
  }
  throw new Error("decideTunnel answered instead of refusing");
}

/**
 * The embedded store's legacy record with its tunnel grant replaced by `sentence`, frozen: a crafted record whose row
 * refuses, or, with null, one granted a tunnel, the legacy stand-in since PostgreSQL's move into its provider package
 * (#3177), as no networked legacy engine is left free to stand in.
 */
function refusing(sentence: string | null): EngineRecord {
  const record = LEGACY_ENGINES.get("libredb") as EngineRecord;
  return Object.freeze({ ...record, grants: Object.freeze({ ...record.grants, sshTunnel: sentence }) });
}

/** A legacy record granted a tunnel: the embedded store's, crafted so. */
const OFFERING = refusing(null);

describe("decideTunnel, the one decision core takes about a record's SSH tunnel (FND-2 slice 5)", () => {
  test("answers none for a connection without a tunnel object", () => {
    const without = { ...tunnelled(), sshTunnel: undefined };
    expect(decideTunnel(without)).toBe("none");
    expect(decideTunnel({ ...without, sshTunnel: null } as unknown as DatabaseConnection)).toBe("none");
  });

  test("answers none for a tunnel that is off, on every engine", () => {
    for (const type of SHIPPED_DATABASE_TYPES) {
      for (const enabled of [false, null, undefined]) {
        expect(decideTunnel(tunnelled(type, { enabled }))).toBe("none");
        expect(decideTunnel({ ...tunnelled(type, { enabled }), host: undefined, port: undefined })).toBe("none");
      }
    }
  });

  test("answers open for a well-formed tunnel that is on, with a host and a port", () => {
    const connection = tunnelled();
    expect(decide(connection, OFFERING)).toEqual({
      open: true,
      tunnel: connection.sshTunnel!,
      host: "db.internal",
      port: 5432,
    });
    // The record's own tunnel, secrets included, is what core dials with.
    expect((decide(connection, OFFERING) as { tunnel: unknown }).tunnel).toBe(connection.sshTunnel);
    expect(decideTunnel(tunnelled("libredb", { authMethod: "privateKey", port: 65535 }), OFFERING)).toBe("open");
    expect(decideTunnel(tunnelled("libredb", { port: 1 }), OFFERING)).toBe("open");
  });

  test.each([["yes"], [1], [{}], [0], ["true"]])("refuses an enabled of %p by name", (enabled) => {
    const refusal = refusalOf(tunnelled("libredb", { enabled }));
    expect(refusal.message).toBe("The connection's sshTunnel.enabled must be true or false; nothing was sent.");
    expect(refusal.provider).toBe("libredb");
  });

  test.each([
    ["host", { enabled: false, host: undefined }, "The connection's sshTunnel.host must be text; nothing was sent."],
    [
      "host",
      { enabled: undefined, host: undefined, username: undefined },
      "The connection's sshTunnel.host must be text; nothing was sent.",
    ],
    ["host", { enabled: false, host: 7 }, "The connection's sshTunnel.host must be text; nothing was sent."],
    ["username", { username: 7 }, "The connection's sshTunnel.username must be text; nothing was sent."],
    [
      "username",
      { enabled: false, username: undefined },
      "The connection's sshTunnel.username must be text; nothing was sent.",
    ],
    [
      "host",
      { host: "" },
      "The connection's sshTunnel.host must be the bastion's host name or address; nothing was sent.",
    ],
    [
      "port",
      { port: "22" },
      "The connection's sshTunnel.port must be a whole number from 1 to 65535; nothing was sent.",
    ],
    ["port", { port: 0 }, "The connection's sshTunnel.port must be a whole number from 1 to 65535; nothing was sent."],
    [
      "port",
      { port: 70000 },
      "The connection's sshTunnel.port must be a whole number from 1 to 65535; nothing was sent.",
    ],
    [
      "port",
      { port: 2.5 },
      "The connection's sshTunnel.port must be a whole number from 1 to 65535; nothing was sent.",
    ],
    [
      "port",
      { port: null },
      "The connection's sshTunnel.port must be a whole number from 1 to 65535; nothing was sent.",
    ],
    [
      "authMethod",
      { authMethod: "key" },
      "The connection's sshTunnel.authMethod must be password or privateKey; nothing was sent.",
    ],
    [
      "authMethod",
      { authMethod: undefined },
      "The connection's sshTunnel.authMethod must be password or privateKey; nothing was sent.",
    ],
  ])("refuses a tunnel whose %s is malformed (%p) by name", (_field, tunnel, sentence) => {
    expect(refusalOf(tunnelled("libredb", tunnel)).message).toBe(sentence);
  });

  test("a tunnel that is off is not checked past the fields its route frames", () => {
    expect(decideTunnel(tunnelled("libredb", { enabled: false, port: "22", authMethod: "key" }))).toBe("none");
    expect(decideTunnel(tunnelled("libredb", { enabled: false, host: "" }))).toBe("none");
  });

  test("dials the bastion's 22 when the tunnel names no port", () => {
    expect(decideTunnel(tunnelled("libredb", { port: undefined }), OFFERING)).toBe("open");
  });

  test("refuses a tunnel that is on and names no host or port to forward to", () => {
    expect(refusalOf({ ...tunnelled(), port: undefined }, OFFERING).message).toBe(UNOPENABLE);
    expect(refusalOf({ ...tunnelled(), host: undefined }, OFFERING).message).toBe(UNOPENABLE);
    expect(refusalOf({ ...tunnelled(), host: "" }, OFFERING).message).toBe(UNOPENABLE);
    const fromString = { ...tunnelled("libredb"), host: undefined, port: undefined, connectionString: "acme://x" };
    expect(refusalOf(fromString, OFFERING).message).toBe(UNOPENABLE);
    expect(refusalOf(fromString, OFFERING).provider).toBe("libredb");
  });

  test("refuses a tunnel that is not plain data first, as slice 1 does", () => {
    const tunnel = Object.create({ enabled: "yes" }) as Record<string, unknown>;
    const refusal = refusalOf({ ...tunnelled(), sshTunnel: tunnel } as unknown as DatabaseConnection);
    expect(refusal.message).toBe(
      "The connection's sshTunnel must be a plain object of data fields; no provider was built.",
    );
  });

  test("a malformed tunnel is refused before the engine's row, and the row before an unopenable record", () => {
    const sentence = `acme tunnel refusal ${crypto.randomUUID()}`;
    expect(refusalOf(tunnelled("libredb", { enabled: "yes" }), refusing(sentence)).message).toBe(
      "The connection's sshTunnel.enabled must be true or false; nothing was sent.",
    );
    expect(refusalOf({ ...tunnelled("libredb"), host: undefined, port: undefined }, refusing(sentence)).message).toBe(
      sentence,
    );
  });

  test.each([...SHIPPED_DATABASE_TYPES])(
    "%s: a tunnel that is on is refused exactly when its row names a reason",
    (type) => {
      if (REFUSED_ENGINES.includes(type)) {
        const refusal = refusalOf(tunnelled(type));
        expect(refusal.message).toBe(sshTunnel[type] as string);
        expect(refusal.provider).toBe(type);
      } else {
        expect(decideTunnel(tunnelled(type))).toBe("open");
      }
    },
  );

  test("the row refuses exactly the legacy engines whose declaration offers no tunnel", () => {
    // Vacuity over every shipped engine: some declarations offer no tunnel, and not every one.
    const refusing = shippedEngines().filter(({ declaration }) => !declaration.connection.sshTunnel.offered);
    expect(refusing.length).toBeGreaterThan(0);
    expect(refusing.length).toBeLessThan(shippedEngines().length);
    const refused = SHIPPED_DATABASE_TYPES.filter((type) => sshTunnel[type] !== null);
    expect<readonly string[]>([...refused].sort()).toEqual([...REFUSED_ENGINES].sort());
  });

  test("each refused engine's sentence is the one its census writes out as users read it", () => {
    const refusing = legacyEngineIds().filter((id) => censusOf(id).sshTunnelRefusal !== null);
    expect(refusing.length).toBeGreaterThan(0);
    for (const id of legacyEngineIds()) {
      expect({ id, refusal: sshTunnel[id] }).toEqual({ id, refusal: censusOf(id).sshTunnelRefusal });
    }
  });

  test("no refusal quotes a value", () => {
    const marker = () => `marker-${crypto.randomUUID()}`;
    const cases: [DatabaseConnection, EngineRecord?][] = [
      [tunnelled("libredb", { enabled: marker() })],
      [tunnelled("libredb", { port: marker(), host: marker(), username: marker(), password: marker() })],
      [tunnelled("libredb", { authMethod: marker(), privateKey: marker(), passphrase: marker() })],
      [{ ...tunnelled("libredb", { host: marker(), username: marker() }), port: undefined }],
      [
        tunnelled("libredb", { host: marker(), username: marker(), password: marker() }),
        refusing(`acme tunnel refusal ${crypto.randomUUID()}`),
      ],
    ];
    for (const [connection, record] of cases) {
      const values = Object.values(connection.sshTunnel as unknown as Record<string, unknown>).filter(
        (value): value is string => typeof value === "string" && value.startsWith("marker-"),
      );
      expect(values.length).toBeGreaterThan(0);
      const message = refusalOf(connection, record).message;
      for (const value of values) expect(message).not.toContain(value);
    }
  });

  test("never writes to the record", () => {
    const connection = tunnelled();
    const frozen = Object.freeze({ ...connection, sshTunnel: Object.freeze({ ...connection.sshTunnel }) });
    expect(decideTunnel(frozen as DatabaseConnection, OFFERING)).toBe("open");
    const before = JSON.stringify(connection);
    decideTunnel(connection, OFFERING);
    expect(JSON.stringify(connection)).toBe(before);
  });
});

describe("decideTunnel for a package engine whose host is an endpoint URL", () => {
  const NOT_AN_ENDPOINT =
    "Invalid host: expected an endpoint URL of the form scheme://host:port/path, of a scheme this connection type takes";
  const INVALID_HOST = "Invalid host: expected a hostname, an IPv4 address or an IPv6 address";
  const endpointPkg = admittedFor("acme-endpoint-tunnel", admittedManifest("acmeendpoint", withHostEndpoint()));
  const barePkg = admittedFor("acme-bare-tunnel", admittedManifest("acmebare"));
  const catalog = composeServerCatalog(
    [endpointPkg, barePkg],
    [],
    STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(endpointPkg, "acmeendpoint", { sshTunnel: null }),
      packageRow(barePkg, "acmebare", { sshTunnel: null }),
    ]),
  );
  const ENDPOINT = catalog.engines.get("acmeendpoint") as EngineRecord;
  const BARE = catalog.engines.get("acmebare") as EngineRecord;
  /** A connection of `type` whose tunnel is on, with `fields` in place of the host and port `tunnelled` writes. */
  const on = (type: string, fields: Record<string, unknown>, tunnel: Record<string, unknown> = {}) => {
    const connection: Record<string, unknown> = { ...tunnelled("libredb", tunnel), type };
    delete connection.host;
    delete connection.port;
    return { ...connection, ...fields } as unknown as DatabaseConnection;
  };

  test("a tunnel that is on for an engine whose host is an endpoint URL forwards to the URL's host and port, an IPv6 host without brackets, and a URL the reader refuses is refused before any dial", () => {
    const decided = (fields: Record<string, unknown>) => decide(on(ENDPOINT.id, fields), ENDPOINT);
    const forwardOf = (fields: Record<string, unknown>) => {
      const decision = decided(fields);
      return decision.open ? { host: decision.host, port: decision.port } : null;
    };

    expect(forwardOf({ host: "acme.tcp://plc.example.net:4841/milo" })).toEqual({
      host: "plc.example.net",
      port: 4841,
    });
    expect(forwardOf({ host: "acme.tcp://PLC.example.net/milo" })).toEqual({ host: "plc.example.net", port: 4840 });
    expect(forwardOf({ host: "acme.tcp://[::1]/x" })).toEqual({ host: "::1", port: 4840 });
    // A port on the connection is not read: the URL names the far end's.
    expect(forwardOf({ host: "acme.tcp://plc.example.net/milo", port: 9999 })).toEqual({
      host: "plc.example.net",
      port: 4840,
    });

    const marker = randomUUID();
    for (const [host, sentence] of [
      [`plc-${marker}.example.net`, NOT_AN_ENDPOINT],
      [`acme.tcp://plc.example.net:4840/?token=${marker}`, NOT_AN_ENDPOINT],
      ["acme.tcp://127.1/milo", INVALID_HOST],
    ] as const) {
      const refused = refusalOf(on(ENDPOINT.id, { host }), ENDPOINT);
      expect({ host, message: refused.message, provider: refused.provider }).toEqual({
        host,
        message: sentence,
        provider: undefined,
      });
      expect(refused.message).not.toContain(marker);
    }
    for (const fields of [{}, { host: "" }]) {
      expect(refusalOf(on(ENDPOINT.id, fields), ENDPOINT).message).toBe(UNOPENABLE);
    }
    // A tunnel that is off answers none whatever the host holds.
    expect(decideTunnel(on(ENDPOINT.id, { host: "not a URL" }, { enabled: false }), ENDPOINT)).toBe("none");

    // An engine that states no host endpoint still forwards to the connection's host and port as typed.
    expect(decide(on(BARE.id, { host: "db.internal", port: 5432 }), BARE)).toMatchObject({
      open: true,
      host: "db.internal",
      port: 5432,
    });

    const connection = on(ENDPOINT.id, { host: "acme.tcp://plc.example.net:4841/milo" });
    const before = JSON.stringify(connection);
    decide(Object.freeze(connection), ENDPOINT);
    expect(JSON.stringify(connection)).toBe(before);
  });
});

describe("a tunnel's far end meets the egress policy's always-on rules before it forwards", () => {
  const LINK_LOCAL_HOST =
    "Invalid host: this connection never reaches a link-local address or AWS's IPv6 instance metadata address, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says";
  const INVALID_HOST = "Invalid host: expected a hostname, an IPv4 address or an IPv6 address";
  const barePkg = admittedFor("acme-far-end-tunnel", admittedManifest("acmefarend"));
  const endpointPkg = admittedFor(
    "acme-far-end-endpoint-tunnel",
    admittedManifest("acmefarendpoint", withHostEndpoint()),
  );
  const catalog = composeServerCatalog(
    [barePkg, endpointPkg],
    [],
    STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(barePkg, "acmefarend", { sshTunnel: null }),
      packageRow(endpointPkg, "acmefarendpoint", { sshTunnel: null }),
    ]),
  );
  const PACKAGE = catalog.engines.get("acmefarend") as EngineRecord;
  const ENDPOINT = catalog.engines.get("acmefarendpoint") as EngineRecord;

  /**
   * A legacy record granted a tunnel, with the provider its refusals name: LibreDB's, crafted to be granted one, since no
   * legacy engine granted a tunnel is left once PostgreSQL moved into its provider package (#3177). The far end check
   * reads the record's grant, so the crafted one is what it answers from.
   */
  const LIBREDB = LEGACY_ENGINES.get("libredb") as EngineRecord;
  const GRANTED_LEGACY: readonly (readonly [EngineRecord, DatabaseType | undefined])[] = [
    [Object.freeze({ ...LIBREDB, grants: Object.freeze({ ...LIBREDB.grants, sshTunnel: null }) }), "libredb"],
  ];
  /** Each record below granted a tunnel: every legacy one, and a planted package's, whose refusals name no provider. */
  const GRANTED: readonly (readonly [EngineRecord, DatabaseType | undefined])[] = [
    ...GRANTED_LEGACY,
    [PACKAGE, undefined],
  ];

  /** A connection of `record`'s engine whose tunnel is on, forwarding to `host` at 5432. */
  const toFarEnd = (record: EngineRecord, host: string, tunnel: Record<string, unknown> = {}): DatabaseConnection =>
    ({ ...tunnelled("libredb", tunnel), type: record.id, host }) as unknown as DatabaseConnection;

  const LINK_LOCAL_LITERALS = [
    "169.254.169.254",
    "169.254.0.1",
    "fe80::1",
    "[fe80::1]",
    "FE80::1",
    "fd00:ec2::254",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
  ] as const;

  test("refuses a far end that is a link-local or metadata literal on every engine granted a tunnel, in the direct dial's sentence", () => {
    // Vacuity: a legacy record granted a tunnel is read, and the planted package is one more.
    expect(GRANTED_LEGACY.length).toBeGreaterThan(0);
    for (const [record, provider] of GRANTED) {
      for (const host of LINK_LOCAL_LITERALS) {
        const refused = refusalOf(toFarEnd(record, host), record);
        expect({ engine: record.id, host, message: refused.message, provider: refused.provider }).toEqual({
          engine: record.id,
          host,
          message: LINK_LOCAL_HOST,
          provider,
        });
      }
    }
  });

  test("refuses a far end outside the host form before any forward, in the host rule's sentence", () => {
    for (const [record] of GRANTED) {
      for (const host of [
        "167772161",
        "0x0a000001",
        "10.1",
        "010.0.0.1",
        "fd12:3456::1%eth0",
        "db internal",
        "db.internal/x",
        "-db.internal",
      ]) {
        const refused = refusalOf(toFarEnd(record, host), record);
        expect({ engine: record.id, host, message: refused.message, provider: refused.provider }).toEqual({
          engine: record.id,
          host,
          message: INVALID_HOST,
          provider: undefined,
        });
      }
    }
  });

  test("admits every far end the always-on rules admit, as written", () => {
    for (const [record] of GRANTED) {
      for (const host of [
        "db.internal",
        "db.internal.",
        "orders_db",
        "DB.Internal",
        "10.0.0.5",
        "127.0.0.1",
        "::1",
        "[fd12:3456::1]",
      ]) {
        const connection = toFarEnd(record, host);
        expect(decide(connection, record)).toEqual({ open: true, tunnel: connection.sshTunnel!, host, port: 5432 });
      }
    }
  });

  test("reads an endpoint URL's host by the same rule", () => {
    const at = (host: string) =>
      ({ ...tunnelled("libredb"), type: ENDPOINT.id, host, port: undefined }) as unknown as DatabaseConnection;
    for (const host of [
      "acme.tcp://169.254.169.254:4841/milo",
      "acme.tcp://[fe80::1]/milo",
      "acme.tcp://[fd00:ec2::254]/milo",
      "acme.tcp://[::ffff:169.254.169.254]/milo",
    ]) {
      const refused = refusalOf(at(host), ENDPOINT);
      expect({ host, message: refused.message, provider: refused.provider }).toEqual({
        host,
        message: LINK_LOCAL_HOST,
        provider: undefined,
      });
    }
    expect(decide(at("acme.tcp://10.0.0.5:4841/milo"), ENDPOINT)).toMatchObject({ open: true, host: "10.0.0.5" });
  });

  test("a tunnel that is off is not held to it", () => {
    for (const [record] of GRANTED) {
      for (const host of ["169.254.169.254", "fe80::1", "167772161"]) {
        expect(decideTunnel(toFarEnd(record, host, { enabled: false }), record)).toBe("none");
        expect(decideTunnel({ ...toFarEnd(record, host), sshTunnel: undefined }, record)).toBe("none");
      }
    }
  });
});
