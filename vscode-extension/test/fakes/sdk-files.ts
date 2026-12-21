// The provider SDK's files the extension's Node tests read as their input, the twin of the repository's
// tests/helpers/sdk-files.ts, which reads import.meta.dir and so serves Bun only: the manifest schema and a fixture,
// each resolved from the installed package `@libredb/provider-sdk` as Node's resolution finds it from `root` (the
// repository's root unless a test plants another), never by a repository path. A root that installs no SDK is refused
// by the resolution's own error.
import { createRequire } from "node:module";
import { join } from "node:path";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");

/** The SDK's package name. */
const SDK = "@libredb/provider-sdk";

/** The absolute file the SDK's export `subpath` resolves to from `root`. */
function resolveExport(root: string, subpath: string): string {
  return createRequire(join(root, "package.json")).resolve(`${SDK}/${subpath}`);
}

/** The SDK's manifest schema, its export `./manifest.schema.json`. */
export function sdkSchemaFile(root: string = REPOSITORY_ROOT): string {
  return resolveExport(root, "manifest.schema.json");
}

/**
 * The SDK's fixture `name`, such as `minimal-manifest.json`, its export `./fixtures/<name>`. A fixture the installed
 * package does not export is refused by the resolution's own error.
 */
export function sdkFixtureFile(name: string, root: string = REPOSITORY_ROOT): string {
  return resolveExport(root, `fixtures/${name}`);
}
