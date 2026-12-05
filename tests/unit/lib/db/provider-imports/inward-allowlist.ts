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

export const INWARD_IMPORTS: readonly AllowlistEntry[] = [
  {
    file: "src/lib/agent/languages/libredbkv/adapter.ts",
    modules: ["embedded/libredb-command.ts"],
  },
  {
    file: "src/lib/db/connection-string/index.ts",
    modules: ["sql/postgres-connection-string.ts"],
  },
  {
    file: "src/lib/db/driver-errors/index.ts",
    modules: ["sql/postgres-driver-errors.ts"],
  },
  {
    file: "src/lib/db/editor-language/index.ts",
    modules: ["embedded/libredb-editor-language.ts"],
  },
  {
    file: "src/lib/db/engine-catalog/legacy-engine-facets.generated.ts",
    modules: ["embedded/libredb-engine-facets.ts", "sql/postgres-engine-facets.ts"],
  },
  {
    file: "src/lib/db/engine-catalog/legacy-providers.generated.ts",
    modules: ["embedded/libredb.ts", "sql/postgres.ts"],
  },
  {
    file: "src/lib/db/operations/libredbkv-admission.ts",
    modules: ["embedded/libredb-command.ts"],
  },
  {
    file: "src/lib/db/query-generators/index.ts",
    modules: ["embedded/libredb-generators.ts"],
  },
  {
    file: "src/lib/db/sql-grammar/index.ts",
    modules: ["sql/postgres-sql-grammar.ts"],
  },
  {
    file: "src/lib/db/sql-writing/index.ts",
    modules: ["sql/postgres-typed-literals.ts"],
  },
];
