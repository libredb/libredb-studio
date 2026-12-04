/**
 * The server catalog boot composes when repository provider packages are admitted: each package's committed manifest
 * (packages/<directory>/libredb-provider.json), admitted by the SDK's validator, with the grants it states as its
 * package rows, as the bundled packages' rows are composed. No package code is imported: a case that reads only the
 * catalog (a seed schema, a discovered connection's validation) needs the manifest and nothing else.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { withManifestGrants } from "@/lib/provider-host/manifest-grants";
import { admittedFor, VALIDATOR } from "./package-catalog";

const PACKAGES_ROOT = path.resolve(import.meta.dir, "..", "..", "packages");

/** The catalog serving the repository packages under packages/<directory> for each directory named, in order. */
export function servingCommittedPackages(...directories: readonly string[]): ServerCatalog {
  let register = STUDIO_GRANT_REGISTER;
  const admitted: AdmittedForCatalog[] = [];
  for (const directory of directories) {
    const name = `@libredb/${directory}`;
    const verdict = VALIDATOR.validate(
      JSON.parse(readFileSync(path.join(PACKAGES_ROOT, directory, "libredb-provider.json"), "utf8")),
    );
    if (!verdict.admitted) throw new Error(`the ${name} provider package's manifest is refused`);
    const entry = admittedFor(name, verdict.manifest);
    register = withManifestGrants(register, entry, verdict.manifest);
    admitted.push(entry);
  }
  return composeServerCatalog(admitted, [], register);
}
