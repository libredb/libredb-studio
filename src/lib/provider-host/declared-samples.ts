/**
 * The samples Studio's bundled provider packages declare, read from the installed server catalog for the sample service
 * (src/lib/seed/samples.ts).
 *
 * The boot hook (src/instrumentation.ts) calls `bundledPackageSamples` once admission has installed the catalog and
 * hands its answer to `startSampleSeeding`. It lives here, outside src/lib/seed, because reading the catalog reaches the
 * provider modules the catalog composes, and the sample service imports no engine code
 * (tests/unit/seed/no-engine-imports.test.ts): the catalog reaches the service as data, and this module imports the
 * service's types only.
 *
 * Only a package whose catalog record states `bundled` and has a directory is read: a package of the operator's
 * providers directory is never read, and a package the published library's build composed has no artifact on disk to
 * copy from. Nothing of a refused package's manifest is read; its engines are handed with their refusal codes only.
 */
import { type EngineRecord, servedEngines, unavailableEngines } from "@/lib/db/server-catalog";
import type { DeclaredSample, PackageSamples } from "@/lib/seed/samples";

/** The sample `engine`'s admitted declaration states, where its package is bundled and has a directory. */
function declaredSampleOf(engine: EngineRecord): DeclaredSample | null {
  const pkg = engine.source.package;
  if (pkg === null || !pkg.bundled || pkg.directory === null) return null;
  const sample = pkg.manifest.engines.find(({ id }) => id === engine.id)?.sample;
  if (sample === undefined) return null;
  return Object.freeze({
    engine: engine.id,
    name: sample.name,
    fileName: sample.fileName,
    asset: sample.asset,
    sha256: sample.sha256,
    bytes: sample.bytes,
    roles: Object.freeze(engine.grants.deniedFileAccessRefusal === null ? ["*"] : ["admin"]),
    artifact: pkg.directory,
  });
}

/**
 * The samples the installed catalog's bundled packages declare, in catalog order, and the engines only refused
 * packages name, with their refusal codes (`unavailableEngines`).
 */
export function bundledPackageSamples(): PackageSamples {
  const declared: DeclaredSample[] = [];
  for (const engine of servedEngines().values()) {
    const sample = declaredSampleOf(engine);
    if (sample !== null) declared.push(sample);
  }
  return Object.freeze({ declared: Object.freeze(declared), refused: unavailableEngines() });
}
