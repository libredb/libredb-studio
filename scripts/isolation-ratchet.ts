#!/usr/bin/env bun
/**
 * The isolation ratchet: counters of provider knowledge in Studio's core, of the grant register's legacy rows, of the
 * parity ledger's open gaps and of core source files named after an engine, that may only fall (issues #2514, #2580,
 * #2777 and #2778).
 * Every `packages/` directory is classified, so none holds engine knowledge no counter counts.
 * `tests/unit/isolation-ratchet.test.ts` measures the working tree and holds it to the committed baseline
 * `tests/unit/isolation-ratchet.baseline.json`, so a change that adds engine knowledge to core fails, and a change
 * that removes some fails too until it regenerates the baseline, so an improvement can never be undone silently.
 *
 * The ratchet reads Studio's own files and the manifests of the bundled provider packages, by the bundled set
 * (scripts/bundled-set.mjs, `bundledPackages`), and nothing else of the provider SDK or of a provider package. What the
 * SDK's contract and the packages' source hold (the contract members one engine states, the stamped required members,
 * the members of the smallest manifest, the engine ids the SDK's source names) is the libredb-studio-plugins
 * repository's to guard, over its own `sdk/` and `providers/`.
 *
 * Run: bun scripts/isolation-ratchet.ts [--write | --parity]
 * With no argument it prints every counter, gate and report-only, one per line, then each report id list as one JSON
 * array token, then the files of each legacy-or-package fork counter as one JSON object token.
 * `--write` (as `bun run isolation:baseline`) writes the baseline, and refuses, writing nothing, when an exception or a
 * path exception is stale, when a `packages/` directory is unclassified, when the parity ledger has a refused row, or
 * when any gate counter is worse than the committed baseline: the command never raises a gate counter, except
 * `parity.openGaps` by new open gaps the ledger's rule admits (below). It writes when no baseline exists yet.
 * `--parity` prints the parity ledger's open gaps for the lead: `parity open gaps <n>`, then for each closing item, in
 * text order, `closing <item>: <count>` followed by its open rows in id order, `  <id> <kind>, opened by <pr>`; a
 * ledger with a refused row prints the refusals to the error stream instead and exits 1.
 * A baseline that does not parse is refused by `--write` too, so a change that adds or removes a counter, or changes
 * what one counts, deletes the file and regenerates it, which review sees as a whole-file rewrite; its commit body
 * shows that only the counters and lists it names moved.
 *
 * The measurement is a pure function over a file list, a reader and the bundled manifests. It reads files and starts
 * nothing.
 *
 * Definitions:
 * - Files: `git ls-files -z --cached --others --exclude-standard`, deduplicated, kept only when the path exists on
 *   disk, sorted. Ignored files never count, so every checkout of one commit measures the same.
 * - Bundled manifests: the manifest of every package the bundled set lists (`bundledManifests`), each with its file
 *   relative to the root and its text. A manifest that is not JSON, not a JSON object, whose `engines` is not an array
 *   or whose engine has no string `id`, and an id two manifests state are refused by name, thrown.
 * - Bundled engine ids: every `engines[].id` of every bundled manifest, the one source of the engines a package
 *   serves, so one package may serve several and a package's name is no engine id of its own.
 * - Frozen copies: every file under `packages/provider-` (`FROZEN_COPIES`), the provider SDK and the provider packages
 *   the plugins repository publishes, kept in this repository until #3455 deletes them. No counter reads them, and the
 *   bundled set, not a directory, says which engines Studio ships.
 * - Engine ids: the base name of every `.json` file under `src/lib/db/engine-declarations/`, plus every bundled engine
 *   id.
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
 * - Unclassified: a directory `packages/<directory>/` holding a file that is neither a frozen copy nor the grant
 *   register, so no counter would count it. A file directly under `packages/`, such as its README, is no directory and
 *   is passed over.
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
 *   source's store, the product's name, or the deployment platform's name. An entry whose file is not a core source
 *   file of the tree, whose path holds no engine id, or that repeats an earlier entry's file is stale and fails. A
 *   renamed engine-named core file is a new file, refused even at an unchanged count.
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
 *   when: its surface is not a key of `surfaces` (gaps); its engine is no bundled engine; its id is not
 *   `<engine>/<surface>` or repeats an earlier row's; its kind is neither `switch` nor `found`, a found row has no
 *   `foundIn` or a switch row has one; its state is neither `open` nor `closed`; its `openedBy`, or a set `closedBy`,
 *   is not `#<number>`; its `closingItem` is empty; an open row has a `closedBy` or a `heldBy`; a closed row has no
 *   `closedBy` or no `heldBy`, or its `heldBy.file` is not test code under a test root or a package's `tests/` (so
 *   neither the ledger nor a source file holding the title as a string can hold a row), is not in the tree, or does
 *   not hold `heldBy.test` as a whole quoted literal (`"title"`, `'title'` or a backtick pair), so a `test.each` title
 *   with a placeholder cannot hold a row, and a deleted test is caught on every run; its `legacy` names no
 *   `<path>@<sha>`; an answer change has an empty member. A ledger with a refused row fails the working tree test,
 *   `--write` and `--parity`.
 *   The rule, also the ledger's own `//`: a switch opens no gap on a user-visible surface unless its closing item is in
 *   the same milestone and named in the row; a gap found on an engine already moved enters as kind `found` with
 *   `foundIn`, in a pull request that adds ledger rows and nothing else, its baseline regenerated upward there; closing
 *   a gap is a pull request whose test is the row's `heldBy`; a row never leaves the ledger, it closes; a new surface
 *   joins `surfaces` in the pull request that finds it; the ledger is deleted when the program ends with every row
 *   closed, when both parity id lists are empty.
 *
 * Gate counters, in the baseline, each of which only falls:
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
 * - `grantRegister.legacyRows`: the grant register's legacy rows. A legacy row was deleted as its engine moved into a
 *   package, and the legacy adapter's deletion in M18a (#3204) left none, so the counter is 0 and stays as the guard
 *   against a return. A package row counts toward no gate counter.
 * - `parity.openGaps`: the parity ledger's gap rows in state `open`.
 * - `coreSource.filesWithEngineInPath`: the core files with an engine in their path, after the path exceptions.
 * - `legacyForks.offersLegacyProvider`, `.legacyProviderType`, `.legacyConnection`, `.providerForm`: the
 *   legacy-or-package forks of hand-written core source, defined below.
 * The baseline also lists the ids behind `coreHandwritten.engineIdsNamed`: an id named in core that the baseline does
 * not list is refused even when the count is unchanged. It lists the files behind `coreSource.filesWithEngineInPath`
 * as `coreSource.filesWithEngineInPathList`: a file the baseline does not list is refused even at an unchanged count,
 * and one that is gone is an improvement to take in.
 * It lists the parity ledger's open and closed gap ids too, `parity.openGapIds` and `parity.closedGapIds`: a new open
 * id is refused, an open id now closed is an improvement to take in, an open id that is neither open nor closed now
 * left the ledger without being closed and is refused, and a closed id that is no longer a closed row is refused.
 * Admission: a new open id is admitted, a finding of kind `admitted` that `--write` takes in, when its row is not closed
 * in the baseline, it is a `found` row, and nothing outside the parity counters and lists moved (the ratchet's reading
 * of a pull request that adds ledger rows and nothing else; review holds the files no counter counts). A rise of
 * `parity.openGaps` whose new open ids are all admitted is admitted too. The comparison admits only when it is given
 * the measurement's open rows (`Measurement.parity.openRows`); without them it admits nothing.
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
 * keeps for every engine: the lines naming an engine in its files (`grantRegister.linesNamingAnEngine`), with the ids
 * they name printed as the report id list `grantRegister.engineIdsNamed`, and its files' lines, UTF-8 bytes and review
 * notes (`grantRegister.lines`, `.bytes`, `.reviewNotes`), so a relocation of engine knowledge into the register shows
 * by size.
 * The language machinery report, `statementLanguages.machineryLines`, shows whether serving statement languages declared
 * as data grows a second home for engine knowledge in Studio: the lines of Studio's engine-neutral modules that serve
 * them (`LANGUAGE_MACHINERY_MODULES`, none of them a statement language module). A tree holding none of them reports
 * 0; a tree holding some but not all of them is refused by name.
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
import { INWARD_IMPORTS } from "../tests/unit/lib/db/provider-imports/inward-allowlist";
import { bundledPackages } from "./bundled-set.mjs";

/** The committed baseline, relative to the repository root. */
export const BASELINE_FILE = "tests/unit/isolation-ratchet.baseline.json";

/** The sentence every refusal of an improvement ends with. */
export const REGENERATE_SENTENCE = "run bun run isolation:baseline and commit the result";

const HEADER = "Generated by bun run isolation:baseline from scripts/isolation-ratchet.ts; never edit by hand.";
const PARSE_SUFFIX = "; the file is generated by bun run isolation:baseline and never edited by hand";
const USAGE = "Usage: bun scripts/isolation-ratchet.ts [--write | --parity]";
const THIS_SCRIPT = "scripts/isolation-ratchet.ts";
const REPO_ROOT = path.resolve(import.meta.dir, "..");

/** The gate counters, in the baseline's order; each may only fall. */
export const GATE_COUNTERS = [
  "coreHandwritten.distinctEngineIds",
  "coreHandwritten.filesNamingAnEngine",
  "coreHandwritten.linesNamingAnEngine",
  "coreHandwritten.linesNamingASingleEngineLanguage",
  "coreGenerated.lines",
  "statementLanguages.lines",
  "legacyProviders.files",
  "agentLanguages.filesInLanguageDirs",
  "languages.files",
  "engineDeclarations.files",
  "providerDocsInCore",
  "providerIntegrationTestsInCore",
  "inwardImportPairs",
  "engineKeyedTypePositions",
  "grantRegister.legacyRows",
  "parity.openGaps",
  "coreSource.filesWithEngineInPath",
  "legacyForks.offersLegacyProvider",
  "legacyForks.legacyProviderType",
  "legacyForks.legacyConnection",
  "legacyForks.providerForm",
] as const;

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
  "parity.openGapIds",
  "parity.closedGapIds",
  "coreSource.filesWithEngineInPathList",
] as const;

type IdList = (typeof ID_LISTS)[number];

/** What the baseline file holds: every gate counter and the id lists, sorted. */
export interface Baseline {
  readonly counters: Readonly<Record<string, number>>;
  readonly ids: Readonly<Record<IdList, readonly string[]>>;
}

/**
 * One measurement of a tree. `stale` names each exception or path exception that is stale, and `unclassified` each
 * `packages/<directory>/` no counter counts. `lineGateFiles` lists, sorted, the files each line gate counted, so the
 * one-gate rule is testable and a count can be traced to its files. `legacyForkFiles` maps, for each fork counter,
 * every file holding its pattern, in sorted order, to the lines counted in it.
 */
export interface Measurement {
  readonly baseline: Baseline;
  readonly report: Readonly<Record<ReportCounter, number>>;
  readonly reportIds: Readonly<Record<ReportIdList, readonly string[]>>;
  readonly lineGateFiles: Readonly<Record<LineGate, readonly string[]>>;
  readonly legacyForkFiles: Readonly<Record<LegacyForkCounter, Readonly<Record<string, number>>>>;
  readonly stale: readonly string[];
  readonly unclassified: readonly string[];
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

/** A reviewed core source file with an engine id in its path that carries no engine knowledge. */
export interface PathException {
  readonly file: string;
  readonly reason: string;
}

/** The lists a measurement takes besides the tree. */
export interface MeasureLists {
  readonly inward: readonly { readonly modules: readonly string[] }[];
  readonly exceptions: readonly Exception[];
  readonly pathExceptions: readonly PathException[];
}

/** A bundled provider package's manifest: its file, relative to the root with forward slashes, and its text. */
export interface BundledManifest {
  readonly file: string;
  readonly text: string;
}

/**
 * A tree to measure: its file paths, relative to the root with forward slashes, a reader for them, and the manifests
 * of the packages the bundled set lists.
 */
export interface Tree {
  readonly files: readonly string[];
  readonly read: (file: string) => string;
  readonly bundled: readonly BundledManifest[];
}

/**
 * The manifest of every package the bundled set under `root` lists, in the list's order, as `bundledPackages` answers
 * them, its refusal thrown, each read whole.
 */
export function bundledManifests(root: string): BundledManifest[] {
  return bundledPackages(root).map(({ manifestFile }) => ({
    file: path.relative(root, manifestFile).split(path.sep).join("/"),
    text: readFileSync(manifestFile, "utf8"),
  }));
}

/** The directory under `packages/` of the grant register, `@libredb/grant-register`, counted on its own. */
export const GRANT_REGISTER_DIRECTORY = "grant-register";

/** The grant register's rows, read whenever the tree holds any grant register file. */
export const GRANT_REGISTER_FILE = "packages/grant-register/src/register.json";

/** The parity ledger, hand-edited, read whenever the tree holds it. */
export const PARITY_LEDGER_FILE = "tests/unit/isolation-parity-ledger.json";

/**
 * The prefix of the plugins repository's frozen copies in this repository: the provider SDK and the provider packages
 * under `packages/provider-`, which libredb-studio-plugins publishes and Studio installs from the registry. Nobody
 * changes them here, so no counter reads them; #3455 deletes them, and this constant with them.
 */
export const FROZEN_COPIES = "packages/provider-";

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

/** Studio's engine-neutral modules that serve a statement language declared as data, counted by the machinery report. */
export const LANGUAGE_MACHINERY_MODULES = [
  "src/lib/agent/languages/declared-client.ts",
  "src/lib/agent/languages/declared-registry.ts",
  "src/lib/agent/languages/declared-mcp.ts",
  "src/lib/agent/languages/declared-server.ts",
  "src/lib/db/operations/declared-language-read.ts",
  "src/lib/db/statement-language-row.ts",
] as const;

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

/** The code extensions of core source: `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts`. */
export const CODE_FILE = /\.(c|m)?(t|j)sx?$/;
const TEST_CODE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
const CORE_ROOTS = ["src/", "bin/", "scripts/", "vscode-extension/src/"];
const TEST_ROOTS = ["tests/", "e2e/", "vscode-extension/test/"];
const PATH_TEST_ROOTS = ["tests/", "e2e/"];
const LEGACY_PROVIDERS = "src/lib/db/providers/";
const DECLARATION = /^src\/lib\/db\/engine-declarations\/([^/]+)\.json$/;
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
  const unpackaged = (engine: string) => `names the engine ${engine}, which no bundled package serves`;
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

/**
 * The language machinery report: the lines of `LANGUAGE_MACHINERY_MODULES`. A tree holding none of them reports 0; one
 * holding some but not all is refused by name, so a missing file is never read as zero lines.
 */
function languageMachineryLines(tree: Tree, files: readonly string[]): number {
  const missing = LANGUAGE_MACHINERY_MODULES.filter((file) => !files.includes(file));
  if (missing.length === LANGUAGE_MACHINERY_MODULES.length) return 0;
  if (missing.length > 0) {
    throw new Error(
      `the language machinery files ${missing.join(", ")} are missing while the tree holds the others, so the language machinery report cannot be counted`,
    );
  }
  return totalLines(tree, LANGUAGE_MACHINERY_MODULES);
}

/**
 * The engine ids the bundled manifests serve, in their order: a manifest that is not JSON, not a JSON object, whose
 * `engines` is not an array or whose engine has no string `id`, and an id two manifests state are refused by name,
 * thrown.
 */
function bundledEngineIds(bundled: readonly BundledManifest[]): string[] {
  const stating = new Map<string, string>();
  for (const { file, text } of bundled) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(text);
    } catch (error) {
      throw new Error(`${file} is not JSON: ${(error as Error).message}`, { cause: error });
    }
    if (!isObject(manifest)) throw new Error(`${file} is not a JSON object`);
    if (!Array.isArray(manifest.engines)) throw new Error(`${file}: engines is not an array`);
    manifest.engines.forEach((engine: unknown, index) => {
      if (!isObject(engine) || typeof engine.id !== "string") {
        throw new Error(`${file}: engine ${index} is not an object with a string id`);
      }
      const earlier = stating.get(engine.id);
      if (earlier !== undefined)
        throw new Error(`the engine ${engine.id} is stated twice, by ${earlier} and by ${file}`);
      stating.set(engine.id, file);
    });
  }
  return [...stating.keys()];
}

/** Measures a tree: every gate and report counter, and the stale entries of the reviewed lists. */
export function measure(tree: Tree, lists: MeasureLists): Measurement {
  const files = [...new Set(tree.files)].sort();
  const stale: string[] = [];

  const declarations = files.filter((file) => DECLARATION.test(file));
  const packaged = new Set(bundledEngineIds(tree.bundled));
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
        !`packages/${directory}/`.startsWith(FROZEN_COPIES) &&
        directory !== GRANT_REGISTER_DIRECTORY,
    )
    .map(
      (directory) =>
        `packages/${directory}/ is neither a frozen copy (${FROZEN_COPIES}<name>) nor the grant register, so no counter counts it`,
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
  const ledger = fileSet.has(PARITY_LEDGER_FILE) ? readLedger(tree.read(PARITY_LEDGER_FILE)) : EMPTY_LEDGER;
  const parityRefusals = ledgerRefusals(ledger, packaged, fileSet, tree);
  const openGaps = ledger.gaps.filter((gap) => gap.state === "open");
  const closedGaps = ledger.gaps.filter((gap) => gap.state === "closed");

  const testCode = files.filter((file) => under(TEST_ROOTS, file) && TEST_CODE_FILE.test(file));
  const testNaming = scanNaming(tree, testCode, pattern, [], new Set());
  const pathTestFiles = files.filter((file) => under(PATH_TEST_ROOTS, file) && inPath(file));

  const counters: Record<string, number> = {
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
    "grantRegister.legacyRows": registerRows.filter((row) => row.legacy).length,
    "parity.openGaps": openGaps.length,
    "coreSource.filesWithEngineInPath": pathFiles.length,
    ...forkCounts,
  };
  return {
    baseline: {
      counters,
      ids: {
        "coreHandwritten.engineIdsNamed": [...naming.ids].sort(),
        "parity.openGapIds": [...new Set(openGaps.map((gap) => gap.id))].sort(),
        "parity.closedGapIds": [...new Set(closedGaps.map((gap) => gap.id))].sort(),
        "coreSource.filesWithEngineInPathList": pathFiles,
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
    },
    reportIds: { "grantRegister.engineIdsNamed": [...registerNaming.ids].sort() },
    lineGateFiles: { "coreGenerated.lines": generated, "statementLanguages.lines": statementLanguageModules },
    legacyForkFiles: forks,
    stale,
    unclassified,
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
function counterFinding(baseline: Baseline, current: Baseline, name: string): Finding | null {
  const before = baseline.counters[name] as number;
  const now = current.counters[name] as number;
  if (before === now) return null;
  if (now < before) {
    return {
      kind: "better",
      message: `${name}: baseline ${before}, now ${now}, an improvement; ${REGENERATE_SENTENCE}`,
    };
  }
  return { kind: "worse", message: `${name}: baseline ${before}, now ${now}; it may only fall` };
}

/**
 * The new open gaps the ledger's rule admits, each with its kind: a `found` row when nothing outside the parity
 * counters moved (a pull request that adds ledger rows and nothing else). A row the baseline lists as closed is not
 * new, so reopening one is never admitted.
 */
function admittedGaps(
  baseline: Baseline,
  current: Baseline,
  openRows: readonly OpenGap[],
  outside: boolean,
): Map<string, string> {
  const admitted = new Map<string, string>();
  if (outside) return admitted;
  for (const id of current.ids[OPEN_GAP_IDS]) {
    if (baseline.ids[OPEN_GAP_IDS].includes(id) || baseline.ids[CLOSED_GAP_IDS].includes(id)) continue;
    const row = openRows.find((open) => open.id === id);
    if (row?.kind === "found") admitted.set(id, row.kind);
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
  const counters = GATE_COUNTERS.map((name) => ({ name, finding: counterFinding(baseline, current, name) }));
  const ids: Finding[] = [
    ...namedIdFindings(baseline, current, "coreHandwritten.engineIdsNamed", "core"),
    ...listFindings(
      baseline,
      current,
      "coreSource.filesWithEngineInPathList",
      "is a core source file with an engine id in its path, and the baseline does not list it",
      "no longer counts",
    ),
  ];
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
  const counters = Object.fromEntries(GATE_COUNTERS.map((name) => [name, baseline.counters[name]]));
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
  const names = new Set<string>(GATE_COUNTERS);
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
  /** The bundled set's manifests, as `bundledManifests` reads them. */
  readonly bundled: () => readonly BundledManifest[];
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
    bundled: () => bundledManifests(root),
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
    { files: io.list(), read: io.read, bundled: io.bundled() },
    { inward: INWARD_IMPORTS, exceptions: EXCEPTIONS, pathExceptions: PATH_EXCEPTIONS },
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
    for (const name of GATE_COUNTERS) io.log(`gate ${name} ${measured.baseline.counters[name]}`);
    for (const name of REPORT_COUNTERS) io.log(`report ${name} ${measured.report[name]}`);
    for (const name of REPORT_ID_LISTS) io.log(`report ${name} ${JSON.stringify(measured.reportIds[name])}`);
    for (const { name } of LEGACY_FORKS)
      io.log(`report ${name}.files ${JSON.stringify(measured.legacyForkFiles[name])}`);
    return 0;
  }
  if (measured.stale.length > 0) {
    for (const line of measured.stale) io.error(line);
    io.error("The baseline is not rewritten: remove or correct each stale entry above.");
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
