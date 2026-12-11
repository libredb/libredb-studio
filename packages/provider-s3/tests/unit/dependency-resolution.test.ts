/**
 * The S3 object preview's Parquet reader must load the exact versions it was measured against:
 * the page pre-scan, the guarded compressors and the prefetch buffer depend on how hyparquet 1.34.3 plans column
 * chunk reads and parses page headers, so a bump is a provider change. Both packages run no install script, and the
 * package's split build writes them into chunks of their own because src/preview-parquet.ts loads them through a
 * dynamic import (build-steps.mjs holds the chunks and their versions).
 *
 * Each installed manifest is found from this package's own resolution: hyparquet's by its `./src/*.js` export, the
 * one the preview imports (its `exports` publish no package.json), hyparquet-compressors' by name, and the two codecs
 * from hyparquet-compressors' directory.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const PACKAGE_MANIFEST = path.resolve(import.meta.dir, "../../package.json");

interface Manifest {
  readonly version: string;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
}

const read = (file: string): Manifest => JSON.parse(readFileSync(file, "utf8")) as Manifest;
const resolveFrom = (from: string, specifier: string): string => createRequire(from).resolve(specifier);
const manifest = read(PACKAGE_MANIFEST);
const hyparquetManifest = path.resolve(
  path.dirname(resolveFrom(PACKAGE_MANIFEST, "hyparquet/src/index.js")),
  "../package.json",
);
const compressorsManifest = resolveFrom(PACKAGE_MANIFEST, "hyparquet-compressors/package.json");

describe("the Parquet preview's dependencies", () => {
  test("hyparquet and hyparquet-compressors are pinned exactly", () => {
    expect(manifest.dependencies?.hyparquet).toBe("1.34.3");
    expect(manifest.dependencies?.["hyparquet-compressors"]).toBe("1.1.4");
  });

  test("the installed manifests carry the pinned versions, and the two codecs are the ones hyparquet-compressors pins", () => {
    expect(read(hyparquetManifest).version).toBe("1.34.3");
    expect(read(compressorsManifest).version).toBe("1.1.4");
    expect(read(resolveFrom(compressorsManifest, "fzstd/package.json")).version).toBe("0.1.1");
    expect(read(resolveFrom(compressorsManifest, "hysnappy/package.json")).version).toBe("1.1.1");
  });

  test("none of the four packages declares an install script, so no trustedDependencies entry is needed", () => {
    const manifests = [
      read(hyparquetManifest),
      read(compressorsManifest),
      read(resolveFrom(compressorsManifest, "fzstd/package.json")),
      read(resolveFrom(compressorsManifest, "hysnappy/package.json")),
    ];
    for (const each of manifests) {
      expect(each.scripts?.preinstall).toBeUndefined();
      expect(each.scripts?.install).toBeUndefined();
      expect(each.scripts?.postinstall).toBeUndefined();
    }
  });
});
