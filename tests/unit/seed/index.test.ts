import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import * as fs from "fs";
import * as fsPromises from "fs/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "path";
import {
  getManagedConnections,
  getPendingSeeds,
  getSeedConnectionByIdUnfiltered,
  getSeedListing,
  resetCache,
} from "@/lib/seed";
import { resetLiteralModeNotices, resetPlaintextWarnings } from "@/lib/seed/credential-resolver";
import { getDiscoveredConnections, resetDiscoveryCache } from "@/lib/seed/discovery-loader";
import { DEFAULT_SEED_CONFIG_PATH } from "@/lib/seed/sources/file";
import { resetSampleSeedStates, setSampleSeedState } from "@/lib/seed/samples";
import { logger } from "@/lib/logger";
import { LITERAL_SEED_FILE } from "@/lib/types";
import { postgresService, writeDiscoveryExport, type DiscoveryExportFixture } from "../../helpers/discovery-fixture";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  type PlantedDeclaredSample,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
} from "../../helpers/planted-declared-sample";
import { seedSamples } from "../../helpers/sample-seeding";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
// A discovered service is connected by its provider package's discovery function, so the package serves its functions.
const SERVED = await servingCommittedPackagesWithFunctions("provider-postgres");
beforeAll(() => installServerCatalog(SERVED));
afterAll(forgetServerCatalog);

const FIXTURES = path.resolve(__dirname, "../../fixtures/seed-connections");
/**
 * A bundled package's declared sample (tests/helpers/planted-declared-sample.ts), written into the case's scratch
 * directory; the governance cases plant the second beside it, as a default deployment ships two.
 */
let planted: PlantedDeclaredSample;

describe("control 3.28: seed/index orchestrator", () => {
  beforeEach(() => {
    resetCache();
    resetPlaintextWarnings();
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "multi-role-config.yaml");
    process.env.ADMIN_PG_PASS = "admin-secret";
    process.env.USER_ANALYTICS_PASS = "user-secret";
    process.env.SHARED_PG_PASS = "shared-secret";
    process.env.BOTH_PG_PASS = "both-secret";
  });

  afterEach(() => {
    delete process.env.SEED_CONFIG_PATH;
    delete process.env.ADMIN_PG_PASS;
    delete process.env.USER_ANALYTICS_PASS;
    delete process.env.SHARED_PG_PASS;
    delete process.env.BOTH_PG_PASS;
  });

  it("getManagedConnections returns role-filtered connections", async () => {
    const adminConns = await getManagedConnections(["admin"]);
    expect(adminConns.length).toBeGreaterThanOrEqual(3);

    const userConns = await getManagedConnections(["user"]);
    const userIds = userConns.map((c) => c.seedId);
    expect(userIds).toContain("everyone");
    expect(userIds).toContain("user-only");
    expect(userIds).not.toContain("admin-only");
  });

  it("getSeedListing lists the operator entries the role may see in before, resolved, and sets none apart", async () => {
    const { before, pendingReview, after } = await getSeedListing(["user"]);
    const everyone = before.find((c) => c.seedId === "everyone");
    expect(everyone?.password).toBe("shared-secret");
    expect(before.map((c) => c.seedId)).not.toContain("admin-only");
    expect(pendingReview).toEqual([]);
    expect(after).toEqual([]);
  });

  it("getManagedConnections is the listing's before then after", async () => {
    // Each listing stamps createdAt with the clock, so the clock is held still to compare two listings.
    setSystemTime(new Date("2026-10-29T00:00:00.000Z"));
    try {
      const { before, after } = await getSeedListing(["admin"]);
      expect(await getManagedConnections(["admin"])).toEqual([...before, ...after]);
    } finally {
      setSystemTime();
    }
  });

  it("getSeedConnectionByIdUnfiltered returns connection regardless of role", async () => {
    const conn = await getSeedConnectionByIdUnfiltered("admin-only");
    expect(conn).not.toBeNull();
    expect(conn!.seedId).toBe("admin-only");
  });

  it("the unfiltered lookup finds an unavailable entry, so a role it excludes gets 403", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "libredb-seed-index-unavailable-"));
    try {
      const file = path.join(scratch, "seed-connections.json");
      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          connections: [{ id: "acme", name: "Acme", type: "acmefoo", roles: ["admin"] }],
        }),
      );
      process.env.SEED_CONFIG_PATH = file;
      resetCache();

      expect((await getSeedConnectionByIdUnfiltered("acme"))?.type).toBe("acmefoo" as never);
      expect(await getManagedConnections(["user"])).toEqual([]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("getSeedConnectionByIdUnfiltered returns null for nonexistent ID", async () => {
    const conn = await getSeedConnectionByIdUnfiltered("nonexistent");
    expect(conn).toBeNull();
  });

  it("sets the literal-mode marker on no operator entry, on either lookup, while SEED_LITERAL_VALUES is off", async () => {
    const admin = await getManagedConnections(["admin"]);
    expect(admin.length).toBeGreaterThanOrEqual(3);
    expect(admin.map((c) => c[LITERAL_SEED_FILE])).toEqual(admin.map(() => undefined));
    expect((await getSeedConnectionByIdUnfiltered("user-only"))?.[LITERAL_SEED_FILE]).toBeUndefined();
  });

  it("returns empty array when config file missing", async () => {
    process.env.SEED_CONFIG_PATH = "/nonexistent.yaml";
    resetCache();
    const conns = await getManagedConnections(["admin"]);
    expect(conns).toHaveLength(0);
  });

  it("marks every operator entry literal on both lookups while SEED_LITERAL_VALUES is on, and resolves none", async () => {
    resetLiteralModeNotices();
    process.env.SEED_LITERAL_VALUES = "true";
    try {
      const admin = await getManagedConnections(["admin"]);
      expect(admin.map((c) => [c.seedId, c.password, c.literal, c[LITERAL_SEED_FILE]])).toEqual([
        ["admin-only", "${ADMIN_PG_PASS}", true, true],
        ["everyone", "${SHARED_PG_PASS}", true, true],
        ["admin-and-user", "${BOTH_PG_PASS}", true, true],
      ]);

      const unfiltered = await getSeedConnectionByIdUnfiltered("user-only");
      expect(unfiltered?.password).toBe("${USER_ANALYTICS_PASS}");
      expect(unfiltered?.literal).toBe(true);
      expect(unfiltered?.[LITERAL_SEED_FILE]).toBe(true);
    } finally {
      delete process.env.SEED_LITERAL_VALUES;
    }
  });
});

/*
  Discovered connections (CapRover auto-connect spec 9.5 and 9.7) read through the real loader from an export file,
  next to the multi-role seed file and a bundled package's declared sample, so the order, the clash rule and the role filter are
  measured on the list getManagedConnections really builds.
*/
describe("seed/index with discovered connections", () => {
  const PLAINTEXT_WARNING = "Seed connection has plaintext password, use ${ENV_VAR} syntax";
  let discovery: DiscoveryExportFixture;
  let scratch: string;

  beforeEach(async () => {
    resetCache();
    resetDiscoveryCache();
    resetPlaintextWarnings();
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "multi-role-config.yaml");
    process.env.ADMIN_PG_PASS = "admin-secret";
    process.env.USER_ANALYTICS_PASS = "user-secret";
    process.env.SHARED_PG_PASS = "shared-secret";
    process.env.BOTH_PG_PASS = "both-secret";
    scratch = mkdtempSync(path.join(tmpdir(), "libredb-seed-index-"));
    // getManagedConnections lists the declared sample boot admitted when its file exists; its content is never read here.
    planted = plantDeclaredSample(path.join(scratch, "artifact"));
    const sample = path.join(scratch, PLANTED_SAMPLE_FILE);
    writeFileSync(sample, "");
    process.env[PLANTED_SAMPLE_PATH] = sample;
    await seedSamples(planted.packages, PLANTED_FIRST_ORDER);
    discovery = writeDiscoveryExport([postgresService("pg", "discovered-secret")]);
    process.env.SEED_DISCOVERY_PATH = discovery.path;
  });

  afterEach(() => {
    delete process.env.SEED_CONFIG_PATH;
    delete process.env.ADMIN_PG_PASS;
    delete process.env.USER_ANALYTICS_PASS;
    delete process.env.SHARED_PG_PASS;
    delete process.env.BOTH_PG_PASS;
    delete process.env[PLANTED_SAMPLE_PATH];
    delete process.env.SEED_DISCOVERY_PATH;
    resetCache();
    resetDiscoveryCache();
    resetSampleSeedStates();
    discovery.remove();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("lists the file seeds, then the discovered connections, then the samples", async () => {
    const seedIds = (await getManagedConnections(["admin"])).map((c) => c.seedId);
    expect(seedIds).toEqual(["admin-only", "everyone", "admin-and-user", "caprover-pg", PLANTED_SAMPLE_SEED_ID]);
  });

  it("lists the discovered connections when there is no seed file at all, as the auto-connect template ships", async () => {
    process.env.SEED_CONFIG_PATH = path.join(scratch, "no-seed-file.yaml");
    resetCache();

    const admin = await getManagedConnections(["admin"]);
    expect(admin.map((c) => c.seedId)).toEqual(["caprover-pg", PLANTED_SAMPLE_SEED_ID]);
    expect(admin.find((c) => c.seedId === "caprover-pg")?.literal).toBe(true);
    expect((await getManagedConnections(["user"])).map((c) => c.seedId)).toEqual([]);
  });

  it("never sets the literal-mode marker on a discovered connection or a sample, even in literal mode", async () => {
    process.env.SEED_LITERAL_VALUES = "true";
    try {
      const conns = await getManagedConnections(["admin"]);
      expect(conns.find((c) => c.seedId === "everyone")?.[LITERAL_SEED_FILE]).toBe(true);
      const discovered = conns.find((c) => c.seedId === "caprover-pg");
      expect(discovered?.literal).toBe(true);
      expect(discovered?.[LITERAL_SEED_FILE]).toBeUndefined();
      expect(conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)?.[LITERAL_SEED_FILE]).toBeUndefined();
    } finally {
      delete process.env.SEED_LITERAL_VALUES;
    }
  });

  it("marks a discovered connection literal and leaves the file seeds and samples unmarked", async () => {
    const conns = await getManagedConnections(["admin"]);
    expect(conns.find((c) => c.seedId === "caprover-pg")?.literal).toBe(true);
    expect(conns.find((c) => c.seedId === "everyone")?.literal).toBeUndefined();
    expect(conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)?.literal).toBeUndefined();
  });

  it("lists unavailable entries after the operator's other entries, for the roles they name", async () => {
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          { id: "acme", name: "Acme", type: "acmefoo", host: "acme.example", password: "CANARY", roles: ["*"] },
          { id: "ops", name: "Ops", type: "zetadb", roles: ["admin"] },
          { id: "file-pg", name: "File PG", type: "postgres", host: "file-pg.internal", roles: ["*"] },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();

    expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toEqual([
      "file-pg",
      "acme",
      "ops",
      "caprover-pg",
      PLANTED_SAMPLE_SEED_ID,
    ]);
    expect((await getManagedConnections(["user"])).map((c) => c.seedId)).toEqual(["file-pg", "acme"]);
    const acme = (await getManagedConnections(["user"])).find((c) => c.seedId === "acme");
    expect(acme).not.toHaveProperty("host");
    expect(JSON.stringify(acme)).not.toContain("CANARY");
  });

  it("drops a discovered connection whose id an unavailable entry declares", async () => {
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [{ id: "caprover-pg", name: "Newer engine", type: "acmefoo", roles: ["admin"] }],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();
    resetDiscoveryCache();

    const clashing = (await getManagedConnections(["admin"])).filter((c) => c.seedId === "caprover-pg");
    expect(clashing.map((c) => [c.name, c.type])).toEqual([["Newer engine", "acmefoo"]]);
  });

  it("keeps the seed file's connection when a discovered one takes its id", async () => {
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "caprover-pg",
            name: "File PG",
            type: "postgres",
            host: "file-pg.internal",
            password: "${ADMIN_PG_PASS}",
            roles: ["admin"],
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();
    resetDiscoveryCache();

    const clashing = (await getManagedConnections(["admin"])).filter((c) => c.seedId === "caprover-pg");
    expect(clashing).toHaveLength(1);
    expect(clashing[0]?.host).toBe("file-pg.internal");
    expect(clashing[0]?.password).toBe("admin-secret");
    expect(clashing[0]?.literal).toBeUndefined();
  });

  /*
    The seed file gains a connection whose id is the discovered `caprover-pg`. Only the seed file's cache is reset:
    the loader checks a service's id against the file only when its own cache recomputes, and the two caches expire
    independently, so this is the window of up to one SEED_CACHE_TTL_MS in which the loader still lists the id.
  */
  function gainSeedConnectionWithDiscoveredId(roles: string[]): void {
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "caprover-pg",
            name: "File PG",
            type: "postgres",
            host: "file-pg.internal",
            password: "${ADMIN_PG_PASS}",
            roles,
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();
  }

  it("lists one connection for an id the seed file gains while the discovery cache is warm", async () => {
    // Fills the discovery cache: the export's service is listed, marked literal.
    const before = (await getManagedConnections(["admin"])).filter((c) => c.seedId === "caprover-pg");
    expect(before).toHaveLength(1);
    expect(before[0]?.literal).toBe(true);

    gainSeedConnectionWithDiscoveredId(["admin"]);
    // Control: the loader's cache, which this test did not reset, still lists the id.
    expect((await getDiscoveredConnections()).map((c) => c.id)).toEqual(["caprover-pg"]);

    const after = (await getManagedConnections(["admin"])).filter((c) => c.seedId === "caprover-pg");
    expect(after).toHaveLength(1);
    expect(after[0]?.host).toBe("file-pg.internal");
    expect(after[0]?.password).toBe("admin-secret");
    expect(after[0]?.literal).toBeUndefined();
  });

  it("counts every id in the seed file as taken, including one its role filter hides from the caller", async () => {
    await getManagedConnections(["admin"]);

    // The file's connection is for standard users, so an admin lists neither it nor the discovered one: the
    // loader's rule reads every id in the file, and the merge reads the same set.
    gainSeedConnectionWithDiscoveredId(["user"]);

    const seedIds = (await getManagedConnections(["admin"])).map((c) => c.seedId);
    expect(seedIds).toEqual([PLANTED_SAMPLE_SEED_ID]);
  });

  it("drops a discovered id that only an operator entry dropped for an undefined variable declares", async () => {
    // Fills the discovery cache: the export's service is listed.
    await getManagedConnections(["admin"]);

    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "caprover-pg",
            name: "File PG",
            type: "postgres",
            host: "file-pg.internal",
            password: "${SEED_INDEX_UNSET_PASSWORD}",
            roles: ["admin"],
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();
    // Control: the discovery cache, which this test did not reset, still lists the id.
    expect((await getDiscoveredConnections()).map((c) => c.id)).toEqual(["caprover-pg"]);

    const seedIds = (await getManagedConnections(["admin"])).map((c) => c.seedId);
    expect(seedIds).toEqual([PLANTED_SAMPLE_SEED_ID]);
    expect(await getSeedConnectionByIdUnfiltered("caprover-pg")).toBeNull();
  });

  it("gives a standard user none of the discovered connections", async () => {
    const seedIds = (await getManagedConnections(["user"])).map((c) => c.seedId);
    expect(seedIds).toContain("everyone");
    expect(seedIds.filter((id) => id.startsWith("caprover-"))).toEqual([]);
  });

  it("does not find a discovered id through the unfiltered lookup", async () => {
    // Control: the admin role's list does carry it.
    expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toContain("caprover-pg");
    expect(await getSeedConnectionByIdUnfiltered("caprover-pg")).toBeNull();
  });

  it("keeps a discovered value literal on the list path and logs no plaintext warning for it", async () => {
    const references = writeDiscoveryExport([
      postgresService("ref", "${JWT_SECRET}"),
      postgresService("plain", "plain-discovered-password"),
    ]);
    process.env.SEED_DISCOVERY_PATH = references.path;
    resetDiscoveryCache();
    const warn = spyOn(logger, "warn");

    try {
      const conns = await getManagedConnections(["admin"]);
      expect(conns.find((c) => c.seedId === "caprover-ref")?.password).toBe("${JWT_SECRET}");
      expect(conns.find((c) => c.seedId === "caprover-plain")?.password).toBe("plain-discovered-password");
      expect(warn.mock.calls.filter((call) => call[0] === PLAINTEXT_WARNING)).toEqual([]);
    } finally {
      warn.mockRestore();
      references.remove();
    }
  });

  it("keeps the file seeds and samples when reading the export throws", async () => {
    // A directory where the export file should be: the loader's read throws "not a regular file" inside the source.
    process.env.SEED_DISCOVERY_PATH = scratch;
    resetDiscoveryCache();

    const seedIds = (await getManagedConnections(["admin"])).map((c) => c.seedId);
    expect(seedIds).toEqual(["admin-only", "everyone", "admin-and-user", PLANTED_SAMPLE_SEED_ID]);
  });
});

/*
  Governance mode (docs/GOVERNANCE.md) makes the governance source Studio's only catalog of connections, so the seed
  lookups read no source at all, whatever the environment says. That includes the seed file at its default path,
  which Studio reads when SEED_CONFIG_PATH is unset, as a governance install leaves it. The boot check refuses an
  environment that names a seed file, an export or a sample, and these cases hold where it was bypassed.
*/
describe("seed/index under governance", () => {
  /** A seed file at the default path, which a test cannot write: the readFile spy serves it from memory. */
  const DEFAULT_PATH_SEED = [
    'version: "1"',
    "connections:",
    '  - id: "default-path"',
    '    name: "Default path"',
    "    type: postgres",
    '    host: "db.internal"',
    '    roles: ["*"]',
    "",
  ].join("\n");
  const ENV_KEYS = [
    "GOVERNANCE_SOURCE",
    "SEED_CONFIG_PATH",
    "SEED_DISCOVERY_PATH",
    PLANTED_SAMPLE_PATH,
    SECOND_SAMPLE_PATH,
  ];
  const savedEnv: Record<string, string | undefined> = {};
  const realReadFile = fsPromises.readFile;
  let scratch: string;
  let second: PlantedDeclaredSample;
  /** Both planted samples, as a default deployment's bundled packages declare two. */
  const both = () => ({ declared: [planted.declared, second.declared], refused: new Map() });

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    resetCache();
    resetDiscoveryCache();
    resetSampleSeedStates();
    scratch = mkdtempSync(path.join(tmpdir(), "libredb-seed-index-governance-"));
    planted = plantDeclaredSample(path.join(scratch, "artifact"));
    second = plantSecondDeclaredSample(path.join(scratch, "second-artifact"));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetCache();
    resetDiscoveryCache();
    resetSampleSeedStates();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("under governance a seed file at the default path is never read", async () => {
    const readFile = spyOn(fsPromises, "readFile").mockImplementation(((file: unknown, ...rest: unknown[]) =>
      file === DEFAULT_SEED_CONFIG_PATH
        ? Promise.resolve(DEFAULT_PATH_SEED)
        : Reflect.apply(realReadFile, fsPromises, [file, ...rest])) as typeof fsPromises.readFile);

    try {
      // Control: without governance the seed file at the default path is read, and its connection listed.
      expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toEqual(["default-path"]);
      expect(readFile.mock.calls.map((call) => call[0])).toEqual([DEFAULT_SEED_CONFIG_PATH]);
      resetCache();
      readFile.mockClear();

      process.env.GOVERNANCE_SOURCE = "postgres";

      expect(await getManagedConnections(["admin"])).toEqual([]);
      expect(await getManagedConnections(["user"])).toEqual([]);
      expect(await getSeedListing(["admin"])).toEqual({ before: [], pendingReview: [], after: [] });
      expect(await getSeedConnectionByIdUnfiltered("default-path")).toBeNull();
      expect(readFile).not.toHaveBeenCalled();
    } finally {
      readFile.mockRestore();
    }
  });

  it("under governance neither the discovery export nor a sample is consulted, and no seed is pending", async () => {
    process.env.SEED_CONFIG_PATH = path.join(scratch, "no-seed-file.yaml");
    // Both samples are listed once their file exists; their content is never read here.
    const plantedSample = path.join(scratch, PLANTED_SAMPLE_FILE);
    const secondSample = path.join(scratch, SECOND_SAMPLE_FILE);
    writeFileSync(plantedSample, "");
    writeFileSync(secondSample, "");
    process.env[PLANTED_SAMPLE_PATH] = plantedSample;
    process.env[SECOND_SAMPLE_PATH] = secondSample;
    const discovery = writeDiscoveryExport([postgresService("pg", "discovered-secret")]);
    process.env.SEED_DISCOVERY_PATH = discovery.path;
    await seedSamples(both(), PLANTED_FIRST_ORDER);
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const open = spyOn(fsPromises, "open");
    const statSync = spyOn(fs, "statSync");

    try {
      // Control: without governance the export and both samples are read and listed, and the declared sample pends.
      expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toEqual([
        "caprover-pg",
        PLANTED_SAMPLE_SEED_ID,
        SECOND_SAMPLE_SEED_ID,
      ]);
      expect(open.mock.calls.map((call) => call[0])).toEqual([discovery.path]);
      expect(statSync.mock.calls.map((call) => call[0])).toEqual([plantedSample, secondSample]);
      expect(getPendingSeeds()).toEqual([PLANTED_SAMPLE_SEED_ID]);
      resetCache();
      resetDiscoveryCache();
      open.mockClear();
      statSync.mockClear();

      process.env.GOVERNANCE_SOURCE = "postgres";
      // A governance boot enables no sample, so even a sample set seeding is not pending.
      await seedSamples(both(), PLANTED_FIRST_ORDER);
      setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });

      expect(await getManagedConnections(["admin"])).toEqual([]);
      expect(await getSeedListing(["admin"])).toEqual({ before: [], pendingReview: [], after: [] });
      expect(await getSeedListing(["user"])).toEqual({ before: [], pendingReview: [], after: [] });
      expect(getPendingSeeds()).toEqual([]);
      expect(open).not.toHaveBeenCalled();
      expect(statSync).not.toHaveBeenCalled();
    } finally {
      statSync.mockRestore();
      open.mockRestore();
      warn.mockRestore();
      discovery.remove();
    }
  });

  it("counts an invalid GOVERNANCE_SOURCE as on, so a typo reads no source either", async () => {
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [{ id: "reporting", name: "Reporting", type: "postgres", host: "db.internal", roles: ["*"] }],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    // Control: without governance the file's connection is found.
    expect((await getSeedConnectionByIdUnfiltered("reporting"))?.seedId).toBe("reporting");
    resetCache();

    process.env.GOVERNANCE_SOURCE = "Postgres";

    expect(await getManagedConnections(["admin"])).toEqual([]);
    expect(await getSeedConnectionByIdUnfiltered("reporting")).toBeNull();
  });
});
