/**
 * A first-party package's grants: a package of Studio's bundled providers
 * directory states each engine's grant in its own manifest, as the engine's `grants` member, in the grant register's
 * row form but for the members a grant may leave out where it grants nothing for them (the manifest schema's
 * `engineGrant`, held to the register's form by tests/unit/db/manifest-grant-form.test.ts). `manifestGrantRows(key,
 * manifest)` answers each engine of `manifest` that states `grants`, in the manifest's order, as the register's package
 * row of `key`, built from the grant the SDK composes (`composeEngineGrant`), every member in the register's order and
 * each member left out written at its absent reading, so boot hands those rows to the register
 * (`withPackageRows`), which reads them by its schema and code rules like any other row. No other module of src
 * reads a member of an authored grant.
 *
 * Only the two admissions of first-party packages decide whose manifest is read: boot's, for a bundled package, keyed
 * by its verified lock entry's name, version and digest, never an operator package's, whose grant is its lock entry's;
 * and the published library's composed admission (./composed-admission), for a package its build composed, keyed by
 * its composed name, version and digest. The library hands each package's rows through `withManifestGrants`, and boot
 * every package's through `withEveryManifestGrant`; both throw the same sentence for a row the register refuses. The first-party grant census
 * (tests/unit/db/register-package-row-census.test.ts) and tests/helpers/published-engines.ts read the in-repository
 * manifests through this function too, so one function turns a manifest into rows. A reader that needs an engine's
 * composed grant with no package key, the bundled review (scripts/bundled-review.ts), reads `manifestEngineGrants`,
 * which `manifestGrantRows` keys, so this one module composes a manifest's grants.
 */
import type { GrantRegister, RegisterPackage, RegisterPackageRow } from "@/lib/grant-register";
import { type ComposedEngineGrant, composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";

/** An engine's composed grant (`composeEngineGrant`): its id, its grants and its review notes where it states them. */
export interface ManifestEngineGrant extends ComposedEngineGrant {
  readonly engine: string;
}

/**
 * Each engine of `manifest` that states `grants`, in the manifest's order, with the grant the SDK composes
 * (`composeEngineGrant`): every member in the register's order, each left out written at its absent reading, and its
 * review notes where it states them. An engine that states no grants is left out.
 */
export function manifestEngineGrants(manifest: ProviderManifest): ManifestEngineGrant[] {
  return manifest.engines.flatMap((engine) => {
    if (engine.grants === undefined) return [];
    const { grants, reasons } = composeEngineGrant(engine.grants);
    return [{ engine: engine.id, grants, ...(reasons === undefined ? {} : { reasons }) }];
  });
}

/**
 * The register's package rows of the engines of `manifest` that state `grants`, each keyed by `key` and its engine,
 * each built from the engine's composed grant (`manifestEngineGrants`): its grants, and its review notes where it
 * states them.
 */
export function manifestGrantRows(key: RegisterPackage, manifest: ProviderManifest): RegisterPackageRow[] {
  return manifestEngineGrants(manifest).flatMap(({ engine, grants, reasons }) => [
    {
      package: { name: key.name, version: key.version, digest: key.digest },
      engine,
      grants,
      ...(reasons === undefined ? {} : { reasons }),
    },
  ]);
}

/**
 * `register` with the grants `manifest` states, a first-party package's, as its package rows keyed by `key`.
 *
 * @throws {Error} Naming the package and its version and listing the register's refusal lines, with the register's
 * error as its cause, where the register's code rules refuse a row: a first-party package is LibreDB's own build.
 */
export function withManifestGrants(
  register: GrantRegister,
  key: RegisterPackage,
  manifest: ProviderManifest,
): GrantRegister {
  try {
    return register.withPackageRows(manifestGrantRows(key, manifest));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new Error(
      [
        `The bundled provider package ${key.name} ${key.version} states a grant the grant register refuses:`,
        ...error.message.split("\n").slice(1),
      ].join("\n"),
      { cause: error },
    );
  }
}

/**
 * `register` with the grants the manifests of `packages` state, first-party packages', as its package rows, each keyed
 * by its package, in the order of `packages`: what `withManifestGrants` answers one after another, in one call of the
 * register, which reads every row it holds again at each. Where that call refuses a row, the packages are handed one by
 * one, so the error names the package that states it.
 *
 * @throws {Error} As `withManifestGrants` does.
 */
export function withEveryManifestGrant(
  register: GrantRegister,
  packages: readonly (RegisterPackage & { readonly manifest: ProviderManifest })[],
): GrantRegister {
  const rows = packages.flatMap((pkg) => manifestGrantRows(pkg, pkg.manifest));
  try {
    return register.withPackageRows(rows);
  } catch {
    return packages.reduce((granted, pkg) => withManifestGrants(granted, pkg, pkg.manifest), register);
  }
}
