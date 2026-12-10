/**
 * The corpus of the Kubernetes discovery census (tests/unit/seed/kubernetes-discovery-census.test.ts): named cases, each
 * either a cluster state the exporter scans through the fake API server (tests/helpers/kubernetes-discovery/fake-api.ts)
 * or export entries written as no exporter writes them, which Studio maps without a scan.
 *
 * The census records what the exporter asks the cluster, what it exports and what Studio maps each database to, so a
 * change that moves the per-kind facts of discovery out of core shows every difference it makes as a diff of the
 * recording. A case plants every object a kind's rule reads in one form of interest: each Secret tie, each Service and
 * Secret outcome, each odd field value, each user list form and each connection string form.
 *
 * Every value that stands for a password is generated at run time (PlantedValues), and the census writes each one as a
 * placeholder naming its label, so the recording holds no value a secret scanner could read as real and stays the same
 * from run to run. The golden cases keep the golden fixture's own fake values.
 */
import { randomUUID } from "node:crypto";
import { GOLDEN_CASES, goldenRow } from "../kubernetes-discovery-fixture";
import { type FakeDiscoveryApi, ownerReference, type ServiceShape, statusBody } from "./fake-api";

/** Values generated for one case, each written in the recording as the placeholder of its label. */
export class PlantedValues {
  private readonly byLabel = new Map<string, string>();

  /** The value of `label`: generated on its first use in the case, the same one after. */
  value(label: string): string {
    let value = this.byLabel.get(label);
    if (value === undefined) {
      value = `${label}-${randomUUID()}`;
      this.byLabel.set(label, value);
    }
    return value;
  }

  /** `text` with every generated value replaced by its placeholder, `<planted LABEL>`. */
  placeholders(text: string): string {
    let result = text;
    for (const [label, value] of this.byLabel) result = result.replaceAll(value, `<planted ${label}>`);
    return result;
  }
}

/** What a case plants into. */
export interface Planting {
  readonly api: FakeDiscoveryApi;
  readonly values: PlantedValues;
}

export interface CensusCase {
  readonly name: string;
  /** KUBERNETES_DISCOVERY_NAMESPACES the exporter runs with, and the namespaces of a crafted export. */
  readonly namespaces: string;
  /** KUBERNETES_DISCOVERY_KINDS the exporter runs with. */
  readonly kinds: string;
  /** Plants the case's objects in the fake API server, which the exporter then scans once. */
  readonly plant?: (planting: Planting) => void;
  /** Export entries no exporter writes, mapped without a scan: the exporter does not run. */
  readonly crafted?: (values: PlantedValues) => readonly unknown[];
  /** SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN while the entries are mapped; unset when absent. */
  readonly clusterDomain?: string;
  /** Whether the entries are mapped while no provider package is served. */
  readonly unserved?: boolean;
}

const NAMESPACE = "team-a";
const BASIC_AUTH = "kubernetes.io/basic-auth";
const OPAQUE = "Opaque";
/** The label each kind of the first family writes on the Secrets of its resource. */
const FAMILY_LABELS: Readonly<Record<string, string>> = {
  cnpg: "cnpg.io/cluster",
  edbpg: "k8s.enterprisedb.io/cluster",
};

type Resource = ReturnType<FakeDiscoveryApi["addResource"]>;

/** How a Secret is tied: to its resource by an ownerReference, by the family label, both, neither, or to another. */
type Ties = "both" | "owner" | "label" | "none" | "other";

interface PlantedSecret {
  readonly name: string;
  readonly data: Record<string, string | Buffer>;
  readonly type?: string;
  readonly ties?: Ties;
}

/** A Secret's metadata for `ties` to `resource`, whose family label is `label` when it has one. */
function tiesMetadata(ties: Ties, resource: Resource, label: string | undefined): Record<string, unknown> {
  const owner = { ownerReferences: [ownerReference(resource)] };
  const labelled = label === undefined ? {} : { labels: { [label]: resource.metadata.name } };
  switch (ties) {
    case "both":
      return { ...owner, ...labelled };
    case "owner":
      return owner;
    case "label":
      return labelled;
    case "none":
      return {};
    case "other":
      return {
        ownerReferences: [
          ownerReference({ ...resource, metadata: { ...resource.metadata, name: "other", uid: "uid-other" } }),
        ],
      };
  }
}

function plantSecret(api: FakeDiscoveryApi, resource: Resource, planted: PlantedSecret, label?: string): void {
  api.addSecret(
    resource.metadata.namespace,
    planted.name,
    planted.data,
    planted.type ?? OPAQUE,
    tiesMetadata(planted.ties ?? "owner", resource, label),
  );
}

/** A Service controlled by `resource`, with `selector` or none. */
function controlled(resource: Resource, selector: Record<string, string> | null): ServiceShape {
  return { selector, owners: [ownerReference(resource)] };
}

/** Puts a listed item without Kubernetes names into the kind's list of `namespace`. */
function plantNameless(api: FakeDiscoveryApi, slug: string, namespace: string): void {
  const list = api.kindResources(slug).get(namespace) ?? [];
  list.push({ apiVersion: "example/v1", kind: "Nameless", metadata: { namespace }, spec: {} });
  api.kindResources(slug).set(namespace, list);
}

/** A 403 refusal of `path`, as the API server answers a request the exporter's Role does not grant. */
function forbid(api: FakeDiscoveryApi, path: string): void {
  api.scripted.set(path, { status: 403, body: statusBody(403, "Forbidden", `${path} is forbidden`) });
}

interface FamilyOptions {
  readonly name?: string;
  readonly spec?: Record<string, unknown>;
  /** The read-write Service; "none" plants none, the default is a selector Service the resource controls. */
  readonly service?: ServiceShape | "none";
  /** The credential Secret; "none" plants none, the default is the operator's `<name>-app` Secret. */
  readonly secret?: Partial<PlantedSecret> | "none";
}

/** A resource of the first family's kind `slug` with its read-write Service and its credential Secret. */
function family(p: Planting, slug: string, options: FamilyOptions = {}): Resource {
  const name = options.name ?? "orders";
  const label = FAMILY_LABELS[slug];
  const resource = p.api.addResource(slug, NAMESPACE, name, options.spec ?? {});
  if (options.service !== "none") {
    p.api.addService(
      NAMESPACE,
      `${name}-rw`,
      options.service ?? controlled(resource, { [label]: name, [`${label.split("/")[0]}/instanceRole`]: "primary" }),
    );
  }
  if (options.secret !== "none") {
    plantSecret(
      p.api,
      resource,
      {
        name: `${name}-app`,
        type: BASIC_AUTH,
        ties: "both",
        data: familyData(p.values, name),
        ...options.secret,
      },
      label,
    );
  }
  return resource;
}

/** The keys the first family's operators write into a `<name>-app` Secret. */
function familyData(values: PlantedValues, name: string): Record<string, string> {
  const password = values.value(`${name}-password`);
  return {
    dbname: name,
    host: `${name}-rw`,
    password,
    port: "5432",
    uri: `postgresql://${name}:${password}@${name}-rw.${NAMESPACE}:5432/${name}`,
    user: name,
    username: name,
  };
}

/** `data` without `key`. */
function without(data: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(data).filter(([name]) => name !== key));
}

/** The initdb section that names a Secret the user supplied. */
function suppliedSpec(secretName: string): Record<string, unknown> {
  return { bootstrap: { initdb: { database: "orders", owner: "orders", secret: { name: secretName } } } };
}

/** A supplied Secret: the user and password only, of `type`, tied as `ties`. */
function supplied(values: PlantedValues, name: string, ties: Ties, type = BASIC_AUTH): Partial<PlantedSecret> {
  return {
    name,
    type,
    ties,
    data: {
      username: "orders",
      password: values.value("supplied-password"),
    },
  };
}

/** The spec of a resource that reserves `secretName` at `path` of the first family's six reserve paths. */
const FAMILY_RESERVE_PATHS: readonly (readonly [string, (secretName: string) => Record<string, unknown>])[] = [
  ["certificates.serverCASecret", (secret) => ({ certificates: { serverCASecret: secret } })],
  ["certificates.serverTLSSecret", (secret) => ({ certificates: { serverTLSSecret: secret } })],
  ["certificates.replicationTLSSecret", (secret) => ({ certificates: { replicationTLSSecret: secret } })],
  ["certificates.clientCASecret", (secret) => ({ certificates: { clientCASecret: secret } })],
  ["superuserSecret.name", (secret) => ({ superuserSecret: { name: secret } })],
  ["managed.roles[].passwordSecret.name", (secret) => ({ managed: { roles: [{ passwordSecret: { name: secret } }] } })],
];

function familyCases(slug: string): CensusCase[] {
  const one = (name: string, plant: (p: Planting) => void): CensusCase => ({
    name: `${slug}: ${name}`,
    namespaces: NAMESPACE,
    kinds: slug,
    plant,
  });
  const appData = (p: Planting) => familyData(p.values, "orders");
  const cases: CensusCase[] = [
    one("the operator's Secret", (p) => family(p, slug)),
    one("a supplied Secret tied to nothing", (p) =>
      family(p, slug, { spec: suppliedSpec("orders-owner"), secret: supplied(p.values, "orders-owner", "none") }),
    ),
    one("a supplied Secret owned by another resource", (p) =>
      family(p, slug, { spec: suppliedSpec("orders-owner"), secret: supplied(p.values, "orders-owner", "other") }),
    ),
    one("a supplied Secret of type Opaque", (p) =>
      family(p, slug, {
        spec: suppliedSpec("orders-owner"),
        secret: supplied(p.values, "orders-owner", "none", OPAQUE),
      }),
    ),
    one("a supplied Secret without a database", (p) =>
      family(p, slug, {
        spec: { bootstrap: { initdb: { secret: { name: "orders-owner" } } } },
        secret: supplied(p.values, "orders-owner", "none"),
      }),
    ),
    one("a Secret tied by label", (p) => family(p, slug, { secret: { ties: "label" } })),
    one("a Secret tied by ownerReference", (p) => family(p, slug, { secret: { ties: "owner" } })),
    one("an untied Secret", (p) => family(p, slug, { secret: { ties: "none" } })),
    one("an initdb database of a number", (p) => family(p, slug, { spec: { bootstrap: { initdb: { database: 5 } } } })),
    one("an initdb database of 64 characters", (p) =>
      family(p, slug, { spec: { bootstrap: { initdb: { database: "d".repeat(64) } } } }),
    ),
    one("an initdb database of 63 characters", (p) =>
      family(p, slug, { spec: { bootstrap: { initdb: { database: "d".repeat(63) } } } }),
    ),
    one("an initdb database of null", (p) => family(p, slug, { spec: { bootstrap: { initdb: { database: null } } } })),
    one("an initdb Secret name that is empty", (p) =>
      family(p, slug, { spec: { bootstrap: { initdb: { secret: { name: "" } } } } }),
    ),
    one("an initdb Secret name of null", (p) =>
      family(p, slug, { spec: { bootstrap: { initdb: { secret: { name: null } } } } }),
    ),
    one("an initdb Secret name of a number", (p) =>
      family(p, slug, { spec: { bootstrap: { initdb: { secret: { name: 7 } } } } }),
    ),
    one("an initdb Secret name that is no object name", (p) =>
      family(p, slug, { spec: suppliedSpec("Orders_Owner"), secret: "none" }),
    ),
    one("a resource without Kubernetes names beside one with them", (p) => {
      plantNameless(p.api, slug, NAMESPACE);
      family(p, slug);
    }),
    one("a Secret name with a reserved suffix", (p) =>
      family(p, slug, {
        spec: suppliedSpec("orders-superuser"),
        secret: supplied(p.values, "orders-superuser", "none"),
      }),
    ),
    ...FAMILY_RESERVE_PATHS.map(([path, spec]) =>
      one(`a Secret name another resource reserves at ${path}`, (p) => {
        family(p, slug, { spec: suppliedSpec("shared-login"), secret: supplied(p.values, "shared-login", "none") });
        family(p, slug, { name: "keeper", spec: spec("shared-login") });
      }),
    ),
    one("the Service is absent", (p) => family(p, slug, { service: "none" })),
    one("the Service is forbidden", (p) => {
      family(p, slug);
      forbid(p.api, `/api/v1/namespaces/${NAMESPACE}/services/orders-rw`);
    }),
    one("the Service is an ExternalName", (p) => family(p, slug, { service: { type: "ExternalName" } })),
    one("the Service has no selector and no controller", (p) => family(p, slug, { service: { selector: null } })),
    one("the Service has no selector and is controlled", (p) => {
      const resource = family(p, slug, { service: "none" });
      p.api.addService(NAMESPACE, "orders-rw", controlled(resource, null));
    }),
    one("the Service name is no Service name", (p) => family(p, slug, { name: "orders.v2" })),
    one("the Secret is absent", (p) => family(p, slug, { secret: "none" })),
    one("the Secret is forbidden", (p) => {
      family(p, slug);
      forbid(p.api, `/api/v1/namespaces/${NAMESPACE}/secrets/orders-app`);
    }),
    one("the Secret holds a key outside the set", (p) =>
      family(p, slug, { secret: { data: { ...appData(p), extra: "planted" } } }),
    ),
    ...["username", "password", "dbname", "port"].map((key) =>
      one(`the Secret has no ${key}`, (p) => family(p, slug, { secret: { data: without(appData(p), key) } })),
    ),
    one("the Secret holds an empty value", (p) =>
      family(p, slug, { secret: { data: { ...appData(p), username: "" } } }),
    ),
    one("the Secret holds a value over 1024 bytes", (p) =>
      family(p, slug, { secret: { data: { ...appData(p), dbname: "d".repeat(1025) } } }),
    ),
    one("the Secret holds a value that is not UTF-8", (p) =>
      family(p, slug, { secret: { data: { ...appData(p), dbname: Buffer.from([0xc3, 0x28]) } } }),
    ),
    ...["0", "65536", "port"].map((port) =>
      one(`the Secret's port is ${port}`, (p) => family(p, slug, { secret: { data: { ...appData(p), port } } })),
    ),
  ];
  return cases;
}

interface PerUserOptions {
  readonly name?: string;
  readonly spec?: Record<string, unknown>;
  readonly service?: ServiceShape | "none";
  /** The credential Secrets, each by its name; tied by an ownerReference unless it says otherwise. */
  readonly secrets?: (resource: Resource) => readonly PlantedSecret[];
}

/** The keys the per-user kind of the second family writes into a user's Secret. */
function pguserData(values: PlantedValues, name: string, user: string, host?: string): Record<string, string> {
  const password = values.value(`${user}-password`);
  const written = host ?? `${name}-primary.${NAMESPACE}.svc`;
  return {
    dbname: name,
    host: written,
    "jdbc-uri": `jdbc:postgresql://${written}:5432/${name}?password=${password}&user=${user}`,
    password,
    port: "5432",
    uri: `postgresql://${user}:${password}@${written}:5432/${name}`,
    user,
    verifier: "SCRAM-SHA-256$4096:planted-salt$planted-stored:planted-server",
  };
}

/** A resource of the `pgo` kind with its primary Service, which it controls, and its users' Secrets. */
function pguser(p: Planting, options: PerUserOptions = {}): Resource {
  const name = options.name ?? "analytics";
  const resource = p.api.addResource("pgo", NAMESPACE, name, options.spec ?? {});
  if (options.service !== "none") {
    p.api.addService(NAMESPACE, `${name}-primary`, options.service ?? controlled(resource, null));
  }
  const secrets = options.secrets?.(resource) ?? [
    { name: `${name}-pguser-${name}`, data: pguserData(p.values, name, name) },
  ];
  for (const secret of secrets) plantSecret(p.api, resource, secret);
  return resource;
}

function userSecret(p: Planting, user: string, data?: Record<string, string>): PlantedSecret {
  return { name: `analytics-pguser-${user}`, data: data ?? pguserData(p.values, "analytics", user) };
}

function pguserCases(): CensusCase[] {
  const one = (name: string, plant: (p: Planting) => void): CensusCase => ({
    name: `pgo: ${name}`,
    namespaces: NAMESPACE,
    kinds: "pgo",
    plant,
  });
  const users = (...names: string[]) => names.map((name) => ({ name, databases: ["analytics"] }));
  const defaultData = (p: Planting) => pguserData(p.values, "analytics", "analytics");
  return [
    one("the default user", (p) => pguser(p)),
    one("an empty user list", (p) => pguser(p, { spec: { users: [] } })),
    one("two users", (p) =>
      pguser(p, {
        spec: { users: users("alice", "bob") },
        secrets: () => [userSecret(p, "alice"), userSecret(p, "bob")],
      }),
    ),
    one("a user with no database", (p) =>
      pguser(p, { spec: { users: [{ name: "alice" }] }, secrets: () => [userSecret(p, "alice")] }),
    ),
    one("a user name that is no label beside one that is", (p) =>
      pguser(p, { spec: { users: users("Alice_1", "alice") }, secrets: () => [userSecret(p, "alice")] }),
    ),
    one("a user list that is no list", (p) => pguser(p, { spec: { users: "alice" } })),
    one("a null user beside a user", (p) =>
      pguser(p, { spec: { users: [null, ...users("alice")] }, secrets: () => [userSecret(p, "alice")] }),
    ),
    one("a Secret whose user is another", (p) =>
      pguser(p, {
        secrets: () => [userSecret(p, "analytics", { ...defaultData(p), user: "mallory" })],
      }),
    ),
    one("a host in the cluster domain", (p) =>
      pguser(p, {
        secrets: () => [
          userSecret(
            p,
            "analytics",
            pguserData(p.values, "analytics", "analytics", `analytics-primary.${NAMESPACE}.svc.cluster.local`),
          ),
        ],
      }),
    ),
    one("a host of another name", (p) =>
      pguser(p, {
        secrets: () => [
          userSecret(p, "analytics", pguserData(p.values, "analytics", "analytics", `other-primary.${NAMESPACE}.svc`)),
        ],
      }),
    ),
    one("no host", (p) => pguser(p, { secrets: () => [userSecret(p, "analytics", without(defaultData(p), "host"))] })),
    one("the pooler keys present", (p) =>
      pguser(p, {
        secrets: () => [
          userSecret(p, "analytics", {
            ...defaultData(p),
            "pgbouncer-host": `analytics-pgbouncer.${NAMESPACE}.svc`,
            "pgbouncer-port": "5432",
            "pgbouncer-uri": "postgresql://analytics-pgbouncer:5432/analytics",
            "pgbouncer-jdbc-uri": "jdbc:postgresql://analytics-pgbouncer:5432/analytics",
          }),
        ],
      }),
    ),
    one("a port of text", (p) =>
      pguser(p, { secrets: () => [userSecret(p, "analytics", { ...defaultData(p), port: "port" })] }),
    ),
    one("an unowned Secret", (p) => pguser(p, { secrets: () => [{ ...userSecret(p, "analytics"), ties: "none" }] })),
    one("the Service has no selector and no controller", (p) => pguser(p, { service: { selector: null } })),
    ...["customTLSSecret", "customReplicationTLSSecret"].map((field) =>
      one(`a Secret name another resource reserves at ${field}.name`, (p) => {
        pguser(p);
        pguser(p, {
          name: "keeper",
          spec: { [field]: { name: "analytics-pguser-analytics" } },
          secrets: () => [{ name: "keeper-pguser-keeper", data: pguserData(p.values, "keeper", "keeper") }],
        });
      }),
    ),
  ];
}

/** A user of the `mongo` kind as the resource lists it. */
function mongoUser(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "appuser",
    db: "admin",
    passwordSecretRef: { name: "appuser-password" },
    roles: [{ name: "readWrite", db: "catalog" }],
    scramCredentialsSecretName: "appuser-scram",
    ...overrides,
  };
}

/** The standard connection string of one member, `<name>-<ordinal>.<service>.<namespace>.svc.cluster.local:27017`. */
function memberUri(user: string, password: string, hosts: string, database = "admin"): string {
  return `mongodb://${user}:${password}@${hosts}/${database}?replicaSet=catalog&ssl=false`;
}

function member(ordinal: string, service = "catalog-svc", name = "catalog", port = ":27017"): string {
  return `${name}-${ordinal}.${service}.${NAMESPACE}.svc.cluster.local${port}`;
}

/** The keys a user's connection string Secret holds, with `uri` as its standard connection string. */
function mongoData(values: PlantedValues, user = "appuser", uri?: string): Record<string, string> {
  const password = values.value(`${user}-password`);
  return {
    "connectionString.standard": uri ?? memberUri(user, password, member("0")),
    "connectionString.standardSrv": `mongodb+srv://${user}:${password}@catalog-svc.${NAMESPACE}.svc.cluster.local/admin`,
    password,
    username: user,
  };
}

/** A resource of the `mongo` kind with its Service, which it controls, and its users' Secrets. */
function mongo(p: Planting, options: PerUserOptions & { readonly serviceName?: string } = {}): Resource {
  const name = options.name ?? "catalog";
  const resource = p.api.addResource(
    "mongo",
    NAMESPACE,
    name,
    options.spec ?? { members: 1, type: "ReplicaSet", users: [mongoUser()] },
  );
  const serviceName = options.serviceName ?? `${name}-svc`;
  if (options.service !== "none") {
    p.api.addService(NAMESPACE, serviceName, options.service ?? controlled(resource, { app: serviceName }));
  }
  const secrets = options.secrets?.(resource) ?? [{ name: `${name}-admin-appuser`, data: mongoData(p.values) }];
  for (const secret of secrets) plantSecret(p.api, resource, secret);
  return resource;
}

function mongoCases(): CensusCase[] {
  const one = (name: string, plant: (p: Planting) => void): CensusCase => ({
    name: `mongo: ${name}`,
    namespaces: NAMESPACE,
    kinds: "mongo",
    plant,
  });
  const spec = (users: readonly unknown[], more: Record<string, unknown> = {}) => ({ members: 1, users, ...more });
  /** The default user with `uri` as its standard connection string, the password the planted one. */
  const withUri = (name: string, uri: (password: string) => string): CensusCase =>
    one(name, (p) =>
      mongo(p, {
        secrets: () => [
          {
            name: "catalog-admin-appuser",
            data: mongoData(p.values, "appuser", uri(p.values.value("appuser-password"))),
          },
        ],
      }),
    );
  const tls = (enabled: unknown) => (p: Planting) =>
    mongo(p, { spec: spec([mongoUser()], { security: { tls: { enabled } } }) });
  return [
    one("one user", (p) => mongo(p)),
    one("no user list", (p) => mongo(p, { spec: { members: 1 } })),
    one("two users", (p) =>
      mongo(p, {
        spec: spec([mongoUser(), mongoUser({ name: "reporter" })]),
        secrets: () => [
          { name: "catalog-admin-appuser", data: mongoData(p.values) },
          {
            name: "catalog-admin-reporter",
            data: mongoData(
              p.values,
              "reporter",
              memberUri("reporter", p.values.value("reporter-password"), member("0")),
            ),
          },
        ],
      }),
    ),
    one("a named connection string Secret", (p) =>
      mongo(p, {
        spec: spec([mongoUser({ connectionStringSecretName: "catalog-login" })]),
        secrets: () => [{ name: "catalog-login", data: mongoData(p.values) }],
      }),
    ),
    ...(
      [
        ["the resource's", NAMESPACE],
        ["another", "team-b"],
        ["null", null],
      ] as const
    ).map(([label, namespace]) =>
      one(`a connection string Secret namespace that is ${label}`, (p) =>
        mongo(p, { spec: spec([mongoUser({ connectionStringSecretNamespace: namespace })]) }),
      ),
    ),
    one("a computed Secret name that needs normalization", (p) =>
      mongo(p, { spec: spec([mongoUser({ name: "App_User" })]), secrets: () => [] }),
    ),
    one("a user database", (p) =>
      mongo(p, {
        spec: spec([mongoUser({ db: "shop" })]),
        secrets: () => [
          {
            name: "catalog-shop-appuser",
            data: mongoData(
              p.values,
              "appuser",
              memberUri("appuser", p.values.value("appuser-password"), member("0"), "shop"),
            ),
          },
        ],
      }),
    ),
    one("no user database", (p) => mongo(p, { spec: spec([mongoUser({ db: undefined })]) })),
    one("roles with admin first", (p) =>
      mongo(p, {
        spec: spec([
          mongoUser({
            roles: [
              { name: "clusterMonitor", db: "admin" },
              { name: "readWrite", db: "shop" },
            ],
          }),
        ]),
      }),
    ),
    one("only admin roles", (p) => mongo(p, { spec: spec([mongoUser({ roles: [{ name: "root", db: "admin" }] })]) })),
    one("70 roles", (p) =>
      mongo(p, {
        spec: spec([mongoUser({ roles: Array.from({ length: 70 }, (_, i) => ({ name: "read", db: `db${i}` })) })]),
      }),
    ),
    one("a role with a bad database name beside a good user", (p) =>
      mongo(p, {
        spec: spec([mongoUser({ name: "broken", roles: [{ name: "read", db: "bad db" }] }), mongoUser()]),
      }),
    ),
    one("roles that are no list", (p) => mongo(p, { spec: spec([mongoUser({ roles: "readWrite" })]) })),
    one("a user list that is no list", (p) => mongo(p, { spec: { members: 1, users: "appuser" } })),
    one("TLS on", tls(true)),
    one("TLS off", tls(false)),
    one("TLS of text", tls("yes")),
    one("a valid Service name override", (p) =>
      mongo(p, {
        spec: spec([mongoUser()], { statefulSet: { spec: { serviceName: "catalog-headless" } } }),
        serviceName: "catalog-headless",
        secrets: () => [
          {
            name: "catalog-admin-appuser",
            data: mongoData(
              p.values,
              "appuser",
              memberUri("appuser", p.values.value("appuser-password"), member("0", "catalog-headless")),
            ),
          },
        ],
      }),
    ),
    one("an invalid Service name override", (p) =>
      mongo(p, {
        spec: spec([mongoUser(), mongoUser({ name: "reporter" })], {
          statefulSet: { spec: { serviceName: "Catalog_Svc" } },
        }),
        service: "none",
      }),
    ),
    withUri("a connection string with two hosts", (pw) => memberUri("appuser", pw, `${member("1")},${member("0")}`)),
    withUri("a connection string without a port", (pw) =>
      memberUri("appuser", pw, member("0", "catalog-svc", "catalog", "")),
    ),
    withUri("a connection string whose credential holds an at sign", (pw) =>
      memberUri("appuser", `${pw}@tail`, member("0")),
    ),
    withUri(
      "a connection string with other options",
      (pw) => `mongodb://appuser:${pw}@${member("0")}/admin?authSource=other&tls=true&replicaSet=elsewhere`,
    ),
    withUri("a connection string with a short host", (pw) =>
      memberUri("appuser", pw, `catalog-0.catalog-svc.${NAMESPACE}.svc:27017`),
    ),
    withUri(
      "a connection string of the SRV scheme",
      (pw) => `mongodb+srv://appuser:${pw}@catalog-svc.${NAMESPACE}.svc.cluster.local/admin`,
    ),
    withUri("a connection string without hosts", (pw) => `mongodb://appuser:${pw}@/admin`),
    withUri("a connection string with a host outside the Service", (pw) =>
      memberUri("appuser", pw, `catalog-0.other-svc.${NAMESPACE}.svc.cluster.local:27017`),
    ),
    withUri("a connection string with the ordinal 01", (pw) => memberUri("appuser", pw, member("01"))),
    withUri("a connection string with the port 0", (pw) =>
      memberUri("appuser", pw, member("0", "catalog-svc", "catalog", ":0")),
    ),
    withUri("a connection string with the port 70000", (pw) =>
      memberUri("appuser", pw, member("0", "catalog-svc", "catalog", ":70000")),
    ),
    one("a username that is another", (p) =>
      mongo(p, {
        secrets: () => [{ name: "catalog-admin-appuser", data: { ...mongoData(p.values), username: "mallory" } }],
      }),
    ),
    one("a resource name with a dot under a Service name override", (p) =>
      mongo(p, {
        name: "catalog.v2",
        spec: spec([mongoUser({ connectionStringSecretName: "catalog-login" })], {
          statefulSet: { spec: { serviceName: "db-svc" } },
        }),
        serviceName: "db-svc",
        secrets: () => [
          {
            name: "catalog-login",
            data: mongoData(
              p.values,
              "appuser",
              memberUri("appuser", p.values.value("appuser-password"), member("0", "db-svc", "catalog.v2")),
            ),
          },
        ],
      }),
    ),
    one("a member label over 63 characters", (p) => {
      const name = `catalog-${"x".repeat(52)}`;
      mongo(p, {
        name,
        spec: spec([mongoUser()], { statefulSet: { spec: { serviceName: "db-svc" } } }),
        serviceName: "db-svc",
        secrets: () => [
          {
            name: `${name}-admin-appuser`,
            data: mongoData(
              p.values,
              "appuser",
              memberUri("appuser", p.values.value("appuser-password"), member("1000", "db-svc", name)),
            ),
          },
        ],
      });
    }),
    one("a Secret name another resource reserves at security.tls.certificateKeySecretRef.name", (p) => {
      mongo(p);
      mongo(p, {
        name: "keeper",
        spec: spec([mongoUser()], {
          security: { tls: { enabled: true, certificateKeySecretRef: { name: "catalog-admin-appuser" } } },
        }),
        secrets: () => [
          {
            name: "keeper-admin-appuser",
            data: mongoData(
              p.values,
              "appuser",
              memberUri("appuser", p.values.value("appuser-password"), member("0", "keeper-svc", "keeper")),
            ),
          },
        ],
      });
    }),
  ];
}

/** The golden fixture's namespaces, in their cases' order, and every kind. */
const GOLDEN_NAMESPACES = [...new Set(GOLDEN_CASES.map((c) => c.resource.metadata.namespace))].join(",");
const ALL_KINDS = "cnpg,edbpg,pgo,mongo";

function plantGolden(p: Planting): void {
  for (const c of GOLDEN_CASES) p.api.addGoldenCase(c);
}

/** A cluster domain of 240 characters, so every host built in it is over 253. */
const LONG_CLUSTER_DOMAIN = ["d".repeat(63), "d".repeat(63), "d".repeat(63), "d".repeat(48)].join(".");

function goldenCases(): CensusCase[] {
  const alone = GOLDEN_CASES.map(
    (c, index): CensusCase => ({
      name: `golden case ${index + 1} alone`,
      namespaces: c.resource.metadata.namespace,
      kinds: goldenRow(c).slug,
      plant: (p) => p.api.addGoldenCase(c),
    }),
  );
  const mixed = { namespaces: GOLDEN_NAMESPACES, kinds: ALL_KINDS, plant: plantGolden };
  return [
    ...alone,
    { name: "mixed kinds", ...mixed },
    { name: "mixed kinds under the cluster domain corp.example", ...mixed, clusterDomain: "corp.example" },
    { name: "mixed kinds under an invalid cluster domain", ...mixed, clusterDomain: "Corp_Example" },
    { name: "mixed kinds under a cluster domain of 240 characters", ...mixed, clusterDomain: LONG_CLUSTER_DOMAIN },
    { name: "mixed kinds while no provider package is served", ...mixed, unserved: true },
  ];
}

function namespaceCases(): CensusCase[] {
  return [
    {
      name: "one namespace answers 403 and one kind answers 404",
      namespaces: "team-a,team-b,team-c",
      kinds: "cnpg,pgo",
      plant: (p) => {
        p.api.forbiddenNamespaces.add("team-b");
        p.api.scripted.set("/apis/postgres-operator.crunchydata.com/v1beta1/namespaces/team-a/postgresclusters", {
          status: 404,
          body: statusBody(404, "NotFound", "the server could not find the requested resource"),
        });
        for (const namespace of ["team-a", "team-c"]) {
          p.api.addCluster(namespace, "orders");
          p.api.addAppSecret(namespace, "orders", familyData(p.values, "orders"));
        }
      },
    },
  ];
}

/**
 * Entries whose Secret lacks a key the exporter requires, or names another Secret than the kind's rule: an exporter
 * that checks its keys never writes one, so these reach the mapping's own refusals.
 */
function craftedCases(): CensusCase[] {
  const metadata = (name: string) => ({ namespace: NAMESPACE, name });
  const familyEntry = (data: Record<string, string>, name = "orders-app") => ({
    kind: "cnpg",
    resource: { metadata: metadata("orders") },
    secret: { name, data },
  });
  const familyKept = (values: PlantedValues) => ({
    username: "orders",
    password: values.value("orders-password"),
    dbname: "orders",
    port: "5432",
  });
  const pguserKept = (values: PlantedValues) => ({
    user: "analytics",
    password: values.value("analytics-password"),
    host: `analytics-primary.${NAMESPACE}.svc`,
    port: "5432",
    dbname: "analytics",
  });
  const mongoKept = (values: PlantedValues) => ({
    "connectionString.standard": memberUri("appuser", values.value("appuser-password"), member("0")),
    username: "appuser",
    password: values.value("appuser-password"),
  });
  return [
    {
      name: "crafted entries without a key the exporter requires",
      namespaces: NAMESPACE,
      kinds: ALL_KINDS,
      crafted: (values) => [
        ...["username", "password", "dbname"].map((key) => familyEntry(without(familyKept(values), key))),
        ...["user", "host"].map((key) => ({
          kind: "pgo",
          resource: { metadata: metadata("analytics") },
          secret: { name: "analytics-pguser-analytics", data: without(pguserKept(values), key) },
        })),
        {
          kind: "mongo",
          resource: {
            metadata: metadata("catalog"),
            spec: { users: [{ name: "appuser", db: "admin", roles: [{ db: "catalog" }] }] },
          },
          secret: {
            name: "catalog-admin-appuser",
            data: without(mongoKept(values), "connectionString.standard"),
          },
        },
      ],
    },
    {
      name: "a crafted entry naming another Secret than the kind's rule",
      namespaces: NAMESPACE,
      kinds: "cnpg",
      crafted: (values) => [familyEntry(familyKept(values), "orders-other")],
    },
  ];
}

/** Every case of the census, in the recording's order. */
export const CENSUS_CASES: readonly CensusCase[] = [
  ...goldenCases(),
  ...familyCases("cnpg"),
  ...familyCases("edbpg"),
  ...pguserCases(),
  ...mongoCases(),
  ...namespaceCases(),
  ...craftedCases(),
];
