import { afterEach, beforeEach, describe, it, expect, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseGrantRegister, type RegisterGrants } from "@libredb/grant-register";
import {
  type ProviderFunction,
  READ_ROOT_MAX_CHARACTERS,
  READ_ROOTS_MAX,
  type SeedCheckEntry,
} from "@libredb/provider-sdk/calls";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { type EngineGrants, STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { CONNECTION_STRING_ACCEPTED, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { CREDENTIAL_WARNINGS, type CredentialWarning } from "@/lib/db/credential-warnings";
import { ETCD_MCP_ROOT_REFUSAL } from "@/lib/db/providers/keyvalue/etcd/connection-string";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { readRootsShapeRefusal } from "@/lib/db/read-roots";
import { admittedFile } from "@/lib/db/provider-files";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  serverCatalogInstalled,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { filterByRoles, withoutListedSecrets } from "@/lib/seed/connection-filter";
import type { ManagedConnection } from "@/lib/seed/types";
import type { DatabaseType } from "@/lib/types";
import {
  refuseInvalidAgentCredential,
  refuseMcpWhereNotOffered,
  refuseMcpWithoutAgentCredential,
  refuseMcpWithoutReadRoots,
  refuseReadOnlyWhereOpen,
  LiteralSeedConfigSchema,
  SeedCatalogBootUnfinishedError,
  SeedCompositionOrderError,
  SeedConnectionSchema,
  SeedConfigSchema,
  SeedDefaultsSchema,
} from "@/lib/seed/types";
import {
  type LegacyRegisterTable,
  legacyAgentCredentialTable,
  legacyRegisterTable,
} from "../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile,
  packageRow,
  plantedAgentCredential,
  type EditableEngine,
  withEngineRecord,
  withFieldRules,
  withDeclaredFields,
  withLoosestClaims,
  withOperatorOnlyFields,
  withSaslMechanismField,
  SASL_MECHANISMS,
  SASL_MECHANISM_GRANTS,
} from "../../helpers/package-catalog";
import { counting } from "../../helpers/planted-request-readers";
import {
  admitting,
  namingSeedCheck,
  PLANTED_SEED_CHECK,
  refusing,
  throwing,
  writingInto,
} from "../../helpers/planted-seed-checks";
import { takeReservedScratch } from "../../helpers/reserved-file-paths";

const agentCredentialRequired = legacyRegisterTable("agentCredentialRequired");
const exposable = legacyRegisterTable("exposable");
const readRootsRequired = legacyRegisterTable("readRootsRequired");
const writeReach = legacyRegisterTable("writeReach");
const agentCredential = legacyAgentCredentialTable();

const STAND_IN_MARKER = ["not", "a", "real", "marker"].join("-");

/** Every published default pair the shared record declares with a password, with the engine that declares it. */
const PUBLISHED_DEFAULT_PAIRS = Object.entries(CREDENTIAL_WARNINGS).flatMap(([type, entries]) =>
  (entries ?? []).flatMap((entry) =>
    entry.kind === "pair" && entry.password !== "" ? [{ type, user: entry.user, password: entry.password }] : [],
  ),
);

/**
 * The fields a type's own load checks need beyond a generic entry (SF-038): a Snowflake entry is refused without a
 * user, a role and a key, so a loop over every engine gives it these and judges only what the loop is about.
 */
const completeFor = (type: string): Record<string, unknown> =>
  type === "snowflake" ? { user: "u", role: "r", privateKey: "${SNOWFLAKE_PRIVATE_KEY}" } : {};

describe("SeedConnectionSchema", () => {
  const validConn = {
    id: "test-pg",
    name: "Test PG",
    type: "postgres",
    host: "localhost",
    port: 5432,
    roles: ["admin"],
  };

  it("accepts a valid connection", () => {
    const result = SeedConnectionSchema.safeParse(validConn);
    expect(result.success).toBe(true);
  });

  /**
   * The silent half of the round-trip (#765). Unlike the three
   * `Record<keyof DatabaseConnection, ...>` maps, a zod object STRIPS a key it does not
   * declare, so a seed file setting this on an owner holding tens of thousands of objects
   * would validate, lose the field, and scan the catalog anyway with nothing to show for
   * it. Nothing fails at compile time here, so it is pinned at run time.
   */
  it("carries a connection's no-scan choice through validation", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, skipObjectScan: true });
    expect(result.success).toBe(true);
    expect(result.data?.skipObjectScan).toBe(true);
  });

  it("leaves the no-scan choice absent when the seed does not make one", () => {
    const result = SeedConnectionSchema.safeParse(validConn);
    expect(result.success).toBe(true);
    expect(result.data?.skipObjectScan).toBeUndefined();
  });

  /**
   * The MCP opt-in (#246), pinned for the reason the no-scan choice is: zod strips an undeclared
   * key, so without the field a seed file's opt-in would validate and vanish.
   */
  it("carries a connection's MCP opt-in through validation", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, mcp: true });
    expect(result.success).toBe(true);
    expect(result.data?.mcp).toBe(true);
  });

  it("leaves the MCP opt-in absent when the seed does not make one", () => {
    expect(SeedConnectionSchema.safeParse(validConn).data?.mcp).toBeUndefined();
  });

  it("refuses an MCP opt-in that is not a boolean", () => {
    expect(SeedConnectionSchema.safeParse({ ...validConn, mcp: "yes" }).success).toBe(false);
  });

  it("rejects invalid id format (uppercase)", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, id: "INVALID" });
    expect(result.success).toBe(false);
  });

  it("rejects empty name", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, name: "" });
    expect(result.success).toBe(false);
  });

  it("rejects empty roles array", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: [] });
    expect(result.success).toBe(false);
  });

  it("accepts wildcard role", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: ["*"] });
    expect(result.success).toBe(true);
  });

  it("accepts valid custom role names like data-team", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: ["data-team"] });
    expect(result.success).toBe(true);
  });

  it("rejects empty role string", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: [""] });
    expect(result.success).toBe(false);
  });

  it("rejects role with leading or trailing whitespace", () => {
    const resultLeading = SeedConnectionSchema.safeParse({ ...validConn, roles: [" admin"] });
    expect(resultLeading.success).toBe(false);
    const resultTrailing = SeedConnectionSchema.safeParse({ ...validConn, roles: ["admin "] });
    expect(resultTrailing.success).toBe(false);
  });

  it("rejects role exceeding 64 characters", () => {
    const longRole = "a".repeat(65);
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: [longRole] });
    expect(result.success).toBe(false);
  });

  it("rejects role exceeding 64 bytes in UTF-8", () => {
    // 33 2-byte characters = 66 bytes, 33 characters (passes .max(64) characters but fails byte limit)
    const multiByteRole = "é".repeat(33);
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: [multiByteRole] });
    expect(result.success).toBe(false);
  });

  it("rejects role containing control characters", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: ["role\nwith\nnewline"] });
    expect(result.success).toBe(false);
  });

  it("accepts combined admin and user roles", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, roles: ["admin", "user"] });
    expect(result.success).toBe(true);
  });

  it("rejects invalid port range", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, port: 99999 });
    expect(result.success).toBe(false);
  });

  it("accepts valid color hex", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, color: "#10B981" });
    expect(result.success).toBe(true);
  });

  it("rejects invalid color format", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, color: "red" });
    expect(result.success).toBe(false);
  });

  it("rejects a database type outside the DatabaseType union", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, type: "clickhous" });
    expect(result.success).toBe(false);
  });

  it("accepts every valid database type", () => {
    const allTypes = [
      "postgres",
      "mysql",
      "mongodb",
      "oracle",
      "db2",
      "mssql",
      "libredb",
      "couchbase",
      "druid",
      "trino",
      "cassandra",
    ];
    for (const type of allTypes) {
      const result = SeedConnectionSchema.safeParse({ ...validConn, type });
      expect(result.success).toBe(true);
    }
  });

  /**
   * The enum held to the registry it follows (#1085). `SeedDatabaseType` is a zod VALUE, so an id missing from it would
   * be no compile error: a seed file naming an engine the product ships would be refused at startup. Driven from
   * `SHIPPED_DATABASE_TYPES`, so the next type-id fails here the day it lands rather than on somebody's deployment.
   */
  it("accepts every type-id the product ships", () => {
    const refused = SHIPPED_DATABASE_TYPES.filter(
      (type) => !SeedConnectionSchema.safeParse({ ...validConn, type, ...completeFor(type) }).success,
    );
    // Vacuity, by name: an empty registry would refuse nothing and pass.
    expect(SHIPPED_DATABASE_TYPES.length).toBeGreaterThan(0);
    expect(refused).toEqual([]);
  });

  it("takes its type options from SHIPPED_DATABASE_TYPES, the one list", () => {
    expect([...(SeedConnectionSchema.shape.type as z.ZodEnum).options].sort()).toEqual(
      [...SHIPPED_DATABASE_TYPES].sort(),
    );
  });
});

describe("SeedConfigSchema", () => {
  it("accepts valid config with version 1", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ id: "a", name: "A", type: "postgres", host: "h", roles: ["*"] }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects version 2", () => {
    const result = SeedConfigSchema.safeParse({
      version: "2",
      connections: [{ id: "a", name: "A", type: "postgres", host: "h", roles: ["*"] }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects duplicate connection IDs", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        { id: "dup", name: "A", type: "postgres", host: "h", roles: ["*"] },
        { id: "dup", name: "B", type: "mysql", host: "h", roles: ["*"] },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("names the repeated id once, at the path of its first repeat", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        { id: "pg", name: "A", type: "postgres", host: "h", roles: ["*"] },
        { id: "other", name: "B", type: "mysql", host: "h", roles: ["*"] },
        { id: "pg", name: "C", type: "postgres", host: "h", roles: ["*"] },
        { id: "pg", name: "D", type: "postgres", host: "h", roles: ["*"] },
        { id: "other", name: "E", type: "mysql", host: "h", roles: ["*"] },
      ],
    });
    if (result.success) throw new Error("the premise: repeated ids are refused");

    expect(result.error.issues.map((issue) => ({ path: issue.path, message: issue.message }))).toEqual([
      { path: ["connections", 2, "id"], message: 'Connection id "pg" is declared more than once' },
      { path: ["connections", 4, "id"], message: 'Connection id "other" is declared more than once' },
    ]);
  });

  it("rejects empty connections array", () => {
    const result = SeedConfigSchema.safeParse({ version: "1", connections: [] });
    expect(result.success).toBe(false);
  });
});

describe("SeedDefaultsSchema", () => {
  it("accepts valid ssl config with mode require", () => {
    const result = SeedDefaultsSchema.safeParse({
      ssl: { mode: "require", rejectUnauthorized: true },
    });
    expect(result.success).toBe(true);
  });

  // D26: SSLMode gained `verify-system`, and this zod enum is a VALUE kept in step by hand -
  // a mode missing here is not a compile error, it is a seed file the server rejects for a
  // mode the product supports.
  it("accepts ssl mode verify-system", () => {
    const result = SeedDefaultsSchema.safeParse({ ssl: { mode: "verify-system" } });
    expect(result.success).toBe(true);
  });

  it("rejects ssl mode prefer (not in SSLMode type)", () => {
    const result = SeedDefaultsSchema.safeParse({
      ssl: { mode: "prefer" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid environment", () => {
    const result = SeedDefaultsSchema.safeParse({ environment: "unknown" });
    expect(result.success).toBe(false);
  });
});

describe("SeedConnectionSchema: MongoDB's authSource", () => {
  // A seeded MongoDB connection whose users live in `admin` is the ordinary
  // deployment. Without this key the descriptor could not say so, and the managed
  // connection reported a credentials error.
  it("accepts a seeded connection that names its auth database", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "shop",
      name: "Shop",
      type: "mongodb",
      host: "mongo.internal",
      port: 27017,
      database: "shop",
      user: "app",
      password: "s3cret",
      authSource: "admin",
      roles: ["*"],
    });

    expect(result.success).toBe(true);
  });

  it("rejects an auth database that is not a string", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "shop",
      name: "Shop",
      type: "mongodb",
      host: "mongo.internal",
      authSource: 1,
      roles: ["*"],
    });

    expect(result.success).toBe(false);
  });
});

describe("SeedConnectionSchema: Cassandra's localDataCenter", () => {
  // The driver refuses to connect without it, so a seeded Cassandra connection that
  // could not carry it would be a managed connection nobody can open. It is optional
  // in the SCHEMA - every other engine has no use for it - and required by the
  // provider, which is where the refusal belongs.
  it("accepts a seeded connection that names its data centre", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "ring",
      name: "Ring",
      type: "cassandra",
      host: "cassandra.internal",
      port: 9042,
      database: "probe",
      localDataCenter: "datacenter1",
      roles: ["*"],
    });

    expect(result.success).toBe(true);
  });

  it("rejects a data centre that is not a string", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "ring",
      name: "Ring",
      type: "cassandra",
      host: "cassandra.internal",
      localDataCenter: 1,
      roles: ["*"],
    });

    expect(result.success).toBe(false);
  });
});

describe("SeedConnectionSchema: Elasticsearch's API key pair", () => {
  it("accepts a seeded Elasticsearch connection that carries the pair", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "logs",
      name: "Logs",
      type: "elasticsearch",
      host: "es.internal",
      port: 9200,
      apiKeyId: "seed-key-id",
      apiKeySecret: "seed-key-secret",
      roles: ["*"],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.apiKeyId).toBe("seed-key-id");
      expect(result.data.apiKeySecret).toBe("seed-key-secret");
    }
  });

  it("rejects the pair on OpenSearch rather than stripping it", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "logs",
      name: "Logs",
      type: "opensearch",
      host: "os.internal",
      port: 9200,
      apiKeyId: "seed-key-id",
      apiKeySecret: "seed-key-secret",
      roles: ["*"],
    });

    expect(result.success).toBe(false);
  });
});

describe("SeedConnectionSchema: Trino's schema", () => {
  it("accepts a seeded connection that names its session schema", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "memory",
      name: "Shop",
      type: "trino",
      host: "trino.internal",
      port: 8080,
      database: "memory",
      user: "app",
      schema: "default",
      roles: ["*"],
    });

    expect(result.success).toBe(true);
    if (result.success) expect(result.data.schema).toBe("default");
  });

  it("rejects a session schema that is not a string", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "memory",
      name: "Shop",
      type: "trino",
      host: "trino.internal",
      schema: 1,
      roles: ["*"],
    });

    expect(result.success).toBe(false);
  });
});

describe("SeedDefaultsSchema and the MCP opt-in", () => {
  it("refuses mcp in defaults, naming the per-connection rule, because a default would opt in every later connection", () => {
    const result = SeedDefaultsSchema.safeParse({ managed: true, mcp: true });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "mcp is set per connection and never in defaults: add mcp: true to each seed connection an MCP client may use",
    ]);
  });

  it("accepts defaults without it", () => {
    expect(SeedDefaultsSchema.safeParse({ managed: true }).success).toBe(true);
  });
});

/**
 * The MCP opt-in on an engine MCP is not offered for (#1089): refused at load, read from
 * the grant of `mcp.exposable` and never from a type-id. The rule is pinned here through `refuseMcpWhereNotOffered`
 * handed a reader of the legacy rows' exposure that answers false for another shipped type, the way `readOnlyControl`
 * is handed its engine's answer, so no case depends on which engine the record refuses.
 */
describe("SeedConnectionSchema: the MCP opt-in where MCP is not offered (#1089)", () => {
  const connection = { id: "cluster", name: "Cluster", host: "cluster.internal", roles: ["*"] };
  const notOffered = (type: string) =>
    `mcp is not offered for ${type}: the product does not expose this engine to MCP clients. Remove mcp from this connection.`;
  const refusingOnly = (type: DatabaseType) =>
    SeedConnectionSchema.superRefine(
      refuseMcpWhereNotOffered((engine) => ({ exposable: engine === type ? false : exposable[engine] })),
    );
  /**
   * The type the reader refuses: the first shipped type other than postgres that MCP is offered for and whose plain
   * connection loads, read at run time, throwing when none is left.
   */
  const withheld = SHIPPED_DATABASE_TYPES.find(
    (type) => type !== "postgres" && exposable[type] && SeedConnectionSchema.safeParse({ ...connection, type }).success,
  );
  if (withheld === undefined) throw new Error("no shipped type but postgres is offered to MCP with a plain connection");

  it("accepts mcp: true on every shipped engine the record offers MCP for", () => {
    const offered = SHIPPED_DATABASE_TYPES.filter((type) => exposable[type]);
    // Vacuity, by name: an empty population would refuse nothing and pass.
    expect(offered).toContain("postgres");
    // An engine MCP reads only under an agent credential is given one, which its own describe block covers.
    const agentKey = (type: (typeof offered)[number]) =>
      agentCredentialRequired[type] ? { agentUser: "agent", agentPassword: "${AGENT_SECRET}" } : {};
    // An engine MCP reads only beneath read roots is given one, which its own describe block covers.
    const roots = (type: (typeof offered)[number]) =>
      readRootsRequired[type] ? { agentReadRoots: ["nsu=urn:plant;s=Line1"] } : {};
    const refused = offered.filter(
      (type) =>
        SeedConnectionSchema.safeParse({
          ...connection,
          type,
          ...completeFor(type),
          ...agentKey(type),
          ...roots(type),
          mcp: true,
        }).data?.mcp !== true,
    );
    expect(refused).toEqual([]);
  });

  it.each([withheld])(
    "refuses mcp: true on %s where the record answers false, naming the type and the field",
    (type) => {
      const result = refusingOnly(type).safeParse({ ...connection, type, mcp: true });
      expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
        ["mcp", notOffered(type)],
      ]);
    },
  );

  it("accepts mcp: false, and no mcp at all, on an engine the record answers false for", () => {
    expect(refusingOnly(withheld).safeParse({ ...connection, type: withheld, mcp: false }).success).toBe(true);
    expect(refusingOnly(withheld).safeParse({ ...connection, type: withheld }).success).toBe(true);
  });

  it("refuses only the engine the record answers false for", () => {
    expect(refusingOnly(withheld).safeParse({ ...connection, type: "postgres", mcp: true }).success).toBe(true);
  });
});

describe("SeedConnectionSchema: an S3 connection is offered to MCP under an agent read key of its own", () => {
  const objects = {
    id: "objects",
    name: "Objects",
    type: "s3",
    host: "minio.internal",
    port: 9000,
    user: "AKIDCONNECTIONKEY",
    password: "${S3_SECRET}",
    roles: ["*"],
    mcp: true,
  };
  const issues = (fields: Record<string, unknown>) =>
    (SeedConnectionSchema.safeParse({ ...objects, ...fields }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("fails a seed with mcp: true and no agent key, naming mcp and the type", () => {
    expect(issues({})).toEqual([
      [
        "mcp",
        'Seed connection "objects" sets mcp: true on s3 without a read credential of its own (agentUser and agentPassword): MCP reads this engine only under that credential, whose grants are what bound what it reads. Set agentUser and agentPassword to a read credential, or remove mcp from this connection.',
      ],
    ]);
  });

  it("admits one whose agent key is a key of its own, written as references or literals", () => {
    expect(issues({ agentUser: "AKIDAGENTKEY", agentPassword: "${S3_AGENT_SECRET}" })).toEqual([]);
    expect(issues({ agentUser: "${S3_AGENT_KEY}", agentPassword: "${S3_AGENT_SECRET}" })).toEqual([]);
  });

  it("refuses an agent key ID that names the connection's own key, at agentUser", () => {
    expect(issues({ agentUser: " akidconnectionkey ", agentPassword: "${S3_AGENT_SECRET}" })).toEqual([
      [
        "agentUser",
        'Seed connection "objects": agentUser is refused: it names the connection\'s own user, and the s3 provider takes only an agent user of its own. Name a dedicated agent user.',
      ],
    ]);
  });
});

describe("SeedConnectionSchema: a Firestore connection (Firestore spec 3.3, 7)", () => {
  const firestore = { id: "orders", name: "Orders", type: "firestore", database: "acme-orders", roles: ["*"] };

  it("is accepted with no host, port or credential, the shape of an operator seed on the server's identity", () => {
    const result = SeedConnectionSchema.safeParse({ ...firestore, schema: "orders-eu", managed: true });
    expect(result.success).toBe(true);
    expect(result.data?.type).toBe("firestore");
    expect(result.data?.schema).toBe("orders-eu");
  });

  it("fails a seed with mcp: true, naming mcp and the type", () => {
    const result = SeedConnectionSchema.safeParse({ ...firestore, mcp: true });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      [
        "mcp",
        "mcp is not offered for firestore: the product does not expose this engine to MCP clients. Remove mcp from this connection.",
      ],
    ]);
  });

  it("keeps readOnly: true, which its provider enforces", () => {
    const result = SeedConnectionSchema.safeParse({ ...firestore, readOnly: true });
    expect(result.success).toBe(true);
    expect(result.data?.readOnly).toBe(true);
  });
});

describe("SeedConnectionSchema: Db2's consent to a cleartext password (#786)", () => {
  const db2 = {
    id: "warehouse",
    name: "Warehouse",
    type: "db2",
    host: "db2.internal",
    port: 50000,
    database: "TESTDB",
    user: "db2inst1",
    password: "secret",
    roles: ["*"],
  };

  // zod strips an undeclared key, so the consent would validate and vanish, and the provider would
  // then refuse a connection whose seed file did set it.
  it("carries the consent through validation", () => {
    const result = SeedConnectionSchema.safeParse({ ...db2, allowInsecureAuth: true });

    expect(result.success).toBe(true);
    expect(result.data?.allowInsecureAuth).toBe(true);
  });

  it("rejects a consent that is not a boolean, naming the field", () => {
    const result = SeedConnectionSchema.safeParse({ ...db2, allowInsecureAuth: "yes" });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["allowInsecureAuth"]);
  });

  // The schema has no type gate on this field: `db2` is only a valid seed to carry it.
  it("warehouse survives parsing (zod strips an undeclared key)", () => {
    const result = SeedConnectionSchema.safeParse({ ...db2, warehouse: "small-xy2t" });

    expect(result.success).toBe(true);
    expect(result.data?.warehouse).toBe("small-xy2t");
  });

  it("rejects a warehouse that is not a string, naming the field", () => {
    const result = SeedConnectionSchema.safeParse({ ...db2, warehouse: 42 });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([["warehouse"]]);
  });

  // The schema has no type gate on this field either: `db2` is only a valid seed to carry it.
  it("region survives parsing (zod strips an undeclared key)", () => {
    const result = SeedConnectionSchema.safeParse({ ...db2, region: "eu-central-1" });

    expect(result.success).toBe(true);
    expect(result.data?.region).toBe("eu-central-1");
  });

  it("leaves region absent when the seed names none", () => {
    expect(SeedConnectionSchema.safeParse(db2).data?.region).toBeUndefined();
  });

  it("rejects a region that is not a string, naming the field", () => {
    const result = SeedConnectionSchema.safeParse({ ...db2, region: 1 });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([["region"]]);
  });
});

/**
 * A field a legacy engine declares for itself: Studio's catalog with PostgreSQL's record planted to declare
 * `brokerLane`, as a bundled declaration's `connection.declaredFields` projects onto its legacy record, with the class
 * its register row grants it, which lists every declared field.
 */
describe("SeedConfigSchema: a field a legacy engine declares for itself", () => {
  beforeEach(() => {
    installServerCatalog(
      withEngineRecord(composeServerCatalog([], [], STUDIO_GRANT_REGISTER), "postgres", (engine) => ({
        ...engine,
        grants: Object.freeze({
          ...engine.grants,
          connectionFieldClasses: Object.freeze([Object.freeze({ field: "brokerLane", class: "identity" as const })]),
        }),
        client: Object.freeze({
          ...engine.client,
          connection: Object.freeze({
            ...engine.client.connection,
            declaredFields: Object.freeze([
              Object.freeze({
                name: "brokerLane",
                dialog: Object.freeze({
                  control: Object.freeze({ kind: "text", typing: "free", monospace: false, numeric: false }),
                  save: "typed",
                  icon: null,
                }),
              }),
            ]),
          }),
        }),
      })),
    );
  });
  afterEach(() => {
    forgetServerCatalog();
  });

  const entry = (type: string, fields: Record<string, unknown>) => ({
    id: "lanes",
    name: "Lanes",
    type,
    host: "db.internal",
    port: 5432,
    roles: ["*"],
    ...fields,
  });
  const parsed = (connection: Record<string, unknown>) =>
    SeedConfigSchema.safeParse({ version: "1", connections: [connection] });

  it("a legacy engine's seed keeps a field its engine declares and strips one it does not", () => {
    const lane = `lane-${randomUUID()}`;
    const kept = parsed(entry("postgres", { brokerLane: lane, otherLane: lane }));
    expect(kept.success).toBe(true);
    const [connection] = kept.data?.connections ?? [];
    expect((connection as Record<string, unknown>).brokerLane).toBe(lane);
    expect(Object.hasOwn(connection, "otherLane")).toBe(false);
    // The listed connection carries it, and nothing it was not given.
    const [listed] = filterByRoles(kept.data?.connections ?? [], ["admin"]);
    expect((listed as unknown as Record<string, unknown>).brokerLane).toBe(lane);
    expect(Object.hasOwn(listed, "otherLane")).toBe(false);
    // A value that is not text is refused at the field.
    const number = parsed(entry("postgres", { brokerLane: 7 }));
    expect(number.success).toBe(false);
    expect(number.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.brokerLane"]);
    // Another legacy engine, which declares no such field, strips it as any key its schema does not name.
    const other = parsed(entry("mysql", { brokerLane: lane }));
    expect(other.success).toBe(true);
    expect(Object.hasOwn(other.data?.connections[0] ?? {}, "brokerLane")).toBe(false);
    const [otherListed] = filterByRoles(other.data?.connections ?? [], ["admin"]);
    expect(Object.hasOwn(otherListed, "brokerLane")).toBe(false);
  });
});

/** A field a planted package engine declares for itself, which no seed schema of core names. */
describe("SeedConfigSchema: a field a package engine declares for itself", () => {
  beforeEach(() => {
    const declaring = withDeclaredFields([
      { name: "plannedRoute", class: "identity", cacheKey: false },
      { name: "tenantToken", class: "secret", cacheKey: true },
    ]);
    const pkg = admittedFor("acme-seedfields", admittedManifest("acmeseedfields", declaring));
    const granted = { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] } as const;
    const register = STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, "acmeseedfields", granted)]);
    installServerCatalog(composeServerCatalog([pkg], [], register));
  });
  afterEach(() => {
    forgetServerCatalog();
  });

  const parsed = (connection: Record<string, unknown>) =>
    SeedConfigSchema.safeParse({ version: "1", connections: [connection] });
  const entry = (fields: Record<string, unknown>) => ({
    id: "routes",
    name: "Routes",
    type: "acmeseedfields",
    host: "store.internal",
    port: 7000,
    roles: ["*"],
    ...fields,
  });

  it("a package engine's seed keeps a declared field as text and refuses another value naming the field", () => {
    const route = `route-${randomUUID()}`;
    const token = randomUUID();
    const kept = parsed(entry({ plannedRoute: route, tenantToken: token }));

    expect(kept.success).toBe(true);
    expect(kept.data?.connections[0]).toMatchObject({ plannedRoute: route, tenantToken: token });
    // The listed connection carries it to the open.
    const [listed] = filterByRoles(kept.data?.connections ?? [], ["admin"]);
    expect(listed).toMatchObject({ plannedRoute: route, tenantToken: token });
    // Listed to a reader that must not hold its credentials, it loses the field its engine declares secret and keeps
    // the one Studio grants as identity.
    const withheld = withoutListedSecrets(listed as ManagedConnection);
    expect(withheld).toMatchObject({ plannedRoute: route });
    expect(Object.hasOwn(withheld, "tenantToken")).toBe(false);
    // A value that is not text is refused at the field.
    const number = parsed(entry({ plannedRoute: 7 }));
    expect(number.success).toBe(false);
    expect(number.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.plannedRoute"]);
    // A name the engine does not declare is refused by name, as before.
    const other = parsed(entry({ otherRoute: route }));
    expect(other.success).toBe(false);
    expect(other.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      [
        "connections.0.otherRoute",
        'Seed connection "routes": otherRoute is refused: the acmeseedfields engine\'s provider package declares no such connection field, so its provider would never read it. Remove otherRoute from this connection.',
      ],
    ]);
  });
});

/** The SASL mechanism a parsed seed connection holds, a field its engine declares and no core type names. */
const mechanismOf = (connection: object | undefined): unknown =>
  (connection as Readonly<Record<string, unknown>> | undefined)?.saslMechanism;

/**
 * A SASL mechanism field a planted package engine declares for itself with three choices, as Kafka's manifest does, its
 * row granting it identity (neutral ids of tests/helpers/package-catalog.ts).
 */
describe("SeedConfigSchema: the SASL mechanism field of an engine that declares it", () => {
  beforeEach(() => {
    const pkg = admittedFor(
      "acme-seedsasl",
      admittedManifest("acmeseedsasl", (engine) => withSaslMechanismField(engine)),
    );
    installServerCatalog(
      composeServerCatalog(
        [pkg],
        [],
        STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, "acmeseedsasl", SASL_MECHANISM_GRANTS)]),
      ),
    );
  });
  afterEach(() => {
    forgetServerCatalog();
  });

  /** The seed file holding the one connection `connection`, parsed: a package engine's seed is read in its file. */
  const parsed = (connection: Record<string, unknown>) =>
    SeedConfigSchema.safeParse({ version: "1", connections: [connection] });
  const entry = () => ({
    id: "events",
    name: "Events",
    type: "acmeseedsasl",
    host: "broker.internal",
    port: 9092,
    user: "reader",
    password: randomUUID(),
    ssl: { mode: "verify-full" },
    roles: ["*"],
  });

  /**
   * The silent half zod has (#765): an undeclared key is STRIPPED, so a seeded SCRAM connection
   * would validate, lose its mechanism, and reach the provider as a user and password with no
   * mechanism to send them by. Nothing fails at compile time here, so it is pinned at run time.
   */
  it.each([...SASL_MECHANISMS])("carries the %s mechanism through validation", (mechanism) => {
    const result = parsed({ ...entry(), saslMechanism: mechanism });
    expect(result.success).toBe(true);
    expect(mechanismOf(result.data?.connections[0])).toBe(mechanism);
  });

  it("leaves the mechanism absent when the seed names none", () => {
    const result = parsed({ ...entry(), user: undefined, password: undefined });

    expect(result.success).toBe(true);
    expect(mechanismOf(result.data?.connections[0])).toBeUndefined();
  });

  it.each([
    ["a mechanism the provider does not implement", "OAUTHBEARER"],
    ["a mechanism the engine does not declare", "GSSAPI"],
    ["a mechanism spelled in the wrong case", "scram-sha-512"],
    ["an empty mechanism", ""],
  ])("rejects %s, naming the field", (_label, mechanism) => {
    const result = parsed({ ...entry(), saslMechanism: mechanism });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.saslMechanism"]);
    const message = result.error?.issues[0]?.message ?? "";
    expect(message).toBe(undeclaredChoiceSentence("events", "saslMechanism", "acmeseedsasl"));
    if (mechanism !== "") expect(message).not.toContain(mechanism);
  });

  it("rejects an environment reference, because the field takes a literal mechanism name", () => {
    // A mechanism names no credential and no address, so it is not one of the fields a `${ENV}`
    // or `${vault:...}` reference is resolved in, and the file is validated before anything is.
    const result = parsed({ ...entry(), saslMechanism: "${SASL_MECHANISM}" });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.saslMechanism"]);
  });
});

/** The load's refusal of a select field's value its engine does not declare among the field's choices. */
const undeclaredChoiceSentence = (id: string, field: string, engine: string): string =>
  `Seed connection "${id}": ${field} is refused: it is not one of the choices the ${engine} engine declares for this field. Write one of the choices its connection dialog offers, or remove ${field} from this connection.`;

/**
 * A select field's seed value and the choices its engine declares (`connection.dialog.options`): a planted package
 * engine declares choices generated at run time, so a value is checked against its engine's declaration and never
 * against a list core holds.
 */
describe("SeedConfigSchema: a select field's value and its engine's declared choices", () => {
  const first = `ALPHA-${randomUUID()}`;
  const second = `BETA-${randomUUID()}`;
  const choices = [first, second].map((value) => ({ value, label: value }));

  beforeEach(() => {
    installServerCatalog(
      composeServerCatalog(
        [
          admittedFor(
            "acme-seedchoice",
            admittedManifest("acmeseedchoice", (engine) => {
              withSaslMechanismField(engine);
              (engine.connection.dialog as Record<string, unknown>).options = [{ field: "saslMechanism", choices }];
            }),
          ),
          admittedFor(
            "acme-seedmethod",
            admittedManifest("acmeseedmethod", (engine) => {
              withSaslMechanismField(engine);
              engine.connection.fields = ["host", "port", "authMethod", "user", "password"];
              engine.connection.declaredFields = [];
              engine.connection.dialog = {
                ...(engine.connection.dialog as Record<string, unknown>),
                labels: [],
                hints: [],
                options: [{ field: "authMethod", choices }],
              };
            }),
          ),
        ],
        [],
        STUDIO_GRANT_REGISTER,
      ),
    );
  });
  afterEach(() => {
    forgetServerCatalog();
  });

  const file = (connection: Record<string, unknown>) => ({ version: "1", connections: [connection] });
  const entry = (type: string, values: Record<string, unknown>) => ({
    id: "events",
    name: "Events",
    type,
    host: "broker.internal",
    port: 9092,
    roles: ["*"],
    ...values,
  });

  it("a select field's value is checked against the engine's declared choices", () => {
    const declared = SeedConfigSchema.safeParse(file(entry("acmeseedchoice", { saslMechanism: first })));
    expect(declared.success).toBe(true);
    expect(mechanismOf(declared.data?.connections[0])).toBe(first);

    const undeclared = SeedConfigSchema.safeParse(file(entry("acmeseedchoice", { saslMechanism: "SCRAM-SHA-512" })));
    expect(undeclared.success).toBe(false);
    expect(undeclared.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.saslMechanism"]);
    const message = undeclared.error?.issues[0]?.message ?? "";
    expect(message).toBe(undeclaredChoiceSentence("events", "saslMechanism", "acmeseedchoice"));
    expect(message).not.toContain("SCRAM-SHA-512");
  });

  it("a reference in a select field the resolver resolves loads unjudged, and is judged whole in literal mode", () => {
    const reference = `\${AUTH_METHOD_${randomUUID().replaceAll("-", "_").toUpperCase()}}`;
    const written = entry("acmeseedmethod", { authMethod: reference });

    expect(SeedConfigSchema.safeParse(file(written)).success).toBe(true);
    const literal = LiteralSeedConfigSchema.safeParse(file(written));
    expect(literal.success).toBe(false);
    expect(literal.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.authMethod"]);
    expect(literal.error?.issues[0]?.message).toBe(undeclaredChoiceSentence("events", "authMethod", "acmeseedmethod"));

    const nonChoice = entry("acmeseedmethod", { authMethod: `GAMMA-${randomUUID()}` });
    for (const schema of [SeedConfigSchema, LiteralSeedConfigSchema]) {
      const result = schema.safeParse(file(nonChoice));
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.authMethod"]);
    }
    for (const schema of [SeedConfigSchema, LiteralSeedConfigSchema]) {
      expect(schema.safeParse(file(entry("acmeseedmethod", { authMethod: second }))).success).toBe(true);
    }
  });
});

/**
 * OPC UA's five fields (#1677), and the reason this block exists at all.
 *
 * THE PIN IS THE PROVIDER'S WHOLE SAFETY PROPERTY, AND ZOD DROPPED IT IN SILENCE. Measured before
 * the fields were declared: a seed file naming `securityMode: "SignAndEncrypt"` and a thumbprint
 * parsed, validated and reached the provider with NEITHER - an unpinned connection, dialled with
 * the library's default, which trusts a server on first sight and keeps trusting a replacement
 * certificate after the server is rebuilt. An operator who seeded a pinned plant connection was
 * handed the one thing the mode exists to prevent, and nothing anywhere said so.
 *
 * The mode and the pin are fields OPC UA declares for itself, which the core connection schema names no member for, so
 * each case parses a seed file, as the load does.
 */
describe("SeedConfigSchema: OPC UA's mode, pin and deployment paths", () => {
  const opcua = {
    id: "plant",
    name: "Plant",
    type: "opcua",
    host: "opc.tcp://plc.ornek.net:4840/UA/Server",
    ssl: { mode: "disable" },
    roles: ["*"],
  };
  const pin = "B9:43:2E:D1:31:E3:00:92:D2:A0:61:92:84:76:3A:40:3C:33:FC:39:29:54:67:28:86:4B:27:B4:75:C9:52:9A";
  const fileOf = (entry: Record<string, unknown>) => SeedConfigSchema.safeParse({ version: "1", connections: [entry] });
  /** The member `field` of a parsed connection, read by name: the mode and the pin are no core type's members. */
  const memberOf = (connection: object | undefined, field: string): unknown =>
    (connection as Readonly<Record<string, unknown>> | undefined)?.[field];

  it("carries the mode, the pin and the three deployment paths through validation", () => {
    const result = fileOf({
      ...opcua,
      securityMode: "SignAndEncrypt",
      serverCertificateThumbprint: pin,
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/run/secrets/opcua/client.der",
      clientPrivateKeyPath: "/run/secrets/opcua/client.pem",
    });

    expect(result.success).toBe(true);
    const connection = result.data?.connections[0];
    expect(memberOf(connection, "securityMode")).toBe("SignAndEncrypt");
    expect(memberOf(connection, "serverCertificateThumbprint")).toBe(pin);
    expect(memberOf(connection, "securityPolicyUri")).toBe("http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256");
    expect(memberOf(connection, "clientCertificatePath")).toBe("/run/secrets/opcua/client.der");
    expect(memberOf(connection, "clientPrivateKeyPath")).toBe("/run/secrets/opcua/client.pem");
  });

  it.each(["None", "Sign", "SignAndEncrypt"])("accepts the mode %s, which is the server's own word", (mode) => {
    const result = fileOf({ ...opcua, securityMode: mode });

    expect(result.success).toBe(true);
    expect(memberOf(result.data?.connections[0], "securityMode")).toBe(mode);
  });

  it.each([
    ["a mode this engine does not have", "verify-full"],
    ["a mode spelled in the wrong case", "signandencrypt"],
    ["an empty mode", ""],
    ["an environment reference, which is resolved for no such field", "${OPCUA_MODE}"],
    ["a mode that is not text", 3],
  ])("rejects %s, naming the field", (_label, mode) => {
    const result = fileOf({ ...opcua, securityMode: mode });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.securityMode"]);
  });

  it.each([
    "securityMode",
    "serverCertificateThumbprint",
    "securityPolicyUri",
    "clientCertificatePath",
    "clientPrivateKeyPath",
  ])("refuses %s on another engine, where no provider reads it", (field) => {
    const result = fileOf({
      id: "pg",
      name: "Postgres",
      type: "postgres",
      host: "db.ornek.net",
      ssl: { mode: "verify-full" },
      roles: ["*"],
      [field]: field === "securityMode" ? "SignAndEncrypt" : "value",
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(`connections.0.${field}`);
  });
});

/**
 * A select of a bundled engine's core field is not checked against its choices at load: only a field an engine declares
 * for itself is (`refuseUndeclaredChoices`). Snowflake's sign-in method is any text in a seed file, judged by
 * Snowflake's own static checks, so the load's choice check reaching a core select would change its answer.
 */
describe("SeedConfigSchema: a bundled engine's core select", () => {
  it("a bundled engine's core select is not checked against its choices at load", () => {
    const method = `method-${randomUUID()}`;
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        {
          id: "sf",
          name: "Snowflake",
          type: "snowflake",
          host: "myorg-myaccount",
          user: "STUDIO_SVC",
          authMethod: method,
          password: "${SNOWFLAKE_PAT}",
          roles: ["admin"],
        },
      ],
    });
    const messages = (result.error?.issues ?? []).map((issue) => issue.message);
    expect(messages.filter((message) => message.includes("is not one of the choices"))).toEqual([]);
  });
});

/**
 * OPC UA's read roots: the node ids an operator declares beneath which agent mode and MCP read. Every refusal of the
 * grammar names the element by its index inside the sentence, at the field's path, never the rest of the file.
 */
describe("SeedConnectionSchema: OPC UA's read roots", () => {
  const opcua = {
    id: "plant",
    name: "Plant",
    type: "opcua",
    host: "opc.tcp://plc.ornek.net:4840/UA/Server",
    roles: ["*"],
  };
  const refusal = (agentReadRoots: unknown) => {
    const result = SeedConnectionSchema.safeParse({ ...opcua, agentReadRoots });
    expect(result.success).toBe(false);
    return result.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  };
  const framed = (sentence: string) => ({
    path: "agentReadRoots",
    message: `Seed connection "plant": agentReadRoots is refused: ${sentence}`,
  });

  it("carries a valid list through validation, on a managed and an unmanaged seed", () => {
    const roots = ["nsu=http://microsoft.com/Opc/OpcPlc/;s=Telemetry", "i=2256"];
    for (const managed of [true, false]) {
      const result = SeedConfigSchema.safeParse({
        version: "1",
        connections: [{ ...opcua, managed, agentReadRoots: roots }],
      });
      expect(result.success).toBe(true);
      expect(result.data?.connections[0]?.agentReadRoots).toEqual(roots);
    }
  });

  it("refuses anything but a list of strings in the table's words, not zod's", () => {
    for (const value of ["i=2256", 3, [3]])
      expect(refusal(value)).toEqual([
        framed('agentReadRoots is a list of node ids, such as ["nsu=urn:plant;s=Line1"].'),
      ]);
  });

  it.each([
    [
      [],
      "agentReadRoots is empty: list at least one node id agent mode and MCP may read beneath, or remove agentReadRoots.",
    ],
    [
      Array.from({ length: 33 }, (_, i) => `nsu=urn:plant;i=${i}`),
      "agentReadRoots holds 33 roots, and a connection takes at most 32: declare the folders that hold the process data rather than each node.",
    ],
    [["i=2256", `nsu=urn:plant;s=${"x".repeat(512)}`], "agentReadRoots[1] is longer than 512 characters."],
    [
      ["${PLANT_ROOT}"],
      "agentReadRoots[0] is a reference: read roots are written in the seed file as they are, since they are neither a credential nor an address.",
    ],
    [
      ["Telemetry"],
      "agentReadRoots[0] is not a node id: write nsu=<namespace URI>;s=<name>, or i=, g= or b= for the identifier.",
    ],
    [
      ["nsu=urn:plant;b=A"],
      "agentReadRoots[0] has an identifier that does not decode, so Studio cannot tell which node it names.",
    ],
    [
      ["ns=3;s=Telemetry"],
      "agentReadRoots[0] names its namespace by index, which a server restart can move to another namespace: write it with the namespace URI, nsu=<uri>;..., as the server's NamespaceArray lists it.",
    ],
    [
      ["nsu=http://opcfoundation.org/UA/Diagnostics;i=1"],
      "agentReadRoots[0] is in the OPC Foundation diagnostics namespace, which servers built on the OPC Foundation .NET stack use for their session and subscription diagnostics, and is never a read root.",
    ],
    [["i=2256", "ns=0;i=2256"], "agentReadRoots[1] names the same node as agentReadRoots[0]."],
  ])("refuses %j with its framed sentence at the field's path", (roots, sentence) => {
    expect(refusal(roots)).toEqual([framed(sentence)]);
  });

  it("refuses a namespace-0 node outside the fixed table", () => {
    const [issue] = refusal(["i=85"]) ?? [];
    expect(issue?.path).toBe("agentReadRoots");
    expect(issue?.message).toStartWith(
      'Seed connection "plant": agentReadRoots is refused: agentReadRoots[0] names a namespace-0 node that is not offered as a read root',
    );
  });

  it("refuses read roots on a seed of an engine whose grant reads none, in Studio's sentence, and takes them where a crafted row states the grant", () => {
    const postgres = {
      id: "pg",
      name: "Postgres",
      type: "postgres",
      host: "db.ornek.net",
      roles: ["*"],
      agentReadRoots: ["nsu=urn:plant;s=A"],
    };
    // Vacuity: PostgreSQL's row states that agent mode and MCP read it beneath no roots.
    expect(readRootsRequired.postgres).toBe(false);
    const result = SeedConnectionSchema.safeParse(postgres);
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      [
        "agentReadRoots",
        'Seed connection "pg": agentReadRoots is refused: agent mode and MCP read a postgres connection beneath no read roots, so the roots would bound nothing. Remove agentReadRoots from this connection.',
      ],
    ]);
    // The sentence names the connection and the engine, never the roots.
    expect(JSON.stringify(result.error?.issues)).not.toContain("nsu=urn:plant;s=A");

    // Where the engine's grant states the claim, the same entry loads with its roots.
    installServerCatalog(
      withEngineRecord(composeServerCatalog([], [], STUDIO_GRANT_REGISTER), "postgres", (engine) => ({
        ...engine,
        grants: Object.freeze({ ...engine.grants, readRootsRequired: true }),
      })),
    );
    try {
      expect(servedEngineRecord("postgres").grants.readRootsRequired).toBe(true);
      const taken = SeedConnectionSchema.safeParse(postgres);
      expect(taken.error?.issues).toBeUndefined();
      expect(taken.data?.agentReadRoots).toEqual(["nsu=urn:plant;s=A"]);
    } finally {
      forgetServerCatalog();
    }
  });

  it("refuses mcp: true without read roots, at the mcp field, and loads it with them", () => {
    const refused = SeedConnectionSchema.safeParse({ ...opcua, mcp: true });
    expect(refused.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      [
        "mcp",
        'Seed connection "plant" sets mcp: true on opcua without agentReadRoots: MCP reads this engine only beneath read roots its seed declares. Add agentReadRoots, or remove mcp from this connection.',
      ],
    ]);
    const loaded = SeedConnectionSchema.safeParse({ ...opcua, mcp: true, agentReadRoots: ["i=2256"] });
    expect(loaded.data?.mcp).toBe(true);
    const offered = refuseMcpWithoutReadRoots((engine) => ({
      readRootsRequired: engine === "opcua" ? false : readRootsRequired[engine],
    }));
    const issues: unknown[] = [];
    offered({ id: "plant", type: "opcua", mcp: true }, { addIssue: (issue: unknown) => issues.push(issue) } as never);
    expect(issues).toEqual([]);
  });

  it("refuses the field in defaults", () => {
    const result = SeedDefaultsSchema.safeParse({ agentReadRoots: ["i=2256"] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      "agentReadRoots is set per connection and never in defaults: add the read roots to each seed connection whose agent and MCP reads they bound.",
    );
  });
});

/**
 * NETCONF's host key pin, a field NETCONF's declaration declares for itself, so the seed file's schema takes it for a
 * NETCONF entry (the core connection schema names no such member). The provider refuses an empty pin, and agent mode
 * starts only on a connection the server lists itself, so a seed that could not carry the pin could never be opened,
 * by agent mode or the editor.
 */
describe("SeedConfigSchema: the NETCONF host key pin", () => {
  const netconf = {
    id: "router",
    name: "Router",
    type: "netconf",
    host: "router.ornek.net",
    port: 830,
    user: "ro",
    password: "${NETCONF_PASSWORD}",
    roles: ["*"],
  };
  const pin = "SHA256:ux1QoYIetXzfp0HM4zDEdPuDHyyUC3vkI5cuC3QcRMU";

  /** The pin a parsed connection holds, a field NETCONF declares for itself and no core type names. */
  const pinOf = (connection: object | undefined): unknown =>
    (connection as Readonly<Record<string, unknown>> | undefined)?.hostKeyFingerprint;
  const fileOf = (entry: Record<string, unknown>) => SeedConfigSchema.safeParse({ version: "1", connections: [entry] });

  it("carries hostKeyFingerprint through validation", () => {
    const result = fileOf({ ...netconf, hostKeyFingerprint: pin });

    expect(result.success).toBe(true);
    expect(pinOf(result.data?.connections[0])).toBe(pin);
  });

  it("refuses a pin that is not text, at the field", () => {
    const result = fileOf({ ...netconf, hostKeyFingerprint: 830 });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.hostKeyFingerprint"]);
  });

  it("refuses hostKeyFingerprint on another engine, where no provider reads it", () => {
    const result = fileOf({
      id: "pg",
      name: "Postgres",
      type: "postgres",
      host: "db.ornek.net",
      roles: ["*"],
      hostKeyFingerprint: pin,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.hostKeyFingerprint"]);
  });
});

/**
 * The read-only mode (#1089). Declared for the reason skipObjectScan is (zod strips an undeclared
 * key, and a seed file's mode would validate and vanish, leaving a connection that writes), accepted
 * only on an engine whose write reach is not open, never a reference, never a default, and only on a
 * managed seed.
 */
describe("SeedConnectionSchema: the read-only mode (#1089)", () => {
  const validConn = {
    id: "test-pg",
    name: "Test PG",
    type: "postgres",
    host: "localhost",
    port: 5432,
    roles: ["admin"],
  };

  /** The load's refusal of `readOnly: true` on an engine whose provider does not enforce it. */
  const unenforced = (type: string) =>
    `readOnly is not offered for ${type}: its provider does not enforce a read-only mode, so the connection would be listed as read-only and still write. Remove readOnly from this connection, or connect with a database role that cannot write.`;

  it("carries readOnly: false through validation", () => {
    const result = SeedConnectionSchema.safeParse({ ...validConn, readOnly: false });
    expect(result.success).toBe(true);
    expect(result.data?.readOnly).toBe(false);
  });

  it("leaves the mode absent when the seed does not set it", () => {
    const result = SeedConnectionSchema.safeParse(validConn);
    expect(result.success).toBe(true);
    expect(result.data?.readOnly).toBeUndefined();
  });

  it("refuses readOnly: true on every engine whose write reach is open, naming the type and the field", () => {
    const refusing = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] === "open");
    // Vacuity, by name: an empty population would refuse nothing and pass.
    expect(refusing).toContain("postgres");
    for (const type of refusing) {
      const result = SeedConnectionSchema.safeParse({ ...validConn, type, ...completeFor(type), readOnly: true });
      expect({ type, issues: result.error?.issues.map((issue) => [issue.path.join("."), issue.message]) }).toEqual({
        type,
        issues: [["readOnly", unenforced(type)]],
      });
    }
  });

  it("accepts readOnly: true on every engine whose write reach is not open, none and guarded alike", () => {
    const keeping = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] !== "open");
    // Vacuity: one engine of each reach, so an empty or one-sided population fails.
    expect(keeping).toContain("etcd");
    expect(keeping.some((type) => writeReach[type] === "none")).toBe(true);
    // A secret reference, so the credential refusal below, which judges only what the file shows, stays out of it.
    const secret = ["${SEED", "SECRET}"].join("_");
    const refused = keeping.filter(
      (type) =>
        SeedConnectionSchema.safeParse({ ...validConn, type, ...completeFor(type), password: secret, readOnly: true })
          .data?.readOnly !== true,
    );
    expect(refused).toEqual([]);
  });

  /**
   * The rule is pinned through `refuseReadOnlyWhereOpen` handed a reader of the legacy rows' write reach that answers otherwise for
   * one engine each way, so the refusal is read from the record it is handed and from no other answer.
   */
  it("reads the record it is handed: an engine recorded open is refused, and one recorded none is admitted", () => {
    const schema = (reach: LegacyRegisterTable<"writeReach">) =>
      SeedConnectionSchema.superRefine(refuseReadOnlyWhereOpen((engine) => ({ writeReach: reach[engine] })));
    const issuesOf = (reach: LegacyRegisterTable<"writeReach">, type: string) =>
      schema(reach)
        .safeParse({ ...validConn, type, password: ["${SEED", "SECRET}"].join("_"), readOnly: true })
        .error?.issues.map((issue) => [issue.path.join("."), issue.message]);
    expect(issuesOf({ ...writeReach, etcd: "open" }, "etcd")).toEqual([["readOnly", unenforced("etcd")]]);
    // The installed record says none and the handed reader says open: the reader is what the rule reads.
    const none = withEngineRecord(composeServerCatalog([], [], STUDIO_GRANT_REGISTER), "postgres", (engine) => ({
      ...engine,
      grants: Object.freeze({ ...engine.grants, writeReach: "none" }),
    }));
    installServerCatalog(none);
    try {
      expect(issuesOf({ ...writeReach, postgres: "open" }, "postgres")).toEqual([["readOnly", unenforced("postgres")]]);
      expect(
        SeedConnectionSchema.safeParse({ ...validConn, password: ["${SEED", "SECRET}"].join("_"), readOnly: true })
          .success,
      ).toBe(true);
    } finally {
      forgetServerCatalog();
    }
    expect(
      schema({ ...writeReach, postgres: "none" }).safeParse({ ...validConn, readOnly: true }).error?.issues.length,
    ).toBe(1);
  });

  /**
   * A read-only seed is a promise about the host as much as about Studio's code, so an engine with no write path
   * does not discharge the credential refusal: a keyless read-only seed stays refused wherever the type declares
   * that no secret leaves the server open, whatever its family.
   */
  it("keeps the no-secret refusal on every engine whose write reach is none and that declares one", () => {
    const declaring = SHIPPED_DATABASE_TYPES.filter(
      (type) => writeReach[type] === "none" && CREDENTIAL_WARNINGS[type]?.some((entry) => entry.kind === "no-secret"),
    );
    // Vacuity: an empty population would refuse nothing and pass.
    expect(declaring.length).toBeGreaterThan(0);
    for (const type of declaring) {
      const result = SeedConnectionSchema.safeParse({ ...validConn, type, readOnly: true });
      expect({ type, paths: result.error?.issues.map((issue) => issue.path.join(".")) }).toEqual({
        type,
        paths: ["password"],
      });
    }
  });

  it("keeps the managed: false refusal on every engine whose write reach is not open", () => {
    const keeping = SHIPPED_DATABASE_TYPES.filter((type) => writeReach[type] !== "open");
    // Vacuity: an empty population would refuse nothing and pass.
    expect(keeping.length).toBeGreaterThan(0);
    for (const type of keeping) {
      const result = SeedConfigSchema.safeParse({
        version: "1",
        connections: [
          {
            ...validConn,
            type,
            ...completeFor(type),
            password: ["${SEED", "SECRET}"].join("_"),
            readOnly: true,
            managed: false,
          },
        ],
      });
      expect({ type, paths: result.error?.issues.map((issue) => issue.path.join(".")) }).toEqual({
        type,
        paths: ["connections.0.readOnly"],
      });
    }
  });

  it.each([
    ["the string true", "true"],
    ["an environment reference", "${SEED_READ_ONLY}"],
    ["null", null],
  ])(
    "refuses %s, naming the field, because the mode is a literal boolean that nothing resolves",
    (_label, readOnly) => {
      const result = SeedConnectionSchema.safeParse({ ...validConn, readOnly });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["readOnly"]);
    },
  );
});

describe("SeedDefaultsSchema and the read-only mode (#1089)", () => {
  it.each([true, false])("refuses readOnly: %p in defaults, naming the per-connection rule", (readOnly) => {
    // A default is merged only after the file is parsed, past the refusal of an engine whose provider
    // does not enforce the mode, so a merged default would reach engines that ignore it.
    const result = SeedDefaultsSchema.safeParse({ managed: true, readOnly });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      [
        "readOnly",
        "readOnly is set per connection and never in defaults: add readOnly: true to each seed connection that must refuse writes",
      ],
    ]);
  });
});

describe("SeedConfigSchema: a read-only seed must be managed (#1089)", () => {
  const connection = { id: "cluster", name: "Cluster", type: "postgres", host: "h", roles: ["*"] };
  const issuesOf = (config: unknown) => {
    const result = SeedConfigSchema.safeParse(config);
    return result.success ? [] : result.error.issues.map((issue) => [issue.path.join("."), issue.message]);
  };
  const why =
    "an unmanaged seed is copied into the browser of every user its roles admit, with its password and TLS client key, and Duplicate turns that copy into a connection of the user's own whose readOnly can be cleared. Set managed: true on this connection, or remove readOnly.";
  const onConnection = `readOnly: true needs a managed connection, and this one has managed: false: ${why}`;
  const fromDefaults = `readOnly: true needs a managed connection, and this one has managed: false from defaults.managed: ${why}`;
  // This describe's engine, postgres, does not enforce the mode, so each read-only case also carries the
  // engine's own refusal first; the managed rule is the second issue, and its absence is the assertion where
  // the seed is managed. The same cases over etcd, which enforces it, are in the describe
  // "SeedConfigSchema: a read-only etcd seed (#1089 E6)" below.
  const enginePostgres =
    "readOnly is not offered for postgres: its provider does not enforce a read-only mode, so the connection would be listed as read-only and still write. Remove readOnly from this connection, or connect with a database role that cannot write.";

  it("refuses readOnly: true beside managed: false, naming both fields", () => {
    expect(issuesOf({ version: "1", connections: [{ ...connection, readOnly: true, managed: false }] })).toEqual([
      ["connections.0.readOnly", enginePostgres],
      ["connections.0.readOnly", onConnection],
    ]);
  });

  it("refuses it when managed: false comes from defaults.managed, and names defaults.managed", () => {
    expect(
      issuesOf({ version: "1", defaults: { managed: false }, connections: [{ ...connection, readOnly: true }] }),
    ).toEqual([
      ["connections.0.readOnly", enginePostgres],
      ["connections.0.readOnly", fromDefaults],
    ]);
  });

  it("takes the connection's own managed: true over defaults.managed: false, the precedence of the merge", () => {
    expect(
      issuesOf({
        version: "1",
        defaults: { managed: false },
        connections: [{ ...connection, readOnly: true, managed: true }],
      }),
    ).toEqual([["connections.0.readOnly", enginePostgres]]);
  });

  it("reads a seed that sets neither as managed, the default the mapper applies", () => {
    expect(issuesOf({ version: "1", connections: [{ ...connection, readOnly: true }] })).toEqual([
      ["connections.0.readOnly", enginePostgres],
    ]);
  });

  it("names the connection the refusal belongs to by its index", () => {
    expect(
      issuesOf({
        version: "1",
        connections: [
          { ...connection, id: "first", managed: false },
          { ...connection, id: "second", readOnly: true, managed: false },
        ],
      }),
    ).toEqual([
      ["connections.1.readOnly", enginePostgres],
      ["connections.1.readOnly", onConnection],
    ]);
  });

  it("asks nothing of a seed that is not read-only, managed or not", () => {
    expect(issuesOf({ version: "1", connections: [{ ...connection, managed: false }] })).toEqual([]);
    expect(issuesOf({ version: "1", connections: [{ ...connection, readOnly: false, managed: false }] })).toEqual([]);
  });
});

/**
 * The cases of the read-only rules that need an engine whose provider enforces the mode (#1089 E6), which no
 * engine did until etcd: each seed is refused by the managed rule alone, as one issue, or loads.
 */
describe("SeedConfigSchema: a read-only etcd seed (#1089 E6)", () => {
  const etcd = { id: "cluster", name: "Cluster", type: "etcd", host: "etcd.internal", roles: ["*"] };
  const issuesOf = (config: unknown) => {
    const result = SeedConfigSchema.safeParse(config);
    return result.success ? [] : result.error.issues.map((issue) => [issue.path.join("."), issue.message]);
  };
  const why =
    "an unmanaged seed is copied into the browser of every user its roles admit, with its password and TLS client key, and Duplicate turns that copy into a connection of the user's own whose readOnly can be cleared. Set managed: true on this connection, or remove readOnly.";

  it("refuses readOnly: true beside managed: false, as the one managed issue", () => {
    expect(issuesOf({ version: "1", connections: [{ ...etcd, readOnly: true, managed: false }] })).toEqual([
      ["connections.0.readOnly", `readOnly: true needs a managed connection, and this one has managed: false: ${why}`],
    ]);
  });

  it("refuses it when managed: false comes from defaults.managed, naming defaults.managed", () => {
    expect(
      issuesOf({ version: "1", defaults: { managed: false }, connections: [{ ...etcd, readOnly: true }] }),
    ).toEqual([
      [
        "connections.0.readOnly",
        `readOnly: true needs a managed connection, and this one has managed: false from defaults.managed: ${why}`,
      ],
    ]);
  });

  it("loads readOnly: true with managed: true over defaults.managed: false, and with neither set", () => {
    expect(
      issuesOf({
        version: "1",
        defaults: { managed: false },
        connections: [{ ...etcd, readOnly: true, managed: true }],
      }),
    ).toEqual([]);
    expect(issuesOf({ version: "1", connections: [{ ...etcd, readOnly: true }] })).toEqual([]);
  });

  it("refuses a string readOnly on an etcd seed, naming the field", () => {
    const result = SeedConnectionSchema.safeParse({ ...etcd, readOnly: "true" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["readOnly"]);
  });

  it("carries readOnly: true on an etcd seed through validation", () => {
    const result = SeedConnectionSchema.safeParse({ ...etcd, readOnly: true });
    expect(result.success).toBe(true);
    expect(result.data?.readOnly).toBe(true);
  });
});

describe("SeedConfigSchema: an etcd seed opted into MCP", () => {
  const etcd = { id: "cluster", name: "Cluster", type: "etcd", host: "etcd.internal", roles: ["*"] };
  const issuesOf = (connection: Record<string, unknown>) =>
    (SeedConfigSchema.safeParse({ version: "1", connections: [connection] }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("parses one with mcp: true and a user of its own, which the server proves reads only when it opens", () => {
    expect(issuesOf({ ...etcd, user: "agent_reader", password: "${ETCD_READER_PASSWORD}", mcp: true })).toEqual([]);
  });

  it("refuses one with mcp: true that signs in as root, naming the field and why", () => {
    expect(issuesOf({ ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}", mcp: true })).toEqual([
      ["connections.0.user", `Seed connection "cluster": user is refused: ${ETCD_MCP_ROOT_REFUSAL}`],
    ]);
  });

  it("leaves root, and a user written as a reference, to the editor and to the check at open", () => {
    expect(issuesOf({ ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}" })).toEqual([]);
    expect(issuesOf({ ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}", mcp: false })).toEqual([]);
    expect(issuesOf({ ...etcd, user: "${ETCD_USER}", password: "${ETCD_PASSWORD}", mcp: true })).toEqual([]);
  });

  it("parses one that says nothing of mcp", () => {
    expect(SeedConfigSchema.safeParse({ version: "1", connections: [etcd] }).success).toBe(true);
  });

  it("judges the agent user MCP signs in as, so root as the seed's user beside an agent user of its own loads", () => {
    const owner = { ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}", mcp: true };
    expect(issuesOf({ ...owner, agentUser: "agent_reader", agentPassword: "${ETCD_AGENT_PASSWORD}" })).toEqual([]);
    // A reference agent user is unknown at load, and the proof refuses root when the connection opens.
    expect(issuesOf({ ...owner, agentUser: "${ETCD_AGENT_USER}", agentPassword: "${ETCD_AGENT_PASSWORD}" })).toEqual(
      [],
    );
  });

  it("judges the seed's user when the agent user is empty, so root as that user is refused at user", () => {
    expect(
      issuesOf({
        ...etcd,
        user: "root",
        password: "${ETCD_ROOT_PASSWORD}",
        mcp: true,
        agentUser: "",
        agentPassword: "",
      }),
    ).toEqual([["connections.0.user", `Seed connection "cluster": user is refused: ${ETCD_MCP_ROOT_REFUSAL}`]]);
  });

  it("refuses root as the agent user, at agentUser", () => {
    expect(
      issuesOf({ ...etcd, user: "owner", mcp: true, agentUser: "root", agentPassword: "${ETCD_AGENT_PASSWORD}" }),
    ).toEqual([
      ["connections.0.agentUser", `Seed connection "cluster": agentUser is refused: ${ETCD_MCP_ROOT_REFUSAL}`],
    ]);
  });
});

// The same five cases for each InfluxDB type: the type loads, a managed read-only seed with a secret reference
// loads, a read-only seed with no secret is refused with the type's no-secret sentence, and mcp and
// allowInsecureAuth both load.
for (const { type, secret } of [
  { type: "influxdb", secret: "${INFLUX_READER_PASSWORD}" },
  { type: "influxdb3", secret: "${INFLUXDB3_TOKEN}" },
] as const) {
  describe(`SeedConnectionSchema: an ${type} seed`, () => {
    const seed = { id: "metrics", name: "Metrics", type, host: "influx.internal", roles: ["*"] };

    it(`accepts the ${type} type`, () => {
      expect(SeedConnectionSchema.safeParse(seed).success).toBe(true);
    });

    it(`loads a managed read-only ${type} seed holding a secret reference`, () => {
      const result = SeedConfigSchema.safeParse({
        version: "1",
        connections: [{ ...seed, user: "reader", password: secret, readOnly: true, managed: true }],
      });
      expect(result.success).toBe(true);
    });

    it(`refuses a read-only ${type} seed with no secret, naming the no-secret warning`, () => {
      const result = SeedConfigSchema.safeParse({
        version: "1",
        connections: [{ ...seed, readOnly: true, managed: true }],
      });
      expect(result.success).toBe(false);
      const issues = result.error?.issues ?? [];
      expect(issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.password"]);
      const warning = CREDENTIAL_WARNINGS[type]?.find((entry) => entry.kind === "no-secret");
      expect(warning).toBeDefined();
      expect(issues[0]?.message).toContain(warning?.message ?? "");
    });

    it(`loads an ${type} seed with mcp: true`, () => {
      expect(SeedConfigSchema.safeParse({ version: "1", connections: [{ ...seed, mcp: true }] }).success).toBe(true);
    });

    it(`loads an ${type} seed with allowInsecureAuth: true`, () => {
      const result = SeedConnectionSchema.safeParse({ ...seed, allowInsecureAuth: true });
      expect(result.success).toBe(true);
      expect(result.data?.allowInsecureAuth).toBe(true);
    });
  });
}

/**
 * A connection string the type's provider does not read (Spec A section 7, defect 2). Before this refusal the
 * schema accepted `connectionString` on every type, and a provider that does not read it dropped it in silence,
 * so a seed listed a connection that opened somewhere else than its file said, or not at all. Read from
 * `CONNECTION_STRING_ACCEPTED`, never a type-id branch, and refused naming the connection and the type, never
 * the value.
 */
describe("SeedConnectionSchema: a connectionString the provider does not read (Spec A section 7)", () => {
  const seed = (type: string, connectionString = "scheme://db.internal:1/app") => ({
    id: `conn-${type}`,
    name: `Conn ${type}`,
    type,
    host: "db.internal",
    connectionString,
    roles: ["admin"],
    // What a Snowflake entry needs to pass its own load checks (SF-038), so only the connection string is judged.
    ...(type === "snowflake" ? { user: "u", role: "r", privateKey: "${SNOWFLAKE_PRIVATE_KEY}" } : {}),
  });

  const refusal = (type: string) =>
    `Seed connection "conn-${type}" sets connectionString, which the ${type} provider does not read: move the value into host, port, user, password and database`;

  const accepting = SHIPPED_DATABASE_TYPES.filter((type) => CONNECTION_STRING_ACCEPTED[type]);
  const refusing = SHIPPED_DATABASE_TYPES.filter((type) => !CONNECTION_STRING_ACCEPTED[type]);
  /**
   * The refusing type the cases below read: the first one other than mssql whose seed without a connection string
   * loads, picked inside each case that reads it and throwing there when none is left, so a regression that refuses
   * such a seed fails those cases by name rather than this file's collection.
   */
  const ignoring = (): string => {
    const picked = refusing.find((type) => {
      if (type === "mssql") return false;
      const withoutString: Record<string, unknown> = seed(type);
      delete withoutString.connectionString;
      return SeedConnectionSchema.safeParse(withoutString).success;
    });
    if (picked === undefined) throw new Error("no type but mssql refuses a connectionString and loads without one");
    return picked;
  };

  it("covers both populations, so neither loop below can pass empty", () => {
    expect(accepting).toContain("postgres");
    expect(accepting).toContain("mongodb");
    expect(refusing.length).toBeGreaterThan(0);
    expect(refusing).toContain("mssql");
    expect(accepting.length + refusing.length).toBe(SHIPPED_DATABASE_TYPES.length);
  });

  it.each(accepting)("accepts a connectionString on %s, whose provider reads it", (type) => {
    const result = SeedConnectionSchema.safeParse(seed(type));
    expect(result.success).toBe(true);
    expect(result.data?.connectionString).toBe("scheme://db.internal:1/app");
  });

  it.each(refusing)("refuses a connectionString on %s, naming the connection and the type", (type) => {
    const result = SeedConnectionSchema.safeParse(seed(type));
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      ["connectionString", refusal(type)],
    ]);
  });

  // design 3.9: mssql's flag says true, but its provider builds from the fields only, so before this refusal a
  // seed like this one loaded, passed validate(), and opened localhost instead of db.example.
  it("refuses an mssql seed whose connectionString the provider would ignore, naming the connection, mssql and the fix", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "orders-mssql",
      name: "Orders",
      type: "mssql",
      connectionString: "mssql://sa:pw@db.example:1433/app",
      roles: ["admin"],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      [
        "connectionString",
        'Seed connection "orders-mssql" sets connectionString, which the mssql provider does not read: move the value into host, port, user, password and database',
      ],
    ]);
  });

  it("never quotes the connection string in the refusal", () => {
    const canary = `SEED-TYPES-CANARY-${randomUUID()}`;
    const result = SeedConnectionSchema.safeParse(seed(ignoring(), `scheme://:${canary}@db.internal:1`));
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain(canary);
  });

  it("refuses an empty string and an unresolved reference the same way, because a set field is a set field", () => {
    const type = ignoring();
    for (const value of ["", "${CONNECTION_URL}"]) {
      const result = SeedConnectionSchema.safeParse(seed(type, value));
      expect(result.error?.issues.map((issue) => issue.message)).toEqual([refusal(type)]);
    }
  });

  it("leaves a connection without connectionString alone on a type that refuses one", () => {
    // Every refusing type, not the one the other cases pick: an entry may draw issues of its own type's checks
    // without a string, so the case reads only the issues at connectionString, which must be none.
    for (const type of refusing) {
      const withoutString: Record<string, unknown> = seed(type);
      delete withoutString.connectionString;
      const result = SeedConnectionSchema.safeParse(withoutString);
      const atString = result.success
        ? []
        : result.error.issues.filter((issue) => issue.path.join(".") === "connectionString");
      expect([type, atString]).toEqual([type, []]);
    }
  });

  it("fails the whole file, naming the connection's index and field", () => {
    const type = ignoring();
    const result = SeedConfigSchema.safeParse({ version: "1", connections: [seed("postgres"), seed(type)] });
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      ["connections.1.connectionString", refusal(type)],
    ]);
  });

  it.each(["valid-config.yaml", "managed-secrets-config.yaml"])(
    "still loads %s, whose MongoDB connection carries a connectionString reference",
    (fixture) => {
      const file = path.resolve(import.meta.dir, "../../fixtures/seed-connections", fixture);
      const result = SeedConfigSchema.safeParse(parseYaml(readFileSync(file, "utf8")));
      expect(result.success).toBe(true);
    },
  );
});

/**
 * SF-038: a Snowflake seed entry is held at load to the checks `connect()` makes before any socket (account, user,
 * sign-in method, the credential that method needs, role), so a seed that can never open is refused by name in the
 * Seed sources card instead of loading and failing only when it is opened. A `${ENV}` or `${vault:...}` reference is
 * resolved after the file is validated, so a field holding one is not judged here.
 */
describe("SeedConnectionSchema: Snowflake's static checks (SF-038)", () => {
  const valid = {
    id: "sf",
    name: "Snowflake",
    type: "snowflake",
    host: "myorg-myaccount",
    user: "STUDIO_SVC",
    authMethod: "keypair",
    privateKey: "${SNOWFLAKE_PRIVATE_KEY}",
    role: "STUDIO_RO",
    roles: ["admin"],
  };
  const issues = (overrides: Record<string, unknown>) =>
    SeedConnectionSchema.safeParse({ ...valid, ...overrides }).error?.issues.map((issue) => [
      issue.path.join("."),
      issue.message,
    ]) ?? [];

  it("accepts a complete entry, with references in every field that takes one", () => {
    expect(issues({})).toEqual([]);
    expect(issues({ authMethod: "pat", privateKey: undefined, password: "${SNOWFLAKE_PAT}" })).toEqual([]);
    expect(issues({ host: "${SNOWFLAKE_ACCOUNT}", user: "${U}", role: "${R}" })).toEqual([]);
    // A referenced method may be either, so neither credential is required of it.
    expect(issues({ authMethod: "${SNOWFLAKE_METHOD}", privateKey: undefined })).toEqual([]);
    // An absent method reads as a key pair, as connect() reads it.
    expect(issues({ authMethod: undefined })).toEqual([]);
  });

  it("refuses an account connect() refuses, naming the entry and the field and never the value", () => {
    const found = issues({ host: "https://attacker.example.com/x" });
    expect(found).toEqual([
      [
        "host",
        'Seed connection "sf": host is refused: Enter an account identifier such as myorg-myaccount, or its https URL; a jdbc: or snowflake:// URL goes into Paste URL instead.',
      ],
    ]);
    expect(JSON.stringify(found)).not.toContain("attacker");
    expect(issues({ host: undefined })[0]).toEqual([
      "host",
      'Seed connection "sf": host is refused: Enter Account: an account identifier such as myorg-myaccount, or its URL.',
    ]);
  });

  it("refuses an entry without a role, a user, or the credential its method needs", () => {
    expect(issues({ role: undefined })).toEqual([
      ["role", 'Seed connection "sf": role is refused: Enter the role every statement runs as.'],
    ]);
    expect(issues({ user: " " })).toEqual([
      ["user", 'Seed connection "sf": user is refused: Enter the user\'s login name.'],
    ]);
    expect(issues({ privateKey: undefined })).toEqual([
      ["privateKey", 'Seed connection "sf": privateKey is refused: Paste the private key for key-pair sign-in.'],
    ]);
    expect(issues({ authMethod: "pat", privateKey: undefined })).toEqual([
      ["password", 'Seed connection "sf": password is refused: Enter the programmatic access token.'],
    ]);
  });

  it("refuses a sign-in method other than keypair and pat", () => {
    expect(issues({ authMethod: "password" })).toEqual([
      [
        "authMethod",
        'Seed connection "sf": authMethod is refused: Choose Key pair or Programmatic access token for Sign-in.',
      ],
    ]);
  });

  it("is refused with the file, so the Seed sources card names the entry", () => {
    const result = SeedConfigSchema.safeParse({ version: "1", connections: [{ ...valid, role: undefined }] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path.join(".")).toBe("connections.0.role");
  });
});

/**
 * Studio's own catalog with the postgres record crafted to take the agent's credential as a token alone (the token
 * form, its secret superseded by nothing) and to state `warnings` as its credential warnings: the holder of the rules a
 * seed reads from an engine of that form, on the file's own PostgreSQL stand-in.
 */
const tokenFormPostgres = (warnings: readonly CredentialWarning[] = []): ServerCatalog =>
  withEngineRecord(composeServerCatalog([], [], STUDIO_GRANT_REGISTER), "postgres", (engine) => ({
    ...engine,
    grants: Object.freeze({
      ...engine.grants,
      agentCredentialForm: "token",
      agentCredential: Object.freeze({ form: "secret", supersededBy: Object.freeze([]) }),
    }),
    connection: Object.freeze({ ...engine.connection, credentialWarnings: Object.freeze(warnings) }),
  }));

/** Runs `read` with `catalog` installed, and forgets it whatever `read` does. */
const installedWhile = <T>(catalog: ServerCatalog, read: () => T): T => {
  installServerCatalog(catalog);
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
};

/**
 * A seed's agent credential, `agentUser` and `agentPassword`: the principal its agent execution profiles and its MCP
 * calls sign in as. Which fields an engine's seed may carry is Studio's grant of its agent credential claim, and every
 * refusal names the connection and the field, never the value. A reference is unknown at load, so only what the file
 * shows is refused.
 */
describe("SeedConnectionSchema: an agent credential", () => {
  const base = (type: string, fields: Record<string, unknown> = {}) => ({
    id: "store",
    name: "Store",
    type,
    host: "db.internal",
    roles: ["admin"],
    ...completeFor(type),
    ...fields,
  });
  const issues = (type: string, fields: Record<string, unknown> = {}) =>
    (SeedConnectionSchema.safeParse(base(type, fields)).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it.each([
    ["postgres", { user: "owner", agentUser: "agent_reader", agentPassword: "${AGENT_PASSWORD}" }],
    ["kubernetes", { agentPassword: "${KUBERNETES_AGENT_TOKEN}" }],
    ["bigquery", { agentPassword: "${BIGQUERY_AGENT_KEY}" }],
  ])("keeps the agent credential on a %s seed through validation", (type, fields) => {
    const result = SeedConnectionSchema.safeParse(base(type, fields));
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.data?.agentUser).toBe((fields as { agentUser?: string }).agentUser);
    expect(result.data?.agentPassword).toBe(fields.agentPassword);
  });

  it("leaves both fields absent when the seed sets neither", () => {
    const result = SeedConnectionSchema.safeParse(base("postgres"));
    expect(result.data?.agentUser).toBeUndefined();
    expect(result.data?.agentPassword).toBeUndefined();
  });

  it.each(["firestore", "snowflake", "spark", "libredb"])(
    "refuses either field on a %s seed, which takes no agent credential",
    (type) => {
      expect(issues(type, { agentUser: "agent", agentPassword: "${AGENT_SECRET}" })).toEqual(
        ["agentUser", "agentPassword"].map((field) => [
          field,
          `Seed connection "store": ${field} is refused: a ${type} seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
        ]),
      );
    },
  );

  it.each(["agentUser", "agentPassword"])(
    "refuses an empty %s on a seed that takes no agent credential, since the field is present",
    (field) => {
      const type = "snowflake";
      expect(issues(type, { [field]: "" })).toEqual([
        [
          field,
          `Seed connection "store": ${field} is refused: a ${type} seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
        ],
      ]);
    },
  );

  it("refuses agentUser on an engine that takes the agent's secret alone", () => {
    installedWhile(tokenFormPostgres(), () => {
      expect(issues("postgres", { agentUser: "agent", agentPassword: "${AGENT_KEY}" })).toEqual([
        [
          "agentUser",
          'Seed connection "store": agentUser is refused: the postgres provider takes the agent\'s credential as agentPassword alone. Remove agentUser from this connection.',
        ],
      ]);
      expect(issues("postgres", { agentPassword: "${AGENT_KEY}" })).toEqual([]);
    });
  });

  it("refuses half a pair at the field that is set, an empty field counting as absent", () => {
    const userAlone =
      'Seed connection "store" sets agentUser without agentPassword: an agent credential on postgres is a user and a password together. Set both, or remove agentUser.';
    const passwordAlone =
      'Seed connection "store" sets agentPassword without agentUser: an agent credential on postgres is a user and a password together. Set both, or remove agentPassword.';
    expect(issues("postgres", { agentUser: "agent" })).toEqual([["agentUser", userAlone]]);
    expect(issues("postgres", { agentUser: "agent", agentPassword: "" })).toEqual([["agentUser", userAlone]]);
    expect(issues("postgres", { agentPassword: "${AGENT_PASSWORD}" })).toEqual([["agentPassword", passwordAlone]]);
    expect(issues("postgres", { agentUser: "", agentPassword: "${AGENT_PASSWORD}" })).toEqual([
      ["agentPassword", passwordAlone],
    ]);
  });

  it("refuses an agent credential beside connectionString, naming the fields the engine takes from its own row", () => {
    expect(
      issues("mongodb", { connectionString: "${MONGO_URL}", agentUser: "agent", agentPassword: "${AGENT_PASSWORD}" }),
    ).toEqual([
      [
        "connectionString",
        'Seed connection "store" sets an agent credential beside connectionString, which the provider ignores for the agent: move the value into the separate fields a mongodb seed takes (host, port, user, password, database, authSource), or remove the agent credential.',
      ],
    ]);
  });

  it("refuses an agent credential that is a published default pair, at agentPassword and without quoting it", () => {
    for (const [type, entries] of Object.entries(CREDENTIAL_WARNINGS)) {
      for (const entry of entries ?? []) {
        if (entry.kind !== "pair" || entry.password === "") continue;
        const found = issues(type, { user: "owner", agentUser: entry.user, agentPassword: entry.password });
        expect(found).toEqual([
          [
            "agentPassword",
            `Seed connection "store": the agent credential is refused: Credential warning: ${entry.message} An agent credential exists to narrow the principal, and a published default narrows nothing. Give the agent a credential of its own.`,
          ],
        ]);
      }
    }
    // The seed's own pair is the read-only refusal's to judge, never this one's; and a reference in either field is
    // unknown at load. Vacuity: some engine declares a published default pair.
    const pairs = PUBLISHED_DEFAULT_PAIRS;
    expect(pairs.length).toBeGreaterThan(0);
    for (const { type, user, password } of pairs) {
      expect(issues(type, { user, password, agentUser: "reader", agentPassword: "${P}" }), type).toEqual([]);
      expect(issues(type, { agentUser: user, agentPassword: "${AGENT_PASSWORD}" }), type).toEqual([]);
      expect(issues(type, { agentUser: "${AGENT_USER}", agentPassword: password }), type).toEqual([]);
    }
  });

  it("refuses Databend's empty root password as half a pair, before the published-default check", () => {
    expect(issues("databend", { agentUser: "root", agentPassword: "" })).toEqual([
      [
        "agentUser",
        'Seed connection "store" sets agentUser without agentPassword: an agent credential on databend is a user and a password together. Set both, or remove agentUser.',
      ],
    ]);
  });

  it("does not refuse an agent key that is a token without expiry on an engine that declares a JWT warning, a caution and not a published default", () => {
    const token = `e30.${Buffer.from(JSON.stringify({ access: "r" })).toString("base64url")}.sig`;
    const jwt: CredentialWarning = {
      kind: "jwt",
      noExp: true,
      access: ["m", "absent"],
      message: "Acme: this token declares no expiry.",
    };
    expect(installedWhile(tokenFormPostgres([jwt]), () => issues("postgres", { agentPassword: token }))).toEqual([]);
  });

  it("refuses an agent credential beside a field the provider signs in with in preference, and not without it", () => {
    const pair = { agentUser: "agent", agentPassword: "${ELASTIC_AGENT_PASSWORD}" };
    expect(issues("elasticsearch", { ...pair, apiKeyId: "${ELASTIC_API_KEY_ID}" })).toEqual([
      [
        "agentUser",
        'Seed connection "store" sets an agent credential beside apiKeyId, which the elasticsearch provider signs in with in preference to a user and password, so the agent and MCP would run under the connection\'s own credential. Remove apiKeyId or the agent credential.',
      ],
    ]);
    expect(issues("elasticsearch", { ...pair, apiKeySecret: "${ELASTIC_API_KEY_SECRET}" })[0]?.[1]).toContain(
      "beside apiKeySecret,",
    );
    expect(issues("elasticsearch", pair)).toEqual([]);
  });

  it("never quotes a value in any refusal", () => {
    const found = JSON.stringify([
      issues("libredb", { agentPassword: STAND_IN_MARKER }),
      issues("postgres", { agentPassword: STAND_IN_MARKER }),
      issues(PUBLISHED_DEFAULT_PAIRS[0].type, {
        agentUser: PUBLISHED_DEFAULT_PAIRS[0].user,
        agentPassword: PUBLISHED_DEFAULT_PAIRS[0].password,
      }),
    ]);
    expect(found).toContain("Seed connection");
    expect(found).not.toContain("not-a-real-marker");
  });
});

describe("refuseInvalidAgentCredential: a dedicated agent user", () => {
  const table = { ...agentCredential, postgres: { form: "dedicated-pair", supersededBy: [] } } as const;
  const schema = z
    .object({
      id: z.string(),
      type: z.enum(["postgres"]),
      user: z.string().optional(),
      agentUser: z.string().optional(),
      agentPassword: z.string().optional(),
      connectionString: z.string().optional(),
    })
    .superRefine(refuseInvalidAgentCredential((engine) => ({ agentCredential: table[engine] })));
  const issues = (fields: Record<string, unknown>) =>
    (schema.safeParse({ id: "store", type: "postgres", ...fields }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("refuses an agent user that folds onto the connection's own, and admits one of its own", () => {
    expect(issues({ user: "Owner", agentUser: " owner ", agentPassword: "${P}" })).toEqual([
      [
        "agentUser",
        'Seed connection "store": agentUser is refused: it names the connection\'s own user, and the postgres provider takes only an agent user of its own. Name a dedicated agent user.',
      ],
    ]);
    expect(issues({ user: "owner", agentUser: "agent", agentPassword: "${P}" })).toEqual([]);
    // A reference on either side is unknown at load; the factory compares the resolved names at open.
    expect(issues({ user: "${U}", agentUser: "owner", agentPassword: "${P}" })).toEqual([]);
    expect(issues({ user: "owner", agentUser: "${A}", agentPassword: "${P}" })).toEqual([]);
  });

  it("refuses half of a dedicated pair as it refuses half of any pair", () => {
    expect(issues({ agentUser: "agent" })[0]?.[0]).toBe("agentUser");
  });
});

describe("refuseMcpWithoutAgentCredential", () => {
  const required = { ...agentCredentialRequired, postgres: true };
  const schema = z
    .object({
      id: z.string(),
      type: z.enum(["postgres", "mysql"]),
      mcp: z.boolean().optional(),
      agentUser: z.string().optional(),
      agentPassword: z.string().optional(),
    })
    .superRefine(refuseMcpWithoutAgentCredential((engine) => ({ agentCredentialRequired: required[engine] })));
  const issues = (fields: Record<string, unknown>) =>
    (schema.safeParse({ id: "store", ...fields }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("refuses mcp: true without an agent credential on an engine the registry names, at mcp", () => {
    const refusal =
      'Seed connection "store" sets mcp: true on postgres without a read credential of its own (agentUser and agentPassword): MCP reads this engine only under that credential, whose grants are what bound what it reads. Set agentUser and agentPassword to a read credential, or remove mcp from this connection.';
    expect(issues({ type: "postgres", mcp: true })).toEqual([["mcp", refusal]]);
    expect(issues({ type: "postgres", mcp: true, agentUser: "", agentPassword: "" })).toEqual([["mcp", refusal]]);
  });

  it("admits one with an agent credential, one without mcp, and every engine the registry does not name", () => {
    expect(issues({ type: "postgres", mcp: true, agentUser: "agent", agentPassword: "${P}" })).toEqual([]);
    expect(issues({ type: "postgres", mcp: true, agentPassword: "${P}" })).toEqual([]);
    expect(issues({ type: "postgres" })).toEqual([]);
    expect(issues({ type: "mysql", mcp: true })).toEqual([]);
  });

  it("names S3 alone in the shipped registry, so the shipped seed schema admits an MCP opt-in without one elsewhere", () => {
    expect(SHIPPED_DATABASE_TYPES.filter((type) => agentCredentialRequired[type])).toEqual(["s3"]);
    expect(
      SeedConnectionSchema.safeParse({ id: "pg", name: "pg", type: "postgres", roles: ["admin"], mcp: true }).success,
    ).toBe(true);
  });
});

describe("SeedDefaultsSchema and SeedConfigSchema: an agent credential", () => {
  const conn = {
    id: "store",
    name: "Store",
    type: "postgres",
    host: "db.internal",
    roles: ["admin"],
    agentUser: "agent",
    agentPassword: "${AGENT_PASSWORD}",
  };
  const issuesOf = (config: Record<string, unknown>) =>
    (SeedConfigSchema.safeParse({ version: "1", ...config }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);
  const unmanaged = (managed: string) =>
    `An agent credential needs a managed connection, and this one has ${managed}: an unmanaged seed is copied into the browser of every user its roles admit, with its credentials, and Duplicate turns that copy into a connection of the user's own. Set managed: true on this connection, or remove the agent credential.`;

  it.each(["agentUser", "agentPassword"])("refuses %s in defaults", (field) => {
    expect(SeedDefaultsSchema.safeParse({ [field]: "x" }).error?.issues.map((issue) => issue.message)).toEqual([
      "agentUser and agentPassword are set per connection and never in defaults: add the agent credential to each seed connection whose agent and MCP calls should run under it",
    ]);
  });

  it("loads a managed seed with an agent credential", () => {
    expect(issuesOf({ connections: [conn] })).toEqual([]);
    expect(issuesOf({ defaults: { managed: true }, connections: [conn] })).toEqual([]);
  });

  it("refuses an unmanaged seed carrying either field, naming defaults.managed when it came from there", () => {
    expect(issuesOf({ connections: [{ ...conn, managed: false }] })).toEqual([
      ["connections.0.agentUser", unmanaged("managed: false")],
    ]);
    // The agent password alone, on the token form of a crafted postgres record.
    const token = { ...conn, agentUser: undefined };
    installedWhile(tokenFormPostgres(), () => {
      expect(issuesOf({ defaults: { managed: false }, connections: [token] })).toEqual([
        ["connections.0.agentPassword", unmanaged("managed: false from defaults.managed")],
      ]);
      expect(issuesOf({ defaults: { managed: false }, connections: [{ ...token, managed: true }] })).toEqual([]);
    });
  });
});

/**
 * A seed entry whose `type` is text that names no provider this Studio has (FND-1): a newer Studio's engine, or one not
 * installed here. It refuses only itself: the file loads, its other entries are connections, and it is kept apart in
 * `unavailable` with only the fields Studio reads from it, so a credential it carries is never validated, resolved or
 * listed. A `type` that is missing, empty or not text names no provider anywhere, and still fails the file.
 */
describe("SeedConfigSchema: an entry whose type names no provider (FND-1)", () => {
  const pg = { id: "pg", name: "PG", type: "postgres", host: "db", roles: ["*"] };
  const acme = {
    id: "acme",
    name: "Acme Store",
    type: "acmefoo",
    host: "acme.example",
    password: "CANARY-7f3a",
    managed: false,
    roles: ["*"],
    mcp: true,
  };
  const parse = (connections: unknown[], defaults?: unknown) =>
    SeedConfigSchema.safeParse({ version: "1", ...(defaults ? { defaults } : {}), connections });
  const issuesOf = (connections: unknown[]) => {
    const result = parse(connections);
    if (result.success) throw new Error("the premise: the file is refused");
    return result.error.issues.map((issue) => ({ path: issue.path, message: issue.message }));
  };

  it("keeps the file's other entries and carries the entry apart, with only the fields Studio reads", () => {
    const result = parse([acme, pg]);
    if (!result.success) throw new Error(result.error.message);
    expect(result.data.connections.map((conn) => conn.id)).toEqual(["pg"]);
    expect(result.data.unavailable).toEqual([
      { id: "acme", name: "Acme Store", type: "acmefoo", roles: ["*"], mcp: true },
    ]);
    expect(JSON.stringify(result.data.unavailable)).not.toContain("CANARY");
    expect(JSON.stringify(result.data.unavailable)).not.toContain("acme.example");
  });

  it("carries the envelope's optional fields when the entry sets them", () => {
    const result = parse([{ ...acme, environment: "production", group: "Shop", color: "#112233" }]);
    if (!result.success) throw new Error(result.error.message);
    expect(result.data.unavailable).toEqual([
      {
        id: "acme",
        name: "Acme Store",
        type: "acmefoo",
        roles: ["*"],
        mcp: true,
        environment: "production",
        group: "Shop",
        color: "#112233",
      },
    ]);
  });

  it("loads a file whose only entry names no provider, with no connection", () => {
    const result = parse([acme]);
    if (!result.success) throw new Error(result.error.message);
    expect(result.data.connections).toEqual([]);
    expect(result.data.unavailable.map((entry) => entry.id)).toEqual(["acme"]);
  });

  it.each(["constructor", "Postgres", " postgres"])("carries %p apart, named as written", (type) => {
    const result = parse([{ ...acme, type }, pg]);
    if (!result.success) throw new Error(result.error.message);
    expect(result.data.unavailable.map((entry) => entry.type)).toEqual([type]);
    expect(result.data.connections.map((conn) => conn.id)).toEqual(["pg"]);
  });

  it.each([
    ["an id that is not lowercase", { id: "Bad Id" }, "id"],
    ["no name", { name: undefined }, "name"],
    ["no role", { roles: [] }, "roles"],
    ["an mcp that is not a boolean", { mcp: "yes" }, "mcp"],
    ["a color that is not hex", { color: "red" }, "color"],
    ["a group over 64 characters", { group: "g".repeat(65) }, "group"],
  ])("fails the file at the field's path for %s, as a known entry does", (_label, fields, field) => {
    const issues = issuesOf([{ ...acme, ...fields }, pg]);
    expect(issues.map((issue) => issue.path)).toEqual([["connections", 0, field]]);
  });

  it("moves no later entry's path", () => {
    expect(issuesOf([acme, { ...pg, port: "x" }]).map((issue) => issue.path)).toEqual([["connections", 1, "port"]]);
  });

  it("fails the file at the repeat's path when it and a known entry share an id", () => {
    expect(issuesOf([acme, { ...pg, id: "acme" }])).toEqual([
      { path: ["connections", 1, "id"], message: 'Connection id "acme" is declared more than once' },
    ]);
  });

  it("is listed whatever its managed and agent fields say, since neither is read", () => {
    const result = parse([{ ...acme, readOnly: true, agentUser: "agent" }], { managed: false });
    expect(result.success).toBe(true);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["null", null],
    ["a number", 5],
    ["a list", ["postgres"]],
    ["an object", { id: "postgres" }],
  ])("still fails the whole file at connections.<n>.type for a type that is %s", (_label, type) => {
    const issues = issuesOf([pg, { ...acme, type }]);
    expect(issues.map((issue) => issue.path)).toEqual([["connections", 1, "type"]]);
    expect(issues[0]?.message).toStartWith("Invalid option: expected one of");
  });

  // The type of an unavailable entry is repeated as written on every surface that lists it, so only text that can be a
  // type id is kept: anything else, a misplaced connection URL say, fails the file with the enum's message, which
  // repeats no value.
  it.each([
    ["a connection URL", "postgresql://app:CANARY-7f3a@db.internal:5432/app"],
    ["text over 64 characters", "a".repeat(65)],
    ["a line break", "acme\nfoo"],
    ["a character outside ASCII", "acm\u00e9"],
    ["a quote", 'acme"foo'],
  ])("fails the whole file at connections.<n>.type, quoting nothing, for a type that is %s", (_label, type) => {
    const issues = issuesOf([pg, { ...acme, type }]);
    expect(issues.map((issue) => issue.path)).toEqual([["connections", 1, "type"]]);
    expect(issues[0]?.message).toStartWith("Invalid option: expected one of");
    expect(JSON.stringify(issues)).not.toContain(type);
  });

  it.each(["a".repeat(64), "acme.store_v2-beta 1", "ACME"])("carries %p apart, a type id's shape", (type) => {
    const result = parse([{ ...acme, type }, pg]);
    if (!result.success) throw new Error(result.error.message);
    expect(result.data.unavailable.map((entry) => entry.type)).toEqual([type]);
  });
});

/**
 * The file-wide checks (a repeated id, an unmanaged readOnly, an unmanaged agent credential) run once every entry's own
 * fields are valid. An entry refused only by its engine's rules, a readOnly its engine does not offer say, still lets
 * them run, so both are reported; a field refusal in any entry stops the parse there, and the operator learns of a
 * file-wide refusal once that field is fixed. SEED_CONNECTIONS.md, Error Handling, says so.
 */
describe("SeedConfigSchema: the file-wide checks run once every entry's own fields are valid", () => {
  const pg = { name: "PG", type: "postgres", host: "db", roles: ["*"] };
  const etcd = { id: "cluster", name: "Cluster", type: "etcd", host: "etcd.internal", roles: ["*"] };
  const pathsOf = (connections: unknown[]) => {
    const result = SeedConfigSchema.safeParse({ version: "1", connections });
    if (result.success) throw new Error("the premise: the file is refused");
    return result.error.issues.map((issue) => issue.path.join("."));
  };

  it("reports a field refusal and not a repeated id behind it", () => {
    expect(
      pathsOf([
        { ...pg, id: "Bad Id" },
        { ...pg, id: "a" },
        { ...pg, id: "a" },
      ]),
    ).toEqual(["connections.0.id"]);
    expect(
      pathsOf([
        { ...pg, id: "b" },
        { ...pg, id: "a" },
        { ...pg, id: "a" },
      ]),
    ).toEqual(["connections.2.id"]);
  });

  it("reports a field refusal and not an unmanaged readOnly behind it", () => {
    const unmanagedReadOnly = { ...etcd, readOnly: true, managed: false };
    expect(pathsOf([{ ...pg, id: "a", name: "" }, unmanagedReadOnly])).toEqual(["connections.0.name"]);
    expect(pathsOf([{ ...pg, id: "a" }, unmanagedReadOnly])).toEqual(["connections.1.readOnly"]);
  });

  it("reports a field refusal and not an unmanaged agent credential behind it", () => {
    const unmanagedAgent = { ...pg, id: "b", managed: false, agentUser: "agent", agentPassword: "${P}" };
    expect(pathsOf([{ ...pg, id: "a", color: "red" }, unmanagedAgent])).toEqual(["connections.0.color"]);
    expect(pathsOf([{ ...pg, id: "a" }, unmanagedAgent])).toEqual(["connections.1.agentUser"]);
  });
});

/**
 * The seed schema's five refusals that read a grant read it from the engine record the connection's type names
 * (`servedEngineRecord` in src/lib/db/server-catalog.ts), so a package engine's grant reaches them through its register
 * row. Each catalog here is Studio's own composed in memory with one engine's grants changed, installed by the case that
 * reads it and forgotten in `finally`, so no case leaves a catalog behind for the next.
 */
describe("SeedConnectionSchema: the grants it reads", () => {
  /** Studio's own catalog with the grants of each engine `changes` names replaced by its record's grants and the change. */
  const craftedCatalog = (changes: Readonly<Record<string, Partial<EngineGrants>>>): ServerCatalog => {
    let catalog = composeServerCatalog([], [], STUDIO_GRANT_REGISTER);
    for (const [id, change] of Object.entries(changes)) {
      catalog = withEngineRecord(catalog, id, (engine) => ({
        ...engine,
        grants: Object.freeze({ ...engine.grants, ...change }),
      }));
    }
    return catalog;
  };
  /** The issues of `seed` as path and message, with `catalog` installed. */
  const issuesUnder = (catalog: ServerCatalog, seed: Record<string, unknown>) => {
    installServerCatalog(catalog);
    try {
      return (SeedConnectionSchema.safeParse(seed).error?.issues ?? []).map((issue) => [
        issue.path.join("."),
        issue.message,
      ]);
    } finally {
      forgetServerCatalog();
    }
  };
  const agentPassword = `\${AGENT_${randomUUID().replaceAll("-", "_").toUpperCase()}}`;
  const pg = { id: "store", name: "Store", type: "postgres", host: "db.internal", roles: ["*"] };
  const mysql = { ...pg, type: "mysql" };
  const pair = { agentUser: "agent", agentPassword };

  it("the seed schema reads each refusal's grant from the engine record its type names, not Studio's table", () => {
    // Studio's grants, read with nothing installed: what each crafted grant below differs from.
    expect(SeedConnectionSchema.safeParse({ ...pg, mcp: true }).success).toBe(true);
    expect(SeedConnectionSchema.safeParse({ ...pg, password: "${PG_SECRET}", readOnly: true }).success).toBe(false);
    expect(SeedConnectionSchema.safeParse({ ...pg, ...pair }).success).toBe(true);
    expect(SeedConnectionSchema.safeParse({ ...mysql, password: "${MYSQL_SECRET}", ...pair }).success).toBe(true);

    expect(issuesUnder(craftedCatalog({ postgres: { exposable: false } }), { ...pg, mcp: true })).toEqual([
      [
        "mcp",
        "mcp is not offered for postgres: the product does not expose this engine to MCP clients. Remove mcp from this connection.",
      ],
    ]);
    expect(
      issuesUnder(craftedCatalog({ postgres: { writeReach: "none" } }), {
        ...pg,
        password: "${PG_SECRET}",
        readOnly: true,
      }),
    ).toEqual([]);
    expect(issuesUnder(craftedCatalog({ postgres: { agentCredential: null } }), { ...pg, ...pair })).toEqual(
      ["agentUser", "agentPassword"].map((field) => [
        field,
        `Seed connection "store": ${field} is refused: a postgres seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
      ]),
    );
    const superseded = craftedCatalog({
      mysql: { agentCredential: Object.freeze({ form: "pair", supersededBy: Object.freeze(["password"] as const) }) },
    });
    expect(issuesUnder(superseded, { ...mysql, password: "${MYSQL_SECRET}", ...pair })).toEqual([
      [
        "agentUser",
        'Seed connection "store" sets an agent credential beside password, which the mysql provider signs in with in preference to a user and password, so the agent and MCP would run under the connection\'s own credential. Remove password or the agent credential.',
      ],
    ]);
    expect(issuesUnder(craftedCatalog({ postgres: { agentCredentialRequired: true } }), { ...pg, mcp: true })).toEqual([
      [
        "mcp",
        'Seed connection "store" sets mcp: true on postgres without a read credential of its own (agentUser and agentPassword): MCP reads this engine only under that credential, whose grants are what bound what it reads. Set agentUser and agentPassword to a read credential, or remove mcp from this connection.',
      ],
    ]);
    expect(issuesUnder(craftedCatalog({ postgres: { readRootsRequired: true } }), { ...pg, mcp: true })).toEqual([
      [
        "mcp",
        'Seed connection "store" sets mcp: true on postgres without agentReadRoots: MCP reads this engine only beneath read roots its seed declares. Add agentReadRoots, or remove mcp from this connection.',
      ],
    ]);
    expect(serverCatalogInstalled()).toBe(false);
  });

  it("a seed of a package engine is refused at its type whatever its register row grants", () => {
    const pkg = admittedFor("acme-seed", admittedManifest("acmeseed", withLoosestClaims));
    const row = packageRow(pkg, "acmeseed", {
      exposable: true,
      agentCredentialRequired: false,
      readRootsRequired: false,
      writeReach: "none",
    });
    const catalog = composeServerCatalog([pkg], [], parseGrantRegister([row], LEGACY_ENGINE_IDS));
    installServerCatalog(catalog);
    try {
      // Vacuity: the engine is served, and its row grants the opt-ins the seed asks for.
      expect(servedEngineRecord("acmeseed").grants.exposable).toBe(true);
      const parsed = SeedConnectionSchema.safeParse({ ...pg, type: "acmeseed", mcp: true, readOnly: true });
      expect(parsed.error?.issues.map((issue) => [issue.path.join("."), issue.code])).toEqual([
        ["type", "invalid_value"],
      ]);
    } finally {
      forgetServerCatalog();
    }
    expect(serverCatalogInstalled()).toBe(false);
  });
});

/**
 * A seed entry whose type is an engine an admitted provider package serves is parsed by that engine's record: its
 * declared connection fields and seed-only names, its field rules (M-33) and seed check (M-43) as the dialog's are,
 * save a required user or password its complete agent credential meets, its credential warnings (M-30) and its grants,
 * so a package's engine is configured in a seed file as a bundled one is. Each case installs a catalog composed in memory (tests/helpers/package-catalog.ts) and forgets it after.
 */
describe("SeedConfigSchema: a seed of a provider package's engine", () => {
  afterEach(() => {
    forgetServerCatalog();
  });

  /** Installs a catalog serving engine `id` of the minimal manifest changed by `edit`, its register row granting `grants`. */
  const install = (
    id: string,
    edit: (engine: EditableEngine) => void = () => undefined,
    grants: Partial<RegisterGrants> | null = null,
  ): void => {
    const pkg = admittedFor(`acme-${id}`, admittedManifest(id, edit));
    const register =
      grants === null ? STUDIO_GRANT_REGISTER : parseGrantRegister([packageRow(pkg, id, grants)], LEGACY_ENGINE_IDS);
    installServerCatalog(composeServerCatalog([pkg], [], register));
  };
  /** The file holding `connections` parsed, its issues as path and message. */
  const parsed = (connections: readonly Record<string, unknown>[]) =>
    SeedConfigSchema.safeParse({ version: "1", connections });
  const issues = (connections: readonly Record<string, unknown>[]) =>
    (parsed(connections).error?.issues ?? []).map((issue) => [issue.path.join("."), issue.message]);

  it("a seed of an admitted package's engine is parsed by its declared fields and rules", () => {
    install("acmeseedfields");
    const password = randomUUID();
    const entry = {
      id: "acme",
      name: "Acme",
      type: "acmeseedfields",
      host: "acme.internal",
      port: 7000,
      user: "reader",
      password,
      roles: ["admin"],
    };
    const result = parsed([entry]);
    expect(result.success).toBe(true);
    expect(result.data?.connections).toEqual([entry]);
    expect(result.data?.unavailable).toEqual([]);

    // A field its declaration does not name is refused by name, one issue per key, never by value.
    const apiKeyId = randomUUID();
    const undeclared = issues([{ ...entry, apiKeyId, zzz: "zzz-value" }]);
    expect(undeclared).toEqual(
      ["apiKeyId", "zzz"].map((key) => [
        `connections.0.${key}`,
        `Seed connection "acme": ${key} is refused: the acmeseedfields engine's provider package declares no such connection field, so its provider would never read it. Remove ${key} from this connection.`,
      ]),
    );
    expect(JSON.stringify(undeclared)).not.toContain(apiKeyId);
    expect(JSON.stringify(undeclared)).not.toContain("zzz-value");

    // A seed-only name the declaration states is taken, though it is not one of the dialog's fields.
    forgetServerCatalog();
    install("acmeseedonly", withOperatorOnlyFields(["acmeZone"]));
    const zoned = { ...entry, type: "acmeseedonly", acmeZone: "zone-a" };
    expect(parsed([zoned]).data?.connections).toEqual([zoned]);

    // A type no package serves is listed unavailable, as before.
    expect(parsed([{ ...entry, type: "acmenone" }]).data?.unavailable).toEqual([
      { id: "acme", name: "Acme", type: "acmenone", roles: ["admin"] },
    ]);

    // Field rules, the dialog's, in declared order, the first refusal only, at the field.
    forgetServerCatalog();
    install("acmeseedrules", withFieldRules);
    const ruled = { id: "acme", name: "Acme", type: "acmeseedrules", user: "acmeuser", roles: ["admin"] };
    expect(issues([ruled])).toEqual([
      ["connections.0.host", 'Seed connection "acme": host is refused: Enter the host.'],
    ]);
    expect(issues([{ ...ruled, host: "acme.internal", user: "ab" }])).toEqual([
      ["connections.0.user", 'Seed connection "acme": user is refused: User is 3 to 16 characters.'],
    ]);
    // A reference is the name of a value, which the file does not hold: set for required, never matched by format.
    expect(issues([{ ...ruled, host: "${ACME_HOST}" }])).toEqual([]);
    expect(issues([{ ...ruled, host: "Not A Host!" }])).toEqual([
      ["connections.0.host", 'Seed connection "acme": host is refused: Host is letters, digits, dots and hyphens.'],
    ]);
  });

  it("a package engine's seed takes read roots where its grant states the claim, hands them to its seed check and lists them, and is refused them in Studio's sentence where its row states false", () => {
    const entry = {
      id: "acme",
      name: "Acme",
      type: "acmeroots",
      host: "acme.internal",
      port: 7000,
      agentReadRoots: ["acme-root-a", "acme-root-b"],
      roles: ["admin"],
    };
    // Its row states the claim, or no row exists, which grants it: the entry loads, and its listed copy carries the
    // roots.
    for (const grants of [{ readRootsRequired: true }, null]) {
      install("acmeroots", undefined, grants);
      expect(servedEngineRecord("acmeroots").grants.readRootsRequired).toBe(true);
      const loaded = parsed([entry]);
      expect({ grants, issues: loaded.error?.issues }).toEqual({ grants, issues: undefined });
      expect(loaded.data?.connections).toEqual([entry]);
      const [listed] = filterByRoles(loaded.data?.connections ?? [], ["admin"]);
      expect(listed?.agentReadRoots).toEqual(["acme-root-a", "acme-root-b"]);
      forgetServerCatalog();
    }
    // Its row states false: refused at the roots in the sentence a bundled engine's seed is refused in.
    install("acmeroots", undefined, { readRootsRequired: false });
    expect(issues([entry])).toEqual([
      [
        "connections.0.agentReadRoots",
        'Seed connection "acme": agentReadRoots is refused: agent mode and MCP read a acmeroots connection beneath no read roots, so the roots would bound nothing. Remove agentReadRoots from this connection.',
      ],
    ]);
    // The engine's seed check runs on the refused entry too, and is handed no roots: only those its grant reads.
    forgetServerCatalog();
    const counted = counting(admitting as ProviderFunction);
    installSeedCheck(counted.reader as ProviderFunction, { ownWords: "scrubbed", readRootsRequired: false });
    expect(issues([{ ...seedEntry, agentReadRoots: ["acme-root"] }]).map(([path]) => path)).toEqual([
      "connections.0.agentReadRoots",
    ]);
    expect(counted.calls.map(({ args }) => args[0])).toEqual([
      { fields: { host: "acme.internal" }, unjudged: [], nonBlankSecrets: [] },
    ]);
  });

  it("a package engine's read roots that are not a well-formed list are refused at load by the field's name, and its seed check is handed only roots that passed", () => {
    const marker = randomUUID();
    const entry = { id: "acme", name: "Acme", type: "acmeroots", host: "acme.internal", port: 7000, roles: ["admin"] };
    const malformed: readonly unknown[] = [
      null,
      marker,
      1,
      { root: marker },
      [],
      [marker, 1],
      [marker, ""],
      [marker, " \t"],
      Array.from({ length: READ_ROOTS_MAX + 1 }, (_, index) => `${marker}${index}`),
      [marker.padEnd(READ_ROOT_MAX_CHARACTERS + 1, "x")],
    ];
    install("acmeroots", undefined, { readRootsRequired: true });
    for (const agentReadRoots of malformed) {
      const refused = issues([{ ...entry, agentReadRoots }]);
      expect(refused).toEqual([
        ["connections.0.agentReadRoots", `Seed connection "acme": ${readRootsShapeRefusal(agentReadRoots)}`],
      ]);
      expect(JSON.stringify(refused)).not.toContain(marker);
    }
    expect(issues([{ ...entry, agentReadRoots: [marker] }])).toEqual([]);

    // The engine's seed check, under the grant's restrictive value, is handed the roots only where they passed.
    forgetServerCatalog();
    const counted = counting(admitting as ProviderFunction);
    installSeedCheck(counted.reader as ProviderFunction);
    expect(issues([{ ...seedEntry, agentReadRoots: [marker, ""] }]).map(([path]) => path)).toEqual([
      "connections.0.agentReadRoots",
    ]);
    expect(issues([{ ...seedEntry, agentReadRoots: [marker] }])).toEqual([]);
    expect(counted.calls.map(({ args }) => args[0])).toEqual([
      { fields: { host: "acme.internal" }, unjudged: [], nonBlankSecrets: [] },
      { fields: { host: "acme.internal", agentReadRoots: [marker] }, unjudged: [], nonBlankSecrets: [] },
    ]);
  });

  it("a reference is left to resolution only in a field the resolver resolves, and every value is judged whole in literal mode", () => {
    install("acmeseedliteral", (engine) => {
      withFieldRules(engine);
      engine.connection.fields = [...(engine.connection.fields as string[]), "serviceName"];
      (engine.connection.dialog as Record<string, unknown>).placement = [{ field: "serviceName", where: "advanced" }];
      (engine.connection.fieldRules as unknown[]).push({
        field: "serviceName",
        required: null,
        format: { pattern: { source: "^[a-z]+$", flags: "" }, sentence: "Service name is lowercase letters." },
        charRange: null,
        check: null,
      });
    });
    const entry = {
      id: "acme",
      name: "Acme",
      type: "acmeseedliteral",
      host: "acme.internal",
      user: "acmeuser",
      roles: ["admin"],
    };
    const serviceNameRefusal = [
      "connections.0.serviceName",
      'Seed connection "acme": serviceName is refused: Service name is lowercase letters.',
    ];
    // serviceName is not a field the resolver resolves (RESOLVABLE_FIELDS in src/lib/seed/credential-resolver.ts), so
    // reference text there is the literal value the package receives, judged whole as any other literal.
    expect(issues([{ ...entry, serviceName: "${ACME_SERVICE}" }])).toEqual([serviceNameRefusal]);
    expect(issues([{ ...entry, serviceName: "${vault:secret/acme#service}" }])).toEqual([serviceNameRefusal]);
    expect(issues([{ ...entry, serviceName: "acme" }])).toEqual([]);
    expect(issues([{ ...entry, host: "${ACME_HOST}" }])).toEqual([]);

    // A file read in literal mode (SEED_LITERAL_VALUES) resolves no reference, so every value is judged as written.
    const literal = (connections: readonly Record<string, unknown>[]) =>
      (LiteralSeedConfigSchema.safeParse({ version: "1", connections }).error?.issues ?? []).map((issue) => [
        issue.path.join("."),
        issue.message,
      ]);
    expect(literal([{ ...entry, host: "${ACME_HOST}" }])).toEqual([
      ["connections.0.host", 'Seed connection "acme": host is refused: Host is letters, digits, dots and hyphens.'],
    ]);
    expect(literal([{ ...entry, serviceName: "${ACME_SERVICE}" }])).toEqual([serviceNameRefusal]);
    expect(literal([entry])).toEqual([]);
  });

  it("a field rule's check of a package refuses at load, since Studio binds no function for a field rule", () => {
    install("acmeseedcheck", withFieldRules);
    const entry = {
      id: "acme",
      name: "Acme",
      type: "acmeseedcheck",
      host: "acme.internal",
      user: "acmeuser",
      roles: ["admin"],
    };
    for (const password of [randomUUID(), "${ACME_SEED_PASSWORD}"]) {
      const refused = issues([{ ...entry, password }]);
      expect(refused).toEqual([
        [
          "connections.0.password",
          'Seed connection "acme": password is refused: This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.',
        ],
      ]);
      expect(JSON.stringify(refused)).not.toContain(password);
    }
  });

  it("a package seed whose own login is blank loads where its agent credential is complete, and is refused by the field's sentence where it is not", () => {
    /** An engine edit requiring the user and the password, and declaring the agent credential `form` takes. */
    const requiringLogin =
      (form: ReturnType<typeof plantedAgentCredential> | null) =>
      (engine: EditableEngine): void => {
        engine.connection.fieldRules = ["user", "password"].map((field) => ({
          field,
          required: `Enter the ${field}. Nothing was sent.`,
          format: null,
          charRange: null,
          check: null,
        }));
        form?.edit(engine);
      };
    const pair = plantedAgentCredential("pair");
    install("acmeseedlogin", requiringLogin(pair), pair.row);
    const agentUser = `agent-${randomUUID().slice(0, 8)}`;
    const agentPassword = randomUUID();
    const entry = { id: "acme", name: "Acme", type: "acmeseedlogin", host: "acme.internal", roles: ["admin"] };
    const userRefused = ["connections.0.user", 'Seed connection "acme": user is refused: Enter the user.'];
    const passwordRefused = [
      "connections.0.password",
      'Seed connection "acme": password is refused: Enter the password.',
    ];

    // No own login, a complete agent pair: the read-only sessions open as the agent, so the entry loads as written.
    const agentOnly = { ...entry, agentUser, agentPassword };
    const loaded = parsed([agentOnly]);
    expect(loaded.error?.issues).toBeUndefined();
    expect(loaded.data?.connections).toEqual([agentOnly]);
    // An own user, no own password or an empty one, beside the pair: the shape the open path pins, loaded too.
    expect(issues([{ ...agentOnly, user: "owner" }])).toEqual([]);
    expect(issues([{ ...agentOnly, user: "owner", password: "" }])).toEqual([]);
    // An own password beside no own user: the open check would open the editor's session with the blank user, so the
    // pair stands in for nothing and the user is refused by its sentence, as before.
    expect(issues([{ ...agentOnly, password: randomUUID() }])).toEqual([userRefused]);
    // A reference in the agent's password stands in as the value it names, in literal mode as the text written.
    const referenced = { ...agentOnly, agentPassword: "${ACME_AGENT_SECRET}" };
    expect(issues([referenced])).toEqual([]);
    expect(
      (LiteralSeedConfigSchema.safeParse({ version: "1", connections: [referenced] }).error?.issues ?? []).map(
        (issue) => [issue.path.join("."), issue.message],
      ),
    ).toEqual([]);

    // No agent credential: refused at the first required field, by its sentence, as before.
    expect(issues([entry])).toEqual([userRefused]);
    expect(issues([{ ...entry, user: "owner" }])).toEqual([passwordRefused]);
    // Half a pair stands in for nothing, and the agent credential's own refusal names the missing half beside it.
    expect(issues([{ ...entry, agentUser }])).toEqual([
      userRefused,
      [
        "connections.0.agentUser",
        'Seed connection "acme" sets agentUser without agentPassword: an agent credential on acmeseedlogin is a user and a password together. Set both, or remove agentUser.',
      ],
    ]);

    // An engine whose grant takes no agent credential: nothing stands in, beside the refusal of the credential itself.
    forgetServerCatalog();
    install("acmeseednoagent", requiringLogin(null));
    expect(issues([{ ...agentOnly, type: "acmeseednoagent" }])).toEqual([
      userRefused,
      ...["agentUser", "agentPassword"].map((field) => [
        `connections.0.${field}`,
        `Seed connection "acme": ${field} is refused: a acmeseednoagent seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
      ]),
    ]);

    // A secret alone: the agent's secret meets the password and never the user, so the user's own refusal answers; an
    // own user beside the secret leaves the password met and is refused by the agent credential's own sentence.
    forgetServerCatalog();
    const token = plantedAgentCredential("token");
    install("acmeseedtoken", requiringLogin(token), token.row);
    const tokened = { ...entry, type: "acmeseedtoken", agentPassword };
    expect(issues([tokened])).toEqual([userRefused]);
    expect(issues([{ ...tokened, user: "owner" }])).toEqual([
      [
        "connections.0.agentPassword",
        "Seed connection \"acme\" sets an agent credential beside user: the acmeseedtoken provider keeps the connection's user beside the agent's secret and signs in with both, which has no read-only form, so every agent profile would be refused. Remove user from this connection, or remove the agent credential.",
      ],
    ]);
  });

  /**
   * Installs a catalog serving the planted engine `acmeseedcheck` (tests/helpers/planted-seed-checks.ts), whose seed
   * check is `check`, beside `others`: its manifest declares the minimal manifest's fields and an agent credential
   * pair, and its register row grants that pair, read roots (the restrictive row's value) and `grants`, or no row
   * exists where `grants` is null.
   */
  const installSeedCheck = (
    check: ProviderFunction,
    grants: Partial<RegisterGrants> | null = { ownWords: "scrubbed" },
    others: readonly ReturnType<typeof admittedFor>[] = [],
  ): void => {
    const pair = plantedAgentCredential("pair");
    const manifest = admittedManifest("acmeseedcheck", (engine) => {
      namingSeedCheck(engine);
      pair.edit(engine);
    });
    const pkg = admittedFor("acme-seedcheck", manifest, {
      functions: { acmeseedcheck: { [PLANTED_SEED_CHECK]: check } },
    });
    const register =
      grants === null
        ? STUDIO_GRANT_REGISTER
        : parseGrantRegister([packageRow(pkg, "acmeseedcheck", { ...pair.row, ...grants })], LEGACY_ENGINE_IDS);
    installServerCatalog(composeServerCatalog([pkg, ...others], [], register));
  };
  const seedEntry = { id: "acme", name: "Acme", type: "acmeseedcheck", host: "acme.internal", roles: ["admin"] };
  const literalIssues = (connections: readonly Record<string, unknown>[]) =>
    (LiteralSeedConfigSchema.safeParse({ version: "1", connections }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);
  const failedSentence =
    "Seed connection \"acme\" is refused: the acmeseedcheck engine's provider package's seed check failed, so this LibreDB Studio cannot check the connection before it opens and does not load it.";

  it("a package's seed check runs at load and its refusals name a declared field", () => {
    // A check that admits: the entry loads with the other entries of the file.
    installSeedCheck(admitting as ProviderFunction);
    const second = { ...seedEntry, id: "acme2", name: "Acme 2" };
    const loaded = parsed([seedEntry, second]);
    expect(loaded.success).toBe(true);
    expect(loaded.data?.connections).toEqual([seedEntry, second]);

    // Each refusal is one issue at its field, in the check's order, a field the entry does not write among them.
    forgetServerCatalog();
    installSeedCheck(
      refusing(
        { field: "host", sentence: "Enter the host as a name the Acme engine resolves." },
        { field: "database", sentence: "Name the database." },
      ) as ProviderFunction,
    );
    const refused = [
      [
        "connections.0.host",
        'Seed connection "acme": host is refused: Enter the host as a name the Acme engine resolves.',
      ],
      ["connections.0.database", 'Seed connection "acme": database is refused: Name the database.'],
    ];
    expect(issues([seedEntry])).toEqual(refused);
    expect(literalIssues([seedEntry])).toEqual(refused);

    // A sentence ending in "Nothing was sent." loses the ending, as every load refusal does.
    forgetServerCatalog();
    installSeedCheck(refusing({ field: "host", sentence: "Enter the host. Nothing was sent." }) as ProviderFunction);
    expect(issues([seedEntry])).toEqual([
      ["connections.0.host", 'Seed connection "acme": host is refused: Enter the host.'],
    ]);

    // The check is handed a deep-frozen copy of the members it may read, a reference by name alone, and each secret
    // only by whether it is set; in literal mode a reference is a value as written.
    forgetServerCatalog();
    const counted = counting(admitting as ProviderFunction);
    installSeedCheck(counted.reader as ProviderFunction);
    const password = randomUUID();
    const agentPassword = randomUUID();
    const written = {
      ...seedEntry,
      user: "${ACME_USER}",
      password,
      mcp: true,
      agentUser: "agent",
      agentPassword,
      agentReadRoots: ["acme-root"],
    };
    const resolved = parsed([written]);
    expect(resolved.success).toBe(true);
    expect(counted.calls).toHaveLength(1);
    const handed = counted.calls[0]?.args[0] as SeedCheckEntry & { readonly fields: Record<string, unknown> };
    expect(counted.calls[0]?.self).toBeUndefined();
    expect(handed).toEqual({
      fields: { host: "acme.internal", agentReadRoots: ["acme-root"], mcp: true, agentUser: "agent" },
      unjudged: ["user"],
      nonBlankSecrets: ["password", "agentPassword"],
    });
    expect([handed, handed.fields, handed.fields.agentReadRoots, handed.unjudged].map(Object.isFrozen)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    const kept = resolved.data?.connections[0] as Record<string, unknown>;
    expect(handed.fields.agentReadRoots).not.toBe(kept.agentReadRoots);
    expect(JSON.stringify(counted.calls)).not.toContain(password);
    expect(JSON.stringify(counted.calls)).not.toContain(agentPassword);

    counted.calls.length = 0;
    const reference = { ...written, password: "${ACME_PASSWORD}", agentPassword: " " };
    expect(literalIssues([reference])).toEqual([]);
    expect(counted.calls[0]?.args[0]).toEqual({
      fields: {
        host: "acme.internal",
        user: "${ACME_USER}",
        agentReadRoots: ["acme-root"],
        mcp: true,
        agentUser: "agent",
      },
      unjudged: [],
      nonBlankSecrets: ["password"],
    });
    counted.calls.length = 0;
    expect(issues([reference])).toEqual([]);
    expect(counted.calls[0]?.args[0]).toEqual({
      fields: { host: "acme.internal", agentReadRoots: ["acme-root"], mcp: true, agentUser: "agent" },
      unjudged: ["user", "password"],
      nonBlankSecrets: ["password"],
    });

    // A check that writes into what it was handed throws there, and the entry is refused as failed.
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const part of ["record", "fields", "list"] as const) {
        forgetServerCatalog();
        installSeedCheck(writingInto(part, "agentReadRoots") as ProviderFunction);
        expect({ part, issues: issues([written]) }).toEqual({ part, issues: [["connections.0.type", failedSentence]] });
      }
    } finally {
      logged.mockRestore();
    }
  });

  it("a seed check runs only for an entry of its engine", () => {
    const counted = counting(admitting as ProviderFunction);
    const plain = admittedFor("acme-seedplain", admittedManifest("acmeseedplain"));
    installSeedCheck(counted.reader as ProviderFunction, { ownWords: "scrubbed" }, [plain]);
    const result = parsed([
      { id: "pg", name: "PG", type: "postgres", host: "db", roles: ["*"] },
      { ...seedEntry, id: "plain", type: "acmeseedplain" },
      seedEntry,
    ]);
    expect(result.success).toBe(true);
    expect(counted.calls).toHaveLength(1);
    expect((counted.calls[0]?.args[0] as { readonly fields: unknown } | undefined)?.fields).toEqual({
      host: "acme.internal",
    });
  });

  it("a seed check that throws or answers outside its form refuses the entry, naming the engine and never the value", async () => {
    const marker = `marker-${randomUUID()}`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const refusal = (field: string, sentence = `${marker} is refused.`) => ({ field, sentence });
    try {
      const cases: [string, ProviderFunction, string][] = [
        ["an Error", throwing(new Error(marker)) as ProviderFunction, "threw"],
        ["a text thrown", throwing(marker) as ProviderFunction, "threw"],
        ["a promise", (() => Promise.reject(new Error(marker))) as ProviderFunction, "thenable"],
        [
          "a field the engine does not declare",
          refusing(refusal("acmeUndeclared")) as ProviderFunction,
          "undeclared-field",
        ],
        ["65 refusals", (() => Array.from({ length: 65 }, () => refusal("host"))) as ProviderFunction, "over-bound"],
        [
          "a sentence past the bound",
          refusing(refusal("host", `${marker}${"x".repeat(2_000)}`)) as ProviderFunction,
          "over-bound",
        ],
        [
          "a sentence on two lines",
          refusing(refusal("host", `${marker}\nhere.`)) as ProviderFunction,
          "control-character",
        ],
      ];
      for (const [name, check, kind] of cases) {
        forgetServerCatalog();
        logged.mockClear();
        installSeedCheck(check);
        const refused = issues([{ ...seedEntry, password: marker }]);
        expect({ name, refused }).toEqual({ name, refused: [["connections.0.type", failedSentence]] });
        expect({ name, named: logged.mock.calls.map((call) => call[1]) }).toEqual({
          name,
          named: [{ engine: "acmeseedcheck", slot: "/connection/connectionString/seedCheck", kind }],
        });
        expect(JSON.stringify([refused, logged.mock.calls])).not.toContain(marker);
      }
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      logged.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("a seed check's sentence reaches the load's refusal only under the grant of its package's own words, and never with a credential of the entry", () => {
    // With no register row the package's own words are not granted: Studio's sentence names the field alone.
    installSeedCheck(refusing({ field: "host", sentence: "Enter the host." }) as ProviderFunction, null);
    expect(servedEngineRecord("acmeseedcheck").grants.ownWords).toBe("code-only");
    const codeOnly = issues([seedEntry]);
    expect(codeOnly).toEqual([
      [
        "connections.0.host",
        "Seed connection \"acme\": host is refused by the acmeseedcheck engine's provider package's seed check.",
      ],
    ]);
    expect(JSON.stringify(codeOnly)).not.toContain("Enter the host");

    // Under the grant, a sentence holding a credential of the entry is withheld whole, in either file mode.
    for (const field of ["password", "agentPassword"] as const) {
      const secret = randomUUID();
      forgetServerCatalog();
      installSeedCheck(refusing({ field, sentence: `The value ${secret} is refused.` }) as ProviderFunction);
      const pair = { password: randomUUID(), agentUser: "agent", agentPassword: randomUUID() };
      const entry = { ...seedEntry, user: "reader", ...pair, [field]: secret };
      for (const read of [issues, literalIssues]) {
        const withheld = read([entry]);
        expect({ field, withheld }).toEqual({
          field,
          withheld: [
            [`connections.0.${field}`, `Seed connection "acme": ${field} is refused: ${PROVIDER_TEXT_WITHHELD}`],
          ],
        });
        expect(JSON.stringify(withheld)).not.toContain(secret);
      }
    }
  });

  it("a read-only seed of a package's engine is refused for a credential its declaration warns about", () => {
    const published = randomUUID();
    const message = "This user and password are the Acme engine's published default.";
    install(
      "acmeseedwarn",
      (engine) => {
        withLoosestClaims(engine);
        engine.connection.credentialWarnings = [{ kind: "pair", user: "acmeroot", password: published, message }];
      },
      { exposable: true, agentCredentialRequired: false, readRootsRequired: false, writeReach: "none" },
    );
    const entry = {
      id: "acme",
      name: "Acme",
      type: "acmeseedwarn",
      host: "acme.internal",
      user: "acmeroot",
      roles: ["admin"],
      readOnly: true,
      managed: true,
    };
    const refused = issues([{ ...entry, password: published }]);
    expect(refused).toEqual([
      [
        "connections.0.password",
        `Seed connection "acme": Credential warning: ${message} readOnly: true is refused with this credential, because the mode would promise a boundary the server does not keep. Give this connection a credential of its own, or remove readOnly.`,
      ],
    ]);
    expect(JSON.stringify(refused)).not.toContain(published);
    expect(issues([{ ...entry, password: randomUUID() }])).toEqual([]);
  });

  it("a package seed's readOnly and agent credential are decided at load by its record's grants, its MCP opt-in kept for MCP to decide", () => {
    const entry = { id: "acme", name: "Acme", type: "acmeseedgrants", host: "acme.internal", roles: ["admin"] };
    install("acmeseedgrants", withLoosestClaims);
    // No register row: MCP lists the connection with the exposure refusal (src/lib/mcp/availability.ts), so the opt-in
    // loads as written.
    expect(parsed([{ ...entry, mcp: true }]).data?.connections).toEqual([{ ...entry, mcp: true }]);
    expect(issues([{ ...entry, readOnly: true }])).toEqual([
      [
        "connections.0.readOnly",
        "readOnly is not offered for acmeseedgrants: its provider does not enforce a read-only mode, so the connection would be listed as read-only and still write. Remove readOnly from this connection, or connect with a database role that cannot write.",
      ],
    ]);
    expect(issues([{ ...entry, agentUser: "agent" }])).toEqual([
      [
        "connections.0.agentUser",
        'Seed connection "acme": agentUser is refused: a acmeseedgrants seed takes no agent credential, so the agent and MCP could not run under one. Remove agentUser from this connection.',
      ],
    ]);

    forgetServerCatalog();
    install("acmeseedgrants", withLoosestClaims, {
      exposable: true,
      agentCredentialRequired: false,
      readRootsRequired: false,
      writeReach: "none",
    });
    expect(issues([{ ...entry, mcp: true }])).toEqual([]);
    expect(issues([{ ...entry, readOnly: true }])).toEqual([]);
    // The file-level managed rule holds a package's entry as it holds a bundled one's.
    expect(issues([{ ...entry, readOnly: true, managed: false }])).toEqual([
      [
        "connections.0.readOnly",
        "readOnly: true needs a managed connection, and this one has managed: false: an unmanaged seed is copied into the browser of every user its roles admit, with its password and TLS client key, and Duplicate turns that copy into a connection of the user's own whose readOnly can be cleared. Set managed: true on this connection, or remove readOnly.",
      ],
    ]);
  });

  it("a package engine that accepts a connection string loads a seed that sets it, and the admission reads the file from it", () => {
    // The file is under the scratch's real directory, absolute on every platform, so the admission resolves it as it is.
    const scratch = takeReservedScratch("libredb-seed-package-string-");
    try {
      install("acmeseedstring", opensLocalFile, { opensLocalFile: true });
      expect(servedEngineRecord("acmeseedstring").connection.connectionStringAccepted).toBe(true);
      const file = path.join(scratch.directory, "shop.db");
      const entry = {
        id: "shop",
        name: "Shop",
        type: "acmeseedstring",
        connectionString: `file:${file}`,
        roles: ["admin"],
      };
      const result = parsed([entry]);
      expect(issues([entry])).toEqual([]);
      expect(result.data?.connections).toEqual([entry]);
      expect(LiteralSeedConfigSchema.safeParse({ version: "1", connections: [entry] }).data?.connections).toEqual([
        entry,
      ]);

      // The listed connection carries the string, and the admission reads the file from it.
      const [listed] = filterByRoles(result.data?.connections ?? [], ["admin"]);
      expect(listed?.connectionString).toBe(`file:${file}`);
      expect(
        admittedFile(servedEngineRecord("acmeseedstring"), listed as never, {
          provider: undefined,
          filesystemDetail: "code",
        }),
      ).toBe(file);
    } finally {
      scratch.restore();
    }
  });

  it("a package engine that accepts a connection string refuses it beside an agent credential as a bundled engine's entry is refused", () => {
    const pair = plantedAgentCredential("pair");
    install(
      "acmeseedstringpair",
      (engine) => {
        opensLocalFile(engine);
        engine.connection.fields = ["database", "user", "password"];
        pair.edit(engine);
      },
      { opensLocalFile: true, ...pair.row },
    );
    const agentPassword = randomUUID();
    const refused = issues([
      {
        id: "shop",
        name: "Shop",
        type: "acmeseedstringpair",
        connectionString: "file:/srv/acme/shop.db",
        agentUser: "agent",
        agentPassword,
        roles: ["admin"],
      },
    ]);
    expect(refused).toEqual([
      [
        "connections.0.connectionString",
        'Seed connection "shop" sets an agent credential beside connectionString, which the provider ignores for the agent: move the value into the separate fields a acmeseedstringpair seed takes (database, user, password), or remove the agent credential.',
      ],
    ]);
    expect(JSON.stringify(refused)).not.toContain(agentPassword);
  });

  it("a package engine that accepts a connection string but opens no local file and lists no such field refuses the member by name", () => {
    // The file admission is the only core reader of an unlisted connectionString, and it runs only where the row grants
    // opensLocalFile; the package itself is handed its declared fields only, so the string would never be read.
    install(
      "acmeseedstringremote",
      (engine) => {
        (engine.connection.connectionString as Record<string, unknown>).accepted = true;
      },
      { opensLocalFile: false },
    );
    const record = servedEngineRecord("acmeseedstringremote");
    expect(record.connection.connectionStringAccepted).toBe(true);
    expect(record.connection.fields).not.toContain("connectionString");
    expect(record.grants.opensLocalFile).toBe(false);
    const value = `acme://${randomUUID()}.internal:9999/orders`;
    const refused = issues([
      { id: "prod", name: "Prod", type: "acmeseedstringremote", connectionString: value, roles: ["admin"] },
    ]);
    expect(refused).toEqual([
      [
        "connections.0.connectionString",
        'Seed connection "prod": connectionString is refused: the acmeseedstringremote engine\'s provider package declares no such connection field, so its provider would never read it. Remove connectionString from this connection.',
      ],
    ]);
    expect(JSON.stringify(refused)).not.toContain(value);
  });

  it("a package engine that accepts none refuses the member by name", () => {
    install(
      "acmeseednostring",
      (engine) => {
        opensLocalFile(engine);
        (engine.connection.connectionString as Record<string, unknown>).accepted = false;
      },
      { opensLocalFile: true },
    );
    expect(servedEngineRecord("acmeseednostring").connection.connectionStringAccepted).toBe(false);
    const value = `file:/srv/acme/${randomUUID()}.db`;
    const refused = issues([
      { id: "shop", name: "Shop", type: "acmeseednostring", connectionString: value, roles: ["admin"] },
    ]);
    expect(refused).toEqual([
      [
        "connections.0.connectionString",
        'Seed connection "shop": connectionString is refused: the acmeseednostring engine\'s provider package declares no such connection field, so its provider would never read it. Remove connectionString from this connection.',
      ],
    ]);
    expect(JSON.stringify(refused)).not.toContain(value);
  });

  it("a seed file naming a non-bundled type, read while boot has begun or after it ended unfinished, throws by name", () => {
    const bundled = { id: "pg", name: "PG", type: "postgres", host: "db.internal", roles: ["admin"] };
    const packaged = { id: "acme", name: "Acme", type: "acmeseedorder", roles: ["admin"] };
    beginServerCatalogBoot();
    expect(parsed([bundled]).success).toBe(true);
    expect(() => parsed([bundled, packaged])).toThrow(SeedCompositionOrderError);
    expect(() => parsed([packaged])).toThrow(
      "A seed file was read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );
    endServerCatalogBootUnfinished();
    expect(parsed([bundled]).success).toBe(true);
    expect(() => parsed([packaged])).toThrow(SeedCatalogBootUnfinishedError);
    expect(() => parsed([packaged])).toThrow(
      "A seed file was read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine of a provider package is served.",
    );
  });
});
