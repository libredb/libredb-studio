/**
 * A sample a bundled provider package declares, end to end: the package is written into a scratch providers directory
 * with its lock, admitted by boot as Studio's bundled directory (`admitProvidersAtBoot`), read from the installed
 * catalog (`bundledPackageSamples`) and seeded (`startSampleSeeding`), then listed as the managed connections route
 * lists it. The copy is read from the admitted artifact only, verified against the manifest's pin, never written over
 * an existing file, and a sample's defect refuses the sample and never its package.
 *
 * Each case has package names and engine ids of its own, because the loader's registry has no reset; this file runs in
 * its own process (tests/run-tests.ts). Every sample's bytes are generated at run time and their digest computed here.
 * A case awaits the promise `startSampleSeeding` returns, never a timer.
 *
 * Platforms: paths are joined from the scratch directory's real path, since macOS resolves its temporary directory
 * through a link. The missing, other-bytes and copied cases reach the same step on Linux, macOS and Windows. The link
 * cases are skipped on Windows, where creating a link needs a privilege a test run does not have.
 */
// oxlint-disable no-await-in-loop -- each package is written after the one before, into one providers directory.
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetStorageLocation } from "@/lib/data-dir";
import { forgetServerCatalog, serverEngine } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { bundledPackageSamples } from "@/lib/provider-host/declared-samples";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { getManagedConnections, getPendingSeeds, getUnavailableSamples } from "@/lib/seed";
import { samplePathVariable, sampleSeedId, sampleSwitchVariable } from "@/lib/seed/sample-names";
import { resetSampleSeedStates, SAMPLES, startSampleSeeding, unavailableSentence } from "@/lib/seed/samples";
import { rawManifest, withSample, type EditableEngine, type PlantedSample } from "../../helpers/package-catalog";
import {
  artifactDirectoryOf,
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../helpers/provider-artifacts";

const scratch = scratchDirectory("libredb-package-sample-");
let counter = 0;

const ENV_KEYS = [
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDERS_DIR",
  "STORAGE_SQLITE_PATH",
  "SEED_ASSETS_DIR",
  ...[...SAMPLES.values()].map((spec) => spec.switchVariable),
];
const saved: Record<string, string | undefined> = {};
const planted: string[] = [];

afterAll(() => {
  removeScratch(scratch);
});

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  delete process.env.LIBREDB_PROVIDERS_DIR;
  delete process.env.SEED_ASSETS_DIR;
  // Every row of the sample table is off: this file is about a package's sample.
  for (const spec of SAMPLES.values()) process.env[spec.switchVariable] = "false";
  counter += 1;
  process.env.STORAGE_SQLITE_PATH = path.join(scratch, `data-${counter}`, "libredb-storage.db");
  forgetServerCatalog();
  forgetProvidersDirectory();
  forgetStorageLocation();
  resetSampleSeedStates();
});

afterEach(() => {
  for (const key of [...ENV_KEYS, ...planted.splice(0)]) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  forgetServerCatalog();
  forgetProvidersDirectory();
  forgetStorageLocation();
  resetSampleSeedStates();
});

/** The entry module exporting a record of `manifest`. */
function entrySource(manifest: unknown): string {
  return [
    "const f = () => {};",
    `const manifest = ${JSON.stringify(manifest)};`,
    'const record = { contract: "0.1", manifest, impl: { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } } };',
    "export default record;",
    "",
  ].join("\n");
}

/** One package a case writes: its asset's text and the sample its manifest declares, as changed by the case. */
interface Planned {
  /** The text written at the declared asset, or null to write none. */
  readonly bytes: string | null;
  /** A change to the declared sample, after its pin is computed from `bytes`. */
  readonly declare?: (sample: PlantedSample) => PlantedSample;
}

/** A package of the case's own name and engine id, its artifact directory, the sample it declares and its target. */
interface Written {
  readonly name: string;
  readonly id: string;
  readonly artifact: string;
  readonly sample: PlantedSample;
  readonly target: string;
}

/** Writes each of `plans` into a new bundled providers directory with a lock pinning every one. */
function writeBundled(plans: readonly Planned[]): Written[] {
  counter += 1;
  const providers = path.join(scratch, `providers-${counter}`);
  fs.mkdirSync(providers, { recursive: true });
  const written = plans.map((plan) => {
    counter += 1;
    const name = `acme-sample-${counter}`;
    const id = `acmesample${counter}`;
    const text = plan.bytes ?? randomUUID();
    const pinned: PlantedSample = {
      name: `Sample ${counter}`,
      fileName: `sample-${counter}.db`,
      asset: "sample/data.db",
      sha256: createHash("sha256").update(text).digest("hex"),
      bytes: Buffer.byteLength(text),
    };
    const sample = plan.declare === undefined ? pinned : plan.declare(pinned);
    const manifest = rawManifest(id);
    withSample(sample)(manifest.engines[0] as EditableEngine);
    const pkg = {
      name,
      version: "1.0.0",
      engines: [id],
      files: {
        [MANIFEST_FILE_NAME]: `${JSON.stringify(manifest, null, 2)}\n`,
        "dist/index.mjs": entrySource(manifest),
        ...(plan.bytes === null ? {} : { "sample/data.db": plan.bytes }),
      },
    };
    const artifact = writeArtifact(providers, pkg);
    const target = path.join(scratch, `targets-${counter}`, sample.fileName);
    const variable = samplePathVariable(id);
    saved[variable] = process.env[variable];
    planted.push(variable, sampleSwitchVariable(id));
    process.env[variable] = target;
    return { name, id, artifact, sample, target, pkg };
  });
  writeLock(
    providers,
    written.map(({ pkg }) => lockEntryOf(providers, pkg)),
  );
  process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = providers;
  for (const { artifact, pkg } of written) expect(artifactDirectoryOf(providers, pkg)).toBe(artifact);
  return written.map(({ name, id, artifact, sample, target }) => ({ name, id, artifact, sample, target }));
}

/** Boots the bundled directory, then seeds the samples its packages declare, every log line kept quiet. */
async function bootAndSeed(between: () => void = () => {}): Promise<{ warned: unknown[][] }> {
  const quiet = (["info", "debug", "error"] as const).map((level) => spyOn(logger, level).mockImplementation(() => {}));
  const warn = spyOn(logger, "warn").mockImplementation(() => {});
  try {
    expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    between();
    await startSampleSeeding(bundledPackageSamples());
    return { warned: warn.mock.calls.map((call) => [...call]) };
  } finally {
    for (const spy of [...quiet, warn]) spy.mockRestore();
  }
}

/** The unavailable listing of `pkg`'s sample for an administrator, as reason and sentence. */
function unavailableOf(pkg: Written): [string, string] | undefined {
  const listed = getUnavailableSamples(["admin"]).find(({ seedId }) => seedId === sampleSeedId(pkg.id));
  return listed === undefined ? undefined : [listed.reason, listed.sentence];
}

/** Whether boot serves `pkg`'s engine. */
function served(pkg: Written): boolean {
  const answer = serverEngine(pkg.id);
  return answer.kind === "served" && answer.engine.source.name === pkg.name;
}

describe("a bundled package's sample, seeded from its admitted artifact", () => {
  test("a package's sample is copied from its admitted artifact, and a copy of other bytes is refused with its reason", async () => {
    const otherBytes = randomUUID();
    const [copied, present, otherDigest, otherSize] = writeBundled([
      { bytes: randomUUID().repeat(3) },
      { bytes: randomUUID().repeat(2) },
      {
        bytes: randomUUID(),
        declare: (sample) => ({ ...sample, sha256: createHash("sha256").update(otherBytes).digest("hex") }),
      },
      { bytes: randomUUID(), declare: (sample) => ({ ...sample, bytes: sample.bytes + 1 }) },
    ]) as [Written, Written, Written, Written];
    // A file already at a target is never written over.
    const existing = `existing ${randomUUID()}`;
    fs.mkdirSync(path.dirname(present.target), { recursive: true });
    fs.writeFileSync(present.target, existing);

    await bootAndSeed();

    expect(fs.readFileSync(copied.target, "utf8")).toBe(
      fs.readFileSync(path.join(copied.artifact, "sample", "data.db"), "utf8"),
    );
    expect(createHash("sha256").update(fs.readFileSync(copied.target)).digest("hex")).toBe(copied.sample.sha256);
    expect(fs.readFileSync(present.target, "utf8")).toBe(existing);
    expect(getPendingSeeds()).toEqual([]);

    // Listed as a connection to the role its grant offers it to: an ungranted denied file-access refusal is admin only.
    const admin = await getManagedConnections(["admin"]);
    expect(admin.filter(({ seedId }) => seedId === sampleSeedId(copied.id))).toEqual([
      {
        id: `seed:${sampleSeedId(copied.id)}`,
        seedId: sampleSeedId(copied.id),
        name: copied.sample.name,
        type: copied.id as never,
        database: copied.target,
        managed: false,
        roles: ["admin"],
        createdAt: new Date(0),
      },
    ]);
    const user = await getManagedConnections(["user"]);
    expect(user.map(({ seedId }) => seedId)).not.toContain(sampleSeedId(copied.id));

    // Other bytes, by digest or by size, publish nothing and are listed with the package's sentence.
    const mismatch = unavailableSentence("digest-mismatch", undefined, "package");
    for (const pkg of [otherDigest, otherSize]) {
      expect(unavailableOf(pkg)).toEqual(["digest-mismatch", mismatch]);
      expect(fs.existsSync(pkg.target)).toBe(false);
      expect(served(pkg)).toBe(true);
    }
  });

  test("a declared asset that is missing, a link, or outside its artifact is not copied, and its package still serves its engine", async () => {
    const posix = process.platform !== "win32";
    const plans: Planned[] = [{ bytes: null }];
    if (posix) plans.push({ bytes: randomUUID() }, { bytes: randomUUID() });
    const [missing, linked, outside] = writeBundled(plans) as [Written, Written | undefined, Written | undefined];

    await bootAndSeed(() => {
      // After the lock was read, as an operator could change the directory: the lock's own walk refuses a link.
      if (linked !== undefined) {
        const asset = path.join(linked.artifact, "sample", "data.db");
        const elsewhere = path.join(scratch, `elsewhere-${linked.id}.db`);
        fs.renameSync(asset, elsewhere);
        fs.symlinkSync(elsewhere, asset);
      }
      if (outside !== undefined) {
        const directory = path.join(outside.artifact, "sample");
        const elsewhere = path.join(scratch, `elsewhere-${outside.id}`);
        fs.renameSync(directory, elsewhere);
        fs.symlinkSync(elsewhere, directory, "dir");
      }
    });

    const absent = unavailableSentence("asset-missing", undefined, "package");
    for (const pkg of [missing, linked, outside]) {
      if (pkg === undefined) continue;
      expect(unavailableOf(pkg)).toEqual(["asset-missing", absent]);
      expect(fs.existsSync(pkg.target)).toBe(false);
      expect(served(pkg)).toBe(true);
    }
  });
});
