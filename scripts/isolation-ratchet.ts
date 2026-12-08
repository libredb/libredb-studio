#!/usr/bin/env bun
/**
 * The isolation ratchet: counters of provider knowledge in Studio's core, in its non-engine packages, of the grant
 * register's legacy rows, of the parity ledger's open gaps, of core source files named after an engine, of contract
 * members only one shipped engine or package states and of required members stamped at their none value that no review
 * has classified, that may only fall, and of engines in packages that may only rise (issues #2514, #2580, #2777, #2778
 * and #3247).
 * Every `packages/` directory is classified, so none holds engine knowledge no counter counts.
 * `tests/unit/isolation-ratchet.test.ts` measures the working tree and holds it to the committed baseline
 * `tests/unit/isolation-ratchet.baseline.json`, so a change that adds engine knowledge to core fails, and a change
 * that removes some fails too until it regenerates the baseline, so an improvement can never be undone silently.
 *
 * Run: bun scripts/isolation-ratchet.ts [--write | --parity]
 * With no argument it prints every counter, gate and report-only, one per line, then each report id list as one JSON
 * array token, then the files of each legacy-or-package fork counter as one JSON object token, then three JSON object
 * tokens for review: `report contract.singleConsumerMembers.consumers`, each single-consumer member to the engine or
 * package stating it, `report contract.secondConsumerPending.members`, each member a `SECOND_CONSUMER_PENDING` entry
 * excuses to the one stating it now, and `report contract.branchForms.consumers`, each branch form member to the
 * sorted engines or packages stating it. The report counter `contract.singleConsumerMembers.raw` counts the
 * single-consumer members before any pending entry excuses one: the gate plus the excused members.
 * `--write` (as `bun run isolation:baseline`) writes the baseline, and refuses, writing nothing, when an exception, a
 * path exception, a pending second consumer, a stamped member entry, a never-converted segment or a non-engine package
 * entry is stale, when a stamped member has no entry, when a `packages/` directory is unclassified, when the parity
 * ledger has a refused row, or when any gate counter is worse than the committed baseline: the command never raises a
 * gate counter, except `parity.openGaps` by new open gaps the ledger's rule admits (below). It writes when no baseline
 * exists yet.
 * `--parity` prints the parity ledger's open gaps for the lead: `parity open gaps <n>`, then for each closing item, in
 * text order, `closing <item>: <count>` followed by its open rows in id order, `  <id> <kind>, opened by <pr>`; a
 * ledger with a refused row prints the refusals to the error stream instead and exits 1.
 * A baseline that does not parse is refused by `--write` too, so a change that adds or removes a counter, or changes
 * what one counts, deletes the file and regenerates it, which review sees as a whole-file rewrite; its commit body
 * shows that only the counters and lists it names moved.
 *
 * The measurement is a pure function over a file list and a reader. It reads files and starts nothing.
 *
 * Definitions:
 * - Files: `git ls-files -z --cached --others --exclude-standard`, deduplicated, kept only when the path exists on
 *   disk, sorted. Ignored files never count, so every checkout of one commit measures the same.
 * - Engine packages: every `packages/provider-<name>/` directory except those `NON_ENGINE_PACKAGES` lists. Each
 *   `NON_ENGINE_PACKAGES` entry must name an existing directory.
 * - Packaged engine ids: every `engines[].id` of every engine package's manifest
 *   `packages/provider-<name>/libredb-provider.json`, read in every tree, the one source of the engines a package
 *   serves, so one package may serve several and the directory name is no engine id of its own. An engine package
 *   with no manifest, a manifest that is not a JSON object, whose `engines` is not an array or whose engine has no
 *   string `id`, and an id two manifests state are refused by name, thrown.
 * - Engine ids: the base name of every `.json` file under `src/lib/db/engine-declarations/`, plus every packaged
 *   engine id, so an id survives its move into a package.
 * - A line names an engine when it holds an id as a whole quoted literal (`"id"`, `'id'` or a backtick pair, the same
 *   quote on both sides), or as an object key: the id at line start or after whitespace, `{`, `,` or `;`, then an
 *   optional `?`, optional whitespace and `:`. Comments and string contents count. Matching is case-sensitive: an id
 *   is an exact string, and a display label such as "Kafka" is not the id.
 * - Core source: files under `src/`, `bin/`, `scripts/` and `vscode-extension/src/` ending in `.ts`, `.tsx`, `.js`,
 *   `.jsx`, `.mjs`, `.cjs`, `.mts` or `.cts`, outside `src/lib/db/providers/` (counted as legacy provider files) and
 *   `packages/`, except this script: its exception list quotes the excepted lines, so counting it would keep those ids
 *   named in core for as long as the list exists.
 * - Generated: a core source file whose base name holds `.generated.`. It counts toward no hand-written counter, and
 *   toward generated lines unless it is a statement language module.
 * - Statement language modules: every file, of any extension, under `src/lib/languages/`; every file in a
 *   subdirectory of `src/lib/agent/languages/`, its `engines/` included; every `src/lib/db/operations/<name>-admission.ts`
 *   directly in that directory, matched by file name, so an engine-neutral module there must be named otherwise. A
 *   hand-written one stays hand-written core for the engine naming counters.
 * - Non-engine package files: every file, of any extension, under `packages/<directory>/` for each
 *   `NON_ENGINE_PACKAGES` entry, except those under that directory's `tests/`. No exception applies to them.
 * - Grant register files: every file, of any extension, under `packages/grant-register/`
 *   (`GRANT_REGISTER_DIRECTORY`), except those under its `tests/`. No exception applies to them.
 * - Grant register rows: when the tree holds any grant register file, the rows of `GRANT_REGISTER_FILE`, read as JSON.
 *   A missing file, text that is not JSON, a value that is not an array, a row that is not an object with a string
 *   `engine`, a row whose `reasons` is present and not an object, a row whose `grants` is not an object, or a row whose
 *   `grants.statementLanguage` is neither a string nor null is refused by name: a register the ratchet cannot read
 *   never counts as zero rows, and a row it cannot read never counts as granting no language. A tree with no grant
 *   register file has no rows.
 *   A legacy row holds an own `legacy` member, whatever its value; a review note is a member of a row's `reasons`, legacy
 *   or package row alike.
 * - Single-engine statement languages: the string `grants.statementLanguage` values of the register's rows, each kept
 *   when the rows granting it name exactly one distinct `engine`. A line names one by the engine naming rule above,
 *   over these ids.
 * - Unclassified: a directory `packages/<directory>/` holding a file that is neither an engine package
 *   (`provider-<id>`), a `NON_ENGINE_PACKAGES` entry nor the grant register, so no counter would count it. A file
 *   directly under `packages/`, such as its README, is no directory and is passed over.
 * - Lines of a file: the number of newlines, plus one when the text is non-empty and does not end with one.
 * - Exceptions: `EXCEPTIONS`, a closed list of reviewed lines that name an id but carry no engine knowledge, each with
 *   its file, its ids, the exact trimmed text of the line and the reason. The kinds are: a `STORAGE_PROVIDER` value
 *   (`postgres`, `sqlite`) in a file under `src/lib/storage/` or in the two that read the storage setting; the product
 *   name `libredb` where it is not the engine; the deployment platform `kubernetes`; the agent run ledger's backend; the
 *   governance source's store; the sample values of the published governance contract; the overview card's preview
 *   list, the one registry the branch guard allows; the tab type Studio stores for the JSON query language; and the VS
 *   Code channel's packing policy. The exceptions test holds this closed table. An entry removes only its ids, only
 *   from lines of its file whose trimmed text equals its text, and only from the hand-written core naming counters;
 *   any other id on that line still counts. An entry that matches no line naming each of its ids is stale and fails.
 *   Lines are matched by text, not by number, so an entry never goes stale silently when the file around it moves.
 * - Core files with an engine in their path: the core source files, generated modules included, with an engine id as a
 *   path segment (defined below), less those `PATH_EXCEPTIONS` lists. A path exception is a reviewed file whose path
 *   names an engine id and that carries no engine knowledge: a storage backend (`STORAGE_PROVIDER`), the governance
 *   source's store, the product's name, or the deployment platform's name. An entry whose file is not a core source file of the tree, whose path holds
 *   no engine id, or that repeats an earlier entry's file is stale and fails. A renamed engine-named core file is a new
 *   file, refused even at an unchanged count.
 * - Shipped engines, read only when the tree holds `LANGUAGE_SCHEMA_FILE` (a tree without it has no contract member
 *   and reads no pending entry, no stamped member entry and no never-converted segment): every engine declaration, its
 *   id its file's base name, and every engine of every engine package's
 *   `packages/provider-<name>/libredb-provider.json` (`engines[]`, its id its `id`). A legacy engine's instance is its
 *   declaration with its legacy grant register row's `grants` and `reasons` as its `grants` member (the `engineGrant`
 *   form), whenever the tree holds the register. A declaration or manifest that is not a JSON object, an engine package
 *   with no manifest, a manifest whose `engines` is not an array or whose engine has no string `id`, an id stated
 *   twice, a `connection.fields` present and not an array of strings, a declaration with its own `grants` while the
 *   register holds its legacy row, and a declaration with no legacy row while the tree holds the register are refused
 *   by name, thrown: a contract the ratchet cannot read never counts as fewer members.
 * - Contract members: the manifest schema walked from its root through `$ref`, `properties`, `items`, `oneOf`, `anyOf`
 *   and a schema-valued `additionalProperties`. A member is named by its instance path: property names joined by `.`,
 *   `[]` for an array's items and `{}` for a map's values, so `calls.console.execute.sessions`; a field name member is
 *   `engines[].connection.fields=<name>`, and a branch form member `<path>|<discriminator>`. The members are each name
 *   of every string enum the walk reaches at `engines[].connection.fields[]`, its consumers the engines whose
 *   `connection.fields` hold it; each optional member (a property some node leaves out of its `required`), each
 *   nullable member (a `oneOf` or `anyOf` of exactly one form and `{ "type": "null" }`, counted once with the member
 *   of its path) and each required member with a none value (below), its consumers the engines stating it for a
 *   member under `engines[].`, the packages stating it for any other; and each branch form, every other branch but a
 *   null one of a `oneOf` or `anyOf` the walk reaches outside `engines[].connection.fields[]`, its consumers the engines or packages, by the same rule, holding at its
 *   path a value the branch accepts. A branch form's discriminator is the `const` of its `properties.kind`, read on the
 *   branch and through its `$ref` chain, else the definition its `$ref` names, else `#<index>`; a node one of whose
 *   branches references `#/$defs/declaredFieldName` only admits an engine's own name beside a core one, so it holds no
 *   branch form and the walk follows its other branches only, at the connection's fields and at each dialog list's
 *   field alike. Whether a branch accepts a value is the validator's answer: the schema compiled with ajv's 2020-12
 *   entry in strict mode, as `compileManifestValidator` compiles it, and each branch as a reference into it by its JSON
 *   Pointer under the schema's `$id`. A member is counted by what its consumers state, not by its spelling (#3247),
 *   so making a required member optional, its none value refused by its shape and left out where the engine has none,
 *   never moves the count. Stating is holding the member at least once with a value other than its none value. An
 *   optional or nullable member's none value is null (its absence, or an explicit null), so `"not-offered"`, `false`
 *   and `[]` state it; on this reading the tri-state `objects.declaresForeignKeys`, whose `false` is a claim, keeps its
 *   43 consumers, where a reading of `false` as its none value would leave 8. A required member's none value is read
 *   among null, `false` and `[]` from what each schema the walk reaches at its path admits, as the validator answers:
 *   null when every one admits null, whatever else it admits; else the one value every one admits alone. A required
 *   member with no such value (a string, number, enum or object, one admitting `false` and `[]` but not null, or one
 *   whose schemas admit different values, as the two branches of the SSH tunnel's `offered` do) is no path member;
 *   `0`, `""` and `{}` are values, never none. What this shape-based reading cannot see: a member every holder but one
 *   states at its none value, where the lone engine at the none value is the one with nothing to say and the gate
 *   counts the others as consumers; a required enum with a word meaning none; and a member stamped `""` or `0`. The
 *   walk refuses by name a recursive definition, a reference not of the form
 *   `#/$defs/<name>` or naming no member, a node holding an applicator keyword it does not read (`UNREAD_KEYWORDS`),
 *   two branches of one node with one name, two `oneOf` or `anyOf` nodes at one path, a declared name branch beside a
 *   branch that is not a reference alone, a schema it never reaches
 *   `engines[]` or `engines[].connection.fields[]` in (a schema change that moves either updates the walk in the same
 *   pull request), a node at `engines[].connection.fields[]`, a `oneOf` or `anyOf` branch included, holding no string
 *   enum and no `$ref`, `oneOf` or `anyOf` it follows to nodes that do, a schema holding a branch form with no string
 *   `$id` or that ajv refuses to compile, and a stated value no branch of its node accepts or that two branches of a
 *   `oneOf` accept, so a declaration or manifest the schema does not admit never counts as fewer members.
 * - Pending second consumers: `SECOND_CONSUMER_PENDING`, a closed list of reviewed claims `{ member, engines, reason }`
 *   that a single-consumer member gains its second consumer when the named engines state it: a legacy engine whose
 *   legacy code holds the same fact, named in `reason`, or an engine a provider package serves that does not state the
 *   member yet, whose `reason` cites the open GitHub issue for that engine's statement of it as `#<number>` (the
 *   ratchet reads the reference's form only; review holds the issue to be open and about that engine). An entry
 *   excuses its member while it has one consumer. It is stale and fails, excusing nothing, when its member does not
 *   have exactly one consumer, when it names no engine, an id that is no shipped engine, an engine a provider package
 *   serves that states the member (no second consumer to wait for) or whose statement `reason` cites no issue for, or
 *   the legacy engine that is its member's one consumer (so no second consumer), or when it repeats an earlier entry's
 *   member.
 * - Stamped members (#3247, widened by #3252): a required contract member with a none value that at least one shipped
 *   engine or package holds only at its none value, however many state it (a holder holds it at least once at any
 *   value, so a member under an optional parent counts the engines holding the parent): the shape of a fact some
 *   engines need, made required and stamped at its none value on the others, where the optional-fact rule in
 *   `$defs/engineDeclaration`'s description would leave it out.
 *   Each one outside the never-converted segments that no `STAMPED_MEMBERS` entry names is refused by name, collected
 *   in `Measurement.stamped`, so it fails the working tree test and `--write`.
 * - Never-converted segments: `NEVER_CONVERTED_SEGMENTS`, a closed list of parts of the engine declaration, each with
 *   its reason, whose stamped required members need no `STAMPED_MEMBERS` entry, since each segment is held by its own
 *   review: a member a grant may leave out is read at its none, and each grant member still required has a none that
 *   loosens what the row grants, or no restrictive value; and a member of the SQL grammar, the statement language data
 *   or the console data is part of the text a grant's digest reviews, so a member added or converted there restates
 *   every grant's digest in a commit a reviewer reads. A member is under a segment when it equals it or continues it
 *   with `.`, `[]` or `{}`.
 *   A segment that is no member the contract member walk reaches is stale and fails.
 * - Stamped member entries: `STAMPED_MEMBERS`, a closed list of reviewed verdicts `{ member, fails, probe, reason }`,
 *   sorted by member. `fails` names the test of the rule the member fails (`one spelling`, `direction` or `history`),
 *   and `probe` the test, by file and title, that shows it; or `fails` is `unclassified`, with no probe, for a member
 *   stamped when the rule was adopted and not yet read against it. An entry may name any required member with a none
 *   value, so a verdict on a member one engine alone holds, or every holder states, has a home. It is stale and fails
 *   when its member is no required member with a none value, when it lies under a never-converted segment, when it
 *   repeats an earlier entry's member, when its reason is empty, when an unclassified entry names a probe, and when a
 *   classified entry names none, or a probe file that is not test code under a test root or a package's `tests/`, that
 *   the tree does not hold, or that holds the title as no whole quoted literal (the parity ledger's `heldBy` rule).
 * - The parity ledger: `PARITY_LEDGER_FILE`, hand-edited, read as JSON whenever the tree holds it; a tree without it
 *   has no rows. It lists every surface an engine moved into a provider package lost against its legacy row. Its
 *   members are exactly `//` (the rule, a list of sentences), `surfaces` (each surface id with one sentence saying what
 *   it is and where its legacy answer is read), `gaps` and `answerChanges`. A gap row is exactly `{ id, engine,
 *   surface, kind, openedBy, foundIn, legacy, now, closingItem, state, closedBy, heldBy }`, every member a string but
 *   `foundIn` and `closedBy` (a string or null) and `heldBy` (null or exactly `{ file, test }`); an answer change row,
 *   an answer that changed without losing a surface and counted by nothing, is exactly `{ id, engine, surface,
 *   openedBy, legacy, now, why }`, every member a string. Text that is not JSON or a ledger or row not of this shape is
 *   refused by name, thrown, so a ledger the ratchet cannot read never counts as no gaps.
 *   A row of the right shape is refused by name, the refusal collected in `Measurement.parity.refusals` in row order,
 *   when: its surface is not a key of `surfaces` (gaps); its engine is not one a provider package of the tree serves;
 *   its id is not `<engine>/<surface>` or repeats an earlier row's; its kind is neither `switch` nor `found`, a found
 *   row has no `foundIn` or a switch row has one; its state is neither `open` nor `closed`; its `openedBy`, or a set
 *   `closedBy`, is not `#<number>`; its `closingItem` is empty; an open row has a `closedBy` or a `heldBy`; a closed
 *   row has no `closedBy` or no `heldBy`, or its `heldBy.file` is not test code under a test root or a package's
 *   `tests/` (so neither the ledger nor a source file holding the title as a string can hold a row), is not in the
 *   tree, or does not hold `heldBy.test` as a whole quoted literal (`"title"`, `'title'` or a backtick pair), so a
 *   `test.each` title with a placeholder cannot hold a row, and a deleted test is caught on every run; its `legacy`
 *   names no `<path>@<sha>`; an answer change has an empty member. A ledger with a refused row fails the working tree test, `--write` and `--parity`.
 *   The rule, also the ledger's own `//`: a switch opens no gap on a user-visible surface unless its closing item is in
 *   the same milestone and named in the row; a gap found on an engine already moved enters as kind `found` with
 *   `foundIn`, in a pull request that adds ledger rows and nothing else, its baseline regenerated upward there; closing
 *   a gap is a pull request whose test is the row's `heldBy`; a row never leaves the ledger, it closes; a new surface
 *   joins `surfaces` in the pull request that finds it; the ledger is deleted when the program ends with every row
 *   closed, when both parity id lists are empty.
 *
 * Gate counters, in the baseline (all only fall, except engines in packages, which only rises):
 * - `enginesInPackages`: the packaged engine ids.
 * - `coreHandwritten.distinctEngineIds`, `.filesNamingAnEngine`, `.linesNamingAnEngine`: hand-written core source,
 *   after the exceptions.
 * - `coreHandwritten.linesNamingASingleEngineLanguage`: lines naming a single-engine statement language in hand-written
 *   core source outside the statement language modules, so language code relocated into another core module that names
 *   its language raises a gate. No exception applies.
 * - `coreGenerated.lines`: lines of generated core source outside the statement language modules.
 * - `statementLanguages.lines`: lines of the statement language modules.
 * - `legacyProviders.files`: every file under `src/lib/db/providers/`, none since the legacy providers' deletion in
 *   M18a (#3204); the counter stays as the guard against a return.
 * - `agentLanguages.filesInLanguageDirs`: every file in a subdirectory of `src/lib/agent/languages/`.
 * - `languages.files`: every file under `src/lib/languages/`.
 * - `engineDeclarations.files`: every `.json` file under `src/lib/db/engine-declarations/`, none since that directory's
 *   deletion in M18a (#3204); the counter stays as the guard against a return.
 * - `providerDocsInCore`: every `docs/providers/<id>.md` whose `<id>` is an engine id.
 * - `providerIntegrationTestsInCore`: every `tests/integration/db/<name>-provider.test.ts`.
 * - `inwardImportPairs`: the module count over `INWARD_IMPORTS`
 *   (tests/unit/lib/db/provider-imports/inward-allowlist.ts), which `provider-imports.test.ts` holds equal to the tree.
 * - `engineKeyedTypePositions`: in hand-written core source, every `Record<`, `Map<`, `ReadonlyMap<` or `WeakMap<`
 *   whose first type argument is `DatabaseType`, and every mapped type `[K in DatabaseType]`, either optionally inside
 *   `Exclude<` or `Extract<`, across line breaks. A list such as `readonly DatabaseType[]` is not a key.
 *   `DatabaseType`, the union of engine ids core once published, was deleted in M18a (#3204); the counter stays as the
 *   guard against a return.
 * - `nonEnginePackages.linesNamingAnEngine`: lines naming an engine in non-engine package files.
 * - `grantRegister.legacyRows`: the grant register's legacy rows. A legacy row was deleted as its engine moved into a
 *   package, and the legacy adapter's deletion in M18a (#3204) left none, so the counter is 0 and stays as the guard
 *   against a return. A package row counts toward no gate counter.
 * - `parity.openGaps`: the parity ledger's gap rows in state `open`.
 * - `coreSource.filesWithEngineInPath`: the core files with an engine in their path, after the path exceptions.
 * - `contract.singleConsumerMembers`: the contract members exactly one shipped engine or package states, less those a
 *   pending second consumer excuses; branch forms, nullable members (#2942) and required members with a none value
 *   (#3247) among them. A new optional fact one engine states raises it: when a named engine, in the tree or planned
 *   under an open issue, will state it too, a `SECOND_CONSUMER_PENDING` entry excuses it; otherwise the baseline is
 *   regenerated in review, the commit and pull request bodies naming the member and why the contract needs it.
 * - `contract.unclassifiedStampedMembers`: the `STAMPED_MEMBERS` entries that are `unclassified` and not stale, so a
 *   new unclassified entry is refused, and classifying one, or making its member optional, is an improvement.
 * - `contract.smallestEngineMembers`: the members the one engine of the SDK's smallest valid manifest
 *   (`SMALLEST_MANIFEST_FILE`) states, nested members included, each name once: the members an engine that offers
 *   nothing optional must state, which packages/provider-sdk/tests/manifest/smallest-manifest.test.ts holds equal to the
 *   schema's closure. Making a member optional takes it out of the file and is an improvement; a new required member
 *   enters the file and is refused. A tree without the file counts none.
 * - `legacyForks.offersLegacyProvider`, `.legacyProviderType`, `.legacyConnection`, `.providerForm`: the
 *   legacy-or-package forks of hand-written core source, defined below.
 * The baseline also lists the ids behind three id counters, `coreHandwritten.engineIdsNamed`, `enginesInPackages.ids`
 * and `nonEnginePackages.engineIdsNamed`: an id named in core or in a non-engine package that the baseline does not
 * list is refused even when the count is unchanged, and a packaged engine id no provider package serves now is refused.
 * It lists the files and members behind the four gates above the forks, `coreSource.filesWithEngineInPathList`,
 * `contract.singleConsumerMemberNames`, `contract.unclassifiedStampedMemberNames` and
 * `contract.smallestEngineMemberNames`: a file or member the baseline does not list is refused even at an unchanged
 * count, and one that is gone is an improvement to take in.
 * It lists the parity ledger's open and closed gap ids too, `parity.openGapIds` and `parity.closedGapIds`: a new open
 * id is refused, an open id now closed is an improvement to take in, an open id that is neither open nor closed now
 * left the ledger without being closed and is refused, and a closed id that is no longer a closed row is refused.
 * Admission: a new open id is admitted, a finding of kind `admitted` that `--write` takes in, when its row is not closed
 * in the baseline and either it is a `found` row and nothing outside the parity counters and lists moved (the ratchet's
 * reading of a pull request that adds ledger rows and nothing else; review holds the files no counter counts), or it
 * is a `switch` row whose engine a provider package serves now and did not in the baseline (the pull request that
 * first packages it). A rise of `parity.openGaps` whose new open ids are all admitted is admitted too. The comparison admits
 * only when it is given the measurement's open rows (`Measurement.parity.openRows`); without them it admits nothing.
 *
 * Line gates, `LINE_GATES`: every generated core module and every statement language module is counted by exactly one
 * of `coreGenerated.lines` and `statementLanguages.lines`, never both and never neither, so the projection of declared
 * language data counts with its language and not as generated lines. A hand-written core module outside the statement
 * language modules is counted by no line gate; its engine knowledge is counted by the naming gates.
 *
 * Report counters, printed and compared in no direction: the engine id count, generated core files, lines of the legacy
 * provider, agent language and languages files and of the declarations, and over test code (`tests/`, `e2e/`,
 * `vscode-extension/test/`) the files and lines naming an engine (no exceptions), plus the test code and fixture files
 * under `tests/` and `e2e/` with an engine id as a path segment. Over the grant register, which Studio's repository
 * keeps for every engine, packaged ones included: the lines naming an engine in its files
 * (`grantRegister.linesNamingAnEngine`), with the ids they name printed as the report id list
 * `grantRegister.engineIdsNamed`, and its files' lines, UTF-8 bytes and review notes (`grantRegister.lines`, `.bytes`,
 * `.reviewNotes`), so a relocation of engine knowledge into the register shows by size.
 * The language machinery report, `statementLanguages.machineryLines`, shows whether serving statement languages declared
 * as data grows a second home for engine knowledge: the lines of the engine-neutral modules that serve them
 * (`LANGUAGE_MACHINERY_MODULES`, none of them a statement language module) plus the lines of the SDK's statement
 * language definitions, every `$defs` member of `LANGUAGE_SCHEMA_FILE` reachable through `$ref` from
 * `$defs.engineDeclaration.properties.statementLanguageData`, each counted once as printed by `JSON.stringify` at
 * indent 2, so the schema file's own layout does not move it. Every such reference must be `#/$defs/<name>` naming a
 * member. A tree holding none of the nine files reports 0; a tree holding some but not all of them, a schema that is
 * not JSON or has no such root, or a reference of another form or naming no member is refused by name.
 * An id is a path segment when it is bounded on each side by the path's start or end or by one of `/`, `_`, `.` or `-`,
 * matched case-sensitively.
 *
 * The legacy-or-package forks (#2671), `LEGACY_FORKS`: the lines of hand-written core source (the files the naming
 * gates count) that branch on whether a record is served by a legacy provider or by a package. Each counter is the
 * number of lines holding its pattern anywhere, comments and string contents included, matched case-sensitively:
 * `legacyForks.offersLegacyProvider` (`offers.legacyProvider`, or a call of the record's type guard
 * `offersLegacyProvider(`, which reads it, never the guard's definition), `legacyForks.legacyProviderType` (`legacyProviderType(`),
 * `legacyForks.legacyConnection` (`legacyConnection(`) and `legacyForks.providerForm` (`form === "provider"`,
 * `form !== "provider"`, `form === "session"` or `form !== "session"`, every spelling of one fork). A line counts once
 * toward a counter however often it holds the pattern, and once toward each counter whose pattern it holds. The four
 * are gate counters that only fall: the legacy adapter's deletion in M18a (#3204) left none, so each is 0 and stays as
 * the guard against a fork's return; each counter's files, with the lines each holds, are printed as
 * `report legacyForks.<name>.files`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { INWARD_IMPORTS } from "../tests/unit/lib/db/provider-imports/inward-allowlist";

/** The committed baseline, relative to the repository root. */
export const BASELINE_FILE = "tests/unit/isolation-ratchet.baseline.json";

/** The sentence every refusal of an improvement ends with. */
export const REGENERATE_SENTENCE = "run bun run isolation:baseline and commit the result";

const HEADER = "Generated by bun run isolation:baseline from scripts/isolation-ratchet.ts; never edit by hand.";
const PARSE_SUFFIX = "; the file is generated by bun run isolation:baseline and never edited by hand";
const USAGE = "Usage: bun scripts/isolation-ratchet.ts [--write | --parity]";
const THIS_SCRIPT = "scripts/isolation-ratchet.ts";
const REPO_ROOT = path.resolve(import.meta.dir, "..");

/** A gate counter, held to the baseline, with the one direction it may move in. */
export interface GateCounter {
  readonly name: string;
  readonly direction: "falls" | "rises";
}

/** The gate counters, in the baseline's order. */
export const GATE_COUNTERS: readonly GateCounter[] = [
  { name: "enginesInPackages", direction: "rises" },
  { name: "coreHandwritten.distinctEngineIds", direction: "falls" },
  { name: "coreHandwritten.filesNamingAnEngine", direction: "falls" },
  { name: "coreHandwritten.linesNamingAnEngine", direction: "falls" },
  { name: "coreHandwritten.linesNamingASingleEngineLanguage", direction: "falls" },
  { name: "coreGenerated.lines", direction: "falls" },
  { name: "statementLanguages.lines", direction: "falls" },
  { name: "legacyProviders.files", direction: "falls" },
  { name: "agentLanguages.filesInLanguageDirs", direction: "falls" },
  { name: "languages.files", direction: "falls" },
  { name: "engineDeclarations.files", direction: "falls" },
  { name: "providerDocsInCore", direction: "falls" },
  { name: "providerIntegrationTestsInCore", direction: "falls" },
  { name: "inwardImportPairs", direction: "falls" },
  { name: "engineKeyedTypePositions", direction: "falls" },
  { name: "nonEnginePackages.linesNamingAnEngine", direction: "falls" },
  { name: "grantRegister.legacyRows", direction: "falls" },
  { name: "parity.openGaps", direction: "falls" },
  { name: "coreSource.filesWithEngineInPath", direction: "falls" },
  { name: "contract.singleConsumerMembers", direction: "falls" },
  { name: "contract.unclassifiedStampedMembers", direction: "falls" },
  { name: "contract.smallestEngineMembers", direction: "falls" },
  { name: "legacyForks.offersLegacyProvider", direction: "falls" },
  { name: "legacyForks.legacyProviderType", direction: "falls" },
  { name: "legacyForks.legacyConnection", direction: "falls" },
  { name: "legacyForks.providerForm", direction: "falls" },
];

/** The report counters, printed and compared in no direction; the baseline records none of them. */
export const REPORT_COUNTERS = [
  "engineIds",
  "coreGenerated.files",
  "legacyProviders.lines",
  "agentLanguages.lines",
  "languages.lines",
  "statementLanguages.machineryLines",
  "engineDeclarations.lines",
  "coreTests.filesNamingAnEngine",
  "coreTests.linesNamingAnEngine",
  "coreTests.codeFilesWithEngineInPath",
  "coreTests.fixtureFilesWithEngineInPath",
  "grantRegister.linesNamingAnEngine",
  "grantRegister.lines",
  "grantRegister.bytes",
  "grantRegister.reviewNotes",
  "contract.singleConsumerMembers.raw",
] as const;

type ReportCounter = (typeof REPORT_COUNTERS)[number];

/** The legacy-or-package fork gate counters, each with its pattern, in the order of `GATE_COUNTERS`. */
const LEGACY_FORKS = [
  { name: "legacyForks.offersLegacyProvider", pattern: /offers\.legacyProvider|(?<!function )offersLegacyProvider\(/ },
  { name: "legacyForks.legacyProviderType", pattern: /legacyProviderType\(/ },
  { name: "legacyForks.legacyConnection", pattern: /legacyConnection\(/ },
  { name: "legacyForks.providerForm", pattern: /form [!=]== "(?:provider|session)"/ },
] as const;

type LegacyForkCounter = (typeof LEGACY_FORKS)[number]["name"];

/** The id lists printed with the report counters, never compared. */
const REPORT_ID_LISTS = ["grantRegister.engineIdsNamed"] as const;

type ReportIdList = (typeof REPORT_ID_LISTS)[number];

/** The two line gates; every generated core module and every statement language module is counted by exactly one. */
export const LINE_GATES = ["coreGenerated.lines", "statementLanguages.lines"] as const;

type LineGate = (typeof LINE_GATES)[number];

/** The id lists the baseline records, in its order. */
const ID_LISTS = [
  "coreHandwritten.engineIdsNamed",
  "enginesInPackages.ids",
  "nonEnginePackages.engineIdsNamed",
  "parity.openGapIds",
  "parity.closedGapIds",
  "coreSource.filesWithEngineInPathList",
  "contract.singleConsumerMemberNames",
  "contract.unclassifiedStampedMemberNames",
  "contract.smallestEngineMemberNames",
] as const;

type IdList = (typeof ID_LISTS)[number];

/** What the baseline file holds: every gate counter and the id lists, sorted. */
export interface Baseline {
  readonly counters: Readonly<Record<string, number>>;
  readonly ids: Readonly<Record<IdList, readonly string[]>>;
}

/**
 * One measurement of a tree. `stale` names each exception, path exception, pending second consumer, stamped member
 * entry, never-converted segment or non-engine package entry that is stale, `stamped` each stamped member outside the
 * never-converted segments that no `STAMPED_MEMBERS` entry names, and `unclassified` each `packages/<directory>/` no
 * counter counts. `lineGateFiles` lists, sorted, the files each line gate counted, so the one-gate rule is testable
 * and a count can be traced to its files. `legacyForkFiles` maps, for each fork counter, every file holding its
 * pattern, in sorted order, to the lines counted in it.
 */
export interface Measurement {
  readonly baseline: Baseline;
  readonly report: Readonly<Record<ReportCounter, number>>;
  readonly reportIds: Readonly<Record<ReportIdList, readonly string[]>>;
  readonly lineGateFiles: Readonly<Record<LineGate, readonly string[]>>;
  readonly legacyForkFiles: Readonly<Record<LegacyForkCounter, Readonly<Record<string, number>>>>;
  readonly stale: readonly string[];
  readonly stamped: readonly string[];
  readonly unclassified: readonly string[];
  /**
   * Each single-consumer contract member `contract.singleConsumerMembers` counts, to the one engine or package that
   * states it, and each member a `SECOND_CONSUMER_PENDING` entry excuses, to the one that states it now.
   */
  readonly singleConsumers: Readonly<Record<string, string>>;
  readonly pendingConsumers: Readonly<Record<string, string>>;
  /** Each branch form member (a `oneOf` or `anyOf` branch the contract member walk reaches) to its sorted consumers. */
  readonly branchForms: Readonly<Record<string, readonly string[]>>;
  /** The parity ledger's open rows, sorted by id, and its refused rows' messages, in row order. */
  readonly parity: {
    readonly openRows: readonly OpenGap[];
    readonly refusals: readonly string[];
  };
}

/** An open row of the parity ledger, as the comparison and `--parity` read it. */
interface OpenGap {
  readonly id: string;
  readonly engine: string;
  readonly kind: string;
  readonly openedBy: string;
  readonly closingItem: string;
}

/** A reviewed line that names an engine id and carries no engine knowledge. */
export interface Exception {
  readonly file: string;
  readonly ids: readonly string[];
  /** The exact trimmed text of the line. */
  readonly line: string;
  readonly reason: string;
}

/** A `packages/<directory>/` that is not an engine. */
export interface NonEnginePackage {
  readonly directory: string;
  readonly reason: string;
}

/** A reviewed core source file with an engine id in its path that carries no engine knowledge. */
export interface PathException {
  readonly file: string;
  readonly reason: string;
}

/**
 * A reviewed claim that a contract member one shipped engine or package states will gain its second consumer when the
 * named engines state it: for a legacy engine, `reason` names its legacy code holding the same fact; for an engine a
 * provider package serves, `reason` cites the open issue for its statement of the member as `#<number>`.
 */
export interface SecondConsumerPending {
  readonly member: string;
  readonly engines: readonly string[];
  readonly reason: string;
}

/**
 * The lists a measurement takes besides the tree. A tree without the manifest schema reads no pending entry, no stamped
 * member entry and no never-converted segment.
 */
export interface MeasureLists {
  readonly inward: readonly { readonly modules: readonly string[] }[];
  readonly exceptions: readonly Exception[];
  readonly nonEnginePackages: readonly NonEnginePackage[];
  readonly pathExceptions: readonly PathException[];
  readonly secondConsumerPending: readonly SecondConsumerPending[];
  readonly stampedMembers: readonly StampedMember[];
  readonly neverConvertedSegments: readonly NeverConvertedSegment[];
}

/**
 * A reviewed verdict on a required contract member with a none value (#3247): the test of the optional-fact rule in
 * `$defs/engineDeclaration`'s description that keeps it required (`one spelling`, `direction` or `history`), with the
 * test whose title shows it (`probe`) and one sentence of reason; or `unclassified`, with no probe, for a member
 * stamped when the rule was adopted and not yet read against it.
 */
export interface StampedMember {
  readonly member: string;
  readonly fails: "one spelling" | "direction" | "history" | "unclassified";
  readonly probe?: { readonly file: string; readonly test: string };
  readonly reason: string;
}

/**
 * A part of the engine declaration whose stamped required members need no `STAMPED_MEMBERS` entry, held by its own
 * review, with the reason.
 */
export interface NeverConvertedSegment {
  readonly segment: string;
  readonly reason: string;
}

/** A tree to measure: its file paths, relative to the root with forward slashes, and a reader for them. */
export interface Tree {
  readonly files: readonly string[];
  readonly read: (file: string) => string;
}

/** The directory under `packages/` of the grant register, `@libredb/grant-register`, counted on its own. */
export const GRANT_REGISTER_DIRECTORY = "grant-register";

/** The grant register's rows, read whenever the tree holds any grant register file. */
export const GRANT_REGISTER_FILE = "packages/grant-register/src/register.json";

/** The parity ledger, hand-edited, read whenever the tree holds it. */
export const PARITY_LEDGER_FILE = "tests/unit/isolation-parity-ledger.json";

/**
 * The generated core modules that project no engine data, which no counter reads: the distribution channels
 * (`bun run channels:generate` from distribution/channels.yaml), the places Studio is published. A published channel is
 * not engine knowledge, and the word `kubernetes` there names a deployment platform, not the engine. And the Monaco
 * languages the installed editor registers itself (`bun run editor:languages` from the installed monaco-editor), the
 * editor package's vocabulary: an id there spelled like an engine id (`redis`, `mysql`) names Monaco's own language,
 * no engine's fact. And the YAML parser entry with its declaration (`bun run yaml:entry:generate` from the installed
 * yaml package), a parser package's own build, which states no engine fact.
 */
export const NON_ENGINE_GENERATED: readonly string[] = [
  "src/lib/distribution/channels.generated.ts",
  "src/lib/editor/monaco-languages.generated.ts",
  "src/lib/yaml/yaml-entry.generated.mjs",
  "src/lib/yaml/yaml-entry.generated.d.mts",
];

/** The engine-neutral modules that serve a statement language declared as data, counted by the language machinery report. */
export const LANGUAGE_MACHINERY_MODULES = [
  "src/lib/agent/languages/declared-client.ts",
  "src/lib/agent/languages/declared-registry.ts",
  "src/lib/agent/languages/declared-mcp.ts",
  "src/lib/agent/languages/declared-server.ts",
  "packages/provider-sdk/src/manifest/declared-request-form.ts",
  "src/lib/db/operations/declared-language-read.ts",
  "src/lib/db/statement-language-row.ts",
  "packages/provider-sdk/src/manifest/digests.ts",
] as const;

/**
 * The SDK's manifest schema, whose statement language definitions the language machinery report counts and whose
 * contract members the single-consumer gate counts.
 */
export const LANGUAGE_SCHEMA_FILE = "packages/provider-sdk/src/manifest/manifest.schema.json";

/** The SDK's smallest valid manifest, whose one engine `contract.smallestEngineMembers` counts. */
export const SMALLEST_MANIFEST_FILE = "packages/provider-sdk/src/manifest/smallest-manifest.json";

export const NON_ENGINE_PACKAGES: readonly NonEnginePackage[] = [
  { directory: "provider-sdk", reason: "the contract SDK that providers build against, not an engine" },
];

const STORAGE_VALUE = "a STORAGE_PROVIDER value naming the storage backend, not the engine";
const GITHUB_OWNER = "the GitHub organisation name in a repository reference, not the engine";
const MCP_SERVER = "the name of Studio's MCP server in a client configuration snippet, not the engine";
const SOCIAL_HANDLE = "the product's social media handle, not the engine";
const VSCODE_SECTION = "the VS Code extension's configuration section, not the engine";
const VSCODE_VIEW = "the VS Code extension's view container id, not the engine";
const PLATFORM = "the deployment platform Kubernetes, a distribution channel or a discovery source, not the engine";
const AGENT_LEDGER =
  "the agent run ledger's durable backend (WORKFLOW_TARGET_WORLD), a store Studio writes its runs to, not the engine";
const GOVERNANCE_STORE =
  "the governance source's PostgreSQL store, a backend Studio writes its own events to, not the engine";
const GOVERNANCE_SAMPLE =
  "a sample value of the engine column in the published governance contract, frozen by its pinned SHA-256 and lsb1 vectors, not engine knowledge";
const PREVIEW_REGISTRY =
  "DB_TYPES_PREVIEW, the display order of the overview card's preview, the one registry the branch guard allows (no-engine-branches.test.ts)";
const STORED_TAB_TYPE =
  "the tab type Studio stores for the JSON query language, a stored name only a migration renames (backlog PP465)";
const VSCODE_PACKING =
  "HELD_BACK, the VS Code channel's packing policy for the packages a VSIX cannot carry (#3257, scope 3)";

export const EXCEPTIONS: readonly Exception[] = [
  { file: "src/lib/storage/factory.ts", ids: ["sqlite"], line: 'case "sqlite": {', reason: STORAGE_VALUE },
  { file: "src/lib/storage/factory.ts", ids: ["postgres"], line: 'case "postgres": {', reason: STORAGE_VALUE },
  {
    file: "src/lib/storage/provider-type.ts",
    ids: ["sqlite", "postgres"],
    line: 'export type StorageProviderType = "local" | "sqlite" | "postgres";',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/provider-type.ts",
    ids: ["sqlite", "postgres"],
    line: 'if (env === "sqlite" || env === "postgres") return env;',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/postgres.ts",
    ids: ["postgres"],
    line: 'provider: "postgres",',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/postgres.ts",
    ids: ["postgres"],
    line: 'logger.error("PostgreSQL storage pool client error", error, { provider: "postgres" });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/postgres.ts",
    ids: ["postgres"],
    line: 'logger.error("PostgreSQL storage initialization failed", error, { provider: "postgres" });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/postgres.ts",
    ids: ["postgres"],
    line: 'logger.warn("Skipping corrupted storage data", { provider: "postgres", collection: row.collection });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/postgres.ts",
    ids: ["postgres"],
    line: 'logger.warn("Corrupted data in storage collection", { provider: "postgres", collection });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/postgres.ts",
    ids: ["postgres"],
    line: '{ provider: "postgres", removed },',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/sqlite.ts",
    ids: ["sqlite"],
    line: 'logger.error("SQLite storage initialization failed", error, { provider: "sqlite", path: this.dbPath });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/sqlite.ts",
    ids: ["sqlite"],
    line: 'logger.warn("Skipping corrupted storage data", { provider: "sqlite", collection: row.collection });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/sqlite.ts",
    ids: ["sqlite"],
    line: 'logger.warn("Corrupted data in storage collection", { provider: "sqlite", collection });',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/providers/sqlite.ts",
    ids: ["sqlite"],
    line: '{ provider: "sqlite", removed },',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/storage/types.ts",
    ids: ["sqlite", "postgres"],
    line: 'provider: "local" | "sqlite" | "postgres";',
    reason: STORAGE_VALUE,
  },
  {
    file: "scripts/distribution-check.mjs",
    ids: ["libredb"],
    line: 'return owner === "libredb" && repo === "libredb-studio" ? `#${number}` : `${owner}/${repo}#${number}`;',
    reason: GITHUB_OWNER,
  },
  {
    file: "src/lib/mcp/client-config.ts",
    ids: ["libredb"],
    line: 'mcpServers: { libredb: { type: "http", url, headers: { Authorization: `Bearer \\${${MCP_TOKEN_ENV_NAME}}` } } },',
    reason: MCP_SERVER,
  },
  {
    file: "src/lib/mcp/client-config.ts",
    ids: ["libredb"],
    line: "mcpServers: { libredb: { url, headers: { Authorization: `Bearer \\${env:${MCP_TOKEN_ENV_NAME}}` } } },",
    reason: MCP_SERVER,
  },
  {
    file: "src/lib/mcp/client-config.ts",
    ids: ["libredb"],
    line: 'libredb: { type: "http", url, headers: { Authorization: `Bearer \\${input:${MCP_VSCODE_INPUT_ID}}` } },',
    reason: MCP_SERVER,
  },
  {
    file: "src/lib/mcp/client-config.ts",
    ids: ["libredb"],
    line: "mcpServers: { libredb: { httpUrl: url, headers: { Authorization: `Bearer ${MCP_TOKEN_PLACEHOLDER}` } } },",
    reason: MCP_SERVER,
  },
  { file: "src/lib/mcp/client-config.ts", ids: ["libredb"], line: "libredb: {", reason: MCP_SERVER },
  {
    file: "src/lib/social-links.ts",
    ids: ["libredb"],
    line: "* The handle is `libredb` on every platform; GitHub Sponsors is the one exception,",
    reason: SOCIAL_HANDLE,
  },
  {
    file: "vscode-extension/src/host/connections/connection-store.ts",
    ids: ["libredb"],
    line: '/** workspace.getConfiguration("libredb").get("connections") */',
    reason: VSCODE_SECTION,
  },
  {
    file: "vscode-extension/src/host/connections/connection-store.ts",
    ids: ["libredb"],
    line: 'read: () => workspace.getConfiguration("libredb").get("connections"),',
    reason: VSCODE_SECTION,
  },
  {
    file: "vscode-extension/src/host/connections/connection-store.ts",
    ids: ["libredb"],
    line: 'workspace.getConfiguration("libredb").update("connections", value, vscode.ConfigurationTarget.Global),',
    reason: VSCODE_SECTION,
  },
  {
    file: "vscode-extension/src/host/editor/run-query.ts",
    ids: ["libredb"],
    line: 'const value: unknown = workspace.getConfiguration("libredb").get("query.rowLimit");',
    reason: VSCODE_SECTION,
  },
  {
    file: "vscode-extension/src/host/names.ts",
    ids: ["libredb"],
    line: 'export const VIEW_CONTAINER = "libredb";',
    reason: VSCODE_VIEW,
  },
  {
    file: "src/lib/config/auth-preflight.ts",
    ids: ["postgres"],
    line: 'if (getStorageProviderType() !== "postgres") return true;',
    reason: STORAGE_VALUE,
  },
  {
    file: "src/lib/passkey/config.ts",
    ids: ["postgres"],
    line: '"Passkeys need STORAGE_PROVIDER=sqlite or postgres: with STORAGE_PROVIDER=local there is no account registry to keep them in.";',
    reason: STORAGE_VALUE,
  },
  {
    file: "scripts/distribution-check.mjs",
    ids: ["kubernetes"],
    line: 'export const PLATFORMS = ["linux", "macos", "windows", "container", "kubernetes", "cloud"];',
    reason: PLATFORM,
  },
  {
    file: "scripts/distribution-check.mjs",
    ids: ["kubernetes"],
    line: 'kubernetes: "Kubernetes",',
    reason: PLATFORM,
  },
  {
    file: "scripts/generate-channel-showcase.mjs",
    ids: ["kubernetes"],
    line: '"kubernetes-operators": "kubernetes",',
    reason: PLATFORM,
  },
  {
    file: "scripts/generate-channel-showcase.mjs",
    ids: ["kubernetes"],
    line: 'export const SHOWCASE_PLATFORMS = ["linux", "macos", "windows", "container", "kubernetes", "cloud"];',
    reason: PLATFORM,
  },
  {
    file: "scripts/generate-channel-showcase.mjs",
    ids: ["kubernetes"],
    line: 'export type ShowcaseGroup = "containers" | "kubernetes" | "paas" | "packages";',
    reason: PLATFORM,
  },
  {
    file: "src/components/login/hero-proof.tsx",
    ids: ["kubernetes"],
    line: "* `kubernetes` and `cloud` are already the first three channel groups above, so printing",
    reason: PLATFORM,
  },
  {
    file: "src/lib/distribution/deploy-groups.ts",
    ids: ["kubernetes"],
    line: 'export const DEPLOY_GROUP_ORDER: readonly ShowcaseGroup[] = ["containers", "kubernetes", "paas", "packages"];',
    reason: PLATFORM,
  },
  {
    file: "src/lib/distribution/deploy-groups.ts",
    ids: ["kubernetes"],
    line: 'kubernetes: "Kubernetes",',
    reason: PLATFORM,
  },
  {
    file: "src/lib/seed/kubernetes-discovery-export.ts",
    ids: ["kubernetes"],
    line: 'platform: z.literal("kubernetes"),',
    reason: PLATFORM,
  },
  {
    file: "src/lib/seed/vault-client.ts",
    ids: ["kubernetes"],
    line: 'const DEFAULT_K8S_AUTH_PATH = "kubernetes";',
    reason: PLATFORM,
  },
  {
    file: "src/lib/agent/config.ts",
    ids: ["postgres"],
    line: "*    `local` backend and deliberately NOT for `postgres`, where the only possible",
    reason: AGENT_LEDGER,
  },
  {
    file: "src/lib/agent/config.ts",
    ids: ["postgres"],
    line: "/** The two official modes. `local` is zero-config; `postgres` is multi-replica. */",
    reason: AGENT_LEDGER,
  },
  {
    file: "src/lib/agent/config.ts",
    ids: ["postgres"],
    line: 'export type AgentDurableBackend = "local" | "postgres";',
    reason: AGENT_LEDGER,
  },
  {
    file: "src/lib/agent/config.ts",
    ids: ["postgres"],
    line: '"@workflow/world-postgres": "postgres",',
    reason: AGENT_LEDGER,
  },
  {
    file: "src/lib/agent/config.ts",
    ids: ["postgres"],
    line: 'if (backend === "postgres") return { available: true, ledgerVerified: false };',
    reason: AGENT_LEDGER,
  },
  {
    file: "src/lib/governance/config.ts",
    ids: ["postgres"],
    line: 'export type GovernanceSource = "off" | "postgres" | "invalid";',
    reason: GOVERNANCE_STORE,
  },
  {
    file: "src/lib/governance/config.ts",
    ids: ["postgres"],
    line: 'return value === "postgres" ? "postgres" : "invalid";',
    reason: GOVERNANCE_STORE,
  },
  {
    file: "src/lib/governance/config.ts",
    ids: ["postgres"],
    line: '"GOVERNANCE_POSTGRES_URL is not a postgresql:// or postgres:// URL: give the governance source\'s address in that form";',
    reason: GOVERNANCE_STORE,
  },
  {
    file: "scripts/generate-governance-manifest.ts",
    ids: ["postgres"],
    line: 'engine: "postgres",',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "scripts/generate-governance-vectors.ts",
    ids: ["postgres"],
    line: 'engine: "postgres",',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "scripts/generate-governance-vectors.ts",
    ids: ["mysql"],
    line: 'engine: "mysql",',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "scripts/generate-governance-vectors.ts",
    ids: ["mssql"],
    line: 'engine: "mssql",',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "scripts/generate-governance-vectors.ts",
    ids: ["oracle"],
    line: 'engine: "oracle",',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "scripts/generate-governance-vectors.ts",
    ids: ["mongodb"],
    line: 'engine: "mongodb",',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "scripts/generate-governance-vectors.ts",
    ids: ["mysql"],
    line: 'openFor: { ...APP_READ, engine: "mysql" },',
    reason: GOVERNANCE_SAMPLE,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["postgres"],
    line: '"postgres",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["mysql"],
    line: '"mysql",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["mongodb"],
    line: '"mongodb",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["redis"],
    line: '"redis",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["cassandra"],
    line: '"cassandra",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["elasticsearch"],
    line: '"elasticsearch",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/components/admin/tabs/OverviewTab.tsx",
    ids: ["clickhouse"],
    line: '"clickhouse",',
    reason: PREVIEW_REGISTRY,
  },
  {
    file: "src/lib/db/engine-catalog/projection.ts",
    ids: ["mongodb"],
    line: 'json: "mongodb",',
    reason: STORED_TAB_TYPE,
  },
  {
    file: "vscode-extension/src/backend/channel.ts",
    ids: ["duckdb"],
    line: "duckdb:",
    reason: VSCODE_PACKING,
  },
  {
    file: "vscode-extension/src/backend/channel.ts",
    ids: ["db2"],
    line: 'db2: "its provider package loads a native addon per platform, and the VSIX carries none: its bundled step keeps no native addon.",',
    reason: VSCODE_PACKING,
  },
];

const PRODUCT_NAME = "the product's name in a file path, not the engine";
const PLATFORM_PATH = "the deployment platform Kubernetes in a file path, not the engine";

/** The core source files with an engine id in their path that carry no engine knowledge (see the Definitions). */
export const PATH_EXCEPTIONS: readonly PathException[] = [
  { file: "src/lib/storage/providers/postgres.ts", reason: STORAGE_VALUE },
  { file: "src/lib/storage/providers/sqlite.ts", reason: STORAGE_VALUE },
  { file: "src/lib/query-events/postgres-sink.ts", reason: GOVERNANCE_STORE },
  { file: "src/components/libredb-logo.tsx", reason: PRODUCT_NAME },
  { file: "src/lib/kubernetes-access/config.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/decisions.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/gate.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/groups.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/platform-check.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/preflight.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/review.ts", reason: PLATFORM_PATH },
  { file: "src/lib/kubernetes-access/session-guard.ts", reason: PLATFORM_PATH },
  { file: "src/lib/seed/kubernetes-discovery-contract.ts", reason: PLATFORM_PATH },
  { file: "src/lib/seed/kubernetes-discovery-export.ts", reason: PLATFORM_PATH },
  { file: "src/lib/seed/kubernetes-discovery-loader.ts", reason: PLATFORM_PATH },
];

/**
 * The reviewed claims that a single-consumer contract member gains its second consumer, with a legacy engine's move or
 * with a packaged engine's statement of it, by its issue.
 */
export const SECOND_CONSUMER_PENDING: readonly SecondConsumerPending[] = [
  {
    member: "engines[].connection.serverLevel",
    engines: ["oracle"],
    reason: "Oracle states the server level of its pluggable databases through serviceName (#3225).",
  },
];

/**
 * The reviewed verdicts on stamped required members, sorted by member: each stamped member outside the never-converted
 * segments needs an entry, and an `unclassified` one raises `contract.unclassifiedStampedMembers`.
 */
export const STAMPED_MEMBERS: readonly StampedMember[] = [
  {
    member: "engines[].agent.overlay.dialect.catalogCapture",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/agent/context-snapshot.test.ts",
      test: "a dialect that states a catalog capture grounds through its composed reads on the read-only statement session, and one that states none leaves that session for the provider's inventory",
    },
    reason:
      "At its none, null, the grounding read leaves the read-only statement session for the provider's inventory on the metadata session, silently.",
  },
  {
    member: "engines[].agent.overlay.planning.relations",
    fails: "one spelling",
    probe: {
      file: "tests/unit/lib/agent/package-sql-overlay.test.ts",
      test: "a package's declared planning rules are its run's grounding over the family's, composed once per record, and read only under its language grant",
    },
    reason:
      "Its none, false, is a claim against the family's true, so a member left out would read as a positive value.",
  },
  {
    member: "engines[].connection.agentCredential.supersededBy",
    fails: "direction",
    probe: {
      file: "tests/unit/seed/types.test.ts",
      test: "refuses an agent credential beside a field the provider signs in with in preference, and not without it",
    },
    reason:
      "At its none, an empty list, the seed refusal of an agent credential beside a superseding field is skipped.",
  },
  {
    member: "engines[].connection.credentialWarnings[].access",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/db/credential-warnings.test.ts",
      test: "a jwt entry warns of an access it names that the token holds, and an entry naming no access warns of none",
    },
    reason: "At its none, an empty list, a credential caution is withheld.",
  },
  {
    member: "engines[].connection.declaredFields[].agentIdentity",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/declared-field-roles.test.ts",
      test: "a declared field marked as agent identity moves the agent's connection identity, so two connections differing only in it are told apart, and an unmarked one does not",
    },
    reason:
      "At its none, false, the field is not framed, so two connections differing only in it share one agent identity.",
  },
  {
    member: "engines[].connection.declaredFields[].cacheKey",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/db/provider-cache-key.test.ts",
      test: "a declared field stored as secret or stating cacheKey true splits the key, and a granted readable one stating false does not",
    },
    reason:
      "At its none, false, a field Studio stores readable is not framed, so two connections differing only in it share one cached provider.",
  },
  {
    member: "engines[].connection.declaredFields[].dialog.control.offerNone",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/db/connection-form-of.test.ts",
      test: "a select that offers no None choice starts at a value the user did not pick, and one that offers it starts empty",
    },
    reason: "At its none, false, the dialog starts and saves a value the user did not choose.",
  },
  {
    member: "engines[].connection.declaredFields[].fingerprint",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/declared-field-roles.test.ts",
      test: "a declared field marked as fingerprint frames the fingerprint, so two servers differing only in it digest differently, and an unmarked one does not",
    },
    reason: "At its none, false, the field is not framed, so an edit plan sealed for one server verifies on another.",
  },
  {
    member: "engines[].connection.hostPathFields",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/provider-host/open-context.test.ts",
      test: "a record that offers host files is handed the files core admitted for its host path fields, and never their raw values",
    },
    reason: "At its none, an empty list, the reserved-path refusal is skipped and the raw path is handed over.",
  },
  {
    member: "engines[].connection.opensLocalFile",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/provider-host/open-context.test.ts",
      test: "a database path that names Studio's storage is refused for an engine granted a local file, and handed on for one that is not",
    },
    reason:
      "At its none, false, under a row that grants no local file, the reserved-path refusal is skipped and the name is handed on as a field.",
  },
  {
    member: "engines[].connection.tls.modes",
    fails: "one spelling",
    probe: {
      file: "tests/unit/lib/provider-host/open-context.test.ts",
      test: "an engine that lists no TLS mode is refused every ssl a connection sets, and one that lists the mode is handed it",
    },
    reason:
      "Its none, an empty list, states that the engine takes no TLS, while the reading natural to a member left out is every mode, which most engines state.",
  },
  {
    member: "engines[].editor.consentDeadline",
    fails: "direction",
    probe: {
      file: "tests/components/agent/ConsentCard.test.tsx",
      test: "an engine whose entry states no deadline is not told one, and neither is an unresolved one",
    },
    reason:
      "At its none, null, the consent card states only the shared terms, a bound that is false for an engine that kills a long read.",
  },
  {
    member: "engines[].editor.dialect",
    fails: "direction",
    probe: {
      file: "tests/unit/db/dialect-gates-registry.test.ts",
      test: "a JSON language with no dialect row is offered code, the count and the SQL export, and a row withholding them withholds each",
    },
    reason:
      "At its none, null, the language's rule offers code generation and the count, and the result export writes Studio's shared SQL.",
  },
  {
    member: "engines[].editor.dialect.generators.select.members",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators-dialect-templates.test.ts",
      test: "a request template with no constant member writes a request with none",
    },
    reason:
      "At its none, an empty list, Studio writes a request with no constant, and what it reads is the provider's own reader's answer, not shown to Studio.",
  },
  {
    member: "engines[].editor.dialect.generators.select.objectMember",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators-dialect-templates.test.ts",
      test: "a request template with no object member writes a request that names no object",
    },
    reason:
      "At its none, null, Studio writes a request without the object's name, which an engine's own reader need not refuse.",
  },
  {
    member: "engines[].editor.dialect.generators.table.members",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators-dialect-templates.test.ts",
      test: "a request template with no constant member writes a request with none",
    },
    reason:
      "At its none, an empty list, Studio writes a request with no constant, and what it reads is the provider's own reader's answer, not shown to Studio.",
  },
  {
    member: "engines[].editor.dialect.generators.table.objectMember",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators-dialect-templates.test.ts",
      test: "a request template with no object member writes a request that names no object",
    },
    reason:
      "At its none, null, Studio writes a request without the object's name, which an engine's own reader need not refuse.",
  },
  {
    member: "engines[].editor.language.completionData.positions[].typed.run",
    fails: "direction",
    probe: {
      file: "packages/provider-sdk/tests/completion/positions.test.ts",
      test: "a position that reads no run is passed over inside a run, and the names it offers there are not offered",
    },
    reason:
      "At its none, false, only the last match is read as typed, so inside a run the position is passed over and a later one answers with another offer, or none does.",
  },
  {
    member: "engines[].editor.language.tokenizerData.ignoreCase",
    fails: "one spelling",
    probe: {
      file: "packages/provider-sdk/tests/tokenizer/tokenize.test.ts",
      test: "a word list is read case-blind only under ignoreCase",
    },
    reason:
      "Its none, false, is a lexical fact, that letters are read case-sensitively, which colours a line otherwise.",
  },
  {
    member: "engines[].facets.maintenanceSpecs[].confirmation",
    fails: "direction",
    probe: {
      file: "tests/unit/db/maintenance-entity-operations.test.ts",
      test: "a session's spec that states a confirmation asks for it at its control, and one that states none asks for no typed name",
    },
    reason:
      "At its none, null, the typed confirmation is not asked: the card takes the plain one and a row is sent on its button.",
  },
  {
    member: "engines[].facets.maintenanceSpecs[].kinds",
    fails: "one spelling",
    probe: {
      file: "tests/unit/db/maintenance-entity-operations.test.ts",
      test: "an operation that names its kinds is listed for a row of those kinds, and for a caller that names no kind",
    },
    reason: "Its none, null, means every relation kind, so a member left out would offer more.",
  },
  {
    member: "engines[].facets.maintenanceSpecs[].preview",
    fails: "direction",
    probe: {
      file: "tests/unit/db/maintenance-entity-operations.test.ts",
      test: "a typed target and a preview travel with the answer, each on its own",
    },
    reason: "At its none, false, a per-row operation is sent on one click, skipping the preview's confirmation.",
  },
  {
    member: "engines[].mcp.agentCredentialRequired",
    fails: "direction",
    probe: {
      file: "tests/unit/db/claim-grants.test.ts",
      test: "a claim whose restrictive value is true is granted true where the request or the record is, or no record exists: %s, request %p, record %p",
    },
    reason:
      "At its none, false, MCP reads the engine under the connection's own login and a connection with no agent credential is not refused; its absence cannot read true, since the validator refuses that beside no seed agent credential.",
  },
  {
    member: "engines[].migrationDdl.modifyColumn.restate.removeDroppedDefault",
    fails: "direction",
    probe: {
      file: "tests/unit/schema-diff/declared-column-statements.test.ts",
      test: "an engine whose restated change removes nothing writes one statement for a dropped default",
    },
    reason: "At its none, null, a migration silently keeps a dropped default.",
  },
  {
    member: "engines[].migrationDdl.transactionWrapper",
    fails: "direction",
    probe: {
      file: "tests/unit/db/migration-ddl/compose.test.ts",
      test: "a migration is written inside the transaction wrapper the engine states, and unwrapped where it states none",
    },
    reason:
      "At its none, null, a written migration is not wrapped in a transaction, so an engine whose DDL is transactional is left half applied when a statement fails.",
  },
  {
    member: "engines[].objects.agentWalkScope",
    fails: "direction",
    probe: {
      file: "tests/unit/db/container-walk.test.ts",
      test: "no scope keeps the whole enumeration and leaves nothing unread",
    },
    reason: "At its none, null, the agent's grounding walk reads every container.",
  },
  {
    member: "engines[].objects.agentWalkScope.whenNoDefault.skip",
    fails: "direction",
    probe: {
      file: "tests/unit/db/container-walk.test.ts",
      test: "no deepest default and one parent default reads that parent's children in walk order, minus the skipped",
    },
    reason: "At its none, an empty list, the agent's walk reads more containers.",
  },
  {
    member: "engines[].objects.containerLevels",
    fails: "direction",
    probe: {
      file: "packages/provider-sdk/tests/calls/request.test.ts",
      test: "a container no path shape of the object model's levels admits is refused at its pointer, under exact and prefixes alike",
    },
    reason:
      "Its none, an empty list, admits only the root container, which a stated level refuses, so the two values address disjoint paths.",
  },
  {
    member: "engines[].objects.containerNameSpelling",
    fails: "one spelling",
    probe: {
      file: "tests/unit/lib/query-generators.test.ts",
      test: "a container the engine spells itself is written as its parts, and one with no spelling is quoted whole",
    },
    reason:
      "Its none, null, is the reading that every segment is a raw name, and Studio writes another address under it.",
  },
  {
    member: "engines[].objects.containersNameKinds",
    fails: "direction",
    probe: {
      file: "tests/unit/db/container-walk.test.ts",
      test: "an engine that does not declare containersNameKinds is never asked, and its named containers keep every kind",
    },
    reason:
      "At its none, false, a named container is read for every kind and the refusal of one its parent's listing lacks is skipped.",
  },
  {
    member: "engines[].objects.objectKinds[].enumeratedBy",
    fails: "one spelling",
    probe: {
      file: "tests/unit/db/object-kinds.test.ts",
      test: "a kind the Keys panel enumerates leaves the enumerable kinds and stays among the declared ones",
    },
    reason:
      "Its none, null, is the positive reading that the object tree enumerates the kind, so a member left out would put a key browser kind's names in the tree, the inventory, the agent and MCP.",
  },
  {
    member: "engines[].objects.objectKinds[].machineNames",
    fails: "direction",
    probe: {
      file: "tests/unit/db/object-kinds.test.ts",
      test: "only an explicit withheld keeps a kind's names off machine surfaces",
    },
    reason: "At its none, null, a kind's names reach machine surfaces unmasked.",
  },
  {
    member: "engines[].objects.schemaDiffScope",
    fails: "direction",
    probe: {
      file: "tests/components/SchemaDiff.test.tsx",
      test: "an engine with no scope still reads every container, as before",
    },
    reason: "At its none, null, a schema diff reads every container the connection reaches.",
  },
  {
    member: "engines[].objects.tablesAreDerivedGroupings",
    fails: "direction",
    probe: {
      file: "tests/unit/db/dialect-gates-registry.test.ts",
      test: "a SQL engine whose rows are objects is offered the count, and one whose tables are derived groupings is not",
    },
    reason:
      "At its none, false, Studio offers the count, the profile and per-row maintenance on rows that are no objects it can address.",
  },
  {
    member: "engines[].safeguards.metadataOnly",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/provider-host/core/console.test.ts",
      test: "a package's read-only answer is held to its declared metadata-only columns and kinds, and refused whole otherwise",
    },
    reason:
      "At its none, null, the host holds no read-only answer to a declared operation's columns and kinds, so an answer that carries a stored value is served.",
  },
  {
    member: "engines[].sqlStatements.constantPredicate",
    fails: "one spelling",
    probe: {
      file: "tests/unit/lib/query-generators.test.ts",
      test: "an explicit true and an absent declaration both keep WHERE 1=1",
    },
    reason:
      "Its none, false, is the claim that the engine has no constant predicate, while the reading natural to a member left out, and what its schema and the capability left out read, is true.",
  },
  {
    member: "engines[].sqlStatements.identifierQuoting",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators.test.ts",
      test: "a SELECT quotes a name in the quoting the engine's statement facts state, and in double quotes where they state none",
    },
    reason:
      "At its none, null, Studio writes a name in its shared double quotes, which an engine quoting in backticks reads in a select list as a string, with no error.",
  },
  {
    member: "engines[].sqlStatements.multiRowInsert",
    fails: "one spelling",
    probe: {
      file: "tests/unit/data-import-functions.test.ts",
      test: "writes one INSERT per row where the engine declares no multi-row insert",
    },
    reason:
      "Its none, false, is the claim that the engine takes one row per INSERT, while the reading natural to a member left out, and what its schema and the capability left out read, is true.",
  },
  {
    member: "engines[].sqlStatements.previewTimeWindow",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators.test.ts",
      test: "a capability set without previewTimeWindow is unchanged",
    },
    reason: "At its none, null, Studio writes its shared unwindowed preview, which the engine answers silently.",
  },
  {
    member: "engines[].sqlStatements.requestFunctions",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/query-generators.test.ts",
      test: "a tree click writes Studio's shared SELECT where the engine's statement facts name no request functions, and is refused in the browser where they name its package's",
    },
    reason:
      "At its none, null, Studio writes and runs its shared SELECT, which an engine needing its own request answers with a wrong or unsafe result and no error.",
  },
  {
    member: "engines[].sqlText.completion.formatSegment",
    fails: "direction",
    probe: {
      file: "tests/unit/sql-completions.test.ts",
      test: "a completion that states its quoting delimits a reserved or mixed-case name, and one that states none writes it as the connection quotes it",
    },
    reason:
      "At its none, null, a suggested name is written in the connection's shared quoting, which leaves a reserved word bare.",
  },
  {
    member: "engines[].sqlText.readsSqlText",
    fails: "one spelling",
    probe: {
      file: "tests/unit/db/claim-grants.test.ts",
      test: "a SQL text claim is granted from the engine's register row only for the grammar that row reviewed, and at its restrictive value otherwise",
    },
    reason:
      "Its none, false, is the claim that loosens the confirmation gate, while the reading natural to a member left out is true, the value Studio grants without a row.",
  },
  {
    member: "engines[].sqlText.redaction.nameQuote",
    fails: "one spelling",
    probe: {
      file: "tests/unit/lib/query-events/redact.test.ts",
      test: "a SQL redaction keeps a name in the name quote its engine states, and masks it as a literal under a name quote of null",
    },
    reason:
      "Its none, null, is how the grant record and the register spell a SQL redaction with no name quote, and the claim is compared with that record by ===, so a member left out would spell one redaction two ways.",
  },
  {
    member: "engines[].sqlText.updateTarget.dashCommentNeedsSeparator",
    fails: "direction",
    probe: {
      file: "tests/unit/sql/update-target.test.ts",
      test: "refuses a dash run that is only a comment on some engines",
    },
    reason: "At its none, false, Studio reads a dash run as a comment and skips a refusal.",
  },
  {
    member: "engines[].sqlWriting.export.bareSpelling",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/export/result-export.test.ts",
      test: "a bare type name the engine states a spelling for is declared in that spelling, and one where it states none is declared bare",
    },
    reason:
      "At its none, an empty list, a CREATE TABLE export declares a bare type name the engine narrows below the value its driver hands back, accepted silently.",
  },
  {
    member: "engines[].sqlWriting.export.standsAlone",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/export/result-export.test.ts",
      test: "a declared type the engine states stands alone is declared as it is, and one where it states none is re-spelled from its family",
    },
    reason:
      "At its none, an empty list, Studio re-spells every declared type from its family, which the engine accepts as another type than the data's, silently.",
  },
  {
    member: "engines[].sqlWriting.export.typedLiteral",
    fails: "direction",
    probe: {
      file: "tests/unit/lib/export/result-export.test.ts",
      test: "a cell the engine's typed literal writes is written by it, and one where it states none is written by the generic writer",
    },
    reason:
      "At its none, null, the generic writer writes the cell, which an engine reading the literal through a session setting can store as another value with no error.",
  },
  {
    member: "engines[].sqlWriting.forms.createTable.autoIncrement.sequence",
    fails: "direction",
    probe: {
      file: "tests/components/CreateTableModal.test.tsx",
      test: "duckdb creates the sequence its default reads, ahead of the table",
    },
    reason: "At its none, false, the form writes a key the engine accepts with no generated value.",
  },
  {
    member: "engines[].sqlWriting.inlineEdit.boundEdit",
    fails: "direction",
    probe: {
      file: "tests/hooks/use-inline-editing.test.ts",
      test: "an edited value is written through the package's bound edit where the engine names one, and bound unchanged where it names none",
    },
    reason:
      "At its none, null, an edited value is bound unchanged, which an engine reading the text through a session setting can store as another value with no error.",
  },
  {
    member: "engines[].sqlWriting.inlineEdit.exactDecimalTypeNames",
    fails: "direction",
    probe: {
      file: "tests/hooks/use-inline-editing.test.ts",
      test: "a DATE key and a rounded DECIMAL key are refused where the engine names their types instant and exact decimal, and carried back where it names none",
    },
    reason:
      "At its none, an empty list, the inline edit skips its refusal of a decimal key the driver rounded, which can address the neighbouring row.",
  },
  {
    member: "engines[].sqlWriting.inlineEdit.instantTypeNames",
    fails: "direction",
    probe: {
      file: "tests/hooks/use-inline-editing.test.ts",
      test: "a DATE key and a rounded DECIMAL key are refused where the engine names their types instant and exact decimal, and carried back where it names none",
    },
    reason:
      "At its none, an empty list, the inline edit skips its refusal of a key the driver rendered from an instant, whose sub-second part is gone.",
  },
  {
    member: "engines[].sqlWriting.placeholder",
    fails: "direction",
    probe: {
      file: "tests/hooks/use-inline-editing.test.ts",
      test: "an edited value is bound where the engine states its placeholder, and quoted into the statement where it states none",
    },
    reason:
      "At its none, null, an edited value is quoted into the statement in place of a bind, its safety resting on the literal writer alone.",
  },
  {
    member: "engines[].sqlWriting.temporalLiteral",
    fails: "direction",
    probe: {
      file: "tests/unit/db/sql-writing/compose.test.ts",
      test: "a temporal literal stated as data writes a text of its kind's ISO shape through its template, and answers none for any other",
    },
    reason:
      "At its none, null, a date or timestamp text is quoted plainly, which a session setting can misread with no error.",
  },
  {
    member: "engines[].sqlWriting.temporalLiteral.date",
    fails: "direction",
    probe: {
      file: "tests/unit/db/sql-writing/compose.test.ts",
      test: "a temporal literal stated as data writes a text of its kind's ISO shape through its template, and answers none for any other",
    },
    reason: "At its none, null, a date is quoted plainly, which a session setting can misread.",
  },
];

/**
 * The never-converted segments, matching a member equal to the segment or under it (`<segment>.`, `<segment>[]`,
 * `<segment>{}`): a required member stamped there needs no entry, since each segment is held by its own review. A
 * member a grant may leave out is read at its none, and each grant member still required has a none that loosens what
 * the row grants, or no restrictive value; a stamped required member under one of the three digest-pinned segments needs no entry, since a member added or converted there restates every grant's
 * digest in a commit a reviewer reads.
 */
export const NEVER_CONVERTED_SEGMENTS: readonly NeverConvertedSegment[] = [
  {
    segment: "engines[].grants",
    reason:
      "the grant review record: a member a grant may leave out is read at its none, and each member still required has a none that loosens what the row grants, or no restrictive value",
  },
  {
    segment: "engines[].sqlText.grammar",
    reason:
      "lexical facts pinned by the grammar digest, grammarSha256: a member added or converted here restates every grant's grammar digest in a commit a reviewer reads",
  },
  {
    segment: "engines[].statementLanguageData",
    reason:
      "pinned by the language digest, languageSha256: a member added or converted here restates every grant's language digest in a commit a reviewer reads",
  },
  {
    segment: "engines[].editor.language.consoleData",
    reason:
      "pinned by the language digest with the statement language data: a member added or converted here restates every grant's language digest in a commit a reviewer reads",
  },
];

/** A GitHub issue reference in a `SECOND_CONSUMER_PENDING` reason: `#` and a number, not followed by a word character. */
const ISSUE_REFERENCE = /#[1-9]\d*(?!\w)/;

/** The code extensions of core source: `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts`. */
export const CODE_FILE = /\.(c|m)?(t|j)sx?$/;
const TEST_CODE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
const CORE_ROOTS = ["src/", "bin/", "scripts/", "vscode-extension/src/"];
const TEST_ROOTS = ["tests/", "e2e/", "vscode-extension/test/"];
const PATH_TEST_ROOTS = ["tests/", "e2e/"];
const LEGACY_PROVIDERS = "src/lib/db/providers/";
const DECLARATION = /^src\/lib\/db\/engine-declarations\/([^/]+)\.json$/;
const PACKAGE = /^packages\/provider-([^/]+)\//;
const PACKAGE_DIRECTORY = /^packages\/([^/]+)\//;
const PACKAGE_TESTS = /^packages\/[^/]+\/tests\//;
const AGENT_LANGUAGE_DIR_FILE = /^src\/lib\/agent\/languages\/[^/]+\/./;
const LANGUAGES = "src/lib/languages/";
const LANGUAGE_ADMISSION = /^src\/lib\/db\/operations\/[^/]+-admission\.ts$/;
const PROVIDER_DOC = /^docs\/providers\/([^/]+)\.md$/;
const PROVIDER_INTEGRATION_TEST = /^tests\/integration\/db\/[^/]+-provider\.test\.ts$/;
const KEYED_TYPE =
  /\b(?:Record|Map|ReadonlyMap|WeakMap)<\s*(?:(?:Exclude|Extract)<\s*)?DatabaseType\b|\[\s*\w+\s+in\s+(?:(?:Exclude|Extract)<\s*)?DatabaseType\b/g;

function baseName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}

function lineCount(text: string): number {
  let newlines = 0;
  for (const char of text) if (char === "\n") newlines += 1;
  return newlines + (text !== "" && !text.endsWith("\n") ? 1 : 0);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The naming pattern over `ids`: group 2 holds an id in a quoted literal, group 3 an id as an object key. */
export function namingPattern(ids: readonly string[]): RegExp {
  const alternatives = [...ids]
    .sort((a, b) => b.length - a.length || a.localeCompare(b))
    .map(escapeRegExp)
    .join("|");
  return new RegExp(`(["'\`])(${alternatives})\\1|(?:^|[\\s{,;])(${alternatives})\\??\\s*:`, "g");
}

/** The ids a line names. An empty id set names nothing. */
function idsNamed(line: string, pattern: RegExp | null): Set<string> {
  const found = new Set<string>();
  if (pattern === null) return found;
  for (const match of line.matchAll(pattern)) found.add((match[2] ?? match[3]) as string);
  return found;
}

/** Files, lines and ids naming an engine over `files` after `exceptions`; `used` collects each entry applied. */
function scanNaming(
  tree: Tree,
  files: readonly string[],
  pattern: RegExp | null,
  exceptions: readonly Exception[],
  used: Set<Exception>,
): { files: number; lines: number; ids: Set<string> } {
  const result = { files: 0, lines: 0, ids: new Set<string>() };
  for (const file of files) {
    const own = exceptions.filter((entry) => entry.file === file);
    let lines = 0;
    for (const line of tree.read(file).split("\n")) {
      const found = idsNamed(line, pattern);
      if (found.size === 0) continue;
      const trimmed = line.trim();
      for (const entry of own) {
        if (entry.line === trimmed && entry.ids.every((id) => found.has(id))) {
          used.add(entry);
          for (const id of entry.ids) found.delete(id);
        }
      }
      if (found.size === 0) continue;
      lines += 1;
      for (const id of found) result.ids.add(id);
    }
    if (lines > 0) {
      result.files += 1;
      result.lines += lines;
    }
  }
  return result;
}

/** For each fork counter, every file of `files` holding its pattern, in the given order, with its lines holding it. */
function scanForks(tree: Tree, files: readonly string[]): Record<LegacyForkCounter, Record<string, number>> {
  const found = Object.fromEntries(LEGACY_FORKS.map(({ name }) => [name, {}])) as Record<
    LegacyForkCounter,
    Record<string, number>
  >;
  for (const file of files) {
    const lines = tree.read(file).split("\n");
    for (const { name, pattern } of LEGACY_FORKS) {
      const count = lines.filter((line) => pattern.test(line)).length;
      if (count > 0) found[name][file] = count;
    }
  }
  return found;
}

function totalLines(tree: Tree, files: readonly string[]): number {
  return files.reduce((sum, file) => sum + lineCount(tree.read(file)), 0);
}

function under(prefixes: readonly string[], file: string): boolean {
  return prefixes.some((prefix) => file.startsWith(prefix));
}

/** A grant register row as the ratchet counts it. */
interface CountedRow {
  readonly engine: string;
  readonly legacy: boolean;
  readonly reviewNotes: number;
  readonly statementLanguage: string | null;
  /** The row's `grants` and, when present, its `reasons`, the `engineGrant` form a legacy engine's grants are read in. */
  readonly grant: Readonly<Record<string, unknown>>;
}

/** The grant register's rows, refusing by name a register that is missing or is not an array of rows. */
function readRegisterRows(tree: Tree, files: readonly string[]): CountedRow[] {
  if (!files.includes(GRANT_REGISTER_FILE)) {
    throw new Error(
      `${GRANT_REGISTER_FILE} is missing, and the grant register holds other files, so its rows cannot be counted`,
    );
  }
  const text = tree.read(GRANT_REGISTER_FILE);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${GRANT_REGISTER_FILE} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!Array.isArray(value)) throw new Error(`${GRANT_REGISTER_FILE} is not a JSON array of rows`);
  return value.map((row: unknown, index) => {
    if (!isObject(row) || typeof row.engine !== "string") {
      throw new Error(`${GRANT_REGISTER_FILE}: row ${index} is not an object with a string engine`);
    }
    if (row.reasons !== undefined && !isObject(row.reasons)) {
      throw new Error(`${GRANT_REGISTER_FILE}: row ${index} (${row.engine}) has reasons that are not an object`);
    }
    if (!isObject(row.grants)) {
      throw new Error(`${GRANT_REGISTER_FILE}: row ${index} (${row.engine}) has grants that are not an object`);
    }
    const language = row.grants.statementLanguage;
    if (typeof language !== "string" && language !== null) {
      throw new Error(
        `${GRANT_REGISTER_FILE}: row ${index} (${row.engine}) has a grants.statementLanguage that is neither a string nor null`,
      );
    }
    return {
      engine: row.engine,
      legacy: Object.hasOwn(row, "legacy"),
      reviewNotes: row.reasons === undefined ? 0 : Object.keys(row.reasons).length,
      statementLanguage: language,
      grant: row.reasons === undefined ? { grants: row.grants } : { grants: row.grants, reasons: row.reasons },
    };
  });
}

/** The statement language ids exactly one engine speaks, over every row of the register. */
function singleEngineLanguages(rows: readonly CountedRow[]): string[] {
  const engines = new Map<string, Set<string>>();
  for (const { engine, statementLanguage } of rows) {
    if (statementLanguage === null) continue;
    const speakers = engines.get(statementLanguage) ?? new Set<string>();
    speakers.add(engine);
    engines.set(statementLanguage, speakers);
  }
  return [...engines].filter(([, speakers]) => speakers.size === 1).map(([language]) => language);
}

/** The top-level members of the parity ledger, each required. */
const LEDGER_MEMBERS = ["//", "surfaces", "gaps", "answerChanges"] as const;

/** The members of a gap row, each required; `foundIn` and `closedBy` are a string or null, `heldBy` is checked apart. */
const GAP_MEMBERS = [
  "id",
  "engine",
  "surface",
  "kind",
  "openedBy",
  "foundIn",
  "legacy",
  "now",
  "closingItem",
  "state",
  "closedBy",
  "heldBy",
] as const;

/** The members of an answer change row, each a required string. */
const ANSWER_CHANGE_MEMBERS = ["id", "engine", "surface", "openedBy", "legacy", "now", "why"] as const;

const NULLABLE_GAP_MEMBERS: ReadonlySet<string> = new Set(["foundIn", "closedBy"]);
const PULL_REQUEST_OR_ISSUE = /^#\d+$/;
const PATH_AT_COMMIT = /[\w./-]+@[0-9a-f]{9,40}/;
const QUOTES = ['"', "'", "`"] as const;

/** The test a closed gap is held by: a file of the tree and a test title it holds as a whole quoted literal. */
interface HeldBy {
  readonly file: string;
  readonly test: string;
}

/** A gap row of the parity ledger, of the ledger's shape. */
interface LedgerGap {
  readonly id: string;
  readonly engine: string;
  readonly surface: string;
  readonly kind: string;
  readonly openedBy: string;
  readonly foundIn: string | null;
  readonly legacy: string;
  readonly now: string;
  readonly closingItem: string;
  readonly state: string;
  readonly closedBy: string | null;
  readonly heldBy: HeldBy | null;
}

/** An answer change row of the parity ledger, of the ledger's shape. */
interface LedgerAnswerChange {
  readonly id: string;
  readonly engine: string;
  readonly surface: string;
  readonly openedBy: string;
  readonly legacy: string;
  readonly now: string;
  readonly why: string;
}

/** The parity ledger, of its shape; a tree without the file has an empty one. */
interface Ledger {
  readonly surfaces: Readonly<Record<string, string>>;
  readonly gaps: readonly LedgerGap[];
  readonly answerChanges: readonly LedgerAnswerChange[];
}

const EMPTY_LEDGER: Ledger = { surfaces: {}, gaps: [], answerChanges: [] };

/** The article a member's name takes in a refusal. */
function article(member: string): string {
  return /^[aeiou]/.test(member) ? "an" : "a";
}

/** Throws a refusal naming the first member `value` lacks, then the first it holds and `members` does not list. */
function requireExactMembers(
  value: Record<string, unknown>,
  members: readonly string[],
  label: string,
  refuse: (problem: string) => never,
): void {
  for (const member of members) {
    if (!Object.hasOwn(value, member)) refuse(`${label} lacks the member ${member}`);
  }
  for (const member of Object.keys(value)) {
    if (!members.includes(member)) refuse(`${label} has the unknown member ${member}`);
  }
}

/** The rows of the ledger's list `name`, each refused by name when it is not of `members`'s shape. */
function readLedgerRows(
  list: unknown,
  name: "gaps" | "answerChanges",
  members: readonly string[],
  refuse: (problem: string) => never,
): Record<string, unknown>[] {
  if (!Array.isArray(list)) return refuse(`${name} is not a list of rows`);
  return list.map((row: unknown, index) => {
    if (!isObject(row)) return refuse(`${name} row ${index} is not an object`);
    const label = `${name} row ${index}${typeof row.id === "string" ? ` (${row.id})` : ""}`;
    requireExactMembers(row, members, label, refuse);
    for (const member of members) {
      const value = row[member];
      if (member === "heldBy" && name === "gaps") {
        const held =
          value === null ||
          (isObject(value) &&
            Object.keys(value).length === 2 &&
            typeof value.file === "string" &&
            typeof value.test === "string");
        if (!held) {
          refuse(`${label} has a heldBy that is neither null nor an object of exactly a string file and a string test`);
        }
      } else if (name === "gaps" && NULLABLE_GAP_MEMBERS.has(member)) {
        if (typeof value !== "string" && value !== null) {
          refuse(`${label} has ${article(member)} ${member} that is neither a string nor null`);
        }
      } else if (typeof value !== "string") {
        refuse(`${label} has ${article(member)} ${member} that is not a string`);
      }
    }
    return row;
  });
}

/**
 * The parity ledger's text, read as JSON and refused by name when it is not of the ledger's shape: a ledger the ratchet
 * cannot read never counts as no gaps.
 */
function readLedger(text: string): Ledger {
  const refuse = (problem: string): never => {
    throw new Error(`${PARITY_LEDGER_FILE}: ${problem}`);
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${PARITY_LEDGER_FILE} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!isObject(value)) return refuse("the ledger is not a JSON object");
  requireExactMembers(value, LEDGER_MEMBERS, "the ledger", refuse);
  const rule = value["//"];
  if (!Array.isArray(rule) || !rule.every((sentence) => typeof sentence === "string")) {
    refuse("// is not a list of strings");
  }
  const surfaces = value.surfaces;
  if (!isObject(surfaces) || !Object.values(surfaces).every((sentence) => typeof sentence === "string")) {
    return refuse("surfaces is not an object of sentences");
  }
  const gaps = readLedgerRows(value.gaps, "gaps", GAP_MEMBERS, refuse) as unknown as LedgerGap[];
  const answerChanges = readLedgerRows(
    value.answerChanges,
    "answerChanges",
    ANSWER_CHANGE_MEMBERS,
    refuse,
  ) as unknown as LedgerAnswerChange[];
  return { surfaces: surfaces as Record<string, string>, gaps, answerChanges };
}

/**
 * Whether `file` may hold a closed gap: test code (`TEST_CODE_FILE`) under `TEST_ROOTS` or a package's own
 * `packages/<directory>/tests/`. Any other file, the ledger itself included, holds quoted strings that are no test.
 */
function isHeldByTestCode(file: string): boolean {
  return TEST_CODE_FILE.test(file) && (under(TEST_ROOTS, file) || PACKAGE_TESTS.test(file));
}

/**
 * What is wrong with `test` as a test title `file` holds, or null: `file` must be test code (`isHeldByTestCode`), in
 * the tree, and hold `test` as a whole quoted literal (`"title"`, `'title'` or a backtick pair). The answer names the
 * file or the title, for its caller to lead.
 */
function testTitleProblem(file: string, test: string, files: ReadonlySet<string>, tree: Tree): string | null {
  if (!isHeldByTestCode(file)) return `${file}, which is no test code file`;
  if (!files.has(file)) return `${file}, which the tree does not hold`;
  const text = tree.read(file);
  if (!QUOTES.some((quote) => text.includes(`${quote}${test}${quote}`))) {
    return `the test "${test}", which ${file} holds as no whole quoted literal`;
  }
  return null;
}

/** Every refused row of a ledger of the right shape, in row order, gaps first, each message naming its row. */
function ledgerRefusals(
  ledger: Ledger,
  packaged: ReadonlySet<string>,
  files: ReadonlySet<string>,
  tree: Tree,
): string[] {
  const refusals: string[] = [];
  const unpackaged = (engine: string) => `names the engine ${engine}, which no provider package of the tree serves`;
  const gapIds = new Set<string>();
  for (const gap of ledger.gaps) {
    const refuse = (problem: string) => refusals.push(`${PARITY_LEDGER_FILE}: gap ${gap.id} ${problem}`);
    if (!Object.hasOwn(ledger.surfaces, gap.surface)) {
      refuse(`names the surface ${gap.surface}, which the ledger's surfaces do not list`);
    }
    if (!packaged.has(gap.engine)) refuse(unpackaged(gap.engine));
    if (gap.id !== `${gap.engine}/${gap.surface}`)
      refuse(`is not its engine and surface, ${gap.engine}/${gap.surface}`);
    if (gapIds.has(gap.id)) refuse("is listed twice");
    gapIds.add(gap.id);
    if (gap.kind === "found") {
      if (gap.foundIn === null) refuse("is a found gap with no foundIn");
    } else if (gap.kind === "switch") {
      if (gap.foundIn !== null) refuse("is a switch gap with a foundIn, which only a found gap has");
    } else {
      refuse(`has the kind ${gap.kind}, which is neither switch nor found`);
    }
    if (gap.state !== "open" && gap.state !== "closed") {
      refuse(`has the state ${gap.state}, which is neither open nor closed`);
    }
    if (!PULL_REQUEST_OR_ISSUE.test(gap.openedBy)) refuse(`has an openedBy that is not #<number>: ${gap.openedBy}`);
    if (gap.closedBy !== null && !PULL_REQUEST_OR_ISSUE.test(gap.closedBy)) {
      refuse(`has a closedBy that is not #<number>: ${gap.closedBy}`);
    }
    if (gap.closingItem === "") refuse("has no closingItem");
    if (gap.state === "open") {
      if (gap.closedBy !== null) refuse("is open and has a closedBy");
      if (gap.heldBy !== null) refuse("is open and has a heldBy");
    } else if (gap.state === "closed") {
      if (gap.closedBy === null) refuse("is closed with no closedBy");
      if (gap.heldBy === null) {
        refuse("is closed with no heldBy");
      } else {
        const problem = testTitleProblem(gap.heldBy.file, gap.heldBy.test, files, tree);
        if (problem !== null) refuse(`is held by ${problem}`);
      }
    }
    if (!PATH_AT_COMMIT.test(gap.legacy)) refuse("has a legacy answer that names no path at a commit (<path>@<sha>)");
  }
  const changeIds = new Set<string>();
  for (const change of ledger.answerChanges) {
    const refuse = (problem: string) => refusals.push(`${PARITY_LEDGER_FILE}: answer change ${change.id} ${problem}`);
    if (!packaged.has(change.engine)) refuse(unpackaged(change.engine));
    if (change.id !== `${change.engine}/${change.surface}`) {
      refuse(`is not its engine and surface, ${change.engine}/${change.surface}`);
    }
    if (changeIds.has(change.id)) refuse("is listed twice");
    changeIds.add(change.id);
    for (const member of ANSWER_CHANGE_MEMBERS) {
      if (change[member] === "") refuse(`has an empty ${member}`);
    }
  }
  return refusals;
}

/** Whether a file is a statement language module, counted by `statementLanguages.lines`. */
function isStatementLanguageModule(file: string): boolean {
  return file.startsWith(LANGUAGES) || AGENT_LANGUAGE_DIR_FILE.test(file) || LANGUAGE_ADMISSION.test(file);
}

/** A `$ref` of the form `#/$defs/<name>`, the one form the language definitions may use. */
const DEFINITION_REFERENCE = /^#\/\$defs\/([^/]+)$/;

/** Every `$ref` value anywhere inside `node`, a JSON value. */
function referencesIn(node: unknown): unknown[] {
  const found: unknown[] = [];
  const pending: unknown[] = [node];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (Array.isArray(next)) pending.push(...next);
    else if (isObject(next)) {
      for (const [key, value] of Object.entries(next)) {
        if (key === "$ref") found.push(value);
        else pending.push(value);
      }
    }
  }
  return found;
}

/**
 * The lines of the SDK's statement language definitions: every `$defs` member reachable through `$ref` from
 * `$defs.engineDeclaration.properties.statementLanguageData`, each once, printed by `JSON.stringify` at indent 2.
 * A schema that is not JSON, holds no such root, or holds a reference that is not `#/$defs/<name>` or names no member
 * is refused by name.
 */
function languageSchemaLines(text: string): number {
  let schema: unknown;
  try {
    schema = JSON.parse(text);
  } catch (error) {
    throw new Error(`${LANGUAGE_SCHEMA_FILE} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  const definitions = isObject(schema) && isObject(schema.$defs) ? schema.$defs : {};
  const declaration = definitions.engineDeclaration;
  const properties = isObject(declaration) ? declaration.properties : undefined;
  const root = isObject(properties) ? properties.statementLanguageData : undefined;
  if (!isObject(root)) {
    throw new Error(
      `${LANGUAGE_SCHEMA_FILE} holds no $defs.engineDeclaration.properties.statementLanguageData, the root of the language definitions`,
    );
  }
  const reached = new Set<string>();
  const pending = referencesIn(root);
  for (let reference = pending.pop(); reference !== undefined; reference = pending.pop()) {
    const name = typeof reference === "string" ? DEFINITION_REFERENCE.exec(reference)?.[1] : undefined;
    if (name === undefined) {
      throw new Error(
        `${LANGUAGE_SCHEMA_FILE}: the language definitions hold the reference ${JSON.stringify(reference)}, not one of the form #/$defs/<name>`,
      );
    }
    if (!Object.hasOwn(definitions, name)) {
      throw new Error(
        `${LANGUAGE_SCHEMA_FILE}: the language definitions reference #/$defs/${name}, which the schema does not define`,
      );
    }
    if (reached.has(name)) continue;
    reached.add(name);
    pending.push(...referencesIn(definitions[name]));
  }
  return [...reached].reduce((sum, name) => sum + lineCount(JSON.stringify(definitions[name], null, 2)), 0);
}

/**
 * The language machinery report: the lines of `LANGUAGE_MACHINERY_MODULES` plus the lines of the SDK's statement
 * language definitions in `LANGUAGE_SCHEMA_FILE`. A tree holding none of these files reports 0; one holding some but not
 * all is refused by name, so a missing file is never read as zero lines.
 */
function languageMachineryLines(tree: Tree, files: readonly string[]): number {
  const machinery = [...LANGUAGE_MACHINERY_MODULES, LANGUAGE_SCHEMA_FILE];
  const missing = machinery.filter((file) => !files.includes(file));
  if (missing.length === machinery.length) return 0;
  if (missing.length > 0) {
    throw new Error(
      `the language machinery files ${missing.join(", ")} are missing while the tree holds the others, so the language machinery report cannot be counted`,
    );
  }
  return totalLines(tree, LANGUAGE_MACHINERY_MODULES) + languageSchemaLines(tree.read(LANGUAGE_SCHEMA_FILE));
}

/** A step of a contract member's path: a property, an array's items (`[]`) or the values of a map (`{}`). */
type MemberStep = { readonly property: string } | "[]" | "{}";

/** A member's name: its property names joined by `.`, with `[]` and `{}` appended to the step before them. */
function memberName(steps: readonly MemberStep[]): string {
  let name = "";
  for (const step of steps) {
    if (step === "[]" || step === "{}") name += step;
    else name += name === "" ? step.property : `.${step.property}`;
  }
  return name;
}

/** The applicator keywords the contract member walk does not read; a node holding one is refused by name. */
const UNREAD_KEYWORDS = [
  "allOf",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas",
  "prefixItems",
  "contains",
  "patternProperties",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
  "additionalItems",
  "$dynamicRef",
] as const;

/** The root of the engine members the walk counts: an engine of the manifest's `engines`. */
const ENGINE_MEMBER_ROOT = "engines[]";

/** Where the walk reads the connection field names, the string enum of an engine's `connection.fields` items. */
const FIELD_NAME_PATH = "engines[].connection.fields[]";

/** The prefix of a field name member's name; the name follows it. */
const FIELD_NAME_MEMBER = "engines[].connection.fields=";

/**
 * The reference of the `oneOf` or `anyOf` branch that holds a field an engine declares for itself, a free name of a
 * pattern: such a name is the engine's own, no member of the contract, so the walk follows every other branch of that
 * node and never this one (`declaredNameBranches`).
 */
const DECLARED_FIELD_NAME_REFERENCE = "#/$defs/declaredFieldName";

/**
 * The branches the walk follows of `node`'s `oneOf` or `anyOf` (`keyword`) where one of them references
 * `DECLARED_FIELD_NAME_REFERENCE`: every branch but that one, since a name an engine declares for itself is no contract
 * member, so such a node holds no branch form, wherever it stands (the connection's fields and the field of each dialog
 * list alike); undefined where no branch references it. Refused by name, `at` the node's path, where a branch is not a
 * reference alone, since a branch form beside the declared name would go uncounted.
 */
function declaredNameBranches(
  node: Record<string, unknown>,
  keyword: "oneOf" | "anyOf",
  at: string,
): readonly unknown[] | undefined {
  const branches = node[keyword];
  if (!Array.isArray(branches)) return undefined;
  const declares = (branch: unknown) => isObject(branch) && branch.$ref === DECLARED_FIELD_NAME_REFERENCE;
  if (!branches.some(declares)) return undefined;
  const referencesAlone = branches.every(
    (branch) => isObject(branch) && Object.keys(branch).length === 1 && typeof branch.$ref === "string",
  );
  if (!referencesAlone) {
    refuseWalk(
      `holds a ${keyword} at ${at} with a branch beside ${DECLARED_FIELD_NAME_REFERENCE} that is not a reference alone, so a branch form there would go uncounted`,
    );
  }
  return branches.filter((branch) => !declares(branch));
}

/** Refuses the contract member walk by name. */
function refuseWalk(problem: string): never {
  throw new Error(`${LANGUAGE_SCHEMA_FILE}: the contract member walk ${problem}`);
}

/** The annotation keywords a branch may hold beside `$ref` or `type: "null"` and still be a plain reference or null. */
const ANNOTATION_KEYWORDS = ["description", "title", "$comment"];

/** A step of a JSON Pointer into the schema, escaped as RFC 6901 escapes it (`~` as `~0`, `/` as `~1`). */
function pointerStep(name: string): string {
  return name.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** Whether `branch` is exactly the null type, perhaps annotated: a branch that states nothing, since null states nothing. */
function isNullBranch(branch: unknown): boolean {
  return (
    isObject(branch) &&
    branch.type === "null" &&
    Object.keys(branch).every((key) => key === "type" || ANNOTATION_KEYWORDS.includes(key))
  );
}

/** A branch form: one branch of a `oneOf` or `anyOf`, named `<path>|<discriminator>`, and its JSON Pointer. */
interface BranchForm {
  readonly name: string;
  readonly pointer: string;
}

/**
 * A `oneOf` or `anyOf` node the walk reaches, at most one at each instance path: its keyword, its JSON Pointer, the
 * steps of its path, and its branch forms (none for a node of one form and null, which is the member at its path).
 */
interface BranchNode {
  readonly keyword: "oneOf" | "anyOf";
  readonly pointer: string;
  readonly steps: readonly MemberStep[];
  readonly branches: readonly BranchForm[];
}

/**
 * A member at a property path: its steps, the JSON Pointer of every property schema the walk reaches at its path (and
 * of its `oneOf` or `anyOf` node when it is nullable), whether some node leaves it out of its `required`, and whether
 * it is a nullable member (a node of exactly one form and null).
 */
interface PathMember {
  readonly steps: readonly MemberStep[];
  readonly pointers: readonly string[];
  readonly optional: boolean;
  readonly nullable: boolean;
}

/**
 * The manifest schema's contract members: each property and nullable member, by name, the connection field names,
 * and each `oneOf` or `anyOf` node holding branch forms, by its path.
 */
interface ContractMembers {
  readonly pathMembers: ReadonlyMap<string, PathMember>;
  readonly fieldNames: readonly string[];
  readonly branchNodes: ReadonlyMap<string, BranchNode>;
}

/**
 * The discriminator of a branch form: the `const` of its `properties.kind`, read on the branch and then on each
 * definition its `$ref` chain reaches; else the definition its own `$ref` names; else `#<index>`. A chain that comes
 * back to a definition stops there, since the walk refuses that recursion by name.
 */
function branchDiscriminator(branch: unknown, index: number, definitions: Record<string, unknown>): string {
  const seen = new Set<string>();
  for (let node = branch; isObject(node); ) {
    const kind = isObject(node.properties) && isObject(node.properties.kind) ? node.properties.kind.const : undefined;
    if (typeof kind === "string") return kind;
    const reference = typeof node.$ref === "string" ? DEFINITION_REFERENCE.exec(node.$ref)?.[1] : undefined;
    if (reference === undefined || seen.has(reference)) break;
    seen.add(reference);
    node = definitions[reference];
  }
  const own =
    isObject(branch) && typeof branch.$ref === "string" ? DEFINITION_REFERENCE.exec(branch.$ref)?.[1] : undefined;
  return own !== undefined && Object.hasOwn(definitions, own) ? own : `#${index}`;
}

/**
 * The contract members of the manifest schema, walked from the root through `$ref`, `properties`, `items`, `oneOf`,
 * `anyOf` and a schema-valued `additionalProperties`. Every property is recorded with the JSON Pointer of each schema
 * the walk reaches at its path, optional when some node leaves it out of its `required` and required otherwise (its
 * none value, if any, read by `noneValue`), and the string enums the walk reaches at `FIELD_NAME_PATH` hold the field
 * names, every name of each.
 * A `oneOf` or `anyOf` node elsewhere holds branch forms: each branch but a null one is a member named
 * `<path>|<discriminator>` (`branchDiscriminator`). A node of exactly one form and null is instead the nullable member
 * at its path, counted once with the property member of that path, and a node one of whose branches references
 * `DECLARED_FIELD_NAME_REFERENCE` only admits an engine's own name beside a core one, so it holds no branch form and
 * the walk follows its other branches only (`declaredNameBranches`), wherever it stands: at `FIELD_NAME_PATH` and at
 * the field of each dialog list alike. The branches at `FIELD_NAME_PATH` are read for field names only, and the names
 * an engine declares for itself are no contract member, so the walk counts none of them.
 * Refused by name, so a schema the walk cannot read never counts as fewer members: a recursive definition, a reference
 * not of the form `#/$defs/<name>` or naming no member, a keyword of `UNREAD_KEYWORDS`, two branches of one node with
 * one name or two branching nodes at one path (a stated value could not be told apart), a declared name branch beside
 * a branch that is not a reference alone, a walk that never reaches
 * `ENGINE_MEMBER_ROOT` or `FIELD_NAME_PATH` (a schema change that moves either updates the walk in the same pull
 * request), and a node at `FIELD_NAME_PATH` that holds no string enum and no `$ref`, `oneOf` or `anyOf` the walk
 * follows to nodes that do, so a branch with a free string name is refused even beside a branch holding an enum, but
 * for the declared name branch.
 */
function contractMembers(schema: Record<string, unknown>): ContractMembers {
  const definitions = isObject(schema.$defs) ? schema.$defs : {};
  const pathMembers = new Map<string, PathMember>();
  const addMember = (
    steps: readonly MemberStep[],
    pointer: string,
    reading: { readonly optional: boolean; readonly nullable: boolean },
  ): void => {
    const name = memberName(steps);
    const earlier = pathMembers.get(name);
    const pointers = earlier?.pointers ?? [];
    pathMembers.set(name, {
      steps,
      pointers: pointers.includes(pointer) ? pointers : [...pointers, pointer],
      optional: (earlier?.optional ?? false) || reading.optional,
      nullable: (earlier?.nullable ?? false) || reading.nullable,
    });
  };
  const branchNodes = new Map<string, BranchNode>();
  const reached = new Set<string>();
  const fieldNames = new Set<string>();
  const recordBranches = (
    node: Record<string, unknown>,
    keyword: "oneOf" | "anyOf",
    steps: readonly MemberStep[],
    pointer: string,
  ): void => {
    const branches = node[keyword] as unknown[];
    const name = memberName(steps);
    const earlier = branchNodes.get(name);
    if (earlier !== undefined) {
      if (earlier.pointer === pointer && earlier.keyword === keyword) return;
      refuseWalk(
        `reaches two oneOf or anyOf nodes at ${name}, ${earlier.pointer} and ${pointer}, so it cannot tell which one a stated value entered`,
      );
    }
    const forms = branches.flatMap((branch, index) => (isNullBranch(branch) ? [] : [{ branch, index }]));
    if (forms.length === 1 && branches.length === 2) {
      addMember(steps, pointer, { optional: false, nullable: true });
      branchNodes.set(name, { keyword, pointer, steps, branches: [] });
      return;
    }
    const named: BranchForm[] = [];
    for (const { branch, index } of forms) {
      const form = `${name}|${branchDiscriminator(branch, index, definitions)}`;
      if (named.some((other) => other.name === form)) {
        refuseWalk(
          `names two branches of the ${keyword} at ${pointer} ${form}, so it cannot tell their consumers apart`,
        );
      }
      named.push({ name: form, pointer: `${pointer}/${keyword}/${index}` });
    }
    branchNodes.set(name, { keyword, pointer, steps, branches: named });
  };
  const walk = (node: unknown, steps: readonly MemberStep[], pointer: string, onPath: ReadonlySet<string>): void => {
    if (!isObject(node)) return;
    const name = memberName(steps);
    const at = name === "" ? "the root" : name;
    const atFieldNames = name === FIELD_NAME_PATH;
    const declaredOneOf = declaredNameBranches(node, "oneOf", at);
    const declaredAnyOf = declaredNameBranches(node, "anyOf", at);
    const oneOf = declaredOneOf ?? (Array.isArray(node.oneOf) ? node.oneOf : undefined);
    const anyOf = declaredAnyOf ?? (Array.isArray(node.anyOf) ? node.anyOf : undefined);
    for (const keyword of UNREAD_KEYWORDS) {
      if (Object.hasOwn(node, keyword)) refuseWalk(`does not read the keyword ${keyword}, at ${at}`);
    }
    reached.add(name);
    if (atFieldNames) {
      const values = node.enum;
      const follows =
        Object.hasOwn(node, "$ref") ||
        (oneOf !== undefined && oneOf.length > 0) ||
        (anyOf !== undefined && anyOf.length > 0);
      if (Array.isArray(values) && values.length > 0 && values.every((value) => typeof value === "string")) {
        for (const value of values) fieldNames.add(value);
      } else if (Object.hasOwn(node, "enum") || !follows) {
        refuseWalk(`reaches ${FIELD_NAME_PATH} and finds no string enum of field names there`);
      }
    }
    if (Object.hasOwn(node, "$ref")) {
      const reference = node.$ref;
      const definition = typeof reference === "string" ? DEFINITION_REFERENCE.exec(reference)?.[1] : undefined;
      if (definition === undefined) {
        refuseWalk(`holds the reference ${JSON.stringify(reference)} at ${at}, not one of the form #/$defs/<name>`);
      }
      if (!Object.hasOwn(definitions, definition)) {
        refuseWalk(`references #/$defs/${definition} at ${at}, which the schema does not define`);
      }
      if (onPath.has(definition)) {
        refuseWalk(
          `reaches #/$defs/${definition} inside itself at ${at}, and a recursive definition has no finite member list`,
        );
      }
      walk(definitions[definition], steps, `/$defs/${pointerStep(definition)}`, new Set([...onPath, definition]));
    }
    for (const [keyword, followed, declared] of [
      ["oneOf", oneOf, declaredOneOf],
      ["anyOf", anyOf, declaredAnyOf],
    ] as const) {
      if (followed === undefined) continue;
      if (!atFieldNames && declared === undefined) recordBranches(node, keyword, steps, pointer);
      (node[keyword] as unknown[]).forEach((branch: unknown, index: number) => {
        if (followed.includes(branch)) walk(branch, steps, `${pointer}/${keyword}/${index}`, onPath);
      });
    }
    if (isObject(node.items)) walk(node.items, [...steps, "[]"], `${pointer}/items`, onPath);
    if (isObject(node.additionalProperties)) {
      walk(node.additionalProperties, [...steps, "{}"], `${pointer}/additionalProperties`, onPath);
    }
    if (isObject(node.properties)) {
      const required = Array.isArray(node.required) ? node.required : [];
      for (const [property, value] of Object.entries(node.properties)) {
        const member = [...steps, { property }];
        const at = `${pointer}/properties/${pointerStep(property)}`;
        addMember(member, at, { optional: !required.includes(property), nullable: false });
        walk(value, member, at, onPath);
      }
    }
  };
  walk(schema, [], "", new Set());
  if (!reached.has(ENGINE_MEMBER_ROOT)) {
    refuseWalk(
      `does not reach ${ENGINE_MEMBER_ROOT}, the root of the engine members it counts; a manifest schema change that moves it updates the walk in the same pull request`,
    );
  }
  if (!reached.has(FIELD_NAME_PATH)) {
    refuseWalk(
      `does not reach ${FIELD_NAME_PATH}, where it reads the connection field names; a manifest schema change that moves it updates the walk in the same pull request`,
    );
  }
  return { pathMembers, fieldNames: [...fieldNames], branchNodes };
}

/**
 * A validator for a JSON Pointer into the schema, given what the walk reached there (named in a refusal).
 */
type PointerValidator = (pointer: string, reaching: string) => ValidateFunction;

/**
 * The validators of the schema's JSON Pointers: the schema compiled once, on the first pointer asked for, with ajv's
 * JSON Schema 2020-12 entry in strict mode with every error reported, as the SDK's `compileManifestValidator` compiles
 * it, and each pointer compiled once as a reference `<$id>#<pointer>` into it, the form that validator compiles its
 * envelope by (the pointer's steps URI-encoded, as ajv's own `escapeFragment` encodes them). The walk compiles each
 * branch form and each schema at a required member this way. Refused by name: a schema with no string `$id` to
 * compile a pointer under, naming what first needed one, and a schema ajv refuses, with ajv's message.
 */
function pointerValidators(schema: Record<string, unknown>): PointerValidator {
  let ajv: Ajv2020 | undefined;
  const validators = new Map<string, ValidateFunction>();
  return (pointer, reaching) => {
    const known = validators.get(pointer);
    if (known !== undefined) return known;
    if (typeof schema.$id !== "string") {
      refuseWalk(
        `reaches ${reaching} in a schema with no string $id, under which it compiles each branch form and each required member's schema`,
      );
    }
    if (ajv === undefined) {
      ajv = new Ajv2020({ strict: true, allErrors: true });
      try {
        ajv.compile(schema);
      } catch (error) {
        refuseWalk(`cannot compile the schema with ajv: ${(error as Error).message}`);
      }
    }
    const fragment = pointer.split("/").map(encodeURIComponent).join("/");
    const validate = ajv.compile({ $ref: `${schema.$id}#${fragment}` });
    validators.set(pointer, validate);
    return validate;
  };
}

/** Each branch form's validator, by its name (`pointerValidators`). */
function branchValidators(
  validator: PointerValidator,
  nodes: readonly BranchNode[],
): ReadonlyMap<string, ValidateFunction> {
  const validators = new Map<string, ValidateFunction>();
  for (const node of nodes) {
    for (const form of node.branches) {
      validators.set(form.name, validator(form.pointer, `a oneOf or anyOf branch form at ${memberName(node.steps)}`));
    }
  }
  return validators;
}

/**
 * The three values that can say an engine states nothing at a member, by their JSON spelling. `0`, `""` and `{}` are
 * values, never none.
 */
const NONE_VALUES = { null: null, false: false, "[]": [] } as const;
type NoneValue = keyof typeof NONE_VALUES;

/** Whether `found` is the none value `none`, an empty list compared as an empty array. */
function isNone(found: unknown, none: NoneValue): boolean {
  return none === "[]" ? Array.isArray(found) && found.length === 0 : found === NONE_VALUES[none];
}

/**
 * The value that says an engine states nothing at a path member, or undefined when the member is no path member. An
 * optional or nullable member's none value is null (an optional member's none is its absence, and an explicit null
 * states nothing either). A required member's is read from the values among `NONE_VALUES` each schema at its path
 * admits, as the validator answers: null when every schema admits null, whatever else they admit; else the one value
 * every schema admits alone; and no none value when a schema admits two values but null, none at all, or one the
 * others do not, so a required enum, number or name, and a member whose branches disagree, is no path member.
 */
function noneValue(name: string, member: PathMember, validator: PointerValidator): NoneValue | undefined {
  if (member.optional || member.nullable) return "null";
  const candidates = Object.keys(NONE_VALUES) as NoneValue[];
  const admitted = member.pointers.map((pointer) => {
    const validate = validator(pointer, `the required member ${name}`);
    return candidates.filter((none) => validate(structuredClone(NONE_VALUES[none])));
  });
  if (admitted.every((values) => values.includes("null"))) return "null";
  const [first] = admitted[0] ?? [];
  return first !== undefined && admitted.every((values) => values.length === 1 && values[0] === first)
    ? first
    : undefined;
}

/** A file's text read as a JSON object, refused by name when it is not JSON or not an object. */
function readJsonObject(tree: Tree, file: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(tree.read(file));
  } catch (error) {
    throw new Error(`${file} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!isObject(value)) throw new Error(`${file} is not a JSON object`);
  return value;
}

/** A shipped engine as the contract reading reads it: its id, the file stating it, and its instance. */
interface ShippedEngine {
  readonly id: string;
  readonly source: string;
  readonly packaged: boolean;
  readonly instance: Readonly<Record<string, unknown>>;
}

/** An engine package's manifest, read for the engines it serves and its package-level members. */
interface ShippedPackage {
  /** The package's directory name, the `<name>` of `packages/provider-<name>/`. */
  readonly id: string;
  readonly file: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  /** Its manifest's engines, in order, each an object with a string `id`. */
  readonly engines: readonly Readonly<Record<string, unknown> & { readonly id: string }>[];
}

/**
 * Every engine package of the tree (a `packages/provider-<name>/` directory holding a file, other than a non-engine
 * package), its manifest `packages/provider-<name>/libredb-provider.json` read for the engines it serves, sorted by
 * directory name. The one source of packaged engine ids: an engine package with no manifest, a manifest that is not a JSON
 * object, whose `engines` is not an array or whose engine has no string `id`, and an engine id two manifests state are
 * refused by name, thrown.
 */
function enginePackages(tree: Tree, files: readonly string[], nonEngine: ReadonlySet<string>): ShippedPackage[] {
  const fileSet = new Set(files);
  const directories = new Set<string>();
  for (const file of files) {
    const id = PACKAGE.exec(file)?.[1];
    if (id !== undefined && !nonEngine.has(`provider-${id}`)) directories.add(id);
  }
  const stating = new Map<string, string>();
  return [...directories].sort().map((id) => {
    const file = `packages/provider-${id}/libredb-provider.json`;
    if (!fileSet.has(file)) {
      throw new Error(
        `packages/provider-${id}/ holds no libredb-provider.json, so the engines it serves cannot be read`,
      );
    }
    const manifest = readJsonObject(tree, file);
    if (!Array.isArray(manifest.engines)) throw new Error(`${file}: engines is not an array`);
    const engines = manifest.engines.map((engine: unknown, index) => {
      if (!isObject(engine) || typeof engine.id !== "string") {
        throw new Error(`${file}: engine ${index} is not an object with a string id`);
      }
      const earlier = stating.get(engine.id);
      if (earlier !== undefined) {
        throw new Error(`the engine ${engine.id} is stated twice, by ${earlier} and by ${file}`);
      }
      stating.set(engine.id, file);
      return engine as Readonly<Record<string, unknown> & { readonly id: string }>;
    });
    return { id, file, manifest, engines };
  });
}

/**
 * The shipped engines and packages: every engine declaration, its instance holding its legacy register row's grants
 * (`grants` and `reasons`) as its `grants` member when the tree holds the register, and every engine of every engine
 * package's manifest. Every input the reading cannot read is refused by name.
 */
function shippedEngines(
  tree: Tree,
  declarations: readonly string[],
  packages: readonly ShippedPackage[],
  registerRows: readonly CountedRow[] | null,
): ShippedEngine[] {
  const engines: ShippedEngine[] = [];
  const add = (engine: ShippedEngine) => {
    const earlier = engines.find(({ id }) => id === engine.id);
    if (earlier !== undefined) {
      throw new Error(`the engine ${engine.id} is stated twice, by ${earlier.source} and by ${engine.source}`);
    }
    const connection = engine.instance.connection;
    const fields = isObject(connection) ? connection.fields : undefined;
    if (fields !== undefined && !(Array.isArray(fields) && fields.every((field) => typeof field === "string"))) {
      throw new Error(
        `${engine.source}: the engine ${engine.id} has a connection.fields that is not an array of strings`,
      );
    }
    engines.push(engine);
  };
  for (const file of declarations) {
    const id = DECLARATION.exec(file)?.[1] as string;
    const declared = readJsonObject(tree, file);
    if (registerRows === null) {
      add({ id, source: file, packaged: false, instance: declared });
      continue;
    }
    const row = registerRows.find((candidate) => candidate.legacy && candidate.engine === id);
    if (row === undefined)
      throw new Error(`${file} has no legacy row in ${GRANT_REGISTER_FILE}, so its grants cannot be read`);
    if (Object.hasOwn(declared, "grants")) {
      throw new Error(`${file} holds its own grants, and the grant register's legacy row for ${id} states them`);
    }
    add({ id, source: file, packaged: false, instance: { ...declared, grants: row.grant } });
  }
  for (const { file, engines: served } of packages) {
    for (const engine of served) add({ id: engine.id, source: file, packaged: true, instance: engine });
  }
  return engines;
}

/** Every value at `steps` inside `value`; an absent member yields none. */
function valuesAt(value: unknown, steps: readonly MemberStep[]): unknown[] {
  let values: unknown[] = [value];
  for (const step of steps) {
    const next: unknown[] = [];
    for (const current of values) {
      if (step === "[]") {
        if (Array.isArray(current)) next.push(...current);
      } else if (step === "{}") {
        if (isObject(current)) next.push(...Object.values(current));
      } else if (isObject(current) && Object.hasOwn(current, step.property)) {
        next.push(current[step.property]);
      }
    }
    values = next;
  }
  return values;
}

/** Whether the values one engine or package holds at a member state it: one of them is other than its none value. */
function states(values: readonly unknown[], none: NoneValue): boolean {
  return values.some((found) => !isNone(found, none));
}

/**
 * The contract reading: every contract member's consumers, the stale `SECOND_CONSUMER_PENDING` and `STAMPED_MEMBERS`
 * entries and never-converted segments, and the stamped member guard's refusals.
 */
interface ContractReading {
  /** Each member with one consumer and no pending entry excusing it, to that consumer. */
  readonly singles: Readonly<Record<string, string>>;
  /** Each member a pending entry excuses, to its one consumer. */
  readonly pending: Readonly<Record<string, string>>;
  /** Each branch form member, by name, to its consumers, sorted. */
  readonly branchForms: Readonly<Record<string, readonly string[]>>;
  readonly stale: readonly string[];
  /** The refusal of each stamped member outside the never-converted segments that no `STAMPED_MEMBERS` entry names. */
  readonly stamped: readonly string[];
  /** The members of the `STAMPED_MEMBERS` entries that are `unclassified` and not stale, sorted. */
  readonly unclassifiedStamped: readonly string[];
}

/** A required member with a none value, as the stamped member guard reads it. */
interface RequiredReading {
  readonly none: NoneValue;
  /** The engines or packages holding it at any value at least once. */
  readonly holders: number;
  /** The engines or packages stating it: holding it at least once at a value other than its none value. */
  readonly consumers: number;
}

/** Whether `member` is `segment` or lies under it: `<segment>.`, `<segment>[]` or `<segment>{}` and more. */
function underSegment(member: string, segment: string): boolean {
  return member === segment || [".", "[]", "{}"].some((step) => member.startsWith(`${segment}${step}`));
}

/**
 * The stamped member guard over the required members' readings: the refusal of each stamped member (a required member
 * with a none value and more holders than consumers, however many consumers) outside the never-converted segments
 * that no entry names; the stale entries and segments; and the unclassified entries' members.
 */
function stampedReading(
  required: ReadonlyMap<string, RequiredReading>,
  reached: ReadonlySet<string>,
  entries: readonly StampedMember[],
  segments: readonly NeverConvertedSegment[],
  files: ReadonlySet<string>,
  tree: Tree,
): { stale: string[]; stamped: string[]; unclassified: string[] } {
  const stale: string[] = [];
  for (const { segment } of segments) {
    if (!reached.has(segment)) {
      stale.push(`NEVER_CONVERTED_SEGMENTS: ${segment} is no member the contract member walk reaches`);
    }
  }
  const segmentOf = (member: string) => segments.find(({ segment }) => underSegment(member, segment))?.segment;
  const listed = new Set<string>();
  const unclassified: string[] = [];
  for (const entry of entries) {
    const problems: string[] = [];
    if (listed.has(entry.member)) problems.push("is listed twice");
    listed.add(entry.member);
    const reading = required.get(entry.member);
    if (reading === undefined) problems.push("is no required member with a none value");
    const segment = segmentOf(entry.member);
    if (segment !== undefined) problems.push(`lies under the never-converted segment ${segment}`);
    if (entry.reason === "") problems.push("has an empty reason");
    if (entry.fails === "unclassified") {
      if (entry.probe !== undefined) {
        problems.push("is unclassified and names a probe, which only a classified entry has");
      }
    } else if (entry.probe === undefined) {
      problems.push("is classified and names no probe");
    } else {
      const problem = testTitleProblem(entry.probe.file, entry.probe.test, files, tree);
      if (problem !== null) problems.push(`names the probe ${problem}`);
    }
    for (const problem of problems) stale.push(`STAMPED_MEMBERS: ${entry.member} ${problem}`);
    if (problems.length === 0 && entry.fails === "unclassified") unclassified.push(entry.member);
  }
  const stamped: string[] = [];
  for (const name of [...required.keys()].sort()) {
    const { none, holders, consumers } = required.get(name) as RequiredReading;
    if (holders <= consumers || listed.has(name) || segmentOf(name) !== undefined) continue;
    stamped.push(
      `STAMPED_MEMBERS: ${name} is a required member ${holders - consumers} shipped engines or packages hold only at its none value ${none}, and ${consumers} state it; no entry names it: make it optional under the rule in $defs/engineDeclaration's description, or name it in STAMPED_MEMBERS with the rule test it fails and its probe`,
    );
  }
  return { stale, stamped, unclassified: unclassified.sort() };
}

/** Whether a member's steps are under `engines[]`, so its consumers are engines rather than packages. */
function engineLevel(steps: readonly MemberStep[]): boolean {
  const [first, second] = steps;
  return typeof first === "object" && first.property === "engines" && second === "[]";
}

/**
 * Each branch form's consumers: the engines (a node under `engines[]`) or the packages (any other) holding at its path
 * a value other than null that its validator accepts. A value no branch of its node accepts, or that two or more
 * branches of a `oneOf` accept, is refused by name, so a declaration or manifest the schema does not admit never counts
 * as fewer members; an `anyOf` counts a value for each branch accepting it.
 */
function branchConsumers(
  nodes: readonly BranchNode[],
  validators: ReadonlyMap<string, ValidateFunction>,
  engines: readonly ShippedEngine[],
  packages: readonly ShippedPackage[],
): Map<string, string[]> {
  const consumers = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.branches.length === 0) continue;
    for (const form of node.branches) consumers.set(form.name, []);
    const path = memberName(node.steps);
    const holders = engineLevel(node.steps)
      ? engines.map(({ id, source, instance }) => ({
          id,
          who: `${source}: the engine ${id}`,
          values: valuesAt(instance, node.steps.slice(2)),
        }))
      : packages.map(({ id, manifest }) => ({
          id,
          who: `packages/provider-${id}/libredb-provider.json: the package ${id}`,
          values: valuesAt(manifest, node.steps),
        }));
    for (const { id, who, values } of holders) {
      for (const value of values) {
        if (value === null) continue;
        const accepting = node.branches.filter((form) => (validators.get(form.name) as ValidateFunction)(value));
        if (accepting.length === 0) {
          throw new Error(
            `${who} states ${path} with a value no branch of the ${node.keyword} at ${node.pointer} accepts`,
          );
        }
        if (node.keyword === "oneOf" && accepting.length > 1) {
          throw new Error(
            `${who} states ${path} with a value ${accepting.length} branches of the oneOf at ${node.pointer} accept, where a oneOf admits exactly one`,
          );
        }
        for (const form of accepting) {
          const list = consumers.get(form.name) as string[];
          if (!list.includes(id)) list.push(id);
        }
      }
    }
  }
  return consumers;
}

/**
 * Reads the contract members of a tree holding the manifest schema: each connection field name with the engines whose
 * `connection.fields` hold it, each optional or nullable member and each required member with a none value
 * (`noneValue`) with the engines stating it (a member under `engines[].`) or the packages stating it (any other), and
 * each branch form with its consumers (`branchConsumers`).
 * A member with one consumer is single, unless a pending entry excuses it.
 */
function readContract(
  tree: Tree,
  declarations: readonly string[],
  packages: readonly ShippedPackage[],
  registerRows: readonly CountedRow[] | null,
  lists: MeasureLists,
  files: ReadonlySet<string>,
): ContractReading {
  const pendingEntries = lists.secondConsumerPending;
  const schema = readJsonObject(tree, LANGUAGE_SCHEMA_FILE);
  const members = contractMembers(schema);
  const engines = shippedEngines(tree, declarations, packages, registerRows);
  const consumers = new Map<string, string[]>();
  for (const name of members.fieldNames) {
    const stating = engines.filter(({ instance }) => {
      const connection = instance.connection;
      return isObject(connection) && Array.isArray(connection.fields) && connection.fields.includes(name);
    });
    consumers.set(
      `${FIELD_NAME_MEMBER}${name}`,
      stating.map(({ id }) => id),
    );
  }
  const validator = pointerValidators(schema);
  const nodes = [...members.branchNodes.values()];
  const forms = branchConsumers(nodes, branchValidators(validator, nodes), engines, packages);
  const required = new Map<string, RequiredReading>();
  for (const [name, member] of members.pathMembers) {
    const none = noneValue(name, member, validator);
    if (none === undefined) continue;
    const { steps } = member;
    const holders = engineLevel(steps)
      ? engines.map(({ id, instance }) => ({ id, values: valuesAt(instance, steps.slice(2)) }))
      : packages.map(({ id, manifest }) => ({ id, values: valuesAt(manifest, steps) }));
    const holding = holders.filter(({ values }) => values.length > 0);
    const stating = holding.filter(({ values }) => states(values, none)).map(({ id }) => id);
    consumers.set(name, stating);
    if (!member.optional) required.set(name, { none, holders: holding.length, consumers: stating.length });
  }
  for (const [name, stating] of forms) consumers.set(name, stating);

  const stale: string[] = [];
  const pending: Record<string, string> = {};
  const listed = new Set<string>();
  for (const entry of pendingEntries) {
    const problems: string[] = [];
    if (listed.has(entry.member)) problems.push("is listed twice");
    listed.add(entry.member);
    const stating = consumers.get(entry.member) ?? [];
    if (stating.length !== 1) problems.push(`is stated by ${stating.length} shipped engines or packages, not one`);
    if (entry.engines.length === 0) problems.push("names no engine");
    for (const id of entry.engines) {
      const engine = engines.find((candidate) => candidate.id === id);
      if (engine === undefined) problems.push(`names ${id}, which is no shipped engine`);
      else if (!engine.packaged && stating.length === 1 && stating[0] === id) {
        problems.push(`names ${id}, a legacy engine that states it already, so it is no second consumer to wait for`);
      } else if (engine.packaged && stating.includes(id)) {
        problems.push(
          `names ${id}, which a provider package serves and which states it, so it is no second consumer to wait for`,
        );
      } else if (engine.packaged && !ISSUE_REFERENCE.test(entry.reason)) {
        problems.push(
          `names ${id}, which a provider package serves and which does not state it, and its reason cites no issue as #<number> for ${id}'s statement of it`,
        );
      }
    }
    for (const problem of problems) stale.push(`SECOND_CONSUMER_PENDING: ${entry.member} ${problem}`);
    if (problems.length === 0) pending[entry.member] = stating[0] as string;
  }
  const singles: Record<string, string> = {};
  for (const name of [...consumers.keys()].sort()) {
    const stating = consumers.get(name) as string[];
    if (stating.length === 1 && !Object.hasOwn(pending, name)) singles[name] = stating[0] as string;
  }
  const branchForms: Record<string, readonly string[]> = {};
  for (const name of [...forms.keys()].sort()) branchForms[name] = [...(forms.get(name) as string[])].sort();
  const guard = stampedReading(
    required,
    new Set(members.pathMembers.keys()),
    lists.stampedMembers,
    lists.neverConvertedSegments,
    files,
    tree,
  );
  stale.push(...guard.stale);
  return { singles, pending, branchForms, stale, stamped: guard.stamped, unclassifiedStamped: guard.unclassified };
}

/**
 * The members the one engine of the SDK's smallest manifest (`SMALLEST_MANIFEST_FILE`) states, sorted and each once:
 * each own key of an object, nested members included, and each member of every item of a list under `<name>[]`, named
 * as the contract member walk names them below `engines[]`. None when the tree does not hold the file; a file that is
 * not a JSON object, whose `engines` is not an array, that states no engine or several, or whose engine is not an
 * object is refused by name.
 */
function smallestEngineMemberNames(tree: Tree, files: ReadonlySet<string>): string[] {
  if (!files.has(SMALLEST_MANIFEST_FILE)) return [];
  const { engines } = readJsonObject(tree, SMALLEST_MANIFEST_FILE);
  if (!Array.isArray(engines)) throw new Error(`${SMALLEST_MANIFEST_FILE}: engines is not an array`);
  if (engines.length !== 1) {
    throw new Error(
      `${SMALLEST_MANIFEST_FILE} states ${engines.length} engines, not one, so the smallest engine's members cannot be counted`,
    );
  }
  const [engine] = engines;
  if (!isObject(engine)) throw new Error(`${SMALLEST_MANIFEST_FILE}: its engine is not an object`);
  const names = new Set<string>();
  const visit = (value: unknown, name: string) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, `${name}[]`);
    } else if (isObject(value)) {
      for (const [key, member] of Object.entries(value)) {
        names.add(`${name}.${key}`);
        visit(member, `${name}.${key}`);
      }
    }
  };
  visit(engine, ENGINE_MEMBER_ROOT);
  return [...names].sort();
}

/** Measures a tree: every gate and report counter, and the stale entries of the reviewed lists. */
export function measure(tree: Tree, lists: MeasureLists): Measurement {
  const files = [...new Set(tree.files)].sort();
  const stale: string[] = [];

  const nonEngine = new Set(lists.nonEnginePackages.map((entry) => entry.directory));
  for (const entry of lists.nonEnginePackages) {
    if (!files.some((file) => file.startsWith(`packages/${entry.directory}/`))) {
      stale.push(`NON_ENGINE_PACKAGES: ${entry.directory} names no directory under packages/`);
    }
  }
  const declarations = files.filter((file) => DECLARATION.test(file));
  const packages = enginePackages(tree, files, nonEngine);
  const packaged = new Set(packages.flatMap(({ engines }) => engines.map(({ id }) => id)));
  const engineIds = new Set([...declarations.map((file) => DECLARATION.exec(file)?.[1] as string), ...packaged]);
  const pattern = engineIds.size === 0 ? null : namingPattern([...engineIds]);

  const core = files.filter(
    (file) =>
      under(CORE_ROOTS, file) &&
      CODE_FILE.test(file) &&
      !file.startsWith(LEGACY_PROVIDERS) &&
      file !== THIS_SCRIPT &&
      !NON_ENGINE_GENERATED.includes(file),
  );
  const statementLanguageModules = files.filter(isStatementLanguageModule);
  const generated = core.filter((file) => baseName(file).includes(".generated.") && !isStatementLanguageModule(file));
  const handwritten = core.filter((file) => !baseName(file).includes(".generated."));
  const inPath = (file: string) =>
    [...engineIds].some((id) => new RegExp(`(^|[/_.-])${escapeRegExp(id)}([/_.-]|$)`).test(file));

  const used = new Set<Exception>();
  const naming = scanNaming(tree, handwritten, pattern, lists.exceptions, used);
  const nonEngineFiles = files.filter((file) =>
    lists.nonEnginePackages.some(
      ({ directory }) => file.startsWith(`packages/${directory}/`) && !file.startsWith(`packages/${directory}/tests/`),
    ),
  );
  const nonEngineNaming = scanNaming(tree, nonEngineFiles, pattern, [], new Set());
  const registerRoot = `packages/${GRANT_REGISTER_DIRECTORY}/`;
  const registerFiles = files.filter(
    (file) => file.startsWith(registerRoot) && !file.startsWith(`${registerRoot}tests/`),
  );
  const registerNaming = scanNaming(tree, registerFiles, pattern, [], new Set());
  const registerRows = registerFiles.length === 0 ? [] : readRegisterRows(tree, files);
  const singleLanguages = singleEngineLanguages(registerRows);
  const languageNaming = scanNaming(
    tree,
    handwritten.filter((file) => !isStatementLanguageModule(file)),
    singleLanguages.length === 0 ? null : namingPattern(singleLanguages),
    [],
    new Set(),
  );
  const unclassified = [...new Set(files.map((file) => PACKAGE_DIRECTORY.exec(file)?.[1]))]
    .filter(
      (directory): directory is string =>
        directory !== undefined &&
        !directory.startsWith("provider-") &&
        !nonEngine.has(directory) &&
        directory !== GRANT_REGISTER_DIRECTORY,
    )
    .map(
      (directory) =>
        `packages/${directory}/ is neither an engine package (provider-<id>), a NON_ENGINE_PACKAGES entry nor the grant register, so no counter counts it`,
    );
  for (const entry of lists.exceptions) {
    if (!used.has(entry)) {
      stale.push(
        `EXCEPTIONS: ${entry.file} names ${entry.ids.join(", ")} on no line that reads exactly: ${entry.line}`,
      );
    }
  }
  const pathExcepted = new Set<string>();
  const pathListed = new Set<string>();
  for (const { file } of lists.pathExceptions) {
    if (pathListed.has(file)) stale.push(`PATH_EXCEPTIONS: ${file} is listed twice`);
    else if (!core.includes(file)) stale.push(`PATH_EXCEPTIONS: ${file} is not a core source file of the tree`);
    else if (!inPath(file)) stale.push(`PATH_EXCEPTIONS: ${file} has no engine id in its path`);
    else pathExcepted.add(file);
    pathListed.add(file);
  }
  const pathFiles = core.filter((file) => inPath(file) && !pathExcepted.has(file));

  const legacy = files.filter((file) => file.startsWith(LEGACY_PROVIDERS));
  const agentLanguages = files.filter((file) => AGENT_LANGUAGE_DIR_FILE.test(file));
  const languages = files.filter((file) => file.startsWith(LANGUAGES));
  const forks = scanForks(tree, handwritten);
  const forkCounts = Object.fromEntries(
    LEGACY_FORKS.map(({ name }) => [name, Object.values(forks[name]).reduce((sum, lines) => sum + lines, 0)]),
  ) as Record<LegacyForkCounter, number>;
  const keyed = handwritten.reduce((sum, file) => sum + (tree.read(file).match(KEYED_TYPE)?.length ?? 0), 0);

  const fileSet = new Set(files);
  const contract = fileSet.has(LANGUAGE_SCHEMA_FILE)
    ? readContract(tree, declarations, packages, registerFiles.length === 0 ? null : registerRows, lists, fileSet)
    : { singles: {}, pending: {}, branchForms: {}, stale: [], stamped: [], unclassifiedStamped: [] };
  stale.push(...contract.stale);
  const smallestNames = smallestEngineMemberNames(tree, fileSet);
  const ledger = fileSet.has(PARITY_LEDGER_FILE) ? readLedger(tree.read(PARITY_LEDGER_FILE)) : EMPTY_LEDGER;
  const parityRefusals = ledgerRefusals(ledger, packaged, fileSet, tree);
  const openGaps = ledger.gaps.filter((gap) => gap.state === "open");
  const closedGaps = ledger.gaps.filter((gap) => gap.state === "closed");

  const testCode = files.filter((file) => under(TEST_ROOTS, file) && TEST_CODE_FILE.test(file));
  const testNaming = scanNaming(tree, testCode, pattern, [], new Set());
  const pathTestFiles = files.filter((file) => under(PATH_TEST_ROOTS, file) && inPath(file));

  const counters: Record<string, number> = {
    enginesInPackages: packaged.size,
    "coreHandwritten.distinctEngineIds": naming.ids.size,
    "coreHandwritten.filesNamingAnEngine": naming.files,
    "coreHandwritten.linesNamingAnEngine": naming.lines,
    "coreHandwritten.linesNamingASingleEngineLanguage": languageNaming.lines,
    "coreGenerated.lines": totalLines(tree, generated),
    "statementLanguages.lines": totalLines(tree, statementLanguageModules),
    "legacyProviders.files": legacy.length,
    "agentLanguages.filesInLanguageDirs": agentLanguages.length,
    "languages.files": languages.length,
    "engineDeclarations.files": declarations.length,
    providerDocsInCore: files.filter((file) => engineIds.has(PROVIDER_DOC.exec(file)?.[1] ?? "")).length,
    providerIntegrationTestsInCore: files.filter((file) => PROVIDER_INTEGRATION_TEST.test(file)).length,
    inwardImportPairs: lists.inward.reduce((sum, entry) => sum + entry.modules.length, 0),
    engineKeyedTypePositions: keyed,
    "nonEnginePackages.linesNamingAnEngine": nonEngineNaming.lines,
    "grantRegister.legacyRows": registerRows.filter((row) => row.legacy).length,
    "parity.openGaps": openGaps.length,
    "coreSource.filesWithEngineInPath": pathFiles.length,
    "contract.singleConsumerMembers": Object.keys(contract.singles).length,
    "contract.unclassifiedStampedMembers": contract.unclassifiedStamped.length,
    "contract.smallestEngineMembers": smallestNames.length,
    ...forkCounts,
  };
  return {
    baseline: {
      counters,
      ids: {
        "coreHandwritten.engineIdsNamed": [...naming.ids].sort(),
        "enginesInPackages.ids": [...packaged].sort(),
        "nonEnginePackages.engineIdsNamed": [...nonEngineNaming.ids].sort(),
        "parity.openGapIds": [...new Set(openGaps.map((gap) => gap.id))].sort(),
        "parity.closedGapIds": [...new Set(closedGaps.map((gap) => gap.id))].sort(),
        "coreSource.filesWithEngineInPathList": pathFiles,
        "contract.singleConsumerMemberNames": Object.keys(contract.singles).sort(),
        "contract.unclassifiedStampedMemberNames": [...contract.unclassifiedStamped],
        "contract.smallestEngineMemberNames": smallestNames,
      },
    },
    report: {
      engineIds: engineIds.size,
      "coreGenerated.files": generated.length,
      "legacyProviders.lines": totalLines(tree, legacy),
      "agentLanguages.lines": totalLines(tree, agentLanguages),
      "languages.lines": totalLines(tree, languages),
      "statementLanguages.machineryLines": languageMachineryLines(tree, files),
      "engineDeclarations.lines": totalLines(tree, declarations),
      "coreTests.filesNamingAnEngine": testNaming.files,
      "coreTests.linesNamingAnEngine": testNaming.lines,
      "coreTests.codeFilesWithEngineInPath": pathTestFiles.filter((file) => TEST_CODE_FILE.test(file)).length,
      "coreTests.fixtureFilesWithEngineInPath": pathTestFiles.filter((file) => !TEST_CODE_FILE.test(file)).length,
      "grantRegister.linesNamingAnEngine": registerNaming.lines,
      "grantRegister.lines": totalLines(tree, registerFiles),
      "grantRegister.bytes": registerFiles.reduce((sum, file) => sum + Buffer.byteLength(tree.read(file), "utf8"), 0),
      "grantRegister.reviewNotes": registerRows.reduce((sum, row) => sum + row.reviewNotes, 0),
      "contract.singleConsumerMembers.raw": Object.keys(contract.singles).length + Object.keys(contract.pending).length,
    },
    reportIds: { "grantRegister.engineIdsNamed": [...registerNaming.ids].sort() },
    lineGateFiles: { "coreGenerated.lines": generated, "statementLanguages.lines": statementLanguageModules },
    legacyForkFiles: forks,
    stale,
    stamped: contract.stamped,
    unclassified,
    singleConsumers: contract.singles,
    pendingConsumers: contract.pending,
    branchForms: contract.branchForms,
    parity: {
      openRows: openGaps
        .map(({ id, engine, kind, openedBy, closingItem }) => ({ id, engine, kind, openedBy, closingItem }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      refusals: parityRefusals,
    },
  };
}

/**
 * One difference from the baseline: a move the wrong way, an improvement the baseline has not taken in, or a new open
 * gap of the parity ledger that the ledger's rule admits, which `--write` takes in as it takes an improvement.
 */
export interface Finding {
  readonly kind: "worse" | "better" | "admitted";
  readonly message: string;
}

const PARITY_COUNTER = "parity.openGaps";
const OPEN_GAP_IDS = "parity.openGapIds";
const CLOSED_GAP_IDS = "parity.closedGapIds";

/** The finding of one gate counter's move, or null when it did not move. */
function counterFinding(baseline: Baseline, current: Baseline, { name, direction }: GateCounter): Finding | null {
  const before = baseline.counters[name] as number;
  const now = current.counters[name] as number;
  if (before === now) return null;
  if (now > before === (direction === "rises")) {
    return {
      kind: "better",
      message: `${name}: baseline ${before}, now ${now}, an improvement; ${REGENERATE_SENTENCE}`,
    };
  }
  return {
    kind: "worse",
    message: `${name}: baseline ${before}, now ${now}; it may only ${direction === "falls" ? "fall" : "rise"}`,
  };
}

/**
 * The new open gaps the ledger's rule admits, each with its kind: a `found` row when nothing outside the parity
 * counters moved (a pull request that adds ledger rows and nothing else), a `switch` row when a provider package
 * serves its engine now and did not in the baseline (the pull request that first packages it). A row the baseline lists as
 * closed is not new, so reopening one is never admitted.
 */
function admittedGaps(
  baseline: Baseline,
  current: Baseline,
  openRows: readonly OpenGap[],
  outside: boolean,
): Map<string, string> {
  const packaged = "enginesInPackages.ids";
  const admitted = new Map<string, string>();
  for (const id of current.ids[OPEN_GAP_IDS]) {
    if (baseline.ids[OPEN_GAP_IDS].includes(id) || baseline.ids[CLOSED_GAP_IDS].includes(id)) continue;
    const row = openRows.find((open) => open.id === id);
    if (row === undefined) continue;
    const firstPackage = current.ids[packaged].includes(row.engine) && !baseline.ids[packaged].includes(row.engine);
    if ((row.kind === "found" && !outside) || (row.kind === "switch" && firstPackage)) admitted.set(id, row.kind);
  }
  return admitted;
}

/** The findings of the two parity id lists. */
function parityIdFindings(baseline: Baseline, current: Baseline, admitted: ReadonlyMap<string, string>): Finding[] {
  const findings: Finding[] = [];
  const open = current.ids[OPEN_GAP_IDS];
  const closed = current.ids[CLOSED_GAP_IDS];
  for (const id of open) {
    if (baseline.ids[OPEN_GAP_IDS].includes(id)) continue;
    const kind = admitted.get(id);
    findings.push(
      kind === undefined
        ? { kind: "worse", message: `${OPEN_GAP_IDS}: ${id} is a new open gap and the baseline does not list it` }
        : {
            kind: "admitted",
            message: `${OPEN_GAP_IDS}: ${id} is a new ${kind} gap the ledger admits; ${REGENERATE_SENTENCE}`,
          },
    );
  }
  for (const id of baseline.ids[OPEN_GAP_IDS]) {
    if (open.includes(id)) continue;
    findings.push(
      closed.includes(id)
        ? { kind: "better", message: `${OPEN_GAP_IDS}: ${id} is closed; ${REGENERATE_SENTENCE}` }
        : { kind: "worse", message: `${OPEN_GAP_IDS}: ${id} left the ledger without being closed` },
    );
  }
  for (const id of baseline.ids[CLOSED_GAP_IDS]) {
    if (!closed.includes(id)) {
      findings.push({ kind: "worse", message: `${CLOSED_GAP_IDS}: ${id} is no longer a closed row of the ledger` });
    }
  }
  for (const id of closed) {
    if (!baseline.ids[CLOSED_GAP_IDS].includes(id)) {
      findings.push({
        kind: "better",
        message: `${CLOSED_GAP_IDS}: ${id} is a new closed gap; ${REGENERATE_SENTENCE}`,
      });
    }
  }
  return findings;
}

/**
 * Every difference between the committed baseline and a measurement, counters first in the baseline's order, then
 * the id lists. Equal measurements yield none. `openRows` are the measurement's open ledger rows
 * (`Measurement.parity.openRows`); with none passed no new open gap is admitted, the strictest reading.
 */
export function compareWithBaseline(
  baseline: Baseline,
  current: Baseline,
  openRows: readonly OpenGap[] = [],
): Finding[] {
  const counters = GATE_COUNTERS.map((counter) => ({
    name: counter.name,
    finding: counterFinding(baseline, current, counter),
  }));
  const ids: Finding[] = [...namedIdFindings(baseline, current, "coreHandwritten.engineIdsNamed", "core")];
  const packaged = "enginesInPackages.ids";
  for (const id of baseline.ids[packaged]) {
    if (!current.ids[packaged].includes(id)) {
      ids.push({
        kind: "worse",
        message: `${packaged}: ${id} is in the baseline and no provider package serves it now`,
      });
    }
  }
  for (const id of current.ids[packaged]) {
    if (!baseline.ids[packaged].includes(id)) {
      ids.push({
        kind: "better",
        message: `${packaged}: ${id} is newly served by a provider package; ${REGENERATE_SENTENCE}`,
      });
    }
  }
  ids.push(...namedIdFindings(baseline, current, "nonEnginePackages.engineIdsNamed", "a non-engine package"));
  ids.push(
    ...listFindings(
      baseline,
      current,
      "coreSource.filesWithEngineInPathList",
      "is a core source file with an engine id in its path, and the baseline does not list it",
      "no longer counts",
    ),
    ...listFindings(
      baseline,
      current,
      "contract.singleConsumerMemberNames",
      "is a contract member only one shipped engine or package states, and the baseline does not list it",
      "is no longer a single-consumer member",
    ),
    ...listFindings(
      baseline,
      current,
      "contract.unclassifiedStampedMemberNames",
      "is an unclassified STAMPED_MEMBERS entry, and the baseline does not list it",
      "is no longer an unclassified stamped member",
    ),
    ...listFindings(
      baseline,
      current,
      "contract.smallestEngineMemberNames",
      "is a member the SDK's smallest manifest states, and the baseline does not list it",
      "is no longer a member the SDK's smallest manifest states",
    ),
  );
  const outside = ids.length > 0 || counters.some(({ name, finding }) => finding !== null && name !== PARITY_COUNTER);
  const admitted = admittedGaps(baseline, current, openRows, outside);
  const newOpen = current.ids[OPEN_GAP_IDS].filter((id) => !baseline.ids[OPEN_GAP_IDS].includes(id));

  const findings: Finding[] = [];
  for (const { name, finding } of counters) {
    if (finding === null) continue;
    if (
      name === PARITY_COUNTER &&
      finding.kind === "worse" &&
      newOpen.length > 0 &&
      newOpen.every((id) => admitted.has(id))
    ) {
      findings.push({
        kind: "admitted",
        message: `${name}: baseline ${baseline.counters[name]}, now ${current.counters[name]}, admitted for ${newOpen.join(", ")}; ${REGENERATE_SENTENCE}`,
      });
    } else {
      findings.push(finding);
    }
  }
  findings.push(...ids, ...parityIdFindings(baseline, current, admitted));
  return findings;
}

/** The findings of one list of ids named in `place`: a new id is worse, a gone id an improvement to take in. */
function namedIdFindings(baseline: Baseline, current: Baseline, list: IdList, place: string): Finding[] {
  const findings: Finding[] = [];
  for (const id of current.ids[list]) {
    if (!baseline.ids[list].includes(id)) {
      findings.push({
        kind: "worse",
        message: `${list}: ${id} is named in ${place} and the baseline does not list it`,
      });
    }
  }
  for (const id of baseline.ids[list]) {
    if (!current.ids[list].includes(id)) {
      findings.push({
        kind: "better",
        message: `${list}: ${id} is no longer named in ${place}; ${REGENERATE_SENTENCE}`,
      });
    }
  }
  return findings;
}

/** The findings of a list of names: a new name is worse, a gone name an improvement to take in. */
function listFindings(baseline: Baseline, current: Baseline, list: IdList, added: string, gone: string): Finding[] {
  const findings: Finding[] = [];
  for (const name of current.ids[list]) {
    if (!baseline.ids[list].includes(name)) findings.push({ kind: "worse", message: `${list}: ${name} ${added}` });
  }
  for (const name of baseline.ids[list]) {
    if (!current.ids[list].includes(name)) {
      findings.push({ kind: "better", message: `${list}: ${name} ${gone}; ${REGENERATE_SENTENCE}` });
    }
  }
  return findings;
}

/** The baseline file's text: a header, every gate counter and every id list in a fixed order, and a final newline. */
export function renderBaseline(baseline: Baseline): string {
  const counters = Object.fromEntries(GATE_COUNTERS.map(({ name }) => [name, baseline.counters[name]]));
  const ids = Object.fromEntries(ID_LISTS.map((name) => [name, baseline.ids[name]]));
  return `${JSON.stringify({ "//": HEADER, counters, ids }, null, 2)}\n`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the baseline file's text, refusing by name a missing, unknown or malformed counter or id list. */
export function parseBaseline(text: string): Baseline {
  const refuse = (problem: string): never => {
    throw new Error(`${BASELINE_FILE}: ${problem}${PARSE_SUFFIX}`);
  };
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || !isObject(value.counters) || !isObject(value.ids)) {
    return refuse("the file is not an object with counters and ids");
  }
  const names = new Set(GATE_COUNTERS.map(({ name }) => name));
  for (const name of Object.keys(value.counters)) {
    if (!names.has(name)) refuse(`counter ${name} is not a gate counter`);
  }
  const counters: Record<string, number> = {};
  for (const name of names) {
    const count = value.counters[name];
    if (count === undefined) refuse(`counter ${name} is missing`);
    if (!Number.isInteger(count) || (count as number) < 0) refuse(`counter ${name} is not a non-negative integer`);
    counters[name] = count as number;
  }
  for (const name of Object.keys(value.ids)) {
    if (!(ID_LISTS as readonly string[]).includes(name)) refuse(`id list ${name} is not a baseline id list`);
  }
  const ids = {} as Record<IdList, readonly string[]>;
  for (const name of ID_LISTS) {
    const list = value.ids[name];
    if (list === undefined) refuse(`id list ${name} is missing`);
    if (!Array.isArray(list) || !list.every((id) => typeof id === "string")) {
      refuse(`id list ${name} is not a list of strings`);
    }
    ids[name] = list as string[];
  }
  return { counters, ids };
}

/** What the command line touches, so a test drives it in process. */
export interface Io {
  readonly list: () => readonly string[];
  readonly read: (file: string) => string;
  /** The committed baseline's text, or null when there is no file. */
  readonly readBaseline: () => string | null;
  readonly writeBaseline: (text: string) => void;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** The repository at `root`, listed through git, with the baseline at `baselineFile`. */
export function realIo(root: string, baselineFile: string): Io {
  return {
    list: () => {
      const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      });
      return [...new Set(listed.split("\0"))].filter((file) => file !== "" && existsSync(path.join(root, file))).sort();
    },
    read: (file) => readFileSync(path.join(root, file), "utf8"),
    readBaseline: () => {
      try {
        return readFileSync(baselineFile, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    writeBaseline: (text) => writeFileSync(baselineFile, text),
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  };
}

/** The command line; returns the exit code. */
export function main(argv: readonly string[], io: Io): number {
  const write = argv.length === 1 && argv[0] === "--write";
  const parity = argv.length === 1 && argv[0] === "--parity";
  if (!write && !parity && argv.length !== 0) {
    io.error(USAGE);
    return 2;
  }
  const measured = measure(
    { files: io.list(), read: io.read },
    {
      inward: INWARD_IMPORTS,
      exceptions: EXCEPTIONS,
      nonEnginePackages: NON_ENGINE_PACKAGES,
      pathExceptions: PATH_EXCEPTIONS,
      secondConsumerPending: SECOND_CONSUMER_PENDING,
      stampedMembers: STAMPED_MEMBERS,
      neverConvertedSegments: NEVER_CONVERTED_SEGMENTS,
    },
  );
  if (parity) {
    if (measured.parity.refusals.length > 0) {
      for (const line of measured.parity.refusals) io.error(line);
      return 1;
    }
    const { openRows } = measured.parity;
    io.log(`parity open gaps ${openRows.length}`);
    for (const item of [...new Set(openRows.map((row) => row.closingItem))].sort()) {
      const rows = openRows.filter((row) => row.closingItem === item);
      io.log(`closing ${item}: ${rows.length}`);
      for (const row of rows) io.log(`  ${row.id} ${row.kind}, opened by ${row.openedBy}`);
    }
    return 0;
  }
  if (!write) {
    for (const { name } of GATE_COUNTERS) io.log(`gate ${name} ${measured.baseline.counters[name]}`);
    for (const name of REPORT_COUNTERS) io.log(`report ${name} ${measured.report[name]}`);
    for (const name of REPORT_ID_LISTS) io.log(`report ${name} ${JSON.stringify(measured.reportIds[name])}`);
    for (const { name } of LEGACY_FORKS)
      io.log(`report ${name}.files ${JSON.stringify(measured.legacyForkFiles[name])}`);
    io.log(`report contract.singleConsumerMembers.consumers ${JSON.stringify(measured.singleConsumers)}`);
    io.log(`report contract.secondConsumerPending.members ${JSON.stringify(measured.pendingConsumers)}`);
    io.log(`report contract.branchForms.consumers ${JSON.stringify(measured.branchForms)}`);
    return 0;
  }
  if (measured.stale.length > 0 || measured.stamped.length > 0) {
    for (const line of measured.stale) io.error(line);
    if (measured.stale.length > 0) io.error("The baseline is not rewritten: remove or correct each stale entry above.");
    for (const line of measured.stamped) io.error(line);
    if (measured.stamped.length > 0) {
      io.error(
        "The baseline is not rewritten: make each stamped member above optional under the rule, or name it in STAMPED_MEMBERS.",
      );
    }
    return 1;
  }
  if (measured.unclassified.length > 0) {
    for (const line of measured.unclassified) io.error(line);
    io.error("The baseline is not rewritten: classify each packages/ directory above.");
    return 1;
  }
  if (measured.parity.refusals.length > 0) {
    for (const line of measured.parity.refusals) io.error(line);
    io.error("The baseline is not rewritten: correct each refused ledger row above.");
    return 1;
  }
  const committed = io.readBaseline();
  if (committed !== null) {
    const worse = compareWithBaseline(parseBaseline(committed), measured.baseline, measured.parity.openRows).filter(
      (finding) => finding.kind === "worse",
    );
    if (worse.length > 0) {
      for (const finding of worse) io.error(finding.message);
      io.error("The baseline is not rewritten: --write never raises a counter.");
      return 1;
    }
  }
  io.writeBaseline(renderBaseline(measured.baseline));
  io.log(`Wrote ${BASELINE_FILE}`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), realIo(REPO_ROOT, path.join(REPO_ROOT, BASELINE_FILE)));
}
