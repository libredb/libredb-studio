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
 * - The engines in use are logged once, where the deployment's list decided them (`logEngineChoice`), and no line is
 *   logged where every engine is in use.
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

/**
 * Logs what the deployment's list `choice` puts in use of `catalog`: at info the engines in use, the ones that are not,
 * and the named ones whose package was refused, where there is one; at warn the entries no package on this server names;
 * and, where no engine the list names can be opened, one line at error in place of both. Nothing for a choice no list
 * made.
 */
export function logEngineChoice(
  route: string,
  choice: EngineChoice,
  catalog: Pick<ServerCatalog, "engines" | "notInUse">,
): void {
  if (choice.source !== "variable") return;
  const { types, unknown } = choice;
  const inUse = types.filter((engine) => catalog.engines.has(engine));
  const refused = types.filter((engine) => !catalog.engines.has(engine));
  const named = refused.length === 0 ? {} : { refused };
  if (inUse.length === 0) {
    logger.error(
      "LIBREDB_ENABLED_PROVIDERS names no engine this server has, so no connection can be opened",
      undefined,
      { route, unknown, ...named },
    );
    return;
  }
  logger.info("Engines in use", {
    route,
    source: choice.source,
    inUse,
    notInUse: [...catalog.notInUse.keys()],
    ...named,
  });
  if (unknown.length > 0) {
    logger.warn("LIBREDB_ENABLED_PROVIDERS names engines this server does not have", { route, unknown });
  }
}
