/**
 * The Kubernetes discovery export: the document docker/discover-kubernetes.mjs writes into its export Secret, and
 * the parser Studio reads the projected file with.
 *
 * The file is untrusted input: it is refused whole when it does not match the schema, by its size before it is
 * parsed, and a refusal names a field path and an issue code, never text the file chose, because the values are
 * database passwords. Nothing in it can set a connection's roles, managed flag, MCP opt-in or TLS mode: the schema
 * declares none of them.
 *
 * Each database is read by the kind its engine's bundled provider package declares, so every case runs under the
 * catalog of the published packages as Studio's distribution bundles them, but the two cases that plant a catalog of
 * their own: one whose packages are an operator's, so their kinds are not served, and one of a planted kind with
 * neutral names.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import path from "node:path";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog, type ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  KUBERNETES_DISCOVERY_EXPORT_VERSION,
  KUBERNETES_DISCOVERY_FILE_MAX_BYTES,
  KUBERNETES_DISCOVERY_PROBLEMS,
  parseKubernetesDiscoveryExport,
  type KubernetesDiscoveryExport,
} from "@/lib/seed/kubernetes-discovery-export";
import { servedResourceKinds } from "@/lib/seed/resource-discovery-kinds";
import { buildExport, LIMITS } from "../../../docker/discover-kubernetes.mjs";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";
import { declaredExporterRows } from "../../helpers/kubernetes-discovery/declared-rows";
import { admittedFor, admittedManifest, leavingOut, withResourceDiscovery } from "../../helpers/package-catalog";
import { publishedPackagesAdmitted } from "../../helpers/planted-client-catalog";

const NOW = "2026-10-28T08:00:00.000Z";
const PASSWORD = "not-a-real-password-orders";

function database(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "cnpg",
    resource: { metadata: { namespace: "team-a", name: "orders" } },
    secret: { name: "orders-app", data: { username: "orders", password: PASSWORD, dbname: "orders", port: "5432" } },
    ...overrides,
  };
}

/** A Crunchy PGO PostgresCluster's row for its user analyst, as the exporter writes it. */
function pgoDatabase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "pgo",
    resource: { metadata: { namespace: "team-b", name: "analytics" }, spec: { users: [{ name: "analyst" }] } },
    secret: {
      name: "analytics-pguser-analyst",
      data: {
        user: "analyst",
        password: PASSWORD,
        host: "analytics-primary.team-b.svc",
        port: "5432",
        dbname: "analytics",
      },
    },
    ...overrides,
  };
}

/** A MongoDB Community resource's row for its user appuser, as the exporter writes it. */
function mongoDatabase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "mongo",
    resource: {
      metadata: { namespace: "team-m", name: "catalog" },
      spec: { users: [{ name: "appuser", db: "admin", roles: [{ db: "catalog" }] }] },
    },
    secret: {
      name: "catalog-admin-appuser",
      data: {
        "connectionString.standard": "mongodb://catalog-0.catalog-svc.team-m.svc.cluster.local:27017/admin",
        username: "appuser",
        password: PASSWORD,
      },
    },
    ...overrides,
  };
}

function document(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    platform: "kubernetes",
    generatedAt: NOW,
    checkedAt: NOW,
    status: { ok: true },
    namespaces: [{ name: "team-a", status: { ok: true } }],
    databases: [database()],
    ...overrides,
  };
}

function parse(value: unknown) {
  return parseKubernetesDiscoveryExport(JSON.stringify(value));
}

/** The published packages' catalog, each package bundled, as Studio's distribution serves them. */
function bundledCatalog(): ServerCatalog {
  const { admitted, rows } = publishedPackagesAdmitted({ bundled: true });
  return composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
}

let fileCatalog: ServerCatalog;

beforeAll(() => {
  fileCatalog = bundledCatalog();
  installServerCatalog(fileCatalog);
});

afterAll(() => {
  forgetServerCatalog();
});

/** The Secret keys some served kind keeps, in slug order, each once: the only keys an export may carry or name. */
function servedKeptKeys(): string[] {
  const keys: string[] = [];
  for (const kind of servedResourceKinds().kinds.values()) {
    for (const key of kind.secret.kept) if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** A planted kind with neutral names: one row per user, a field of every class, and a list field at each level. */
const WIDGET_KIND = {
  slug: "widget",
  label: "Acme Widget Operator",
  group: "widgets.acme.example",
  version: "v1",
  kind: "Widget",
  plural: "widgets",
  service: { name: "{name}-svc", nameField: "service" },
  secret: { type: "example.test/widget-auth", name: "{name}-{scope}-{user}", kept: ["username", "password", "dbname"] },
  fields: [
    { id: "service", at: "/spec/network/serviceName", as: "serviceName" },
    { id: "tls", at: "/spec/network/tls", as: "boolean" },
    { id: "size", at: "/spec/size", as: "text63" },
    { id: "origin", at: "/spec/origin/name", as: "reference" },
    { id: "zones", at: "/spec/zones", each: "/zone/name", as: "word63" },
  ],
  tlsField: "tls",
  users: {
    at: "/spec/access/users",
    name: "label",
    fields: [
      { id: "scope", at: "/scope", as: "word63", absent: "main" },
      { id: "own", at: "/secretName", as: "objectName" },
      { id: "tags", at: "/tags", each: "/name", as: "word63" },
    ],
    secretNameField: "own",
  },
};

/** A planted kind with neutral names whose resource without users has one user named after it. */
const GADGET_KIND = {
  slug: "gadget",
  label: "Acme Gadget Operator",
  group: "gadgets.acme.example",
  version: "v1beta1",
  kind: "Gadget",
  plural: "gadgets",
  service: { name: "{name}-gadget" },
  secret: { type: "example.test/gadget-auth", name: "{name}-{user}", kept: ["user"] },
  users: { at: "/spec/users", name: "userName", defaultUser: true },
};

/** The catalog of one bundled planted package declaring `kinds`, by default the widget and gadget kinds. */
function plantedKindCatalog(kinds: readonly unknown[] = [WIDGET_KIND, GADGET_KIND]): ServerCatalog {
  const manifest = admittedManifest(
    "acmeexportwidget",
    withResourceDiscovery({ connection: "acmeResourceConnection", kinds: [...kinds] }),
  );
  const planted = admittedFor("acme-export-widgets", manifest, {
    bundled: true,
    directory: path.join(path.parse(process.cwd()).root, "never-read", "providers", "acme-export-widgets"),
  });
  return composeServerCatalog([planted], [], STUDIO_GRANT_REGISTER);
}

function refusal(value: unknown): string {
  const result = parse(value);
  if (result.ok) throw new Error("the export was accepted");
  return result.reason;
}

describe("parseKubernetesDiscoveryExport", () => {
  it("accepts an export of one namespace and one CloudNativePG database", () => {
    const result = parse(document());
    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: KubernetesDiscoveryExport }).value;
    expect(value.databases[0]).toEqual({
      kind: "cnpg",
      resource: { metadata: { namespace: "team-a", name: "orders" } },
      secret: { name: "orders-app", data: { username: "orders", password: PASSWORD, dbname: "orders", port: "5432" } },
    });
  });

  it.each([["api_unreachable"], ["credentials_unavailable"], ["unauthorized"], ["api_error"], ["limit_exceeded"]])(
    "accepts the exporter's status code %p",
    (code) => {
      expect(parse(document({ status: { ok: false, code, message: "m" } })).ok).toBe(true);
    },
  );

  it("accepts the exporter's statuses: a failed scan, a forbidden namespace, a missing CRD, a namespace over a bound and Secret problems", () => {
    const result = parse(
      document({
        status: { ok: false, code: "api_error", httpStatus: 500, message: "the API server answered HTTP 500" },
        namespaces: [
          { name: "team-a", status: { ok: true } },
          { name: "team-b", status: { ok: false, code: "forbidden", httpStatus: 403, message: "forbidden" } },
          { name: "team-c", status: { ok: false, code: "crd_missing", httpStatus: 404, message: "not found" } },
          { name: "team-d", status: { ok: false, code: "limit_exceeded", message: "too large to list" } },
        ],
        databases: [
          database(),
          database({ secret: { name: "orders-app", problem: "not_found" } }),
          database({ secret: { name: "orders-app", problem: "forbidden" } }),
          database({ secret: { name: "orders-app", problem: "invalid_value", key: "password" } }),
          database({ secret: { name: "orders-app", problem: "not_owned" } }),
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("keeps the contract's resource fields and drops every other field the file carries", () => {
    const result = parse(
      document({
        databases: [
          database({
            resource: {
              apiVersion: "postgresql.cnpg.io/v1",
              metadata: { namespace: "prod", name: "billing-db", labels: { team: "billing" } },
              spec: { instances: 3, bootstrap: { initdb: { database: "billing", secret: { name: "billing-owner" } } } },
            },
            secret: { name: "billing-owner", data: { username: "billing_owner", password: PASSWORD } },
            roles: ["*"],
            mcp: true,
          }),
        ],
      }),
    );
    const value = (result as { ok: true; value: KubernetesDiscoveryExport }).value;
    expect(value.databases[0]).toEqual({
      kind: "cnpg",
      resource: {
        metadata: { namespace: "prod", name: "billing-db" },
        spec: { bootstrap: { initdb: { database: "billing", secret: { name: "billing-owner" } } } },
      },
      secret: { name: "billing-owner", data: { username: "billing_owner", password: PASSWORD } },
    });
  });

  it("drops a Secret key the contract does not keep", () => {
    const result = parse(
      document({
        databases: [
          database({ secret: { name: "orders-app", data: { username: "orders", password: PASSWORD, uri: "x" } } }),
        ],
      }),
    );
    const value = (result as { ok: true; value: KubernetesDiscoveryExport }).value;
    expect(value.databases[0].secret).toEqual({
      name: "orders-app",
      data: { username: "orders", password: PASSWORD },
    });
  });

  it("refuses a file over the byte limit by its size, before parsing it", () => {
    const raw = " ".repeat(KUBERNETES_DISCOVERY_FILE_MAX_BYTES + 1);
    expect(KUBERNETES_DISCOVERY_FILE_MAX_BYTES).toBe(1024 * 1024);
    expect(parseKubernetesDiscoveryExport(raw)).toEqual({
      ok: false,
      reason: `the file is ${KUBERNETES_DISCOVERY_FILE_MAX_BYTES + 1} bytes, over the ${KUBERNETES_DISCOVERY_FILE_MAX_BYTES}-byte limit`,
    });
  });

  it("refuses text that is not JSON", () => {
    expect(parseKubernetesDiscoveryExport("{")).toEqual({ ok: false, reason: "the file is not valid JSON" });
  });

  it("refuses another platform's export, such as CapRover's", () => {
    expect(refusal(document({ platform: "caprover" }))).toBe(
      "the file does not match the export schema at platform (invalid_value)",
    );
  });

  // A version 1 export was written by an exporter that checks no Service and no Secret type, owner or key set.
  it("refuses version 1, and any other version than 2", () => {
    expect(KUBERNETES_DISCOVERY_EXPORT_VERSION).toBe(2);
    for (const version of [1, 3, "2"]) {
      expect(refusal(document({ version }))).toContain("version (invalid_value)");
    }
  });

  it("is the version the exporter writes", () => {
    const written = buildExport({
      now: Date.parse(NOW),
      status: { ok: true },
      generatedAt: NOW,
      namespaces: [],
      databases: [],
    });
    expect(written.version).toBe(KUBERNETES_DISCOVERY_EXPORT_VERSION);
  });

  it("accepts each kind with its own kept keys and strips others", () => {
    const cnpgData = { username: "orders", password: PASSWORD, dbname: "orders", port: "5432" };
    const pgoData = {
      user: "analyst",
      password: PASSWORD,
      host: "analytics-primary.team-b.svc",
      port: "5432",
      dbname: "analytics",
    };
    const mongoData = {
      "connectionString.standard": "mongodb://catalog-0.catalog-svc.team-m.svc.cluster.local:27017/admin",
      username: "appuser",
      password: PASSWORD,
    };
    // Every row's own keys, plus every other row's, plus keys no row keeps; the rows share no value here.
    const extra = {
      ...cnpgData,
      ...pgoData,
      ...mongoData,
      "connectionString.standardSrv": "x",
      uri: "x",
      verifier: "x",
    };
    const pick = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, extra[key as keyof typeof extra]]));
    const result = parse(
      document({
        databases: [
          database({ secret: { name: "orders-app", data: extra } }),
          database({ kind: "edbpg", secret: { name: "orders-app", data: extra } }),
          pgoDatabase({ secret: { name: "analytics-pguser-analyst", data: extra } }),
          mongoDatabase({ secret: { name: "catalog-admin-appuser", data: extra } }),
        ],
      }),
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.databases.map((entry) => [entry.kind, entry.secret.data])).toEqual([
      ["cnpg", pick(Object.keys(cnpgData))],
      ["edbpg", pick(Object.keys(cnpgData))],
      ["pgo", pick(Object.keys(pgoData))],
      ["mongo", pick(Object.keys(mongoData))],
    ]);
  });

  it("keeps each kind's resource fields and drops every other field", () => {
    const result = parse(
      document({
        databases: [
          pgoDatabase({
            resource: {
              metadata: { namespace: "team-b", name: "analytics", uid: "u" },
              spec: { users: [{ name: "analyst", databases: ["analytics"], options: "SUPERUSER" }], port: 5433 },
            },
          }),
          pgoDatabase({ resource: { metadata: { namespace: "team-b", name: "metrics" } } }),
          mongoDatabase({
            resource: {
              metadata: { namespace: "team-m", name: "catalog" },
              spec: {
                members: 3,
                users: [
                  {
                    name: "appuser",
                    db: "admin",
                    connectionStringSecretName: "catalog-app",
                    passwordSecretRef: { name: "appuser-password" },
                    roles: [{ name: "readWrite", db: "catalog" }],
                    additionalConnectionStringConfig: { proxyHost: "x" },
                  },
                ],
                security: { tls: { enabled: true, certificateKeySecretRef: { name: "x" } }, authentication: {} },
                statefulSet: { spec: { serviceName: "catalog-hl", replicas: 3 } },
              },
            },
          }),
        ],
      }),
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.databases.map((entry) => entry.resource)).toEqual([
      { metadata: { namespace: "team-b", name: "analytics" }, spec: { users: [{ name: "analyst" }] } },
      { metadata: { namespace: "team-b", name: "metrics" } },
      {
        metadata: { namespace: "team-m", name: "catalog" },
        spec: {
          users: [
            { name: "appuser", db: "admin", connectionStringSecretName: "catalog-app", roles: [{ db: "catalog" }] },
          ],
          security: { tls: { enabled: true } },
          statefulSet: { spec: { serviceName: "catalog-hl" } },
        },
      },
    ]);
  });

  it("a database whose kind no served bundled package declares keeps its kind, its names and its Secret's name, and no other value", async () => {
    const unknown = database({
      kind: "acme",
      resource: { metadata: { namespace: "team-a", name: "orders", uid: "u" }, spec: { users: [{ name: "x" }] } },
      secret: { name: "orders-app", data: { username: "orders", password: PASSWORD }, problem: "gone", key: "uri" },
    });
    const result = parse(document({ databases: [unknown, database()] }));
    if (!result.ok) throw new Error(result.reason);
    expect<unknown[]>(result.value.databases).toEqual([
      { kind: "acme", resource: { metadata: { namespace: "team-a", name: "orders" } }, secret: { name: "orders-app" } },
      database(),
    ]);
    expect(JSON.stringify(result.value.databases[0])).not.toContain(PASSWORD);
    // The names are still checked, since the refusal of the entry names them.
    expect(
      refusal(
        document({ databases: [database({ kind: "acme", resource: { metadata: { namespace: "a.b", name: "x" } } })] }),
      ),
    ).toBe("the file does not match the export schema at databases.0.resource.metadata.namespace (invalid_format)");
    // A kind is a slug, or the entry is refused with the file.
    for (const kind of ["CNPG", "", "a", 7]) {
      expect(refusal(document({ databases: [database({ kind })] }))).toMatch(
        /^the file does not match the export schema at databases\.0\.kind \((invalid_format|too_small|invalid_type)\)$/,
      );
    }
    // An operator's package's kind is not served: its entry keeps no Secret value either.
    const operators = servingCommittedPackages("provider-mongodb", "provider-postgres");
    const read = await withCatalogInPlaceOf(
      () => fileCatalog,
      operators,
      () => parse(document()),
    );
    expect(read).toEqual({
      ok: true,
      value: expect.objectContaining({
        databases: [
          {
            kind: "cnpg",
            resource: { metadata: { namespace: "team-a", name: "orders" } },
            secret: { name: "orders-app" },
          },
        ],
      }),
    });
  });

  it("a planted kind's resource is held to its declared fields and classes", async () => {
    const user = { name: "alice", scope: "reports", secretName: "alice-own", tags: [{ name: "t1", z: 1 }], extra: 1 };
    const spec = {
      network: { serviceName: "orders-net", tls: true, port: 1 },
      size: "large",
      origin: { name: "orders-seed", kind: "x" },
      zones: [{ zone: { name: "z_1", x: 1 }, y: 2 }],
      access: { users: [user], extra: 2 },
      replicas: 3,
    };
    const widget = (resourceSpec: unknown, secret: Record<string, unknown> = {}) =>
      document({
        databases: [
          {
            kind: "widget",
            resource: { metadata: { namespace: "team-a", name: "orders", uid: "u" }, spec: resourceSpec },
            secret: {
              name: "alice-own",
              data: { username: "alice", password: PASSWORD, dbname: "d", uri: "x" },
              ...secret,
            },
          },
        ],
      });
    const at = (where: string, code: string) =>
      `the file does not match the export schema at databases.0.resource.spec${where} (${code})`;
    await withCatalogInPlaceOf(
      () => fileCatalog,
      plantedKindCatalog(),
      () => {
        const result = parse(widget(spec));
        if (!result.ok) throw new Error(result.reason);
        expect(result.value.databases).toEqual([
          {
            kind: "widget",
            resource: {
              metadata: { namespace: "team-a", name: "orders" },
              spec: {
                network: { serviceName: "orders-net", tls: true },
                size: "large",
                origin: { name: "orders-seed" },
                zones: [{ zone: { name: "z_1" } }],
                access: {
                  users: [{ name: "alice", scope: "reports", secretName: "alice-own", tags: [{ name: "t1" }] }],
                },
              },
            },
            secret: { name: "alice-own", data: { username: "alice", password: PASSWORD, dbname: "d" } },
          },
        ]);

        // Every object on a field's path may be absent; the user list's path and a user's list field may not.
        expect(parse(widget({ access: { users: [{ name: "alice", tags: [] }] } })).ok).toBe(true);
        const withoutSpec = document({
          databases: [
            {
              kind: "widget",
              resource: { metadata: { namespace: "team-a", name: "orders" } },
              secret: { problem: "unsupported_name" },
            },
          ],
        });
        expect(refusal(withoutSpec)).toBe(
          "the file does not match the export schema at databases.0.resource.spec (invalid_type)",
        );
        expect(refusal(widget({ size: "large" }))).toBe(at(".access", "invalid_type"));
        expect(refusal(widget({ access: {} }))).toBe(at(".access.users", "invalid_type"));
        expect(refusal(widget({ access: { users: [] } }))).toBe(at(".access.users", "too_small"));
        expect(refusal(widget({ access: { users: [user, user] } }))).toBe(at(".access.users", "too_big"));
        expect(refusal(widget({ access: { users: [{ name: "alice" }] } }))).toBe(
          at(".access.users.0.tags", "invalid_type"),
        );

        // Each value is held to its field's class.
        const withUser = (fields: Record<string, unknown>) =>
          widget({ ...spec, access: { users: [{ ...user, ...fields }] } });
        expect(refusal(withUser({ name: "Alice" }))).toBe(at(".access.users.0.name", "invalid_format"));
        expect(refusal(withUser({ scope: "re.ports" }))).toBe(at(".access.users.0.scope", "invalid_format"));
        expect(refusal(withUser({ secretName: "Alice-Own" }))).toBe(at(".access.users.0.secretName", "invalid_format"));
        expect(refusal(withUser({ tags: [{ z: 1 }] }))).toBe(at(".access.users.0.tags.0.name", "invalid_type"));
        expect(refusal(withUser({ tags: Array.from({ length: 65 }, () => ({ name: "t" })) }))).toBe(
          at(".access.users.0.tags", "too_big"),
        );
        expect(parse(withUser({ tags: Array.from({ length: 64 }, () => ({ name: "t" })) })).ok).toBe(true);
        expect(refusal(widget({ ...spec, network: { serviceName: "1net" } }))).toBe(
          at(".network.serviceName", "invalid_format"),
        );
        expect(refusal(widget({ ...spec, network: { tls: "yes" } }))).toBe(at(".network.tls", "invalid_type"));
        expect(refusal(widget({ ...spec, size: "" }))).toBe(at(".size", "too_small"));
        expect(refusal(widget({ ...spec, size: "s".repeat(64) }))).toBe(at(".size", "too_big"));
        expect(refusal(widget({ ...spec, origin: { name: "Orders" } }))).toBe(at(".origin.name", "invalid_format"));
        expect(refusal(widget({ ...spec, zones: [{ zone: { name: "z 1" } }] }))).toBe(
          at(".zones.0.zone.name", "invalid_format"),
        );

        // A missing key is one some served kind keeps, and a reserving resource is of a served kind.
        const problem = (secret: Record<string, unknown>) => widget(spec, { data: undefined, ...secret });
        expect(parse(problem({ problem: "missing_key", key: "dbname" })).ok).toBe(true);
        expect(parse(problem({ problem: "missing_key", key: "user" })).ok).toBe(true);
        expect(refusal(problem({ problem: "missing_key", key: "uri" }))).toBe(
          "the file does not match the export schema at databases.0.secret.key (invalid_value)",
        );
        expect(parse(problem({ problem: "reserved_name", reservedBy: { kind: "gadget", name: "keeper" } })).ok).toBe(
          true,
        );
        expect(refusal(problem({ problem: "reserved_name", reservedBy: { kind: "cnpg", name: "keeper" } }))).toBe(
          "the file does not match the export schema at databases.0.secret.reservedBy.kind (invalid_value)",
        );

        // A kind with a default user reads a resource without its spec.
        const gadget = {
          kind: "gadget",
          resource: { metadata: { namespace: "team-a", name: "box" } },
          secret: { name: "box-box", data: { user: "box", password: PASSWORD } },
        };
        const read = parse(document({ databases: [gadget] }));
        if (!read.ok) throw new Error(read.reason);
        expect(read.value.databases).toEqual([{ ...gadget, secret: { name: "box-box", data: { user: "box" } } }]);
      },
    );
  });

  it("builds the export schema once per served catalog: a second parse under one catalog reads the schema the first built, and another catalog builds its own", async () => {
    // The parser keeps each catalog's schema in a WeakMap keyed by its served kinds, so the WeakMap calls keyed by a
    // catalog's served kinds are the schema's builds (set) and reads (get) under that catalog.
    const set = spyOn(WeakMap.prototype, "set");
    const get = spyOn(WeakMap.prototype, "get");
    const empty = document({ databases: [] });
    /** The schemas built and read under the catalog the case runs under, keyed by its served kinds, after two parses. */
    const twoParses = () => {
      const served = servedResourceKinds();
      expect(parse(empty).ok).toBe(true);
      expect(parse(empty).ok).toBe(true);
      const built = set.mock.calls.filter(([key]) => key === served).map(([, schema]) => schema);
      const read = get.mock.calls.flatMap(([key], index) => (key === served ? [get.mock.results[index]?.value] : []));
      return { built, read };
    };
    try {
      const first = await withCatalogInPlaceOf(() => fileCatalog, plantedKindCatalog(), twoParses);
      const second = await withCatalogInPlaceOf(() => fileCatalog, plantedKindCatalog(), twoParses);
      expect(first.built).toHaveLength(1);
      expect(first.read).toHaveLength(2);
      expect(first.read[0]).toBeUndefined();
      expect(first.read[1]).toBe(first.built[0]);
      expect(second.built).toHaveLength(1);
      expect(second.built[0]).not.toBe(first.built[0]);
      expect(second.read[1]).toBe(second.built[0]);
    } finally {
      set.mockRestore();
      get.mockRestore();
    }
  });

  // Admission holds no rule for two of a kind's paths that read one member, or a member and an object under it, so a
  // package declaring them is served; the export's schema cannot be built for such a kind, and the parse names the kind
  // and the path at fault rather than reading the resource by one of the two.
  it("a served kind whose fields read one pointer twice, or one under the other, fails the parse naming the kind and the pointer", async () => {
    const { users: _users, ...gadget } = GADGET_KIND;
    const withFields = (fields: readonly Record<string, string>[]) => ({
      ...gadget,
      secret: { ...gadget.secret, name: "{name}-auth" },
      fields,
    });
    const cases = [
      {
        fields: [
          { id: "size", at: "/spec/size", as: "text63" },
          { id: "unit", at: "/spec/size/unit", as: "text63" },
        ],
        message: "the resource kind gadget reads /spec/size under a value one of its fields reads",
      },
      {
        fields: [
          { id: "size", at: "/spec/size", as: "text63" },
          { id: "grade", at: "/spec/size", as: "text63" },
        ],
        message: "the resource kind gadget reads /spec/size twice, or as a value and as an object",
      },
      {
        fields: [
          { id: "unit", at: "/spec/size/unit", as: "text63" },
          { id: "size", at: "/spec/size", as: "text63" },
        ],
        message: "the resource kind gadget reads /spec/size twice, or as a value and as an object",
      },
    ];
    for (const { fields, message } of cases) {
      const thrown = await withCatalogInPlaceOf(
        () => fileCatalog,
        plantedKindCatalog([withFields(fields)]),
        () => {
          try {
            parse(document({ databases: [] }));
          } catch (error) {
            return error;
          }
          return undefined;
        },
      );
      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toBe(message);
    }
  });

  it("refuses a user name outside the pattern or with a slash", () => {
    const pgoUser = (name: string) =>
      pgoDatabase({ resource: { metadata: { namespace: "team-b", name: "analytics" }, spec: { users: [{ name }] } } });
    const mongoUser = (name: string) =>
      mongoDatabase({
        resource: { metadata: { namespace: "team-m", name: "catalog" }, spec: { users: [{ name, roles: [] }] } },
      });
    // PGO's user names are also DNS labels: lowercase letters, digits and inner hyphens.
    for (const name of ["ana/lyst", "", "a".repeat(64), "Analyst", "ana_lyst", "ana lyst"]) {
      expect(refusal(document({ databases: [pgoUser(name)] }))).toBe(
        "the file does not match the export schema at databases.0.resource.spec.users.0.name (invalid_format)",
      );
    }
    expect(parse(document({ databases: [pgoUser("a".repeat(63))] })).ok).toBe(true);
    for (const name of ["app/user", "", "a".repeat(64), "app user", "app:user"]) {
      expect(refusal(document({ databases: [mongoUser(name)] }))).toBe(
        "the file does not match the export schema at databases.0.resource.spec.users.0.name (invalid_format)",
      );
    }
    for (const name of ["App_User.1@corp+x-y", "a".repeat(63)]) {
      expect(parse(document({ databases: [mongoUser(name)] })).ok).toBe(true);
    }
  });

  it("refuses a MongoDB database name outside its pattern, a Service name that is not a DNS-1035 label, and over 64 roles", () => {
    const mongo = (user: Record<string, unknown>, spec: Record<string, unknown> = {}) =>
      document({
        databases: [
          mongoDatabase({
            resource: {
              metadata: { namespace: "team-m", name: "catalog" },
              spec: { users: [{ name: "appuser", roles: [], ...user }], ...spec },
            },
          }),
        ],
      });
    expect(refusal(mongo({ db: "ad.min" }))).toBe(
      "the file does not match the export schema at databases.0.resource.spec.users.0.db (invalid_format)",
    );
    expect(refusal(mongo({ roles: [{ db: "cat/alog" }] }))).toBe(
      "the file does not match the export schema at databases.0.resource.spec.users.0.roles.0.db (invalid_format)",
    );
    expect(refusal(mongo({ roles: Array.from({ length: 65 }, () => ({ db: "catalog" })) }))).toBe(
      "the file does not match the export schema at databases.0.resource.spec.users.0.roles (too_big)",
    );
    expect(parse(mongo({ roles: Array.from({ length: 64 }, () => ({ db: "catalog" })) })).ok).toBe(true);
    for (const serviceName of ["1catalog", "Catalog", "catalog.svc", "a".repeat(64)]) {
      expect(refusal(mongo({}, { statefulSet: { spec: { serviceName } } }))).toBe(
        "the file does not match the export schema at databases.0.resource.spec.statefulSet.spec.serviceName (invalid_format)",
      );
    }
  });

  it("refuses a row that names more or fewer than its one user", () => {
    const users = (list: unknown[]) =>
      document({
        databases: [
          pgoDatabase({ resource: { metadata: { namespace: "team-b", name: "analytics" }, spec: { users: list } } }),
        ],
      });
    expect(refusal(users([]))).toBe(
      "the file does not match the export schema at databases.0.resource.spec.users (too_small)",
    );
    expect(refusal(users([{ name: "a" }, { name: "b" }]))).toBe(
      "the file does not match the export schema at databases.0.resource.spec.users (too_big)",
    );
    expect(
      refusal(
        document({ databases: [mongoDatabase({ resource: { metadata: { namespace: "team-m", name: "catalog" } } })] }),
      ),
    ).toBe("the file does not match the export schema at databases.0.resource.spec (invalid_type)");
  });

  it("accepts every problem code, and a key only from the kept keys", () => {
    expect([...KUBERNETES_DISCOVERY_PROBLEMS]).toEqual([
      "not_found",
      "forbidden",
      "not_owned",
      "invalid_value",
      "reserved_name",
      "wrong_type",
      "unexpected_key",
      "missing_key",
      "no_database",
      "other_namespace",
      "unsupported_name",
      "service_not_found",
      "service_forbidden",
      "service_external_name",
      "service_not_controlled",
      "service_invalid_name",
    ]);
    for (const problem of KUBERNETES_DISCOVERY_PROBLEMS) {
      const secret = problem === "unsupported_name" ? { problem } : { name: "catalog-admin-appuser", problem };
      expect(parse(document({ databases: [mongoDatabase({ secret })] })).ok).toBe(true);
    }
    expect(refusal(document({ databases: [database({ secret: { name: "orders-app", problem: "gone" } })] }))).toBe(
      "the file does not match the export schema at databases.0.secret.problem (invalid_value)",
    );
    for (const key of servedKeptKeys()) {
      const secret = { name: "catalog-admin-appuser", problem: "missing_key", key };
      expect(parse(document({ databases: [mongoDatabase({ secret })] })).ok).toBe(true);
    }
    expect(
      refusal(
        document({
          databases: [mongoDatabase({ secret: { name: "catalog-admin-appuser", problem: "missing_key", key: "uri" } })],
        }),
      ),
    ).toBe("the file does not match the export schema at databases.0.secret.key (invalid_value)");
  });

  it("carries the resource that reserves a name only with reserved_name, as its served kind's record and an object name", () => {
    const secret = (value: Record<string, unknown>) => document({ databases: [database({ secret: value })] });
    const served = servedResourceKinds().kinds;
    for (const kind of ["cnpg", "edbpg", "pgo", "mongo"] as const) {
      const value = { name: "orders-app", problem: "reserved_name" as const, reservedBy: { kind, name: "keeper" } };
      const parsed = parse(secret(value));
      const answered = parsed.ok ? parsed.value.databases[0].secret : null;
      expect(answered === null ? null : Object.keys(answered)).toEqual(["name", "problem", "reservedBy"]);
      expect(answered?.problem).toBe("reserved_name");
      expect(answered?.reservedBy?.name).toBe("keeper");
      // The served kind's own record, by identity, so the reason reads it with no second lookup.
      expect(answered?.reservedBy?.kind).toBe(served.get(kind));
    }
    const reservedBy = { kind: "cnpg", name: "keeper" };
    expect(refusal(secret({ name: "orders-app", problem: "not_found", reservedBy }))).toBe(
      "the file does not match the export schema at databases.0.secret (custom)",
    );
    expect(
      refusal(secret({ name: "orders-app", problem: "reserved_name", reservedBy: { kind: "acme", name: "keeper" } })),
    ).toBe("the file does not match the export schema at databases.0.secret.reservedBy.kind (invalid_value)");
    expect(
      refusal(secret({ name: "orders-app", problem: "reserved_name", reservedBy: { kind: "cnpg", name: "Keeper" } })),
    ).toBe("the file does not match the export schema at databases.0.secret.reservedBy.name (invalid_format)");
  });

  it("reads a file that names a kind of an engine not in use as the one that reserves a Secret, beside its other rows", async () => {
    const reserved = database({
      resource: { metadata: { namespace: "team-a", name: "billing" } },
      secret: { name: "billing-app", problem: "reserved_name", reservedBy: { kind: "mongo", name: "keeper" } },
    });
    const file = document({ databases: [database(), mongoDatabase(), reserved] });
    await withCatalogInPlaceOf(
      () => fileCatalog,
      leavingOut(fileCatalog, "mongodb"),
      () => {
        const read = parse(file);
        if (!read.ok) throw new Error(read.reason);
        const [orders, catalog, billing] = read.value.databases;
        expect<unknown>(orders).toEqual(database());
        // The row of the engine itself keeps its names and no value of its Secret, as an unserved kind's does.
        expect(JSON.stringify(catalog)).not.toContain(PASSWORD);
        expect(catalog?.kind).toBe("mongo");
        expect(billing?.secret.reservedBy).toMatchObject({
          kind: { kind: "MongoDBCommunity", label: "MongoDB Community" },
          name: "keeper",
        });
      },
    );
  });

  it("reads the same row with one kind served and with none", async () => {
    const widgets = composeServerCatalog(
      [
        admittedFor(
          "acme-widgets",
          admittedManifest("acmewidgets", withResourceDiscovery({ connection: "acmeConnect", kinds: [GADGET_KIND] })),
          { bundled: true },
        ),
        admittedFor(
          "acme-idle",
          admittedManifest("acmeidle", withResourceDiscovery({ connection: "acmeConnect", kinds: [WIDGET_KIND] })),
          { bundled: true },
        ),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const row = {
      kind: "gadget",
      resource: { metadata: { namespace: "team-a", name: "orders" } },
      secret: { name: "orders-orders", problem: "reserved_name", reservedBy: { kind: "widget", name: "keeper" } },
    };
    for (const [catalog, by] of [
      [leavingOut(widgets, "acmeidle"), { kind: { kind: "Widget", label: "Acme Widget Operator" }, name: "keeper" }],
      // With no kind served every row keeps its names alone.
      [leavingOut(widgets, "acmeidle", "acmewidgets"), undefined],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one catalog is installed at a time.
      const read = await withCatalogInPlaceOf(
        () => fileCatalog,
        catalog,
        () => parse(document({ databases: [row] })),
      );
      if (!read.ok) throw new Error(read.reason);
      const reservedBy = read.value.databases[0]?.secret.reservedBy;
      if (by === undefined) expect(reservedBy).toBeUndefined();
      else expect(reservedBy).toMatchObject(by);
    }
  });

  // MongoDB Community names a user's Secret <name>-<db>-<user> after normalizing it, which discovery does not compute.
  it("name is absent exactly with unsupported_name", () => {
    const secret = (value: Record<string, unknown>) => document({ databases: [mongoDatabase({ secret: value })] });
    expect(parse(secret({ problem: "unsupported_name" })).ok).toBe(true);
    expect(refusal(secret({ name: "catalog-admin-appuser", problem: "unsupported_name" }))).toBe(
      "the file does not match the export schema at databases.0.secret (custom)",
    );
    expect(refusal(secret({ problem: "not_found" }))).toBe(
      "the file does not match the export schema at databases.0.secret (custom)",
    );
    expect(refusal(secret({ data: { username: "appuser" } }))).toBe(
      "the file does not match the export schema at databases.0.secret (custom)",
    );
  });

  it("names the first issue's path and code, counts the rest, and never quotes a value", () => {
    const reason = refusal(
      document({
        databases: [
          database({
            secret: { name: "orders-app", data: { username: "orders", password: `${PASSWORD}${"x".repeat(1024)}` } },
          }),
          database({ kind: "My-SQL" }),
        ],
      }),
    );
    expect(reason).toBe(
      "the file does not match the export schema at databases.0.secret.data.password (too_big) (and 1 more)",
    );
    expect(reason).not.toContain(PASSWORD);
  });

  it("names the top level when the document is not an object", () => {
    expect(refusal([])).toBe("the file does not match the export schema at the top level (invalid_type)");
  });

  it("refuses a namespace or a resource name that is not a Kubernetes name, so no host is built from one", () => {
    expect(refusal(document({ namespaces: [{ name: "Team_A", status: { ok: true } }] }))).toBe(
      "the file does not match the export schema at namespaces.0.name (invalid_format)",
    );
    expect(
      refusal(document({ databases: [database({ resource: { metadata: { namespace: "a.b", name: "orders" } } })] })),
    ).toBe("the file does not match the export schema at databases.0.resource.metadata.namespace (invalid_format)");
    expect(
      refusal(
        document({ databases: [database({ resource: { metadata: { namespace: "team-a", name: "orders/x" } } })] }),
      ),
    ).toBe("the file does not match the export schema at databases.0.resource.metadata.name (invalid_format)");
  });

  it("data and problem never together: refuses a Secret entry with both, or with neither", () => {
    expect(
      refusal(document({ databases: [database({ secret: { name: "orders-app", data: {}, problem: "not_found" } })] })),
    ).toBe("the file does not match the export schema at databases.0.secret (custom)");
    expect(refusal(document({ databases: [database({ secret: { name: "orders-app" } })] }))).toBe(
      "the file does not match the export schema at databases.0.secret (custom)",
    );
  });

  it("refuses more than 500 databases or 256 namespaces with one issue, before checking any element", () => {
    expect(refusal(document({ databases: Array.from({ length: 501 }, () => 0) }))).toBe(
      "the file does not match the export schema at databases (too_big)",
    );
    expect(refusal(document({ namespaces: Array.from({ length: 257 }, () => 0) }))).toBe(
      "the file does not match the export schema at namespaces (too_big)",
    );
  });

  it("refuses a status message over 512 characters", () => {
    expect(refusal(document({ status: { ok: false, code: "api_error", message: "m".repeat(513) } }))).toBe(
      "the file does not match the export schema at status.message (too_big)",
    );
  });

  /*
   * The schema repeats the exporter's bounds as literals (LIMITS in docker/discover-kubernetes.mjs): whatever the
   * exporter writes at its bound must parse here, and one past it must not.
   */
  describe("the exporter's bounds", () => {
    it("accepts as many databases and namespaces as the exporter writes, and refuses one more", () => {
      const databases = Array.from({ length: LIMITS.databases }, () => database());
      const namespaces = Array.from({ length: LIMITS.namespaces }, (_, index) => ({
        name: `n${index}`,
        status: { ok: true },
      }));
      expect(parse(document({ databases, namespaces })).ok).toBe(true);
      expect(parse(document({ databases: [...databases, database()] })).ok).toBe(false);
      expect(parse(document({ namespaces: [...namespaces, { name: "one-more", status: { ok: true } }] })).ok).toBe(
        false,
      );
    });

    it("accepts a value of the exporter's byte bound and a message of its length, and refuses longer ones", () => {
      const value = "v".repeat(LIMITS.valueBytes);
      const secret = (password: string) => ({ name: "orders-app", data: { username: "orders", password } });
      expect(parse(document({ databases: [database({ secret: secret(value) })] })).ok).toBe(true);
      expect(parse(document({ databases: [database({ secret: secret(`${value}v`) })] })).ok).toBe(false);
      const status = (message: string) => ({ ok: false, code: "api_error", message });
      expect(parse(document({ status: status("m".repeat(LIMITS.messageChars)) })).ok).toBe(true);
      expect(parse(document({ status: status("m".repeat(LIMITS.messageChars + 1)) })).ok).toBe(false);
    });

    it("reads a file of the exporter's size bound, and keeps exactly the keys the exporter's rows keep", () => {
      expect(LIMITS.exportBytes).toBeLessThanOrEqual(KUBERNETES_DISCOVERY_FILE_MAX_BYTES);
      expect(new Set(servedKeptKeys())).toEqual(
        new Set(["username", "password", "dbname", "port", "user", "host", "connectionString.standard"]),
      );
      const kept = new Set<string>();
      for (const row of declaredExporterRows<{ secretKeys: readonly string[] }>()) {
        for (const key of row.secretKeys) kept.add(key);
      }
      expect(kept).toEqual(new Set<string>(servedKeptKeys()));
    });
  });

  describe("before the first successful scan", () => {
    const first = { generatedAt: null, status: { ok: false, code: "api_error", message: "no answer yet" } };

    it("accepts an error status with no namespaces and no databases", () => {
      expect(parse(document({ ...first, namespaces: [], databases: [] })).ok).toBe(true);
    });

    it("refuses databases, namespaces or an ok status", () => {
      expect(refusal(document({ ...first, namespaces: [] }))).toBe(
        "the file does not match the export schema at databases (custom)",
      );
      expect(refusal(document({ ...first, databases: [] }))).toBe(
        "the file does not match the export schema at namespaces (custom)",
      );
      expect(refusal(document({ generatedAt: null, namespaces: [], databases: [] }))).toBe(
        "the file does not match the export schema at status (custom)",
      );
    });
  });
});
