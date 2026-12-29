/**
 * The provider packages the published library's build composed, the list its admission reads
 * (./library-admission): in a checkout of Studio, none.
 *
 * The specifier `@/lib/provider-host/library-bundled-packages` is the one the library's tsup build resolves to the
 * module its stage step writes, `.lib-build/library-bundled-packages.mjs` (tsup.config.ts, `library-build-inputs`;
 * scripts/library-providers.ts), which lists each package the stage step admitted as a `ComposedPackage` whose `load`
 * imports its entry by a literal path under the library's `dist/providers/`. Everything else, the tests and every other
 * build among them, reads this file, so they compose no package.
 */
import type { ComposedPackage } from "./composed-admission";

/** The packages the library's build composed: none in a checkout. */
export const LIBRARY_BUNDLED_PACKAGES: readonly ComposedPackage[] = Object.freeze([]);
