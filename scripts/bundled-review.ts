/**
 * The bundled review: Studio's readable copy of what each bundled provider package states that decides what Studio
 * confirms before a write runs and what it grants, `distribution/bundled-review.json` (`BUNDLED_REVIEW`), so a bump of
 * the SDK or of a bundled package that changes a grant or a confirmation record is a diff its pull request shows, and
 * the write confirmation set (tests/unit/write-confirmation-set.test.ts) fails until that diff is committed.
 *
 * What it reads: the bundled packages of the list `distribution/bundled/package.json`, through `bundledPackages`
 * (scripts/bundled-set.mjs), each with its name and manifest file; nothing else, so it reads whatever the bundled set
 * answers, the installed packages once they leave the repository's workspace.
 *
 * What it holds, for each package by npm name in the list's order, for each engine by id in its manifest's order
 * (`EngineReview`):
 * - `grants`: the engine's `grants` composed by the SDK (`composeEngineGrant`), every member stated, as the grant
 *   register reads its row; the grant's review notes (`reasons`) are not claims and are left out;
 * - `grammar`: the members of its `sqlText.grammar` the confirmation gate reads (`GRAMMAR_MEMBERS`), each one left out
 *   at its absent reading, or null where the engine states no SQL text;
 * - `confirmation`: its `statementLanguageData.confirmation` composed by the SDK (`composeStatementLanguageData`), or
 *   null where it states no statement language data;
 * - `consoleRoutes`: the routes of the console it states as data (`editor.language.consoleData.routes`), whose classes
 *   a console-route reader confirms by, or null where it states none.
 * No version is held, so a bump that changes none of these needs no new review.
 *
 * `reviewDifferences(held, current)` names each difference in one sentence: `<package> <engine>: <record> drops <x>` and
 * `adds <x>` for a list record, each element as JSON; `<record> is <new>, the review holds <old>` otherwise, a member
 * left out read as `absent`; and each package or engine one side holds and the other does not.
 *
 * The command line is `--write` alone (`bun run bundled:review`), which writes the review where its text differs; any
 * other command line prints the usage and answers 2. It imports nothing under tests/.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import {
  type ComposedGrantClaims,
  type ComposedStatementLanguageData,
  composeEngineGrant,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/compose";
import type { EngineDeclaration, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { bundledPackages } from "./bundled-set.mjs";

/** The review, relative to the repository's root. */
export const BUNDLED_REVIEW = "distribution/bundled-review.json";

/** The command that writes the review. */
export const REVIEW_COMMAND = "bun run bundled:review";

const USAGE = `Usage: ${REVIEW_COMMAND}, which runs bun scripts/bundled-review.ts --write`;

type Grammar = NonNullable<EngineDeclaration["sqlText"]>["grammar"];

/** The members of an engine's grammar the confirmation gate reads, held as the gate reads them. */
export interface GrammarReview {
  readonly confirmForms: NonNullable<Grammar["confirmForms"]>;
  readonly confirmFormsWhen: NonNullable<Grammar["confirmFormsWhen"]>;
  readonly confirmCodeForms: NonNullable<Grammar["confirmCodeForms"]>;
  readonly confirmExemptForms: NonNullable<Grammar["confirmExemptForms"]>;
  readonly confirmConfigKeys: Grammar["confirmConfigKeys"];
  readonly script: Grammar["script"];
  readonly explainExecutesWithAnalyze: Grammar["explainExecutesWithAnalyze"];
}

/** One engine's review; see the module's docblock. */
export interface EngineReview {
  readonly grants: ComposedGrantClaims;
  readonly grammar: GrammarReview | null;
  readonly confirmation: ComposedStatementLanguageData["confirmation"] | null;
  readonly consoleRoutes: readonly unknown[] | null;
}

/** The review: each package's engines' reviews, by package name, then by engine id. */
export type BundledReview = Readonly<Record<string, Readonly<Record<string, EngineReview>>>>;

/** A bundled package as the review reads it: its npm name and its parsed manifest. */
export interface ReviewedPackage {
  readonly name: string;
  readonly manifest: ProviderManifest;
}

/** `engine`'s grammar members the gate reads, or null where it states no SQL text. */
function grammarReview(engine: EngineDeclaration): GrammarReview | null {
  const grammar = engine.sqlText?.grammar;
  if (grammar === undefined) return null;
  return {
    confirmForms: grammar.confirmForms ?? absentReading("engines[].sqlText.grammar.confirmForms"),
    confirmFormsWhen: grammar.confirmFormsWhen ?? absentReading("engines[].sqlText.grammar.confirmFormsWhen"),
    confirmCodeForms: grammar.confirmCodeForms ?? absentReading("engines[].sqlText.grammar.confirmCodeForms"),
    confirmExemptForms: grammar.confirmExemptForms ?? absentReading("engines[].sqlText.grammar.confirmExemptForms"),
    confirmConfigKeys: grammar.confirmConfigKeys,
    script: grammar.script,
    explainExecutesWithAnalyze: grammar.explainExecutesWithAnalyze,
  };
}

/**
 * The review of `packages`, in their order and each manifest's engine order.
 *
 * @throws {Error} Naming the package and the engine, for an engine that states no grants.
 */
export function bundledReview(packages: readonly ReviewedPackage[]): BundledReview {
  return Object.fromEntries(
    packages.map(({ name, manifest }) => [
      name,
      Object.fromEntries(
        manifest.engines.map((engine): [string, EngineReview] => {
          if (engine.grants === undefined) {
            throw new Error(`${name} ${engine.id} states no grants: every bundled engine states its grant`);
          }
          return [
            engine.id,
            {
              grants: composeEngineGrant(engine.grants).grants,
              grammar: grammarReview(engine),
              confirmation: composeStatementLanguageData(engine.statementLanguageData)?.confirmation ?? null,
              consoleRoutes: engine.editor?.language?.consoleData?.routes ?? null,
            },
          ];
        }),
      ),
    ]),
  );
}

/** The parsed JSON of `file`, or an error naming it. */
function readJson(file: string): unknown {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON: ${(error as Error).message}`, { cause: error });
  }
}

/** The review of the bundled set under `root`, read through `bundledPackages`. */
export function readBundledReview(root: string): BundledReview {
  return bundledReview(
    bundledPackages(root).map(({ name, manifestFile }) => ({
      name,
      manifest: readJson(manifestFile) as ProviderManifest,
    })),
  );
}

/** The committed review under `root`, or an error naming the file and the command that writes it. */
export function heldReview(root: string): BundledReview {
  const file = path.join(root, BUNDLED_REVIEW);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(`${BUNDLED_REVIEW} is missing: run \`${REVIEW_COMMAND}\` and commit it`, { cause: error });
  }
  return JSON.parse(text) as BundledReview;
}

/** The review's text as written: two-space JSON and a final newline. */
export function reviewText(review: BundledReview): string {
  return `${JSON.stringify(review, null, 2)}\n`;
}

/** A value as a sentence names it: JSON, or `absent` for a member left out. */
function named(value: unknown): string {
  return value === undefined ? "absent" : JSON.stringify(value);
}

/** The elements of `from` that `minus` does not hold, counted as a multiset of their JSON. */
function without(from: readonly unknown[], minus: readonly unknown[]): string[] {
  const left = minus.map((element) => JSON.stringify(element));
  return from
    .map((element) => JSON.stringify(element))
    .filter((element) => {
      const at = left.indexOf(element);
      if (at === -1) return true;
      left.splice(at, 1);
      return false;
    });
}

/** The sentences naming how record `record` of `label` differs, `held` the review's value and `current` the set's. */
function recordDifferences(label: string, record: string, held: unknown, current: unknown): string[] {
  if (JSON.stringify(held) === JSON.stringify(current)) return [];
  if (Array.isArray(held) && Array.isArray(current)) {
    const sentences = [
      ...without(held, current).map((element) => `${label}: ${record} drops ${element}`),
      ...without(current, held).map((element) => `${label}: ${record} adds ${element}`),
    ];
    if (sentences.length > 0) return sentences;
  }
  return [`${label}: ${record} is ${named(current)}, the review holds ${named(held)}`];
}

/** Whether `value` is a JSON object. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The sentences naming how part `part` of `label`'s review differs, member by member where both sides hold one. */
function partDifferences(label: string, part: string, held: unknown, current: unknown): string[] {
  if (!isObject(held) || !isObject(current)) return recordDifferences(label, part, held, current);
  const members = [...new Set([...Object.keys(current), ...Object.keys(held)])];
  return members.flatMap((member) => recordDifferences(label, `${part}.${member}`, held[member], current[member]));
}

/** The parts of an engine's review, in the order a sentence names them. */
const PARTS = ["grants", "grammar", "confirmation", "consoleRoutes"] as const;

/**
 * One sentence per difference between `held`, the committed review, and `current`, the bundled set's: in the review's
 * package and engine order, then each package or engine only the set holds. Empty where they agree.
 */
export function reviewDifferences(held: BundledReview, current: BundledReview): string[] {
  const sentences: string[] = [];
  for (const [name, heldEngines] of Object.entries(held)) {
    const currentEngines = current[name];
    if (currentEngines === undefined) {
      sentences.push(`${name}: the review holds it, the bundled set lists it no more`);
      continue;
    }
    for (const [id, heldEngine] of Object.entries(heldEngines)) {
      const currentEngine = currentEngines[id];
      if (currentEngine === undefined) {
        sentences.push(`${name} ${id}: the review holds it, the package states it no more`);
        continue;
      }
      for (const part of PARTS) {
        sentences.push(...partDifferences(`${name} ${id}`, part, heldEngine[part], currentEngine[part]));
      }
    }
    for (const [id, engine] of Object.entries(currentEngines)) {
      if (!(id in heldEngines)) {
        sentences.push(`${name} ${id}: the package states it, the review holds none: ${JSON.stringify(engine)}`);
      }
    }
  }
  for (const name of Object.keys(current)) {
    if (!(name in held)) sentences.push(`${name}: the bundled set lists it, the review holds none`);
  }
  return sentences;
}

/** Where the command line's lines go. */
export interface ReviewIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** The command line over the repository at `root`; returns the exit code. */
export function main(argv: readonly string[], root: string, io: ReviewIo): number {
  if (argv.length !== 1 || argv[0] !== "--write") {
    io.error(USAGE);
    return 2;
  }
  const text = reviewText(readBundledReview(root));
  const file = path.join(root, BUNDLED_REVIEW);
  let written: string | null;
  try {
    written = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    written = null;
  }
  if (written === text) {
    io.log(`${BUNDLED_REVIEW} is current`);
    return 0;
  }
  writeFileSync(file, text);
  io.log(`wrote ${BUNDLED_REVIEW}`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), path.resolve(import.meta.dir, ".."), {
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  });
}
