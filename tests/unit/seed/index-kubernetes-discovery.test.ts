/**
 * How src/lib/seed/index.ts merges the Kubernetes-discovered connections into the seed listing: after the seed file
 * and CapRover, before the samples. While the Kubernetes access review is on, as it always is in openshift sign-in
 * mode, they are set apart in `pendingReview`,
 * carrying the reserved role the role filter never selects, so the review is their only gate and no caller of
 * getManagedConnections ever receives one; with it off they are in `before` under `admin`. Either way they carry the
 * literal marker and the Secret marker the review reads. The export is read through the real loader from a temporary
 * file.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fsPromises from "fs/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  getManagedConnections,
  getSeedConnectionByIdUnfiltered,
  getSeedListing,
  type ManagedConnection,
  resetCache,
} from "@/lib/seed";
import { UnknownProviderError } from "@/lib/db/errors";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingBundledCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { resetDiscoveryCache } from "@/lib/seed/discovery-loader";
import type { KubernetesDiscoveredDatabase } from "@/lib/seed/kubernetes-discovery-export";
import {
  getKubernetesDiscoveredConnections,
  resetKubernetesDiscoveryCache,
} from "@/lib/seed/kubernetes-discovery-loader";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { KUBERNETES_REVIEWED_ROLE } from "@/lib/seed/roles";
import { resetSampleSeedStates } from "@/lib/seed/samples";
import { LITERAL_SEED_FILE } from "@/lib/types";
import { postgresService, writeDiscoveryExport, type DiscoveryExportFixture } from "../../helpers/discovery-fixture";
import {
  GOLDEN_CASES,
  goldenDatabases,
  goldenRow,
  writeKubernetesDiscoveryExport,
  type KubernetesDiscoveryExportFixture,
} from "../../helpers/kubernetes-discovery-fixture";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
  SECOND_SAMPLE_SWITCH,
} from "../../helpers/planted-declared-sample";
import { seedSamples } from "../../helpers/sample-seeding";

// A discovered CapRover service is connected by its provider package's discovery function, so the packages serve
// their functions.
const SERVED = await servingBundledCommittedPackagesWithFunctions("provider-mongodb", "provider-postgres");

// The ids come from the golden fixture, which the implementation generated: no id is typed by hand here.
const [ORDERS, ANALYTICS, BILLING] = GOLDEN_CASES.filter((c) => goldenRow(c).slug === "cnpg").map(
  (c) => c.connectionId,
);
const KUBERNETES_IDS = [ORDERS, ANALYTICS, BILLING];
const ALL_KINDS = ["cnpg", "edbpg", "pgo", "mongo"];

/** `databases` with the row of the Secret `secretName` refused as not_found, as the exporter writes a missing Secret. */
function withRefused(databases: KubernetesDiscoveredDatabase[], secretName: string): KubernetesDiscoveredDatabase[] {
  const refused = databases.filter((entry) => entry.secret.name !== secretName);
  const row = databases.find((entry) => entry.secret.name === secretName);
  if (row === undefined) throw new Error(`no golden row reads ${secretName}`);
  const secret = { name: secretName, problem: "not_found" as const };
  return [...refused, { kind: row.kind, resource: row.resource, secret } as KubernetesDiscoveredDatabase];
}

/** A discovered id no export lists, and the 12-hex id of team-a/orders that earlier releases listed. */
const UNKNOWN = `k8s-cnpg-${"0".repeat(32)}`;
const LEGACY = "k8s-cnpg-75c1a60b8980";

// The hosts below are those of the default cluster domain.
delete process.env.SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN;

/** The sign-in mode tests/setup.ts sets, which one case below overrides. */
const SETUP_AUTH_PROVIDER = process.env.NEXT_PUBLIC_AUTH_PROVIDER;

let kubernetes: KubernetesDiscoveryExportFixture;
let caprover: DiscoveryExportFixture;
let scratch = "";

const seedIds = (connections: readonly ManagedConnection[]): string[] => connections.map((c) => c.seedId);

/** The connection `seedId` as the admin role's list carries it while the review is off. */
async function listedForAdmin(seedId: string): Promise<ManagedConnection | undefined> {
  return (await getManagedConnections(["admin"])).find((c) => c.seedId === seedId);
}

function writeSeedFile(connections: Record<string, unknown>[]): void {
  const seedFile = path.join(scratch, "seed-connections.json");
  writeFileSync(seedFile, JSON.stringify({ version: "1", connections }));
  process.env.SEED_CONFIG_PATH = seedFile;
  resetCache();
}

describe("control 3.28: seed/index with the Kubernetes discovery source", () => {
  beforeEach(() => {
    // The MongoDB Community and CloudNativePG rows' engines are served by their provider packages, as a deployment
    // bundles them.
    installServerCatalog(SERVED);
    scratch = mkdtempSync(path.join(tmpdir(), "seed-index-kubernetes-"));
    resetCache();
    resetDiscoveryCache();
    resetKubernetesDiscoveryCache();
    kubernetes = writeKubernetesDiscoveryExport();
    caprover = writeDiscoveryExport([postgresService("pg", "caprover-password")]);
    process.env.SEED_KUBERNETES_DISCOVERY_PATH = kubernetes.path;
    process.env.SEED_DISCOVERY_PATH = caprover.path;
    writeSeedFile([{ id: "file-pg", name: "File PG", type: "postgres", host: "file-pg.internal", roles: ["*"] }]);
  });

  afterEach(() => {
    forgetServerCatalog();
    kubernetes.remove();
    caprover.remove();
    rmSync(scratch, { recursive: true, force: true });
    delete process.env.SEED_KUBERNETES_DISCOVERY_PATH;
    delete process.env.SEED_DISCOVERY_PATH;
    delete process.env.SEED_CONFIG_PATH;
    delete process.env.KUBERNETES_ACCESS_REVIEW;
    delete process.env.GOVERNANCE_SOURCE;
    delete process.env[PLANTED_SAMPLE_PATH];
    delete process.env[SECOND_SAMPLE_PATH];
    delete process.env[SECOND_SAMPLE_SWITCH];
    if (SETUP_AUTH_PROVIDER === undefined) delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    else process.env.NEXT_PUBLIC_AUTH_PROVIDER = SETUP_AUTH_PROVIDER;
    resetCache();
    resetDiscoveryCache();
    resetKubernetesDiscoveryCache();
    resetSampleSeedStates();
  });

  it("lists the seed file, then CapRover, then Kubernetes", async () => {
    const seedIds = (await getManagedConnections(["admin"])).map((c) => c.seedId);
    expect(seedIds).toEqual(["file-pg", "caprover-pg", ...KUBERNETES_IDS]);
  });

  it("with the access review off, gives the admin role alone the connections, with both markers", async () => {
    const admin = (await getManagedConnections(["admin"])).filter((c) => c.seedId.startsWith("k8s-"));
    expect(admin.map((c) => [c.id, c.roles, c.literal, c.kubernetesSecret])).toEqual([
      [`seed:${ORDERS}`, ["admin"], true, { namespace: "team-a", name: "orders-app" }],
      [`seed:${ANALYTICS}`, ["admin"], true, { namespace: "team-b", name: "analytics-app" }],
      [`seed:${BILLING}`, ["admin"], true, { namespace: "prod", name: "billing-owner" }],
    ]);
    const user = (await getManagedConnections(["user"])).map((c) => c.seedId);
    expect(user).toEqual(["file-pg"]);
  });

  it("with the access review off, lists them in before under admin and sets none apart", async () => {
    const admin = await getSeedListing(["admin"]);
    expect(seedIds(admin.before)).toEqual(["file-pg", "caprover-pg", ...KUBERNETES_IDS]);
    expect(admin.pendingReview).toEqual([]);
    const user = await getSeedListing(["user"]);
    expect(seedIds(user.before)).toEqual(["file-pg"]);
    expect(user.pendingReview).toEqual([]);
  });

  it.each([
    ["*", ["*"]],
    ["user", ["user"]],
    ["admin", ["admin"]],
    ["a claim role", ["auditor"]],
    ["the reserved role itself", [KUBERNETES_REVIEWED_ROLE]],
  ])(
    "with the access review on, sets every one apart for %s, with the reserved role and both markers, the review its only gate",
    async (_caller, roles) => {
      process.env.KUBERNETES_ACCESS_REVIEW = "on";
      const { before, pendingReview, after } = await getSeedListing(roles);
      expect(seedIds(pendingReview)).toEqual(KUBERNETES_IDS);
      expect(pendingReview.map((c) => [c.id, c.roles, c.literal, c.kubernetesSecret])).toEqual([
        [`seed:${ORDERS}`, [KUBERNETES_REVIEWED_ROLE], true, { namespace: "team-a", name: "orders-app" }],
        [`seed:${ANALYTICS}`, [KUBERNETES_REVIEWED_ROLE], true, { namespace: "team-b", name: "analytics-app" }],
        [`seed:${BILLING}`, [KUBERNETES_REVIEWED_ROLE], true, { namespace: "prod", name: "billing-owner" }],
      ]);
      expect([...before, ...after].filter((c) => c.seedId.startsWith("k8s-"))).toEqual([]);
      expect((await getManagedConnections(roles)).filter((c) => c.seedId.startsWith("k8s-"))).toEqual([]);
    },
  );

  it.each([
    ["off", undefined],
    ["on", "on"],
  ])(
    "in literal mode with the access review %s, marks the seed file's row and never a discovered one with the literal-mode marker",
    async (_review, review) => {
      if (review !== undefined) process.env.KUBERNETES_ACCESS_REVIEW = review;
      process.env.SEED_LITERAL_VALUES = "true";
      try {
        const { before, pendingReview } = await getSeedListing(["admin"]);
        const marked = [...before, ...pendingReview].map((c) => [c.seedId, c[LITERAL_SEED_FILE]]);
        expect(marked).toEqual([
          ["file-pg", true],
          ["caprover-pg", undefined],
          ...KUBERNETES_IDS.map((id) => [id, undefined]),
        ]);
        expect(pendingReview.length).toBe(review === undefined ? 0 : KUBERNETES_IDS.length);
      } finally {
        delete process.env.SEED_LITERAL_VALUES;
      }
    },
  );

  it("in openshift sign-in mode with the review switch unset, sets every one apart with the reserved role, and the admin role's list holds none", async () => {
    // tests/setup.ts signs in locally; openshift sign-in runs the review whatever KUBERNETES_ACCESS_REVIEW says.
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
    delete process.env.KUBERNETES_ACCESS_REVIEW;
    const { before, pendingReview, after } = await getSeedListing(["admin"]);
    expect(pendingReview.map((c) => [c.seedId, c.roles])).toEqual(
      KUBERNETES_IDS.map((seedId) => [seedId, [KUBERNETES_REVIEWED_ROLE]]),
    );
    expect(seedIds(before)).toEqual(["file-pg", "caprover-pg"]);
    expect(after.filter((c) => c.seedId.startsWith("k8s-"))).toEqual([]);
    const admin = seedIds(await getManagedConnections(["admin"]));
    expect(admin).toContain("file-pg");
    expect(admin.filter((seedId) => seedId.startsWith("k8s-"))).toEqual([]);
  });

  it("keeps the list's order: before, then the rows set apart, then the samples", async () => {
    // Two bundled packages' declared samples, the second offered to every role.
    const planted = plantDeclaredSample(path.join(scratch, "artifact"));
    const second = plantSecondDeclaredSample(path.join(scratch, "second-artifact"));
    const both = { declared: [planted.declared, second.declared], refused: new Map() };
    const plantedSample = path.join(scratch, PLANTED_SAMPLE_FILE);
    const secondSample = path.join(scratch, SECOND_SAMPLE_FILE);
    writeFileSync(plantedSample, "");
    writeFileSync(secondSample, "");
    process.env[PLANTED_SAMPLE_PATH] = plantedSample;
    process.env[SECOND_SAMPLE_PATH] = secondSample;
    // The review holds a sample offered to every role unless it is asked for, so it is asked for, to fill every section.
    process.env[SECOND_SAMPLE_SWITCH] = "true";
    await seedSamples(both, PLANTED_FIRST_ORDER);
    // Control: with the review off the admin role's list holds every section in this order.
    expect(seedIds(await getManagedConnections(["admin"]))).toEqual([
      "file-pg",
      "caprover-pg",
      ...KUBERNETES_IDS,
      PLANTED_SAMPLE_SEED_ID,
      SECOND_SAMPLE_SEED_ID,
    ]);

    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    // A server reads the review switch at boot, so it boots again with the review on.
    await seedSamples(both, PLANTED_FIRST_ORDER);
    const { before, pendingReview, after } = await getSeedListing(["admin"]);
    expect([seedIds(before), seedIds(pendingReview), seedIds(after)]).toEqual([
      ["file-pg", "caprover-pg"],
      KUBERNETES_IDS,
      [PLANTED_SAMPLE_SEED_ID, SECOND_SAMPLE_SEED_ID],
    ]);
    expect(seedIds(await getManagedConnections(["admin"]))).toEqual([
      "file-pg",
      "caprover-pg",
      PLANTED_SAMPLE_SEED_ID,
      SECOND_SAMPLE_SEED_ID,
    ]);
  });

  it("drops an id an operator source declares from the rows set apart, whichever role the entry is for", async () => {
    writeSeedFile([{ id: ORDERS, name: "File seed", type: "postgres", host: "db.internal", roles: ["admin"] }]);
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    const [admin, user] = await Promise.all([getSeedListing(["admin"]), getSeedListing(["user"])]);
    for (const { before, pendingReview } of [admin, user]) {
      expect(seedIds(pendingReview)).toEqual([ANALYTICS, BILLING]);
      expect(before.filter((c) => c.kubernetesSecret !== undefined)).toEqual([]);
    }
    expect(admin.before.find((c) => c.seedId === ORDERS)?.host).toBe("db.internal");
  });

  // FND-1: an entry whose type names no provider is listed in before whichever section the review puts discovered rows
  // in, so a route answers its seed: id with the refusal that names the type, not with the review's uniform 404.
  it("with the review on, lists a seed entry whose type names no provider after the file's connections, and refuses it by name", async () => {
    writeSeedFile([
      { id: "pg", name: "PG", type: "postgres", host: "db.internal", roles: ["*"] },
      { id: "acme", name: "Acme Store", type: "acmefoo", roles: ["*"] },
    ]);
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    const { before } = await getSeedListing(["admin"]);
    expect(seedIds(before).slice(0, 2)).toEqual(["pg", "acme"]);
    const refused = await resolveServedConnection(
      { connectionId: "seed:acme" },
      { role: "admin", username: "admin" },
    ).catch((thrown: unknown) => thrown);
    expect(refused).toBeInstanceOf(UnknownProviderError);
    expect((refused as UnknownProviderError).message).toBe(unknownTypeSentence("acmefoo"));
  });

  it("never lets a cached connection keep the section of a switch that changed", async () => {
    expect(seedIds((await getSeedListing(["user"])).pendingReview)).toEqual([]);
    expect(seedIds(await getManagedConnections(["admin"]))).toContain(ORDERS);
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    expect(seedIds((await getSeedListing(["user"])).pendingReview)).toEqual(KUBERNETES_IDS);
    expect(seedIds(await getManagedConnections(["admin"]))).not.toContain(ORDERS);
    delete process.env.KUBERNETES_ACCESS_REVIEW;
    expect(seedIds((await getSeedListing(["user"])).pendingReview)).toEqual([]);
  });

  it("under governance sets nothing apart and reads no export, whatever the review switch says", async () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    // Control: without governance every Kubernetes row is set apart, read from the export.
    expect(seedIds((await getSeedListing(["admin"])).pendingReview)).toEqual(KUBERNETES_IDS);
    resetCache();
    resetDiscoveryCache();
    resetKubernetesDiscoveryCache();
    const open = spyOn(fsPromises, "open");
    try {
      process.env.GOVERNANCE_SOURCE = "postgres";
      expect(await getSeedListing(["admin"])).toEqual({ before: [], pendingReview: [], after: [] });
      expect(await getSeedListing(["user"])).toEqual({ before: [], pendingReview: [], after: [] });
      expect(open).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  it("carries the connection the golden fixture names, with its password used as written", async () => {
    const orders = await listedForAdmin(ORDERS);
    expect(orders).toMatchObject({
      name: "team-a/orders (CloudNativePG)",
      host: "orders-rw.team-a.svc.cluster.local.",
      port: 5432,
      database: "orders",
      user: "orders",
      password: "not-a-real-password-orders",
      ssl: { mode: "require" },
      managed: true,
      group: "team-a",
    });
    expect(orders?.mcp).toBeUndefined();
    expect(orders?.readOnly).toBeUndefined();
  });

  it("drops an id the seed file gains while the Kubernetes cache is warm", async () => {
    expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toContain(ORDERS);
    writeSeedFile([{ id: ORDERS, name: "File seed", type: "postgres", host: "db.internal", roles: ["admin"] }]);
    // Control: the loader's cache, which this test did not reset, still lists the id.
    expect((await getKubernetesDiscoveredConnections()).map((c) => c.connection.id)).toContain(ORDERS);

    const clashing = (await getManagedConnections(["admin"])).filter((c) => c.seedId === ORDERS);
    expect(clashing).toHaveLength(1);
    expect(clashing[0]?.host).toBe("db.internal");
    expect(clashing[0]?.kubernetesSecret).toBeUndefined();
    expect(clashing[0]?.literal).toBeUndefined();
  });

  it("does not find a Kubernetes-discovered id through the unfiltered lookup", async () => {
    expect((await listedForAdmin(ORDERS))?.seedId).toBe(ORDERS);
    expect(await getSeedConnectionByIdUnfiltered(ORDERS)).toBeNull();
  });

  it("lists every kind's row, and answers a refused PGO row's id and a 12-hex legacy id exactly like an unknown id", async () => {
    const analyst = GOLDEN_CASES.find((c) => c.secretName === "analytics-pguser-analyst");
    if (analyst === undefined) throw new Error("the golden fixture has no PGO analyst case");
    kubernetes.write({
      databases: withRefused(goldenDatabases(ALL_KINDS), analyst.secretName),
    });
    resetKubernetesDiscoveryCache();
    const listed = (await getManagedConnections(["admin"]))
      .filter((c) => c.seedId.startsWith("k8s-"))
      .map((c) => c.seedId);
    expect(listed.sort()).toEqual(
      GOLDEN_CASES.map((c) => c.connectionId)
        .filter((id) => id !== analyst.connectionId)
        .sort(),
    );
    expect(LEGACY.startsWith(ORDERS.slice(0, 21))).toBe(true);
    const found = await Promise.all([analyst.connectionId, LEGACY, UNKNOWN].map((id) => listedForAdmin(id)));
    expect(found).toEqual([undefined, undefined, undefined]);
    expect((await listedForAdmin(ORDERS))?.seedId).toBe(ORDERS);
  });

  it("keeps a reference in a Secret value literal: nothing in it is resolved from Studio's environment", async () => {
    kubernetes.write({
      databases: [
        {
          kind: "cnpg",
          resource: { metadata: { namespace: "team-a", name: "orders" } },
          secret: {
            name: "orders-app",
            data: { username: "${ADMIN_USER}", password: "${JWT_SECRET}", dbname: "orders", port: "5432" },
          },
        },
      ],
    });
    resetKubernetesDiscoveryCache();
    const orders = await listedForAdmin(ORDERS);
    expect(orders?.password).toBe("${JWT_SECRET}");
    expect(orders?.user).toBe("${ADMIN_USER}");
    expect(orders?.literal).toBe(true);
  });
});
