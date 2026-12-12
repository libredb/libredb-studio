// The provider SDK's files the extension's Node tests read as their input, the twin of the repository's
// tests/helpers/sdk-files.ts, which reads import.meta.dir and so serves Bun only: the manifest schema and a fixture,
// each resolved from the installed package `@libredb/provider-sdk` as Node's resolution finds it from `root` (the
// repository's root unless a test plants another), never by a repository path. A root that installs no SDK is refused
// by the resolution's own error.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");

/** The SDK's package name. */
const SDK = "@libredb/provider-sdk";

/** The absolute file the SDK's export `subpath` resolves to from `root`. */
function resolveExport(root: string, subpath: string): string {
  return createRequire(join(root, "package.json")).resolve(`${SDK}/${subpath}`);
}

/**
 * The installed SDK's root directory as resolved from `root`: the nearest directory above its resolved schema that holds
 * a package.json, the package scope Node reads the file in, refused unless that package.json names the SDK.
 */
function sdkRoot(root: string): string {
  const schema = resolveExport(root, "manifest.schema.json");
  let directory = dirname(schema);
  while (!existsSync(join(directory, "package.json"))) {
    if (directory === dirname(directory)) throw new Error(`${schema} lies in no package`);
    directory = dirname(directory);
  }
  const { name } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { name?: unknown };
  if (name !== SDK) throw new Error(`${schema} lies in the package ${String(name)}, not ${SDK}`);
  return directory;
}

/** The SDK's manifest schema, its export `./manifest.schema.json`. */
export function sdkSchemaFile(root: string = REPOSITORY_ROOT): string {
  return resolveExport(root, "manifest.schema.json");
}

/**
 * The SDK's fixture `name`, a path under its `tests/fixtures/`, read from that directory beside the installed package's
 * root, since the SDK Studio installs today exports no fixture. When Studio installs the published SDK, which exports
 * its fixtures, this one function changes to resolve the export `./fixtures/<name>`, and nothing else in this module
 * changes.
 */
export function sdkFixtureFile(name: string, root: string = REPOSITORY_ROOT): string {
  return join(sdkRoot(root), "tests", "fixtures", name);
}
