// Publishes the VSIX the release workflow's gates tested to Open VSX, from the release workflow's
// publish-open-vsx job (vscode-extension/RELEASING.md, "The release workflow"). Nothing is rebuilt: the job
// downloads the gates' vscode-extension-vsix artifact into dist-vsix/ first, the same file the Marketplace
// upload took, so the two registries never carry different bytes under one version.
//
// --trusted-publishing trades the job's GitHub OIDC token for a short-lived Open VSX token, against the
// workflow registered at https://open-vsx.org/user-settings/trusted-publishers, so no Open VSX token is
// stored. ovsx reads the namespace from the packed manifest's publisher, so no --namespace is passed.
//
// --pre-release on an odd minor, as the Marketplace upload marks it (scripts/package.mjs, isPreRelease), so a
// version is a pre-release in both registries or in neither.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectExecution } from "./direct-execution.mjs";
import { isPreRelease, vsixPath } from "./package.mjs";

/** ovsx's arguments: publish --packagePath dist-vsix/libredb-studio-<version>.vsix --trusted-publishing, plus --pre-release on an odd minor. */
export function ovsxPublishArgs(version) {
  const args = ["publish", "--packagePath", vsixPath(version), "--trusted-publishing"];
  return isPreRelease(version) ? [...args, "--pre-release"] : args;
}

if (isDirectExecution(process.argv[1], import.meta.url)) {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const args = ovsxPublishArgs(version);
  if (!existsSync(join(root, args[2]))) throw new Error(`No tested VSIX at ${args[2]}.`);
  // A plain require.resolve call, which knip reads as the use of ovsx, as scripts/package.mjs does for vsce.
  const require = createRequire(import.meta.url);
  const ovsx = require.resolve("ovsx/bin/ovsx");
  const result = spawnSync(process.execPath, [ovsx, ...args], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
