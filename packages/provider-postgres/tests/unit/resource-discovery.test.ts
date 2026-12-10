/**
 * PostgreSQL's resource discovery: the manifest states the three operator kinds a cluster's discovery export lists
 * (CloudNativePG, EDB Postgres for Kubernetes and Crunchy PGO) with their refusals, and `resourceConnection` in
 * src/resource-discovery.ts builds a listed row's connection from what Studio hands it. The cases are the `fields`
 * cases of Studio's mapping (tests/unit/seed/kubernetes-discovery-contract.test.ts, the "mapKubernetesDatabase", "the
 * CloudNativePG family" and "the Crunchy PGO row" sections), each restated as the answer the function gives, and each
 * refusal as the sentence Studio shows for it; every password is generated per case.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkFunctionAnswer, type DiscoveredResource, type ResourceConnection } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { POSTGRES_FUNCTIONS } from "../../src/overlay";
import { resourceConnection } from "../../src/resource-discovery";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

const SLOT = "/resourceDiscovery/connection";
const ordersUser = "orders";
const billingOwner = "billing_owner";
const shortUser = "u";
const analystUser = "analyst";
const reporterUser = "reporter";

/** The kind the manifest declares under `slug`. */
function declaredKind(slug: string) {
  const kind = engine?.resourceDiscovery?.kinds.find((declared) => declared.slug === slug);
  if (kind === undefined) throw new Error(`the manifest declares no kind ${slug}`);
  return kind;
}

/** A row as Studio hands it, frozen: `orders` in team-a under CloudNativePG unless `over` says otherwise. */
function resource(over: Partial<DiscoveredResource> = {}): DiscoveredResource {
  const name = over.name ?? "orders";
  const namespace = over.namespace ?? "team-a";
  return Object.freeze({
    kind: "cnpg",
    namespace,
    name,
    user: null,
    values: Object.freeze({}),
    supplied: false,
    secret: Object.freeze({}),
    service: `${name}-rw.${namespace}.svc`,
    clusterDomain: "cluster.local",
    ...over,
  });
}

/**
 * The answer for `handed`, held to the SDK's answer form and to what Studio's reader holds it to: a missing key the
 * kind keeps, a refusal the engine declares.
 */
function answered(handed: DiscoveredResource): ResourceConnection {
  const answer = resourceConnection(handed);
  expect(checkFunctionAnswer(SLOT, answer, [handed])).toEqual({ kind: "read", answer });
  if (answer.kind === "missing") expect(declaredKind(handed.kind).secret.kept).toContain(answer.key);
  if (answer.kind === "refused") {
    expect(engine?.resourceDiscovery?.refusals?.map((refusal) => refusal.id)).toContain(answer.id);
  }
  if (answer.kind === "connection") {
    for (const field of Object.keys(answer.fields)) expect(engine?.connection.fields).toContain(field);
  }
  return answer;
}

/** The sentence Studio shows for a refused or missing answer, its slots filled from the row's names. */
function reasonOf(handed: DiscoveredResource, secret: string): string {
  const answer = answered(handed);
  if (answer.kind === "missing") return `the credential Secret ${secret} has no ${answer.key}`;
  if (answer.kind === "connection") throw new Error("the row was connected");
  const sentence = engine?.resourceDiscovery?.refusals?.find((refusal) => refusal.id === answer.id)?.sentence ?? "";
  const slots: Record<string, string> = {
    secret,
    user: handed.user ?? "",
    service: handed.service,
    name: handed.name,
    namespace: handed.namespace,
  };
  return sentence.replace(/\{([a-z]+)\}/g, (_, slot: string) => slots[slot] ?? "");
}

/** The CloudNativePG family's operator-written Secret, with a generated password. */
function appSecret(password: string): Record<string, string> {
  return { username: ordersUser, password, dbname: "orders", port: "5432" };
}

/** `data` without `key`. */
function without(data: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(data).filter(([name]) => name !== key));
}

describe("PostgreSQL's resource discovery", () => {
  test("the manifest states the CloudNativePG family and Crunchy PGO, its refusals, and the function its table serves", () => {
    const cnpgFamily = (slug: string, label: string, group: string, ownerLabel: string) => ({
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
    });
    const declared: unknown = engine?.resourceDiscovery;
    expect(declared).toEqual({
      connection: "resourceConnection",
      kinds: [
        cnpgFamily("cnpg", "CloudNativePG", "postgresql.cnpg.io", "cnpg.io/cluster"),
        cnpgFamily(
          "edbpg",
          "EDB Postgres for Kubernetes",
          "postgresql.k8s.enterprisedb.io",
          "k8s.enterprisedb.io/cluster",
        ),
        {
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
      ],
      refusals: [
        { id: "user", sentence: "the credential Secret {secret} holds a user other than {user}" },
        { id: "host", sentence: "the credential Secret {secret} holds a host other than {service}" },
        { id: "port", sentence: "the credential Secret {secret} has no valid port" },
      ],
    });
    expect(POSTGRES_FUNCTIONS.postgres.resourceConnection).toBe(resourceConnection);
    expect(record.functions?.postgres?.resourceConnection).toBe(resourceConnection);
  });
});

describe("the CloudNativePG family", () => {
  test("maps a Cluster's <name>-app Secret: user, password, database and port from the Secret", () => {
    const password = randomUUID();
    for (const kind of ["cnpg", "edbpg"]) {
      expect(answered(resource({ kind, secret: appSecret(password) }))).toEqual({
        kind: "connection",
        fields: { user: ordersUser, password, database: "orders" },
        port: 5432,
      });
    }
  });

  test("takes the port the <name>-app Secret names", () => {
    const password = randomUUID();
    expect(answered(resource({ secret: { ...appSecret(password), port: "6432" } }))).toMatchObject({ port: 6432 });
  });

  test("maps a user-supplied initdb Secret: the database from initdb, else app, and no port", () => {
    const password = randomUUID();
    // A dbname or port in a Secret the user supplied is not the contract's, so it is not read.
    const supplied = (values: Record<string, string>) =>
      resource({
        name: "billing-db",
        namespace: "prod",
        values: Object.freeze({ supplied: "billing-owner", ...values }),
        supplied: true,
        secret: { username: billingOwner, password, dbname: "other", port: "1" },
      });
    expect(answered(supplied({ database: "billing" }))).toEqual({
      kind: "connection",
      fields: { user: billingOwner, password, database: "billing" },
    });
    expect(answered(supplied({}))).toEqual({
      kind: "connection",
      fields: { user: billingOwner, password, database: "app" },
    });
    expect(engine?.connection.defaults?.port).toBe(5432);
  });

  test("skips a Secret without a username, a password, or, for <name>-app, a dbname or a valid port", () => {
    const full = appSecret(randomUUID());
    const reason = (secret: Record<string, string>) => reasonOf(resource({ secret }), "orders-app");
    expect(reason(without(full, "username"))).toBe("the credential Secret orders-app has no username");
    expect(reason(without(full, "password"))).toBe("the credential Secret orders-app has no password");
    expect(reason(without(full, "dbname"))).toBe("the credential Secret orders-app has no dbname");
    for (const secret of [without(full, "port"), { ...full, port: "0" }, { ...full, port: "65536" }]) {
      expect(reason(secret)).toBe("the credential Secret orders-app has no valid port");
    }
    for (const port of ["54 32", "054321", "-1", "5432.0", "x"]) {
      expect(reason({ ...full, port })).toBe("the credential Secret orders-app has no valid port");
    }
  });

  test("a user-supplied Secret still needs its username and password, and nothing else", () => {
    const password = randomUUID();
    const supplied = (secret: Record<string, string>) =>
      resource({ values: Object.freeze({ supplied: "orders-owner" }), supplied: true, secret });
    expect(reasonOf(supplied({ password }), "orders-owner")).toBe("the credential Secret orders-owner has no username");
    expect(reasonOf(supplied({ username: "u" }), "orders-owner")).toBe(
      "the credential Secret orders-owner has no password",
    );
    expect(answered(supplied({ username: shortUser, password }))).toMatchObject({ kind: "connection" });
  });

  test("EDB answers exactly as CloudNativePG", () => {
    const secrets = [appSecret(randomUUID()), { ...appSecret(randomUUID()), port: "0" }, { username: "u" }];
    for (const secret of secrets) {
      expect(resourceConnection(resource({ kind: "edbpg", secret }))).toEqual(
        resourceConnection(resource({ kind: "cnpg", secret })),
      );
    }
  });

  test("a host key in the Secret is never read, so no answer names a host", () => {
    for (const host of ["orders-rw", "orders-rw.team-a.svc", "evil.example.com"]) {
      const answer = answered(resource({ secret: { ...appSecret(randomUUID()), host } }));
      expect(JSON.stringify(answer)).not.toContain(host);
    }
  });
});

describe("the Crunchy PGO row", () => {
  /** A PGO row of `analytics` in team-b for `user`, its Secret holding `secret` over the operator's own keys. */
  function pgo(user = "analyst", secret: Record<string, string> = {}, name = "analytics", clusterDomain?: string) {
    return resource({
      kind: "pgo",
      namespace: "team-b",
      name,
      user,
      service: `${name}-primary.team-b.svc`,
      ...(clusterDomain === undefined ? {} : { clusterDomain }),
      secret: {
        user,
        password: secret.password ?? randomUUID(),
        host: `${name}-primary.team-b.svc`,
        port: "5432",
        dbname: name,
        ...secret,
      },
    });
  }

  test("one row per spec.users entry: user, password, database and port from the Secret", () => {
    const password = randomUUID();
    expect(answered(pgo("analyst", { password }))).toEqual({
      kind: "connection",
      fields: { user: analystUser, password, database: "analytics" },
      port: 5432,
    });
    expect(answered(pgo(reporterUser, { password }))).toMatchObject({ fields: { user: reporterUser } });
  });

  test("the default user is <name>, as Studio hands it", () => {
    expect(answered(pgo("metrics", {}, "metrics"))).toMatchObject({
      kind: "connection",
      fields: { user: "metrics", database: "metrics" },
    });
  });

  test("a host other than <name>-primary.<ns>.svc is refused without echoing it", () => {
    const forged = [
      "evil.example.com",
      "analytics-primary",
      "analytics-primary.team-a.svc",
      "metrics-primary.team-b.svc",
      "analytics-primary.team-b.svc.cluster.local.",
      "ANALYTICS-PRIMARY.team-b.svc",
      "analytics-replicas.team-b.svc",
      "analytics-primary.team-b.svc.corp.internal",
      "10.0.0.5",
    ];
    // The reason is one fixed text whatever the Secret holds, so it echoes none of it.
    for (const host of forged) {
      expect(reasonOf(pgo("analyst", { host }), "analytics-pguser-analyst")).toBe(
        "the credential Secret analytics-pguser-analyst holds a host other than analytics-primary.team-b.svc",
      );
    }
    const handed = pgo("analyst");
    expect(reasonOf(resource({ ...handed, secret: without(handed.secret, "host") }), "analytics-pguser-analyst")).toBe(
      "the credential Secret analytics-pguser-analyst has no host",
    );
  });

  test("a host of <name>-primary.<ns>.svc or that name in the cluster domain is accepted, and never answered", () => {
    for (const host of ["analytics-primary.team-b.svc", "analytics-primary.team-b.svc.cluster.local"]) {
      const answer = answered(pgo("analyst", { host }));
      expect(answer).toMatchObject({ kind: "connection" });
      expect(JSON.stringify(answer)).not.toContain("primary");
    }
    for (const host of ["analytics-primary.team-b.svc", "analytics-primary.team-b.svc.corp.internal"]) {
      expect(answered(pgo("analyst", { host }, "analytics", "corp.internal"))).toMatchObject({ kind: "connection" });
    }
    expect(
      reasonOf(
        pgo("analyst", { host: "analytics-primary.team-b.svc.cluster.local" }, "analytics", "corp.internal"),
        "analytics-pguser-analyst",
      ),
    ).toBe("the credential Secret analytics-pguser-analyst holds a host other than analytics-primary.team-b.svc");
  });

  test("a Secret without dbname is refused with its reason and never given a database", () => {
    const handed = pgo("analyst");
    expect(answered(resource({ ...handed, secret: without(handed.secret, "dbname") }))).toEqual({
      kind: "missing",
      key: "dbname",
    });
  });

  test("a user other than the row's is refused", () => {
    for (const user of ["reporter", "postgres", "ANALYST", "analyst "]) {
      expect(reasonOf(pgo("analyst", { user }), "analytics-pguser-analyst")).toBe(
        "the credential Secret analytics-pguser-analyst holds a user other than analyst",
      );
    }
    const handed = pgo("analyst");
    expect(reasonOf(resource({ ...handed, secret: without(handed.secret, "user") }), "analytics-pguser-analyst")).toBe(
      "the credential Secret analytics-pguser-analyst has no user",
    );
  });

  test("refuses a Secret without a password or a valid port", () => {
    const handed = pgo("analyst");
    const reason = (secret: Record<string, string>) =>
      reasonOf(resource({ ...handed, secret }), "analytics-pguser-analyst");
    expect(reason(without(handed.secret, "password"))).toBe(
      "the credential Secret analytics-pguser-analyst has no password",
    );
    for (const secret of [
      without(handed.secret, "port"),
      { ...handed.secret, port: "0" },
      { ...handed.secret, port: "65536" },
      { ...handed.secret, port: "x" },
    ]) {
      expect(reason(secret)).toBe("the credential Secret analytics-pguser-analyst has no valid port");
    }
  });

  test("checks the Secret in main's order: user, password, host, port, then dbname", () => {
    const reason = (secret: Record<string, string>) => answered(resource({ ...pgo("analyst"), secret }));
    expect(reason({})).toEqual({ kind: "missing", key: "user" });
    expect(reason({ user: "other" })).toEqual({ kind: "refused", id: "user" });
    expect(reason({ user: analystUser })).toEqual({ kind: "missing", key: "password" });
    expect(reason({ user: analystUser, password: randomUUID() })).toEqual({ kind: "missing", key: "host" });
    expect(reason({ user: analystUser, password: randomUUID(), host: "x" })).toEqual({ kind: "refused", id: "host" });
    expect(reason({ user: analystUser, password: randomUUID(), host: "analytics-primary.team-b.svc" })).toEqual({
      kind: "refused",
      id: "port",
    });
  });
});
