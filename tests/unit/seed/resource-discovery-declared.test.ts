/**
 * The review gate of what platform discovery may read: every resource kind a bundled provider package declares, whole,
 * and every bundled engine's forwarded container env keys and command password flag, written out here as test data and
 * held equal to the committed manifests (`publishedPackageEngineDeclarations`, the packages
 * distribution/bundled-providers.json lists). Each member of a kind decides a read: the list request's path, the
 * Service and the Secret requested, the Secret type and key set that pass, the keys whose values leave the opted-in
 * namespace, the spec values exported, and the names never requested. So a package cannot change what Studio's
 * exporters request or forward without a change to this file in Studio's repository: adding a kind or a key widens
 * what leaves the opted-in namespaces, so it is a separate, reviewed change.
 *
 * While Studio's contract table (`KUBERNETES_CONTRACT`, src/lib/seed/kubernetes-discovery-contract.ts) and the
 * exporter's (`CONTRACT`, docker/discover-kubernetes.mjs) still hold their own rows, the second block holds each
 * declared kind to both rows of its slug, member for member, and the declared reserved suffixes and names to the
 * exporter's lists; it goes when the rows go. The planted resource names are fixed lower-case words and no Secret
 * value is read.
 */
import { describe, expect, test } from "bun:test";
import type { ResourceKind } from "@libredb/provider-sdk/manifest";
import { CONTRACT, RESERVED_SECRET_NAMES, RESERVED_SECRET_SUFFIXES } from "../../../docker/discover-kubernetes.mjs";
import { KUBERNETES_CONTRACT } from "@/lib/seed/kubernetes-discovery-contract";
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
    envKeys: ["REDIS_PASSWORD", "VALKEY_EXTRA_FLAGS", "KEYDB_PASSWORD", "DFLY_requirepass"],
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

/** An exporter row of `CONTRACT`, as the exporter's tests read one. */
interface ExporterRow {
  readonly slug: string;
  readonly group: string;
  readonly version: string;
  readonly kind: string;
  readonly plural: string;
  readonly secretType: string;
  readonly secretKeys: readonly string[];
  readonly allowedKeys: readonly string[];
  requiredKeys(candidate: unknown): readonly string[];
  serviceName(resource: unknown): string;
  reserves(item: unknown): readonly string[];
  expand(item: unknown): { candidates: { resource: unknown; secretName?: string }[]; leftOut: number };
}

/** Sets `value` at the pointer `at` under `target`; a `*` segment adds one object to the list it stands in. */
function plant(target: Record<string, unknown>, at: string, value: unknown): void {
  const segments = at.split("/").slice(1);
  let node = target;
  for (const [index, segment] of segments.slice(0, -1).entries()) {
    if (segment === "*") {
      const item: Record<string, unknown> = {};
      (node as unknown as Record<string, unknown>[]).push(item);
      node = item;
      continue;
    }
    node[segment] ??= segments[index + 1] === "*" ? [] : {};
    node = node[segment] as Record<string, unknown>;
  }
  node[segments[segments.length - 1] as string] = value;
}

const NAMESPACE = "orders";
const NAME = "ledger";
const USER = "reader";

/** A listed resource of `kind` with plain names, and one user for a kind whose rows are per user without a default. */
function plantedItem(kind: ResourceKind): Record<string, unknown> {
  const item: Record<string, unknown> = { metadata: { namespace: NAMESPACE, name: NAME, uid: "ledger-uid" } };
  if (kind.users !== undefined && kind.users.defaultUser !== true) plant(item, kind.users.at, [{ name: USER }]);
  return item;
}

/** A name template filled for {@link plantedItem}: the names, the row's user and each user field's absent text. */
function filled(template: string, kind: ResourceKind): string {
  const user = kind.users === undefined ? undefined : kind.users.defaultUser === true ? NAME : USER;
  const absent = new Map((kind.users?.fields ?? []).map((field) => [field.id, field.absent]));
  return template.replace(/\{([A-Za-z0-9]+)\}/g, (_, slot: string) => {
    const value = slot === "name" ? NAME : slot === "user" ? user : absent.get(slot);
    if (value === undefined) throw new Error(`the template ${template} holds the slot {${slot}}, which nothing fills`);
    return value;
  });
}

describe("the declared kinds against Studio's and the exporter's rows, while both hold them", () => {
  const rows = CONTRACT as readonly ExporterRow[];

  test("the declared slugs are the rows' slugs on both sides", () => {
    const declared = Object.keys(declaredKinds()).sort();
    expect(KUBERNETES_CONTRACT.map((row) => row.slug).sort()).toEqual(declared);
    expect(rows.map((row) => row.slug).sort()).toEqual(declared);
  });

  test("every declared kind states what main's two rows of its slug state", () => {
    for (const [slug, { engine, kind }] of Object.entries(declaredKinds())) {
      const studio = KUBERNETES_CONTRACT.find((row) => row.slug === slug);
      const exporter = rows.find((row) => row.slug === slug);
      if (studio === undefined || exporter === undefined) throw new Error(`no row holds the slug ${slug}`);
      const resource = { group: kind.group, version: kind.version, kind: kind.kind, plural: kind.plural };
      expect({
        slug: studio.slug,
        group: studio.group,
        version: studio.version,
        kind: studio.kind,
        plural: studio.plural,
      }).toEqual({ slug, ...resource });
      expect({
        slug: exporter.slug,
        group: exporter.group,
        version: exporter.version,
        kind: exporter.kind,
        plural: exporter.plural,
      }).toEqual({ slug, ...resource });
      expect(studio.label).toBe(kind.label);
      expect(studio.type).toBe(engine);
      expect(studio.secretType).toBe(kind.secret.type);
      expect(exporter.secretType).toBe(kind.secret.type);
      expect([...studio.secretKeys]).toEqual([...kind.secret.kept]);
      expect([...exporter.secretKeys]).toEqual([...kind.secret.kept]);
      expect([...exporter.allowedKeys].sort()).toEqual([...kind.secret.kept, ...(kind.secret.others ?? [])].sort());
      expect(studio.perUser).toBe(kind.users !== undefined);

      // The names one plain resource gives: its Service, its Secret, and the keys the exporter requires of it.
      const item = plantedItem(kind);
      const [candidate] = exporter.expand(item).candidates;
      if (candidate === undefined) throw new Error(`the exporter gives no candidate for a plain ${slug} resource`);
      const service = filled(kind.service.name, kind);
      expect(exporter.serviceName(candidate.resource)).toBe(service);
      expect(studio.serviceName(candidate.resource as never)).toBe(service);
      const secret = filled(kind.secret.name, kind);
      expect(candidate.secretName).toBe(secret);
      expect(studio.secretName(candidate.resource as never)).toBe(secret);
      expect([...exporter.requiredKeys(candidate)]).toEqual([...kind.secret.kept]);

      // The Secret the resource's author supplies, and the keys it must hold.
      if (kind.secret.supplied !== undefined) {
        const field = kind.fields?.find(({ id }) => id === kind.secret.supplied?.field);
        if (field === undefined) throw new Error(`${slug} names no supplied field`);
        const supplying = plantedItem(kind);
        plant(supplying, field.at, "own-credentials");
        const [own] = exporter.expand(supplying).candidates;
        expect(own?.secretName).toBe("own-credentials");
        expect(studio.secretName(own?.resource as never)).toBe("own-credentials");
        expect([...exporter.requiredKeys(own)]).toEqual([...kind.secret.supplied.required]);
      }

      // Each reserve path names one Secret the exporter reserves, and the exporter reserves no other.
      const reserving = plantedItem(kind);
      const planted = (kind.reserves ?? []).map((at, index) => {
        const name = `reserved-${index}`;
        plant(reserving, at, name);
        return name;
      });
      expect([...exporter.reserves(reserving)].sort()).toEqual(planted.sort());
    }
  });

  test("the declared reserved suffixes and names are main's lists", () => {
    const kinds = Object.values(declaredKinds()).map(({ kind }) => kind);
    const suffixes = new Set(kinds.flatMap((kind) => kind.reservedSuffixes ?? []));
    const names = new Set(kinds.flatMap((kind) => kind.reservedNames ?? []));
    expect([...suffixes].sort()).toEqual([...RESERVED_SECRET_SUFFIXES].sort());
    expect([...names].sort()).toEqual([...RESERVED_SECRET_NAMES].sort());
  });
});
