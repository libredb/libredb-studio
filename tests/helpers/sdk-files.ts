/**
 * The provider SDK's files a Studio test reads as its input: the manifest schema, the smallest manifest, a fixture, the
 * testing module and the package's own package.json, each resolved from the installed package `@libredb/provider-sdk`
 * as Node's resolution finds it from `root` (the repository's root unless a caller passes another), never by a
 * repository path. A root that installs no SDK is refused by the resolution's own error.
 *
 * The extension's Node tests read the same files through vscode-extension/test/fakes/sdk-files.ts, which resolves the
 * same way.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * The repository's root, read from Bun's `import.meta.dir` only when a caller names no root: a Node bundle of a file
 * that imports this module has no value for it, so such a file passes its root.
 */
function repositoryRoot(): string {
  return path.resolve(import.meta.dir, "..", "..");
}

/** The SDK's package name. */
const SDK = "@libredb/provider-sdk";

/** The absolute file the SDK's export `subpath` resolves to from `root`. */
function resolveExport(root: string, subpath: string): string {
  return createRequire(path.join(root, "package.json")).resolve(`${SDK}/${subpath}`);
}

/**
 * The installed SDK's root directory as resolved from `root`: the nearest directory above its resolved schema that
 * holds a package.json, the package scope Node reads the file in, refused unless that package.json names the SDK.
 */
function sdkRoot(root: string): string {
  const schema = resolveExport(root, "manifest.schema.json");
  let directory = path.dirname(schema);
  while (!existsSync(path.join(directory, "package.json"))) {
    if (directory === path.dirname(directory)) throw new Error(`${schema} lies in no package`);
    directory = path.dirname(directory);
  }
  const { name } = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as { name?: unknown };
  if (name !== SDK) throw new Error(`${schema} lies in the package ${String(name)}, not ${SDK}`);
  return directory;
}

/** The SDK's manifest schema, its export `./manifest.schema.json`. */
export function sdkSchemaFile(root: string = repositoryRoot()): string {
  return resolveExport(root, "manifest.schema.json");
}

/** The SDK's smallest valid manifest, its export `./smallest-manifest.json`. */
export function sdkSmallestManifestFile(root: string = repositoryRoot()): string {
  return resolveExport(root, "smallest-manifest.json");
}

/**
 * The SDK's fixture `name`, such as `tokenizer/command-words.json`, its export `./fixtures/<name>`. A fixture the
 * installed package does not export is refused by the resolution's own error.
 */
export function sdkFixtureFile(name: string, root: string = repositoryRoot()): string {
  return resolveExport(root, `fixtures/${name}`);
}

/**
 * The installed SDK's package.json, read from the package root `sdkRoot` finds, so a reader of the SDK's own pins (its
 * peer dependencies, its exports) reads the package Studio installs and never a repository path. A root whose resolved
 * package names another package is refused, as `sdkRoot` refuses it.
 */
export function sdkPackageManifest(root: string = repositoryRoot()): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(sdkRoot(root), "package.json"), "utf8")) as Record<string, unknown>;
}

/** The SDK's testing module, its export `./testing`, as a file a generated child imports. */
export function sdkTestingModule(root: string = repositoryRoot()): string {
  return resolveExport(root, "testing");
}
