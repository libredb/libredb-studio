/**
 * Boot admission: the standalone server's `register()`
 * (src/instrumentation.ts) calls `admitProvidersAtBoot(moduleMcpTools, newest)` once, after it installs the host core and before
 * governance, the banner and the samples, so the server's engine catalog is installed before any request is served.
 * The VS Code backend's entry (vscode-extension/src/backend/main.ts) calls `admitBundledProvidersAtBoot(moduleMcpTools)`
 * once before it serves, the same steps over Studio's bundled providers directory alone, its operator directory null.
 * `moduleMcpTools` is the module languages' MCP statement tools (`MODULE_MCP_TOOLS` in src/lib/agent/languages/mcp.ts),
 * which only the agent holds and this module does not import, so its caller hands them; step 3 hands them on to the
 * catalog's set rules. `newest` is the newest version of the provider set the start read from the server store
 * (src/lib/provider-install/newest-set.ts), null where it did not ask; nothing here asks the store.
 *
 * `admitProvidersAtBoot(moduleMcpTools, newest)`:
 * 1. reads nothing when a server catalog is installed already, from another `register()` call or another bundle of the
 *    process, and answers true; otherwise begins the catalog's boot (`beginServerCatalogBoot`), which the install of
 *    step 4 ends, before it reads the providers directories, so a reader composed once per installed catalog can
 *    tell the pending boot from a process that installs none;
 * 2. with neither Studio's bundled providers directory (`bundledProvidersDirectory`, ./providers-dir) nor the operator's
 *    (`providersDirectory`) set, so that the server would serve no engine, reads no lock and compiles no validator,
 *    prints the boot banner naming the bundled directory's variable, who sets it and how to set it where `server.js` is
 *    started without a launcher, exits with 1 and answers false, installing no catalog and leaving the boot begun;
 * 3. otherwise runs `bootAdmission` over both under `PROVIDER_IMPORT_DEADLINE_MS` with `moduleMcpTools`; a lock refused
 *    as a whole, a set directory that does not exist among them, prints the boot banner the other boot checks print,
 *    naming the lock and the rule and, for the bundled lock, that it is Studio's own, exits with 1 and answers false,
 *    installing no catalog and leaving the boot begun; except the lock of an operator directory that is the provider set
 *    the boot install adopted (src/lib/provider-install/install-outcome.ts, `refuseInstalledSet`), which is recorded and
 *    logged as that install's `install-directory-refused` failure, after which step 3 runs again over the bundled
 *    directory alone;
 * 4. installs the catalog `composeServerCatalog` composes from the packages admitted and refused, each engine in use as
 *    the boot's choice says, records each package's
 *    state, named only by its lock entry, for the admin route `GET /api/admin/providers` (./package-states), records the
 *    choice (./engine-choice), logs it where a list or a saved choice made it or one could not be read, and answers true.
 *
 * Which engines are in use is decided here, once, by `decideEngines` (./engine-choice) from `LIBREDB_ENABLED_PROVIDERS`
 * (`enabledProvidersListed`, src/lib/db/enabled-providers.ts), governance, the storage and `newest`, over every package
 * of both locks with the engine ids it names, a refused one among them, and before any package is imported: an
 * engine left out is known by its name and has no record. A package none of whose engines is in use is not imported, so
 * none of its code runs: its files were held against the lock as every package's, and the checks of its admission that
 * come before the import are made (`admitUnloaded`, ./admission), so one that fails a check is refused and logged as it
 * is when it is loaded. What only an import shows, an entry that throws among it, is found once one of its engines is in
 * use. A package one of whose engines is in use is imported, and its other engine has no record. `admitBundledProvidersAtBoot` decides nothing: the VS Code
 * backend sets its own in process (`setEnabledProviders`).
 *
 * An error thrown by any step after the boot began, from admission or composition alike, ends the boot unfinished
 * (`endServerCatalogBootUnfinished`) and is thrown on unchanged, so a reader composed once per installed catalog names
 * the boot that did not finish rather than a pending one.
 * A package engine's grant comes from one place, decided by the directory the package was admitted from: a
 * package of Studio's bundled providers directory is granted by its manifest's `grants` members (./manifest-grants), an
 * operator package by its lock entry's `grants`. `bootAdmission` is handed Studio's grant register,
 * `STUDIO_GRANT_REGISTER` (src/lib/db/claim-grants.ts), and reads the catalog's set rules, which read each admitted
 * engine's grant of its statement language, against that register with each verified operator package's lock grants
 * and the manifest grants of each bundled package, admitted or not loaded, added as its package rows
 * (`withPackageRows`), and answers that register, which step 4 composes with. Both are keyed by the package's name,
 * version and the digest its lock entry
 * pins, which the lock's read verified, and the composer looks each admitted package engine's row up by that key, so a
 * grant serves only the artifact its lock entry pins; an engine no grant names reads every claim at its restrictive
 * value.
 *
 * `bootAdmission(directories, deadlineMs, register, moduleMcpTools, decide)` reads the bundled lock first
 * (`readBundledProvidersLock`, which refuses a lock whose entry holds a grant, since a bundled package's grants are its
 * manifest's), then the operator's with the packages the bundled lock names, verified or refused, so an
 * operator package that has one of their names (`bundled-package-name`) or serves one of their engines
 * (`bundled-package`) is refused as `PROVIDER_ID_COLLISION` before any of its files is read, and no two admitted
 * packages share a name; a lock refused as a whole answers its refusal and which directory's lock it is, and the other lock
 * is not read after it. It logs each package a lock refused, and, when at least one package passed its lock, records
 * the directory of each such package of both directories for the uncaught-exception line (./package-directories),
 * compiles the manifest validator once from the SDK's schema text, whose digest the validator checks, then
 * admits each verified package, or checks it where none of its engines is in use, of the bundled directory, then of the operator's, each directory's in package-name
 * order, the order its lock's read answers, one at a time, each import under `deadlineMs` (`admitPackage`,
 * ./admission), each manifest's query languages, Monaco languages and formatter languages held to
 * Studio's own tables, `STUDIO_HELD_NAMES` (src/lib/db/studio-held-names.ts). Before the first import it adds every
 * verified package's lock grants to `register` as package rows, so a lock grant whose key `register` already holds is
 * thrown as `duplicate-key`, an error of the register handed, not of the lock; only an operator's lock holds one. The
 * manifest's grants of each bundled package admitted, or handed to the composer as `unloaded`, are added the same way,
 * all in one call after the last package is read (`withEveryManifestGrant`), since the register reads every row it
 * holds again at each call; a row the register's code rules refuse is thrown, a refused package's too, naming the
 * package and its version and listing the register's refusal lines, so the boot ends unfinished, since the bundled
 * directory is LibreDB's own build. An operator package's manifest
 * grants are never handed to the register. The catalog's set rules
 * (`catalogConflicts`, and `moduleMcpToolConflicts` over `moduleMcpTools`) then run once over every admitted package of
 * both directories, every one left out of the import beside them, and their rows of that register, so which package
 * keeps a name does not depend on which engines are in use, but for a package whose import fails: it is refused, and
 * holds no name, only once an engine of it is in use. A bundled package keeps a name an operator's package claims too, and
 * only the operator's is refused, while two packages of one directory are both refused;
 * each package they refuse is logged once with `PROVIDER_CATALOG_CONFLICT`, by the first rule it breaks, and only the
 * admitted packages they keep are registered (`registerAdmission`), in that order, so the loader's registry and the server's
 * catalog name the same packages. Each admitted package it hands the composer states the directory it came from as
 * `bundled`, true for Studio's bundled providers directory and false for the operator's, which the sample service reads
 * (src/lib/provider-host/declared-samples.ts). The composer is handed, for a refused package of the operator's
 * directory, only its engine ids the bundled lock does not name, since those are the bundled package's to serve or
 * answer as unavailable.
 *
 * A package left out of the import that the rules keep is handed to the composer as `unloaded`, by its manifest and its
 * grants: the catalog keeps what it knows an engine not in use by (`UnusedEngine` in src/lib/db/server-catalog.ts) and
 * how its connection fields are stored, and neither keeps the manifest. Its state is `not-in-use`, and it is not logged
 * by itself: the line of the engines in use names its engines. Where the list names no engine that can be opened, one
 * line at error takes that line's place and names none of them (`logEngineChoice`, ./admission-log).
 *
 * A refused package whose every file matched its lock entry is also handed to the composer as `unloaded`: its manifest,
 * read without an import (`readVerifiedManifest`, ./admission) where the package was refused before the set rules, and
 * its grants from the same place an admitted package of its directory has them. The catalog keeps of it only how the
 * connection fields of its engines are stored, so a connection of it is saved and read back while it is not served. A
 * package its lock refused, one whose files changed after the lock was read, and one whose manifest the validator
 * refuses are not handed.
 *
 * Every refused package is logged once, by its refusal's one-line sentence: at warn, or at error with the value the
 * entry threw as the logged error for `import-threw`, so the thrown value is never in the sentence. An admitted package
 * is logged at info with its name, version, engine ids, the directory it came from, `bundled` or `operator`, and its
 * lock entry's source, `local` or `registry`. An
 * import that settles after its deadline is logged at warn by its package and stays refused. A synchronous hang at
 * import blocks the boot. For each package of the operator's directory the set rules keep, each claim its lock
 * grants loosen (`loosenedClaims` in src/lib/db/server-catalog-compose.ts) is logged once at warn, `An operator grant
 * loosens a claim of a provider package`, with the package, the engine and the claim's member name, never its value,
 * `hostPathFields` among them where the grant makes Studio admit the engine's host files; a bundled package's grants
 * are LibreDB's review shipped with Studio and are not named. Of a package of the operator's directory handed as
 * `unloaded` only its grant of `connectionFieldClasses` is in force, so that claim alone is read and named, in the same
 * line (`enginesWithLoosenedFieldClasses`). Each package of the operator's directory the set rules
 * keep whose manifest states `grants` on any engine is logged once at warn, `A provider package's manifest grants are
 * not read`, with the package and the advice that its grant is written with providers lock --grants, never a value.
 * Each engine id such a package serves that is reserved for another package and that its lock entry does not hand to it
 * (`reservedWithoutLine`, ./reserved-engines) is logged once at warn with the package, the id, the packages it is
 * reserved for and the row that hands it over. Boot never refuses a package for it: the lock command does, so a package
 * locked before the id was reserved goes on serving.
 */
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { GrantRegister, RegisterPackageRow } from "@/lib/grant-register";
import type { ManifestValidator, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { enabledProvidersListed } from "@/lib/db/enabled-providers";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  installServerCatalog,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import {
  type AdmittedForCatalog,
  type CatalogConflict,
  catalogConflicts,
  conflictHolders,
  composeServerCatalog,
  enginesWithLoosenedFieldClasses,
  type GrantedPackage,
  loosenedClaims,
  moduleMcpToolConflicts,
  type RefusedForCatalog,
  sortedConflicts,
} from "@/lib/db/server-catalog-compose";
import { STUDIO_HELD_NAMES } from "@/lib/db/studio-held-names";
import { governanceEnabled } from "@/lib/governance/config";
import { logger } from "@/lib/logger";
import { refuseInstalledSet } from "@/lib/provider-install/install-outcome";
import type { NewestSet } from "@/lib/provider-install/stored-set";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import * as admission from "./admission";
import { PROVIDER_IMPORT_DEADLINE_MS } from "./admission-record";
import { logAdmitted, logEngineChoice, logLateSettle, logRefusal } from "./admission-log";
import { type DecideEngines, decideEngines, type EngineChoice, inUse, recordEngineChoice } from "./engine-choice";
import { recordPackageDirectories } from "./package-directories";
import { type LoosenedEngineClaims, type ProviderPackageState, recordProviderPackageStates } from "./package-states";
import { withEveryManifestGrant } from "./manifest-grants";
import { catalogConflictRefusal, type LockRefusal, type PackageRefusal } from "./provider-refusals";
import { bundledProvidersDirectory, providersDirectory } from "./providers-dir";
import * as providersLock from "./providers-lock";
import { type ReservedEngine, reservedWithoutLine } from "./reserved-engines";

/** How long the import of one package's entry may take, in milliseconds (./admission-record). */
export { PROVIDER_IMPORT_DEADLINE_MS };

/** The route every boot admission log line names. */
const ROUTE = "provider-boot";

/** The line each claim an operator's lock grant loosens is named with, once per package, engine and claim. */
const LOOSENED = "An operator grant loosens a claim of a provider package";

/** The line an operator package whose manifest states grants is named with, once per package, with the advice. */
const MANIFEST_GRANTS_NOT_READ =
  "A provider package's manifest grants are not read: a package of the operator's providers directory is granted by its lock entry, written with providers lock --grants";

/** The line each reserved engine id an operator package serves without its lock handing it over is named with. */
const RESERVED_WITHOUT_LINE =
  "A package of the operator's providers directory serves an engine id reserved for another package, and its lock does not hand the id to it. It is served; the next providers lock refuses it until the row is in the file named with --reserved-engines";

/** The grants of `pkg`'s lock entry, each as the grant register's package row of its name, version and digest. */
function lockRows(pkg: providersLock.VerifiedPackage): RegisterPackageRow[] {
  return pkg.grants.map(({ engine, grants, reasons }) => ({
    package: { name: pkg.name, version: pkg.version, digest: pkg.digest },
    engine,
    grants,
    ...(reasons === undefined ? {} : { reasons }),
  }));
}

/** Which providers directory a package or a lock came from: Studio's bundled one or the operator's. */
type DirectoryKind = "bundled" | "operator";

/** The providers directories boot admission reads, each an absolute path or null when none is set. */
export interface BootDirectories {
  readonly bundled: string | null;
  readonly operator: string | null;
}

/**
 * What boot admission read: the refusal of a lock and the directory it is the lock of, or the packages admitted and
 * kept, the packages refused, and the ones on the server that were not loaded.
 */
export type BootAdmission =
  | { readonly read: false; readonly refusal: LockRefusal; readonly directory: DirectoryKind }
  | {
      readonly read: true;
      readonly admitted: readonly AdmittedForCatalog[];
      readonly refused: readonly RefusedForCatalog[];
      /**
       * The packages none of whose engines is in use, which were checked and not imported, and the refused packages
       * whose every file matched its lock entry and whose manifest was read: what the composer knows their engines by
       * and classifies their connection fields by, so their connections are stored like those of a served engine.
       */
      readonly unloaded: readonly GrantedPackage[];
      /**
       * The register handed, with each verified package's lock grants and the manifest grants of each bundled
       * package admitted or in `unloaded` as its package rows: the one to compose with.
       */
      readonly register: GrantRegister;
      /** Each package of both locks and what became of it, in the order the locks were read (./package-states). */
      readonly packages: readonly ProviderPackageState[];
      /** Which engines are in use among those the packages of both locks name, and what decided it (./engine-choice). */
      readonly choice: EngineChoice;
    };

/** The package `pkg` of `directory` as its grants are read: by its lock entry and its validated manifest. */
function grantedPackage(
  directory: DirectoryKind,
  pkg: providersLock.VerifiedPackage,
  manifest: ProviderManifest,
): GrantedPackage {
  return Object.freeze({
    name: pkg.name,
    version: pkg.version,
    digest: pkg.digest,
    bundled: directory === "bundled",
    manifest,
  });
}

/**
 * A package the set rules read, as the composer reads it, with its admission; or, for one none of whose engines is in
 * use, which was not imported, null.
 */
type Claimant = {
  readonly directory: DirectoryKind;
  readonly pkg: providersLock.VerifiedPackage;
} & (
  | { readonly claimant: AdmittedForCatalog; readonly answer: admission.AdmittedPackage }
  | { readonly claimant: GrantedPackage; readonly answer: null }
);

/** The package a refusal names, as the composer reads it, with the engine ids its lock entry names. */
function refusedOf(refusal: PackageRefusal, engines: readonly string[]): RefusedForCatalog {
  return Object.freeze({ name: refusal.name, version: refusal.version, engines, code: refusal.code });
}

/**
 * Reads the locks of Studio's bundled providers directory and the operator's, `directories`, admits each package they
 * verified, the bundled directory's first, with each import under `deadlineMs`, or checks it without an import where
 * none of its engines is in use, runs the catalog's set rules against
 * `register` with the verified packages' lock grants, the admitted bundled packages' manifest grants and the module
 * languages' MCP statement tools `moduleMcpTools`,
 * registers the packages they keep and answers that register, with the choice `decide` makes among the packages both
 * locks name; without one, as the scripts that read every package hand none, every engine is in use. See the module's
 * docblock.
 */
export async function bootAdmission(
  directories: BootDirectories,
  deadlineMs: number,
  register: GrantRegister,
  moduleMcpTools: readonly string[],
  decide: DecideEngines = () => ({ source: "none" }),
): Promise<BootAdmission> {
  const reads: {
    readonly directory: DirectoryKind;
    readonly lock: Extract<providersLock.ProvidersLockRead, { read: true }>;
  }[] = [];
  let bundledPackages: readonly providersLock.BundledPackage[] = [];
  if (directories.bundled !== null) {
    const lock = providersLock.readBundledProvidersLock(directories.bundled);
    if (!lock.read) return Object.freeze({ read: false, refusal: lock.refusal, directory: "bundled" });
    bundledPackages = lock.packages;
    reads.push({ directory: "bundled", lock });
  }
  if (directories.operator !== null) {
    const lock = providersLock.readProvidersLock(directories.operator, bundledPackages);
    if (!lock.read) return Object.freeze({ read: false, refusal: lock.refusal, directory: "operator" });
    reads.push({ directory: "operator", lock });
  }
  // The engine ids the bundled lock names: an operator package's refusal hands the composer only its other engines.
  const bundledEngines = new Set(bundledPackages.flatMap((pkg) => pkg.engines));
  const catalogEngines = (directory: DirectoryKind, engines: readonly string[]): readonly string[] =>
    directory === "bundled" ? engines : Object.freeze(engines.filter((id) => !bundledEngines.has(id)));
  const choice = decide(
    reads.flatMap(({ directory, lock }) => lock.packages.map(({ name, engines }) => ({ directory, name, engines }))),
  );
  const refused: RefusedForCatalog[] = [];
  const unloaded: GrantedPackage[] = [];
  // Each package's state, recorded where its outcome is decided (./package-states).
  const states: ProviderPackageState[] = [];
  const refuse = (
    directory: DirectoryKind,
    pkg: providersLock.VerifiedPackage | providersLock.RefusedPackage,
    refusal: PackageRefusal,
  ) => {
    states.push(packageState(directory, pkg, "refused", { code: refusal.code, rule: refusal.rule }, [], []));
    refused.push(refusedOf(refusal, catalogEngines(directory, pkg.engines)));
  };
  const verified: { readonly directory: DirectoryKind; readonly pkg: providersLock.VerifiedPackage }[] = [];
  for (const { directory, lock } of reads) {
    for (const pkg of lock.packages) {
      if (pkg.verified) {
        verified.push({ directory, pkg });
        continue;
      }
      logRefusal(ROUTE, pkg.refusal);
      refuse(directory, pkg, pkg.refusal);
    }
  }
  // Before any import: a lock grant whose key `register` already holds is thrown here, as `duplicate-key`.
  const lockGranted = register.withPackageRows(verified.flatMap(({ pkg }) => lockRows(pkg)));
  // Each package whose manifest was validated, in that order.
  const validated: GrantedPackage[] = [];
  // The packages the set rules read: each one admitted, and each one left out of the import, whose answer is null.
  const claimants: Claimant[] = [];
  if (verified.length > 0) {
    // Before any import: a package refused after its import has run its top level, which may have left a timer.
    recordPackageDirectories(
      verified.map(({ pkg }) => ({
        name: pkg.name,
        version: pkg.version,
        prefixes: [`${pkg.directory}${path.sep}`, `${pathToFileURL(pkg.directory).href}/`],
      })),
    );
    const validator: ManifestValidator = admission.hostManifestValidator(
      new TextEncoder().encode(MANIFEST_SCHEMA_TEXT),
    );
    const refuseRead = (
      directory: DirectoryKind,
      pkg: providersLock.VerifiedPackage,
      refusal: PackageRefusal,
      cause?: unknown,
    ) => {
      logRefusal(ROUTE, refusal, cause);
      refuse(directory, pkg, refusal);
      // A package whose files changed since its lock was read is no longer the one the lock vouches for.
      if (refusal.code === "PROVIDER_DIGEST_MISMATCH") return;
      const read = admission.readVerifiedManifest(pkg, { validator, heldNames: STUDIO_HELD_NAMES });
      // A manifest that cannot be read is what the package was refused for, logged above.
      if (!read.read) return;
      const away = grantedPackage(directory, pkg, read.manifest);
      validated.push(away);
      unloaded.push(away);
    };
    for (const { directory, pkg } of verified) {
      const checks = {
        validator,
        heldNames: STUDIO_HELD_NAMES,
        // Native addons are admitted only in a package Studio itself ships (admission's step 8).
        nativeAddons: directory === "bundled" ? "declared" : "refused",
      } as const;
      if (!pkg.engines.some((engine) => inUse(choice, engine))) {
        const read = admission.admitUnloaded(pkg, checks);
        if (!read.read) {
          refuseRead(directory, pkg, read.refusal);
          continue;
        }
        const claimant = grantedPackage(directory, pkg, read.manifest);
        validated.push(claimant);
        claimants.push({ directory, pkg, claimant, answer: null });
        continue;
      }
      // One at a time, the bundled directory's first, each directory's in package-name order, the order its lock's read
      // answers: each deadline is its own package's, and the log follows that order.
      // oxlint-disable-next-line no-await-in-loop -- each import runs after the one before, on purpose.
      const answer = await admission.admitPackage(pkg, {
        ...checks,
        deadlineMs,
        onLateSettle: (settle) => logLateSettle(ROUTE, pkg, settle),
      });
      if (!answer.admitted) {
        refuseRead(directory, pkg, answer.refusal, answer.cause);
        continue;
      }
      const claimant: AdmittedForCatalog = Object.freeze({
        ...grantedPackage(directory, pkg, answer.manifest),
        directory: pkg.directory,
        record: answer.record,
      });
      validated.push(claimant);
      claimants.push({ directory, pkg, claimant, answer });
    }
  }
  // A bundled package's grants are its manifest's, all of them added in one call, before the set rules read them.
  const granted = withEveryManifestGrant(
    lockGranted,
    validated.filter(({ bundled }) => bundled),
  );
  const ruled = claimants.map(({ claimant }) => claimant);
  const conflictsOf = (packages: readonly GrantedPackage[]) => setRuleConflicts(packages, granted, moduleMcpTools);
  const conflicts = conflictsOf(ruled);
  const kept: AdmittedForCatalog[] = [];
  for (const { directory, pkg, claimant, answer } of claimants) {
    // The first rule a package breaks names its refusal; conflicts are sorted by name, then by rule. No two of these
    // packages share a name (the operator's lock refuses a bundled package's name), so a conflict names one package.
    const conflict = conflicts.find(({ name }) => name === claimant.name);
    const refusal =
      conflict !== undefined
        ? catalogConflictRefusal(claimant, conflict.rule, conflictHolders(conflict, ruled, conflictsOf))
        : answer === null
          ? undefined
          : admission.registerAdmission(answer);
    if (refusal !== undefined) {
      logRefusal(ROUTE, refusal);
      refuse(directory, pkg, refusal);
      unloaded.push(claimant);
      continue;
    }
    if (answer === null) {
      states.push(packageState(directory, pkg, "not-in-use", null, [], []));
      unloaded.push(claimant);
      continue;
    }
    logAdmitted(ROUTE, answer, answer.engines, { directory, source: pkg.source });
    // Each engine its lock entry names, whose grants loosen a claim: a bundled package's by its manifest's grants, an
    // operator package's by its lock entry's.
    const loosened = pkg.engines.flatMap((engine): LoosenedEngineClaims[] => {
      const claims = loosenedClaims(claimant, engine, granted);
      return claims.length === 0 ? [] : [{ engine, claims }];
    });
    // Studio's own build writes the bundled lock, so a bundled package is not judged for a reserved engine id.
    const reserved = directory === "operator" ? reservedWithoutLine(pkg) : [];
    states.push(packageState(directory, pkg, "admitted", null, loosened, reserved));
    if (directory === "operator") {
      for (const { engine, reservedFor } of reserved) {
        logger.warn(RESERVED_WITHOUT_LINE, {
          route: ROUTE,
          package: `${answer.name} ${answer.version}`,
          engine,
          reservedFor,
          row: JSON.stringify({ package: answer.name, engine }),
        });
      }
      if (answer.manifest.engines.some((engine) => engine.grants !== undefined)) {
        logger.warn(MANIFEST_GRANTS_NOT_READ, { route: ROUTE, package: `${answer.name} ${answer.version}` });
      }
      for (const { engine, claims } of loosened) {
        for (const claim of claims) {
          logger.warn(LOOSENED, { route: ROUTE, package: `${answer.name} ${answer.version}`, engine, claim });
        }
      }
    }
    kept.push(claimant);
  }
  for (const pkg of unloaded.filter(({ bundled }) => !bundled)) {
    for (const engine of enginesWithLoosenedFieldClasses(pkg, granted)) {
      const claim = "connectionFieldClasses";
      logger.warn(LOOSENED, { route: ROUTE, package: `${pkg.name} ${pkg.version}`, engine, claim });
    }
  }
  return Object.freeze({
    read: true,
    admitted: Object.freeze(kept),
    refused: Object.freeze(refused),
    unloaded: Object.freeze(unloaded),
    register: granted,
    // The bundled directory's packages first, each directory's in package-name order, the order its lock's read answers.
    packages: Object.freeze(
      states.sort(
        (a, b) => Number(a.directory === "operator") - Number(b.directory === "operator") || (a.name < b.name ? -1 : 1),
      ),
    ),
    choice,
  });
}

/**
 * The state `state` of `pkg` of the `directory` lock, named only by its lock entry: with `refusal`'s code and rule where
 * it was refused, and with the claims `loosened` names and the reserved engine ids `reserved` names where it was
 * admitted (./package-states).
 */
function packageState(
  directory: DirectoryKind,
  pkg: providersLock.VerifiedPackage | providersLock.RefusedPackage,
  state: ProviderPackageState["state"],
  refusal: ProviderPackageState["refusal"],
  loosened: readonly LoosenedEngineClaims[],
  reserved: readonly ReservedEngine[],
): ProviderPackageState {
  return {
    directory,
    name: pkg.name,
    version: pkg.version,
    engines: pkg.engines,
    digest: pkg.verified ? pkg.digest : null,
    state,
    refusal,
    source: pkg.source,
    grantSource: directory === "bundled" ? "manifest" : "lock",
    loosenedClaims: loosened,
    reservedWithoutLine: reserved,
    nativeAddon: pkg.verified ? pkg.files.some((file) => admission.isNativeAddonFile(file.path)) : null,
  };
}

/**
 * The conflicts of the catalog's set rules over `packages`: `catalogConflicts` and `moduleMcpToolConflicts` merged, each
 * package and rule once, in `sortedConflicts`' order, the one each answers its own in.
 */
function setRuleConflicts(
  packages: readonly GrantedPackage[],
  register: GrantRegister,
  moduleMcpTools: readonly string[],
): readonly CatalogConflict[] {
  const merged = new Map<string, CatalogConflict>();
  for (const conflict of [
    ...catalogConflicts(packages, register),
    ...moduleMcpToolConflicts(packages, register, moduleMcpTools),
  ]) {
    merged.set(`${conflict.name}\u0000${conflict.rule}`, conflict);
  }
  return sortedConflicts(merged.values());
}

/**
 * Prints the boot banner of a lock refused as a whole, and stops the boot with exit 1: for the operator's lock, how an
 * operator writes one; for the bundled lock, which is Studio's own, who writes it.
 */
function refuseBoot(refusal: LockRefusal, directory: DirectoryKind): false {
  const [headline, advice] =
    directory === "bundled"
      ? [
          " LibreDB Studio cannot start: its bundled providers lock is invalid",
          " LIBREDB_BUNDLED_PROVIDERS_DIR is set by Studio's launcher to the providers/ directory its payload builder wrote (bun dev and bun start write one in a checkout of Studio); reinstall Studio or rebuild its payload.",
        ]
      : [
          " LibreDB Studio cannot start: its providers lock is invalid",
          " Write the lock with npx @libredb/studio providers lock --dir <absolute directory>, or with libredb-studio providers lock --dir <absolute directory> in an image (bun run providers:lock -- --dir <absolute directory> in a checkout of Studio), or unset LIBREDB_PROVIDERS_DIR.",
        ];
  console.error(
    [
      "",
      "============================================================",
      headline,
      ` ${refusal.sentence}`,
      advice,
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}

/**
 * Prints the boot banner of a boot with neither providers directory set, which would serve no engine, and stops the
 * boot with exit 1: the bundled directory's variable, who sets it, and how to set it where `server.js` is started
 * without a launcher. The variable is named inside the sentences only, since only ./providers-dir reads it.
 */
function refuseBootWithoutDirectory(): false {
  console.error(
    [
      "",
      "============================================================",
      " LibreDB Studio cannot start: no providers directory is set, so it would serve no engine",
      " LIBREDB_BUNDLED_PROVIDERS_DIR names the providers/ directory beside server.js, and each of Studio's launchers sets it (bun dev and bun start set it in a checkout of Studio).",
      ' Where server.js is started without a launcher, set it to that directory\'s absolute path, for example from the extracted tarball: LIBREDB_BUNDLED_PROVIDERS_DIR="$PWD/providers" node server.js',
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}

/**
 * The names of the packages the two locks hold, for what the start decides before it opens the store; no file of a
 * package is read. False after exiting with 1 where admission would: with neither directory set and for a lock refused
 * as a whole.
 */
export function packagesOfLocks(): { readonly [kind in DirectoryKind]: readonly string[] } | false {
  const directories = { bundled: bundledProvidersDirectory(), operator: providersDirectory() };
  if (directories.bundled === null && directories.operator === null) return refuseBootWithoutDirectory();
  const names: Record<DirectoryKind, readonly string[]> = { bundled: [], operator: [] };
  for (const kind of ["bundled", "operator"] as const) {
    const directory = directories[kind];
    if (directory === null) continue;
    const text = providersLock.readLockText(directory, kind === "bundled");
    if (!text.read) return refuseBoot(text.refusal, kind);
    names[kind] = text.entries.map(({ name }) => name);
  }
  return names;
}

/**
 * Admits the bundled and the operator's providers directories' packages once per process, the catalog's set rules reading the module languages'
 * MCP statement tools `moduleMcpTools` and the engines in use decided with `newest`, what the start read of the server
 * store, null where it did not ask, and installs the server's engine catalog; answers false after exiting with 1
 * when neither directory is set or a lock is refused as a whole. See the module's docblock.
 */
export async function admitProvidersAtBoot(
  moduleMcpTools: readonly string[],
  newest: NewestSet | null = null,
): Promise<boolean> {
  const decide = decideEngines({
    listed: enabledProvidersListed(),
    governed: governanceEnabled(),
    browserStorage: getStorageProviderType() === "local",
    newest,
  });
  return bootOnce(moduleMcpTools, decide, () => ({
    bundled: bundledProvidersDirectory(),
    operator: providersDirectory(),
  }));
}

/**
 * The VS Code backend's boot: `admitProvidersAtBoot` over Studio's bundled providers directory alone, so it never reads
 * `LIBREDB_PROVIDERS_DIR` nor an operator's lock nor any choice of engines, and with no bundled directory set
 * it exits with 1 and answers false.
 * See the module's docblock.
 */
export async function admitBundledProvidersAtBoot(moduleMcpTools: readonly string[]): Promise<boolean> {
  return bootOnce(moduleMcpTools, undefined, () => ({ bundled: bundledProvidersDirectory(), operator: null }));
}

/** Step 1 of the module's docblock, then steps 2 to 4 over the directories `directoriesOf` reads once the boot began. */
async function bootOnce(
  moduleMcpTools: readonly string[],
  decide: DecideEngines | undefined,
  directoriesOf: () => BootDirectories,
): Promise<boolean> {
  if (serverCatalogInstalled()) return true;
  beginServerCatalogBoot();
  try {
    return await admitAndInstall(moduleMcpTools, decide, directoriesOf());
  } catch (error) {
    endServerCatalogBootUnfinished();
    throw error;
  }
}

/** Steps 2 to 4 of the module's docblock, run once the catalog's boot has begun. */
async function admitAndInstall(
  moduleMcpTools: readonly string[],
  decide: DecideEngines | undefined,
  directories: BootDirectories,
): Promise<boolean> {
  if (directories.bundled === null && directories.operator === null) return refuseBootWithoutDirectory();
  const answer = await bootAdmission(
    directories,
    PROVIDER_IMPORT_DEADLINE_MS,
    STUDIO_GRANT_REGISTER,
    moduleMcpTools,
    decide,
  );
  if (!answer.read) {
    // An installed provider set's lock refused as a whole is that install's failure, not the boot's: the bundled
    // directory is admitted alone (src/lib/provider-install/install-outcome.ts).
    if (answer.directory === "operator" && refuseInstalledSet(directories.operator, answer.refusal.sentence)) {
      return admitAndInstall(moduleMcpTools, decide, { bundled: directories.bundled, operator: null });
    }
    return refuseBoot(answer.refusal, answer.directory);
  }
  const { choice } = answer;
  const catalog = composeServerCatalog(answer.admitted, answer.refused, answer.register, answer.unloaded, (engine) =>
    inUse(choice, engine),
  );
  installServerCatalog(catalog);
  recordProviderPackageStates(answer.packages);
  recordEngineChoice(choice);
  logEngineChoice(ROUTE, choice, catalog);
  return true;
}
