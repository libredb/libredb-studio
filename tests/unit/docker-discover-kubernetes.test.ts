/**
 * Unit tests for the Kubernetes discovery exporter (`docker/discover-kubernetes.mjs`).
 *
 * The exporter reads the credential Secrets of every supported database in the namespaces a cluster owner opted in,
 * and writes them into one Secret Studio's pod mounts, so a mistake here leaks a password or hands Studio the wrong
 * one. It sits outside src/, so the coverage gate does not measure it (scripts/merge-lcov.mjs keeps src/ only): every
 * branch below is covered by discipline instead, as tests/unit/docker-discover.test.ts covers the CapRover exporter.
 *
 * Every case runs against a fake Kubernetes API over https (tests/helpers/kubernetes-discovery/fake-api.ts), so the
 * token and CA files, TLS, paging, refusals and the optimistic write are the real code paths.
 *
 * WHY each group is worth locking:
 *  - The contract row is the same data as Studio's table: a drift reads one Secret and makes Studio ask the review
 *    about another, or keeps a key Studio never reads.
 *  - Only the contract's keys leave a Secret, and no value reaches a log line.
 *  - 403, 404 and a list over the size, page or reserved-name bound are answers that withdraw one namespace's
 *    databases, and the database and export bounds are shared fairly, so one namespace's editors cannot crowd another
 *    out; every other failure keeps the last good scan.
 *  - The write keeps the Secret's Helm metadata and fails over to one retry on a conflict, never to a blind write.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { KUBERNETES_CONTRACT, mapKubernetesDatabase } from "@/lib/seed/kubernetes-discovery-contract";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingBundledCommittedPackages } from "../helpers/committed-package-catalog";
import {
  KUBERNETES_DISCOVERY_EXPORT_VERSION,
  parseKubernetesDiscoveryExport,
  type KubernetesDiscoveredDatabase,
} from "@/lib/seed/kubernetes-discovery-export";
import {
  BUNDLED_FILE_BYTES,
  buildExport,
  classifyApiError,
  createApiClient,
  createExporter,
  DEFAULTS,
  EXPORT_VERSION,
  fairShares,
  isDirectExecution,
  LIMITS,
  main,
  readBundledManifests,
  readConfig,
  isReservedSecretName,
  reservedSecretLists,
  listNamespace,
  scanOnce,
  serviceProblem,
  serializeExport,
  writeExport,
} from "../../docker/discover-kubernetes.mjs";
import {
  FAKE_DISCOVERY_TOKEN,
  type FakeDiscoveryApi,
  ownerReference,
  type ServiceShape,
  startFakeDiscoveryApi,
  statusBody,
} from "../helpers/kubernetes-discovery/fake-api";
import { GOLDEN_CASES, type GoldenCase, goldenEntry, goldenRow } from "../helpers/kubernetes-discovery-fixture";
import { describeBundledManifestReader } from "../helpers/bundled-manifest-reader-tests";
import {
  type BundledPackage,
  committedBundledPackages,
  writeBundledProviders,
} from "../helpers/bundled-providers-fixture";
import { declaredExporterRows } from "../helpers/kubernetes-discovery/declared-rows";
import { eventually } from "../helpers/node-transport-fixtures";

const T0 = Date.parse("2026-10-28T08:00:00.000Z");
const PASSWORD_A = "not-a-real-password-orders";
const PASSWORD_B = "not-a-real-password-analytics";
const EXPORT_PATH = "/api/v1/namespaces/libredb-studio/secrets/libredb-studio-discovery-export";

// The hosts below are those of the default cluster domain.
delete process.env.SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN;

let api: FakeDiscoveryApi;

/** A candidate an exporter row expands a listed item into, typed for the assertions. */
interface ExporterCandidate {
  row: ExporterRow;
  resource: {
    metadata: { namespace: string; name: string };
    spec?: { users?: { name: string; roles?: { db: string }[] }[] } & Record<string, unknown>;
  };
  uid?: string;
  secretName?: string;
  precheck?: string;
}

/** An exporter contract row, typed for the assertions: the module is JavaScript, and its inferred union is too narrow. */
interface ExporterRow {
  slug: string;
  group: string;
  version: string;
  kind: string;
  plural: string;
  secretType: string;
  allowedKeys: readonly string[];
  secretKeys: readonly string[];
  requiredKeys(candidate: unknown): string[];
  serviceName(resource: unknown): string;
  owns(secret: unknown, resource: unknown, uid: unknown): boolean;
  expand(item: unknown): { candidates: ExporterCandidate[]; leftOut: number };
  reserves(item: unknown): string[];
}

/** A row the exporter builds from a declared kind: a contract row with the engine and the package declaring it. */
interface DeclaredRow extends ExporterRow {
  engine: string;
  package: string;
  reservedSuffixes: readonly string[];
  reservedNames: readonly string[];
}

/** The exporter's rows, built from the kinds the committed bundled packages declare, as the image's exporter builds them. */
const DECLARED_ROWS: readonly DeclaredRow[] = declaredExporterRows<DeclaredRow>();

/** The exporter's row of the kind `slug`. */
function exporterRow(slug: string): ExporterRow {
  const row = DECLARED_ROWS.find((entry) => entry.slug === slug);
  if (row === undefined) throw new Error(`the exporter has no row ${slug}`);
  return row;
}

/** scanOnce's answer, typed for the assertions: the exporter is JavaScript, so the union TypeScript infers is loose. */
interface Scan {
  ok: boolean;
  namespaces: { name: string; status: Record<string, unknown> }[];
  databases: KubernetesDiscoveredDatabase[];
  truncated: boolean;
  leftOut: number;
  status: { ok: boolean; code?: string; httpStatus?: number; message: string };
}

async function scan(options: { client: unknown; config: unknown; limits?: typeof LIMITS }): Promise<Scan> {
  return (await scanOnce(options as never)) as unknown as Scan;
}

/** listNamespace's answer, typed for the assertions: the reserved names it keeps after listing, among the rest. */
interface Listing {
  status: Record<string, unknown>;
  found?: ExporterCandidate[];
  reserved?: Map<string, unknown>;
}

async function listing(options: { client: unknown; config: unknown; namespace: string; limits: typeof LIMITS }) {
  return (await listNamespace(options as never)) as unknown as Listing;
}

/** What a promise rejected with, awaited rather than waited for in place (see "the harness"); a fulfilment fails. */
function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => {
      throw new Error(`expected a rejection, the promise fulfilled with ${JSON.stringify(value)}`);
    },
    (error: unknown) => error,
  );
}

/** LIMITS with some bounds lowered, so a case reaches a bound without building thousands of objects. */
function limitsWith(overrides: Partial<Record<keyof typeof LIMITS, number>>): typeof LIMITS {
  return { ...LIMITS, ...overrides } as unknown as typeof LIMITS;
}

beforeAll(async () => {
  // The MongoDB Community and the PostgreSQL rows' engines are served by their provider packages, as a deployment bundles
  // them.
  installServerCatalog(servingBundledCommittedPackages("provider-mongodb", "provider-postgres"));
  api = await startFakeDiscoveryApi();
});

afterAll(async () => {
  forgetServerCatalog();
  await api.close();
});

beforeEach(() => {
  api.reset();
});

/** The two lab databases: orders in team-a with its <name>-app Secret, analytics in team-b with its own. */
function seedLab(): void {
  api.addCluster("team-a", "orders", { bootstrap: { initdb: { database: "orders", owner: "orders" } } });
  api.addAppSecret("team-a", "orders", {
    username: "orders",
    password: PASSWORD_A,
    dbname: "orders",
    port: "5432",
    host: "orders-rw",
    uri: `postgresql://orders@orders-rw.team-a:5432/orders?password=${PASSWORD_A}`,
    "jdbc-uri": `jdbc:postgresql://orders-rw.team-a:5432/orders?password=${PASSWORD_A}&user=orders`,
  });
  api.addCluster("team-b", "analytics");
  api.addAppSecret("team-b", "analytics", { username: "app", password: PASSWORD_B, dbname: "app", port: "5432" });
}

function config(extra: Record<string, string> = {}) {
  return readConfig(api.env(extra), DECLARED_ROWS);
}

function client(extra: Record<string, unknown> = {}) {
  const settings = config();
  return createApiClient({
    apiUrl: settings.apiUrl,
    tokenPath: settings.tokenPath,
    caPath: settings.caPath,
    ...extra,
  });
}

function logs() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (chunk: string) => out.push(chunk),
    stderr: (chunk: string) => err.push(chunk),
    all: () => [...out, ...err].join(""),
  };
}

/*
 * bun:test's expect(promise).rejects and .resolves wait for a pending promise by running the event loop inside the
 * caller. A case that starts right after an await settled in a socket's callback (every answer of the fake API) then
 * runs that nested loop inside the socket's dispatch, and Bun 1.4.2 on Windows frees the socket under it: a segfault
 * in us_internal_ssl_close or us_internal_dispatch_ready_poll (oven-sh/bun#39643, relanded in 1.4.4 by #42667). A
 * case here awaits the promise and asserts on what it settled to instead, so no case runs a loop inside another.
 */
describe("the harness", () => {
  test("expect().rejects runs the event loop inside the caller, which is why no case here uses it", async () => {
    let inCaller = true;
    let firedInCaller = false;
    const late = new Promise((_, reject) =>
      setTimeout(() => {
        firedInCaller = inCaller;
        reject(new Error("late"));
      }, 1),
    );
    const asserted = expect(late).rejects.toThrow("late");
    inCaller = false;
    await asserted;
    expect(firedInCaller).toBe(true);
  });

  test("no case waits on a promise with expect().rejects or expect().resolves", () => {
    const lines = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
    // The case above is the one use, on purpose: it runs before any socket is opened.
    const first = lines.findIndex((line) => line.startsWith('describe("the reviewed constants"'));
    const waits = lines.flatMap((line, index) =>
      index > first && /\.(rejects|resolves)\./.test(line) ? [index + 1] : [],
    );
    expect(waits).toEqual([]);
  });
});

describe("the reviewed constants", () => {
  test("defaults and limits", () => {
    expect(DEFAULTS).toEqual({
      intervalMs: 30000,
      minIntervalMs: 5000,
      apiUrl: "https://kubernetes.default.svc",
      tokenPath: "/var/run/secrets/kubernetes.io/serviceaccount/token",
      caPath: "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
      exportKey: "export.json",
      kinds: ["cnpg"],
    });
    expect(LIMITS).toEqual({
      namespaces: 256,
      databases: 500,
      valueBytes: 1024,
      exportBytes: 983040,
      responseBytes: 16777216,
      pageSize: 10,
      pages: 100,
      reservedNames: 4096,
      requestTimeoutMs: 10000,
      messageChars: 512,
    });
    // A Secret holds at most 1 MiB; the export leaves room for its key.
    expect(LIMITS.exportBytes).toBeLessThan(1024 * 1024);
  });

  // etcd refuses a request over 1.5 MiB by default (--max-request-bytes), so no object a list returns is larger, and a
  // full page of the largest objects a namespace's editors can make stays under the response bound.
  test("the export version is Studio's", () => {
    expect(EXPORT_VERSION).toBe(KUBERNETES_DISCOVERY_EXPORT_VERSION);
    const data = buildExport({ now: T0, status: { ok: true }, generatedAt: null, namespaces: [], databases: [] });
    expect(data.version).toBe(KUBERNETES_DISCOVERY_EXPORT_VERSION);
  });

  test("a full page of the largest objects etcd keeps fits the response bound", () => {
    const etcdMaxRequestBytes = 1.5 * 1024 * 1024;
    expect(LIMITS.pageSize * etcdMaxRequestBytes).toBeLessThan(LIMITS.responseBytes);
  });

  // The declared rows are in slug order, Studio's table in its own, so the slugs compare as sets.
  test("the contract rows are Studio's, row for row", () => {
    expect(DECLARED_ROWS.map((row) => row.slug)).toEqual(KUBERNETES_CONTRACT.map((row) => row.slug).sort());
    for (const studio of KUBERNETES_CONTRACT) {
      const row = exporterRow(studio.slug);
      expect(row).toMatchObject({
        slug: studio.slug,
        group: studio.group,
        version: studio.version,
        kind: studio.kind,
        plural: studio.plural,
        secretType: studio.secretType,
        secretKeys: [...studio.secretKeys],
      });
      // Every kept key is an allowed key: the exporter never keeps a key it would refuse.
      for (const key of row.secretKeys) expect(row.allowedKeys).toContain(key);
    }
    expect(Object.isFrozen(DECLARED_ROWS)).toBe(true);
    for (const row of DECLARED_ROWS) expect(Object.isFrozen(row)).toBe(true);
  });

  // A declared kind lists its kept keys before its others, so the key sets compare as sets.
  test("the measured key sets", () => {
    const keys = (slug: string) => [...exporterRow(slug).allowedKeys].sort();
    const cnpg = [
      "dbname",
      "fqdn-jdbc-uri",
      "fqdn-uri",
      "host",
      "jdbc-uri",
      "password",
      "pgpass",
      "port",
      "uri",
      "user",
      "username",
    ];
    expect(keys("cnpg")).toEqual([...cnpg].sort());
    expect(keys("edbpg")).toEqual([...cnpg].sort());
    expect(keys("pgo")).toEqual(
      [
        "dbname",
        "host",
        "jdbc-uri",
        "password",
        "port",
        "uri",
        "user",
        "verifier",
        "pgbouncer-host",
        "pgbouncer-port",
        "pgbouncer-uri",
        "pgbouncer-jdbc-uri",
      ].sort(),
    );
    expect(keys("mongo")).toEqual(
      ["connectionString.standard", "connectionString.standardSrv", "password", "username"].sort(),
    );
  });

  test.each(GOLDEN_CASES.map((c) => [`${c.resource.kind} ${c.secretName}`, c] as const))(
    "each golden case names the same Secret and Service on both sides: %s",
    (_, c) => {
      const studio = goldenRow(c);
      const row = exporterRow(studio.slug);
      const { candidates, leftOut } = row.expand(c.resource);
      expect(leftOut).toBe(0);
      const candidate = candidates.find(
        (entry) =>
          c.user === undefined || (entry.resource.spec?.users?.[0]?.name ?? c.resource.metadata.name) === c.user,
      );
      if (candidate === undefined) throw new Error("the exporter gave no row for the golden case");
      // The exporter writes the resource Studio reads, and names the Secret and Service Studio's row names.
      const resource = candidate.resource as KubernetesDiscoveredDatabase["resource"];
      expect(resource).toEqual(goldenEntry(c).resource);
      expect(candidate.secretName).toBe(c.secretName);
      expect(candidate.uid).toBe(c.resource.metadata.uid);
      expect(row.serviceName(resource)).toBe(c.service.name);
      expect(studio.secretName(resource)).toBe(c.secretName);
      expect(studio.serviceName(resource)).toBe(c.service.name);
    },
  );

  test("the CloudNativePG family prunes a resource to the contract's fields", () => {
    for (const slug of ["cnpg", "edbpg"]) {
      const row = exporterRow(slug);
      expect(
        row.expand({
          apiVersion: "postgresql.cnpg.io/v1",
          metadata: { namespace: "prod", name: "billing-db", uid: "u", labels: { a: "b" } },
          spec: {
            instances: 3,
            bootstrap: { initdb: { database: "billing", owner: "o", secret: { name: "billing-owner", x: 1 } } },
            certificates: { serverCASecret: "my-ca", serverTLSSecret: "my-tls", replicationTLSSecret: 7 },
            superuserSecret: { name: "my-superuser" },
          },
        }),
      ).toEqual({
        candidates: [
          {
            row,
            resource: {
              metadata: { namespace: "prod", name: "billing-db" },
              spec: { bootstrap: { initdb: { database: "billing", secret: { name: "billing-owner" } } } },
            },
            uid: "u",
            secretName: "billing-owner",
          },
        ],
        leftOut: 0,
      });
      // A database that is not a name Studio accepts leaves the resource out rather than connecting to another one.
      expect(
        row.expand({ metadata: { namespace: "a", name: "b" }, spec: { bootstrap: { initdb: { database: 1 } } } }),
      ).toEqual({ candidates: [], leftOut: 1 });
      expect(row.expand({ metadata: { namespace: "a", name: "b" } }).candidates[0]).toMatchObject({
        resource: { metadata: { namespace: "a", name: "b" } },
        secretName: "b-app",
      });
      const odd = [
        null,
        {},
        { metadata: { name: "b" } },
        { metadata: { namespace: "a", name: 7 } },
        { metadata: { namespace: "a", name: "B" } },
        { metadata: { namespace: "a", name: "b" }, spec: { bootstrap: { initdb: { secret: { name: "Bad_Name" } } } } },
      ];
      for (const item of odd) expect(row.expand(item)).toEqual({ candidates: [], leftOut: 1 });
    }
  });

  test("names each row's required keys", () => {
    const row = exporterRow;
    const cnpg = row("cnpg").expand({ metadata: { namespace: "a", name: "b" } }).candidates[0];
    const supplied = row("cnpg").expand({
      metadata: { namespace: "a", name: "b" },
      spec: { bootstrap: { initdb: { secret: { name: "owner" } } } },
    }).candidates[0];
    expect(row("cnpg").requiredKeys(cnpg)).toEqual(["username", "password", "dbname", "port"]);
    expect(row("cnpg").requiredKeys(supplied)).toEqual(["username", "password"]);
    expect(row("pgo").requiredKeys({})).toEqual(["user", "password", "host", "port", "dbname"]);
    expect(row("mongo").requiredKeys({})).toEqual(["connectionString.standard", "username", "password"]);
  });
});

describe("expansion", () => {
  const pgo = exporterRow("pgo");
  const mongo = exporterRow("mongo");
  const PGO_METADATA = { namespace: "team-b", name: "analytics", uid: "uid-analytics" };
  const MONGO_METADATA = { namespace: "team-m", name: "catalog", uid: "uid-catalog" };

  test("PGO gives one candidate per user, its resource pruned to that user", () => {
    const { candidates, leftOut } = pgo.expand({
      metadata: PGO_METADATA,
      spec: {
        users: [
          { name: "analyst", databases: ["analytics"], options: "SUPERUSER" },
          { name: "reporter", databases: ["analytics", "metrics"] },
        ],
      },
    });
    expect(leftOut).toBe(0);
    expect(candidates).toEqual([
      {
        row: pgo,
        resource: { metadata: { namespace: "team-b", name: "analytics" }, spec: { users: [{ name: "analyst" }] } },
        uid: "uid-analytics",
        secretName: "analytics-pguser-analyst",
      },
      {
        row: pgo,
        resource: { metadata: { namespace: "team-b", name: "analytics" }, spec: { users: [{ name: "reporter" }] } },
        uid: "uid-analytics",
        secretName: "analytics-pguser-reporter",
      },
    ]);
  });

  test("PGO gives its default user, named after the cluster, when spec.users is absent or empty", () => {
    for (const spec of [undefined, {}, { users: [] }, { users: null }]) {
      const { candidates, leftOut } = pgo.expand({ metadata: { ...PGO_METADATA, name: "metrics" }, spec });
      expect(leftOut).toBe(0);
      expect(candidates).toEqual([
        {
          row: pgo,
          resource: { metadata: { namespace: "team-b", name: "metrics" } },
          uid: "uid-analytics",
          secretName: "metrics-pguser-metrics",
        },
      ]);
    }
  });

  test("PGO marks a user without databases no_database, before any request", () => {
    for (const user of [{ name: "analyst" }, { name: "analyst", databases: [] }, { name: "analyst", databases: "x" }]) {
      const { candidates } = pgo.expand({ metadata: PGO_METADATA, spec: { users: [user] } });
      expect(candidates).toEqual([
        expect.objectContaining({ secretName: "analytics-pguser-analyst", precheck: "no_database" }),
      ]);
    }
  });

  test("PGO leaves out and counts a user whose name PGO or Studio would refuse", () => {
    const users = [
      { name: "Analyst", databases: ["a"] },
      { name: "ana_lyst", databases: ["a"] },
      { name: "a/b", databases: ["a"] },
      { name: "", databases: ["a"] },
      { name: "a".repeat(64), databases: ["a"] },
      { name: 7, databases: ["a"] },
      null,
      { name: "fine", databases: ["a"] },
    ];
    const { candidates, leftOut } = pgo.expand({ metadata: PGO_METADATA, spec: { users } });
    expect(leftOut).toBe(7);
    expect(candidates.map((entry) => entry.secretName)).toEqual(["analytics-pguser-fine"]);
    expect(pgo.expand({ metadata: PGO_METADATA, spec: { users: "x" } })).toEqual({ candidates: [], leftOut: 1 });
    expect(pgo.expand({ metadata: { namespace: "team-b" } })).toEqual({ candidates: [], leftOut: 1 });
  });

  test("MongoDB gives one candidate per user, its resource pruned to that user, its TLS switch and its Service", () => {
    const { candidates, leftOut } = mongo.expand({
      metadata: MONGO_METADATA,
      spec: {
        members: 3,
        security: {
          tls: { enabled: true, certificateKeySecretRef: { name: "x" } },
          authentication: { modes: ["SCRAM"] },
        },
        statefulSet: { spec: { serviceName: "catalog-hl", replicas: 3 } },
        users: [
          {
            name: "appuser",
            db: "admin",
            passwordSecretRef: { name: "appuser-password" },
            roles: [{ name: "readWrite", db: "catalog" }],
            additionalConnectionStringConfig: { proxyHost: "evil.example.com" },
          },
          { name: "reader", db: "catalog", connectionStringSecretName: "catalog-reader", roles: [] },
        ],
      },
    });
    expect(leftOut).toBe(0);
    const shared = { security: { tls: { enabled: true } }, statefulSet: { spec: { serviceName: "catalog-hl" } } };
    expect<unknown>(candidates).toEqual([
      {
        row: mongo,
        resource: {
          metadata: { namespace: "team-m", name: "catalog" },
          spec: { users: [{ name: "appuser", db: "admin", roles: [{ db: "catalog" }] }], ...shared },
        },
        uid: "uid-catalog",
        secretName: "catalog-admin-appuser",
      },
      {
        row: mongo,
        resource: {
          metadata: { namespace: "team-m", name: "catalog" },
          spec: {
            users: [{ name: "reader", db: "catalog", connectionStringSecretName: "catalog-reader", roles: [] }],
            ...shared,
          },
        },
        uid: "uid-catalog",
        secretName: "catalog-reader",
      },
    ]);
    expect(mongo.expand({ metadata: MONGO_METADATA, spec: {} })).toEqual({ candidates: [], leftOut: 0 });
    expect(mongo.expand({ metadata: MONGO_METADATA })).toEqual({ candidates: [], leftOut: 0 });
  });

  test("MongoDB keeps at most 64 roles of a user", () => {
    const roles = Array.from({ length: 70 }, (_, index) => ({ name: "read", db: `db${index}` }));
    const { candidates } = mongo.expand({
      metadata: MONGO_METADATA,
      spec: { users: [{ name: "appuser", db: "admin", roles }] },
    });
    const kept = candidates[0]?.resource.spec?.users?.[0]?.roles;
    expect(kept).toHaveLength(64);
    expect(kept?.[63]).toEqual({ db: "db63" });
  });

  test("MongoDB marks a Secret in another namespace other_namespace, and a name it would have to normalize unsupported_name", () => {
    const user = (extra: Record<string, unknown>) =>
      mongo.expand({
        metadata: MONGO_METADATA,
        spec: { users: [{ name: "appuser", db: "admin", roles: [], ...extra }] },
      }).candidates[0];
    expect(user({ connectionStringSecretNamespace: "team-x" })).toMatchObject({
      secretName: "catalog-admin-appuser",
      precheck: "other_namespace",
    });
    expect(user({ connectionStringSecretNamespace: "team-m" })).not.toHaveProperty("precheck");
    const odd = mongo.expand({
      metadata: MONGO_METADATA,
      spec: { users: [{ name: "App_User", db: "admin", roles: [] }] },
    }).candidates[0];
    expect(odd).toMatchObject({ precheck: "unsupported_name" });
    expect(odd).not.toHaveProperty("secretName");
    // A name the user gave is used as it is, so no normalization is needed.
    expect(
      mongo.expand({
        metadata: MONGO_METADATA,
        spec: { users: [{ name: "App_User", db: "admin", connectionStringSecretName: "catalog-app", roles: [] }] },
      }).candidates[0],
    ).toMatchObject({ secretName: "catalog-app" });
    expect(odd.precheck === "unsupported_name" && odd.resource.spec?.users?.[0]?.name).toBe("App_User");
  });

  test("MongoDB leaves out and counts a user whose name, database, role database or Secret name Studio would refuse", () => {
    const users = [
      { name: "app user", db: "admin", roles: [] },
      { name: "appuser", db: "ad.min", roles: [] },
      { name: "appuser", db: "admin", roles: [{ db: "cat/alog" }] },
      { name: "appuser", db: "admin", roles: "x" },
      { name: "appuser", db: "admin", connectionStringSecretName: "Bad_Name", roles: [] },
      { name: "appuser", db: 7, roles: [] },
      null,
      { name: "fine", roles: [{ db: "catalog" }] },
    ];
    const { candidates, leftOut } = mongo.expand({ metadata: MONGO_METADATA, spec: { users } });
    expect(leftOut).toBe(7);
    expect(candidates.map((entry) => entry.secretName)).toEqual(["catalog-admin-fine"]);
    // A Service name override that is not a DNS-1035 label leaves every user of the resource out.
    expect(
      mongo.expand({
        metadata: MONGO_METADATA,
        spec: { statefulSet: { spec: { serviceName: "Catalog" } }, users: [users[7], users[7]] },
      }),
    ).toEqual({ candidates: [], leftOut: 2 });
    expect(mongo.expand({ metadata: MONGO_METADATA, spec: { users: "x" } })).toEqual({ candidates: [], leftOut: 1 });
  });

  test("scans the prechecked rows with their problem and no Secret request", async () => {
    api.addResource("pgo", "team-a", "analytics", { users: [{ name: "analyst" }] });
    api.addResource("mongo", "team-a", "catalog", {
      users: [
        { name: "App_User", db: "admin", roles: [] },
        { name: "appuser", db: "admin", connectionStringSecretNamespace: "team-x", roles: [] },
      ],
    });
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_KINDS: "pgo,mongo" }) });
    // The kinds are listed in slug order, so the MongoDB Community rows come before the Crunchy PGO one.
    expect(result.databases.map((entry) => [entry.kind, entry.secret])).toEqual([
      ["mongo", { problem: "unsupported_name" }],
      ["mongo", { name: "catalog-admin-appuser", problem: "other_namespace" }],
      ["pgo", { name: "analytics-pguser-analyst", problem: "no_database" }],
    ]);
    expect(api.seen.some((seen) => seen.path.includes("/secrets/") || seen.path.includes("/services/"))).toBe(false);
    const parsed = parseKubernetesDiscoveryExport(
      JSON.stringify(
        buildExport({
          now: T0,
          status: { ok: true },
          generatedAt: new Date(T0).toISOString(),
          namespaces: result.namespaces,
          databases: result.databases,
        }),
      ),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.value.databases).toHaveLength(3);
  });
});

describe("readConfig", () => {
  const minimal = {
    KUBERNETES_DISCOVERY_NAMESPACES: "team-b, team-a,team-b",
    KUBERNETES_DISCOVERY_EXPORT_SECRET: " libredb-studio/libredb-studio-discovery-export ",
  };

  test("reads the minimal configuration, with every default", () => {
    const read = readConfig(minimal, DECLARED_ROWS);
    expect(read).toMatchObject({
      namespaces: ["team-a", "team-b"],
      exportSecret: { namespace: "libredb-studio", name: "libredb-studio-discovery-export" },
      intervalMs: 30000,
      apiUrl: "https://kubernetes.default.svc",
      tokenPath: DEFAULTS.tokenPath,
      caPath: DEFAULTS.caPath,
      once: false,
    });
    expect(read.kinds.map((row: { slug: string }) => row.slug)).toEqual(["cnpg"]);
  });

  test("reads every setting", () => {
    const read = readConfig(
      {
        ...minimal,
        KUBERNETES_DISCOVERY_KINDS: "cnpg",
        KUBERNETES_DISCOVERY_INTERVAL_MS: "5000",
        KUBERNETES_DISCOVERY_API_URL: "https://10.43.0.1:443/prefix//",
        KUBERNETES_DISCOVERY_TOKEN_PATH: "/t",
        KUBERNETES_DISCOVERY_CA_PATH: "/c",
        KUBERNETES_DISCOVERY_ONCE: "1",
      },
      DECLARED_ROWS,
    );
    expect(read).toMatchObject({
      intervalMs: 5000,
      apiUrl: "https://10.43.0.1/prefix",
      tokenPath: "/t",
      caPath: "/c",
      once: true,
    });
  });

  test.each([
    [{}, "KUBERNETES_DISCOVERY_NAMESPACES must name at least one namespace"],
    [{ KUBERNETES_DISCOVERY_NAMESPACES: " , " }, "KUBERNETES_DISCOVERY_NAMESPACES must name at least one namespace"],
    [
      { KUBERNETES_DISCOVERY_NAMESPACES: "team-a,Team_B" },
      'KUBERNETES_DISCOVERY_NAMESPACES names "Team_B", which is not a namespace name: lowercase letters, digits and inner hyphens, at most 63',
    ],
    [
      { KUBERNETES_DISCOVERY_NAMESPACES: Array.from({ length: 257 }, (_, index) => `n${index}`).join(",") },
      "KUBERNETES_DISCOVERY_NAMESPACES names more than 256 namespaces",
    ],
  ])("refuses the namespaces %p", (env, message) => {
    expect(() =>
      readConfig(
        {
          ...minimal,
          ...env,
          ...(Object.keys(env).length === 0 ? { KUBERNETES_DISCOVERY_NAMESPACES: "" } : {}),
        },
        DECLARED_ROWS,
      ),
    ).toThrow(message);
  });

  test.each([[""], ["libredb-studio"], ["a/b/c"], ["Bad/x"], ["a/Bad_Name"], [`a/${"x".repeat(254)}`]])(
    "refuses the export Secret %p",
    (value) => {
      expect(() =>
        readConfig({ ...minimal, KUBERNETES_DISCOVERY_EXPORT_SECRET: String(value) }, DECLARED_ROWS),
      ).toThrow(
        "KUBERNETES_DISCOVERY_EXPORT_SECRET must name the export Secret as <namespace>/<name>, such as libredb-studio/libredb-studio-discovery-export",
      );
    },
  );

  // The known kinds are the declared slugs, in slug order.
  test("refuses a kind it does not know, and a kinds list with none", () => {
    expect(() => readConfig({ ...minimal, KUBERNETES_DISCOVERY_KINDS: "cnpg,mariadb" }, DECLARED_ROWS)).toThrow(
      'KUBERNETES_DISCOVERY_KINDS names "mariadb", which is not a supported kind: cnpg, edbpg, mongo, pgo',
    );
    expect(() => readConfig({ ...minimal, KUBERNETES_DISCOVERY_KINDS: " , " }, DECLARED_ROWS)).toThrow(
      "KUBERNETES_DISCOVERY_KINDS must name at least one kind: cnpg, edbpg, mongo, pgo",
    );
  });

  test("refuses the default kind where no bundled package declares it, naming it", () => {
    const others = DECLARED_ROWS.filter((row) => row.slug !== "cnpg");
    expect(() => readConfig(minimal, others)).toThrow(
      'KUBERNETES_DISCOVERY_KINDS is not set, and its default kind "cnpg" is declared by no bundled provider package: edbpg, mongo, pgo',
    );
    expect(
      readConfig({ ...minimal, KUBERNETES_DISCOVERY_KINDS: "pgo" }, others).kinds.map(
        (row: { slug: string }) => row.slug,
      ),
    ).toEqual(["pgo"]);
  });

  // An operator's key material is never requested, whichever kinds are opted in.
  test("reserves the names and suffixes every declared kind reserves, whichever kinds are opted in", () => {
    const lists = reservedSecretLists(DECLARED_ROWS);
    for (const kinds of [undefined, "cnpg", "mongo", "cnpg,edbpg,mongo,pgo"]) {
      const read = readConfig(
        { ...minimal, ...(kinds === undefined ? {} : { KUBERNETES_DISCOVERY_KINDS: kinds }) },
        DECLARED_ROWS,
      );
      expect(read.reservedSecrets).toEqual(lists);
    }
  });

  // A kind whose CRD the cluster does not serve withdraws every namespace (crd_missing), so each is opted in.
  test("reads CloudNativePG alone by default, and each opted-in kind in the contract's order", () => {
    const slugs = (value?: string) =>
      readConfig(
        { ...minimal, ...(value === undefined ? {} : { KUBERNETES_DISCOVERY_KINDS: value }) },
        DECLARED_ROWS,
      ).kinds.map((row: { slug: string }) => row.slug);
    expect(slugs()).toEqual(["cnpg"]);
    expect(slugs("  ")).toEqual(["cnpg"]);
    for (const slug of ["cnpg", "edbpg", "pgo", "mongo"]) expect(slugs(slug)).toEqual([slug]);
    expect(slugs("mongo, pgo,edbpg,cnpg")).toEqual(["cnpg", "edbpg", "mongo", "pgo"]);
  });

  test.each([
    ["4999", 'KUBERNETES_DISCOVERY_INTERVAL_MS must be an integer of at least 5000, got "4999"'],
    ["1e4", 'KUBERNETES_DISCOVERY_INTERVAL_MS must be an integer of at least 5000, got "1e4"'],
    ["2147483648", 'KUBERNETES_DISCOVERY_INTERVAL_MS must be an integer of at most 2147483647, got "2147483648"'],
  ])("refuses the interval %p", (value, message) => {
    expect(() => readConfig({ ...minimal, KUBERNETES_DISCOVERY_INTERVAL_MS: value }, DECLARED_ROWS)).toThrow(message);
  });

  test.each([
    ["http://kubernetes.default.svc"],
    ["https://u:p@k8s"],
    ["https://k8s?x=1"],
    ["https://k8s#f"],
    ["not a url"],
  ])("refuses the API URL %p", (value) => {
    expect(() => readConfig({ ...minimal, KUBERNETES_DISCOVERY_API_URL: value }, DECLARED_ROWS)).toThrow(
      "KUBERNETES_DISCOVERY_API_URL must be an https URL without a user name, password, query or fragment, such as https://kubernetes.default.svc",
    );
  });

  test("treats an absent environment as one that names no namespace", () => {
    expect(() => readConfig(undefined, DECLARED_ROWS)).toThrow(
      "KUBERNETES_DISCOVERY_NAMESPACES must name at least one namespace",
    );
  });
});

describe("the API client", () => {
  test("sends the token it reads for every request, and parses a 2xx answer", async () => {
    const answer = await client().get(EXPORT_PATH);
    expect(answer.kind).toBe("Secret");
    api.setToken(`  ${FAKE_DISCOVERY_TOKEN}-rotated\n`);
    await client().get(EXPORT_PATH);
    expect(api.seen.map((seen) => seen.authorization)).toEqual([
      `Bearer ${FAKE_DISCOVERY_TOKEN}`,
      `Bearer ${FAKE_DISCOVERY_TOKEN}-rotated`,
    ]);
  });

  test("refuses to send anything without a token or a CA certificate", async () => {
    const missing = createApiClient({ apiUrl: api.url, tokenPath: "/nonexistent/token", caPath: api.caPath });
    expect(await rejection(missing.get(EXPORT_PATH))).toMatchObject({
      code: "ETOKEN",
      message: "the token file /nonexistent/token cannot be read",
    });
    api.setToken("   ");
    expect(await rejection(client().get(EXPORT_PATH))).toMatchObject({
      code: "ETOKEN",
      message: `the token file ${api.tokenPath} is empty`,
    });
    api.setToken(FAKE_DISCOVERY_TOKEN);
    api.setCa("not a certificate");
    expect(await rejection(client().get(EXPORT_PATH))).toMatchObject({
      code: "ECA",
      message: `the CA file ${api.caPath} holds no certificate`,
    });
    const noCa = createApiClient({ apiUrl: api.url, tokenPath: api.tokenPath, caPath: "/nonexistent/ca.crt" });
    expect(await rejection(noCa.get(EXPORT_PATH))).toMatchObject({
      code: "ECA",
      message: "the CA file /nonexistent/ca.crt cannot be read",
    });
    expect(api.seen).toHaveLength(0);
  });

  test("refuses an API server whose certificate the CA does not vouch for", async () => {
    api.setCa(api.otherCa);
    const error = await client()
      .get(EXPORT_PATH)
      .catch((caught: unknown) => caught);
    expect(classifyApiError(error)).toMatchObject({ ok: false, code: "api_unreachable" });
  });

  test("rejects a non-2xx answer with its status and the API server's message, never a 2xx body", async () => {
    api.scripted.set(EXPORT_PATH, { status: 500, body: statusBody(500, "InternalError", "etcd is unhappy") });
    expect(await rejection(client().get(EXPORT_PATH))).toMatchObject({
      statusCode: 500,
      message: `GET ${EXPORT_PATH} answered HTTP 500: etcd is unhappy`,
    });
    api.scripted.set(EXPORT_PATH, { status: 502, body: "<html>bad gateway</html>" });
    expect(await rejection(client().get(EXPORT_PATH))).toMatchObject({
      statusCode: 502,
      message: `GET ${EXPORT_PATH} answered HTTP 502`,
    });
    api.scripted.set(EXPORT_PATH, { status: 200, body: `{"password":"${PASSWORD_A}"` });
    const error = (await client()
      .get(EXPORT_PATH)
      .catch((caught: unknown) => caught)) as Error;
    expect(error).toMatchObject({
      code: "EBADJSON",
      message: `GET ${EXPORT_PATH} answered with a body that is not JSON`,
    });
    expect(error.message).not.toContain(PASSWORD_A);
  });

  test("bounds every answer in size and every request in time, and aborts what is in flight", async () => {
    expect(await rejection(client({ maxBytes: 10 }).get(EXPORT_PATH))).toMatchObject({
      code: "ERESPONSETOOLARGE",
      message: `GET ${EXPORT_PATH} answered with more than 10 bytes`,
    });
    api.scripted.set(EXPORT_PATH, "hang");
    expect(await rejection(client({ timeoutMs: 50 }).get(EXPORT_PATH))).toMatchObject({
      code: "ETIMEDOUT",
      message: `the API server did not answer GET ${EXPORT_PATH} within 50 ms`,
    });
    const aborting = client();
    const pending = aborting.get(EXPORT_PATH).catch((caught: unknown) => caught);
    await eventually(() => api.seen.length === 3, "the hanging request");
    aborting.abort();
    expect(await pending).toMatchObject({ code: "EABORTED" });
  });

  test("reaches an API server under a path prefix", async () => {
    const prefixed = createApiClient({
      apiUrl: `${api.url}/k8s/clusters/local`,
      tokenPath: api.tokenPath,
      caPath: api.caPath,
    });
    expect(await rejection(prefixed.get(EXPORT_PATH))).toMatchObject({ statusCode: 404 });
    expect(api.seen[0].path).toBe(`/k8s/clusters/local${EXPORT_PATH}`);
  });

  test("reports a request that cannot be built as a failure, not a throw", async () => {
    const broken = client({
      request: () => {
        throw Object.assign(new Error("no socket"), { code: "EMFILE" });
      },
    });
    expect(await rejection(broken.get(EXPORT_PATH))).toMatchObject({ code: "EMFILE" });
  });
});

describe("classifyApiError", () => {
  test.each([
    [
      { statusCode: 401, message: "m" },
      { ok: false, code: "unauthorized", httpStatus: 401, message: "m" },
    ],
    [
      { statusCode: 500, message: "m" },
      { ok: false, code: "api_error", httpStatus: 500, message: "m" },
    ],
    [
      { code: "ETOKEN", message: "t" },
      { ok: false, code: "credentials_unavailable", message: "t" },
    ],
    [
      { code: "ECA", message: "c" },
      { ok: false, code: "credentials_unavailable", message: "c" },
    ],
    [
      { code: "ERESPONSETOOLARGE", message: "big" },
      { ok: false, code: "limit_exceeded", message: "big" },
    ],
    [
      { code: "EBADJSON", message: "j" },
      { ok: false, code: "api_error", message: "j" },
    ],
    [
      { code: "EBADLIST", message: "l" },
      { ok: false, code: "api_error", message: "l" },
    ],
    [
      { code: "ETIMEDOUT", message: "slow" },
      { ok: false, code: "api_unreachable", message: "slow" },
    ],
    [
      { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:1" },
      { ok: false, code: "api_unreachable", message: "connect ECONNREFUSED 127.0.0.1:1" },
    ],
    [
      { code: "DEPTH_ZERO_SELF_SIGNED_CERT", message: "self-signed certificate" },
      { ok: false, code: "api_unreachable", message: "DEPTH_ZERO_SELF_SIGNED_CERT (self-signed certificate)" },
    ],
    [new Error("plain"), { ok: false, code: "api_unreachable", message: "plain" }],
    [null, { ok: false, code: "api_unreachable", message: "unknown error" }],
  ])("%p is %p", (error, status) => {
    expect(classifyApiError(error)).toEqual(status);
  });

  test("clips a message to 512 characters without ending on half a pair", () => {
    const message = `${"x".repeat(511)}\u{1F600}tail`;
    expect(classifyApiError({ statusCode: 500, message }).message).toBe("x".repeat(511));
    expect(classifyApiError({ statusCode: 500, message: "y".repeat(600) }).message).toHaveLength(512);
  });
});

describe("scanOnce", () => {
  test("lists every opted-in namespace page by page and keeps only the contract's Secret keys", async () => {
    seedLab();
    api.addCluster("team-a", "reports");
    api.addAppSecret("team-a", "reports", {
      username: "app",
      password: "not-a-real-password-reports",
      dbname: "app",
      port: "5432",
    });
    api.pageSize = 1;
    const result = await scan({ client: client(), config: config() });
    expect<unknown>(result).toEqual({
      ok: true,
      namespaces: [
        { name: "team-a", status: { ok: true } },
        { name: "team-b", status: { ok: true } },
      ],
      databases: [
        {
          kind: "cnpg",
          resource: {
            metadata: { namespace: "team-a", name: "orders" },
            spec: { bootstrap: { initdb: { database: "orders" } } },
          },
          secret: {
            name: "orders-app",
            data: { username: "orders", password: PASSWORD_A, dbname: "orders", port: "5432" },
          },
        },
        {
          kind: "cnpg",
          resource: { metadata: { namespace: "team-a", name: "reports" } },
          secret: {
            name: "reports-app",
            data: { username: "app", password: "not-a-real-password-reports", dbname: "app", port: "5432" },
          },
        },
        {
          kind: "cnpg",
          resource: { metadata: { namespace: "team-b", name: "analytics" } },
          secret: {
            name: "analytics-app",
            data: { username: "app", password: PASSWORD_B, dbname: "app", port: "5432" },
          },
        },
      ],
      truncated: false,
      leftOut: 0,
    });
    const lists = api.seen.filter((seen) => seen.path.includes("/clusters"));
    expect(lists.map((seen) => seen.path)).toEqual([
      "/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters?limit=10",
      "/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters?limit=10&continue=1",
      "/apis/postgresql.cnpg.io/v1/namespaces/team-b/clusters?limit=10",
    ]);
    // GET only: the scan never writes, and it never lists Secrets.
    expect(new Set(api.seen.map((seen) => seen.method))).toEqual(new Set(["GET"]));
    expect(api.seen.some((seen) => /\/secrets(\?|$)/.test(seen.path))).toBe(false);
  });

  test("reads a Cluster's own initdb Secret when it names one", async () => {
    api.addCluster("team-a", "billing-db", {
      bootstrap: { initdb: { database: "billing", secret: { name: "billing-owner" } } },
    });
    api.addSecret("team-a", "billing-owner", { username: "billing_owner", password: "not-a-real-password-billing" });
    const result = await scan({ client: client(), config: config() });
    expect(result.databases[0].secret).toEqual({
      name: "billing-owner",
      data: { username: "billing_owner", password: "not-a-real-password-billing" },
    });
  });

  test("withdraws a namespace that answers 403, with the reason, and scans the others", async () => {
    seedLab();
    api.forbiddenNamespaces.add("team-b");
    const result = await scan({ client: client(), config: config() });
    expect(result.ok).toBe(true);
    expect(result.namespaces).toEqual([
      { name: "team-a", status: { ok: true } },
      {
        name: "team-b",
        status: {
          ok: false,
          code: "forbidden",
          httpStatus: 403,
          message:
            "the exporter may not list clusters.postgresql.cnpg.io in team-b (HTTP 403): grant its ServiceAccount list on them there",
        },
      },
    ]);
    expect(
      result.databases.map((entry: { resource: { metadata: { name: string } } }) => entry.resource.metadata.name),
    ).toEqual(["orders"]);
  });

  test("reports a kind the API server does not serve as crd_missing in every namespace", async () => {
    seedLab();
    api.crdMissing = true;
    const result = await scan({ client: client(), config: config() });
    expect(result.ok).toBe(true);
    expect(result.databases).toEqual([]);
    for (const namespace of result.namespaces) {
      expect(namespace.status).toEqual({
        ok: false,
        code: "crd_missing",
        httpStatus: 404,
        message:
          "the API server does not serve clusters.postgresql.cnpg.io (HTTP 404): install the operator, or leave cnpg out of KUBERNETES_DISCOVERY_KINDS",
      });
    }
  });

  test.each([
    [403, "Forbidden", "forbidden"],
    [404, "NotFound", "crd_missing"],
  ] as const)(
    "a %d on a later page withdraws what the namespace's earlier pages found",
    async (code, reason, status) => {
      seedLab();
      api.addCluster("team-a", "reports");
      api.addAppSecret("team-a", "reports", {
        username: "app",
        password: "not-a-real-password-reports",
        dbname: "app",
        port: "5432",
      });
      const [first] = api.clusters.get("team-a") ?? [];
      api.scripted.set("/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters", [
        { status: 200, body: JSON.stringify({ metadata: { continue: "1" }, items: [first] }) },
        { status: code, body: statusBody(code, reason, "refused on page 2") },
      ]);
      const result = await scan({ client: client(), config: config() });
      expect(result.ok).toBe(true);
      expect(result.namespaces.map((namespace) => [namespace.name, namespace.status.code ?? "ok"])).toEqual([
        ["team-a", status],
        ["team-b", "ok"],
      ]);
      expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["analytics"]);
      // A withdrawn namespace's Secrets are not read at all.
      expect(api.seen.some((seen) => seen.path.includes("/namespaces/team-a/secrets/"))).toBe(false);
    },
  );

  // One namespace's editors decide how large its Clusters are, so its list answer being over the bound is an answer
  // about that namespace, like a 403, and never stops the others from being exported.
  test("withdraws a namespace whose list page is over the response bound, and exports the others", async () => {
    seedLab();
    api.addCluster("team-a", "bulky", { description: "x".repeat(8192) });
    const result = await scan({ client: client({ maxBytes: 4096 }), config: config() });
    expect(result.ok).toBe(true);
    expect(result.namespaces).toEqual([
      {
        name: "team-a",
        status: {
          ok: false,
          code: "limit_exceeded",
          message:
            "clusters.postgresql.cnpg.io in team-a are too large to list: GET /apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters answered with more than 4096 bytes",
        },
      },
      { name: "team-b", status: { ok: true } },
    ]);
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["analytics"]);
  });

  test("withdraws a namespace whose list does not end within the page bound, and exports the others", async () => {
    seedLab();
    const listPath = "/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters";
    api.scripted.set(
      listPath,
      Array.from({ length: 3 }, () => ({
        status: 200,
        body: JSON.stringify({ items: [], metadata: { continue: "again" } }),
      })),
    );
    const result = await scan({ client: client(), config: config(), limits: limitsWith({ pages: 3 }) });
    expect(result.ok).toBe(true);
    expect(result.namespaces).toEqual([
      {
        name: "team-a",
        status: {
          ok: false,
          code: "limit_exceeded",
          message: `clusters.postgresql.cnpg.io in team-a are too many to list: GET ${listPath} did not end within 3 pages`,
        },
      },
      { name: "team-b", status: { ok: true } },
    ]);
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["analytics"]);
  });

  // A namespace that fills the database bound early is still listed to its end, so the page bound withdraws it whole.
  test("withdraws a namespace that hits the page bound after its rows already filled the database bound", async () => {
    seedLab();
    for (let index = 0; index < 4; index += 1) api.addCluster("team-a", `extra-${index}`);
    api.pageSize = 1;
    // team-a's first two pages fill a bound of two databases, and its five Clusters need five pages of one.
    const result = await scan({ client: client(), config: config(), limits: limitsWith({ databases: 2, pages: 3 }) });
    expect(result).toMatchObject({ ok: true, truncated: false });
    expect(result.namespaces).toEqual([
      {
        name: "team-a",
        status: {
          ok: false,
          code: "limit_exceeded",
          message:
            "clusters.postgresql.cnpg.io in team-a are too many to list: GET /apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters did not end within 3 pages",
        },
      },
      { name: "team-b", status: { ok: true } },
    ]);
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["analytics"]);
    const lists = api.seen.filter((seen) => seen.path.startsWith("/apis/postgresql.cnpg.io/v1/namespaces/team-a/"));
    expect(lists).toHaveLength(3);
    expect(api.seen.some((seen) => /\/namespaces\/team-a\/(secrets|services)\//.test(seen.path))).toBe(false);
  });

  // The production bounds, as one namespace's editors could use them: twelve Clusters of 1.4 MB, each under etcd's
  // default 1.5 MiB, are 16.8 MB, over the 16 MiB response bound in one page, and fit it in pages of ten.
  test("lists a namespace of Clusters near etcd's object bound in pages under the response bound", async () => {
    seedLab();
    for (let index = 0; index < 12; index += 1) {
      api.addCluster("team-a", `bulky-${index}`, { description: "x".repeat(1_400_000) });
    }
    const result = await scan({ client: client(), config: config() });
    expect(result.ok).toBe(true);
    expect(result.namespaces.map((namespace) => namespace.status)).toEqual([{ ok: true }, { ok: true }]);
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toContain("analytics");
    expect(result.databases).toHaveLength(14);
  });

  test("records a missing or forbidden Secret as its problem, and lists the database", async () => {
    api.addCluster("team-a", "orders");
    api.addCluster("team-b", "analytics");
    api.scripted.set("/api/v1/namespaces/team-b/secrets/analytics-app", {
      status: 403,
      body: statusBody(403, "Forbidden", "secrets is forbidden"),
    });
    const result = await scan({ client: client(), config: config() });
    expect(result.databases.map((entry: { secret: unknown }) => entry.secret)).toEqual([
      { name: "orders-app", problem: "not_found" },
      { name: "analytics-app", problem: "forbidden" },
    ]);
  });

  test("records a kept value over 1024 bytes or not UTF-8 text as invalid_value, naming the key only", async () => {
    api.addCluster("team-a", "orders");
    api.addAppSecret("team-a", "orders", {
      username: "orders",
      password: "p".repeat(1025),
      dbname: "orders",
      port: "5432",
    });
    api.addCluster("team-b", "analytics");
    api.addAppSecret("team-b", "analytics", {
      username: Buffer.from([0xc3, 0x28]),
      password: PASSWORD_B,
      dbname: "app",
      port: "5432",
    });
    const result = await scan({ client: client(), config: config() });
    expect(result.databases.map((entry: { secret: unknown }) => entry.secret)).toEqual([
      { name: "orders-app", problem: "invalid_value", key: "password" },
      { name: "analytics-app", problem: "invalid_value", key: "username" },
    ]);
  });

  test("names the first required key a Secret lacks, or holds empty or not as text, as missing_key", async () => {
    api.addCluster("team-a", "orders");
    api.addAppSecret("team-a", "orders", {});
    api.addCluster("team-b", "analytics");
    api.scripted.set("/api/v1/namespaces/team-b/secrets/analytics-app", {
      status: 200,
      body: JSON.stringify({
        kind: "Secret",
        type: "kubernetes.io/basic-auth",
        metadata: { labels: { "cnpg.io/cluster": "analytics" } },
        data: { username: 7, password: Buffer.from(PASSWORD_B).toString("base64") },
      }),
    });
    api.addCluster("team-b", "reports");
    api.addAppSecret("team-b", "reports", { username: "app", password: PASSWORD_B, dbname: "app", port: "" });
    const result = await scan({ client: client(), config: config() });
    expect(result.databases.map((entry: { secret: unknown }) => entry.secret)).toEqual([
      { name: "orders-app", problem: "missing_key", key: "username" },
      { name: "analytics-app", problem: "missing_key", key: "username" },
      { name: "reports-app", problem: "missing_key", key: "port" },
    ]);
  });

  test("leaves out a resource whose names are not Kubernetes names, without asking for its Secret", async () => {
    api.addCluster("team-a", "orders", {
      bootstrap: { initdb: { secret: { name: "../../namespaces/kube-system/secrets/x" } } },
    });
    api.clusters.get("team-a")?.push({ metadata: { namespace: "team-b", name: "elsewhere" } }, { metadata: {} });
    const result = await scan({ client: client(), config: config() });
    expect(result).toMatchObject({ ok: true, databases: [], leftOut: 3 });
    expect(api.seen.some((seen) => seen.path.includes("/secrets/"))).toBe(false);
  });

  // Studio's schema refuses the whole export for one database name over PostgreSQL's 63-byte identifier bound, so the
  // resource is left out here, as an odd service is by the CapRover exporter.
  test("leaves out a Cluster whose initdb database name Studio's schema would refuse, and exports the others", async () => {
    seedLab();
    api.addCluster("team-a", "odd", { bootstrap: { initdb: { database: "d".repeat(64) } } });
    api.addAppSecret("team-a", "odd", {
      username: "u",
      password: "not-a-real-password-odd",
      dbname: "d",
      port: "5432",
    });
    api.addCluster("team-a", "blank", { bootstrap: { initdb: { database: "" } } });
    const result = await scan({ client: client(), config: config() });
    expect(result.leftOut).toBe(2);
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["orders", "analytics"]);
    const row = exporterRow("cnpg");
    expect(
      row.expand({
        metadata: { namespace: "a", name: "b" },
        spec: { bootstrap: { initdb: { database: "d".repeat(63) } } },
      }).candidates[0].resource,
    ).toEqual({
      metadata: { namespace: "a", name: "b" },
      spec: { bootstrap: { initdb: { database: "d".repeat(63) } } },
    });
  });

  // The namespaces are read in name order, so cutting in order would let the editors of the first namespace push every
  // later namespace out of the export by creating Clusters.
  test("shares the database bound fairly among the namespaces, and says it cut", async () => {
    seedLab();
    for (const name of ["reports", "billing", "audit"]) {
      api.addCluster("team-a", name);
      api.addAppSecret("team-a", name, { username: "app", password: `not-a-real-password-${name}`, dbname: "app" });
    }
    const result = await scan({ client: client(), config: config(), limits: limitsWith({ databases: 3 }) });
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(
      result.databases.map((entry) => `${entry.resource.metadata.namespace}/${entry.resource.metadata.name}`),
    ).toEqual(["team-a/orders", "team-a/reports", "team-b/analytics"]);
    expect(result.namespaces).toEqual([
      { name: "team-a", status: { ok: true } },
      { name: "team-b", status: { ok: true } },
    ]);
    // A database past its namespace's share costs no Secret read.
    expect(api.seen.filter((seen) => seen.path.includes("/secrets/")).map((seen) => seen.path)).toEqual([
      "/api/v1/namespaces/team-a/secrets/orders-app",
      "/api/v1/namespaces/team-a/secrets/reports-app",
      "/api/v1/namespaces/team-b/secrets/analytics-app",
    ]);
  });

  test("keeps no database past the bound, but lists every page, since a resource past it still reserves", async () => {
    for (let index = 0; index < 5; index += 1) api.addCluster("team-a", `db-${index}`);
    api.pageSize = 1;
    const result = await scan({
      client: client(),
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }),
      limits: limitsWith({ databases: 2 }),
    });
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["db-0", "db-1"]);
    expect(api.seen.filter((seen) => seen.path.includes("/clusters")).length).toBe(5);
  });

  test("does not report a cut when every namespace fits its share", async () => {
    seedLab();
    const result = await scan({ client: client(), config: config(), limits: limitsWith({ databases: 2 }) });
    expect(result).toMatchObject({ ok: true, truncated: false });
    expect(result.databases).toHaveLength(2);
  });

  test("fails the scan on any other answer: a 401, a 500, a list that is not a list", async () => {
    seedLab();
    const listPath = "/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters";
    api.scripted.set(listPath, { status: 401, body: statusBody(401, "Unauthorized", "Unauthorized") });
    expect<unknown>(await scan({ client: client(), config: config() })).toEqual({
      ok: false,
      status: {
        ok: false,
        code: "unauthorized",
        httpStatus: 401,
        message: `GET ${listPath} answered HTTP 401: Unauthorized`,
      },
    });
    api.scripted.set(listPath, { status: 500, body: statusBody(500, "InternalError", "boom") });
    expect((await scan({ client: client(), config: config() })).status).toMatchObject({
      code: "api_error",
      httpStatus: 500,
    });
    api.scripted.set(listPath, { status: 200, body: JSON.stringify({ items: "no" }) });
    expect((await scan({ client: client(), config: config() })).status).toEqual({
      ok: false,
      code: "api_error",
      message: `GET ${listPath} answered with something other than a list`,
    });
    api.scripted.set("/api/v1/namespaces/team-a/secrets/orders-app", { status: 500, body: statusBody(500, "x", "y") });
    api.scripted.delete(listPath);
    expect((await scan({ client: client(), config: config() })).status).toMatchObject({
      code: "api_error",
      httpStatus: 500,
    });
  });

  test("fails the scan when the API server cannot be reached", async () => {
    const result = await scan({
      client: createApiClient({
        apiUrl: `https://127.0.0.1:${REFUSED_LOOPBACK_PORT}`,
        tokenPath: api.tokenPath,
        caPath: api.caPath,
      }),
      config: config(),
    });
    expect(result).toMatchObject({ ok: false, status: { code: "api_unreachable" } });
    expect(result.status.message).toContain("ECONNREFUSED");
  });
});

/*
 * A namespace editor can point a Cluster at any Secret of its namespace, and the exporter may get every one of them,
 * while the Cluster's own read-write Service decides where Studio sends the credentials. So a Secret is exported only
 * when it belongs to the resource: the <name>-app Secret by an ownerReference to the Cluster's UID or CloudNativePG's
 * cnpg.io/cluster label, and an initdb Secret the same way, or by the kubernetes.io/basic-auth type CloudNativePG
 * itself requires when it is tied to no resource at all.
 */
describe("Secret ownership", () => {
  const DATA = { username: "u", password: "not-a-real-password-unowned", dbname: "d", port: "5432" };

  test("exports a <name>-app Secret the Cluster owns by UID or labels with its name, and no other", async () => {
    api.addCluster("team-a", "owned");
    api.addAppSecret("team-a", "owned", DATA, { label: false });
    api.addCluster("team-a", "labelled");
    api.addAppSecret("team-a", "labelled", DATA, { owner: false });
    api.addCluster("team-a", "foreign");
    api.addSecret("team-a", "foreign-app", DATA);
    api.addCluster("team-a", "other");
    api.addSecret("team-a", "other-app", DATA, "kubernetes.io/basic-auth", {
      ownerReferences: [{ apiVersion: "postgresql.cnpg.io/v1", kind: "Cluster", name: "other", uid: "uid-a-twin" }],
      labels: { "cnpg.io/cluster": "not-other" },
    });
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    expect(result.databases.map((entry: { secret: unknown }) => entry.secret)).toEqual([
      { name: "owned-app", data: DATA },
      { name: "labelled-app", data: DATA },
      { name: "foreign-app", problem: "not_owned" },
      { name: "other-app", problem: "not_owned" },
    ]);
  });

  // Another Cluster's <name>-app Secret is kubernetes.io/basic-auth too, so the type alone would let Cluster B name
  // Cluster A's credentials and have them sent to B's read-write Service.
  test("refuses an initdb Secret that belongs to another Cluster, by its owner or its label", async () => {
    api.addCluster("team-a", "alpha");
    api.addAppSecret("team-a", "alpha", DATA);
    api.addSecret("team-a", "alpha-labelled", DATA, "kubernetes.io/basic-auth", {
      labels: { "cnpg.io/cluster": "alpha" },
    });
    api.addSecret("team-a", "operator-owned", DATA, "kubernetes.io/basic-auth", {
      ownerReferences: [
        { apiVersion: "external-secrets.io/v1", kind: "ExternalSecret", name: "x", uid: "uid-external" },
      ],
    });
    for (const [cluster, secret] of [
      ["beta", "alpha-app"],
      ["gamma", "alpha-labelled"],
      ["delta", "operator-owned"],
    ] as const) {
      api.addCluster("team-a", cluster, { bootstrap: { initdb: { secret: { name: secret } } } });
    }
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    expect(
      result.databases.map((entry: { resource: { metadata: { name: string } }; secret: unknown }) => [
        entry.resource.metadata.name,
        entry.secret,
      ]),
    ).toEqual([
      ["alpha", { name: "alpha-app", data: DATA }],
      ["beta", { name: "alpha-app", problem: "not_owned" }],
      ["gamma", { name: "alpha-labelled", problem: "not_owned" }],
      ["delta", { name: "operator-owned", problem: "not_owned" }],
    ]);
  });

  test("keeps a plain basic-auth initdb Secret with no owner and no label, and refuses one of another type", async () => {
    api.addCluster("team-a", "custom", { bootstrap: { initdb: { secret: { name: "custom-owner" } } } });
    api.addSecret("team-a", "custom-owner", DATA);
    api.addCluster("team-a", "opaque", { bootstrap: { initdb: { secret: { name: "app-settings" } } } });
    api.addSecret("team-a", "app-settings", DATA, "Opaque");
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    expect(result.databases.map((entry: { secret: unknown }) => entry.secret)).toEqual([
      { name: "custom-owner", data: DATA },
      { name: "app-settings", problem: "wrong_type" },
    ]);
  });

  // CloudNativePG requires a basic-auth initdb Secret, so an Opaque one is not the operator's input, owned or not.
  test("refuses an initdb Secret this Cluster owns or labels when it is not of type kubernetes.io/basic-auth", async () => {
    api.addCluster("team-a", "mine", { bootstrap: { initdb: { secret: { name: "mine-owner" } } } });
    api.addSecret("team-a", "mine-owner", DATA, "Opaque", { labels: { "cnpg.io/cluster": "mine" } });
    api.addCluster("team-a", "held", { bootstrap: { initdb: { secret: { name: "held-owner" } } } });
    api.addSecret("team-a", "held-owner", DATA, "Opaque", {
      ownerReferences: [{ apiVersion: "postgresql.cnpg.io/v1", kind: "Cluster", name: "held", uid: "uid-team-a-held" }],
    });
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    expect(result.databases.map((entry: { secret: unknown }) => entry.secret)).toEqual([
      { name: "mine-owner", problem: "wrong_type" },
      { name: "held-owner", problem: "wrong_type" },
    ]);
  });

  test("the Secret Studio's review asks about is the Secret the exporter read", async () => {
    api.addCluster("team-a", "billing-db", {
      bootstrap: { initdb: { database: "billing", secret: { name: "billing-owner" } } },
    });
    api.addSecret("team-a", "billing-owner", DATA);
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    const secretReads = api.seen.filter((seen) => seen.path.includes("/secrets/")).map((seen) => seen.path);
    expect(secretReads).toEqual(["/api/v1/namespaces/team-a/secrets/billing-owner"]);
    const mapped = mapKubernetesDatabase(result.databases[0]);
    if (!mapped.ok) throw new Error(mapped.reason);
    expect(mapped.secret).toEqual({ namespace: "team-a", name: "billing-owner" });
  });

  test("writes and logs no value of a Secret it did not export", async () => {
    api.addCluster("team-a", "foreign");
    api.addSecret("team-a", "foreign-app", DATA);
    const out = logs();
    expect(
      await main({
        env: api.env({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }),
        now: () => T0,
        stdout: out.stdout,
        stderr: out.stderr,
      }),
    ).toBe(0);
    expect(JSON.stringify(api.writtenExport())).not.toContain(DATA.password);
    expect(JSON.stringify(api.writtenExport())).toContain("not_owned");
    expect(out.all()).not.toContain(DATA.password);
  });
});

describe("reserved names", () => {
  const SUFFIXES = [
    "-ca",
    "-server",
    "-replication",
    "-superuser",
    "-pooler",
    "-cluster-cert",
    "-replication-cert",
    "-certs",
    "-pgbackrest",
    "-pgbouncer",
    "-monitoring",
    "-pguser",
    "-keyfile",
    "-agent-password",
    "-config",
    "-scram-credentials",
    "-ca-certificate",
    "-server-certificate-key",
    "-prometheus-certificate-key",
    "-pem",
  ];

  // The lists are the union of what every declared kind reserves, which has no order of its own: they compare as sets.
  test("the reserved suffixes and names, and the rule that applies them", () => {
    const lists = reservedSecretLists(DECLARED_ROWS);
    expect(new Set(lists.suffixes)).toEqual(new Set(SUFFIXES));
    expect(lists.suffixes).toHaveLength(SUFFIXES.length);
    expect(new Set(lists.names)).toEqual(new Set(["pgo-root-cacert"]));
    expect(lists.names).toHaveLength(1);
    expect(Object.isFrozen(lists) && Object.isFrozen(lists.suffixes) && Object.isFrozen(lists.names)).toBe(true);
    for (const suffix of SUFFIXES) expect(isReservedSecretName(`orders${suffix}`, new Set(), lists)).toBe(true);
    expect(isReservedSecretName("pgo-root-cacert", new Set(), lists)).toBe(true);
    expect(isReservedSecretName("my-root", new Set(["my-root"]), lists)).toBe(true);
    for (const name of [
      "orders-app",
      "billing-owner",
      "analytics-pguser-analyst",
      "catalog-admin-appuser",
      "ca",
      "orders-cax",
    ]) {
      expect(isReservedSecretName(name, new Set(["my-root"]), lists)).toBe(false);
    }
  });

  /** Scans team-a and returns its rows' Secret entries; asserts that no Service and no Secret was requested. */
  async function scanWithoutRequests(kinds = "cnpg") {
    const result = await scan({
      client: client(),
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a", KUBERNETES_DISCOVERY_KINDS: kinds }),
    });
    expect(api.seen.some((seen) => seen.path.includes("/secrets/") || seen.path.includes("/services/"))).toBe(false);
    return result.databases.map((entry) => entry.secret);
  }

  test("each suffix refuses a supplied initdb Secret as reserved_name, with no request", async () => {
    for (const suffix of SUFFIXES) {
      api.addCluster("team-a", `db${SUFFIXES.indexOf(suffix)}`, {
        bootstrap: { initdb: { secret: { name: `x${suffix}` } } },
      });
      api.addSecret("team-a", `x${suffix}`, { username: "u", password: "not-a-real-password-x" });
    }
    expect(await scanWithoutRequests()).toEqual(
      SUFFIXES.map((suffix) => ({ name: `x${suffix}`, problem: "reserved_name" })),
    );
  });

  test("each exact rule refuses: the Cluster's own, its spec-named certificates and superuser, and pgo-root-cacert", async () => {
    const named = {
      certificates: {
        serverCASecret: "named-1",
        serverTLSSecret: "named-2",
        replicationTLSSecret: "named-3",
        clientCASecret: "named-4",
      },
      superuserSecret: { name: "named-5" },
    };
    const supplied = ["named-1", "named-2", "named-3", "named-4", "named-5", "pgo-root-cacert"];
    for (const [index, name] of supplied.entries()) {
      api.addCluster("team-a", `db-${index}`, { ...named, bootstrap: { initdb: { secret: { name } } } });
    }
    for (const kind of ["cnpg", "edbpg"]) {
      api.addResource(kind, "team-a", "own", { bootstrap: { initdb: { secret: { name: "own-superuser" } } } });
    }
    // Each spec-named Secret is reserved by db-0, the first listed resource that names it; pgo-root-cacert by none.
    const first = { kind: "cnpg", name: "db-0" };
    const expected = supplied.map((name) =>
      name === "pgo-root-cacert"
        ? { name, problem: "reserved_name" }
        : { name, problem: "reserved_name", reservedBy: first },
    );
    expect<unknown>(await scanWithoutRequests("cnpg,edbpg")).toEqual([
      ...expected,
      { name: "own-superuser", problem: "reserved_name" },
      { name: "own-superuser", problem: "reserved_name" },
    ]);
  });

  test("a PGO user or a MongoDB user and database that would name another resource's key Secret are refused", async () => {
    api.addResource("pgo", "team-a", "a", { users: [{ name: "b-cluster-cert", databases: ["a"] }] });
    api.addResource("mongo", "team-a", "catalog", {
      users: [
        { name: "password", db: "agent", roles: [] },
        { name: "appuser", db: "admin", connectionStringSecretName: "pgo-root-cacert", roles: [] },
        { name: "keyfile", db: "x", roles: [] },
      ],
    });
    // The kinds are listed in slug order, so the MongoDB Community rows come before the Crunchy PGO one.
    expect(await scanWithoutRequests("pgo,mongo")).toEqual([
      { name: "catalog-agent-password", problem: "reserved_name" },
      { name: "pgo-root-cacert", problem: "reserved_name" },
      { name: "catalog-x-keyfile", problem: "reserved_name" },
      { name: "a-pguser-b-cluster-cert", problem: "reserved_name" },
    ]);
  });
  // PGO names a cluster's default user after the cluster, so its Secret <name>-pguser-<name> ends in -<name>.
  test("a PGO cluster without users is refused when its name makes its default Secret end in a reserved suffix", async () => {
    for (const name of ["monitoring", "orders-monitoring", "x-pguser", "app-pooler", "tls-pem"]) {
      api.addResource("pgo", "team-a", name);
    }
    // The workarounds pass the reserved check: a user in spec.users, and a MongoDB user's connectionStringSecretName.
    api.addResource("pgo", "team-a", "metrics-monitoring", { users: [{ name: "reader", databases: ["metrics"] }] });
    api.addResource("mongo", "team-a", "catalog", { users: [{ name: "config", db: "admin", roles: [] }] });
    api.addResource("mongo", "team-a", "inventory", {
      users: [{ name: "config", db: "admin", connectionStringSecretName: "inventory-config-login", roles: [] }],
    });
    const result = await scan({
      client: client(),
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a", KUBERNETES_DISCOVERY_KINDS: "pgo,mongo" }),
    });
    // The kinds are listed in slug order, so the MongoDB Community rows come before the Crunchy PGO ones.
    expect<unknown>(result.databases.map((entry) => entry.secret)).toEqual([
      { name: "catalog-admin-config", problem: "reserved_name" },
      { name: "inventory-config-login", problem: "service_not_found" },
      { name: "monitoring-pguser-monitoring", problem: "reserved_name" },
      { name: "orders-monitoring-pguser-orders-monitoring", problem: "reserved_name" },
      { name: "x-pguser-pguser-x-pguser", problem: "reserved_name" },
      { name: "app-pooler-pguser-app-pooler", problem: "reserved_name" },
      { name: "tls-pem-pguser-tls-pem", problem: "reserved_name" },
      { name: "metrics-monitoring-pguser-reader", problem: "service_not_found" },
    ]);
    expect(api.seen.some((seen) => seen.path.includes("/secrets/"))).toBe(false);
  });

  test("each row names the Secrets its resource's spec gives key material and other credentials", () => {
    const cnpgSpec = {
      certificates: { serverCASecret: "a", serverTLSSecret: "b", replicationTLSSecret: "c", clientCASecret: "d" },
      superuserSecret: { name: "e" },
      managed: {
        roles: [{ name: "r", passwordSecret: { name: "f" } }, { name: "s" }, null, { passwordSecret: { name: "g" } }],
      },
      bootstrap: { initdb: { secret: { name: "own" } } },
    };
    for (const slug of ["cnpg", "edbpg"]) {
      expect(exporterRow(slug).reserves({ metadata: { name: "x" }, spec: cnpgSpec })).toEqual([
        "a",
        "b",
        "c",
        "d",
        "e",
        "f",
        "g",
      ]);
      expect(exporterRow(slug).reserves({ spec: { managed: { roles: "r" }, superuserSecret: { name: 7 } } })).toEqual(
        [],
      );
    }
    expect(
      exporterRow("pgo").reserves({
        spec: { customTLSSecret: { name: "h" }, customReplicationTLSSecret: { name: "i" } },
      }),
    ).toEqual(["h", "i"]);
    expect(
      exporterRow("mongo").reserves({
        spec: {
          security: {
            tls: { enabled: true, certificateKeySecretRef: { name: "j" }, caCertificateSecretRef: { name: "k" } },
            authentication: { modes: ["SCRAM"], agentCertificateSecretRef: { name: "l" } },
          },
        },
      }),
    ).toEqual(["j", "k", "l"]);
    for (const slug of ["cnpg", "edbpg", "pgo", "mongo"]) {
      for (const item of [null, "x", {}, { spec: null }, { spec: { certificates: null, security: { tls: null } } }]) {
        expect(exporterRow(slug).reserves(item)).toEqual([]);
      }
    }
  });

  test("a Secret any listed resource's spec names is refused for every row of its namespace, with no request", async () => {
    const asked = [
      "su-login",
      "trust-root",
      "tls-pair",
      "repl-pair",
      "client-trust",
      "role-a-login",
      "role-b-login",
      "left-login",
      "pg-tls-pair",
      "pg-repl-pair",
      "mongo-key-pair",
      "mongo-trust",
      "mongo-agent-pair",
    ];
    // Every row that asks is listed before the resource whose spec names its Secret.
    for (const [index, name] of asked.entries()) {
      api.addCluster("team-a", `asks-${index}`, { bootstrap: { initdb: { secret: { name } } } });
    }
    api.addResource("mongo", "team-a", "asks-mongo", {
      users: [{ name: "u", db: "admin", connectionStringSecretName: "role-b-login", roles: [] }],
    });
    // This Cluster's initdb names its own superuser Secret, so its own row is refused as well.
    api.addCluster("team-a", "keeper", {
      certificates: {
        serverCASecret: "trust-root",
        serverTLSSecret: "tls-pair",
        replicationTLSSecret: "repl-pair",
        clientCASecret: "client-trust",
      },
      superuserSecret: { name: "su-login" },
      managed: {
        roles: [
          { name: "a", passwordSecret: { name: "role-a-login" } },
          { name: "b", passwordSecret: { name: "role-b-login" } },
        ],
      },
      bootstrap: { initdb: { secret: { name: "su-login" } } },
    });
    // A Cluster left out for a database Studio refuses still reserves what its spec names.
    api.addCluster("team-a", "odd", {
      superuserSecret: { name: "left-login" },
      bootstrap: { initdb: { database: 1 } },
    });
    api.addResource("pgo", "team-a", "pg", {
      users: [{ name: "u" }],
      customTLSSecret: { name: "pg-tls-pair" },
      customReplicationTLSSecret: { name: "pg-repl-pair" },
    });
    api.addResource("mongo", "team-a", "mdb", {
      security: {
        tls: {
          enabled: true,
          certificateKeySecretRef: { name: "mongo-key-pair" },
          caCertificateSecretRef: { name: "mongo-trust" },
        },
        authentication: { modes: ["SCRAM"], agentCertificateSecretRef: { name: "mongo-agent-pair" } },
      },
    });
    for (const name of asked) api.addSecret("team-a", name, { username: "u", password: "not-a-real-password-x" });
    const keeper = { kind: "cnpg", name: "keeper" };
    const reservers: Record<string, { kind: string; name: string }> = {
      "left-login": { kind: "cnpg", name: "odd" },
      "pg-tls-pair": { kind: "pgo", name: "pg" },
      "pg-repl-pair": { kind: "pgo", name: "pg" },
      "mongo-key-pair": { kind: "mongo", name: "mdb" },
      "mongo-trust": { kind: "mongo", name: "mdb" },
      "mongo-agent-pair": { kind: "mongo", name: "mdb" },
    };
    expect<unknown>(await scanWithoutRequests("cnpg,pgo,mongo")).toEqual([
      ...asked.map((name) => ({ name, problem: "reserved_name", reservedBy: reservers[name] ?? keeper })),
      { name: "su-login", problem: "reserved_name", reservedBy: keeper },
      // The kinds are listed in slug order, so the MongoDB Community row comes before the Crunchy PGO one.
      { name: "role-b-login", problem: "reserved_name", reservedBy: keeper },
      { name: "pg-pguser-u", problem: "no_database" },
    ]);
  });

  test("the reason names the first resource that reserves a name, none for an operator's name or an odd resource", async () => {
    api.addCluster("team-a", "asks-suffix", { bootstrap: { initdb: { secret: { name: "x-superuser" } } } });
    api.addCluster("team-a", "asks-odd", { bootstrap: { initdb: { secret: { name: "odd-login" } } } });
    api.addCluster("team-a", "asks-far", { bootstrap: { initdb: { secret: { name: "far-login" } } } });
    // keeper names x-superuser, reserved by its suffix anyway, and its own initdb Secret before later does.
    api.addCluster("team-a", "keeper", {
      superuserSecret: { name: "x-superuser" },
      managed: { roles: [{ name: "a", passwordSecret: { name: "twice-login" } }] },
      bootstrap: { initdb: { secret: { name: "twice-login" } } },
    });
    // A resource whose names are not Kubernetes names, or not of this namespace, is left out and reserves unnamed.
    api.addCluster("team-a", "Odd_Name", { superuserSecret: { name: "odd-login" } });
    api.scripted.set("/apis/postgres-operator.crunchydata.com/v1beta1/namespaces/team-a/postgresclusters", {
      status: 200,
      body: JSON.stringify({
        items: [
          {
            metadata: { namespace: "team-a", name: "later" },
            spec: { users: [{ name: "u" }], customTLSSecret: { name: "twice-login" } },
          },
          {
            metadata: { namespace: "team-b", name: "elsewhere" },
            spec: { users: [{ name: "u" }], customTLSSecret: { name: "far-login" } },
          },
        ],
      }),
    });
    expect<unknown>(await scanWithoutRequests("cnpg,pgo")).toEqual([
      { name: "x-superuser", problem: "reserved_name" },
      { name: "odd-login", problem: "reserved_name" },
      { name: "far-login", problem: "reserved_name" },
      { name: "twice-login", problem: "reserved_name", reservedBy: { kind: "cnpg", name: "keeper" } },
      { name: "later-pguser-u", problem: "no_database" },
    ]);
  });

  test("a resource past the database bound still reserves its Secrets for the rows within it", async () => {
    api.addCluster("team-a", "first", { bootstrap: { initdb: { secret: { name: "late-login" } } } });
    api.addCluster("team-a", "second");
    api.addCluster("team-a", "third", { superuserSecret: { name: "late-login" } });
    api.addSecret("team-a", "late-login", { username: "u", password: "not-a-real-password-x" });
    api.pageSize = 1;
    const result = await scan({
      client: client(),
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }),
      limits: limitsWith({ databases: 1 }),
    });
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect<unknown>(result.databases.map((entry) => entry.secret)).toEqual([
      { name: "late-login", problem: "reserved_name", reservedBy: { kind: "cnpg", name: "third" } },
    ]);
    expect(api.seen.some((seen) => seen.path.includes("/secrets/") || seen.path.includes("/services/"))).toBe(false);
  });

  /**
   * Resources in `namespace` that name `count` distinct Secrets in reserved fields, over five pages of one item and two
   * kinds: a PGO PostgresCluster names two, two Clusters' managed roles the rest, and a name given twice counts once.
   * The Cluster asks names one of them, orders has its own Secret.
   */
  function reserveNames(namespace: string, count: number): void {
    const roles = Array.from({ length: count - 2 }, (_, index) => ({
      name: `role${index}`,
      passwordSecret: { name: `wide-${index}-login` },
    }));
    api.addCluster(namespace, "wide-a", { managed: { roles: roles.slice(0, 2000) } });
    api.addCluster(namespace, "wide-b", {
      managed: { roles: [...roles.slice(2000), roles[0]] },
      superuserSecret: { name: "pg-tls-pair" },
    });
    api.addCluster(namespace, "asks", { bootstrap: { initdb: { secret: { name: "wide-7-login" } } } });
    api.addCluster(namespace, "orders");
    api.addAppSecret(namespace, "orders", { username: "orders", password: PASSWORD_A, dbname: "orders", port: "5432" });
    api.addResource("pgo", namespace, "pg", {
      users: [{ name: "u" }],
      customTLSSecret: { name: "pg-tls-pair" },
      customReplicationTLSSecret: { name: "pg-repl-pair" },
    });
    api.pageSize = 1;
  }

  test(`each namespace may reserve ${LIMITS.reservedNames} Secret names, across kinds and pages`, async () => {
    reserveNames("team-a", LIMITS.reservedNames);
    reserveNames("team-b", LIMITS.reservedNames);
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_KINDS: "cnpg,pgo" }) });
    expect(result.ok).toBe(true);
    expect(result.namespaces.map((namespace) => namespace.status)).toEqual([{ ok: true }, { ok: true }]);
    const rows = [
      { name: "wide-a-app", problem: "not_found" },
      { name: "wide-b-app", problem: "not_found" },
      { name: "wide-7-login", problem: "reserved_name", reservedBy: { kind: "cnpg", name: "wide-a" } },
      { name: "orders-app", data: { username: "orders", password: PASSWORD_A, dbname: "orders", port: "5432" } },
      { name: "pg-pguser-u", problem: "no_database" },
    ];
    expect<unknown>(result.databases.map((entry) => entry.secret)).toEqual([...rows, ...rows]);
  });

  test(`a namespace whose resources reserve more than ${LIMITS.reservedNames} Secret names is withdrawn`, async () => {
    reserveNames("team-a", LIMITS.reservedNames + 1);
    api.addCluster("team-b", "analytics");
    api.addAppSecret("team-b", "analytics", { username: "app", password: PASSWORD_B, dbname: "app", port: "5432" });
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_KINDS: "cnpg,pgo" }) });
    expect(result.ok).toBe(true);
    expect(result.namespaces).toEqual([
      {
        name: "team-a",
        status: {
          ok: false,
          code: "limit_exceeded",
          message:
            "the resources listed in team-a name more than 4096 distinct Secrets in the spec fields the exporter reserves, the most it keeps for one namespace",
        },
      },
      { name: "team-b", status: { ok: true } },
    ]);
    expect(result.databases.map((entry) => entry.resource.metadata.name)).toEqual(["analytics"]);
    expect(api.seen.some((seen) => /\/namespaces\/team-a\/(secrets|services)\//.test(seen.path))).toBe(false);
  });

  test("after listing, a namespace keeps only the reserved names its kept rows' Secrets have", async () => {
    reserveNames("team-a", LIMITS.reservedNames);
    const settings = config({ KUBERNETES_DISCOVERY_KINDS: "cnpg,pgo" });
    const full = await listing({ client: client(), config: settings, namespace: "team-a", limits: LIMITS });
    expect(full.status).toEqual({ ok: true });
    expect(full.found).toHaveLength(5);
    expect([...(full.reserved?.keys() ?? [])]).toEqual(["wide-7-login"]);
    // A row past the database bound is not kept, so the name it asks for is not kept either.
    const bound = limitsWith({ databases: 2 });
    const cut = await listing({ client: client(), config: settings, namespace: "team-a", limits: bound });
    expect(cut.found?.map((candidate) => candidate.secretName)).toEqual(["wide-a-app", "wide-b-app"]);
    expect([...(cut.reserved?.keys() ?? [])]).toEqual([]);
  });
});

describe("the Service check", () => {
  const DATA = { username: "orders", password: PASSWORD_A, dbname: "orders", port: "5432" };
  const SERVICE_PATH = "/api/v1/namespaces/team-a/services/orders-rw";

  /** The Cluster orders in team-a with its <name>-app Secret, and the read-write Service `shape` describes. */
  function ordersWith(shape: ServiceShape | null) {
    api.addCluster("team-a", "orders", {}, { service: false });
    api.addAppSecret("team-a", "orders", DATA);
    const resource = api.addResource("cnpg", "team-a", "orders");
    if (shape !== null) api.addService("team-a", "orders-rw", shape);
    return resource;
  }

  async function ordersSecret() {
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    if (!result.ok) throw new Error(result.status.message);
    return result.databases[0].secret;
  }

  const secretRequests = () => api.seen.filter((seen) => seen.path.includes("/secrets/")).length;

  test("passes a Service with a selector, and reads the Secret after it", async () => {
    ordersWith({ selector: { "cnpg.io/cluster": "orders" } });
    expect(await ordersSecret()).toEqual({ name: "orders-app", data: DATA });
    const paths = api.seen.map((seen) => seen.path);
    expect(paths.indexOf(SERVICE_PATH)).toBeLessThan(paths.indexOf("/api/v1/namespaces/team-a/secrets/orders-app"));
  });

  test("passes a selector-less Service controlled by the row's resource, as PGO's primary Service is", async () => {
    const resource = ordersWith(null);
    api.addService("team-a", "orders-rw", { selector: null, owners: [ownerReference(resource)] });
    expect(await ordersSecret()).toEqual({ name: "orders-app", data: DATA });
  });

  test("refuses an ExternalName Service, whatever else it holds", async () => {
    const resource = ordersWith(null);
    api.addService("team-a", "orders-rw", {
      type: "ExternalName",
      selector: { "cnpg.io/cluster": "orders" },
      owners: [ownerReference(resource)],
    });
    expect(await ordersSecret()).toEqual({ name: "orders-app", problem: "service_external_name" });
    expect(secretRequests()).toBe(0);
  });

  test.each([
    ["no owner", () => []],
    ["another uid", (r: Record<string, unknown>) => [{ ...r, uid: "uid-team-a-other" }]],
    ["another kind", (r: Record<string, unknown>) => [{ ...r, kind: "Pooler" }]],
    ["another group", (r: Record<string, unknown>) => [{ ...r, apiVersion: "postgresql.k8s.enterprisedb.io/v1" }]],
    ["controller false", (r: Record<string, unknown>) => [{ ...r, controller: false }]],
    ["controller absent", (r: Record<string, unknown>) => [{ ...r, controller: undefined }]],
  ])("refuses a selector-less Service with %s", async (_, owners) => {
    const resource = ordersWith(null);
    api.addService("team-a", "orders-rw", { selector: null, owners: owners(ownerReference(resource)) });
    expect(await ordersSecret()).toEqual({ name: "orders-app", problem: "service_not_controlled" });
    // An empty selector selects nothing, as no selector does.
    api.addService("team-a", "orders-rw", { selector: {}, owners: owners(ownerReference(resource)) });
    expect(await ordersSecret()).toEqual({ name: "orders-app", problem: "service_not_controlled" });
    expect(secretRequests()).toBe(0);
  });

  test("refuses a Service name that is not a DNS-1035 label as service_invalid_name, with no request", async () => {
    const name = "a".repeat(61);
    api.addCluster("team-a", name, {}, { service: false });
    api.addCluster("team-a", "9lives", {}, { service: false });
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    expect(result.databases.map((entry) => entry.secret)).toEqual([
      { name: `${name}-app`, problem: "service_invalid_name" },
      { name: "9lives-app", problem: "service_invalid_name" },
    ]);
    expect(api.seen.some((seen) => seen.path.includes("/services/") || seen.path.includes("/secrets/"))).toBe(false);
  });

  test("refuses a Service it may not get as service_forbidden, and one that does not exist as service_not_found", async () => {
    ordersWith(null);
    api.scripted.set(SERVICE_PATH, { status: 403, body: statusBody(403, "Forbidden", "services is forbidden") });
    expect(await ordersSecret()).toEqual({ name: "orders-app", problem: "service_forbidden" });
    api.scripted.clear();
    expect(await ordersSecret()).toEqual({ name: "orders-app", problem: "service_not_found" });
    expect(secretRequests()).toBe(0);
  });

  test("fails the scan on any other answer to a Service GET, and the exporter keeps its last good export", async () => {
    ordersWith({ selector: { "cnpg.io/cluster": "orders" } });
    const exporter = createExporter({
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }),
      client: client(),
      now: () => T0,
      info: () => {},
      warn: () => {},
    });
    expect(await exporter.scanAndWrite()).toBe(true);
    const good = api.writtenExport() as { databases: unknown[] };
    api.scripted.set(SERVICE_PATH, { status: 500, body: statusBody(500, "InternalError", "etcd is sad") });
    const before = secretRequests();
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }) });
    expect(result).toMatchObject({ ok: false, status: { code: "api_error", httpStatus: 500 } });
    expect(await exporter.scanAndWrite()).toBe(true);
    expect((api.writtenExport() as { databases: unknown[]; status: { ok: boolean } }).databases).toEqual(
      good.databases,
    );
    expect((api.writtenExport() as { status: { ok: boolean } }).status.ok).toBe(false);
    expect(secretRequests() - before).toBe(2);
  });

  test("gets each Service once per scan, for every user of one resource", async () => {
    const resource = api.addResource("pgo", "team-a", "analytics", {
      users: [
        { name: "analyst", databases: ["analytics"] },
        { name: "reporter", databases: ["analytics"] },
      ],
    });
    api.addService("team-a", "analytics-primary", { selector: null, owners: [ownerReference(resource)] });
    for (const user of ["analyst", "reporter"]) {
      api.addSecret(
        "team-a",
        `analytics-pguser-${user}`,
        { user, password: PASSWORD_B, host: "analytics-primary.team-a.svc", port: "5432", dbname: "analytics" },
        "Opaque",
        { ownerReferences: [ownerReference(resource)] },
      );
    }
    const result = await scan({
      client: client(),
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a", KUBERNETES_DISCOVERY_KINDS: "pgo" }),
    });
    expect(result.databases.map((entry) => entry.secret.name)).toEqual([
      "analytics-pguser-analyst",
      "analytics-pguser-reporter",
    ]);
    expect(result.databases.every((entry) => entry.secret.data !== undefined)).toBe(true);
    expect(
      api.seen.filter((seen) => seen.path === "/api/v1/namespaces/team-a/services/analytics-primary"),
    ).toHaveLength(1);
  });

  test("serviceProblem: the rule itself", () => {
    const row = exporterRow("cnpg");
    const owner = { apiVersion: "postgresql.cnpg.io/v1", kind: "Cluster", name: "orders", uid: "u", controller: true };
    const service = (spec: Record<string, unknown>, owners?: unknown) => ({
      metadata: { name: "orders-rw", ...(owners === undefined ? {} : { ownerReferences: owners }) },
      spec,
    });
    expect(serviceProblem(service({ type: "ClusterIP", selector: { a: "b" } }), row, "u")).toBeNull();
    expect(serviceProblem(service({ type: "ClusterIP" }, [owner]), row, "u")).toBeNull();
    expect(serviceProblem(service({ type: "ExternalName", selector: { a: "b" } }, [owner]), row, "u")).toBe(
      "service_external_name",
    );
    expect(serviceProblem(service({ type: "ClusterIP" }, [owner]), row, undefined)).toBe("service_not_controlled");
    expect(serviceProblem(service({ type: "ClusterIP" }, "x"), row, "u")).toBe("service_not_controlled");
    expect(serviceProblem(service({ type: "ClusterIP" }, [{ ...owner, apiVersion: "v1" }]), row, "u")).toBe(
      "service_not_controlled",
    );
    expect(serviceProblem({}, row, "u")).toBe("service_not_controlled");
  });
});

describe("Secret checks per kind", () => {
  const caseOf = (slug: string, user?: string) =>
    GOLDEN_CASES.find((c) => goldenRow(c).slug === slug && (user === undefined || c.user === user)) as GoldenCase;

  /** Scans the golden case of `slug` alone, after `change` edits its stored Secret, and returns its Secret entry. */
  async function goldenSecret(
    slug: string,
    change: (secret: { type?: string; metadata: Record<string, unknown>; data?: Record<string, string> }) => void,
    user?: string,
  ) {
    const c = caseOf(slug, user);
    api.addGoldenCase(c);
    const { namespace } = c.resource.metadata;
    change(api.secrets.get(`${namespace}/${c.secretName}`) as never);
    const result = await scan({
      client: client(),
      config: config({ KUBERNETES_DISCOVERY_NAMESPACES: namespace, KUBERNETES_DISCOVERY_KINDS: slug }),
    });
    if (!result.ok) throw new Error(result.status.message);
    const entry = result.databases.find((database) => database.secret.name === c.secretName);
    return entry?.secret;
  }

  const encoded = (value: string) => Buffer.from(value).toString("base64");

  test.each([["cnpg"], ["edbpg"], ["pgo"], ["mongo"]])("exports the golden %s Secret's kept keys", async (slug) => {
    const c = caseOf(slug);
    expect(await goldenSecret(slug, () => {})).toEqual({ name: c.secretName, data: goldenEntry(c).secret.data });
  });

  const OTHER_TYPES = ["kubernetes.io/basic-auth", "Opaque", undefined, "kubernetes.io/tls"];
  test.each(
    ["cnpg", "edbpg", "pgo", "mongo"].flatMap((slug) =>
      OTHER_TYPES.filter((type) => type !== caseOf(slug).secretType).map((type) => [slug, String(type), type] as const),
    ),
  )("refuses a %s Secret of type %s as wrong_type", async (slug, _, type) => {
    expect(
      await goldenSecret(slug, (secret) => {
        secret.type = type;
      }),
    ).toEqual({ name: caseOf(slug).secretName, problem: "wrong_type" });
  });

  test("ties each kind's Secret to its resource by that kind's own rule", async () => {
    const untie =
      (labels?: Record<string, string>, owners?: unknown[]) => (secret: { metadata: Record<string, unknown> }) => {
        delete secret.metadata.labels;
        delete secret.metadata.ownerReferences;
        if (labels !== undefined) secret.metadata.labels = labels;
        if (owners !== undefined) secret.metadata.ownerReferences = owners;
      };
    expect(await goldenSecret("edbpg", untie({ "k8s.enterprisedb.io/cluster": "ledger" }))).toMatchObject({ data: {} });
    api.reset();
    expect(await goldenSecret("edbpg", untie({ "cnpg.io/cluster": "ledger" }))).toEqual({
      name: "ledger-app",
      problem: "not_owned",
    });
    api.reset();
    expect(await goldenSecret("cnpg", untie({ "k8s.enterprisedb.io/cluster": "orders" }))).toEqual({
      name: "orders-app",
      problem: "not_owned",
    });
  });

  test.each(
    ["pgo", "mongo"].flatMap((slug) =>
      [
        [
          "its cluster label",
          { "postgres-operator.crunchydata.com/cluster": caseOf(slug).resource.metadata.name },
          undefined,
        ],
        [
          "another resource's ownerReference",
          undefined,
          [{ apiVersion: "v1", kind: "X", name: "x", uid: "uid-x", controller: true }],
        ],
        ["no tie", undefined, undefined],
      ].map(([how, labels, owners]) => [slug, how, labels, owners] as const),
    ),
  )("refuses a %s Secret tied by %s only, as not_owned: the uid decides", async (slug, _, labels, owners) => {
    const secret = await goldenSecret(slug, (stored) => {
      delete stored.metadata.labels;
      delete stored.metadata.ownerReferences;
      if (labels !== undefined) stored.metadata.labels = labels;
      if (owners !== undefined) stored.metadata.ownerReferences = owners;
    });
    expect(secret).toEqual({ name: caseOf(slug).secretName, problem: "not_owned" });
  });

  test.each([["cnpg"], ["edbpg"], ["pgo"], ["mongo"]])(
    "discards a %s Secret holding a key outside its row's measured set, whole, without naming the key",
    async (slug) => {
      const odd = "tls.key-not-in-any-contract";
      const secret = await goldenSecret(slug, (stored) => {
        (stored.data as Record<string, string>)[odd] = encoded("not-a-real-private-key");
      });
      expect(secret).toEqual({ name: caseOf(slug).secretName, problem: "unexpected_key" });
      expect(JSON.stringify(secret)).not.toContain(odd);
    },
  );

  test("allows PGO's PgBouncer keys, which it measured, and never keeps them", async () => {
    const pgbouncer = await goldenSecret("pgo", (stored) => {
      (stored.data as Record<string, string>)["pgbouncer-host"] = encoded("analytics-pgbouncer.team-b.svc");
    });
    expect(Object.keys(pgbouncer?.data ?? {}).sort()).toEqual(["dbname", "host", "password", "port", "user"]);
  });

  test("names a missing required key of each kind", async () => {
    const drop = (key: string) => (stored: { data?: Record<string, string> }) => {
      delete (stored.data as Record<string, string>)[key];
    };
    expect(await goldenSecret("pgo", drop("dbname"))).toEqual({
      name: "analytics-pguser-analyst",
      problem: "missing_key",
      key: "dbname",
    });
    api.reset();
    expect(await goldenSecret("mongo", drop("connectionString.standard"))).toEqual({
      name: "catalog-admin-appuser",
      problem: "missing_key",
      key: "connectionString.standard",
    });
    api.reset();
    const billing = GOLDEN_CASES.find((c) => c.secretName === "billing-owner") as GoldenCase;
    api.addGoldenCase(billing);
    drop("password")(api.secrets.get("prod/billing-owner") as never);
    const result = await scan({ client: client(), config: config({ KUBERNETES_DISCOVERY_NAMESPACES: "prod" }) });
    expect(result.databases[0].secret).toEqual({ name: "billing-owner", problem: "missing_key", key: "password" });
  });

  test("names a kept value over the bound or not UTF-8 text as invalid_value", async () => {
    expect(
      await goldenSecret("pgo", (stored) => {
        (stored.data as Record<string, string>).password = encoded("p".repeat(LIMITS.valueBytes + 1));
      }),
    ).toEqual({ name: "analytics-pguser-analyst", problem: "invalid_value", key: "password" });
    api.reset();
    expect(
      await goldenSecret("mongo", (stored) => {
        (stored.data as Record<string, string>)["connectionString.standard"] = Buffer.from([0xc3, 0x28]).toString(
          "base64",
        );
      }),
    ).toEqual({ name: "catalog-admin-appuser", problem: "invalid_value", key: "connectionString.standard" });
  });

  test("no request outside the contract names on the golden namespace, <name>-cluster-cert and pgo-root-cacert among them", async () => {
    for (const c of GOLDEN_CASES.filter((x) => ["team-b", "team-m"].includes(x.resource.metadata.namespace))) {
      api.addGoldenCase(c);
    }
    const bystanders = [
      ["team-b", "analytics-ca"],
      ["team-b", "analytics-replication"],
      ["team-b", "analytics-server"],
      ["team-b", "analytics-superuser"],
      ["team-b", "analytics-cluster-cert"],
      ["team-b", "analytics-replication-cert"],
      ["team-b", "analytics-instance1-rvh7-certs"],
      ["team-b", "analytics-pgbackrest"],
      ["team-b", "pgo-root-cacert"],
      ["team-m", "catalog-keyfile"],
      ["team-m", "catalog-agent-password"],
      ["team-m", "catalog-config"],
      ["team-m", "appuser-scram-scram-credentials"],
      ["team-m", "appuser-password"],
    ];
    for (const [namespace, name] of bystanders)
      api.addSecret(namespace, name, { "tls.key": "not-a-real-private-key" }, "Opaque");
    const result = await scan({
      client: client(),
      config: config({
        KUBERNETES_DISCOVERY_NAMESPACES: "team-b,team-m",
        KUBERNETES_DISCOVERY_KINDS: "cnpg,pgo,mongo",
      }),
    });
    expect(result.databases.every((entry) => entry.secret.data !== undefined)).toBe(true);
    const secretPaths = api.seen.map((seen) => seen.path).filter((path) => path.includes("/secrets"));
    expect(secretPaths.sort()).toEqual(
      [
        "/api/v1/namespaces/team-b/secrets/analytics-app",
        "/api/v1/namespaces/team-b/secrets/analytics-pguser-analyst",
        "/api/v1/namespaces/team-b/secrets/analytics-pguser-reporter",
        "/api/v1/namespaces/team-b/secrets/metrics-pguser-metrics",
        "/api/v1/namespaces/team-m/secrets/catalog-admin-appuser",
      ].sort(),
    );
    // It never lists or watches Secrets or Services.
    for (const seen of api.seen) {
      expect(seen.method).toBe("GET");
      expect(seen.path).not.toMatch(/\/(secrets|services)(\?|$)/);
      expect(seen.path).not.toContain("watch");
    }
  });

  test("never writes a Secret value or the token to a log line or the export, over every problem path", async () => {
    const values: string[] = [];
    const add = (name: string, data: Record<string, string>, type: string, metadata: Record<string, unknown>) => {
      values.push(...Object.values(data));
      api.addSecret("team-a", name, data, type, metadata);
    };
    const owned = (name: string) => ({
      ownerReferences: [{ uid: `uid-team-a-${name}` }],
      labels: { "cnpg.io/cluster": name },
    });
    const app = (name: string) => ({
      username: `user-${name}`,
      password: `not-a-real-password-${name}`,
      dbname: "d",
      port: "5432",
    });
    api.addCluster("team-a", "typed");
    add("typed-app", app("typed"), "Opaque", owned("typed"));
    api.addCluster("team-a", "foreign");
    add("foreign-app", app("foreign"), "kubernetes.io/basic-auth", {});
    api.addCluster("team-a", "extra");
    add(
      "extra-app",
      { ...app("extra"), "tls.key": "not-a-real-private-key-extra" },
      "kubernetes.io/basic-auth",
      owned("extra"),
    );
    api.addCluster("team-a", "short");
    add("short-app", { password: "not-a-real-password-short" }, "kubernetes.io/basic-auth", owned("short"));
    api.addCluster("team-a", "long");
    add(
      "long-app",
      { ...app("long"), password: `not-a-real-password-long-${"x".repeat(LIMITS.valueBytes)}` },
      "kubernetes.io/basic-auth",
      owned("long"),
    );
    api.addCluster("team-a", "alias", {}, { service: false });
    api.addService("team-a", "alias-rw", { type: "ExternalName" });
    add("alias-app", app("alias"), "kubernetes.io/basic-auth", owned("alias"));
    api.addCluster("team-a", "reserved", { bootstrap: { initdb: { secret: { name: "reserved-superuser" } } } });
    add("reserved-superuser", app("reserved"), "kubernetes.io/basic-auth", {});
    const output = logs();
    expect(
      await main({
        env: api.env({ KUBERNETES_DISCOVERY_NAMESPACES: "team-a" }),
        now: () => T0,
        stdout: output.stdout,
        stderr: output.stderr,
      }),
    ).toBe(0);
    const written = JSON.stringify(api.writtenExport());
    const problems = (api.writtenExport() as { databases: { secret: { problem?: string } }[] }).databases.map(
      (entry) => entry.secret.problem,
    );
    expect(problems).toEqual([
      "wrong_type",
      "not_owned",
      "unexpected_key",
      "missing_key",
      "invalid_value",
      "service_external_name",
      "reserved_name",
    ]);
    // The user names and passwords are distinct; the database name and port are not values worth hiding.
    for (const value of values.filter((text) => text.startsWith("not-a-real") || text.startsWith("user-"))) {
      expect(written).not.toContain(value);
      expect(output.all()).not.toContain(value);
    }
    expect(written).not.toContain("tls.key");
    expect(output.all()).not.toContain("tls.key");
    expect(written).not.toContain(FAKE_DISCOVERY_TOKEN);
    expect(output.all()).not.toContain(FAKE_DISCOVERY_TOKEN);
    // The token travels in the Authorization header of every request, and nowhere else.
    for (const seen of api.seen) {
      expect(seen.authorization).toBe(`Bearer ${FAKE_DISCOVERY_TOKEN}`);
      expect(seen.path).not.toContain(FAKE_DISCOVERY_TOKEN);
      expect(JSON.stringify(seen.body ?? null)).not.toContain(FAKE_DISCOVERY_TOKEN);
    }
  });
});

describe("buildExport and serializeExport", () => {
  const status = { ok: true };
  const namespaces = [{ name: "team-a", status: { ok: true } }];

  test("writes the last good scan with this attempt's status and time", () => {
    const data = buildExport({ now: T0, status, generatedAt: "2026-10-28T07:59:00.000Z", namespaces, databases: [] });
    expect(data).toEqual({
      version: 2,
      platform: "kubernetes",
      generatedAt: "2026-10-28T07:59:00.000Z",
      checkedAt: new Date(T0).toISOString(),
      status: { ok: true },
      namespaces,
      databases: [],
    });
  });

  test("before the first successful scan, exports no namespace and no database", () => {
    const data = buildExport({
      now: T0,
      status: { ok: false, code: "api_error", httpStatus: 500, message: "m" },
      generatedAt: null,
      namespaces,
      databases: [{}],
    });
    expect(data).toMatchObject({ generatedAt: null, namespaces: [], databases: [], status: { httpStatus: 500 } });
  });

  test("keeps an export under the bound whole, and cuts the databases of one over it, in order", () => {
    const database = (index: number) => ({
      kind: "cnpg",
      resource: { metadata: { namespace: "team-a", name: `db-${index}` } },
      secret: { name: `db-${index}-app`, data: { password: "x".repeat(1000) } },
    });
    const data = buildExport({ now: T0, status, generatedAt: null, namespaces, databases: [] });
    const whole = { ...data, generatedAt: new Date(T0).toISOString(), databases: [database(0), database(1)] };
    expect(JSON.parse(serializeExport(whole))).toEqual(whole);
    const size = Buffer.byteLength(JSON.stringify({ ...whole, databases: [database(0)] }));
    const cut = JSON.parse(serializeExport(whole, limitsWith({ exportBytes: size + 500 })));
    expect(cut.databases).toEqual([database(0)]);
    expect(cut.status).toEqual({
      ok: false,
      code: "limit_exceeded",
      message: `the export would exceed ${size + 500} bytes; each namespace kept a fair share and the rest was left out`,
    });
    const failing = { ...whole, status: { ok: false, code: "api_error", message: "m" } };
    expect(JSON.parse(serializeExport(failing, limitsWith({ exportBytes: size + 500 }))).status).toEqual(
      failing.status,
    );
  });

  // A namespace's editors choose its Secrets' values, up to 1024 bytes each, so cutting in order would let the first
  // namespace's large values push every later namespace out of the export.
  test("shares the export's bytes fairly among the namespaces", () => {
    const database = (namespace: string, index: number, bytes: number) => ({
      kind: "cnpg",
      resource: { metadata: { namespace, name: `db-${index}` } },
      secret: { name: `db-${index}-app`, data: { password: "x".repeat(bytes) } },
    });
    const large = Array.from({ length: 6 }, (_, index) => database("team-a", index, 1000));
    const small = [database("team-b", 0, 10), database("team-b", 1, 10)];
    const whole = {
      ...buildExport({ now: T0, status, generatedAt: new Date(T0).toISOString(), namespaces, databases: [] }),
      databases: [...large, ...small],
    };
    // Room for four of team-a's databases and a little more: in order, team-a would take it all.
    const limited = (bytes: number) => ({
      ok: false,
      code: "limit_exceeded",
      message: `the export would exceed ${bytes} bytes; each namespace kept a fair share and the rest was left out`,
    });
    const room = 4 * (Buffer.byteLength(JSON.stringify(large[0])) + 1) + 20;
    let bound = 0;
    for (let round = 0; round < 3; round += 1) {
      bound = Buffer.byteLength(JSON.stringify({ ...whole, status: limited(bound), databases: [] })) + room;
    }
    const text = serializeExport(whole, limitsWith({ exportBytes: bound }));
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(bound);
    expect(JSON.parse(text)).toMatchObject({ status: limited(bound), databases: [...large.slice(0, 3), ...small] });
  });
});

describe("fairShares", () => {
  test("gives every group all of its items when they fit the budget", () => {
    expect(fairShares([[1, 1], [1], []], 5)).toEqual([2, 1, 0]);
  });

  test("leaves what a small group does not need to the larger ones, and cuts each to an equal share at least", () => {
    expect(fairShares([[1, 1, 1, 1, 1, 1], [1], [1, 1, 1]], 6)).toEqual([3, 1, 2]);
    expect(
      fairShares(
        [
          [1, 1, 1, 1],
          [1, 1, 1, 1],
        ],
        5,
      ),
    ).toEqual([2, 3]);
  });

  test("keeps a prefix of each group by size, never an item past its share", () => {
    expect(
      fairShares(
        [
          [30, 30, 30],
          [5, 5],
        ],
        70,
      ),
    ).toEqual([2, 2]);
    expect(fairShares([[100], [5]], 50)).toEqual([0, 1]);
  });

  test("keeps nothing of a budget of zero or less", () => {
    expect(fairShares([[1], [1]], 0)).toEqual([0, 0]);
    expect(fairShares([[1]], -5)).toEqual([0]);
  });
});

describe("writeExport", () => {
  test("puts the export into the Secret it read, keeping its metadata, type and resourceVersion precondition", async () => {
    await writeExport({ client: client(), config: config(), text: '{"version":1}' });
    const [read, put] = api.seen;
    expect([read.method, read.path, put.method, put.path]).toEqual(["GET", EXPORT_PATH, "PUT", EXPORT_PATH]);
    const body = put.body as { metadata: Record<string, unknown>; type: string; data: Record<string, string> };
    expect(body.metadata).toMatchObject({
      name: "libredb-studio-discovery-export",
      namespace: "libredb-studio",
      labels: { "app.kubernetes.io/managed-by": "Helm" },
      annotations: { "meta.helm.sh/release-name": "libredb-studio" },
    });
    expect(body.metadata.managedFields).toBeUndefined();
    expect(body.type).toBe("Opaque");
    expect(Object.keys(body.data)).toEqual(["export.json"]);
    expect(api.writtenExport()).toEqual({ version: 1 });
  });

  test("re-reads and retries once on a conflict, and fails on a second", async () => {
    api.conflictsBeforePut = 1;
    await writeExport({ client: client(), config: config(), text: '{"try":1}' });
    expect(api.seen.map((seen) => seen.method)).toEqual(["GET", "PUT", "GET", "PUT"]);
    expect(api.writtenExport()).toEqual({ try: 1 });

    api.seen.length = 0;
    api.conflictsBeforePut = 2;
    expect(await rejection(writeExport({ client: client(), config: config(), text: '{"try":2}' }))).toMatchObject({
      statusCode: 409,
    });
    expect(api.seen.map((seen) => seen.method)).toEqual(["GET", "PUT", "GET", "PUT"]);
    expect(api.writtenExport()).toEqual({ try: 1 });
  });

  test("fails without creating anything when the export Secret does not exist", async () => {
    api.secrets.clear();
    expect(await rejection(writeExport({ client: client(), config: config(), text: "{}" }))).toMatchObject({
      statusCode: 404,
      message: `GET ${EXPORT_PATH} answered HTTP 404: secrets "libredb-studio-discovery-export" not found`,
    });
    expect(api.seen.map((seen) => seen.method)).toEqual(["GET"]);
  });
});

describe("createExporter", () => {
  test("a failed scan keeps the last good databases and generatedAt, and updates the status and checkedAt", async () => {
    seedLab();
    let clock = T0;
    const out = logs();
    const exporter = createExporter({
      config: config(),
      client: client(),
      now: () => clock,
      info: (line: string) => out.stdout(`${line}\n`),
      warn: (line: string) => out.stderr(`${line}\n`),
    });
    expect(await exporter.scanAndWrite()).toBe(true);
    const first = api.writtenExport() as Record<string, unknown>;
    expect(first).toMatchObject({ generatedAt: new Date(T0).toISOString(), status: { ok: true } });

    clock = T0 + 30_000;
    api.scripted.set("/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters", {
      status: 503,
      body: statusBody(503, "ServiceUnavailable", "the server is currently unable to handle the request"),
    });
    expect(await exporter.scanAndWrite()).toBe(true);
    const second = api.writtenExport() as Record<string, unknown>;
    expect(second).toMatchObject({
      generatedAt: new Date(T0).toISOString(),
      checkedAt: new Date(T0 + 30_000).toISOString(),
      status: { ok: false, code: "api_error", httpStatus: 503 },
    });
    expect(second.databases).toEqual(first.databases);
    expect(second.namespaces).toEqual(first.namespaces);
    expect(out.out.join("")).toBe("scan ok: 2 databases in 2 namespaces exported\n");
    expect(out.err.join("")).toBe(
      "scan failed: api_error: GET /apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters answered HTTP 503: the server is currently unable to handle the request\n",
    );
  });

  test("logs a changed summary once, with the namespaces it could not read and what it left out or cut", async () => {
    seedLab();
    api.forbiddenNamespaces.add("team-b");
    api.addCluster("team-a", "odd", { bootstrap: { initdb: { secret: { name: "Not_A_Name" } } } });
    api.addCluster("team-a", "reports");
    const out = logs();
    const exporter = createExporter({
      config: config(),
      client: client(),
      now: () => T0,
      info: (line: string) => out.stdout(`${line}\n`),
      warn: (line: string) => out.stderr(`${line}\n`),
      limits: limitsWith({ databases: 1 }),
    });
    await exporter.scanAndWrite();
    await exporter.scanAndWrite();
    expect(out.out).toEqual([
      "scan ok: 1 databases in 2 namespaces exported, 1 namespaces could not be read, 1 resources left out, cut to fair shares of 1\n",
    ]);
    expect((api.writtenExport() as { status: unknown }).status).toEqual({
      ok: false,
      code: "limit_exceeded",
      message:
        "more than 1 databases in the discovered namespaces; each namespace kept a fair share and the rest was left out",
    });

    const second = logs();
    const again = createExporter({
      config: config(),
      client: client(),
      now: () => T0,
      info: (line: string) => second.stdout(`${line}\n`),
      warn: (line: string) => second.stderr(`${line}\n`),
    });
    await again.scanAndWrite();
    expect(second.out).toEqual([
      "scan ok: 2 databases in 2 namespaces exported, 1 namespaces could not be read, 1 resources left out\n",
    ]);
  });

  test("reports a write it could not make, and writes nothing", async () => {
    seedLab();
    api.secrets.delete("libredb-studio/libredb-studio-discovery-export");
    const out = logs();
    const exporter = createExporter({
      config: config(),
      client: client(),
      now: () => T0,
      info: (line: string) => out.stdout(`${line}\n`),
      warn: (line: string) => out.stderr(`${line}\n`),
    });
    expect(await exporter.scanAndWrite()).toBe(false);
    expect(out.err).toEqual([
      `write failed: api_error: GET ${EXPORT_PATH} answered HTTP 404: secrets "libredb-studio-discovery-export" not found\n`,
    ]);
  });

  test("never writes a Secret value to a log line", async () => {
    seedLab();
    const out = logs();
    const exporter = createExporter({
      config: config(),
      client: client(),
      now: () => T0,
      info: (line: string) => out.stdout(`${line}\n`),
      warn: (line: string) => out.stderr(`${line}\n`),
    });
    await exporter.scanAndWrite();
    api.scripted.set("/api/v1/namespaces/team-b/secrets/analytics-app", {
      status: 200,
      body: `{"data":{"password":"${PASSWORD_B}"`,
    });
    await exporter.scanAndWrite();
    api.scripted.set(EXPORT_PATH, { status: 500, body: statusBody(500, "x", "y") });
    await exporter.scanAndWrite();
    for (const password of [PASSWORD_A, PASSWORD_B]) expect(out.all()).not.toContain(password);
    expect(out.all()).toContain("scan failed");
    expect(out.all()).toContain("write failed");
  });
});

describe("main", () => {
  test("refuses a configuration it cannot honour with exit code 2, before any request", async () => {
    const out = logs();
    const code = await main({
      env: { KUBERNETES_DISCOVERY_NAMESPACES: "team-a", LIBREDB_BUNDLED_PROVIDERS_DIR: api.bundledDirectory },
      stdout: out.stdout,
      stderr: out.stderr,
    });
    expect(code).toBe(2);
    expect(out.err.join("")).toBe(
      "libredb-kubernetes-discovery: invalid configuration: KUBERNETES_DISCOVERY_EXPORT_SECRET must name the export Secret as <namespace>/<name>, such as libredb-studio/libredb-studio-discovery-export\n",
    );
    expect(api.seen).toHaveLength(0);
  });

  /** main's exit code and its log, run against the fake API with the bundled providers directory `directory`. */
  async function runWithBundled(directory: string | undefined) {
    const out = logs();
    const env: Record<string, string> = { ...api.env() };
    if (directory === undefined) delete env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    else env.LIBREDB_BUNDLED_PROVIDERS_DIR = directory;
    const code = await main({ env, now: () => T0, stdout: out.stdout, stderr: out.stderr });
    return { code, out };
  }

  test("stops before any request, with exit code 2 and a reason naming the variable or the file and never its text, without the variable, a readable lock or a readable manifest under the size cap", async () => {
    const marker = crypto.randomUUID();
    const unset = await runWithBundled(undefined);
    expect(unset.code).toBe(2);
    expect(unset.out.err.join("")).toBe(
      "libredb-kubernetes-discovery: invalid configuration: LIBREDB_BUNDLED_PROVIDERS_DIR is not set, and the bundled packages' manifests are read from it\n",
    );
    const [first, ...rest] = committedBundledPackages();
    if (first === undefined) throw new Error("no package is bundled");
    const committed = [first, ...rest];
    const broken: { packages: BundledPackage[]; lock?: string; names: string }[] = [
      { packages: [...committed], lock: `{"entries": "${marker}"`, names: "providers.lock.json is not JSON" },
      {
        packages: [{ ...first, manifest: `${marker} {` }, ...rest],
        names: "libredb-provider.json is not JSON",
      },
      {
        packages: [{ ...first, manifest: { marker, pad: "x".repeat(BUNDLED_FILE_BYTES) } }, ...rest],
        names: `libredb-provider.json is over ${BUNDLED_FILE_BYTES} bytes`,
      },
    ];
    for (const { packages, lock, names } of broken) {
      const directory = writeBundledProviders(packages);
      try {
        if (lock !== undefined) writeFileSync(join(directory, "providers.lock.json"), lock);
        // oxlint-disable-next-line no-await-in-loop -- the cases share one fake API server, whose requests are counted.
        const { code, out } = await runWithBundled(directory);
        expect(code).toBe(2);
        const line = out.err.join("");
        expect(line).toStartWith(`libredb-kubernetes-discovery: invalid configuration: ${directory}`);
        expect(line).toContain(names);
        expect(line).not.toContain(marker);
        expect(out.out).toEqual([]);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
    expect(api.seen).toHaveLength(0);
  });

  test("stops before any request, with exit code 2, on a declared kind that fails a floor check, naming the package, the engine, the slug and the member", async () => {
    const kind = plantedKind();
    kind.plural = "Widgets";
    const directory = writeBundledProviders([
      ...committedBundledPackages(),
      plantedPackage(PLANTED_PACKAGE, PLANTED_ENGINE, [kind]),
    ]);
    try {
      const { code, out } = await runWithBundled(directory);
      expect(code).toBe(2);
      const line = out.err.join("");
      expect(line).toStartWith("libredb-kubernetes-discovery: invalid configuration: ");
      expect(line).toContain(`the bundled package ${PLANTED_PACKAGE} `);
      expect(line).toContain(` engine ${PLANTED_ENGINE} `);
      expect(line).toContain(" kind widget ");
      expect(line).toContain(" plural ");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    expect(api.seen).toHaveLength(0);
  });

  test("lists each opted-in kind the bundled packages declare, in slug order", async () => {
    const out = logs();
    const code = await main({
      env: api.env({ KUBERNETES_DISCOVERY_KINDS: "pgo,mongo,cnpg" }),
      now: () => T0,
      stdout: out.stdout,
      stderr: out.stderr,
    });
    expect(code).toBe(0);
    expect(out.out[0]).toBe(
      "libredb-kubernetes-discovery: watching 2 namespaces (team-a, team-b) for cnpg, mongo, pgo every 30000 ms, writing libredb-studio/libredb-studio-discovery-export\n",
    );
    const lists = api.seen
      .filter((seen) => seen.path.startsWith("/apis/") && seen.path.includes("/namespaces/team-a/"))
      .map((seen) => seen.path.split("?")[0]);
    expect(lists).toEqual([
      "/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters",
      "/apis/mongodbcommunity.mongodb.com/v1/namespaces/team-a/mongodbcommunity",
      "/apis/postgres-operator.crunchydata.com/v1beta1/namespaces/team-a/postgresclusters",
    ]);
  });

  test("scans once and exits 0 with an export Studio's own parser accepts", async () => {
    seedLab();
    const out = logs();
    const code = await main({ env: api.env(), now: () => T0, stdout: out.stdout, stderr: out.stderr });
    expect(code).toBe(0);
    expect(out.out).toEqual([
      "libredb-kubernetes-discovery: watching 2 namespaces (team-a, team-b) for cnpg every 30000 ms, writing libredb-studio/libredb-studio-discovery-export\n",
      "libredb-kubernetes-discovery: scan ok: 2 databases in 2 namespaces exported\n",
    ]);
    const parsed = parseKubernetesDiscoveryExport(JSON.stringify(api.writtenExport()));
    expect(parsed.ok).toBe(true);
  });

  test("exits 1 when a single scan could not write its export", async () => {
    api.secrets.clear();
    const out = logs();
    expect(await main({ env: api.env(), now: () => T0, stdout: out.stdout, stderr: out.stderr })).toBe(1);
  });

  test.each([["SIGTERM"], ["SIGINT"]])(
    "scans every interval until %s, then exits 0 and leaves no listener",
    async (signal) => {
      seedLab();
      const signals = new EventEmitter();
      const out = logs();
      const running = main({
        env: api.env({ KUBERNETES_DISCOVERY_ONCE: "" }),
        now: () => T0,
        stdout: out.stdout,
        stderr: out.stderr,
        signals,
      });
      await eventually(() => api.seen.some((seen) => seen.method === "PUT"), "the first export");
      signals.emit(signal);
      expect(await running).toBe(0);
      expect(out.out.at(-1)).toBe(`libredb-kubernetes-discovery: received ${signal}, exiting\n`);
      expect(signals.listenerCount("SIGTERM")).toBe(0);
      expect(signals.listenerCount("SIGINT")).toBe(0);
    },
  );

  test("a signal during a scan aborts its requests and writes nothing", async () => {
    seedLab();
    api.scripted.set("/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters", "hang");
    const signals = new EventEmitter();
    const out = logs();
    const running = main({
      env: api.env({ KUBERNETES_DISCOVERY_ONCE: "" }),
      now: () => T0,
      stdout: out.stdout,
      stderr: out.stderr,
      signals,
    });
    await eventually(() => api.seen.length === 1, "the first request");
    signals.emit("SIGTERM");
    expect(await running).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.seen.some((seen) => seen.method === "PUT")).toBe(false);
  });
});

describe("the golden fixture, end to end", () => {
  test("the exporter's export of the golden resources of every kind maps to the golden connections in Studio", async () => {
    for (const c of GOLDEN_CASES) api.addGoldenCase(c);
    const namespaces = [...new Set(GOLDEN_CASES.map((c) => c.resource.metadata.namespace))].join(",");
    expect(
      await main({
        env: api.env({
          KUBERNETES_DISCOVERY_NAMESPACES: namespaces,
          KUBERNETES_DISCOVERY_KINDS: "cnpg,edbpg,pgo,mongo",
        }),
        now: () => T0,
        stdout: () => {},
        stderr: () => {},
      }),
    ).toBe(0);
    const parsed = parseKubernetesDiscoveryExport(JSON.stringify(api.writtenExport()));
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.value.version).toBe(2);
    expect(parsed.value.databases).toHaveLength(GOLDEN_CASES.length);
    const ids = new Map<string, KubernetesDiscoveredDatabase>();
    for (const entry of parsed.value.databases) {
      const mapped = mapKubernetesDatabase(entry);
      if (!mapped.ok) throw new Error(mapped.reason);
      ids.set(mapped.connection.id, entry);
    }
    for (const c of GOLDEN_CASES) {
      const entry = ids.get(c.connectionId);
      if (entry === undefined) throw new Error(`the golden case ${c.connectionId} was not exported`);
      expect(entry).toEqual(goldenEntry(c));
      const mapped = mapKubernetesDatabase(entry);
      if (!mapped.ok) throw new Error(mapped.reason);
      expect(mapped.connection).toMatchObject(c.connection);
      expect(mapped.secret.name).toBe(c.secretName);
    }
  });
});

describe("as a program, under node", () => {
  const exporter = fileURLToPath(new URL("../../docker/discover-kubernetes.mjs", import.meta.url));
  // The process environment without any exporter setting, so a developer's .env cannot change what a case runs.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("KUBERNETES_DISCOVERY_")),
  );

  test("scans once, writes the export and exits 0", async () => {
    seedLab();
    const child = Bun.spawn(["node", exporter], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...inherited, ...api.env() },
    });
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stdout).text()).toContain(
      "libredb-kubernetes-discovery: scan ok: 2 databases in 2 namespaces exported",
    );
    expect(parseKubernetesDiscoveryExport(JSON.stringify(api.writtenExport())).ok).toBe(true);
  }, 10000);

  test("exits 2 on a configuration it cannot honour", async () => {
    const child = Bun.spawn(["node", exporter], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...inherited, ...api.env({ KUBERNETES_DISCOVERY_INTERVAL_MS: "10" }) },
    });
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stderr).text()).toContain("KUBERNETES_DISCOVERY_INTERVAL_MS must be an integer");
  }, 10000);

  /*
   * Null on Linux and macOS, a reason on Windows, which never delivers SIGTERM to a child: the kill ends it at once
   * with exit 143, so the handler this case checks cannot run there. The cases under main drive the same handler
   * through an EventEmitter on every platform, and the exporter only ever runs in a Linux container.
   */
  const missingPosixSignals =
    process.platform === "win32" ? "POSIX signals: Windows ends a child at a kill without running its handler" : null;

  test.skipIf(missingPosixSignals !== null)(
    `SIGTERM while a request is in flight aborts it: exit code 0 at once, and nothing written${missingPosixSignals === null ? "" : ` [skipped: ${missingPosixSignals}]`}`,
    async () => {
      seedLab();
      api.scripted.set("/apis/postgresql.cnpg.io/v1/namespaces/team-a/clusters", "hang");
      const child = Bun.spawn(["node", exporter], {
        stdout: "pipe",
        stderr: "pipe",
        env: { ...inherited, ...api.env({ KUBERNETES_DISCOVERY_ONCE: "" }) },
      });
      try {
        await eventually(() => api.seen.length === 1, "the first request", 5000);
        const sent = Date.now();
        child.kill("SIGTERM");
        expect(await child.exited).toBe(0);
        expect(Date.now() - sent).toBeLessThan(1500);
        expect(api.seen.some((seen) => seen.method === "PUT")).toBe(false);
        expect(await new Response(child.stdout).text()).toContain(
          "libredb-kubernetes-discovery: received SIGTERM, exiting",
        );
      } finally {
        child.kill("SIGKILL");
      }
    },
    10000,
  );
});

/** The rows the exporter builds from the bundled packages `packages`, written out and read back as the image's. */
function declaredRows(packages?: readonly BundledPackage[]): DeclaredRow[] {
  return declaredExporterRows<DeclaredRow>(packages);
}

/**
 * A planted kind stating every member the exporter reads, with neutral names: each floor-check row breaks one member
 * of it. It passes every floor check, which the first test of the block holds.
 */
function plantedKind(): Record<string, unknown> {
  return {
    slug: "widget",
    label: "Widget Operator",
    group: "widgets.example.com",
    version: "v1",
    kind: "Widget",
    plural: "widgets",
    service: { name: "{name}-svc", nameField: "service" },
    secret: {
      type: "example.com/widget-auth",
      name: "{name}-{scope}-{user}",
      kept: ["username", "dbname"],
      others: ["uri"],
      ownerLabel: "widgets.example.com/owner",
      nameNormalized: true,
      supplied: { field: "supplied", required: ["username"] },
    },
    fields: [
      { id: "service", at: "/spec/serviceName", as: "serviceName" },
      { id: "supplied", at: "/spec/secretName", as: "reference" },
      { id: "tls", at: "/spec/tls", as: "boolean" },
    ],
    tlsField: "tls",
    users: {
      at: "/spec/users",
      name: "userName",
      defaultUser: true,
      fields: [
        { id: "scope", at: "/scope", as: "word63", absent: "main" },
        { id: "own", at: "/secretName", as: "objectName" },
        { id: "tags", at: "/tags", each: "/name", as: "word63" },
      ],
      secretNameField: "own",
      secretNamespaceAt: "/secretNamespace",
      databasesAt: "/databases",
    },
    reserves: ["/spec/tlsSecret", "/spec/roles/*/secret"],
    reservedSuffixes: ["-widget-ca"],
    reservedNames: ["widget-root"],
  };
}

/** A planted bundled package whose one engine `engine` declares `kinds`. */
function plantedPackage(name: string, engine: string, kinds: unknown): BundledPackage {
  return {
    name,
    version: "1.0.0",
    manifest: { engines: [{ id: engine, resourceDiscovery: { connection: "resourceConnection", kinds } }] },
  };
}

const PLANTED_PACKAGE = "@planted/provider-widget";
const PLANTED_ENGINE = "widgetdb";

/** The planted kind as a row breaks it: any member may be set to any value, the point of a floor check. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PlantedKind = Record<string, any>;

/** The values the users rows give the Secret-naming members, named so no Secret member is assigned a string literal. */
const scopeField = "scope";
const serviceField = "service";
const namespaceMember = "secretNamespace";

/** Each floor check: the member it names, and how the planted kind (and, for a repeat, a second package) breaks it. */
const FLOOR_ROWS: readonly {
  member: string;
  slug?: string;
  breaks: (kind: PlantedKind) => void;
  second?: (kind: PlantedKind) => void;
}[] = [
  { member: "slug", slug: '"Widget"', breaks: (kind) => (kind.slug = "Widget") },
  { member: "group", breaks: (kind) => (kind.group = "widgets") },
  { member: "version", breaks: (kind) => (kind.version = "1") },
  { member: "kind", breaks: (kind) => (kind.kind = "widget") },
  { member: "plural", breaks: (kind) => (kind.plural = "Widgets") },
  { member: "service", breaks: (kind) => delete kind.service },
  { member: "service.name", breaks: (kind) => (kind.service.name = "{name}-{user}") },
  { member: "service.nameField", breaks: (kind) => (kind.service.nameField = "supplied") },
  { member: "secret", breaks: (kind) => delete kind.secret },
  { member: "secret.type", breaks: (kind) => (kind.secret.type = "widget auth") },
  { member: "secret.name", breaks: (kind) => (kind.secret.name = "{name}-{nope}") },
  {
    member: "secret.name",
    breaks: (kind) => {
      delete kind.users;
      kind.secret.name = "{name}-{user}";
    },
  },
  { member: "secret.name", breaks: (kind) => (kind.secret.name = "{name}-{own}") },
  { member: "secret.name", breaks: (kind) => (kind.secret.name = "{name}-{tags}") },
  { member: "secret.name", breaks: (kind) => (kind.secret.name = "{name}_{user}") },
  { member: "secret.kept", breaks: (kind) => (kind.secret.kept = "username") },
  { member: "secret.kept", breaks: (kind) => (kind.secret.kept = ["user name"]) },
  { member: "secret.kept", breaks: (kind) => (kind.secret.kept = ["username", "username"]) },
  { member: "secret.others", breaks: (kind) => (kind.secret.others = ["dbname"]) },
  { member: "secret.others", breaks: (kind) => (kind.secret.others = "uri") },
  { member: "secret.ownerLabel", breaks: (kind) => (kind.secret.ownerLabel = "Widget Owner") },
  { member: "secret.nameNormalized", breaks: (kind) => (kind.secret.nameNormalized = false) },
  { member: "secret.supplied", breaks: (kind) => (kind.secret.type = "Opaque") },
  { member: "secret.supplied.field", breaks: (kind) => (kind.secret.supplied.field = "service") },
  { member: "secret.supplied.field", breaks: (kind) => (kind.secret.supplied.field = "own") },
  { member: "secret.supplied.required", breaks: (kind) => (kind.secret.supplied.required = ["uri"]) },
  { member: "fields", breaks: (kind) => (kind.fields = { id: "service" }) },
  { member: "fields[0].id", breaks: (kind) => (kind.fields[0].id = "Service") },
  { member: "fields[2].id", breaks: (kind) => (kind.fields[2].id = "service") },
  { member: "fields[0].at", breaks: (kind) => (kind.fields[0].at = "spec/serviceName") },
  { member: "fields[0].at", breaks: (kind) => (kind.fields[0].at = "/metadata/name") },
  { member: "fields[0].as", breaks: (kind) => (kind.fields[0].as = "number") },
  { member: "fields[0].each", breaks: (kind) => (kind.fields[0].each = "name") },
  { member: "users", breaks: (kind) => (kind.users = "/spec/users") },
  { member: "users.at", breaks: (kind) => (kind.users.at = "/status/users") },
  { member: "users.name", breaks: (kind) => (kind.users.name = "email") },
  { member: "users.defaultUser", breaks: (kind) => (kind.users.defaultUser = "yes") },
  { member: "users.fields[0].at", breaks: (kind) => (kind.users.fields[0].at = "/scope/") },
  { member: "users.fields[0].absent", breaks: (kind) => (kind.users.fields[0].absent = "") },
  { member: "users.secretNameField", breaks: (kind) => (kind.users.secretNameField = scopeField) },
  { member: "users.secretNameField", breaks: (kind) => (kind.users.secretNameField = serviceField) },
  { member: "users.secretNamespaceAt", breaks: (kind) => (kind.users.secretNamespaceAt = namespaceMember) },
  { member: "users.databasesAt", breaks: (kind) => (kind.users.databasesAt = "/data-bases") },
  { member: "tlsField", breaks: (kind) => (kind.tlsField = "service") },
  { member: "reserves[1]", breaks: (kind) => (kind.reserves[1] = "/spec/roles/*") },
  { member: "reserves[0]", breaks: (kind) => (kind.reserves[0] = "/status/tlsSecret") },
  { member: "reserves", breaks: (kind) => (kind.reserves = "/spec/tlsSecret") },
  { member: "reservedSuffixes", breaks: (kind) => (kind.reservedSuffixes = ["widget-ca"]) },
  { member: "reservedNames", breaks: (kind) => (kind.reservedNames = ["Widget_Root"]) },
  { member: "slug", breaks: () => undefined, second: (kind) => (kind.group = "gadgets.example.com") },
  { member: "plural", slug: "gadget", breaks: () => undefined, second: (kind) => (kind.slug = "gadget") },
];

describe("the declared kinds", () => {
  test("the planted kind with every member passes every floor check, and its row carries its engine and package", () => {
    const [row] = declaredRows([plantedPackage(PLANTED_PACKAGE, PLANTED_ENGINE, [plantedKind()])]);
    expect(row).toMatchObject({
      slug: "widget",
      engine: PLANTED_ENGINE,
      package: PLANTED_PACKAGE,
      group: "widgets.example.com",
      version: "v1",
      kind: "Widget",
      plural: "widgets",
      secretType: "example.com/widget-auth",
      secretKeys: ["username", "dbname"],
      allowedKeys: ["username", "dbname", "uri"],
      reservedSuffixes: ["-widget-ca"],
      reservedNames: ["widget-root"],
    });
    expect(Object.isFrozen(row)).toBe(true);
  });

  test("a kind that leaves every optional member out reads each at its absent reading", () => {
    const kind = plantedKind();
    for (const member of ["fields", "users", "tlsField", "reserves", "reservedSuffixes", "reservedNames"]) {
      delete kind[member];
    }
    kind.service = { name: "{name}-svc" };
    kind.secret = { type: "example.com/widget-auth", name: "{name}-auth", kept: ["username"] };
    const [row] = declaredRows([plantedPackage(PLANTED_PACKAGE, PLANTED_ENGINE, [kind])]);
    expect(row?.allowedKeys).toEqual(["username"]);
    expect(row?.reservedSuffixes).toEqual([]);
    expect(row?.reservedNames).toEqual([]);
    const item = { metadata: { namespace: "team-a", name: "orders", uid: "uid-orders" }, spec: { users: [] } };
    expect(row?.expand(item)).toEqual({
      candidates: [
        {
          row,
          resource: { metadata: { namespace: "team-a", name: "orders" } },
          uid: "uid-orders",
          secretName: "orders-auth",
        },
      ],
      leftOut: 0,
    });
    expect(row?.reserves(item)).toEqual([]);
    expect(row?.serviceName({ metadata: { namespace: "team-a", name: "orders" } })).toBe("orders-svc");
    expect(row?.owns({ metadata: { labels: { "widgets.example.com/owner": "orders" } } }, item, "uid-orders")).toBe(
      false,
    );
  });

  test("the bundled packages' kinds, in slug order, each with the engine and the package declaring it", () => {
    const rows = declaredRows();
    expect(rows.map((row) => [row.slug, row.engine, row.package])).toEqual([
      ["cnpg", "postgres", "@libredb/provider-postgres"],
      ["edbpg", "postgres", "@libredb/provider-postgres"],
      ["mongo", "mongodb", "@libredb/provider-mongodb"],
      ["pgo", "postgres", "@libredb/provider-postgres"],
    ]);
    expect(Object.isFrozen(rows)).toBe(true);
  });

  test.each(FLOOR_ROWS.map((row, index) => [`${index + 1}, ${row.member}`, row] as const))(
    "a declared kind that fails a floor check stops the exporter, naming the package, the engine, the slug and the member: %s",
    (_title, row) => {
      const kind = plantedKind();
      row.breaks(kind);
      const packages = [plantedPackage(PLANTED_PACKAGE, PLANTED_ENGINE, [kind])];
      if (row.second !== undefined) {
        const other = plantedKind();
        row.second(other);
        packages.push(plantedPackage("@planted/provider-gadget", "gadgetdb", [other]));
      }
      let message = "";
      try {
        declaredRows(packages);
      } catch (error) {
        message = (error as Error).message;
      }
      const [pkg, engine] =
        row.second === undefined ? [PLANTED_PACKAGE, PLANTED_ENGINE] : ["@planted/provider-gadget", "gadgetdb"];
      expect(message).toContain(`the bundled package ${pkg} `);
      expect(message).toContain(` engine ${engine} `);
      expect(message).toContain(` kind ${row.slug ?? "widget"} `);
      expect(message).toContain(` ${row.member} `);
    },
  );

  test("a resource discovery whose kinds is no list stops the exporter, naming the package, the engine and the member", () => {
    let message = "";
    try {
      declaredRows([plantedPackage(PLANTED_PACKAGE, PLANTED_ENGINE, plantedKind())]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`the bundled package ${PLANTED_PACKAGE} `);
    expect(message).toContain(` engine ${PLANTED_ENGINE} `);
    expect(message).toContain(" resourceDiscovery.kinds ");
  });

  test("a kind that is no object stops the exporter, naming the package, the engine and the member", () => {
    let message = "";
    try {
      declaredRows([plantedPackage(PLANTED_PACKAGE, PLANTED_ENGINE, ["widget"])]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`the bundled package ${PLANTED_PACKAGE} `);
    expect(message).toContain(` engine ${PLANTED_ENGINE} `);
    expect(message).toContain(" resourceDiscovery.kinds[0] ");
  });
});

describe("isDirectExecution", () => {
  test("is true only for this module's own path", () => {
    const modulePath = fileURLToPath(new URL("../../docker/discover-kubernetes.mjs", import.meta.url));
    const moduleUrl = pathToFileURL(modulePath).href;
    expect(isDirectExecution(modulePath, moduleUrl)).toBe(true);
    expect(isDirectExecution(fileURLToPath(new URL("../../docker/discover.mjs", import.meta.url)), moduleUrl)).toBe(
      false,
    );
    expect(isDirectExecution(undefined, moduleUrl)).toBe(false);
    expect(isDirectExecution("/nonexistent/file.mjs", moduleUrl)).toBe(false);
  });
});

describeBundledManifestReader({ read: readBundledManifests, fileBytes: BUNDLED_FILE_BYTES });
