/**
 * A sample a bundled provider package declares, planted for the tests of Studio's sample service
 * (src/lib/seed/samples.ts) that need a second sample beside the one row of its own table (`SAMPLES`): the engine is a
 * fixture id that no bundled catalog serves, its asset is written into an artifact directory the case owns, over bytes
 * generated at run time, and its digest and size are computed here. No package is admitted and no manifest is read:
 * the sample is handed to the service as the boot hook hands what `bundledPackageSamples` reads
 * (src/lib/provider-host/declared-samples.ts), so a case reaches the same listing, admission and copy a bundled
 * package's sample does. A bundled package's sample, admitted from its manifest, is held by
 * tests/unit/seed/package-samples.test.ts and tests/integration/seed/package-sample.test.ts.
 *
 * Its engine is listed in no distribution sample order, so with Studio's own order it follows the table's row; a case
 * that needs it first hands `PLANTED_FIRST_ORDER`.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { samplePathVariable, sampleSeedId, sampleSwitchVariable } from "@/lib/seed/sample-names";
import type { DeclaredSample, PackageSamples } from "@/lib/seed/samples";

/** The planted engine's id. */
export const PLANTED_SAMPLE_ENGINE = "acmeplantedsample";
/** Its seed id and its two variables, by the naming rule (src/lib/seed/sample-names.ts). */
export const PLANTED_SAMPLE_SEED_ID = sampleSeedId(PLANTED_SAMPLE_ENGINE);
export const PLANTED_SAMPLE_SWITCH = sampleSwitchVariable(PLANTED_SAMPLE_ENGINE);
export const PLANTED_SAMPLE_PATH = samplePathVariable(PLANTED_SAMPLE_ENGINE);
/** Its name and the file name of its default target in the data directory. */
export const PLANTED_SAMPLE_NAME = "Sample (Planted)";
export const PLANTED_SAMPLE_FILE = "planted-sample.db";
/** The planted engine first, then the table's LibreDB row. */
export const PLANTED_FIRST_ORDER: readonly string[] = Object.freeze([PLANTED_SAMPLE_ENGINE, "libredb"]);

/** A planted sample: what the service is handed, and the bytes its artifact holds. */
export interface PlantedDeclaredSample {
  readonly packages: PackageSamples;
  readonly declared: DeclaredSample;
  readonly bytes: Buffer;
}

/**
 * Writes the planted sample's asset into `artifact` (created when absent) and answers it, offered to `roles`
 * (administrators only unless given, as Studio's grant offers a sample whose engine refuses a handle under a denied
 * file-access posture). The answer names the artifact by its real path, as admission does (`resolveArtifactDirectory`
 * in src/lib/provider-host/provider-artifact.ts): the copy holds the asset's real path inside it, and a temporary
 * directory is not always spelled by its real path (macOS reaches it through the /var link, and Windows may spell it
 * with a short 8.3 name).
 */
export function plantDeclaredSample(artifact: string, roles: readonly string[] = ["admin"]): PlantedDeclaredSample {
  const bytes = randomBytes(64);
  const asset = "sample/data.db";
  mkdirSync(path.join(artifact, "sample"), { recursive: true });
  writeFileSync(path.join(artifact, ...asset.split("/")), bytes);
  const real = realpathSync.native(artifact);
  const declared: DeclaredSample = Object.freeze({
    engine: PLANTED_SAMPLE_ENGINE,
    name: PLANTED_SAMPLE_NAME,
    fileName: PLANTED_SAMPLE_FILE,
    asset,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
    roles: Object.freeze([...roles]),
    artifact: real,
  });
  return { packages: { declared: [declared], refused: new Map() }, declared, bytes };
}
