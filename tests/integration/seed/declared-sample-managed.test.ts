/**
 * A sample a bundled provider package declares, as the managed connections listing offers it: the planted sample of
 * tests/helpers/planted-declared-sample.ts, offered to administrators only, handed to the sample service as the boot
 * hook hands a declared sample, beside the sample table's LibreDB row where a case turns that row on. A bundled
 * package's sample admitted from its manifest is held end to end by tests/integration/seed/package-sample.test.ts.
 */
import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { forgetStorageLocation } from "@/lib/data-dir";
import { logger } from "@/lib/logger";
import { getManagedConnections, getPendingSeeds, getUnavailableSamples } from "@/lib/seed";
import { resetSampleSeedStates, setSampleSeedState, startSampleSeeding, unavailableSentence } from "@/lib/seed/samples";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_ENGINE,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_NAME,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  PLANTED_SAMPLE_SWITCH,
  plantDeclaredSample,
  type PlantedDeclaredSample,
} from "../../helpers/planted-declared-sample";
import { seedSamples } from "../../helpers/sample-seeding";

const LIBREDB_SAMPLE_SEED_ID = "libredb-embedded-sample";

/*
  A sample path that runs through a regular file is a path the admission cannot check on POSIX, which reports it as
  ENOTDIR, so the sample is refused target-unreadable. Windows reports the same path as absent (ENOENT), so the
  admission lets it through and its copy fails at the mkdir instead, as copy-failed with EEXIST. Both are a failed
  sample listed unavailable with its reason and code while the rest goes on, which is what the test below holds.
*/
const UNCHECKABLE_PATH =
  process.platform === "win32"
    ? ({ reason: "copy-failed", code: "EEXIST" } as const)
    : ({ reason: "target-unreadable", code: "ENOTDIR" } as const);

/** A file at the sample's path: the listing reads only that it exists, never its content. */
function writeSampleFile(file: string): void {
  fs.writeFileSync(file, "");
}

const tmpDirs: string[] = [];
function temporaryDirectory(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "declared-sample-managed-"));
  tmpDirs.push(dir);
  return dir;
}

function useTempSamplePath(): string {
  const file = path.join(temporaryDirectory(), PLANTED_SAMPLE_FILE);
  process.env[PLANTED_SAMPLE_PATH] = file;
  return file;
}

/** The planted sample of the case, its asset written into an artifact directory of its own before each case. */
let planted: PlantedDeclaredSample;

/** Seeds the planted sample and the table's row, as boot does, the planted one first. */
function seedPlanted(): Promise<void> {
  return seedSamples(planted.packages, PLANTED_FIRST_ORDER);
}

beforeEach(() => {
  resetSampleSeedStates();
  // The storage location is taken once per process; a test that sets STORAGE_SQLITE_PATH has it taken again from that.
  forgetStorageLocation();
  planted = plantDeclaredSample(temporaryDirectory());
  // This file is about the declared sample: the LibreDB row is off unless a test sets its path and turns it back on.
  process.env.LIBREDB_EMBEDDED_SAMPLE = "false";
});

afterEach(() => {
  forgetStorageLocation();
  for (const d of tmpDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  tmpDirs.length = 0;
  delete process.env[PLANTED_SAMPLE_SWITCH];
  delete process.env[PLANTED_SAMPLE_PATH];
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  delete process.env.LIBREDB_EMBEDDED_SAMPLE;
  delete process.env.LIBREDB_EMBEDDED_SAMPLE_PATH;
  resetSampleSeedStates();
});

describe("getManagedConnections: a declared sample", () => {
  test("advertises the sample once the seeded file exists", async () => {
    const file = useTempSamplePath();
    writeSampleFile(file);
    await seedPlanted();

    const conns = await getManagedConnections(["admin"]);
    const sample = conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID);
    expect(sample).toBeDefined();
    expect(sample?.type as string | undefined).toBe(PLANTED_SAMPLE_ENGINE);
    expect(sample?.name).toBe(PLANTED_SAMPLE_NAME);
    expect(sample?.database).toBe(file);
    expect(sample?.managed).toBe(false);
  });

  test("neither lists nor reports pending a sample the enabled providers leave out", async () => {
    const file = useTempSamplePath();
    writeSampleFile(file);
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres";
    await seedPlanted();
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });

    const conns = await getManagedConnections(["admin"]);

    expect(conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    expect(getPendingSeeds()).toEqual([]);
  });

  test("with LIBREDB_ENABLED_PROVIDERS=libredb the declared sample is not seeded, listed, pending or unavailable", async () => {
    const file = useTempSamplePath();
    process.env.LIBREDB_EMBEDDED_SAMPLE = "false";
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
    // Its asset is in its artifact, so only the sample's being off can keep its file from being copied.
    await startSampleSeeding(planted.packages, PLANTED_FIRST_ORDER);
    expect(fs.existsSync(file)).toBe(false);
    writeSampleFile(file);
    expect((await getManagedConnections(["admin"])).find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
    expect(getPendingSeeds()).toEqual([]);
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, {
      phase: "failed",
      reason: "copy-failed",
      sentence: unavailableSentence("copy-failed"),
    });
    expect(getUnavailableSamples(["admin"])).toEqual([]);
  });

  test("a target that names the storage database is refused, never listed although the file exists, and unavailable", async () => {
    const storage = useTempSamplePath();
    writeSampleFile(storage);
    const savedStorage = process.env.STORAGE_SQLITE_PATH;
    process.env.STORAGE_SQLITE_PATH = storage;
    process.env.LIBREDB_EMBEDDED_SAMPLE = "false";
    try {
      await startSampleSeeding(planted.packages, PLANTED_FIRST_ORDER);
      expect((await getManagedConnections(["admin"])).find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
      expect(getUnavailableSamples(["admin"])).toEqual([
        {
          seedId: PLANTED_SAMPLE_SEED_ID,
          name: PLANTED_SAMPLE_NAME,
          reason: "target-reserved",
          sentence: unavailableSentence("target-reserved"),
        },
      ]);
      expect(getUnavailableSamples(["user"])).toEqual([]);
    } finally {
      if (savedStorage === undefined) delete process.env.STORAGE_SQLITE_PATH;
      else process.env.STORAGE_SQLITE_PATH = savedStorage;
    }
  });

  test("a target whose path cannot be checked is unavailable, and every listing still answers for every role", async () => {
    const dir = temporaryDirectory();
    const blocker = path.join(dir, "a-regular-file");
    writeSampleFile(blocker);
    process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
    const libredbFile = path.join(dir, "sample.libredb");
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = libredbFile;
    delete process.env.LIBREDB_EMBEDDED_SAMPLE;
    const savedAssets = process.env.SEED_ASSETS_DIR;
    process.env.SEED_ASSETS_DIR = path.resolve(import.meta.dir, "../../../seed-assets");
    try {
      await startSampleSeeding(planted.packages, PLANTED_FIRST_ORDER);
      expect(fs.existsSync(libredbFile)).toBe(true);
      expect((await getManagedConnections(["admin"])).map((c) => c.seedId)).toEqual([LIBREDB_SAMPLE_SEED_ID]);
      expect((await getManagedConnections(["user"])).map((c) => c.seedId)).toEqual([LIBREDB_SAMPLE_SEED_ID]);
      expect(getPendingSeeds()).toEqual([]);
      expect(getUnavailableSamples(["admin"])).toEqual([
        {
          seedId: PLANTED_SAMPLE_SEED_ID,
          name: PLANTED_SAMPLE_NAME,
          reason: UNCHECKABLE_PATH.reason,
          sentence: unavailableSentence(UNCHECKABLE_PATH.reason, UNCHECKABLE_PATH.code, "package"),
        },
      ]);
      expect(getUnavailableSamples(["user"])).toEqual([]);
    } finally {
      if (savedAssets === undefined) delete process.env.SEED_ASSETS_DIR;
      else process.env.SEED_ASSETS_DIR = savedAssets;
    }
  });

  /*
    Order is the default connection. `useConnectionManager` selects the first merged connection when no active id is
    persisted, so whichever sample leads is what a brand-new user lands on. Studio lists the samples in the
    distribution's sample order (distribution/sample-order.json), which puts the sample of an engine whose grants hold
    agent execution before the LibreDB one, whose provider implements no read-only statement path: leading with
    LibreDB put every zero-config user on the one connection the agent can never run against, and it took a real run to
    notice. A declared sample and a row of the table are listed by the same order.

    An operator's own seed config still leads: those are appended before either sample, so this only decides which of
    the built-ins comes first.
  */
  test("leads the built-in samples when the sample order lists it first, so a first run lands on it", async () => {
    const plantedFile = useTempSamplePath();
    writeSampleFile(plantedFile);

    const libredbFile = path.join(temporaryDirectory(), "sample.libredb");
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = libredbFile;
    delete process.env.LIBREDB_EMBEDDED_SAMPLE;
    fs.writeFileSync(libredbFile, "");
    await seedPlanted();

    const seedIds = (await getManagedConnections(["admin"])).map((c) => c.seedId);
    expect(seedIds).toContain(LIBREDB_SAMPLE_SEED_ID);
    expect(seedIds.indexOf(PLANTED_SAMPLE_SEED_ID)).toBeLessThan(seedIds.indexOf(LIBREDB_SAMPLE_SEED_ID));
  });

  test("omits the sample while the file does not exist, and lists it unavailable", async () => {
    const file = useTempSamplePath();
    writeSampleFile(file);
    await seedPlanted();
    // Admitted at boot, but the listing checks the file on every request.
    fs.rmSync(file);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const conns = await getManagedConnections(["admin"]);
      expect(conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
      expect(getUnavailableSamples(["admin"]).map(({ seedId, reason }) => [seedId, reason])).toEqual([
        [PLANTED_SAMPLE_SEED_ID, "target-lost"],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("omits the sample when disabled via env", async () => {
    const file = useTempSamplePath();
    writeSampleFile(file);
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    await seedPlanted();

    const conns = await getManagedConnections(["admin"]);
    expect(conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
  });

  test("in test runs, only considers the sample when an explicit path override is set", async () => {
    // No path override: a real file at the default target in ./data (if any) must not perturb unrelated suites.
    // Seeded into a data directory of this test's own, with the file at the default target.
    const dataDir = temporaryDirectory();
    writeSampleFile(path.join(dataDir, PLANTED_SAMPLE_FILE));
    const savedStorage = process.env.STORAGE_SQLITE_PATH;
    process.env.STORAGE_SQLITE_PATH = path.join(dataDir, "libredb-storage.db");
    try {
      await startSampleSeeding(planted.packages, PLANTED_FIRST_ORDER);
      const conns = await getManagedConnections(["admin"]);
      expect(conns.find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    } finally {
      if (savedStorage === undefined) delete process.env.STORAGE_SQLITE_PATH;
      else process.env.STORAGE_SQLITE_PATH = savedStorage;
    }
  });
});

describe("getPendingSeeds", () => {
  test("reports the declared sample only while seeding is in flight", async () => {
    writeSampleFile(useTempSamplePath());
    await seedPlanted();
    expect(getPendingSeeds()).toEqual([]);
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
    expect(getPendingSeeds()).toEqual([PLANTED_SAMPLE_SEED_ID]);
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "done" });
    expect(getPendingSeeds()).toEqual([]);
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, {
      phase: "failed",
      reason: "copy-failed",
      sentence: unavailableSentence("copy-failed"),
    });
    expect(getPendingSeeds()).toEqual([]);
  });

  test("reports nothing while seeding if the sample is disabled", async () => {
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    await seedPlanted();
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
    expect(getPendingSeeds()).toEqual([]);
  });
});

test("a declared sample offered to administrators only is omitted for non-admin roles", async () => {
  const file = useTempSamplePath();
  writeSampleFile(file);
  await seedPlanted();
  for (const roles of [["user"], ["*"], []]) {
    expect((await getManagedConnections(roles)).find((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
  }
});
