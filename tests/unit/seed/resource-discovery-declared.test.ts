/**
 * The review gate of what platform discovery may read: every resource kind a bundled provider package declares, whole,
 * and every bundled engine's forwarded container env keys and command password flag, written out here as test data and
 * held equal to the committed manifests (`publishedPackageEngineDeclarations`, the packages
 * distribution/bundled/package.json lists). Each member of a kind decides a read: the list request's path, the
 * Service and the Secret requested, the Secret type and key set that pass, the keys whose values leave the opted-in
 * namespace, the spec values exported, and the names never requested. So a package cannot change what Studio's
 * exporters request or forward without a change to this file in Studio's repository: adding a kind or a key widens
 * what leaves the opted-in namespaces, so it is a separate, reviewed change.
 */
import { describe, expect, test } from "bun:test";
import type { ResourceKind } from "@libredb/provider-sdk/manifest";
import { publishedPackageEngineDeclarations } from "../../helpers/published-engines";

/** A declared kind with the id of the engine whose manifest declares it. */
interface DeclaredKind {
  readonly engine: string;
  readonly kind: ResourceKind;
}

/** Every kind the bundled packages declare, by slug. */
function declaredKinds(): Record<string, DeclaredKind> {
  const kinds: Record<string, DeclaredKind> = {};
  for (const engine of publishedPackageEngineDeclarations()) {
    const discovery = engine.resourceDiscovery as { kinds: readonly ResourceKind[] } | undefined;
    for (const kind of discovery?.kinds ?? []) {
      if (kinds[kind.slug] !== undefined) throw new Error(`the resource kind ${kind.slug} is declared twice`);
      kinds[kind.slug] = { engine: engine.id, kind };
    }
  }
  return kinds;
}

/** The CloudNativePG family's kind, which CloudNativePG and EDB Postgres for Kubernetes state alike. */
function cnpgFamily(slug: string, label: string, group: string, ownerLabel: string): DeclaredKind {
  return {
    engine: "postgres",
    kind: {
      slug,
      label,
      group,
      version: "v1",
      kind: "Cluster",
      plural: "clusters",
      service: { name: "{name}-rw" },
      secret: {
        type: "kubernetes.io/basic-auth",
        name: "{name}-app",
        kept: ["username", "password", "dbname", "port"],
        others: ["fqdn-jdbc-uri", "fqdn-uri", "host", "jdbc-uri", "pgpass", "uri", "user"],
        ownerLabel,
        supplied: { field: "supplied", required: ["username", "password"] },
      },
      fields: [
        { id: "database", at: "/spec/bootstrap/initdb/database", as: "text63" },
        { id: "supplied", at: "/spec/bootstrap/initdb/secret/name", as: "reference" },
      ],
      reserves: [
        "/spec/certificates/serverCASecret",
        "/spec/certificates/serverTLSSecret",
        "/spec/certificates/replicationTLSSecret",
        "/spec/certificates/clientCASecret",
        "/spec/superuserSecret/name",
        "/spec/managed/roles/*/passwordSecret/name",
      ],
      reservedSuffixes: ["-ca", "-server", "-replication", "-superuser", "-pooler"],
    },
  };
}

/** The reviewed kinds: every fact of each that decides a read. */
const REVIEWED_KINDS: Record<string, DeclaredKind> = {
  cnpg: cnpgFamily("cnpg", "CloudNativePG", "postgresql.cnpg.io", "cnpg.io/cluster"),
  edbpg: cnpgFamily(
    "edbpg",
    "EDB Postgres for Kubernetes",
    "postgresql.k8s.enterprisedb.io",
    "k8s.enterprisedb.io/cluster",
  ),
  mongo: {
    engine: "mongodb",
    kind: {
      slug: "mongo",
      label: "MongoDB Community",
      group: "mongodbcommunity.mongodb.com",
      version: "v1",
      kind: "MongoDBCommunity",
      plural: "mongodbcommunity",
      service: { name: "{name}-svc", nameField: "service" },
      secret: {
        type: "Opaque",
        name: "{name}-{db}-{user}",
        nameNormalized: true,
        kept: ["connectionString.standard", "username", "password"],
        others: ["connectionString.standardSrv"],
      },
      tlsField: "tls",
      fields: [
        { id: "tls", at: "/spec/security/tls/enabled", as: "boolean" },
        { id: "service", at: "/spec/statefulSet/spec/serviceName", as: "serviceName" },
      ],
      users: {
        at: "/spec/users",
        name: "userName",
        secretNameField: "secret",
        secretNamespaceAt: "/connectionStringSecretNamespace",
        fields: [
          { id: "db", at: "/db", as: "word63", absent: "admin" },
          { id: "secret", at: "/connectionStringSecretName", as: "objectName" },
          { id: "roles", at: "/roles", each: "/db", as: "word63" },
        ],
      },
      reserves: [
        "/spec/security/tls/certificateKeySecretRef/name",
        "/spec/security/tls/caCertificateSecretRef/name",
        "/spec/security/authentication/agentCertificateSecretRef/name",
      ],
      reservedSuffixes: [
        "-keyfile",
        "-agent-password",
        "-config",
        "-scram-credentials",
        "-ca-certificate",
        "-server-certificate-key",
        "-prometheus-certificate-key",
        "-pem",
        "-certs",
      ],
    },
  },
  pgo: {
    engine: "postgres",
    kind: {
      slug: "pgo",
      label: "Crunchy PGO",
      group: "postgres-operator.crunchydata.com",
      version: "v1beta1",
      kind: "PostgresCluster",
      plural: "postgresclusters",
      service: { name: "{name}-primary" },
      secret: {
        type: "Opaque",
        name: "{name}-pguser-{user}",
        kept: ["user", "password", "host", "port", "dbname"],
        others: [
          "jdbc-uri",
          "uri",
          "verifier",
          "pgbouncer-host",
          "pgbouncer-port",
          "pgbouncer-uri",
          "pgbouncer-jdbc-uri",
        ],
      },
      users: { at: "/spec/users", name: "label", defaultUser: true, databasesAt: "/databases" },
      reserves: ["/spec/customTLSSecret/name", "/spec/customReplicationTLSSecret/name"],
      reservedSuffixes: [
        "-cluster-cert",
        "-replication-cert",
        "-certs",
        "-pgbackrest",
        "-pgbouncer",
        "-monitoring",
        "-pguser",
      ],
      reservedNames: ["pgo-root-cacert"],
    },
  },
};

/** The reviewed container discovery reads: each engine's forwarded env keys and its command password flag. */
const REVIEWED_CONTAINER_READS: Record<string, { envKeys: readonly string[]; commandPasswordFlag?: string }> = {
  mongodb: { envKeys: ["MONGO_INITDB_ROOT_USERNAME", "MONGO_INITDB_ROOT_PASSWORD"] },
  mysql: { envKeys: ["MYSQL_ROOT_PASSWORD"] },
  postgres: { envKeys: ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"] },
  redis: {
    envKeys: [
      "REDIS_PASSWORD",
      "VALKEY_EXTRA_FLAGS",
      "KEYDB_PASSWORD",
      "DFLY_requirepass",
      "VALKEY_ARGS",
      "REDIS_ARGS",
    ],
    commandPasswordFlag: "--requirepass",
  },
};

describe("what the bundled packages declare platform discovery reads", () => {
  test("every declared resource kind is the reviewed one, member for member", () => {
    expect(declaredKinds()).toEqual(REVIEWED_KINDS);
  });

  test("every container discovery forwards the reviewed env keys and command password flag", () => {
    const declared: Record<string, { envKeys: readonly string[]; commandPasswordFlag?: string }> = {};
    for (const engine of publishedPackageEngineDeclarations()) {
      const discovery = engine.discovery as { envKeys: readonly string[]; commandPasswordFlag?: string } | undefined;
      if (discovery === undefined) continue;
      declared[engine.id] = {
        envKeys: discovery.envKeys,
        ...(discovery.commandPasswordFlag === undefined ? {} : { commandPasswordFlag: discovery.commandPasswordFlag }),
      };
    }
    expect(declared).toEqual(REVIEWED_CONTAINER_READS);
  });
});
