/**
 * The claims a plan shows for each engine the installer's lock left ungranted, every claim of which a boot reads at its
 * restrictive value (docs/PROVIDER_HOST.md, "Installing from the admin screen"). The grants file stays the operator's:
 * the screen never writes a grant, it shows the row an operator would copy into `LIBREDB_PROVIDER_GRANTS_FILE`.
 *
 * Read from the trial's install report (./report.ts) as data: each package's `libredb-provider.json` bytes as its
 * verified tarball holds them, admitted by the SDK's manifest validator, and each engine's grant composed by the SDK
 * (`manifestEngineGrants`, src/lib/provider-host/manifest-grants.ts), the function boot composes a bundled package's
 * grant with, and its register rows (`manifestGrantRows`), so core keeps one reader of an authored grant. No package
 * code is imported or run.
 *
 * For each engine in a package's `ungrantedEngines`: the claims that row would loosen, read as boot reads an operator
 * grant (`loosenedClaimValues`, src/lib/db/server-catalog-compose.ts, beside the `loosenedClaims` boot logs), each with
 * the value the package states, which the row grants, the restrictive value Studio holds it at until the operator adds
 * the row, and the row member that grants it, where the claim has one of its own name; and the register row of that
 * grant (`manifestGrantRows`) keyed by the package's name, version and lock entry digest, the key a grants file row
 * needs, without the grant's review notes, which are package text. A member the manifest states at its restrictive
 * value loosens nothing, so it is not listed. An
 * engine whose manifest states no grant answers no claim and no row. A package the lock granted every engine of, or
 * that no lock was written for, is left out.
 *
 * A manifest the validator refuses is raised: the trial's child admission admitted it with the same validator.
 */
import { compileManifestValidator, type ManifestValidator } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import type { RegisterPackageRow } from "@/lib/grant-register";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { loosenedClaimValues } from "@/lib/db/server-catalog-compose";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import type { InstallReportPackage } from "./report";

/** One claim the row would loosen: what the package states, what Studio holds it at until then, and its row member. */
export interface StatedClaim {
  readonly member: string;
  readonly stated: unknown;
  readonly restrictive: unknown;
  /** The member of the row's `grants` of the claim's own name, or null for a claim the row grants through others. */
  readonly rowMember: string | null;
}

/** An ungranted engine: the claims the row would loosen and the register row to copy, or none. */
export interface EngineClaims {
  readonly engine: string;
  readonly claims: readonly StatedClaim[];
  readonly grantRow: Pick<RegisterPackageRow, "package" | "engine" | "grants"> | null;
}

/** A package with at least one ungranted engine. */
export interface PackageClaims {
  readonly name: string;
  readonly version: string;
  readonly engines: readonly EngineClaims[];
}

let validator: ManifestValidator | undefined;

/** The SDK's manifest validator, compiled once. */
function manifestValidator(): ManifestValidator {
  validator ??= compileManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT));
  return validator;
}

/** The claims of every package of `report` with an engine its lock left ungranted; see the module's docblock. */
export function reportClaims(report: { readonly packages: readonly InstallReportPackage[] }): PackageClaims[] {
  return report.packages.flatMap((pkg) => {
    if (pkg.ungrantedEngines === null || pkg.ungrantedEngines.length === 0) return [];
    // The report reader holds a package with ungranted engines to a lock digest and a manifest.
    const bytes = Buffer.from(pkg.manifest as string, "base64");
    const verdict = manifestValidator().validate(decodeJson(bytes)?.value);
    if (!verdict.admitted) {
      throw new Error(
        `The manifest of ${pkg.name}@${pkg.version} in the trial's report is refused by the manifest validator`,
      );
    }
    const key = { name: pkg.name, version: pkg.version, digest: pkg.lockDigest as string };
    const rows = manifestGrantRows(key, verdict.manifest);
    // The package as boot would read it with these rows: an installed package is never one Studio's distribution ships.
    const granted = { ...key, bundled: false, manifest: verdict.manifest };
    const register = STUDIO_GRANT_REGISTER.withPackageRows(rows);
    const engines = pkg.ungrantedEngines.map((engine): EngineClaims => {
      const row = rows.find((candidate) => candidate.engine === engine);
      if (row === undefined) return { engine, claims: [], grantRow: null };
      const grants: Readonly<Record<string, unknown>> = { ...row.grants };
      return {
        engine,
        claims: loosenedClaimValues(granted, engine, register).map(({ member, granted: value, restrictive }) => ({
          member,
          stated: Object.hasOwn(grants, member) ? grants[member] : value,
          restrictive,
          rowMember: Object.hasOwn(grants, member) ? member : null,
        })),
        grantRow: { package: row.package, engine: row.engine, grants: row.grants },
      };
    });
    return [{ name: pkg.name, version: pkg.version, engines }];
  });
}
