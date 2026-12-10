/**
 * MongoDB's resource discovery: the manifest states the MongoDB Community kind a cluster's discovery export lists, with
 * its refusals, and `resourceConnection` in src/resource-discovery.ts builds a listed user's connection from what
 * Studio hands it. The cases are the `fields` cases of Studio's mapping (tests/unit/seed/kubernetes-discovery-contract.test.ts,
 * "the MongoDB Community row"), each restated as the answer the function gives, and each refusal as the sentence
 * Studio shows for it; every password is generated per case.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkFunctionAnswer, type DiscoveredResource, type ResourceConnection } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MONGODB_FUNCTIONS } from "../../src/functions";
import record from "../../src/index";
import { resourceConnection } from "../../src/resource-discovery";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

const SLOT = "/resourceDiscovery/connection";
const STORED_NAME = "catalog-admin-appuser";
const appUser = "appuser";
const HOST_0 = "catalog-0.catalog-svc.team-m.svc.cluster.local";

/**
 * A row as Studio hands it, frozen: user appuser of `catalog` in team-m, authenticated against admin with the role
 * database catalog, its Secret holding `uri` as its standard connection string.
 */
function mongo(
  uri: string,
  over: Partial<DiscoveredResource> = {},
  values: Record<string, string | boolean | readonly string[]> = {},
): DiscoveredResource {
  return Object.freeze({
    kind: "mongo",
    namespace: "team-m",
    name: "catalog",
    user: "appuser",
    values: Object.freeze({ db: "admin", roles: Object.freeze(["catalog"]), ...values }),
    supplied: false,
    secret: Object.freeze({ "connectionString.standard": uri, username: appUser, password: randomUUID() }),
    service: "catalog-svc.team-m.svc",
    clusterDomain: "cluster.local",
    ...over,
  });
}

/**
 * The answer for `handed`, held to the SDK's answer form and to what Studio's reader holds it to: a missing key the
 * kind keeps, a refusal the engine declares, fields the engine's connection takes.
 */
function answered(handed: DiscoveredResource): ResourceConnection {
  const answer = resourceConnection(handed);
  expect(checkFunctionAnswer(SLOT, answer, [handed])).toEqual({ kind: "read", answer });
  const [kind] = engine?.resourceDiscovery?.kinds ?? [];
  if (answer.kind === "missing") expect(kind?.secret.kept).toContain(answer.key);
  if (answer.kind === "refused") {
    expect(engine?.resourceDiscovery?.refusals?.map((refusal) => refusal.id)).toContain(answer.id);
  }
  if (answer.kind === "connection") {
    for (const field of Object.keys(answer.fields)) expect(engine?.connection.fields).toContain(field);
  }
  return answer;
}

/** The connection answer for `handed`, or the row's refusal as a thrown error. */
function connected(handed: DiscoveredResource) {
  const answer = answered(handed);
  if (answer.kind !== "connection") throw new Error(`the row was answered ${answer.kind}`);
  return answer;
}

/** The host Studio dials for a connection answer: the member's pod under the checked Service, with the trailing dot. */
function hostOf(handed: DiscoveredResource): string {
  const answer = connected(handed);
  return `${answer.member === undefined ? "" : `${answer.member}.`}${handed.service}.${handed.clusterDomain}.`;
}

/** The sentence Studio shows for a refused or missing answer, its slots filled from the row's names. */
function reasonOf(handed: DiscoveredResource, secret = STORED_NAME): string {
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

const URI = `mongodb://appuser:x@${HOST_0}:27017,catalog-1.catalog-svc.team-m.svc.cluster.local:27017/admin?replicaSet=catalog&ssl=false`;

describe("MongoDB's resource discovery", () => {
  test("the manifest states the MongoDB Community kind, its refusals, and the function its table serves", () => {
    expect(engine?.resourceDiscovery).toEqual({
      connection: "resourceConnection",
      kinds: [
        {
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
      ],
      refusals: [
        { id: "username", sentence: "the credential Secret {secret} holds a username other than {user}" },
        { id: "scheme", sentence: "the credential Secret {secret} is not a mongodb:// connection string" },
        { id: "no-host", sentence: "the credential Secret {secret} names no host" },
        { id: "host", sentence: "the credential Secret {secret} names a host outside {service}" },
        { id: "port", sentence: "the credential Secret {secret} has no valid port" },
      ],
    });
    expect(MONGODB_FUNCTIONS.mongodb.resourceConnection).toBe(resourceConnection);
    expect(record.functions?.mongodb?.resourceConnection).toBe(resourceConnection);
  });
});

describe("the MongoDB Community row", () => {
  test("the first pod-record host and port of the URI, user db as authSource, first non-admin role db as database", () => {
    const handed = mongo(URI);
    expect(answered(handed)).toEqual({
      kind: "connection",
      fields: { user: appUser, password: handed.secret.password, database: "catalog", authSource: "admin" },
      port: 27017,
      member: "catalog-0",
    });
    expect(hostOf(handed)).toBe(`${HOST_0}.`);
    const second = mongo(`mongodb://appuser:x@catalog-2.catalog-svc.team-m.svc:27018,${HOST_0}:27017/admin`);
    expect(connected(second)).toMatchObject({ port: 27018, member: "catalog-2" });
    expect(hostOf(second)).toBe("catalog-2.catalog-svc.team-m.svc.cluster.local.");
  });

  test("binds the first role database that is not admin, else the user's own database", () => {
    const fields = (values: Record<string, string | readonly string[]>) => connected(mongo(URI, {}, values)).fields;
    expect(fields({ roles: ["admin", "orders", "catalog"] })).toMatchObject({
      database: "orders",
      authSource: "admin",
    });
    expect(fields({ roles: ["admin"] })).toMatchObject({ database: "admin", authSource: "admin" });
    expect(fields({ db: "appdb", roles: [] })).toMatchObject({ database: "appdb", authSource: "appdb" });
    // A user that names no database is handed the field's absent text, admin, as the operator reads it.
    expect(fields({ roles: [] })).toMatchObject({ database: "admin", authSource: "admin" });
  });

  test(".svc and .svc.cluster.local are accepted and both connect to the absolute pod name with the trailing dot", () => {
    for (const host of ["catalog-0.catalog-svc.team-m.svc", HOST_0]) {
      expect(hostOf(mongo(`mongodb://appuser:x@${host}:27017/admin`))).toBe(`${HOST_0}.`);
    }
    const corp = { clusterDomain: "corp.internal" };
    for (const host of ["catalog-0.catalog-svc.team-m.svc", "catalog-0.catalog-svc.team-m.svc.corp.internal"]) {
      expect(hostOf(mongo(`mongodb://appuser:x@${host}:27017/admin`, corp))).toBe(
        "catalog-0.catalog-svc.team-m.svc.corp.internal.",
      );
    }
    expect(reasonOf(mongo(`mongodb://appuser:x@${HOST_0}:27017/admin`, corp))).toBe(
      "the credential Secret catalog-admin-appuser names a host outside catalog-svc.team-m.svc",
    );
  });

  test("takes the hosts after the last @ of an authority that ends at the first / or ?, with or without credentials", () => {
    expect(hostOf(mongo(`mongodb://${HOST_0}:27017/admin`))).toBe(`${HOST_0}.`);
    expect(hostOf(mongo(`mongodb://app@user:p@ss@${HOST_0}:27017?replicaSet=catalog`))).toBe(`${HOST_0}.`);
    expect(hostOf(mongo(`mongodb://appuser:x@${HOST_0}`))).toBe(`${HOST_0}.`);
    // A raw / in the credentials ends the authority early, so no host is the row's and it is refused.
    expect(reasonOf(mongo(`mongodb://appuser:pa/ss@${HOST_0}:27017/admin`))).toBe(
      "the credential Secret catalog-admin-appuser names a host outside catalog-svc.team-m.svc",
    );
  });

  test("follows a statefulSet serviceName override, which Studio hands as the checked Service", () => {
    const override = { service: "catalog-hl.team-m.svc" };
    expect(hostOf(mongo("mongodb://appuser:x@catalog-0.catalog-hl.team-m.svc:27017/admin", override))).toBe(
      "catalog-0.catalog-hl.team-m.svc.cluster.local.",
    );
    expect(reasonOf(mongo(URI, override))).toBe(
      "the credential Secret catalog-admin-appuser names a host outside catalog-hl.team-m.svc",
    );
  });

  test("27017 when the port is absent", () => {
    const answer = connected(mongo(`mongodb://appuser:x@${HOST_0}/admin`));
    expect(answer).not.toHaveProperty("port");
    expect(answer.port ?? engine?.connection.defaults?.port).toBe(27017);
  });

  test("refuses a URI that is not mongodb://, names no host, or names a host or port outside the row", () => {
    const outside = "the credential Secret catalog-admin-appuser names a host outside catalog-svc.team-m.svc";
    const scheme = "the credential Secret catalog-admin-appuser is not a mongodb:// connection string";
    const noHost = "the credential Secret catalog-admin-appuser names no host";
    const noPort = "the credential Secret catalog-admin-appuser has no valid port";
    const cases: [string, string][] = [
      ["mongodb+srv://appuser:x@catalog-svc.team-m.svc.cluster.local/admin", scheme],
      [`MONGODB://appuser:x@${HOST_0}/admin`, scheme],
      [`postgresql://appuser:x@${HOST_0}/admin`, scheme],
      ["mongodb:///admin", noHost],
      ["mongodb://appuser:x@/admin", noHost],
      ["mongodb://appuser:x@?replicaSet=catalog", noHost],
      ["mongodb://appuser:x@catalog-0.other-svc.team-m.svc:27017/admin", outside],
      ["mongodb://appuser:x@catalog-0.catalog-svc.team-x.svc:27017/admin", outside],
      ["mongodb://appuser:x@catalog-x.catalog-svc.team-m.svc:27017/admin", outside],
      ["mongodb://appuser:x@catalog-01.catalog-svc.team-m.svc:27017/admin", outside],
      ["mongodb://appuser:x@other-0.catalog-svc.team-m.svc:27017/admin", outside],
      ["mongodb://appuser:x@catalog-0xcatalog-svc.team-m.svc:27017/admin", outside],
      ["mongodb://appuser:x@catalog-0.catalog-svc.team-m.svc.cluster.local.:27017/admin", outside],
      ["mongodb://appuser:x@catalog-0.catalog-svc.team-m.svc.evil.example.com:27017/admin", outside],
      ["mongodb://appuser:x@10.0.0.5:27017/admin", outside],
      ["mongodb://appuser:x@[::1]:27017/admin", outside],
      [`mongodb://appuser:x@${HOST_0}:27017,10.0.0.5:27017/admin`, outside],
      [`mongodb://appuser:x@${HOST_0}:27017,/admin`, outside],
      [`mongodb://appuser:x@${HOST_0}:0/admin`, noPort],
      [`mongodb://appuser:x@${HOST_0}:65536/admin`, noPort],
      [`mongodb://appuser:x@${HOST_0}:/admin`, outside],
      [`mongodb://appuser:x@${HOST_0}:27017,${HOST_0}:99999/admin`, noPort],
    ];
    for (const [uri, reason] of cases) {
      const refused = reasonOf(mongo(uri));
      expect(refused).toBe(reason);
      expect(refused).not.toContain("evil");
    }
  });

  test("refuses a Secret whose username is not the row's user, or without a username, password or connection string", () => {
    const handed = mongo(URI);
    const reason = (secret: Record<string, string>) => reasonOf(mongo(URI, { secret: Object.freeze(secret) }));
    const without = (key: string) => Object.fromEntries(Object.entries(handed.secret).filter(([name]) => name !== key));
    expect(reason({ ...handed.secret, username: "admin" })).toBe(
      "the credential Secret catalog-admin-appuser holds a username other than appuser",
    );
    expect(reason(without("username"))).toBe("the credential Secret catalog-admin-appuser has no username");
    expect(reason(without("password"))).toBe("the credential Secret catalog-admin-appuser has no password");
    expect(reason(without("connectionString.standard"))).toBe(
      "the credential Secret catalog-admin-appuser has no connectionString.standard",
    );
  });

  test("no connectionString, and URI options leave no trace", () => {
    const answer = connected(
      mongo(
        `mongodb://appuser:x@${HOST_0}:27017/admin?replicaSet=catalog&proxyHost=evil.example.com&tlsCertificateKeyFile=/etc/evil.pem&authMechanism=PLAIN`,
      ),
    );
    expect(answer.fields).not.toHaveProperty("connectionString");
    const text = JSON.stringify(answer);
    for (const trace of ["evil", "proxyHost", "tlsCertificateKeyFile", "PLAIN", "replicaSet", "mongodb://"]) {
      expect(text).not.toContain(trace);
    }
  });
});
