/**
 * The out-of-tree fixture's package placed in process (tests/fixtures/out-of-tree-provider), for the tests that admit
 * its code through Studio's boot admission: tests/unit/lib/agent/fixture-language-served.test.ts and the fixture's
 * tree test in tests/unit/scripts/out-of-tree-acceptance.test.ts.
 *
 * The fixture's source is bundled with esbuild's API and the options of its own build (build.mjs: bundle, esm, platform
 * node, target node24), against the workspace's SDK, and placed as the pack step places it: its package.json and
 * manifest copied beside the bundle at the manifest's `runtime.entry`, in the caller's scratch providers directory,
 * with a lock written by Studio's serializer. Nothing imports a file of the fixture: the bundle is a scratch file.
 * Paths are built with `path.join`, so the placement is the same on Linux, macOS and Windows, where esbuild's API runs
 * alike.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import type { Fixture } from "../../scripts/out-of-tree-acceptance";
import { artifactDirectoryOf, type FixturePackage, lockEntryOf, writeLock } from "./provider-artifacts";

/** The fixture's directory, which the bundle is built from and its package.json and manifest are copied from. */
const FIXTURE_DIRECTORY = path.resolve(import.meta.dir, "..", "fixtures", "out-of-tree-provider");

/** The fixture's package as placed: its identity, its artifact's digest in the lock and its bundle's path. */
export interface PlacedOutOfTreeFixture {
  readonly pkg: FixturePackage;
  readonly digest: string;
  readonly bundle: string;
}

/**
 * Places the fixture `fixture` describes (read by `readFixture`) in `providers`: the artifact with its bundle, and the
 * lock naming it alone.
 */
export async function placeOutOfTreeFixture(providers: string, fixture: Fixture): Promise<PlacedOutOfTreeFixture> {
  const engines = fixture.engines.map((engine) => engine.id);
  const pkg: FixturePackage = { name: fixture.name, version: fixture.version, engines, entry: fixture.entry };
  const artifact = artifactDirectoryOf(providers, pkg);
  mkdirSync(artifact, { recursive: true });
  for (const file of ["package.json", MANIFEST_FILE_NAME]) {
    copyFileSync(path.join(FIXTURE_DIRECTORY, file), path.join(artifact, file));
  }
  const bundle = path.join(artifact, ...fixture.entry.split("/"));
  await build({
    entryPoints: [path.join(FIXTURE_DIRECTORY, fixture.acceptance.entrySource)],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outfile: bundle,
    logLevel: "silent",
  });
  const lock = lockEntryOf(providers, pkg);
  writeLock(providers, [lock]);
  return { pkg, digest: lock.digest, bundle };
}
