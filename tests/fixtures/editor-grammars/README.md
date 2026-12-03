# Editor grammars stated as data

The editor grammars of engines whose legacy editor language is a tokens provider over the engine's own lexer, written as `editor.language.tokenizerData`, the data each engine's switch states in its manifest.

- `etcd.json` is the grammar, in the shape of the SDK's `EditorTokenizer`.
- `etcd-differences.json` is the grammar's difference list: every run of code units the grammar draws differently from the legacy lexer-driven language over the engine's corpus.

Oxia's grammar left this directory with its switch: it is its provider package's manifest (`packages/provider-oxia/libredb-provider.json`, `editor.language.tokenizerData`), with its difference list and its comparison in the package (`packages/provider-oxia/tests/fixtures/editor-grammars/` and `packages/provider-oxia/tests/unit/grammar.test.ts`).

The grammar is written from the legacy lexer's rules (src/lib/db/providers/keyvalue/etcd/lexer.ts), within the schema's bounds of 12 states and 24 rules a state.
The data form has no include, so the rules a state shares with another are repeated in each.

The difference list has two members.
`classes` explains each kind of difference: what the lexer draws (`lexer`), what the grammar draws (`grammar`), why (`why`), and what the first tokenizer contract lacks to remove it (`removedBy`: `lookahead`, `more states`, `word text across lines`, or `none` where the class is the legacy lexer's own limit).
`rows` are the measured output of the comparison, in corpus order, each naming its class and quoting its text whole, so a reviewer reads each row in place.

No class can touch what runs or what asks: the parser, the confirmation gate and the agent read the text through the lexer, which stays the package's server-side code, and the grammar only colours the editor's text.

The comparison is tests/unit/editor/etcd-declared-grammar.test.ts, through the real Monaco editor (tests/helpers/monaco-oracle.ts); tests/helpers/grammar-differences.ts reads and checks the lists.

To update the list after a change to the grammar, the lexer or the corpus, run the test and read the rows its failure prints.
Then change the grammar, or add each new row under the class that explains it, and remove each row that no longer differs.
A row no class explains needs a new class with its reason.
