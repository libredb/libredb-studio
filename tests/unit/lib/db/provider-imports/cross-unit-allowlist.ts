/**
 * The imports between two provider units that the tree holds today, by imported module, each module named relative
 * to `src/lib/db/providers/` and each unit as `crossUnitImports` of `./scan.ts` names it.
 *
 * The guard in `tests/unit/lib/db/provider-imports.test.ts` holds the tree to exactly these pairs: an import of one
 * unit's module by another unit that this list does not name fails as new, and a listed pair the tree no longer holds
 * fails as stale, so the list only shrinks. Every module listed is a shared SQL module, a unit of its own that no
 * engine's name prefixes; no engine's unit imports another engine's.
 */
export interface CrossUnitAllowlistEntry {
  readonly module: string;
  readonly units: readonly string[];
}

export const CROSS_UNIT_IMPORTS: readonly CrossUnitAllowlistEntry[] = [];
