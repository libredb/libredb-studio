/**
 * The built-in sample service (src/lib/seed/samples.ts): the one enablement rule every sample follows, the targets and
 * their admission, the asset directory setting, the per-sample seed state, and startSampleSeeding, which copies every
 * enabled, admitted sample and logs each outcome once.
 *
 * A case about two samples lists a planted bundled package's declared sample, offered to administrators, first and a
 * second planted one, offered to every role, second (tests/helpers/planted-declared-sample.ts), as the boot hook hands
 * declared samples; each asset is read from its own artifact directory. The sample table (`SAMPLES`) holds no row
 * since LibreDB's sample moved into its provider package's manifest, so the cases that read a row (the table's rows
 * and roles, a row's asset path under the seed assets directory, a row's copy from it and its asset-directory-unset
 * refusal) left with that row; the second planted sample stands where the row stood in every other case. The
 * enabled providers' rule, which reads a type id a catalog serves, is held over planted declared samples by
 * tests/unit/seed/package-samples.test.ts "every rule of a table row runs on a declared sample ...".
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { forgetStorageLocation, storageLocation } from "@/lib/data-dir";
import { logger } from "@/lib/logger";
import {
  getSampleSeedState,
  type PackageSamples,
  resetSampleSeedStates,
  sampleAdmissions,
  sampleAssetPath,
  sampleConnection,
  sampleConsidered,
  sampleEnabled,
  sampleTarget,
  seedAssetsDirectory,
  seededSampleAdmissions,
  setSampleSeedState,
  startSampleSeeding,
  unavailableSentence,
  type SampleSpec,
} from "@/lib/seed/samples";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_ENGINE,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  PLANTED_SAMPLE_SWITCH,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  type PlantedDeclaredSample,
  SECOND_SAMPLE_ENGINE,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
  SECOND_SAMPLE_SWITCH,
} from "../../helpers/planted-declared-sample";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

const ROOT = path.resolve(import.meta.dir, "../../..");

const ENV_KEYS = [
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "LIBREDB_ENABLED_PROVIDERS",
  PLANTED_SAMPLE_SWITCH,
  PLANTED_SAMPLE_PATH,
  SECOND_SAMPLE_SWITCH,
  SECOND_SAMPLE_PATH,
  "SEED_ASSETS_DIR",
  "STORAGE_SQLITE_PATH",
  "NODE_ENV",
];
const saved: Record<string, string | undefined> = {};
/** process.env with NODE_ENV writable, which the env typings declare read-only. */
const env = process.env as Record<string, string | undefined>;
const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "samples-"));
  temporaryDirectories.push(directory);
  return directory;
}

/** The planted samples of the case, each written into an artifact directory of its own before each case. */
let planted: PlantedDeclaredSample;
let second: PlantedDeclaredSample;
/** Both, as the boot hook hands them. */
let both: PackageSamples;

/** What the rules read of the planted sample's spec. */
function plantedSpec(): Pick<SampleSpec, "roles" | "switchVariable" | "pathVariable" | "fileName"> {
  return {
    roles: planted.declared.roles,
    switchVariable: PLANTED_SAMPLE_SWITCH,
    pathVariable: PLANTED_SAMPLE_PATH,
    fileName: PLANTED_SAMPLE_FILE,
  };
}

/** What the rules read of the second planted sample's spec. */
function secondSpec(): Pick<SampleSpec, "roles" | "switchVariable" | "pathVariable" | "fileName"> {
  return {
    roles: second.declared.roles,
    switchVariable: SECOND_SAMPLE_SWITCH,
    pathVariable: SECOND_SAMPLE_PATH,
    fileName: SECOND_SAMPLE_FILE,
  };
}

/** The admissions of the two planted samples, the first one first. */
function admissions() {
  return sampleAdmissions(both, PLANTED_FIRST_ORDER);
}

/** Seeds the two planted samples, the first one first. */
function seed(): Promise<void> {
  return startSampleSeeding(both, PLANTED_FIRST_ORDER);
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete env[key];
  }
  // A data directory of this test's own, so a default target never names the developer's ./data.
  process.env.STORAGE_SQLITE_PATH = path.join(temporaryDirectory(), "libredb-storage.db");
  process.env.SEED_ASSETS_DIR = path.join(ROOT, "seed-assets");
  planted = plantDeclaredSample(temporaryDirectory());
  second = plantSecondDeclaredSample(temporaryDirectory());
  both = { declared: [planted.declared, second.declared], refused: new Map() };
  resetSampleSeedStates();
  // The storage location is taken once per process: forgotten here, the first admission of each test takes it from the
  // STORAGE_SQLITE_PATH that test sets.
  forgetStorageLocation();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  resetSampleSeedStates();
  forgetStorageLocation();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("enablement", () => {
  test("default on, only the exact value false turns a sample off", () => {
    for (const [type, spec] of [
      [PLANTED_SAMPLE_ENGINE, plantedSpec()],
      [SECOND_SAMPLE_ENGINE, secondSpec()],
    ] as const) {
      expect(sampleEnabled(type, spec)).toBe(true);
      process.env[spec.switchVariable] = "false";
      expect(sampleEnabled(type, spec)).toBe(false);
      process.env[spec.switchVariable] = "FALSE";
      expect(sampleEnabled(type, spec)).toBe(true);
      process.env[spec.switchVariable] = "TRUE";
      expect(sampleEnabled(type, spec)).toBe(true);
    }
  });

  test("under governance every sample is off, whatever its switch says", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    for (const [type, spec] of [
      [PLANTED_SAMPLE_ENGINE, plantedSpec()],
      [SECOND_SAMPLE_ENGINE, secondSpec()],
    ] as const) {
      expect(sampleEnabled(type, spec)).toBe(false);
      process.env[spec.switchVariable] = "true";
      expect(sampleEnabled(type, spec)).toBe(false);
    }
  });

  test("with the access review on, a sample offered beyond admin is on only for the exact value true", () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    expect(sampleEnabled(PLANTED_SAMPLE_ENGINE, plantedSpec())).toBe(true);
    expect(sampleEnabled(SECOND_SAMPLE_ENGINE, secondSpec())).toBe(false);
    process.env[SECOND_SAMPLE_SWITCH] = "TRUE";
    expect(sampleEnabled(SECOND_SAMPLE_ENGINE, secondSpec())).toBe(false);
    process.env[SECOND_SAMPLE_SWITCH] = "true";
    expect(sampleEnabled(SECOND_SAMPLE_ENGINE, secondSpec())).toBe(true);
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    expect(sampleEnabled(PLANTED_SAMPLE_ENGINE, plantedSpec())).toBe(false);
  });

  test("in a test run a sample is considered only when its path override is set", () => {
    env.NODE_ENV = "test";
    expect(sampleConsidered(plantedSpec())).toBe(false);
    process.env[PLANTED_SAMPLE_PATH] = "/somewhere/sample.db";
    expect(sampleConsidered(plantedSpec())).toBe(true);
    env.NODE_ENV = "production";
    expect(sampleConsidered(secondSpec())).toBe(true);
  });
});

describe("targets and their admission", () => {
  test("a target is the path override when set, else the file name in the data directory", () => {
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    expect(sampleTarget(plantedSpec())).toBe(path.join(dataDir, PLANTED_SAMPLE_FILE));
    expect(sampleTarget(secondSpec())).toBe(path.join(dataDir, SECOND_SAMPLE_FILE));
    process.env[SECOND_SAMPLE_PATH] = "/custom/x.db";
    expect(sampleTarget(secondSpec())).toBe("/custom/x.db");
  });

  test("the default targets and their sidecar families are pairwise disjoint and none is a reserved storage path", () => {
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: SECOND_SAMPLE_ENGINE, refusal: null },
    ]);
  });

  test("a target that names the storage database is refused as target-reserved", () => {
    process.env[PLANTED_SAMPLE_PATH] = process.env.STORAGE_SQLITE_PATH;
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: "target-reserved" },
      { type: SECOND_SAMPLE_ENGINE, refusal: null },
    ]);
    // A sidecar of the storage database is the storage database's too: the sample's -wal names it.
    process.env[PLANTED_SAMPLE_PATH] = "";
    process.env[SECOND_SAMPLE_PATH] = path.join(
      path.dirname(process.env.STORAGE_SQLITE_PATH ?? ""),
      "libredb-storage.db-wal",
    );
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-reserved"]);
  });

  test("a target that names a storage file in another letter case is refused as target-reserved, before that file exists", () => {
    // On macOS and Windows each spelling is the storage file itself; none of the files exists yet, as on a first boot.
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    for (const name of [
      "LIBREDB-STORAGE.db",
      "LibreDB-Storage.db-WAL",
      "libredb-storage.DB-shm",
      "Auth-Bootstrap.json",
      "AUTH-BOOTSTRAP.JSON.BAK",
      "Auth-Bootstrap.json.1234.TMP",
    ]) {
      process.env[PLANTED_SAMPLE_PATH] = path.join(dataDir, name);
      expect([name, admissions().map(({ refusal }) => refusal)]).toEqual([name, ["target-reserved", null]]);
    }
  });

  test("a target that spells a storage file in another Unicode normalization form is refused as target-reserved", () => {
    // APFS ignores normalization, so on macOS the decomposed spelling is the storage file itself; it does not exist yet.
    const dataDir = temporaryDirectory();
    process.env.STORAGE_SQLITE_PATH = path.join(dataDir, "st\u00f6rage.db");
    for (const name of ["sto\u0308rage.db", "STO\u0308RAGE.db-wal"]) {
      process.env[PLANTED_SAMPLE_PATH] = path.join(dataDir, name);
      expect([name, admissions().map(({ refusal }) => refusal)]).toEqual([name, ["target-reserved", null]]);
    }
  });

  test.skipIf(process.platform === "win32")(
    "a storage database reached through a symlinked directory spelled in another case is target-reserved (POSIX)",
    () => {
      const root = temporaryDirectory();
      symlinkSync(temporaryDirectory(), path.join(root, "Data"), "dir");
      process.env.STORAGE_SQLITE_PATH = path.join(root, "Data", "libredb-storage.db");
      process.env[PLANTED_SAMPLE_PATH] = path.join(root, "data", "libredb-storage.db");
      expect(admissions().map(({ refusal }) => refusal)).toEqual(["target-reserved", null]);
    },
  );

  test("a second sample on the first one's file is refused as target-conflict", () => {
    const shared = path.join(temporaryDirectory(), "one.db");
    process.env[PLANTED_SAMPLE_PATH] = shared;
    process.env[SECOND_SAMPLE_PATH] = shared;
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: SECOND_SAMPLE_ENGINE, refusal: "target-conflict" },
    ]);
    // A target that is another's sidecar conflicts as well.
    process.env[SECOND_SAMPLE_PATH] = `${shared}-wal`;
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
  });

  test.each(["", "-wal", "-shm", "-journal", ".lock"])(
    "a sample on another's file or on its %p sidecar is refused as target-conflict, in either direction",
    (suffix) => {
      const base = path.join(temporaryDirectory(), "one.db");
      process.env[PLANTED_SAMPLE_PATH] = base;
      process.env[SECOND_SAMPLE_PATH] = `${base}${suffix}`;
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
      process.env[PLANTED_SAMPLE_PATH] = `${base}${suffix}`;
      process.env[SECOND_SAMPLE_PATH] = base;
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    },
  );

  test("two paths to one file through a symlinked directory are one target, so the second is target-conflict", () => {
    const data = temporaryDirectory();
    const alias = path.join(temporaryDirectory(), "alias");
    symlinkSync(data, alias, process.platform === "win32" ? "junction" : "dir");
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "shared.db");
    process.env[SECOND_SAMPLE_PATH] = path.join(alias, "shared.db");
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: SECOND_SAMPLE_ENGINE, refusal: "target-conflict" },
    ]);
  });

  test("two targets equal ignoring letter case are one target on every OS, so the second is target-conflict", () => {
    // On macOS and Windows the two spellings name one file; the comparison is the same on every OS, so this runs on Linux.
    const data = temporaryDirectory();
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "Shared.db");
    process.env[SECOND_SAMPLE_PATH] = path.join(data, "shared.DB");
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: SECOND_SAMPLE_ENGINE, refusal: "target-conflict" },
    ]);
    // A sidecar spelled in another case, and a directory that does not exist yet spelled in another case.
    process.env[SECOND_SAMPLE_PATH] = path.join(data, "SHARED.db-WAL");
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "Sub", "one.db");
    process.env[SECOND_SAMPLE_PATH] = path.join(data, "sub", "one.db");
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
  });

  test("a symlinked directory and another spelling of it in letter case are one target, in either order", () => {
    // On Linux `dir` does not exist and is not followed, so the paths as given are compared too; on macOS and Windows `dir` is `Dir`.
    const root = temporaryDirectory();
    symlinkSync(temporaryDirectory(), path.join(root, "Dir"), process.platform === "win32" ? "junction" : "dir");
    const linked = path.join(root, "Dir", "s.db");
    const spelled = path.join(root, "dir", "s.db");
    process.env[PLANTED_SAMPLE_PATH] = linked;
    process.env[SECOND_SAMPLE_PATH] = spelled;
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    process.env[PLANTED_SAMPLE_PATH] = spelled;
    process.env[SECOND_SAMPLE_PATH] = linked;
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
  });

  test("two targets that differ only in Unicode normalization form are one target on every OS, so the second is target-conflict", () => {
    // APFS ignores normalization, so on macOS the precomposed and the decomposed u with diaeresis name one file.
    const data = temporaryDirectory();
    for (const [first, second] of [
      ["m\u00fcller.db", "mu\u0308ller.db"],
      ["Mu\u0308ller.db", "m\u00fcller.db-wal"],
      [path.join("\u00dcber", "one.db"), path.join("u\u0308ber", "one.db")],
    ]) {
      process.env[PLANTED_SAMPLE_PATH] = path.join(data, first);
      process.env[SECOND_SAMPLE_PATH] = path.join(data, second);
      expect([first, second, admissions().map(({ refusal }) => refusal)]).toEqual([
        first,
        second,
        [null, "target-conflict"],
      ]);
    }
  });

  test("two targets whose names are different letters are both admitted, whatever their normalization form", () => {
    const data = temporaryDirectory();
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "m\u00fcller.db");
    process.env[SECOND_SAMPLE_PATH] = path.join(data, "mo\u0308ller.db");
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, null]);
  });

  test("letter case is folded one code point at a time, so the two lower-case sigmas are one letter", () => {
    // NTFS upcases both σ and ς to Σ, and APFS folds ς to σ.
    const data = temporaryDirectory();
    for (const [first, second] of [
      ["οδοσ.db", "οδος.db"],
      ["ΟΔΟΣ.db", "οδος.db"],
    ]) {
      process.env[PLANTED_SAMPLE_PATH] = path.join(data, first);
      process.env[SECOND_SAMPLE_PATH] = path.join(data, second);
      expect([first, second, admissions().map(({ refusal }) => refusal)]).toEqual([
        first,
        second,
        [null, "target-conflict"],
      ]);
    }
  });

  test.skipIf(process.platform === "win32")(
    "a dangling symlink target claims both the link path and its target, so a sidecar of either is target-conflict (POSIX)",
    () => {
      const data = temporaryDirectory();
      const elsewhere = temporaryDirectory();
      const link = path.join(data, "link.db");
      symlinkSync(path.join(elsewhere, "x.db"), link);
      process.env[PLANTED_SAMPLE_PATH] = link;
      // The copy's rename replaces the dangling link with a regular file, so the sample and its sidecars live at the link path.
      process.env[SECOND_SAMPLE_PATH] = `${link}-wal`;
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
      // An engine that opens the link while it is live reaches the link's target.
      process.env[SECOND_SAMPLE_PATH] = path.join(elsewhere, "x.db-wal");
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a target whose path cannot be checked is refused as target-unreadable with its error, and the other sample is admitted (POSIX: Windows reads a path through a regular file as absent)",
    () => {
      const blocker = path.join(temporaryDirectory(), "a-regular-file");
      writeFileSync(blocker, "");
      process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
      const admitted = admissions();
      expect(admitted.map(({ type, refusal }) => ({ type, refusal }))).toEqual([
        { type: PLANTED_SAMPLE_ENGINE, refusal: "target-unreadable" },
        { type: SECOND_SAMPLE_ENGINE, refusal: null },
      ]);
      expect(admitted[0]?.failure?.code).toBe("ENOTDIR");
      expect(admitted[0]?.failure?.message).toContain(blocker);
      expect(admitted[1]?.failure).toBeUndefined();
    },
  );

  // POSIX reports a path through a regular file as ENOTDIR, so the admission refuses it; Windows reports it as absent
  // (ENOENT), which the admission reads as a target that does not exist yet, so it admits it and its copy fails later.
  test("a target through a regular file is refused as target-unreadable on POSIX and admitted on Windows", () => {
    const blocker = path.join(temporaryDirectory(), "a-regular-file");
    writeFileSync(blocker, "");
    process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
    const [first] = admissions();
    expect({ refusal: first?.refusal, code: first?.failure?.code }).toEqual(
      process.platform === "win32"
        ? { refusal: null, code: undefined }
        : { refusal: "target-unreadable", code: "ENOTDIR" },
    );
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a target in a directory the server cannot search is refused as target-unreadable naming EACCES (POSIX, not root)",
    () => {
      const locked = temporaryDirectory();
      process.env[PLANTED_SAMPLE_PATH] = path.join(locked, PLANTED_SAMPLE_FILE);
      chmodSync(locked, 0o000);
      try {
        const admitted = admissions();
        expect(admitted.map(({ refusal }) => refusal)).toEqual(["target-unreadable", null]);
        expect(admitted[0]?.failure?.code).toBe("EACCES");
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );

  test("only enabled samples are admitted, so a disabled one conflicts with nothing", () => {
    const shared = path.join(temporaryDirectory(), "one.db");
    process.env[PLANTED_SAMPLE_PATH] = shared;
    process.env[SECOND_SAMPLE_PATH] = shared;
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: SECOND_SAMPLE_ENGINE, refusal: null },
    ]);
  });
});

describe("the seed assets directory", () => {
  test("reads the seed assets directory from SEED_ASSETS_DIR, and has none when it is unset or blank, whatever the working directory holds", () => {
    // The working directory holds a seed-assets directory, so a fallback to it could not pass unnoticed.
    expect(existsSync(path.join(process.cwd(), "seed-assets"))).toBe(true);
    const spec = admissions()[1]?.spec;
    if (spec === undefined) throw new Error("the second planted sample is not admitted");
    process.env.SEED_ASSETS_DIR = "/opt/studio/seed-assets";
    expect(seedAssetsDirectory()).toBe(path.resolve("/opt/studio/seed-assets"));
    expect(sampleAssetPath(spec)).toBe(path.join(path.resolve("/opt/studio/seed-assets"), "sample", "data.db"));
    process.env.SEED_ASSETS_DIR = "  relative/assets ";
    expect(seedAssetsDirectory()).toBe(path.resolve(process.cwd(), "relative/assets"));
    for (const value of [undefined, "", "   "]) {
      if (value === undefined) delete process.env.SEED_ASSETS_DIR;
      else process.env.SEED_ASSETS_DIR = value;
      expect(seedAssetsDirectory()).toBeNull();
      expect(sampleAssetPath(spec)).toBeNull();
    }
  });
});

describe("the seed state and the connection record", () => {
  test("a state is kept per seed id, on the process, until reset", () => {
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
    setSampleSeedState(SECOND_SAMPLE_SEED_ID, {
      phase: "failed",
      reason: "asset-missing",
      sentence: unavailableSentence("asset-missing", undefined, "package"),
    });
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "seeding" });
    expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)?.phase).toBe("failed");
    resetSampleSeedStates();
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toBeUndefined();
  });

  test("the connection record is today's: editable, unmanaged, at the admitted target, created at the epoch", () => {
    for (const { type, spec } of admissions()) {
      const target = path.join(temporaryDirectory(), spec.fileName);
      expect<unknown>(sampleConnection(type, spec, target)).toEqual({
        id: `seed:${spec.seedId}`,
        seedId: spec.seedId,
        name: spec.name,
        type,
        database: target,
        managed: false,
        roles: [...spec.roles],
        createdAt: new Date(0),
      });
    }
  });

  test("every reason has a sentence that names no path, and a failure names its code when it has one", () => {
    expect(unavailableSentence("asset-directory-unset")).toBe(
      "No seed assets directory is set (SEED_ASSETS_DIR), so this sample was not copied. Start the server through its launcher, or set SEED_ASSETS_DIR to the seed-assets directory of this release.",
    );
    expect(unavailableSentence("asset-missing")).toBe(
      "This sample's file is not in the seed assets directory (SEED_ASSETS_DIR), so it was not copied. The server log names the path.",
    );
    expect(unavailableSentence("digest-mismatch")).toBe(
      "This sample's file in the seed assets directory is not the one this LibreDB Studio ships, so it was not copied.",
    );
    expect(unavailableSentence("copy-failed", "EACCES")).toBe(
      "This sample could not be copied into the server's data directory (EACCES). The server log names the path.",
    );
    expect(unavailableSentence("copy-failed")).toBe(
      "This sample could not be copied into the server's data directory. The server log names the path.",
    );
    expect(unavailableSentence("asset-unreadable", "EACCES")).toBe(
      "This sample's file in the seed assets directory (SEED_ASSETS_DIR) could not be read (EACCES), so it was not copied. The server log names the path.",
    );
    expect(unavailableSentence("asset-unreadable")).toBe(
      "This sample's file in the seed assets directory (SEED_ASSETS_DIR) could not be read, so it was not copied. The server log names the path.",
    );
    expect(unavailableSentence("target-unreadable", "ENOTDIR")).toBe(
      "The server could not check this sample's path (ENOTDIR), so the sample is not created there. The server log names the path.",
    );
    expect(unavailableSentence("target-unreadable")).toBe(
      "The server could not check this sample's path, so the sample is not created there. The server log names the path.",
    );
    expect(unavailableSentence("target-reserved")).toBe(
      "This sample's path names one of the server's own storage files, so the sample is not created there.",
    );
    expect(unavailableSentence("target-conflict")).toBe(
      "This sample's path is another sample's, so only the first one is created.",
    );
    expect(unavailableSentence("copy-defect")).toBe(
      "This sample's copy met an internal error, so it was not copied. The server log shows the error as an unhandled rejection.",
    );
    expect(unavailableSentence("target-lost", "ENOENT")).toBe(
      "The server can no longer find or check this sample's file (ENOENT). The server log names the path.",
    );
    expect(unavailableSentence("target-lost")).toBe(
      "The server can no longer find or check this sample's file. The server log names the path.",
    );
  });
});

describe("startSampleSeeding", () => {
  test("marks every enabled sample seeding at once, then copies each and logs one info line", async () => {
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    const info = spyOn(logger, "info").mockImplementation(() => {});
    // The boot takes Studio's storage location before it seeds, and logs that line itself, not the sample service.
    storageLocation();
    info.mockClear();
    try {
      const seeding = seed();
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "seeding" });
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "seeding" });
      await seeding;
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(readdirSync(dataDir).sort()).toEqual([PLANTED_SAMPLE_FILE, SECOND_SAMPLE_FILE]);
      expect(readFileSync(path.join(dataDir, SECOND_SAMPLE_FILE)).equals(second.bytes)).toBe(true);
      expect(readFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE)).equals(planted.bytes)).toBe(true);
      // The two copies run concurrently, so their lines arrive in either order.
      expect(info.mock.calls.map(([message, context]) => `${message}: ${context?.seedId}`).sort()).toEqual([
        `Embedded sample copied: ${PLANTED_SAMPLE_SEED_ID}`,
        `Embedded sample copied: ${SECOND_SAMPLE_SEED_ID}`,
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test("a sample already present is one debug line and no info line", async () => {
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    writeFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "the user's edits");
    writeFileSync(path.join(dataDir, SECOND_SAMPLE_FILE), "the user's edits");
    const info = spyOn(logger, "info").mockImplementation(() => {});
    const debug = spyOn(logger, "debug").mockImplementation(() => {});
    // The boot takes Studio's storage location before it seeds, and logs that line itself, not the sample service.
    storageLocation();
    info.mockClear();
    try {
      await seed();
      expect(info).not.toHaveBeenCalled();
      expect(debug.mock.calls.map(([message, context]) => `${message}: ${context?.seedId}`).sort()).toEqual([
        `Embedded sample already present: ${PLANTED_SAMPLE_SEED_ID}`,
        `Embedded sample already present: ${SECOND_SAMPLE_SEED_ID}`,
      ]);
      expect(readFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "utf8")).toBe("the user's edits");
      expect(readFileSync(path.join(dataDir, SECOND_SAMPLE_FILE), "utf8")).toBe("the user's edits");
    } finally {
      info.mockRestore();
      debug.mockRestore();
    }
  });

  test("a copy that fails is failed with its reason and sentence, logged once as a warning", async () => {
    rmSync(path.join(second.declared.artifact, "sample", "data.db"));
    rmSync(path.join(planted.declared.artifact, "sample", "data.db"));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await seed();
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({
        phase: "failed",
        reason: "asset-missing",
        sentence: unavailableSentence("asset-missing", undefined, "package"),
      });
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({
        phase: "failed",
        reason: "asset-missing",
        sentence: unavailableSentence("asset-missing", undefined, "package"),
      });
      expect(
        warn.mock.calls.map(([message, context]) => `${message}: ${context?.seedId} ${context?.reason}`).sort(),
      ).toEqual([
        `Embedded sample unavailable: ${PLANTED_SAMPLE_SEED_ID} asset-missing`,
        `Embedded sample unavailable: ${SECOND_SAMPLE_SEED_ID} asset-missing`,
      ]);
      const [, secondContext] = warn.mock.calls.find(([, c]) => c?.seedId === SECOND_SAMPLE_SEED_ID) ?? [];
      expect(secondContext?.assets).toBe(second.declared.artifact);
      expect(secondContext?.target).toBe(sampleTarget(secondSpec()));
      expect(String(secondContext?.error)).toContain("data.db");
      const [, context] = warn.mock.calls.find(([, c]) => c?.seedId === PLANTED_SAMPLE_SEED_ID) ?? [];
      expect(context?.assets).toBe(planted.declared.artifact);
      expect(context?.target).toBe(sampleTarget(plantedSpec()));
      expect(String(context?.error)).toContain("data.db");
    } finally {
      warn.mockRestore();
    }
  });

  test("a sample whose file is in place stays done with SEED_ASSETS_DIR unset, and nothing warns", async () => {
    delete process.env.SEED_ASSETS_DIR;
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    writeFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "the user's edits");
    writeFileSync(path.join(dataDir, SECOND_SAMPLE_FILE), "the user's edits");
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const debug = spyOn(logger, "debug").mockImplementation(() => {});
    try {
      await seed();
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(warn).not.toHaveBeenCalled();
      expect(debug.mock.calls.map(([message, context]) => `${message}: ${context?.seedId}`).sort()).toEqual([
        `Embedded sample already present: ${PLANTED_SAMPLE_SEED_ID}`,
        `Embedded sample already present: ${SECOND_SAMPLE_SEED_ID}`,
      ]);
      expect(readFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "utf8")).toBe("the user's edits");
      expect(readFileSync(path.join(dataDir, SECOND_SAMPLE_FILE), "utf8")).toBe("the user's edits");
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  test("an admission refusal is failed at once, logged once, and copies nothing", async () => {
    process.env[PLANTED_SAMPLE_PATH] = process.env.STORAGE_SQLITE_PATH;
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const seeding = seed();
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({
        phase: "failed",
        reason: "target-reserved",
        sentence: unavailableSentence("target-reserved", undefined, "package"),
      });
      await seeding;
      expect(warn.mock.calls.map(([message, context]) => [message, context?.seedId, context?.reason])).toEqual([
        ["Embedded sample unavailable", PLANTED_SAMPLE_SEED_ID, "target-reserved"],
      ]);
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toBeUndefined();
      expect(readdirSync(path.dirname(process.env.STORAGE_SQLITE_PATH ?? ""))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  test.skipIf(process.platform === "win32")(
    "a target whose path cannot be checked is failed at once with its code, logged once, and the other sample is still copied (POSIX: Windows reads a path through a regular file as absent, so its copy fails instead)",
    async () => {
      const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
      const blocker = path.join(temporaryDirectory(), "a-regular-file");
      writeFileSync(blocker, "");
      process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      const info = spyOn(logger, "info").mockImplementation(() => {});
      try {
        const seeding = seed();
        expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({
          phase: "failed",
          reason: "target-unreadable",
          sentence: unavailableSentence("target-unreadable", "ENOTDIR"),
        });
        expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "seeding" });
        await seeding;
        expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
        expect(readdirSync(dataDir)).toEqual([SECOND_SAMPLE_FILE]);
        expect(warn.mock.calls.map(([message, context]) => [message, context?.seedId, context?.reason])).toEqual([
          ["Embedded sample unavailable", PLANTED_SAMPLE_SEED_ID, "target-unreadable"],
        ]);
        expect(String(warn.mock.calls[0]?.[1]?.error)).toContain("ENOTDIR");
      } finally {
        warn.mockRestore();
        info.mockRestore();
      }
    },
  );

  test("keeps the admissions it computed for the process, replacing an earlier call's, until a reset", async () => {
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    writeFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "");
    writeFileSync(path.join(dataDir, SECOND_SAMPLE_FILE), "");
    expect(seededSampleAdmissions()).toEqual([]);
    await seed();
    expect(seededSampleAdmissions()).toEqual(admissions());
    // Read from the environment as it was: a later change is not seen until the next call.
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    expect(seededSampleAdmissions().map(({ type }) => type)).toEqual([PLANTED_SAMPLE_ENGINE, SECOND_SAMPLE_ENGINE]);
    await seed();
    expect(seededSampleAdmissions().map(({ type }) => type)).toEqual([SECOND_SAMPLE_ENGINE]);
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    resetSampleSeedStates();
    expect(seededSampleAdmissions()).toEqual([]);
  });

  test("seeds nothing when no sample is enabled", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    await seed();
    for (const seedId of [PLANTED_SAMPLE_SEED_ID, SECOND_SAMPLE_SEED_ID])
      expect(getSampleSeedState(seedId)).toBeUndefined();
  });
});
