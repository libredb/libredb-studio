import { describe, it, expect, beforeAll, afterAll, setSystemTime } from "bun:test";
import { randomUUID } from "node:crypto";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { UnknownProviderError } from "@/lib/db/errors";
import { forgetServerCatalog, installServerCatalog, serverCatalogInstalled } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { unknownTypeSentence } from "@/lib/db/type-id";
import {
  filterByRoles,
  filterUnavailableByRoles,
  mergeDefaults,
  projectSeedConnection,
  projectUnavailableSeed,
  rolesMatch,
} from "@/lib/seed/connection-filter";
import { KUBERNETES_REVIEWED_ROLE } from "@/lib/seed/roles";
import type { SeedConnection, SeedDefaults, UnavailableSeedEntry } from "@/lib/seed/types";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile,
  packageRow,
  withCatalog,
  withEngineRecord,
  SASL_MECHANISM_GRANTS,
  withSaslMechanismField,
} from "../../helpers/package-catalog";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

/** A planted package engine whose manifest declares a SASL mechanism field of its own, as Kafka's does. */
const SASL_ENGINE = "acmefiltersasl";

/** The mechanism a managed connection holds, a field no core type names. */
const mechanismOf = (connection: object): unknown => (connection as Readonly<Record<string, unknown>>).saslMechanism;

/** `read` answered while a catalog serving {@link SASL_ENGINE} is installed, which is forgotten after. */
function withSaslEngine<T>(read: () => T): T {
  const pkg = admittedFor(
    "acme-filtersasl",
    admittedManifest(SASL_ENGINE, (engine) => withSaslMechanismField(engine)),
  );
  installServerCatalog(
    composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, SASL_ENGINE, SASL_MECHANISM_GRANTS)]),
    ),
  );
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

const baseConn: SeedConnection = {
  id: "test",
  name: "Test",
  type: "postgres",
  host: "localhost",
  roles: ["*"],
};

describe("mergeDefaults", () => {
  it("applies defaults when connection fields are missing", () => {
    const defaults: SeedDefaults = { managed: true, environment: "production" };
    const merged = mergeDefaults({ ...baseConn }, defaults);
    expect(merged.managed).toBe(true);
    expect(merged.environment).toBe("production");
  });

  it("connection-level values override defaults", () => {
    const defaults: SeedDefaults = { managed: true, environment: "production" };
    const merged = mergeDefaults({ ...baseConn, managed: false, environment: "staging" }, defaults);
    expect(merged.managed).toBe(false);
    expect(merged.environment).toBe("staging");
  });

  it("returns connection unchanged when no defaults", () => {
    const merged = mergeDefaults({ ...baseConn, managed: true }, undefined);
    expect(merged.managed).toBe(true);
  });

  it("merges ssl defaults", () => {
    const defaults: SeedDefaults = { ssl: { mode: "require", rejectUnauthorized: true } };
    const merged = mergeDefaults({ ...baseConn }, defaults);
    expect(merged.ssl).toEqual({ mode: "require", rejectUnauthorized: true });
  });

  it("connection ssl overrides default ssl", () => {
    const defaults: SeedDefaults = { ssl: { mode: "require" } };
    const merged = mergeDefaults({ ...baseConn, ssl: { mode: "disable" } }, defaults);
    expect(merged.ssl?.mode).toBe("disable");
  });
});

describe("filterByRoles: OPC UA's read roots", () => {
  it("carries a seed's read roots through to the connection the server resolves", () => {
    const roots = ["nsu=urn:plant;s=Line1", "i=2256"];
    const [managed] = filterByRoles([{ ...baseConn, type: "opcua", agentReadRoots: roots }], ["admin"]);
    expect(managed.agentReadRoots).toEqual(roots);
  });
});

describe("filterByRoles: the no-scan choice", () => {
  it("carries a seeded connection's no-scan choice through to the managed connection", () => {
    // The second silent half (#765): this mapper is a hand-written field list, so a field
    // the schema validates and the mapper forgets reaches the browser as `undefined` and
    // the connection scans the catalog the deployment asked it not to.
    const [managed] = filterByRoles([{ ...baseConn, skipObjectScan: true }], ["admin"]);
    expect(managed.skipObjectScan).toBe(true);
  });

  it("leaves it absent for a seed that does not ask for it", () => {
    const [managed] = filterByRoles([{ ...baseConn }], ["admin"]);
    expect(managed.skipObjectScan).toBeUndefined();
  });
});

describe("the MCP opt-in", () => {
  it("is carried through to the managed connection, because the mapper is a hand-written field list", () => {
    const [managed] = filterByRoles([{ ...baseConn, mcp: true }], ["admin"]);
    expect(managed.mcp).toBe(true);
  });

  it("stays absent for a seed that does not opt in", () => {
    const [managed] = filterByRoles([{ ...baseConn }], ["admin"]);
    expect(managed.mcp).toBeUndefined();
  });

  it("is never merged from defaults: absent when the connection omits it, true when it sets it", () => {
    const defaults: SeedDefaults = { managed: true, environment: "production" };
    expect(mergeDefaults({ ...baseConn }, defaults).mcp).toBeUndefined();
    expect(mergeDefaults({ ...baseConn, mcp: true }, defaults).mcp).toBe(true);
  });
});

describe("filterByRoles: engine-specific fields", () => {
  it("carries a Cassandra connection's data centre through to the managed connection", () => {
    // The one field `cassandra-driver` refuses to start without. Dropped here, a
    // seeded ring would be a connection the product lists and cannot open - which is
    // exactly what a hand-written mapping loses silently.
    const [managed] = filterByRoles(
      [{ ...baseConn, type: "cassandra", port: 9042, database: "probe", localDataCenter: "datacenter1" }],
      ["user"],
    );

    expect(managed.localDataCenter).toBe("datacenter1");
  });

  it("carries a MongoDB connection's auth database through to the managed connection", () => {
    // Dropped here, a seeded connection whose users live in `admin` authenticates
    // against the data database instead and reports a credentials error - the same
    // silent loss, in the mapping that fails no gate.
    const [managed] = filterByRoles(
      [{ ...baseConn, type: "mongodb", port: 27017, database: "shop", authSource: "admin" }],
      ["user"],
    );

    expect(managed.authSource).toBe("admin");
  });

  it("carries an Elasticsearch connection's API key pair through to the managed connection", () => {
    // Same silent-loss shape as authSource above (#708). Deleting either half from
    // the mapper left every suite green: the seed validated, the connection listed,
    // and the transport fell back to user/password on a key that works.
    const [managed] = filterByRoles(
      [
        {
          ...baseConn,
          type: "elasticsearch",
          port: 9200,
          apiKeyId: "seed-key-id",
          apiKeySecret: "seed-key-secret",
        },
      ],
      ["user"],
    );

    expect(managed.apiKeyId).toBe("seed-key-id");
    expect(managed.apiKeySecret).toBe("seed-key-secret");
  });

  it("refuses an API key pair on OpenSearch rather than projecting it", () => {
    expect(() =>
      filterByRoles(
        [
          {
            ...baseConn,
            type: "opensearch",
            port: 9200,
            apiKeyId: "seed-key-id",
            apiKeySecret: "seed-key-secret",
          },
        ],
        ["user"],
      ),
    ).toThrow(/Elasticsearch-only/);
  });
  it("carries a Trino connection's session schema through to the managed connection", () => {
    const [managed] = filterByRoles(
      [{ ...baseConn, type: "trino", port: 8080, database: "memory", schema: "default" }],
      ["user"],
    );

    expect(managed.schema).toBe("default");
  });

  it("carries the SASL mechanism of a connection whose engine declares the field through to the managed connection", () => {
    // Dropped here, a seeded SCRAM connection would list with its user and password and no
    // mechanism, which the provider refuses as a credential with no mechanism to send it by.
    const [managed] = withSaslEngine(() =>
      filterByRoles(
        [
          {
            ...baseConn,
            type: SASL_ENGINE as never,
            port: 9092,
            user: "reader",
            password: randomUUID(),
            saslMechanism: "SCRAM-SHA-512",
          } as SeedConnection,
        ],
        ["user"],
      ),
    );

    expect(mechanismOf(managed)).toBe("SCRAM-SHA-512");
  });

  it("a legacy engine's seed copy carries no field its engine does not take", () => {
    // A key core's seed schema does not name is stripped at parse; an entry built past the schema that holds one is
    // still copied only by the fields its engine takes.
    const [managed] = filterByRoles(
      [{ ...baseConn, user: "app", password: randomUUID(), saslMechanism: "PLAIN" } as SeedConnection],
      ["user"],
    );

    expect(managed.user).toBe("app");
    expect(Object.hasOwn(managed, "saslMechanism")).toBe(false);
  });

  /**
   * THE OTHER HALF OF THE SEED ROUND TRIP, and for OPC UA it is the half that carries a safety
   * property: a pin dropped here leaves a connection that is LISTED as pinned, opens to the right
   * address, and trusts whatever certificate the server presents. The schema half is pinned in
   * `tests/unit/seed/types.test.ts`; this is the hand-written field list, where a field can be
   * validated above and silently not copied.
   */
  it("carries an OPC UA connection's mode, pin and deployment paths through (#1677)", () => {
    const [managed] = filterByRoles(
      [
        {
          ...baseConn,
          type: "opcua",
          host: "opc.tcp://plc.ornek.net:4840/UA/Server",
          securityMode: "SignAndEncrypt",
          serverCertificateThumbprint: "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a",
          securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
          clientCertificatePath: "/run/secrets/opcua/client.der",
          clientPrivateKeyPath: "/run/secrets/opcua/client.pem",
        } as SeedConnection,
      ],
      ["user"],
    );
    const [none] = filterByRoles([{ ...baseConn, type: "opcua", host: "opc.tcp://plc:4840" }], ["user"]);

    // The mode and the pin are fields OPC UA declares for itself, read by name: no core type names either.
    const memberOf = (connection: object, field: string) => (connection as Readonly<Record<string, unknown>>)[field];
    expect(memberOf(managed, "securityMode")).toBe("SignAndEncrypt");
    expect(memberOf(managed, "serverCertificateThumbprint")).toBe(
      "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a",
    );
    expect(memberOf(managed, "securityPolicyUri")).toBe("http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256");
    expect(memberOf(managed, "clientCertificatePath")).toBe("/run/secrets/opcua/client.der");
    expect(memberOf(managed, "clientPrivateKeyPath")).toBe("/run/secrets/opcua/client.pem");
    // And absent stays absent, so the copy is of what the file said rather than of a default.
    expect(memberOf(none, "securityMode")).toBeUndefined();
    expect(memberOf(none, "serverCertificateThumbprint")).toBeUndefined();
  });

  it("carries an OPC UA connection's mode and pin through, and a connection of another engine carries neither", () => {
    // OPC UA declares both for itself, so only a seed of its engine keeps them: no provider of another engine reads them.
    const pin = "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a";
    const fields = { securityMode: "Sign", serverCertificateThumbprint: pin };
    const [managed, other] = filterByRoles(
      [
        { ...baseConn, id: "plant", type: "opcua", host: "opc.tcp://plc:4840", ...fields } as SeedConnection,
        { ...baseConn, id: "other", ...fields } as SeedConnection,
      ],
      ["user"],
    );

    expect(managed).toMatchObject(fields);
    expect(Object.hasOwn(other, "securityMode")).toBe(false);
    expect(Object.hasOwn(other, "serverCertificateThumbprint")).toBe(false);
  });

  it("carries an OPC UA seed's policy and client identity paths through to the server's copy, and a seed of another engine carries none", () => {
    // OPC UA declares the three for itself with no dialog: the server's copy of its seed keeps them, and the managed
    // list withholds them from the browser (src/app/api/connections/managed/route.ts); no provider of another engine
    // reads them. Dropped here, a deployment that mounted a client certificate would dial with a freshly generated one
    // instead, which a server holding a trust list refuses.
    const fields = {
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/run/secrets/opcua/client.der",
      clientPrivateKeyPath: "/run/secrets/opcua/client.pem",
    };
    const [managed, other] = filterByRoles(
      [
        { ...baseConn, id: "plant", type: "opcua", host: "opc.tcp://plc:4840", ...fields } as SeedConnection,
        { ...baseConn, id: "other", ...fields } as SeedConnection,
      ],
      ["user"],
    );

    expect(managed).toMatchObject(fields);
    for (const field of Object.keys(fields)) expect([field, Object.hasOwn(other, field)]).toEqual([field, false]);
  });

  it("carries a NETCONF connection's host key pin through, and a connection of another engine does not carry one", () => {
    // Dropped here, the provider would refuse the seed for an empty pin, so no run could open it. NETCONF declares the
    // pin for itself, so only a seed of its engine keeps it: no provider of another engine reads it.
    const pin = "SHA256:ux1QoYIetXzfp0HM4zDEdPuDHyyUC3vkI5cuC3QcRMU";
    const pinOf = (connection: object) => (connection as Readonly<Record<string, unknown>>).hostKeyFingerprint;
    const [managed, none, other] = filterByRoles(
      [
        { ...baseConn, id: "router", type: "netconf", port: 830, hostKeyFingerprint: pin } as SeedConnection,
        { ...baseConn, id: "bare", type: "netconf", port: 830 },
        { ...baseConn, id: "other", hostKeyFingerprint: pin } as SeedConnection,
      ],
      ["user"],
    );

    expect(pinOf(managed)).toBe(pin);
    expect(pinOf(none)).toBeUndefined();
    expect(Object.hasOwn(other, "hostKeyFingerprint")).toBe(false);
  });

  it("carries a Db2 connection's consent to a cleartext password through (#786)", () => {
    // Dropped here, the provider would refuse a seed whose file did set the consent.
    const [managed] = filterByRoles([{ ...baseConn, type: "db2", port: 50000, allowInsecureAuth: true }], ["user"]);
    const [none] = filterByRoles([{ ...baseConn, type: "db2", port: 50000 }], ["user"]);

    expect(managed.allowInsecureAuth).toBe(true);
    expect(none.allowInsecureAuth).toBeUndefined();
  });

  it("a seed's dataServers is copied onto the managed connection", () => {
    const result = filterByRoles([{ ...baseConn, dataServers: "a.internal:6648 b.internal:6648" }], ["user"]);
    const [none] = filterByRoles([{ ...baseConn }], ["user"]);

    expect(result).toHaveLength(1);
    expect(result[0].dataServers).toBe("a.internal:6648 b.internal:6648");
    expect(none.dataServers).toBeUndefined();
  });

  it("a seed's warehouse is copied onto the managed connection", () => {
    const result = filterByRoles([{ ...baseConn, type: "databend", warehouse: "small-xy2t" }], ["user"]);
    const [none] = filterByRoles([{ ...baseConn }], ["user"]);

    expect(result).toHaveLength(1);
    expect(result[0].warehouse).toBe("small-xy2t");
    expect(none.warehouse).toBeUndefined();
  });

  it("a seed's region is copied onto the managed connection", () => {
    const result = filterByRoles([{ ...baseConn, region: "eu-central-1" }], ["user"]);
    const [none] = filterByRoles([{ ...baseConn }], ["user"]);

    expect(result).toHaveLength(1);
    expect(result[0].region).toBe("eu-central-1");
    expect(none.region).toBeUndefined();
  });

  it("a package engine's listed seed carries its connection string exactly where its record accepts one and opens a local file", async () => {
    const accepting = admittedFor("acme-filterstring", admittedManifest("acmefilterstring", opensLocalFile));
    const refusing = admittedFor(
      "acme-filternostring",
      admittedManifest("acmefilternostring", (engine) => {
        opensLocalFile(engine);
        (engine.connection.connectionString as Record<string, unknown>).accepted = false;
      }),
    );
    // Accepts a string but opens no local file: the file admission never reads it and the package is handed only its
    // declared fields, so the string is no member of its seed.
    const remote = admittedFor(
      "acme-filterremotestring",
      admittedManifest("acmefilterremotestring", (engine) => {
        (engine.connection.connectionString as Record<string, unknown>).accepted = true;
      }),
    );
    const catalog = composeServerCatalog(
      [accepting, refusing, remote],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([
        packageRow(accepting, "acmefilterstring", { opensLocalFile: true }),
        packageRow(refusing, "acmefilternostring", { opensLocalFile: true }),
        packageRow(remote, "acmefilterremotestring", { opensLocalFile: false }),
      ]),
    );
    const seed = (type: string) =>
      ({ id: type, name: type, type, connectionString: "file:/srv/acme/shop.db", roles: ["*"] }) as never;
    const [accepted, refused, remoteListed] = await withCatalog(catalog, () =>
      filterByRoles([seed("acmefilterstring"), seed("acmefilternostring"), seed("acmefilterremotestring")], ["user"]),
    );
    expect(accepted?.connectionString).toBe("file:/srv/acme/shop.db");
    // Entries built in memory past the seed schema: an engine that accepts no string, or accepts one but opens no
    // local file, lets none reach the listing.
    expect(refused !== undefined && "connectionString" in refused).toBe(false);
    expect(remoteListed !== undefined && "connectionString" in remoteListed).toBe(false);
  });

  it("leaves the mechanism absent on a seeded connection that names none", () => {
    const [managed] = withSaslEngine(() =>
      filterByRoles([{ ...baseConn, type: SASL_ENGINE as never, port: 9092 }], ["user"]),
    );

    expect(mechanismOf(managed)).toBeUndefined();
  });
});

describe("filterByRoles", () => {
  it("includes connections with wildcard role", () => {
    const result = filterByRoles([{ ...baseConn, roles: ["*"] }], ["user"]);
    expect(result).toHaveLength(1);
  });

  it("includes connections matching user role", () => {
    const result = filterByRoles([{ ...baseConn, roles: ["admin"] }], ["admin"]);
    expect(result).toHaveLength(1);
  });

  it("excludes connections not matching user role", () => {
    const result = filterByRoles([{ ...baseConn, roles: ["admin"] }], ["user"]);
    expect(result).toHaveLength(0);
  });

  it("handles multi-role connections", () => {
    const result = filterByRoles([{ ...baseConn, roles: ["admin", "user"] }], ["user"]);
    expect(result).toHaveLength(1);
  });

  it("maps SeedConnection to ManagedConnection correctly", () => {
    const result = filterByRoles(
      [
        {
          ...baseConn,
          id: "my-pg",
          managed: true,
          color: "#FF0000",
          group: "Backend",
        },
      ],
      ["admin"],
    );
    expect(result[0].seedId).toBe("my-pg");
    expect(result[0].id).toBe("seed:my-pg");
    expect(result[0].managed).toBe(true);
    expect(result[0].color).toBe("#FF0000");
    expect(result[0].group).toBe("Backend");
    expect(result[0].createdAt).toBeInstanceOf(Date);
  });

  it("defaults managed to true when not specified", () => {
    const result = filterByRoles([{ ...baseConn }], ["admin"]);
    expect(result[0].managed).toBe(true);
  });

  it("returns empty array when no connections match", () => {
    const result = filterByRoles(
      [
        { ...baseConn, roles: ["admin"] },
        { ...baseConn, id: "other", roles: ["admin"] },
      ],
      ["user"],
    );
    expect(result).toHaveLength(0);
  });

  it("projects only roles the caller holds (or wildcard) to avoid leaking other teams' roles", () => {
    const result = filterByRoles(
      [{ ...baseConn, roles: ["team-billing", "team-dev", "admin"] }],
      ["user", "team-billing"],
    );
    expect(result).toHaveLength(1);
    expect(result[0].roles).toEqual(["team-billing"]);
  });

  it("preserves wildcard role on projected connection", () => {
    const result = filterByRoles([{ ...baseConn, roles: ["*", "team-secret"] }], ["user"]);
    expect(result).toHaveLength(1);
    expect(result[0].roles).toEqual(["*"]);
  });
});

describe("filterByRoles: the read-only mode (#1089)", () => {
  it("carries a seeded connection's mode through, because the mapper is a hand-written field list", () => {
    // The load refuses the mode on an engine that does not enforce it; this pins the copy alone.
    const [managed] = filterByRoles([{ ...baseConn, readOnly: true }], ["admin"]);
    expect(managed.readOnly).toBe(true);
  });

  it("leaves it absent for a seed that does not set it", () => {
    const [managed] = filterByRoles([{ ...baseConn }], ["admin"]);
    expect(managed.readOnly).toBeUndefined();
  });

  it("refuses a read-only seed built in memory as unmanaged, naming the seed and both fields", () => {
    expect(() => filterByRoles([{ ...baseConn, readOnly: true, managed: false }], ["admin"])).toThrow(
      'Seed connection "test" sets readOnly: true with managed: false.',
    );
  });

  it("refuses the pair once defaults.managed: false has been merged, the order the loader runs them in", () => {
    const merged = mergeDefaults({ ...baseConn, readOnly: true }, { managed: false });
    expect(() => filterByRoles([merged], ["admin"])).toThrow(
      'Seed connection "test" sets readOnly: true with managed: false.',
    );
  });
});

describe("filterByRoles: the agent credential", () => {
  const pair = { agentUser: "agent_reader", agentPassword: "${AGENT_PASSWORD}" };

  it("carries both fields through, because the mapper is a hand-written field list", () => {
    const [managed] = filterByRoles([{ ...baseConn, ...pair }], ["admin"]);
    expect([managed.agentUser, managed.agentPassword]).toEqual(["agent_reader", "${AGENT_PASSWORD}"]);
  });

  it("leaves both absent for a seed that sets neither", () => {
    const [managed] = filterByRoles([{ ...baseConn }], ["admin"]);
    expect([managed.agentUser, managed.agentPassword]).toEqual([undefined, undefined]);
  });

  it.each([{ agentUser: "agent_reader" }, { agentPassword: "${AGENT_PASSWORD}" }])(
    "refuses an unmanaged seed built in memory carrying %o, naming the seed",
    (fields) => {
      expect(() => projectSeedConnection({ ...baseConn, ...fields, managed: false }, ["admin"])).toThrow(
        'Seed connection "test" carries an agent credential with managed: false.',
      );
    },
  );

  it("refuses an Elasticsearch seed built in memory with an agent credential beside its API key", () => {
    const elastic = { ...baseConn, type: "elasticsearch" as const, apiKeyId: "${ELASTIC_API_KEY_ID}", ...pair };
    expect(() => projectSeedConnection(elastic, ["admin"])).toThrow(
      'Seed connection "test" carries an agent credential beside apiKeyId, which the elasticsearch provider signs in with in preference to a user and password.',
    );
    expect(projectSeedConnection({ ...elastic, apiKeyId: undefined }, ["admin"]).agentUser).toBe("agent_reader");
  });
});

/**
 * The projection's superseding gate reads the agent credential grant of the engine record the connection's type names
 * (`servedEngineRecord` in src/lib/db/server-catalog.ts). A catalog a case installs is forgotten in `finally`.
 */
describe("projectSeedConnection: the agent credential grant it reads", () => {
  const pair = { agentUser: "agent_reader", agentPassword: "${AGENT_PASSWORD}" };

  it("the projection reads the superseding fields from the engine record its type names", () => {
    const mysql = { ...baseConn, type: "mysql" as const, password: randomUUID(), ...pair };
    // Studio's grant, read with nothing installed: mysql's legacy row names no superseding field.
    expect(projectSeedConnection(mysql, ["admin"]).agentUser).toBe("agent_reader");

    const catalog = withEngineRecord(composeServerCatalog([], [], STUDIO_GRANT_REGISTER), "mysql", (engine) => ({
      ...engine,
      grants: Object.freeze({
        ...engine.grants,
        agentCredential: Object.freeze({ form: "pair", supersededBy: Object.freeze(["password"] as const) }),
      }),
    }));
    installServerCatalog(catalog);
    try {
      expect(() => projectSeedConnection(mysql, ["admin"])).toThrow(
        'Seed connection "test" carries an agent credential beside password, which the mysql provider signs in with in preference to a user and password.',
      );
    } finally {
      forgetServerCatalog();
    }
    expect(serverCatalogInstalled()).toBe(false);
  });

  it.each(["nope", "constructor"])(
    "an agent credential on a type that names no engine is refused by the type-id sentence, and the connection without one is projected (%s)",
    (type) => {
      const stranger = { ...baseConn, type: type as BundledEngineId };
      let refusal: unknown;
      try {
        projectSeedConnection({ ...stranger, ...pair }, ["admin"]);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(UnknownProviderError);
      expect((refusal as Error).message).toBe(unknownTypeSentence(type));
      expect(projectSeedConnection(stranger, ["admin"]).type).toBe(type as BundledEngineId);
    },
  );
});

describe("the reserved role", () => {
  const CALLERS: string[][] = [
    ["*"],
    ["admin"],
    ["user"],
    ["libredb:ops"],
    [KUBERNETES_REVIEWED_ROLE],
    ["*", "admin", "user", "libredb:ops", KUBERNETES_REVIEWED_ROLE],
  ];

  it("rolesMatch refuses a row carrying it, whatever the caller holds", () => {
    for (const roles of CALLERS) {
      expect(rolesMatch([KUBERNETES_REVIEWED_ROLE], roles)).toBe(false);
    }
  });

  it("rolesMatch refuses it before the wildcard rule, so a row also carrying * or the caller's role is refused", () => {
    expect(rolesMatch(["*", KUBERNETES_REVIEWED_ROLE], ["user"])).toBe(false);
    expect(rolesMatch([KUBERNETES_REVIEWED_ROLE, "admin"], ["admin"])).toBe(false);
  });

  it("rolesMatch keeps its rules for every other row", () => {
    expect(rolesMatch(["*"], [])).toBe(true);
    expect(rolesMatch(["admin"], ["admin"])).toBe(true);
    expect(rolesMatch(["admin"], ["user"])).toBe(false);
  });

  it("filterByRoles selects no row carrying it, whatever the caller holds", () => {
    const reserved: SeedConnection[] = [
      { ...baseConn, id: "reviewed", roles: [KUBERNETES_REVIEWED_ROLE] },
      { ...baseConn, id: "reviewed-wildcard", roles: ["*", KUBERNETES_REVIEWED_ROLE] },
    ];
    for (const roles of CALLERS) {
      expect(filterByRoles(reserved, roles)).toEqual([]);
    }
  });
});

describe("projectSeedConnection", () => {
  // The projection stamps createdAt with the clock, so the clock is held still to compare two projections.
  beforeAll(() => setSystemTime(new Date("2026-10-29T00:00:00.000Z")));
  afterAll(() => setSystemTime());

  const CASES: Array<[SeedConnection, string[]]> = [
    [{ ...baseConn }, ["admin"]],
    [
      { ...baseConn, id: "my-pg", managed: true, color: "#FF0000", group: "Backend", environment: "staging" },
      ["admin"],
    ],
    [{ ...baseConn, roles: ["team-billing", "team-dev", "admin"] }, ["user", "team-billing"]],
    [{ ...baseConn, roles: ["*", "team-secret"] }, ["user"]],
    [{ ...baseConn, skipObjectScan: true, mcp: true, readOnly: true, ssl: { mode: "require" } }, ["admin"]],
    [{ ...baseConn, type: "cassandra", localDataCenter: "dc1" }, ["admin"]],
    [{ ...baseConn, type: "mongodb", authSource: "admin" }, ["admin"]],
    [{ ...baseConn, type: "elasticsearch", apiKeyId: "seed-key-id", apiKeySecret: "seed-key-secret" }, ["admin"]],
  ];

  it("is filterByRoles' projection, field for field, for every row the filter selects", () => {
    for (const [conn, roles] of CASES) {
      expect(projectSeedConnection(conn, roles)).toStrictEqual(filterByRoles([conn], roles)[0]);
    }
  });

  it("projects a row the roles do not select, sending only the roles the caller holds", () => {
    const projected = projectSeedConnection({ ...baseConn, roles: ["admin", "team-dev"] }, ["user"]);
    expect(projected.seedId).toBe("test");
    expect(projected.roles).toEqual([]);
  });

  it("keeps both of the mapper's refusals", () => {
    expect(() => projectSeedConnection({ ...baseConn, readOnly: true, managed: false }, ["admin"])).toThrow(
      'Seed connection "test" sets readOnly: true with managed: false.',
    );
    expect(() =>
      projectSeedConnection(
        { ...baseConn, type: "opensearch", apiKeyId: "seed-key-id", apiKeySecret: "seed-key-secret" },
        ["admin"],
      ),
    ).toThrow(/Elasticsearch-only/);
  });
});

describe("projectSeedConnection: whom the operator offers a seed to", () => {
  // The file-access posture is decided from this marker (src/lib/api/execution-context.ts), because the roles on a
  // caller's copy are narrowed to the roles that caller holds.
  it.each([
    [["*"], ["user"]],
    [["admin", "user"], ["admin"]],
    [["user", "admin"], ["admin"]],
    [["admin", "team-a"], ["admin"]],
  ])(
    "marks a seed offered to %p as shared with a role other than admin, for a caller holding %p",
    (roles, callerRoles) => {
      expect(projectSeedConnection({ ...baseConn, roles }, callerRoles).sharedWithNonAdminRoles).toBe(true);
    },
  );

  it("marks a row set apart for the Kubernetes access review as shared", () => {
    expect(projectSeedConnection({ ...baseConn, roles: [KUBERNETES_REVIEWED_ROLE] }, []).sharedWithNonAdminRoles).toBe(
      true,
    );
  });

  it("leaves a seed offered to admins only unmarked rather than marked false", () => {
    expect("sharedWithNonAdminRoles" in projectSeedConnection({ ...baseConn, roles: ["admin"] }, ["admin"])).toBe(
      false,
    );
  });
});

/**
 * A seed entry whose type names no provider this Studio has (FND-1) is listed so the operator and its users see it, as
 * the type it names and the envelope alone: no engine field, no server-only marker, and managed whatever the file says,
 * so the browser never stores a copy of it.
 */
describe("projectUnavailableSeed and filterUnavailableByRoles", () => {
  const acme: UnavailableSeedEntry = {
    id: "acme",
    name: "Acme Store",
    type: "acmefoo",
    roles: ["admin", "user", "team-a"],
    environment: "production",
    group: "Shop",
    color: "#112233",
    mcp: true,
  };

  beforeAll(() => {
    setSystemTime(new Date("2026-11-20T10:00:00.000Z"));
  });

  afterAll(() => {
    setSystemTime();
  });

  it("projects an unavailable seed entry with only the fields Studio reads, listed managed, with the caller's roles", () => {
    expect(projectUnavailableSeed(acme, ["user"])).toEqual({
      id: "seed:acme",
      name: "Acme Store",
      type: "acmefoo" as never,
      environment: "production",
      group: "Shop",
      color: "#112233",
      mcp: true,
      createdAt: new Date("2026-11-20T10:00:00.000Z"),
      managed: true,
      roles: ["user"],
      seedId: "acme",
    });
    expect(projectUnavailableSeed({ ...acme, roles: ["*", "admin"] }, ["user"]).roles).toEqual(["*"]);
  });

  it("keeps the entries the caller's roles admit, each projected", () => {
    const adminOnly: UnavailableSeedEntry = { id: "ops", name: "Ops", type: "zetadb", roles: ["admin"] };
    expect(filterUnavailableByRoles([acme, adminOnly], ["user"]).map((conn) => conn.id)).toEqual(["seed:acme"]);
    expect(filterUnavailableByRoles([acme, adminOnly], ["admin"]).map((conn) => conn.id)).toEqual([
      "seed:acme",
      "seed:ops",
    ]);
  });
});
