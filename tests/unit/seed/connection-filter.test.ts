import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, setSystemTime } from "bun:test";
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
  projectSeedFileConnection,
  projectUnavailableSeed,
  rolesMatch,
} from "@/lib/seed/connection-filter";
import { KUBERNETES_REVIEWED_ROLE } from "@/lib/seed/roles";
import type { SeedConnection, SeedDefaults, UnavailableSeedEntry } from "@/lib/seed/types";
import { servingCommittedPackages, servingCommittedPackagesBeside } from "../../helpers/committed-package-catalog";
import { PACKAGE_STAND_IN } from "../../helpers/fake-package-provider";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile,
  packageRow,
  withCatalog,
  withEngineRecord,
  withOperatorOnlyFields,
  SASL_MECHANISM_GRANTS,
  withSaslMechanismField,
  withApiKeyPair,
} from "../../helpers/package-catalog";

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

/**
 * `read` answered while a catalog serving the PostgreSQL provider package's committed manifest is installed, which is
 * forgotten after: PostgreSQL is served from its package since #3177.
 */
function withPostgresPackage<T>(read: () => T): T {
  installServerCatalog(servingCommittedPackages("provider-postgres"));
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

/**
 * `read` answered while a catalog serving the bundled provider package of the key `directory` is installed,
 * which is forgotten after: the engine whose fields a case reads is served from that package.
 */
function withCommittedPackage<T>(directory: string, read: () => T): T {
  installServerCatalog(servingCommittedPackages(directory));
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

/**
 * `read` answered while a catalog serving the Apache Cassandra provider package's committed manifest is installed,
 * which is forgotten after: the engine whose connections carry the local data centre field its package declares.
 */
function withCassandraPackage<T>(read: () => T): T {
  installServerCatalog(servingCommittedPackages("provider-cassandra"));
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

/**
 * A seed of LibreDB, a provider package's engine since #3182: `SeedConnection`'s type is the bundled schema's, which
 * names no engine since that move, so the seed is typed as one through `unknown`, as a package engine's seed is.
 */
const baseConn = {
  id: "test",
  name: "Test",
  type: "libredb",
  host: "localhost",
  roles: ["*"],
} as unknown as SeedConnection;

/** The catalog serving LibreDB's provider package (#3182), the engine `baseConn` names. */
const SERVING_LIBREDB = servingCommittedPackages("provider-libredb");

/**
 * Installs `SERVING_LIBREDB` for each case of the describe that calls it, and forgets it after: a seed's projection
 * reads its engine's record, and no engine is Studio's own since LibreDB's move into its provider package (#3182).
 */
function servingLibreDB(): void {
  beforeEach(() => installServerCatalog(SERVING_LIBREDB));
  afterEach(forgetServerCatalog);
}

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

describe("filterByRoles: read roots", () => {
  it("carries a seed's read roots through to the connection the server resolves", async () => {
    // Held on a crafted grant of the stand-in's record: the copy takes the roots only where the engine's grant reads
    // them.
    const roots = [`root-${randomUUID()}`, `root-${randomUUID()}`];
    const catalog = withEngineRecord(SERVING_LIBREDB, PACKAGE_STAND_IN.type, (engine) => ({
      ...engine,
      grants: Object.freeze({ ...engine.grants, readRootsRequired: true }),
    }));
    const [managed] = await withCatalog(catalog, () =>
      filterByRoles([{ ...baseConn, type: PACKAGE_STAND_IN.type, agentReadRoots: roots }], ["admin"]),
    );
    expect(managed.agentReadRoots).toEqual(roots);
  });
});

describe("filterByRoles: the no-scan choice", () => {
  servingLibreDB();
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
  servingLibreDB();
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

describe("the column values setting", () => {
  servingLibreDB();
  it("is carried through to the managed connection and never merged from defaults", () => {
    expect(filterByRoles([{ ...baseConn, agentColumnValues: true }], ["admin"])[0].agentColumnValues).toBe(true);
    expect(filterByRoles([{ ...baseConn }], ["admin"])[0].agentColumnValues).toBeUndefined();
    expect(mergeDefaults({ ...baseConn }, { managed: true }).agentColumnValues).toBeUndefined();
  });
});

describe("filterByRoles: engine-specific fields", () => {
  it("carries a Cassandra connection's data centre through to the managed connection", () => {
    // The one field `cassandra-driver` refuses to start without. Dropped here, a
    // seeded ring would be a connection the product lists and cannot open - which is
    // exactly what a hand-written mapping loses silently. The engine is its provider package's.
    const [managed] = withCassandraPackage(() =>
      filterByRoles(
        // The data centre is a field Cassandra's package declares for itself (#3309), which the seed type names none of.
        [
          {
            ...baseConn,
            type: "cassandra",
            port: 9042,
            database: "probe",
            localDataCenter: "datacenter1",
          } as unknown as SeedConnection,
        ],
        ["user"],
      ),
    );

    expect((managed as unknown as Readonly<Record<string, unknown>>).localDataCenter).toBe("datacenter1");
  });

  // Held on a planted package engine that takes the API key pair (`withApiKeyPair`), the field set Elasticsearch's
  // package states.
  it("carries an engine's API key pair through to the managed connection", async () => {
    // Same silent-loss shape as authSource above (#708). Deleting either half from
    // the mapper left every suite green: the seed validated, the connection listed,
    // and the transport fell back to user/password on a key that works.
    const pkg = admittedFor("acmekeypair-pkg", admittedManifest("acmekeypair", withApiKeyPair));
    const catalog = composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, "acmekeypair")]),
    );
    const apiKeyId = `key-id-${randomUUID()}`;
    const apiKeySecret = randomUUID();
    const [managed] = await withCatalog(catalog, () =>
      filterByRoles(
        [{ ...baseConn, type: "acmekeypair", port: 9200, apiKeyId, apiKeySecret } as unknown as SeedConnection],
        ["user"],
      ),
    );

    const carried = managed as unknown as Readonly<Record<string, unknown>>;
    expect(carried.apiKeyId).toBe(apiKeyId);
    expect(carried.apiKeySecret).toBe(apiKeySecret);
  });

  it("never projects an API key pair onto an engine that does not take it", async () => {
    const pkg = admittedFor("acmekeypair-pkg", admittedManifest("acmekeypair", withApiKeyPair));
    // LibreDB, the engine that does not take the pair, is served from its provider package beside it (#3182). A package
    // engine's seed is refused the pair at load (tests/unit/seed/types.test.ts, "rejects the pair on another engine
    // rather than stripping it"), and its copy, built past the seed schema here, carries only the fields its package
    // declares; the bundled projection's refusal of the pair goes with the legacy machinery (backlog PP398).
    const catalog = servingCommittedPackagesBeside([pkg], [packageRow(pkg, "acmekeypair")], "provider-libredb");
    const [managed] = await withCatalog(catalog, () =>
      filterByRoles(
        [
          {
            ...baseConn,
            type: "libredb",
            apiKeyId: `key-id-${randomUUID()}`,
            apiKeySecret: randomUUID(),
          } as unknown as SeedConnection,
        ],
        ["user"],
      ),
    );
    expect([Object.hasOwn(managed, "apiKeyId"), Object.hasOwn(managed, "apiKeySecret")]).toEqual([false, false]);
  });

  // Snowflake's, served from its provider package, whose manifest declares the schema: a package engine's connection
  // carries only the fields its manifest declares, and LibreDB's, the type this case read before its move into its
  // package (#3182), declares none.
  it("carries a connection's schema through to the managed connection", () => {
    const [managed] = withCommittedPackage("provider-snowflake", () =>
      filterByRoles([{ ...baseConn, type: "snowflake", database: "memory", schema: "default" }], ["user"]),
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
    // still copied only by the fields its engine takes. PostgreSQL's, served from its provider package, takes a user
    // and no SASL mechanism: no legacy engine is left since LibreDB's move into its package (#3182), and LibreDB's
    // takes no user.
    const [managed] = withPostgresPackage(() =>
      filterByRoles(
        [
          {
            ...baseConn,
            type: "postgres",
            user: "app",
            password: randomUUID(),
            saslMechanism: "PLAIN",
          } as unknown as SeedConnection,
        ],
        ["user"],
      ),
    );

    expect(managed.user).toBe("app");
    expect(Object.hasOwn(managed, "saslMechanism")).toBe(false);
  });

  it("carries a seed's fields its engine declares with no dialog through to the server's copy, and a seed of another engine carries none", async () => {
    // A planted package engine declares the field for itself with no dialog: the server's copy of its seed keeps it,
    // and the managed list withholds it from the browser (src/app/api/connections/managed/route.ts); no provider of
    // another engine reads it.
    const engineId = "acmefilteronly";
    const pkg = admittedFor(`${engineId}-pkg`, admittedManifest(engineId, withOperatorOnlyFields(["acmeHostNote"])));
    const register = [
      packageRow(pkg, engineId, { connectionFieldClasses: [{ field: "acmeHostNote", class: "identity" }] }),
    ];
    const fields = { acmeHostNote: `note-${randomUUID()}` };
    // LibreDB, the other engine, is served from its provider package beside the planted one (#3182).
    const [managed, other] = await withCatalog(
      servingCommittedPackagesBeside([pkg], register, "provider-libredb"),
      () =>
        filterByRoles(
          [
            { ...baseConn, id: "planted", type: engineId as never, ...fields } as SeedConnection,
            { ...baseConn, id: "other", ...fields } as SeedConnection,
          ],
          ["user"],
        ),
    );

    expect(managed).toMatchObject(fields);
    expect(Object.hasOwn(other, "acmeHostNote")).toBe(false);
  });

  it("carries a connection's consent to a cleartext password through (#786)", () => {
    // Dropped here, the provider would refuse a seed whose file did set the consent.
    // Db2's, served from its provider package, whose manifest declares the consent: a package engine's connection
    // carries only the fields its manifest declares, and PostgreSQL's, the type these cases read before its move into
    // its package (#3177), declares none.
    const withDb2 = <T>(read: () => T): T => {
      installServerCatalog(servingCommittedPackages("provider-db2"));
      try {
        return read();
      } finally {
        forgetServerCatalog();
      }
    };
    const [managed] = withDb2(() =>
      filterByRoles([{ ...baseConn, type: "db2", port: 50000, allowInsecureAuth: true }], ["user"]),
    );
    const [none] = withDb2(() => filterByRoles([{ ...baseConn, type: "db2", port: 50000 }], ["user"]));

    expect(managed.allowInsecureAuth).toBe(true);
    expect(none.allowInsecureAuth).toBeUndefined();
  });

  // Snowflake's and S3's, served from their provider packages, whose manifests declare the warehouse and the region:
  // LibreDB's, the type these cases read before its move into its package (#3182), declares neither.
  it("a seed's warehouse is copied onto the managed connection", () => {
    const snowflake = { ...baseConn, type: "snowflake" } as SeedConnection;
    const result = withCommittedPackage("provider-snowflake", () =>
      filterByRoles([{ ...snowflake, warehouse: "small-xy2t" }], ["user"]),
    );
    const [none] = withCommittedPackage("provider-snowflake", () => filterByRoles([snowflake], ["user"]));

    expect(result).toHaveLength(1);
    expect(result[0].warehouse).toBe("small-xy2t");
    expect(none.warehouse).toBeUndefined();
  });

  it("a seed's region is copied onto the managed connection", () => {
    const s3 = { ...baseConn, type: "s3" } as SeedConnection;
    const result = withCommittedPackage("provider-s3", () =>
      filterByRoles([{ ...s3, region: "eu-central-1" } as SeedConnection], ["user"]),
    );
    const [none] = withCommittedPackage("provider-s3", () => filterByRoles([s3], ["user"]));

    expect(result).toHaveLength(1);
    expect((result[0] as unknown as Record<string, unknown>).region).toBe("eu-central-1");
    expect((none as unknown as Record<string, unknown>).region).toBeUndefined();
  });

  it("a package engine's listed seed carries its connection string exactly where its record accepts one and opens a local file", async () => {
    const accepting = admittedFor("acme-filterstring", admittedManifest("acmefilterstring", opensLocalFile));
    const refusing = admittedFor(
      "acme-filternostring",
      admittedManifest("acmefilternostring", (engine) => {
        opensLocalFile(engine);
        delete engine.connection.connectionString;
      }),
    );
    // A record that accepts a string but opens no local file, which no admitted manifest states (#3253): the file
    // admission never reads it and the package is handed only its declared fields, so the string is no member of its
    // seed.
    const remote = admittedFor("acme-filterremotestring", admittedManifest("acmefilterremotestring"));
    const catalog = withEngineRecord(
      composeServerCatalog(
        [accepting, refusing, remote],
        [],
        STUDIO_GRANT_REGISTER.withPackageRows([
          packageRow(accepting, "acmefilterstring", { opensLocalFile: true }),
          packageRow(refusing, "acmefilternostring", { opensLocalFile: true }),
          packageRow(remote, "acmefilterremotestring", { opensLocalFile: false }),
        ]),
      ),
      "acmefilterremotestring",
      (engine) => ({ ...engine, connection: { ...engine.connection, connectionStringAccepted: true } }),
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
  servingLibreDB();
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
  servingLibreDB();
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

describe("control 3.38: filterByRoles: the agent credential", () => {
  servingLibreDB();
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
      expect(() => projectSeedFileConnection({ ...baseConn, ...fields, managed: false }, ["admin"])).toThrow(
        'Seed connection "test" carries an agent credential with managed: false.',
      );
    },
  );
});

/**
 * The projection's superseding gate reads the agent credential grant of the engine record the connection's type names
 * (`servedEngineRecord` in src/lib/db/server-catalog.ts). A catalog a case installs is forgotten in `finally`.
 */
describe("projectSeedFileConnection: the agent credential grant it reads", () => {
  const pair = { agentUser: "agent_reader", agentPassword: "${AGENT_PASSWORD}" };

  it("the projection reads the superseding fields from the engine record its type names", () => {
    const postgres = { ...baseConn, type: "postgres" as never, password: randomUUID(), ...pair };
    // The grant of PostgreSQL's record, served from its provider package since #3177: it names no superseding field.
    expect(withPostgresPackage(() => projectSeedFileConnection(postgres, ["admin"]).agentUser)).toBe("agent_reader");

    const catalog = withEngineRecord(servingCommittedPackages("provider-postgres"), "postgres", (engine) => ({
      ...engine,
      grants: Object.freeze({
        ...engine.grants,
        agentCredential: Object.freeze({ form: "pair", supersededBy: Object.freeze(["password"] as const) }),
      }),
    }));
    installServerCatalog(catalog);
    try {
      expect(() => projectSeedFileConnection(postgres, ["admin"])).toThrow(
        'Seed connection "test" carries an agent credential beside password, which the postgres provider signs in with in preference to a user and password.',
      );
    } finally {
      forgetServerCatalog();
    }
    expect(serverCatalogInstalled()).toBe(false);
  });

  it.each(["nope", "constructor"])(
    "a type that names no engine is refused by the type-id sentence, with an agent credential or without one (%s)",
    (type) => {
      const stranger = { ...baseConn, type } as unknown as SeedConnection;
      for (const connection of [{ ...stranger, ...pair }, stranger]) {
        let refusal: unknown;
        try {
          projectSeedFileConnection(connection, ["admin"]);
        } catch (error) {
          refusal = error;
        }
        expect(refusal).toBeInstanceOf(UnknownProviderError);
        expect((refusal as Error).message).toBe(unknownTypeSentence(type));
      }
    },
  );
});

describe("control 3.28: the reserved role", () => {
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

describe("projectSeedFileConnection", () => {
  servingLibreDB();

  it("projects a row the roles do not select, sending only the roles the caller holds", () => {
    const projected = projectSeedFileConnection({ ...baseConn, roles: ["admin", "team-dev"] }, ["user"]);
    expect(projected.seedId).toBe("test");
    expect(projected.roles).toEqual([]);
  });

  it("keeps the mapper's read-only refusal", () => {
    expect(() => projectSeedFileConnection({ ...baseConn, readOnly: true, managed: false }, ["admin"])).toThrow(
      'Seed connection "test" sets readOnly: true with managed: false.',
    );
  });
});

describe("projectSeedFileConnection: whom the operator offers a seed to", () => {
  servingLibreDB();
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
      expect(projectSeedFileConnection({ ...baseConn, roles }, callerRoles).sharedWithNonAdminRoles).toBe(true);
    },
  );

  it("marks a row set apart for the Kubernetes access review as shared", () => {
    expect(
      projectSeedFileConnection({ ...baseConn, roles: [KUBERNETES_REVIEWED_ROLE] }, []).sharedWithNonAdminRoles,
    ).toBe(true);
  });

  it("leaves a seed offered to admins only unmarked rather than marked false", () => {
    expect("sharedWithNonAdminRoles" in projectSeedFileConnection({ ...baseConn, roles: ["admin"] }, ["admin"])).toBe(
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
    agentColumnValues: true,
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
      agentColumnValues: true,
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
