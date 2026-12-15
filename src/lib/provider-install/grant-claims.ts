/**
 * The claims a plan shows for each engine the installer's lock left ungranted, every claim of which a boot reads at its
 * restrictive value (docs/PROVIDER_HOST.md, "Installing from the admin screen"). The grants file stays the operator's:
 * the screen never writes a grant, it shows the row an operator would copy into `LIBREDB_PROVIDER_GRANTS_FILE`.
 *
 * Read from the trial's install report (./report.ts) as data: each package's `libredb-provider.json` bytes as its
 * verified tarball holds them, admitted by the SDK's manifest validator, and each engine's grant composed by the SDK
 * (`manifestEngineGrants`, src/lib/provider-host/manifest-grants.ts), the function boot composes a bundled package's
 * grant with; the members a grant states are read there too (`manifestStatedGrantMembers`), core's one reader of an
 * authored grant. No package code is imported or run.
 *
 * For each engine in a package's `ungrantedEngines`: the claims the manifest's grant states, each member with its
 * composed value, and the register row of that grant (`manifestGrantRows`) keyed by the package's name, version and
 * lock entry digest, the key a grants file row needs, without the grant's review notes, which are package text. An
 * engine whose manifest states no grant answers no claim and no row. A package the lock granted every engine of, or
 * that no lock was written for, is left out.
 *
 * A manifest the validator refuses is raised: the trial's child admission admitted it with the same validator.
 */
import { compileManifestValidator, type ManifestValidator } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import type { RegisterPackageRow } from "@/lib/grant-register";
import {
  manifestEngineGrants,
  manifestGrantRows,
  manifestStatedGrantMembers,
} from "@/lib/provider-host/manifest-grants";
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import type { InstallReportPackage } from "./report";

/** One claim a manifest's grant states, with its composed value. */
export interface StatedClaim {
  readonly member: string;
  readonly value: unknown;
}

/** An ungranted engine: the claims its manifest's grant states and the register row to copy, or none. */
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
    const composed = manifestEngineGrants(verdict.manifest);
    const rows = manifestGrantRows(key, verdict.manifest);
    const stated = manifestStatedGrantMembers(verdict.manifest);
    const engines = pkg.ungrantedEngines.map((engine): EngineClaims => {
      const declaration = stated.find((candidate) => candidate.engine === engine);
      const grant = composed.find((candidate) => candidate.engine === engine);
      const row = rows.find((candidate) => candidate.engine === engine);
      if (declaration === undefined || grant === undefined || row === undefined) {
        return { engine, claims: [], grantRow: null };
      }
      const members = declaration.members as (keyof typeof grant.grants)[];
      return {
        engine,
        claims: members.map((member) => ({ member, value: grant.grants[member] })),
        grantRow: { package: row.package, engine: row.engine, grants: row.grants },
      };
    });
    return [{ name: pkg.name, version: pkg.version, engines }];
  });
}
