// Writes the extension's bundled providers directory, dist/providers, with Studio's own bundled step
// (scripts/bundled-providers.ts at the repository root; docs/DISTRIBUTION.md, "Bundled providers directory"): the
// packages distribution/bundled/package.json lists, each placed as <name>/<version>/, beside the lock the lock
// command writes, as a server payload ships them but with no native addon: the step runs with --no-native-files, since
// the VSIX is one platform-neutral package that carries none (scripts/check-vsix.mjs), so an engine whose package needs
// one stays held back (src/backend/channel.ts). The host names this directory in LIBREDB_BUNDLED_PROVIDERS_DIR for the
// backend it forks (src/host/fork-options.ts).
//
// The step runs under Bun, since it installs the bundled list with Bun's frozen install, from the repository's root,
// with no shell.
// It refuses an output directory inside the repository's real path, so it writes into a fresh temporary directory,
// which is copied into dist/providers once the step succeeded and then removed. dist/providers is removed before the
// step runs, so a failed step leaves none, and a build never ships a previous build's packages.

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The step as the build's error names it. */
export const BUNDLED_STEP = "The bundled providers step (bun scripts/bundled-providers.ts)";

/**
 * Writes `<extensionRoot>/dist/providers` from the bundled step, spawned with `run` (spawnSync's signature; the unit leg
 * injects its own).
 *
 * @param {string} extensionRoot
 * @param {(command: string, args: string[], options: { cwd: string, stdio: "inherit" }) => { error?: Error, status: number | null, signal: string | null }} [run]
 * @throws {Error} Naming the step, when it could not start or exited with anything but 0; no dist/providers is left.
 */
export function writeBundledProviders(extensionRoot, run = spawnSync) {
  const repository = join(extensionRoot, "..");
  const providers = join(extensionRoot, "dist", "providers");
  rmSync(providers, { recursive: true, force: true });
  const out = mkdtempSync(join(tmpdir(), "libredb-vscode-bundled-providers-"));
  try {
    const result = run(
      "bun",
      [join(repository, "scripts", "bundled-providers.ts"), "--out", out, "--no-native-files"],
      {
        cwd: repository,
        stdio: "inherit",
      },
    );
    if (result.error) {
      throw new Error(
        `${BUNDLED_STEP} could not start (${result.error.message}), so the build wrote no dist/providers; the extension's build needs Bun on PATH.`,
      );
    }
    if (result.status !== 0) {
      throw new Error(
        `${BUNDLED_STEP} exited with ${result.status ?? result.signal}, so the build wrote no dist/providers.`,
      );
    }
    cpSync(out, providers, { recursive: true });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
