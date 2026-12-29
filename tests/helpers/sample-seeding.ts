/**
 * Seeds the built-in samples the way register() does, for a test that lists them: the listings offer only what
 * `startSampleSeeding` admitted at boot (src/lib/seed/samples.ts), so a test sets the environment first and seeds
 * after, as a server reads its environment once. A test that needs a bundled package's declared sample hands it as the
 * boot hook does, with the order to list it in (tests/helpers/planted-declared-sample.ts); with none, nothing is
 * seeded.
 *
 * Every sample the environment enables must have its path override set, so a seeding test never copies into the
 * repository's ./data: an enabled sample without one is an error naming its variable, before anything is copied. A
 * sample whose file the test put there is left as it is ("already present"); one without a file gets its asset from
 * its artifact.
 */
import { samplePathVariable, sampleSwitchVariable } from "@/lib/seed/sample-names";
import { type PackageSamples, sampleEnabled, startSampleSeeding } from "@/lib/seed/samples";

export async function seedSamples(packages?: PackageSamples, order?: readonly string[]): Promise<void> {
  const candidates = (packages?.declared ?? []).map(({ engine, roles }) => ({
    type: engine,
    roles,
    pathVariable: samplePathVariable(engine),
    switchVariable: sampleSwitchVariable(engine),
  }));
  for (const { type, roles, pathVariable, switchVariable } of candidates) {
    if (sampleEnabled(type, { roles, switchVariable }) && !process.env[pathVariable]) {
      throw new Error(`seedSamples: ${pathVariable} is not set, so seeding would copy into ./data`);
    }
  }
  await startSampleSeeding(packages, order);
}
