# Editor Documentation

Reference docs for LibreDB Studio's SQL editor (Monaco-based) and the query
execution pipeline behind it.

| Doc | Covers |
|-----|--------|
| [Monaco Performance](monaco-performance.md) | Editor responsiveness — uncontrolled component pattern, memoized schema props, completion caching, one-CTE schema fetch. A historical record of one optimization pass; passages about since-deleted code are marked as such |
| [SQL Alias Completion](sql-alias-completion.md) | Context-aware autocompletion with table-alias resolution (`FROM`/`JOIN`/CTE), the completion provider, and the alias extractor |
| [Query Optimization](query-optimization.md) | Query pagination, silent auto-limiting, Load More, result-level signals (engine warnings, declared column types), background `EXPLAIN`, and performance insights |

## Asset loading

Monaco is served from studio's own origin, never a CDN — `bun run dev` / `bun run build` stage
`node_modules/monaco-editor/min/vs` into `public/monaco/vs` (`scripts/copy-monaco.mjs`) and
`src/lib/editor/monaco-loader.ts` points `@monaco-editor/react`'s AMD loader at that path,
replacing its `cdn.jsdelivr.net` default. The workspace therefore issues zero off-origin
requests and works air-gapped (`e2e/offline-editor.spec.ts` asserts exactly that).

Deployments that serve the bundle elsewhere — a sub-path mount, or platform embedding the npm
package, which does not ship `public/` — set `NEXT_PUBLIC_MONACO_VS_PATH`.

## Source map

| Area | Source |
|------|--------|
| Editor component | `src/components/QueryEditor.tsx` |
| Monaco loader config | `src/lib/editor/monaco-loader.ts` |
| Asset staging | `scripts/copy-monaco.mjs` |
| Completion provider | `src/lib/editor/sql-completions.ts` |
| Tab type / language ladder | `src/lib/editor/tab-language.ts` |
| Dialect editor registry (each tab type's Monaco language) | `src/lib/editor/dialect-editors.ts`, projected from the declarations' `editor.language` into `src/lib/db/engine-catalog/query-editor.generated.ts` |
| Editor language registry (each language's registration, completion, formatter and accent) | `src/lib/db/editor-language/index.ts`, one `editor-language.ts` code row beside each owning provider, composed with the accent and console the declarations' `editor.language` states, or a console the declaration states as data (`editor.language.consoleData`, read by `src/lib/db/editor-language/declared-console.ts`); a served package engine's console stated as data registers from its catalog entry; a console stated as data formats with the console formatter where a route of it takes a body, and has no formatter where none does; a served package engine's tokenizer stated as data (`editor.language.tokenizerData`) registers from its catalog entry under its Monaco id through `src/lib/editor/tokenizer-language.ts`, run by the SDK's tokenizer entry |
| Monaco's own language ids (which a language stated as data may not take) | `src/lib/editor/monaco-languages.generated.ts`, written by `bun run editor:languages` (`scripts/generate-monaco-languages.ts`) |
| Query dialect registry (each dialect's tab type) | `src/lib/db/query-dialects.ts`, projected from the declarations' `editor.dialect` into `src/lib/db/engine-catalog/query-editor.generated.ts`; the row menus, the result export and the query generators read a dialect's row from the engine's catalog entry (`client.editor.dialect`) |
| Non-SQL command languages | `src/lib/db/providers/embedded/libredb-editor-syntax.ts`, `src/lib/db/providers/keyvalue/redis-editor-syntax.ts`, `src/lib/db/providers/keyvalue/etcd/editor-syntax.ts`, `src/lib/db/providers/keyvalue/oxia/editor-syntax.ts`, `src/lib/db/providers/objectstore/s3/editor-syntax.ts`, `src/lib/db/providers/platform/kubernetes/editor-syntax.ts` |
| PromQL language | `src/lib/db/providers/timeseries/prometheus/editor-syntax.ts` |
| Alias extraction | `src/lib/sql/alias-extractor.ts` |
| Query limiting | `src/lib/db/utils/query-limiter.ts` |
| Visual EXPLAIN | `src/components/VisualExplain.tsx` |
