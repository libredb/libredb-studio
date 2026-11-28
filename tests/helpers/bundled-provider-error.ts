/**
 * The SDK's `providerError` from a copy of the SDK bundled as a provider package bundles it (docs/providers/CONTRACT.md,
 * clauses C-114 and E-9), for the tests that prove core reads a package's raised kind whichever copy of the SDK branded
 * it: tests/api/db/query-package-engine.test.ts and tests/api/db/test-connection-package-engine.test.ts.
 *
 * The errors entry is bundled with esbuild's API and the options the out-of-tree fixture's own build uses (build.mjs:
 * bundle, esm, platform node, target node24; tests/helpers/out-of-tree-fixture.ts), resolved from the repository root,
 * into a file of a scratch directory (`scratchDirectory`), which is then imported by its file URL. The copy is checked
 * to be one: its function is not the workspace's, so a test that passes reads a record another module copy froze.
 * Paths are built with `path.join` and imported through `pathToFileURL`, so the same step is reached on Linux, macOS
 * and Windows.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { providerError as workspaceProviderError } from "@libredb/provider-sdk/errors";
import { scratchDirectory } from "./provider-artifacts";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/**
 * `providerError` of a bundled copy of `@libredb/provider-sdk/errors`, written under a new scratch directory, which
 * the caller removes with `removeScratch` when given `directory`.
 *
 * @throws {Error} When the bundled function is the workspace's, which would make the copy no copy.
 */
export async function bundledProviderError(): Promise<{
  readonly providerError: typeof workspaceProviderError;
  readonly directory: string;
}> {
  const directory = scratchDirectory("studio-bundled-sdk-");
  const outfile = path.join(directory, "provider-error.mjs");
  await build({
    stdin: {
      contents: 'export { providerError } from "@libredb/provider-sdk/errors";',
      resolveDir: REPOSITORY_ROOT,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outfile,
    logLevel: "silent",
  });
  const bundled = (await import(pathToFileURL(outfile).href)) as { providerError: typeof workspaceProviderError };
  if (bundled.providerError === workspaceProviderError) {
    throw new Error("the bundled providerError is the workspace's own, so the bundle is no copy of the SDK");
  }
  return { providerError: bundled.providerError, directory };
}
