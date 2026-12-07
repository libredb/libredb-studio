import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { WriteProof } from "@/lib/db/types";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";

/**
 * Every gate and proof a provider's `writeReach` names is a real export, so renaming or deleting the symbol breaks
 * this test instead of leaving a declaration that names nothing.
 *
 * It proves the symbol exists and is a function or a frozen table, not that the symbol keeps the claim: each engine's
 * own tests hold that (the read-only end-to-end test of a guarded engine, and the route table, encoder, valve or
 * statement policy tests of an engine with no write path).
 */
const ROOT = join(import.meta.dir, "..", "..", "..");

/**
 * Every write path proof a repository provider package's manifest states, by package and engine: the module is a path
 * relative to the package's own root, where the package's code lives, so no core test of the legacy layout reads it.
 */
function packageProofs(): Array<{ readonly label: string; readonly directory: string; readonly proof: WriteProof }> {
  const named: Array<{ label: string; directory: string; proof: WriteProof }> = [];
  for (const directory of providerPackageDirectories(ROOT) as string[]) {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, directory, "libredb-provider.json"), "utf8"),
    ) as ProviderManifest;
    for (const engine of manifest.engines) {
      for (const [path, reach] of Object.entries(engine.safeguards.writePaths)) {
        if (!("proof" in reach) || reach.proof === undefined) continue;
        named.push({ label: `${directory} ${engine.id} ${path}`, directory, proof: reach.proof });
      }
    }
  }
  return named;
}

const PACKAGE_PROOFS = packageProofs();

describe("a package engine's write path proof names a module of its package", () => {
  test("the census found a proof in every package that states one", () => {
    expect(PACKAGE_PROOFS.length).toBeGreaterThan(0);
  });

  test.each(PACKAGE_PROOFS.map((entry) => [entry.label, entry] as const))(
    "%s: resolves under the package's root to an exported function or frozen table",
    async (_label, { directory, proof }) => {
      const packageRoot = join(ROOT, directory);
      const located = resolve(packageRoot, proof.module);
      expect({ module: proof.module, underPackage: !relative(packageRoot, located).startsWith("..") }).toEqual({
        module: proof.module,
        underPackage: true,
      });
      expect({ module: proof.module, exists: existsSync(located) }).toEqual({ module: proof.module, exists: true });
      const loaded = (await import(located)) as Record<string, unknown>;
      const exported = loaded[proof.symbol];
      const kept = typeof exported === "function" || (typeof exported === "object" && Object.isFrozen(exported));
      expect({ symbol: proof.symbol, kept }).toEqual({ symbol: proof.symbol, kept: true });
    },
  );
});
