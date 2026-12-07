/**
 * The native files of the repository's provider packages, end to end on the running platform: every package whose
 * manifest declares `runtime.native` is built and packed by the pack step (`packProviders`, scripts/providers-pack.ts),
 * the bundled step's keep and require rules (`keepNativeFiles` and `requireNativeFiles`, scripts/bundled-providers.ts)
 * hold the host's target, and the load probe (scripts/lib/probe-native-addons.mjs) loads each kept addon. So a channel
 * that states its platform's target ships an addon that loads there, and the unit tests' planted packages are held to
 * the real ones.
 *
 * The packages are selected by the manifest fact alone, so a new package with a native addon is covered without an edit
 * here. The host's target is the probe's own reading of the running platform (on Linux, glibc where the process report
 * names a glibc runtime, else musl), so on each of the three CI platforms this test loads that platform's addons: it
 * needs the native packages of the running platform installed, which a `bun install --frozen-lockfile` gives. The probe
 * runs as `node` on PATH, as every channel runs it, with each load in a child of its own; its standard output is split on
 * CRLF or LF, since Windows ends a child's lines with CRLF. No addon is loaded in this process.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { keepNativeFiles, nativeTargetName, requireNativeFiles } from "../../scripts/bundled-providers";
import { hostTarget } from "../../scripts/lib/probe-native-addons.mjs";
import { packProviders } from "../../scripts/providers-pack";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";

const REPOSITORY_ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", ".."));
const PROBE = path.join(REPOSITORY_ROOT, "scripts", "lib", "probe-native-addons.mjs");

const scratch = scratchDirectory("libredb-packaging-native-addons-test-");

afterAll(() => removeScratch(scratch));

/** A declared native target as a manifest states it. */
interface DeclaredTarget {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: string;
  readonly file: string;
  readonly libraries?: readonly string[];
}

/** The native targets the manifest of the package at `directory` declares, in its order; empty where it declares none. */
function declaredTargets(directory: string): readonly DeclaredTarget[] {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, MANIFEST_FILE_NAME), "utf8")) as {
    readonly runtime?: { readonly native?: readonly { readonly targets: readonly DeclaredTarget[] }[] };
  };
  return (manifest.runtime?.native ?? []).flatMap((entry) => entry.targets);
}

/** Every provider package of the repository whose manifest declares `runtime.native`, as an absolute directory. */
const NATIVE_PACKAGES = providerPackageDirectories(REPOSITORY_ROOT)
  .map((directory) => path.join(REPOSITORY_ROOT, ...directory.split("/")))
  .filter((directory) => declaredTargets(directory).length > 0);

describe("the native files of the repository's provider packages", () => {
  test(
    "every package of the repository that declares runtime.native builds, keeps the host's target with nothing missing, and each kept addon loads",
    () => {
      expect(NATIVE_PACKAGES.length).toBeGreaterThan(0);
      const host = hostTarget();
      const out = path.join(scratch, "providers");
      const temporary = path.join(scratch, "temporary");
      fs.mkdirSync(out);
      fs.mkdirSync(temporary);

      const pack = packProviders({
        repositoryRoot: REPOSITORY_ROOT,
        out,
        packageDirectories: NATIVE_PACKAGES,
        temporaryRoot: temporary,
        environment: process.env,
      });
      expect(pack.refusals).toEqual([]);
      expect(pack.packed).toHaveLength(NATIVE_PACKAGES.length);

      const expected: string[] = [];
      for (const pkg of pack.packed) {
        const label = `${pkg.name} ${pkg.version}`;
        expect(keepNativeFiles(pkg.directory, label, { targets: [host] })).toBeUndefined();
        const required = requireNativeFiles(pkg.directory, label, { targets: [host] });
        expect(required.refusals).toEqual([]);
        const declared: string[] = [];
        for (const target of declaredTargets(pkg.directory)) {
          if (nativeTargetName(target) !== host) continue;
          declared.push(target.file);
          expected.push(`loaded ${label} ${target.file}`);
          for (const library of target.libraries ?? []) {
            declared.push(library);
            expected.push(`present ${label} ${library}`);
          }
        }
        expect(required.kept.map(({ file }) => file).sort()).toEqual(declared.sort());
      }
      // At least one package declares the platform of every CI runner, so the probe has an addon to load.
      expect(expected.some((line) => line.startsWith("loaded "))).toBe(true);

      const run = spawnSync("node", [PROBE, out, "--native-target", host], { encoding: "utf8", timeout: 300_000 });
      if (run.error !== undefined) throw run.error;
      const lines = (text: string): string[] => text.split(/\r?\n/).filter((line) => line !== "");
      expect(lines(run.stderr)).toEqual([]);
      expect(run.status).toBe(0);
      expect(lines(run.stdout).sort()).toEqual(expected.sort());
    },
    { timeout: 600_000 },
  );
});
