/**
 * The engines of the provider packages the published library's build carries, as the browser reads them: declared
 * data, composed at build time by the library's stage step (`libraryPackageEnginesOf` in scripts/library-providers.ts)
 * from the packages distribution/bundled-providers.json lists, so the library's client entries load no package code.
 *
 * A checkout composes no package here, and Studio's own server never imports this module: its pages read the server's
 * catalog. The library's tsup build resolves this module's specifier to the module the stage step wrote,
 * `.lib-build/library-package-engines.mjs` (tsup.config.ts, `library-build-inputs`), which exports the same name; the
 * tests compose through the stage step's own functions.
 */
import type { ClientEngine } from "@/lib/catalog/client-catalog";

/** The package engines a checkout composes: none. */
export const LIBRARY_PACKAGE_ENGINES: readonly ClientEngine[] = Object.freeze([]);
