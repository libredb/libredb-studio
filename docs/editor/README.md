# The query editor

How the editor completes, what Run sends, how a result is bounded and paged, when a statement asks before it runs, and where Monaco is loaded from.
Every rule below reads the connected engine's record from the catalog: no editor code names an engine.

## Languages

A query tab renders in the Monaco language its engine's catalog entry states for the tab type (`src/lib/editor/tab-language.ts`).
The editor language registry, `src/lib/db/editor-language/`, holds each language's registration, completion, formatter and accent.
An engine whose language is not SQL states it as data in its manifest's `editor.language`:

- a tokenizer (`tokenizerData`) is registered by `src/lib/editor/tokenizer-language.ts` and run by the SDK's tokenizer, one line at a time with a step budget;
- a console (`consoleData`) is registered by `src/lib/editor/console-language.ts`, which tokenizes with the console's own lexer and completes its routes;
- a completion table (`completionData`) is answered by the SDK's interpreter through `src/lib/editor/declared-completions.ts`.

A language stated as data may not take an id Monaco registers itself; that list is `src/lib/editor/monaco-languages.generated.ts`, written by `bun run editor:languages`.

## SQL completion

`registerSQLCompletionProvider` in `src/lib/editor/sql-completions.ts` offers keywords, functions, snippets, tables and columns.
Keywords and functions are the shared lists plus the words the engine's grammar row adds.
Tables and columns come from the schema the editor already holds for the connection; completion sends no request.
Code is found by the engine's grammar, so nothing inside a string or a comment is completed.
`src/lib/sql/alias-extractor.ts` reads the aliases a statement declares, and `src/lib/editor/sql-scope.ts` reads what its FROM, JOIN, INTO, UPDATE and USING positions name, so `o.` after `FROM orders o` offers the columns of `orders`.
Neither is a parser: a source they cannot read is left out rather than guessed.
A name is quoted the way the engine quotes it, and a qualified name is written whole where the engine spells its container segments itself.

## What Run sends

`src/lib/sql/run-target.ts` decides the text: a non-blank selection, else the statement under the caret, else the whole text.
The web editor, the VS Code extension and `POST /api/db/statement/analyze` call the same rule, so they never disagree about which statement runs.
Statements are split under the engine's grammar by the SDK's splitter (`@libredb/provider-sdk/sql`, re-exported by `src/lib/sql/statement-splitter.ts`), so Studio and a provider package split a text the same way.

## Row bounds and paging

A read is bounded before it is sent: `DEFAULT_QUERY_LIMIT` is 500 rows, and Load all raises the bound to `MAX_UNLIMITED_ROWS`, 100,000, after a warning (`src/lib/db/utils/query-limiter.ts`).
Where an engine's record declares paging, Studio writes the bound into the SELECT under the engine's grammar (`prepareHostPage` in `src/lib/db/host-paging.ts`); a statement with its own bound, more than one statement, or anything that is not a SELECT is sent as written.
An engine that declares no paging bounds the page in its own session.
The statement that runs asks for one row past the page (`src/lib/api/page-probe.ts`), and that extra row, never shown, is what says a next page exists.
The grid offers the next page only when all three hold (`pageOfferFor` in `src/components/results-grid/page-offer.ts`): the engine declares result pagination, the route says another page exists, and the result was not hydrated from an agent run.
A statement Studio did not bound is never sent with an offset: the host refuses that request before anything is sent.
A page that fails keeps the rows already shown, and the toast says only the next page did not arrive.

## Confirmations

A statement asks before it runs when its own keyword changes or removes rows, drops objects or changes access (`src/lib/sql/dangerous-query.ts`), or when it matches a confirmation form the engine's grammar row declares (`src/lib/sql/confirm-forms.ts`, read through the SDK).
On a connection whose environment is `production` the person types the connection's name to confirm, and a connection with no name is refused (`escalatedAsk` and `confirmationVerdict` in `src/lib/editor/statement-analysis.ts`).
An engine's own confirmation reader can ask for a text to type instead, such as the key a statement reaches.
The safety dialog (`src/components/QuerySafetyDialog.tsx`) can ask the configured model to assess the statement; with no model it still confirms, with a plain warning.
Proceed, an EXPLAIN, a later page and playground mode skip the gate.
A confirmation runs only on the connection it was raised on: if the connection shown changes while the dialog is open, nothing is sent (`src/lib/confirmation-connection.ts`).
`analyzeStatement` composes the target, the refusal and the confirmation in the editor's order, so a caller outside the browser gets the editor's answer.

## Asset loading

Monaco is served from Studio's own origin, never from a CDN.
`scripts/copy-monaco.mjs` stages `node_modules/monaco-editor/min/vs` into `public/monaco/vs` in `bun dev`, `bun run build` and the Dockerfile, and `src/lib/editor/monaco-loader.ts` points the loader of `@monaco-editor/react` at it.
So the editor works with no internet access, which `e2e/offline-editor.spec.ts` checks.
A deployment that serves the bundle elsewhere, such as an application embedding the npm package, which ships no `public/`, sets `NEXT_PUBLIC_MONACO_VS_PATH`.
Both editor themes are defined once in `src/lib/editor/monaco-theme.ts`, so every Monaco mount looks the same.

## Source map

| Area | Source |
|---|---|
| Editor component | `src/components/QueryEditor.tsx` |
| Running a query, paging, confirmations | `src/hooks/use-query-execution.ts` |
| Statement analysis | `src/lib/editor/statement-analysis.ts` |
| SQL completion | `src/lib/editor/sql-completions.ts`, `src/lib/editor/sql-scope.ts`, `src/lib/sql/alias-extractor.ts` |
| Languages stated as data | `src/lib/editor/tokenizer-language.ts`, `src/lib/editor/console-language.ts`, `src/lib/editor/declared-completions.ts` |
| Editor language registry | `src/lib/db/editor-language/` |
| Row bounds | `src/lib/db/utils/query-limiter.ts`, `src/lib/db/host-paging.ts` |
| Next page | `src/components/results-grid/page-offer.ts`, `src/lib/results/append-page.ts` |
| Visual EXPLAIN | `src/components/VisualExplain.tsx` |
| Monaco loading | `src/lib/editor/monaco-loader.ts`, `scripts/copy-monaco.mjs` |
