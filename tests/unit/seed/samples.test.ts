/**
 * The built-in sample service (src/lib/seed/samples.ts): the SAMPLES table, the one enablement rule every row follows,
 * the targets and their admission, the asset directory, the per-sample seed state, and startSampleSeeding, which
 * copies every enabled, admitted sample and logs each outcome once.
 *
 * A case about two samples lists a planted bundled package's declared sample first and the table's LibreDB row second
 * (tests/helpers/planted-declared-sample.ts), as the boot hook hands a declared sample; the planted sample's asset is
 * read from its own artifact directory, so a case about the seed assets directory reads the row alone.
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
  resetSampleSeedStates,
  sampleAdmissions,
  sampleAssetPath,
  sampleConnection,
  sampleConsidered,
  sampleEnabled,
  SAMPLES,
  sampleTarget,
  seedAssetsDirectory,
  seededSampleAdmissions,
  setSampleSeedState,
  startSampleSeeding,
  unavailableSentence,
  type SampleSpec,
} from "@/lib/seed/samples";
import type { DatabaseType } from "@/lib/types";
import { legacyRegisterTable } from "../../helpers/legacy-register";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_ENGINE,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  PLANTED_SAMPLE_SWITCH,
  plantDeclaredSample,
  type PlantedDeclaredSample,
} from "../../helpers/planted-declared-sample";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

const deniedFileAccessRefusal = legacyRegisterTable("deniedFileAccessRefusal");

const ROOT = path.resolve(import.meta.dir, "../../..");

const ENV_KEYS = [
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "LIBREDB_ENABLED_PROVIDERS",
  PLANTED_SAMPLE_SWITCH,
  PLANTED_SAMPLE_PATH,
  "LIBREDB_EMBEDDED_SAMPLE",
  "LIBREDB_EMBEDDED_SAMPLE_PATH",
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

/** The planted sample of the case, written into an artifact directory of its own before each case. */
let planted: PlantedDeclaredSample;

/** What the rules read of the planted sample's spec. */
function plantedSpec(): Pick<SampleSpec, "roles" | "switchVariable" | "pathVariable" | "fileName"> {
  return {
    roles: planted.declared.roles,
    switchVariable: PLANTED_SAMPLE_SWITCH,
    pathVariable: PLANTED_SAMPLE_PATH,
    fileName: PLANTED_SAMPLE_FILE,
  };
}

/** The admissions of the planted sample and the table's row, the planted one first. */
function admissions() {
  return sampleAdmissions(planted.packages, PLANTED_FIRST_ORDER);
}

/** Seeds the planted sample and the table's row, the planted one first. */
function seed(): Promise<void> {
  return startSampleSeeding(planted.packages, PLANTED_FIRST_ORDER);
}

function row(type: DatabaseType): SampleSpec {
  const spec = SAMPLES.get(type);
  if (spec === undefined) throw new Error(`no sample row for ${type}`);
  return spec;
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

describe("the SAMPLES table", () => {
  test("keeps today's seed ids, names, file names, roles and order", () => {
    expect(
      [...SAMPLES].map(([type, spec]) => ({
        type,
        seedId: spec.seedId,
        name: spec.name,
        fileName: spec.fileName,
        roles: spec.roles,
        switchVariable: spec.switchVariable,
        pathVariable: spec.pathVariable,
      })),
    ).toEqual([
      {
        type: "libredb",
        seedId: "libredb-embedded-sample",
        name: "Sample (LibreDB)",
        fileName: "sample.libredb",
        roles: ["*"],
        switchVariable: "LIBREDB_EMBEDDED_SAMPLE",
        pathVariable: "LIBREDB_EMBEDDED_SAMPLE_PATH",
      },
    ]);
  });

  test("offers a sample only to administrators exactly when its engine refuses a handle under a denied file-access posture", () => {
    for (const [type, spec] of SAMPLES) {
      expect({ type, roles: spec.roles }).toEqual({
        type,
        roles: deniedFileAccessRefusal[type] === null ? ["*"] : ["admin"],
      });
    }
  });

  test("every asset is a relative path with forward slashes under the asset directory", () => {
    for (const spec of SAMPLES.values()) {
      expect(spec.asset.startsWith("/")).toBe(false);
      expect(spec.asset.includes("\\")).toBe(false);
      expect(spec.asset.split("/").includes("..")).toBe(false);
      expect(sampleAssetPath(spec)).toBe(path.join(ROOT, "seed-assets", ...spec.asset.split("/")));
    }
  });
});

describe("enablement", () => {
  test("default on, only the exact value false turns a row off", () => {
    for (const [type, spec] of SAMPLES) {
      expect(sampleEnabled(type, spec)).toBe(true);
      process.env[spec.switchVariable] = "false";
      expect(sampleEnabled(type, spec)).toBe(false);
      process.env[spec.switchVariable] = "FALSE";
      expect(sampleEnabled(type, spec)).toBe(true);
      process.env[spec.switchVariable] = "TRUE";
      expect(sampleEnabled(type, spec)).toBe(true);
    }
  });

  test("under governance every row is off, whatever its switch says", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    for (const [type, spec] of SAMPLES) {
      expect(sampleEnabled(type, spec)).toBe(false);
      process.env[spec.switchVariable] = "true";
      expect(sampleEnabled(type, spec)).toBe(false);
    }
  });

  test("with the access review on, a sample offered beyond admin is on only for the exact value true", () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    expect(sampleEnabled(PLANTED_SAMPLE_ENGINE, plantedSpec())).toBe(true);
    expect(sampleEnabled("libredb", row("libredb"))).toBe(false);
    process.env.LIBREDB_EMBEDDED_SAMPLE = "TRUE";
    expect(sampleEnabled("libredb", row("libredb"))).toBe(false);
    process.env.LIBREDB_EMBEDDED_SAMPLE = "true";
    expect(sampleEnabled("libredb", row("libredb"))).toBe(true);
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    expect(sampleEnabled(PLANTED_SAMPLE_ENGINE, plantedSpec())).toBe(false);
  });

  test("a row is off when LIBREDB_ENABLED_PROVIDERS leaves its engine out or is refused as a whole", () => {
    const enabled = () => [...SAMPLES].filter(([type, spec]) => sampleEnabled(type, spec)).map(([type]) => type);
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres";
    expect(enabled()).toEqual([]);
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
    expect(enabled()).toEqual(["libredb"]);
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres, libredb ,";
    expect(enabled()).toEqual(["libredb"]);
    process.env.LIBREDB_ENABLED_PROVIDERS = "  ";
    expect(enabled()).toEqual(["libredb"]);
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb,postgresql";
    expect(enabled()).toEqual([]);
    process.env.LIBREDB_ENABLED_PROVIDERS = " , ,";
    expect(enabled()).toEqual([]);
  });

  test("in a test run a sample is considered only when its path override is set", () => {
    env.NODE_ENV = "test";
    expect(sampleConsidered(plantedSpec())).toBe(false);
    process.env[PLANTED_SAMPLE_PATH] = "/somewhere/sample.db";
    expect(sampleConsidered(plantedSpec())).toBe(true);
    env.NODE_ENV = "production";
    expect(sampleConsidered(row("libredb"))).toBe(true);
  });
});

describe("targets and their admission", () => {
  test("a target is the path override when set, else the file name in the data directory", () => {
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    expect(sampleTarget(plantedSpec())).toBe(path.join(dataDir, PLANTED_SAMPLE_FILE));
    expect(sampleTarget(row("libredb"))).toBe(path.join(dataDir, "sample.libredb"));
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = "/custom/x.libredb";
    expect(sampleTarget(row("libredb"))).toBe("/custom/x.libredb");
  });

  test("the default targets and their sidecar families are pairwise disjoint and none is a reserved storage path", () => {
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: "libredb", refusal: null },
    ]);
  });

  test("a target that names the storage database is refused as target-reserved", () => {
    process.env[PLANTED_SAMPLE_PATH] = process.env.STORAGE_SQLITE_PATH;
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: "target-reserved" },
      { type: "libredb", refusal: null },
    ]);
    // A sidecar of the storage database is the storage database's too: the sample's -wal names it.
    process.env[PLANTED_SAMPLE_PATH] = "";
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(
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
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = shared;
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: "libredb", refusal: "target-conflict" },
    ]);
    // A target that is another's sidecar conflicts as well.
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = `${shared}-wal`;
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
  });

  test.each(["", "-wal", "-shm", "-journal", ".lock"])(
    "a sample on another's file or on its %p sidecar is refused as target-conflict, in either direction",
    (suffix) => {
      const base = path.join(temporaryDirectory(), "one.db");
      process.env[PLANTED_SAMPLE_PATH] = base;
      process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = `${base}${suffix}`;
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
      process.env[PLANTED_SAMPLE_PATH] = `${base}${suffix}`;
      process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = base;
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    },
  );

  test("two paths to one file through a symlinked directory are one target, so the second is target-conflict", () => {
    const data = temporaryDirectory();
    const alias = path.join(temporaryDirectory(), "alias");
    symlinkSync(data, alias, process.platform === "win32" ? "junction" : "dir");
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "shared.db");
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(alias, "shared.db");
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: "libredb", refusal: "target-conflict" },
    ]);
  });

  test("two targets equal ignoring letter case are one target on every OS, so the second is target-conflict", () => {
    // On macOS and Windows the two spellings name one file; the comparison is the same on every OS, so this runs on Linux.
    const data = temporaryDirectory();
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "Shared.db");
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(data, "shared.DB");
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([
      { type: PLANTED_SAMPLE_ENGINE, refusal: null },
      { type: "libredb", refusal: "target-conflict" },
    ]);
    // A sidecar spelled in another case, and a directory that does not exist yet spelled in another case.
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(data, "SHARED.db-WAL");
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    process.env[PLANTED_SAMPLE_PATH] = path.join(data, "Sub", "one.db");
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(data, "sub", "one.db");
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
  });

  test("a symlinked directory and another spelling of it in letter case are one target, in either order", () => {
    // On Linux `dir` does not exist and is not followed, so the paths as given are compared too; on macOS and Windows `dir` is `Dir`.
    const root = temporaryDirectory();
    symlinkSync(temporaryDirectory(), path.join(root, "Dir"), process.platform === "win32" ? "junction" : "dir");
    const linked = path.join(root, "Dir", "s.db");
    const spelled = path.join(root, "dir", "s.db");
    process.env[PLANTED_SAMPLE_PATH] = linked;
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = spelled;
    expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    process.env[PLANTED_SAMPLE_PATH] = spelled;
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = linked;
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
      process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(data, second);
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
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(data, "mo\u0308ller.db");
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
      process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(data, second);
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
      process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = `${link}-wal`;
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
      // An engine that opens the link while it is live reaches the link's target.
      process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = path.join(elsewhere, "x.db-wal");
      expect(admissions().map(({ refusal }) => refusal)).toEqual([null, "target-conflict"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a target whose path cannot be checked is refused as target-unreadable with its error, and the other row is admitted (POSIX: Windows reads a path through a regular file as absent)",
    () => {
      const blocker = path.join(temporaryDirectory(), "a-regular-file");
      writeFileSync(blocker, "");
      process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
      const admitted = admissions();
      expect(admitted.map(({ type, refusal }) => ({ type, refusal }))).toEqual([
        { type: PLANTED_SAMPLE_ENGINE, refusal: "target-unreadable" },
        { type: "libredb", refusal: null },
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

  test("only enabled rows are admitted, so a disabled row conflicts with nothing", () => {
    const shared = path.join(temporaryDirectory(), "one.db");
    process.env[PLANTED_SAMPLE_PATH] = shared;
    process.env.LIBREDB_EMBEDDED_SAMPLE_PATH = shared;
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    expect(admissions().map(({ type, refusal }) => ({ type, refusal }))).toEqual([{ type: "libredb", refusal: null }]);
  });
});

describe("the seed assets directory", () => {
  test("reads the seed assets directory from SEED_ASSETS_DIR, and has none when it is unset or blank, whatever the working directory holds", () => {
    // The working directory holds a seed-assets directory, so a fallback to it could not pass unnoticed.
    expect(existsSync(path.join(process.cwd(), "seed-assets"))).toBe(true);
    process.env.SEED_ASSETS_DIR = "/opt/studio/seed-assets";
    expect(seedAssetsDirectory()).toBe(path.resolve("/opt/studio/seed-assets"));
    expect(sampleAssetPath(row("libredb"))).toBe(
      path.join(path.resolve("/opt/studio/seed-assets"), "libredb", "sample.libredb"),
    );
    process.env.SEED_ASSETS_DIR = "  relative/assets ";
    expect(seedAssetsDirectory()).toBe(path.resolve(process.cwd(), "relative/assets"));
    for (const value of [undefined, "", "   "]) {
      if (value === undefined) delete process.env.SEED_ASSETS_DIR;
      else process.env.SEED_ASSETS_DIR = value;
      expect(seedAssetsDirectory()).toBeNull();
      for (const spec of SAMPLES.values()) expect(sampleAssetPath(spec)).toBeNull();
    }
  });

  test("resolves a relative SEED_ASSETS_DIR against the working directory, as every other path setting is, and copies the table's row from it", async () => {
    // The runner starts this file in the checkout root, so the test moves to another directory: a value resolved
    // against the checkout or the module's location would then name a directory that does not exist. That directory
    // is inside the checkout, so the relative value stays relative on Windows, where the temp directory can be on
    // another drive, and keeps its meaning on macOS, where the temp directory is under a link.
    const workingDirectory = path.join(ROOT, "tests");
    const relative = path.relative(workingDirectory, path.join(ROOT, "seed-assets"));
    expect(relative).not.toBe("");
    expect(path.isAbsolute(relative)).toBe(false);
    process.env.SEED_ASSETS_DIR = relative;
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    const info = spyOn(logger, "info").mockImplementation(() => {});
    const before = process.cwd();
    process.chdir(workingDirectory);
    try {
      await startSampleSeeding();
      expect(getSampleSeedState("libredb-embedded-sample")).toEqual({ phase: "done" });
      expect(readdirSync(dataDir)).toEqual(["sample.libredb"]);
    } finally {
      process.chdir(before);
      info.mockRestore();
    }
  });
});

describe("the seed state and the connection record", () => {
  test("a state is kept per seed id, on the process, until reset", () => {
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
    setSampleSeedState("libredb-embedded-sample", {
      phase: "failed",
      reason: "asset-missing",
      sentence: unavailableSentence("asset-missing"),
    });
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "seeding" });
    expect(getSampleSeedState("libredb-embedded-sample")?.phase).toBe("failed");
    resetSampleSeedStates();
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    expect(getSampleSeedState("libredb-embedded-sample")).toBeUndefined();
  });

  test("the connection record is today's: editable, unmanaged, at the admitted target, created at the epoch", () => {
    for (const [type, spec] of SAMPLES) {
      const target = path.join(temporaryDirectory(), spec.fileName);
      expect(sampleConnection(type, spec, target)).toEqual({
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
      expect(getSampleSeedState("libredb-embedded-sample")).toEqual({ phase: "seeding" });
      await seeding;
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(getSampleSeedState("libredb-embedded-sample")).toEqual({ phase: "done" });
      expect(readdirSync(dataDir).sort()).toEqual([PLANTED_SAMPLE_FILE, "sample.libredb"]);
      expect(
        readFileSync(path.join(dataDir, "sample.libredb")).equals(
          readFileSync(path.join(ROOT, "seed-assets", "libredb", "sample.libredb")),
        ),
      ).toBe(true);
      expect(readFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE)).equals(planted.bytes)).toBe(true);
      // The two copies run concurrently, so their lines arrive in either order.
      expect(info.mock.calls.map(([message, context]) => `${message}: ${context?.seedId}`).sort()).toEqual([
        `Embedded sample copied: ${PLANTED_SAMPLE_SEED_ID}`,
        "Embedded sample copied: libredb-embedded-sample",
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test("a sample already present is one debug line and no info line", async () => {
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    writeFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "the user's edits");
    writeFileSync(path.join(dataDir, "sample.libredb"), "the user's edits");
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
        "Embedded sample already present: libredb-embedded-sample",
      ]);
      expect(readFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "utf8")).toBe("the user's edits");
      expect(readFileSync(path.join(dataDir, "sample.libredb"), "utf8")).toBe("the user's edits");
    } finally {
      info.mockRestore();
      debug.mockRestore();
    }
  });

  test("a copy that fails is failed with its reason and sentence, logged once as a warning", async () => {
    process.env.SEED_ASSETS_DIR = temporaryDirectory();
    rmSync(path.join(planted.declared.artifact, "sample", "data.db"));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await seed();
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({
        phase: "failed",
        reason: "asset-missing",
        sentence: unavailableSentence("asset-missing", undefined, "package"),
      });
      expect(getSampleSeedState("libredb-embedded-sample")).toEqual({
        phase: "failed",
        reason: "asset-missing",
        sentence: unavailableSentence("asset-missing"),
      });
      expect(
        warn.mock.calls.map(([message, context]) => `${message}: ${context?.seedId} ${context?.reason}`).sort(),
      ).toEqual([
        `Embedded sample unavailable: ${PLANTED_SAMPLE_SEED_ID} asset-missing`,
        "Embedded sample unavailable: libredb-embedded-sample asset-missing",
      ]);
      const [, rowContext] = warn.mock.calls.find(([, c]) => c?.seedId === "libredb-embedded-sample") ?? [];
      expect(rowContext?.assets).toBe(process.env.SEED_ASSETS_DIR);
      expect(rowContext?.target).toBe(sampleTarget(row("libredb")));
      expect(String(rowContext?.error)).toContain("sample.libredb");
      const [, context] = warn.mock.calls.find(([, c]) => c?.seedId === PLANTED_SAMPLE_SEED_ID) ?? [];
      expect(context?.assets).toBe(planted.declared.artifact);
      expect(context?.target).toBe(sampleTarget(plantedSpec()));
      expect(String(context?.error)).toContain("data.db");
    } finally {
      warn.mockRestore();
    }
  });

  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace only", "   "],
  ])(
    "with SEED_ASSETS_DIR %s, every enabled sample is failed as asset-directory-unset, logged once each, nothing is copied, and seeding resolves",
    async (_label, value) => {
      if (value === undefined) delete process.env.SEED_ASSETS_DIR;
      else process.env.SEED_ASSETS_DIR = value;
      const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      try {
        // The table's row alone: a package's sample is read from its artifact, never from the seed assets directory.
        await startSampleSeeding();
        expect(getSampleSeedState("libredb-embedded-sample")).toEqual({
          phase: "failed",
          reason: "asset-directory-unset",
          sentence: unavailableSentence("asset-directory-unset"),
        });
        const lines = warn.mock.calls.map(([message, context]) => ({
          message,
          seedId: context?.seedId,
          reason: context?.reason,
          assets: context?.assets,
          target: context?.target,
        }));
        expect(lines).toEqual([
          {
            message: "Embedded sample unavailable",
            seedId: "libredb-embedded-sample",
            reason: "asset-directory-unset",
            assets: null,
            target: sampleTarget(row("libredb")),
          },
        ]);
        for (const [, context] of warn.mock.calls) expect(String(context?.error)).toContain("SEED_ASSETS_DIR");
        expect(readdirSync(dataDir)).toEqual([]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  test("a sample whose file is in place stays done with SEED_ASSETS_DIR unset, and nothing warns", async () => {
    delete process.env.SEED_ASSETS_DIR;
    const dataDir = path.dirname(process.env.STORAGE_SQLITE_PATH ?? "");
    writeFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "the user's edits");
    writeFileSync(path.join(dataDir, "sample.libredb"), "the user's edits");
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const debug = spyOn(logger, "debug").mockImplementation(() => {});
    try {
      await seed();
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(getSampleSeedState("libredb-embedded-sample")).toEqual({ phase: "done" });
      expect(warn).not.toHaveBeenCalled();
      expect(debug.mock.calls.map(([message, context]) => `${message}: ${context?.seedId}`).sort()).toEqual([
        `Embedded sample already present: ${PLANTED_SAMPLE_SEED_ID}`,
        "Embedded sample already present: libredb-embedded-sample",
      ]);
      expect(readFileSync(path.join(dataDir, PLANTED_SAMPLE_FILE), "utf8")).toBe("the user's edits");
      expect(readFileSync(path.join(dataDir, "sample.libredb"), "utf8")).toBe("the user's edits");
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  test("an admission refusal is failed at once, logged once, and copies nothing", async () => {
    process.env[PLANTED_SAMPLE_PATH] = process.env.STORAGE_SQLITE_PATH;
    process.env.LIBREDB_EMBEDDED_SAMPLE = "false";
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
      expect(getSampleSeedState("libredb-embedded-sample")).toBeUndefined();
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
        expect(getSampleSeedState("libredb-embedded-sample")).toEqual({ phase: "seeding" });
        await seeding;
        expect(getSampleSeedState("libredb-embedded-sample")).toEqual({ phase: "done" });
        expect(readdirSync(dataDir)).toEqual(["sample.libredb"]);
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
    writeFileSync(path.join(dataDir, "sample.libredb"), "");
    expect(seededSampleAdmissions()).toEqual([]);
    await seed();
    expect(seededSampleAdmissions()).toEqual(admissions());
    // Read from the environment as it was: a later change is not seen until the next call.
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    expect(seededSampleAdmissions().map(({ type }) => type)).toEqual([PLANTED_SAMPLE_ENGINE, "libredb"]);
    await seed();
    expect(seededSampleAdmissions().map(({ type }) => type)).toEqual(["libredb"]);
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
    resetSampleSeedStates();
    expect(seededSampleAdmissions()).toEqual([]);
  });

  test("seeds nothing when no row is enabled", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    await startSampleSeeding();
    for (const spec of SAMPLES.values()) expect(getSampleSeedState(spec.seedId)).toBeUndefined();
  });
});
