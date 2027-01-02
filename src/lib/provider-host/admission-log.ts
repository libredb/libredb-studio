/**
 * The log lines of a provider package's admission, one home for both admissions: boot's admission of the providers
 * directories (./boot, route `provider-boot`) and the published library's composed admission (./composed-admission,
 * route `library-admission`), each naming its own route.
 *
 * - A refused package is logged once, by its refusal's one-line sentence: at warn, or at error with the value the
 *   entry threw as the logged error for `import-threw`, so the thrown value is never in the sentence.
 * - An admitted package is logged at info with its name, version and engine ids, and the directory it came from and its
 *   lock entry's source, `local` or `registry`, where the admission read a providers directory.
 * - An import that settled after its deadline is logged by its package and its outcome: at warn, or at error with the
 *   value it threw as the logged error; the package stays refused.
 * - The engines in use are logged once, where the deployment's list or a saved choice decided them (`logEngineChoice`).
 *   Where every engine is in use because the choice could not be read, that is logged at error; where nobody chose, or
 *   no choice applies, no line is logged.
 */
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import type { EngineChoice } from "./engine-choice";
import type { PackageName, PackageRefusal } from "./provider-refusals";
import type { LockEntry } from "./providers-lock-format";

/** Where an admitted package came from: its providers directory's kind and its lock entry's source. */
export interface AdmittedOrigin {
  readonly directory: "bundled" | "operator";
  readonly source: LockEntry["source"];
}

/** Logs a refused package once, by its sentence; the value its entry threw, when there is one, as the logged error. */
export function logRefusal(route: string, refusal: PackageRefusal, cause?: unknown): void {
  if (cause === undefined) logger.warn(refusal.sentence, { route });
  else logger.error(refusal.sentence, cause, { route });
}

/** Logs an admitted package by its name, version and engine ids, and its origin where there is one. */
export function logAdmitted(
  route: string,
  pkg: PackageName,
  engines: readonly string[],
  origin?: AdmittedOrigin,
): void {
  logger.info("A provider package was admitted", {
    route,
    package: `${pkg.name} ${pkg.version}`,
    engines: engines.join(","),
    ...(origin === undefined ? {} : { directory: origin.directory, source: origin.source }),
  });
}

/** Logs an import of `pkg` that settled after its deadline: the package stays refused and is never registered. */
export function logLateSettle(
  route: string,
  pkg: PackageName,
  settle: { readonly outcome: "fulfilled" | "rejected"; readonly cause?: unknown },
): void {
  const context = { route, package: `${pkg.name} ${pkg.version}`, outcome: settle.outcome };
  const line = "A provider package's entry settled after its import deadline; the package stays refused";
  if (settle.outcome === "rejected") logger.error(line, settle.cause, context);
  else logger.warn(line, context);
}

/** The engines of `types` that are served, and, where there is one, the ones whose package was refused. */
function typesOf(types: readonly string[], catalog: Pick<ServerCatalog, "engines">) {
  const refused = types.filter((engine) => !catalog.engines.has(engine));
  return {
    inUse: types.filter((engine) => catalog.engines.has(engine)),
    named: refused.length === 0 ? {} : { refused },
  };
}

/**
 * Logs what `choice` puts in use of `catalog`. Of the deployment's list: at info the engines in use, the ones that are
 * not, and the named ones whose package was refused, where there is one; at warn the entries no package on this server
 * names; and, where no engine the list names can be opened, one line at error in place of both. Of a saved choice the
 * same first line with its version, or the error in its place; at info the engines that came with this Studio after the
 * choice; at warn the packages it puts in use that are not here. At error why a choice could not be read. Nothing for a
 * choice that puts every engine in use as it should.
 */
export function logEngineChoice(
  route: string,
  choice: EngineChoice,
  catalog: Pick<ServerCatalog, "engines" | "notInUse">,
): void {
  const notInUse = [...catalog.notInUse.keys()];
  switch (choice.source) {
    case "variable": {
      const { source, types, unknown } = choice;
      const { inUse, named } = typesOf(types, catalog);
      if (inUse.length === 0) {
        logger.error(
          "LIBREDB_ENABLED_PROVIDERS names no engine this server has, so no connection can be opened",
          undefined,
          { route, unknown, ...named },
        );
        return;
      }
      logger.info("Engines in use", { route, source, inUse, notInUse, ...named });
      if (unknown.length > 0) {
        logger.warn("LIBREDB_ENABLED_PROVIDERS names engines this server does not have", { route, unknown });
      }
      return;
    }
    case "stored": {
      const { source, version, types, newEngines, absent } = choice;
      const { inUse, named } = typesOf(types, catalog);
      if (inUse.length > 0) {
        logger.info("Engines in use", { route, source, version, inUse, notInUse, ...named });
      } else {
        logger.error("No engine of the saved choice can be opened, so no connection can be opened", undefined, {
          route,
          version,
          packages: absent,
          ...named,
        });
      }
      if (newEngines.length > 0) {
        logger.info("Engines came with this version of Studio and are not in use", {
          route,
          version,
          engines: newEngines,
        });
      }
      if (absent.length > 0) {
        logger.warn("The saved choice names provider packages this server does not have", {
          route,
          version,
          packages: absent,
        });
      }
      return;
    }
    case "store-unreadable":
      logger.error(
        "The saved choice of engines could not be read because the server store did not answer, so every engine is in use until Studio restarts",
        undefined,
        { route, attempts: choice.attempts, error: choice.sentence },
      );
      return;
    case "choice-unreadable":
      logger.error("The newest version of the provider set cannot be read, so every engine is in use", undefined, {
        route,
        version: choice.version,
        refusals: choice.refusals.map(({ rule, sentence }) => `${rule}: ${sentence}`),
      });
      return;
    case "governance":
    case "browser-storage":
    case "none":
      return;
  }
}
