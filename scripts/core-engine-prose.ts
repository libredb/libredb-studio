#!/usr/bin/env bun
/**
 * The core engine prose guard (#3258): lines of core that name an engine in any letter case, in a comment, a message,
 * an identifier or a value, counted per tier and held to the committed baseline
 * `tests/unit/core-engine-prose.baseline.json`, so the source and configuration counts may only fall.
 * `scripts/isolation-ratchet.ts` counts exact engine ids in quotes or as object keys; this guard counts the prose
 * around them: a display name such as "Apache Kafka" or a product such as "MariaDB" in a sentence.
 * `tests/unit/core-engine-prose.test.ts` drives it over planted trees.
 *
 * Run: bun scripts/core-engine-prose.ts [--write | --list [path prefix...]]
 * With no argument it prints `gate <counter> <n>` for each gate counter and `report <counter> <n>` for each report
 * counter. `--list` prints `<file>:<line>\t<words>\t<tier>` for each counted line, of every tier, whose file starts
 * with one of the prefixes (every counted line with none), which is how a sweep finds its lines.
 * `--write` (as `bun run prose:baseline`) writes the baseline, and refuses, writing nothing, when an entry of the lists
 * below is stale or when a gate counter or file list is worse than the committed baseline: the command never raises a
 * gate counter. It writes when no baseline exists yet. A fall needs no new baseline to pass; writing one locks it in.
 *
 * The measurement is a pure function over a file list and a reader. It reads files and starts nothing.
 *
 * Definitions:
 * - Files: the isolation ratchet's file list (`git ls-files -z --cached --others --exclude-standard`, kept when the
 *   path exists), less every file under an engine package and every file with a NUL among its first 8,000 characters.
 * - Engine packages: every `packages/provider-<name>/` directory except those the ratchet's `NON_ENGINE_PACKAGES`
 *   lists. An engine package with no manifest `libredb-provider.json`, a manifest that is not JSON, whose `engines` is
 *   not an array or whose engine has no string `id` is refused by name, thrown.
 * - Lists: the closed lists named below live in `scripts/core-engine-prose.lists.json` (`PROSE_LISTS_FILE`, read by
 *   `parseProseLists`), every entry with its reason. They name engine ids and engine words by their nature, so they
 *   are data, as the other registries keyed by engine are, and the isolation ratchet, which counts quoted engine ids in
 *   core code, does not read them. A test passes its own lists.
 * - Words: read from every engine package's manifest at run time, so a new package's words count from its first
 *   commit: `engines[].id`, `engines[].displayName`, `engines[].editor.fenceAliases` and `compatibility[].product`,
 *   then `extraSpellings`, spellings no manifest states, each with the engine it names; less `productWords`, the
 *   product's own name; one word per spelling in lower case. A counted word, and a word an entry names, is normalized:
 *   lower case with white space, `_` and `-` removed, so `Wombat Server` and `wombat-server` are one word.
 * - A line names an engine when a word occurs on it in any letter case, where a space of the word also matches `_`,
 *   `-` or nothing (so `SQL Server` matches `SqlServer`, `SQL_SERVER` and `sql-server`). A match starts after no letter
 *   or digit, or at a camel-case boundary (`isPostgres`); it is followed by no lower-case letter (so `sparkline`,
 *   `redistribute` and `oracles` do not match); and it is dropped when it ends in a capital before a capital
 *   (`MATERIALIZED`) or in a digit before a digit or a lower-case letter (`s390x`). The longest word is tried first, so
 *   `PostgreSQL` names `postgresql`, not its first eight letters. Whether the match sits in a comment, a string or
 *   code is not read.
 * - Tiers: source is `src/`, `bin/`, `scripts/`, `vscode-extension/src/`, `vscode-extension/scripts/`,
 *   `packages/provider-sdk/` and `packages/grant-register/` outside their `tests/`, `docker/*.mjs`, `docker/*.sh` and
 *   `docker-entrypoint.sh`; tests is `tests/`, `e2e/`, `vscode-extension/test/`, the two packages' `tests/` and the
 *   Playwright configuration files; configuration is every other file.
 * - Exclusions, applied in this order: `excludedPaths` removes every line of the files it matches (the first matching
 *   entry is the one applied); `debt` removes every line of the source files it matches and counts them in
 *   `source.debtLines`, each naming the open issue that removes that code; on a line that survives both,
 *   `otherSenses` (words that name something else under given paths), `markers` (words on a line holding an exact
 *   token of Studio's own configuration) and `exactLines` (words on one reviewed line, by its trimmed text) each remove
 *   only their own words, and any other word on the line still counts; `jsonMembers` removes every word on the lines
 *   of one top-level list of strings in one JSON file (a listing's keywords). That list must be written one item per
 *   line, as `JSON.stringify(value, null, indent)` writes it: the one line `"<member>": [`, then each item on a line
 *   of its own, then the closing bracket; a file that is not JSON, whose member is not a list of strings, or whose
 *   member is not written so is refused by name, thrown, since the lines to exclude would be a guess.
 * - Stale: an entry with an empty reason; an excluded path, debt, other sense, marker, exact line or JSON member that
 *   removes no word on any line; a debt entry whose issue is not `#<number>`; an extra spelling a manifest already
 *   states or whose engine no manifest serves. A stale entry still applies; it refuses `--write` and fails the
 *   working-tree test.
 * - Gate counters, which may not rise: `source.lines` and `source.files`, `config.lines` and `config.files`. The
 *   baseline also lists the files of both tiers, so a file that newly names an engine fails at an unchanged count.
 * - Report counters, printed and never compared: `tests.lines` and `tests.files`, `source.debtLines`,
 *   `excluded.pathLines` (lines naming an engine in a file an excluded path removes) and `excluded.wordLines` (lines
 *   naming an engine whose every word an other sense, a marker, an exact line or a JSON member removes).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { type Io, NON_ENGINE_PACKAGES, type NonEnginePackage, realIo, type Tree } from "./isolation-ratchet";

export type { Io };

/** The committed baseline, relative to the repository root. */
export const BASELINE_FILE = "tests/unit/core-engine-prose.baseline.json";

const HEADER = "Generated by bun run prose:baseline from scripts/core-engine-prose.ts; never edit by hand.";
const LOCK_SENTENCE = "bun run prose:baseline writes the lower baseline";
const USAGE = "Usage: bun scripts/core-engine-prose.ts [--write | --list [path prefix...]]";
const REPO_ROOT = path.resolve(import.meta.dir, "..");

/** The gate counters, in the baseline's order. */
export const GATE_COUNTERS = ["source.lines", "source.files", "config.lines", "config.files"] as const;
type GateCounter = (typeof GATE_COUNTERS)[number];

/** The report counters, printed and never compared. */
export const REPORT_COUNTERS = [
  "tests.lines",
  "tests.files",
  "source.debtLines",
  "excluded.pathLines",
  "excluded.wordLines",
] as const;
type ReportCounter = (typeof REPORT_COUNTERS)[number];

type ProseTier = "source" | "config" | "tests";

/** A spelling of an engine that no manifest states, with the engine id it names. */
export interface ExtraSpelling {
  readonly spelling: string;
  readonly engine: string;
}

/** Files whose every line is out of the measure. */
export interface ExcludedPath {
  readonly paths: RegExp;
  readonly reason: string;
}

/** Words that name something other than an engine in the files `paths` matches. */
export interface OtherSense {
  readonly paths: RegExp;
  readonly words: readonly string[];
  readonly reason: string;
}

/** Words that name something other than an engine on every line holding `token`, an exact substring. */
export interface Marker {
  readonly token: string;
  readonly words: readonly string[];
  readonly reason: string;
}

/** Words on one reviewed line of `file`, matched by its trimmed text, so the entry follows the line when it moves. */
export interface ExactLine {
  readonly file: string;
  readonly line: string;
  readonly words: readonly string[];
  readonly reason: string;
}

/** Every word on the lines of the top-level list of strings `member` in the JSON file `file`, such as its keywords. */
export interface JsonMember {
  readonly file: string;
  readonly member: string;
  readonly reason: string;
}

/** Source files whose lines are code an open issue removes, counted apart in `source.debtLines`. */
export interface Debt {
  readonly paths: RegExp;
  readonly issue: string;
  readonly reason: string;
}

/** The lists a measurement takes besides the tree. */
export interface ProseLists {
  readonly nonEnginePackages: readonly NonEnginePackage[];
  readonly productWords: readonly string[];
  readonly extraSpellings: readonly ExtraSpelling[];
  readonly excludedPaths: readonly ExcludedPath[];
  readonly otherSenses: readonly OtherSense[];
  readonly markers: readonly Marker[];
  readonly exactLines: readonly ExactLine[];
  readonly jsonMembers: readonly JsonMember[];
  readonly debt: readonly Debt[];
}

/** A counted line: its words normalized and sorted. */
export interface Hit {
  readonly file: string;
  readonly line: number;
  readonly words: readonly string[];
  readonly tier: ProseTier;
}

export interface Baseline {
  readonly counters: Readonly<Record<GateCounter, number>>;
  readonly files: { readonly source: readonly string[]; readonly config: readonly string[] };
}

/**
 * One measurement of a tree: the word list as spelled, every counted line of every tier in file and line order, the
 * baseline values, the report counters, and a message for each stale entry naming the entry and its reason.
 */
export interface Measurement {
  readonly words: readonly string[];
  readonly hits: readonly Hit[];
  readonly baseline: Baseline;
  readonly report: Readonly<Record<ReportCounter, number>>;
  readonly stale: readonly string[];
}

/** A difference between the committed baseline and a measurement. */
export interface Finding {
  readonly kind: "worse" | "better";
  readonly message: string;
}

const ENGINE_PACKAGE = /^packages\/(provider-[^/]+)\//;
const MANIFEST = "libredb-provider.json";
const ISSUE = /^#[1-9]\d*$/;
const BINARY_PROBE = 8000;

/** One word for every spelling that differs only in letter case, white space, `_` or `-`. */
function normalize(word: string): string {
  return word.toLowerCase().replace(/[\s_-]/g, "");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** The pattern of one word: any letter case, and a space that also matches `_`, `-` or nothing. */
function spelled(word: string): string {
  let out = "";
  for (const char of word) {
    if (/\s/.test(char)) out += "[\\s_-]?";
    else if (/[A-Za-z]/.test(char)) out += `[${char.toLowerCase()}${char.toUpperCase()}]`;
    else out += escapeRegExp(char);
  }
  return out;
}

/** The naming pattern over `words`, longest first, with the start and end rules of the module docblock. */
function namingPattern(words: readonly string[]): RegExp {
  const alternatives = [...words]
    .sort((a, b) => b.length - a.length || a.localeCompare(b))
    .map(spelled)
    .join("|");
  return new RegExp(`(?:(?<![A-Za-z0-9])|(?<=[a-z0-9])(?=[A-Z]))(?:${alternatives})(?![a-z])`, "g");
}

/** The normalized words a line names, after the two drop rules. */
function wordsOn(line: string, pattern: RegExp): Set<string> {
  const found = new Set<string>();
  for (const match of line.matchAll(pattern)) {
    const last = match[0].charAt(match[0].length - 1);
    const next = line.charAt((match.index as number) + match[0].length);
    if (/[A-Z]/.test(last) && /[A-Z]/.test(next)) continue;
    if (/\d/.test(last) && /[\da-z]/.test(next)) continue;
    found.add(normalize(match[0]));
  }
  return found;
}

function tierOf(file: string): ProseTier {
  if (
    /^(tests|e2e|vscode-extension\/test|packages\/provider-sdk\/tests|packages\/grant-register\/tests)\//.test(file) ||
    /^playwright.*\.config\.ts$/.test(file)
  ) {
    return "tests";
  }
  if (
    /^(src|bin|scripts|vscode-extension\/src|vscode-extension\/scripts|packages\/provider-sdk|packages\/grant-register)\//.test(
      file,
    ) ||
    /^docker\/[^/]+\.(mjs|sh)$|^docker-entrypoint\.sh$/.test(file)
  ) {
    return "source";
  }
  return "config";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The words every engine package's manifest states, and the ids it serves; a manifest it cannot read is refused. */
function readManifests(tree: Tree, nonEngine: ReadonlySet<string>): { words: string[]; ids: Set<string> } {
  const directories = new Set<string>();
  for (const file of tree.files) {
    const directory = ENGINE_PACKAGE.exec(file)?.[1];
    if (directory !== undefined && !nonEngine.has(directory)) directories.add(directory);
  }
  const names: string[] = [];
  const products: string[] = [];
  const ids: string[] = [];
  const aliases: string[] = [];
  for (const directory of [...directories].sort()) {
    const file = `packages/${directory}/${MANIFEST}`;
    if (!tree.files.includes(file)) throw new Error(`packages/${directory} is an engine package with no ${MANIFEST}`);
    let value: unknown;
    try {
      value = JSON.parse(tree.read(file));
    } catch (error) {
      throw new Error(`${file} is not JSON: ${(error as Error).message}`, { cause: error });
    }
    if (!isObject(value) || !Array.isArray(value.engines)) throw new Error(`${file} has no engines array`);
    for (const engine of value.engines) {
      if (!isObject(engine) || typeof engine.id !== "string")
        throw new Error(`${file} has an engine with no string id`);
      ids.push(engine.id);
      if (typeof engine.displayName === "string") names.push(engine.displayName);
      const fenceAliases = isObject(engine.editor) ? engine.editor.fenceAliases : undefined;
      if (Array.isArray(fenceAliases)) aliases.push(...fenceAliases.filter((alias) => typeof alias === "string"));
    }
    if (Array.isArray(value.compatibility)) {
      for (const row of value.compatibility) {
        if (isObject(row) && typeof row.product === "string") products.push(row.product);
      }
    }
  }
  const sorted = (list: string[]) => [...list].sort((a, b) => a.localeCompare(b));
  return { words: [...sorted(names), ...sorted(products), ...sorted(ids), ...sorted(aliases)], ids: new Set(ids) };
}

/**
 * The 0-based indexes of the lines of `entry`'s list in `text`, the file's text: the key line, one line per item and
 * the closing line. Refuses by name, thrown, a file that is not JSON, a member that is not a top-level list of
 * strings, and a list not written one item per line under exactly one key line.
 */
function jsonMemberLines(entry: JsonMember, text: string, lines: readonly string[]): number[] {
  const refuse = (problem: string): never => {
    throw new Error(`jsonMembers ${entry.file} ${entry.member}: ${problem}`);
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return refuse(`the file is not JSON: ${(error as Error).message}`);
  }
  const items = isObject(value) ? value[entry.member] : undefined;
  if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) {
    return refuse("the member is not a top-level list of strings");
  }
  const keyLine = `${JSON.stringify(entry.member)}: [`;
  const starts = lines.flatMap((line, index) => (line.trim() === keyLine ? [index] : []));
  if (starts.length !== 1) return refuse(`${starts.length} lines read ${keyLine}, where one must`);
  const start = starts[0] as number;
  const indexes = [start];
  items.forEach((item, offset) => {
    const index = start + 1 + offset;
    const expected = `${JSON.stringify(item)}${offset < items.length - 1 ? "," : ""}`;
    if (lines[index]?.trim() !== expected) refuse(`line ${index + 1} is not the item ${expected}, one item per line`);
    indexes.push(index);
  });
  const close = start + 1 + items.length;
  if (!/^\],?$/.test(lines[close]?.trim() ?? "")) refuse(`line ${close + 1} does not close the list`);
  indexes.push(close);
  return indexes;
}

/** The words of `entry` present in `found`. */
function present(entry: readonly string[], found: ReadonlySet<string>): string[] {
  return entry.map(normalize).filter((word) => found.has(word));
}

/** Measures `tree` under `lists`. */
export function measure(tree: Tree, lists: ProseLists): Measurement {
  const nonEngine = new Set(lists.nonEnginePackages.map((entry) => entry.directory));
  const manifests = readManifests(tree, nonEngine);
  const stale: string[] = [];
  const manifestWords = new Set(manifests.words.map((word) => word.toLowerCase()));
  for (const entry of lists.extraSpellings) {
    const key = `extraSpellings ${entry.spelling} (${entry.engine})`;
    if (manifestWords.has(entry.spelling.toLowerCase())) stale.push(`${key}: a manifest already states this spelling`);
    if (!manifests.ids.has(entry.engine)) stale.push(`${key}: no manifest serves the engine ${entry.engine}`);
  }
  const product = new Set(lists.productWords.map(normalize));
  const words: string[] = [];
  const seen = new Set<string>();
  for (const word of [...manifests.words, ...lists.extraSpellings.map((entry) => entry.spelling)]) {
    const key = word.toLowerCase();
    if (key.trim() === "" || seen.has(key) || product.has(normalize(word))) continue;
    seen.add(key);
    words.push(word);
  }
  const pattern = words.length === 0 ? null : namingPattern(words);

  const used = new Set<object>();
  const hits: Hit[] = [];
  const report: Record<ReportCounter, number> = {
    "tests.lines": 0,
    "tests.files": 0,
    "source.debtLines": 0,
    "excluded.pathLines": 0,
    "excluded.wordLines": 0,
  };
  for (const file of tree.files) {
    const directory = ENGINE_PACKAGE.exec(file)?.[1];
    if (directory !== undefined && !nonEngine.has(directory)) continue;
    if (pattern === null) continue;
    const text = tree.read(file);
    if (text.slice(0, BINARY_PROBE).includes("\0")) continue;
    if (text.search(pattern) === -1) continue;
    const tier = tierOf(file);
    const excluded = lists.excludedPaths.find((entry) => entry.paths.test(file));
    const debt = tier === "source" ? lists.debt.find((entry) => entry.paths.test(file)) : undefined;
    const senses = lists.otherSenses.filter((entry) => entry.paths.test(file));
    const exact = lists.exactLines.filter((entry) => entry.file === file);
    const lines = text.split("\n");
    const members = lists.jsonMembers
      .filter((entry) => entry.file === file)
      .map((entry) => ({ entry, lines: new Set(jsonMemberLines(entry, text, lines)) }));
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as string;
      const found = wordsOn(line, pattern);
      if (found.size === 0) continue;
      if (excluded !== undefined) {
        used.add(excluded);
        report["excluded.pathLines"] += 1;
        continue;
      }
      if (debt !== undefined) {
        used.add(debt);
        report["source.debtLines"] += 1;
        continue;
      }
      const removed = new Set<string>();
      const trimmed = line.trim();
      const apply = (entry: object, entryWords: readonly string[]) => {
        const own = present(entryWords, found);
        if (own.length === 0) return;
        used.add(entry);
        for (const word of own) removed.add(word);
      };
      for (const entry of senses) apply(entry, entry.words);
      for (const entry of lists.markers) if (line.includes(entry.token)) apply(entry, entry.words);
      for (const entry of exact) if (entry.line === trimmed) apply(entry, entry.words);
      for (const member of members) if (member.lines.has(index)) apply(member.entry, [...found]);
      const remaining = [...found].filter((word) => !removed.has(word)).sort();
      if (remaining.length === 0) {
        report["excluded.wordLines"] += 1;
        continue;
      }
      hits.push({ file, line: index + 1, words: remaining, tier });
    }
  }

  const reasonless = (key: string, reason: string) => {
    if (reason.trim() === "") stale.push(`${key}: the entry has no reason`);
  };
  const unused = (entry: object, key: string, reason: string, what: string) => {
    reasonless(key, reason);
    if (!used.has(entry)) stale.push(`${key} (${reason}): ${what}; remove or correct the entry`);
  };
  for (const entry of lists.nonEnginePackages) reasonless(`nonEnginePackages ${entry.directory}`, entry.reason);
  for (const entry of lists.excludedPaths) {
    unused(entry, `excludedPaths ${entry.paths.source}`, entry.reason, "it removes no line naming an engine");
  }
  for (const entry of lists.debt) {
    const key = `debt ${entry.paths.source} ${entry.issue}`;
    unused(entry, key, entry.reason, "it removes no source line naming an engine");
    if (!ISSUE.test(entry.issue)) stale.push(`${key}: the issue ${entry.issue} is not written as #<number>`);
  }
  for (const entry of lists.otherSenses) {
    const key = `otherSenses ${entry.paths.source} ${entry.words.join(", ")}`;
    unused(entry, key, entry.reason, "it removes no word on any line");
  }
  for (const entry of lists.markers) {
    const key = `markers ${entry.token} ${entry.words.join(", ")}`;
    unused(entry, key, entry.reason, "it removes no word on any line");
  }
  for (const entry of lists.exactLines) {
    const key = `exactLines ${entry.file}: ${entry.line}`;
    unused(entry, key, entry.reason, "no line of the file has this text and one of its words");
  }
  for (const entry of lists.jsonMembers) {
    const key = `jsonMembers ${entry.file} ${entry.member}`;
    unused(entry, key, entry.reason, "no line of the member's list names an engine");
  }

  const filesOf = (tier: ProseTier) => [...new Set(hits.filter((hit) => hit.tier === tier).map((hit) => hit.file))];
  const linesOf = (tier: ProseTier) => hits.filter((hit) => hit.tier === tier).length;
  const sourceFiles = filesOf("source").sort();
  const configFiles = filesOf("config").sort();
  report["tests.lines"] = linesOf("tests");
  report["tests.files"] = filesOf("tests").length;
  return {
    words,
    hits,
    baseline: {
      counters: {
        "source.lines": linesOf("source"),
        "source.files": sourceFiles.length,
        "config.lines": linesOf("config"),
        "config.files": configFiles.length,
      },
      files: { source: sourceFiles, config: configFiles },
    },
    report,
    stale,
  };
}

/**
 * Every difference between the committed baseline and a measurement: a gate counter that rose, or a file that newly
 * names an engine, is worse; a counter that fell, or a file that no longer names one, is better. Equal baselines yield
 * none.
 */
export function compareWithBaseline(baseline: Baseline, current: Baseline): Finding[] {
  const findings: Finding[] = [];
  for (const name of GATE_COUNTERS) {
    const before = baseline.counters[name];
    const now = current.counters[name];
    if (now > before) findings.push({ kind: "worse", message: `${name}: baseline ${before}, now ${now}` });
    if (now < before) {
      findings.push({ kind: "better", message: `${name}: baseline ${before}, now ${now}; ${LOCK_SENTENCE}` });
    }
  }
  for (const tier of ["source", "config"] as const) {
    for (const file of current.files[tier]) {
      if (!baseline.files[tier].includes(file)) {
        findings.push({
          kind: "worse",
          message: `files.${tier}: ${file} names an engine and the baseline does not list it`,
        });
      }
    }
    for (const file of baseline.files[tier]) {
      if (!current.files[tier].includes(file)) {
        findings.push({
          kind: "better",
          message: `files.${tier}: ${file} no longer names an engine; ${LOCK_SENTENCE}`,
        });
      }
    }
  }
  return findings;
}

/** The baseline file's text: a header, every gate counter in order, both file lists, and a final newline. */
export function renderBaseline(baseline: Baseline): string {
  const counters = Object.fromEntries(GATE_COUNTERS.map((name) => [name, baseline.counters[name]]));
  const files = { source: baseline.files.source, config: baseline.files.config };
  return `${JSON.stringify({ "//": HEADER, counters, files }, null, 2)}\n`;
}

/** Reads the baseline file's text, refusing by name a missing, unknown or malformed counter or file list. */
export function parseBaseline(text: string): Baseline {
  const refuse = (problem: string): never => {
    throw new Error(`${BASELINE_FILE}: ${problem}; the file is generated by bun run prose:baseline`);
  };
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || !isObject(value.counters) || !isObject(value.files)) {
    return refuse("the file is not an object with counters and files");
  }
  for (const name of Object.keys(value.counters)) {
    if (!(GATE_COUNTERS as readonly string[]).includes(name)) refuse(`counter ${name} is not a gate counter`);
  }
  const counters = {} as Record<GateCounter, number>;
  for (const name of GATE_COUNTERS) {
    const count = value.counters[name];
    if (count === undefined) refuse(`counter ${name} is missing`);
    if (!Number.isInteger(count) || (count as number) < 0) refuse(`counter ${name} is not a non-negative integer`);
    counters[name] = count as number;
  }
  for (const name of Object.keys(value.files)) {
    if (name !== "source" && name !== "config") refuse(`file list ${name} is not a baseline file list`);
  }
  const list = (name: "source" | "config"): string[] => {
    const files = (value.files as Record<string, unknown>)[name];
    if (!Array.isArray(files) || !files.every((file) => typeof file === "string")) {
      return refuse(`file list ${name} is missing or not a list of strings`);
    }
    return files as string[];
  };
  return { counters, files: { source: list("source"), config: list("config") } };
}

/** The command line; returns the exit code. `lists` is the lists file's for the real command. */
export function main(argv: readonly string[], io: Io, lists: ProseLists): number {
  const write = argv.length === 1 && argv[0] === "--write";
  const listing = argv[0] === "--list";
  if (!write && !listing && argv.length !== 0) {
    io.error(USAGE);
    return 2;
  }
  const measured = measure({ files: io.list(), read: io.read }, lists);
  if (listing) {
    const prefixes = argv.slice(1);
    for (const hit of measured.hits) {
      if (prefixes.length > 0 && !prefixes.some((prefix) => hit.file.startsWith(prefix))) continue;
      io.log(`${hit.file}:${hit.line}\t${hit.words.join(",")}\t${hit.tier}`);
    }
    return 0;
  }
  if (!write) {
    for (const name of GATE_COUNTERS) io.log(`gate ${name} ${measured.baseline.counters[name]}`);
    for (const name of REPORT_COUNTERS) io.log(`report ${name} ${measured.report[name]}`);
    return 0;
  }
  if (measured.stale.length > 0) {
    for (const line of measured.stale) io.error(line);
    io.error("The baseline is not rewritten: remove or correct each stale entry above.");
    return 1;
  }
  const committed = io.readBaseline();
  if (committed !== null) {
    const worse = compareWithBaseline(parseBaseline(committed), measured.baseline).filter(
      (finding) => finding.kind === "worse",
    );
    if (worse.length > 0) {
      for (const finding of worse) io.error(finding.message);
      io.error("The baseline is not rewritten: --write never raises a gate counter.");
      return 1;
    }
  }
  io.writeBaseline(renderBaseline(measured.baseline));
  io.log(`Wrote ${BASELINE_FILE}`);
  return 0;
}

/** The committed exclusion lists of the real command, relative to the repository root. */
export const PROSE_LISTS_FILE = "scripts/core-engine-prose.lists.json";

const LIST_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  extraSpellings: ["spelling", "engine"],
  excludedPaths: ["paths", "reason"],
  debt: ["paths", "issue", "reason"],
  otherSenses: ["paths", "words", "reason"],
  markers: ["token", "words", "reason"],
  exactLines: ["file", "line", "words", "reason"],
  jsonMembers: ["file", "member", "reason"],
};

/**
 * Reads the lists file's text: `productWords`, a list of strings, and one list per form of `LIST_MEMBERS`, each entry
 * an object with exactly that form's members, every member a string but `words`, a list of strings; `paths` is the
 * source of a regular expression over a file path. A missing or unknown list, an entry with a missing, unknown or
 * malformed member and a `paths` that does not compile are refused by name. `NON_ENGINE_PACKAGES` is the ratchet's.
 */
export function parseProseLists(text: string): ProseLists {
  const refuse = (problem: string): never => {
    throw new Error(`${PROSE_LISTS_FILE}: ${problem}`);
  };
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) return refuse("the file is not an object");
  for (const name of Object.keys(value)) {
    if (name !== "//" && name !== "productWords" && !(name in LIST_MEMBERS)) refuse(`${name} is not a list`);
  }
  const strings = (list: unknown, name: string): string[] => {
    if (!Array.isArray(list) || !list.every((item) => typeof item === "string")) {
      return refuse(`${name} is not a list of strings`);
    }
    return list as string[];
  };
  const entries = (name: string): Record<string, unknown>[] => {
    const list = value[name];
    if (!Array.isArray(list)) return refuse(`${name} is missing or not a list`);
    const members = LIST_MEMBERS[name] as readonly string[];
    return list.map((entry: unknown, index) => {
      const at = `${name}[${index}]`;
      if (!isObject(entry)) return refuse(`${at} is not an object`);
      for (const member of Object.keys(entry)) if (!members.includes(member)) refuse(`${at}.${member} is not a member`);
      for (const member of members) {
        if (member === "words") strings(entry.words, `${at}.words`);
        else if (typeof entry[member] !== "string") refuse(`${at}.${member} is missing or not a string`);
      }
      if (members.includes("paths")) {
        try {
          entry.paths = new RegExp(entry.paths as string);
        } catch (error) {
          return refuse(`${at}.paths is not a regular expression: ${(error as Error).message}`);
        }
      }
      return entry;
    });
  };
  const productWords = strings(value.productWords, "productWords");
  return {
    nonEnginePackages: NON_ENGINE_PACKAGES,
    productWords,
    extraSpellings: entries("extraSpellings") as unknown as ExtraSpelling[],
    excludedPaths: entries("excludedPaths") as unknown as ExcludedPath[],
    debt: entries("debt") as unknown as Debt[],
    otherSenses: entries("otherSenses") as unknown as OtherSense[],
    markers: entries("markers") as unknown as Marker[],
    exactLines: entries("exactLines") as unknown as ExactLine[],
    jsonMembers: entries("jsonMembers") as unknown as JsonMember[],
  };
}

if (import.meta.main) {
  const lists = parseProseLists(readFileSync(path.join(REPO_ROOT, PROSE_LISTS_FILE), "utf8"));
  process.exitCode = main(process.argv.slice(2), realIo(REPO_ROOT, path.join(REPO_ROOT, BASELINE_FILE)), lists);
}
