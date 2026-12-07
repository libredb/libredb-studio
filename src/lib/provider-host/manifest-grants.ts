/**
 * A first-party package's grants (docs/providers/CONTRACT.md, clause M-84): a package of Studio's bundled providers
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
 * its composed name, version and digest. Each hands the rows through `withManifestGrants`, which throws the same
 * sentence for a row the register refuses. The first-party grant census
 * (tests/unit/db/register-package-row-census.test.ts) and tests/helpers/published-engines.ts read the in-repository
 * manifests through this function too, so one function turns a manifest into rows.
 */
import type { GrantRegister, RegisterPackage, RegisterPackageRow } from "@libredb/grant-register";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";

/**
 * The register's package rows of the engines of `manifest` that state `grants`, each keyed by `key` and its engine,
 * each built from the engine's composed grant (`composeEngineGrant`): its grants, and its review notes where it states
 * them.
 */
export function manifestGrantRows(key: RegisterPackage, manifest: ProviderManifest): RegisterPackageRow[] {
  return manifest.engines.flatMap((engine) => {
    if (engine.grants === undefined) return [];
    const { grants, reasons } = composeEngineGrant(engine.grants);
    return [
      {
        package: { name: key.name, version: key.version, digest: key.digest },
        engine: engine.id,
        grants,
        ...(reasons === undefined ? {} : { reasons }),
      },
    ];
  });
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
