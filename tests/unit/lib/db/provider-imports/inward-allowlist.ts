/**
 * The imports from core into provider directories that the tree holds today, by core file, each module named
 * relative to `src/lib/db/providers/`.
 *
 * The guard in `tests/unit/lib/db/provider-imports.test.ts` holds the tree to exactly these pairs, and
 * `docs/PROVIDER_IMPORTS.md` names, for each file, the change that removes its imports and where they go.
 * A change that removes an import deletes its module here, and the file's entry with its last module. No entry or
 * module is ever added, a new engine's included, except that a change moving imports from one core file to another
 * moves their entry with them: the isolation ratchet's `inwardImportPairs` counter, which only falls, holds the module
 * count.
 */
import type { AllowlistEntry } from "./scan";

// Empty since LibreDB's legacy modules, the last provider modules core imported, left with its move into its provider
// package (#3182).
export const INWARD_IMPORTS: readonly AllowlistEntry[] = [];
