/**
 * The bundled review: Studio's readable copy of what each bundled provider package states that decides what Studio
 * confirms before a write runs, what it grants and what can be written, `distribution/bundled-review.json`
 * (`BUNDLED_REVIEW`), so a bump of the SDK or of a bundled package that changes a grant, a confirmation record or a
 * write path is a diff its pull request shows, and the write confirmation set
 * (tests/unit/write-confirmation-set.test.ts) fails until that diff is committed.
 *
 * What it reads: the bundled packages of the list `distribution/bundled/package.json`, through `bundledPackages`
 * (scripts/bundled-set.mjs), each with its name and manifest file; nothing else, so it reads whatever the bundled set
 * answers, the installed packages once they leave the repository's workspace.
 *
 * What it holds, for each package by npm name in the list's order, for each engine by id in its manifest's order
 * (`EngineReview`):
 * - `grants`: the engine's `grants` composed as the grant register reads its row (`manifestEngineGrants`,
 *   src/lib/provider-host/manifest-grants.ts, the one module that composes a manifest's grants), every member stated;
 *   the grant's review notes (`reasons`) are not claims and are left out;
 * - `grammar`: its whole `sqlText.grammar`, every input the confirmation gate reads of it, composed (`composedAt`), or
 *   null where the engine states no SQL text;
 * - `confirmation`: its `statementLanguageData.confirmation` composed by the SDK (`composeStatementLanguageData`), or
 *   null where it states no statement language data;
 * - `consoleData`: the whole console it states as data (`editor.language.consoleData`), its dialect and the routes whose
 *   classes a console-route reader confirms by, composed (`composedAt`), or null where it states none;
 * - `writes`: what the engine can write. `paths` is the reach it states of each write path
 *   (`safeguards.writePaths`), or null where it states none, which Studio reads as open on every path; `uploadKinds` is
 *   each object kind that takes a file (`takesUpload`) and the most bytes of one. No digest of the grants covers
 *   either, so a package that gains a write is seen here alone.
 * Composed is the SDK's sense: each member the SDK's table of absent readings (`ABSENT_READINGS`) names below the part
 * and the declaration leaves out is written at that reading, so the review states no default of its own.
 * No version is held, so a bump that changes none of these needs no new review. Each part is written in a canonical
 * form, its object keys sorted at every depth (`canonical`), so a member's key order alone never changes the review;
 * a list keeps its order, which can mean something, and the packages and engines keep the list's and the manifest's.
 *
 * `reviewDifferences(held, current)` names each difference in one sentence by package, engine and the member's path:
 * `<record> drops <x>` and `adds <x>` for a list, each element as JSON; `<record> is reordered: it is <new>, the review
 * holds <old>` for a list that differs by its order alone; `<record> is <new>, the review holds <old>` otherwise, a
 * member left out read as `absent`; each package or engine one side holds and the other does not; and a package's
 * engines, or the set's packages, reordered.
 *
 * The command line is `--write` alone (`bun run bundled:review`), which writes the review where its text differs; any
 * other command line prints the usage and answers 2. It imports nothing under tests/.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ABSENT_READINGS } from "@libredb/provider-sdk/absent-readings";
import {
  type ComposedGrantClaims,
  type ComposedStatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/compose";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { manifestEngineGrants } from "../src/lib/provider-host/manifest-grants";
import { bundledPackages } from "./bundled-set.mjs";

/** The review, relative to the repository's root. */
export const BUNDLED_REVIEW = "distribution/bundled-review.json";

/** The command that writes the review. */
export const REVIEW_COMMAND = "bun run bundled:review";

const USAGE = `Usage: ${REVIEW_COMMAND}, which runs bun scripts/bundled-review.ts --write`;

/** One engine's review; see the module's docblock. Each part is in its canonical form. */
export interface EngineReview {
  readonly grants: ComposedGrantClaims;
  readonly grammar: Readonly<Record<string, unknown>> | null;
  readonly confirmation: ComposedStatementLanguageData["confirmation"] | null;
  readonly consoleData: Readonly<Record<string, unknown>> | null;
  readonly writes: {
    readonly paths: Readonly<Record<string, string>> | null;
    readonly uploadKinds: Readonly<Record<string, number>>;
  };
}

/** The review: each package's engines' reviews, by package name, then by engine id. */
export type BundledReview = Readonly<Record<string, Readonly<Record<string, EngineReview>>>>;

/** A bundled package as the review reads it: its npm name and its parsed manifest. */
export interface ReviewedPackage {
  readonly name: string;
  readonly manifest: ProviderManifest;
}

/** Whether `value` is a JSON object. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The absent readings, by the member path the SDK's table names them by. */
const READINGS: ReadonlyMap<string, unknown> = new Map(Object.entries(ABSENT_READINGS));

/**
 * `value`, declared at member path `at` (the SDK table's spelling, `engines[].sqlText.grammar` and below), composed:
 * every member the table names directly below `at` that `value` leaves out written at its absent reading, at every
 * depth, a list's items read at `<at>[]`.
 */
function composedAt(value: unknown, at: string): unknown {
  if (Array.isArray(value)) return value.map((item) => composedAt(item, `${at}[]`));
  if (!isObject(value)) return value;
  const composed: Record<string, unknown> = {};
  for (const [member, reading] of READINGS) {
    const name = member.startsWith(`${at}.`) ? member.slice(at.length + 1) : null;
    if (name !== null && !/[.[]/.test(name) && value[name] === undefined) composed[name] = reading;
  }
  for (const [name, member] of Object.entries(value)) composed[name] = composedAt(member, `${at}.${name}`);
  return composed;
}

/** `value` with its object keys sorted in code unit order at every depth; a list keeps its order. */
function canonical<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => canonical(item)) as T;
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((name) => [name, canonical(value[name])]),
  ) as T;
}

/** What `engine` can write, its reach on each path and the kinds that take a file; see the module's docblock. */
function writesOf({ safeguards, objects }: ProviderManifest["engines"][number]): EngineReview["writes"] {
  const paths = safeguards?.writePaths;
  return {
    paths:
      paths === undefined
        ? null
        : Object.fromEntries(
            Object.entries({ objectUpload: { reach: "absent" }, ...paths }).map(([name, { reach }]) => [name, reach]),
          ),
    uploadKinds: Object.fromEntries(
      (objects?.objectKinds ?? []).flatMap(({ id, takesUpload }) =>
        takesUpload === undefined ? [] : [[id, takesUpload.maxBytes]],
      ),
    ),
  };
}

/**
 * The review of `packages`, in their order and each manifest's engine order.
 *
 * @throws {Error} Naming the package and the engine, for an engine that states no grants.
 */
export function bundledReview(packages: readonly ReviewedPackage[]): BundledReview {
  return Object.fromEntries(
    packages.map(({ name, manifest }) => {
      const composed = new Map(manifestEngineGrants(manifest).map(({ engine, grants }) => [engine, grants]));
      return [
        name,
        Object.fromEntries(
          manifest.engines.map((engine): [string, EngineReview] => {
            const grants = composed.get(engine.id);
            if (grants === undefined) {
              throw new Error(`${name} ${engine.id} states no grants: every bundled engine states its grant`);
            }
            const grammar = engine.sqlText?.grammar;
            const consoleData = engine.editor?.language?.consoleData;
            return [
              engine.id,
              canonical({
                grants,
                grammar:
                  grammar === undefined
                    ? null
                    : (composedAt(grammar, "engines[].sqlText.grammar") as Readonly<Record<string, unknown>>),
                confirmation: composeStatementLanguageData(engine.statementLanguageData)?.confirmation ?? null,
                consoleData:
                  consoleData === undefined
                    ? null
                    : (composedAt(consoleData, "engines[].editor.language.consoleData") as Readonly<
                        Record<string, unknown>
                      >),
                writes: writesOf(engine),
              }),
            ];
          }),
        ),
      ];
    }),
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
  try {
    return JSON.parse(text) as BundledReview;
  } catch (error) {
    throw new Error(`${BUNDLED_REVIEW} is not JSON: ${(error as Error).message}`, { cause: error });
  }
}

/** The review's text as written: two-space JSON and a final newline. */
export function reviewText(review: BundledReview): string {
  return `${JSON.stringify(review, null, 2)}\n`;
}

/** `value` as JSON in its canonical form, so two values that differ by key order alone read as one. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/** A value as a sentence names it: JSON, or `absent` for a member left out. */
function named(value: unknown): string {
  return value === undefined ? "absent" : canonicalJson(value);
}

/** The elements of `from` that `minus` does not hold, counted as a multiset of their canonical JSON. */
function without(from: readonly unknown[], minus: readonly unknown[]): string[] {
  const left = minus.map((element) => canonicalJson(element));
  return from
    .map((element) => canonicalJson(element))
    .filter((element) => {
      const at = left.indexOf(element);
      if (at === -1) return true;
      left.splice(at, 1);
      return false;
    });
}

/**
 * The sentences naming how member `record` of `label` differs, `held` the review's value and `current` the set's: an
 * object member by member at every depth, a list by what it drops and adds or, where it differs by order alone, as
 * reordered, and any other value as what it is and what the review holds.
 */
function recordDifferences(label: string, record: string, held: unknown, current: unknown): string[] {
  if (canonicalJson(held) === canonicalJson(current)) return [];
  if (isObject(held) && isObject(current)) {
    const members = [...new Set([...Object.keys(current), ...Object.keys(held)])].sort();
    return members.flatMap((member) => recordDifferences(label, `${record}.${member}`, held[member], current[member]));
  }
  if (Array.isArray(held) && Array.isArray(current)) {
    const sentences = [
      ...without(held, current).map((element) => `${label}: ${record} drops ${element}`),
      ...without(current, held).map((element) => `${label}: ${record} adds ${element}`),
    ];
    if (sentences.length > 0) return sentences;
    return [`${label}: ${record} is reordered: it is ${named(current)}, the review holds ${named(held)}`];
  }
  return [`${label}: ${record} is ${named(current)}, the review holds ${named(held)}`];
}

/** Whether the names both `held` and `current` list stand in another order in each. */
function reordered(held: readonly string[], current: readonly string[]): boolean {
  const common = held.filter((name) => current.includes(name));
  return canonicalJson(common) !== canonicalJson(current.filter((name) => held.includes(name)));
}

/** The parts of an engine's review, in the order a sentence names them. */
const PARTS = ["grants", "grammar", "confirmation", "consoleData", "writes"] as const;

/**
 * One sentence per difference between `held`, the committed review, and `current`, the bundled set's: in the review's
 * package and engine order, then each package or engine only the set holds, a package's engines reordered after its
 * engines, and the set's packages reordered last. Empty where they agree.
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
        sentences.push(...recordDifferences(`${name} ${id}`, part, heldEngine[part], currentEngine[part]));
      }
    }
    for (const [id, engine] of Object.entries(currentEngines)) {
      if (!(id in heldEngines)) {
        sentences.push(`${name} ${id}: the package states it, the review holds none: ${JSON.stringify(engine)}`);
      }
    }
    const [heldIds, currentIds] = [Object.keys(heldEngines), Object.keys(currentEngines)];
    if (reordered(heldIds, currentIds)) {
      sentences.push(
        `${name}: its engines are reordered: they are ${JSON.stringify(currentIds)}, the review holds ${JSON.stringify(heldIds)}`,
      );
    }
  }
  for (const name of Object.keys(current)) {
    if (!(name in held)) sentences.push(`${name}: the bundled set lists it, the review holds none`);
  }
  const [heldNames, currentNames] = [Object.keys(held), Object.keys(current)];
  if (reordered(heldNames, currentNames)) {
    sentences.push(
      `the bundled set's packages are reordered: they are ${JSON.stringify(currentNames)}, the review holds ${JSON.stringify(heldNames)}`,
    );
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
