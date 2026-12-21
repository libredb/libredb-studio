import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { type PublishedEngine, publishedExternalEngines } from "../helpers/published-engines";

/**
 * The chart's description and keywords, held to the published external engines (tests/helpers/published-engines.ts:
 * the bundled packages') rather than copied into a provider's own test, so a new provider edits this list's source and
 * never another provider's test file.
 *
 * The description is listing copy: it names a few well-known engines and no count, so a new engine changes nothing in
 * it, and every engine it names must be one the image serves. The keywords are search words, so every external engine
 * has one.
 */
const ROOT = path.resolve(import.meta.dir, "../..");
const chart = parseYaml(readFileSync(path.join(ROOT, "charts/libredb-studio/Chart.yaml"), "utf8")) as {
  readonly description: string;
  readonly keywords: readonly string[];
};

const NUMBER_WORDS = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];

/** A number of engines, in digits or in English words, as a description could state one. */
const ENGINE_COUNT = new RegExp(`\\b(?:\\d+|(?:${NUMBER_WORDS.join("|")})(?:-[a-z]+)?) (?:database )?engines\\b`, "i");

const PUBLISHED = publishedExternalEngines();

/** The engine's name as the chart writes it: its published name without a trailing "(dialect)". */
const chartName = ({ name }: PublishedEngine): string => name.replace(/ \([^)]*\)$/, "");

/** The keyword an evaluator searches for, where it is not the type id itself. */
const KEYWORD_ALIAS: Readonly<Record<string, string>> = { postgres: "postgresql" };

const PREFIX = "Web-based SQL IDE for cloud-native teams, for ";
const SUFFIX = " and many more engines";

/** The engines the description names between its prefix and " and many more engines", split on ", ". */
function namedEngines(description: string): string[] {
  if (!description.startsWith(PREFIX) || !description.includes(SUFFIX)) {
    throw new Error(`the chart description does not read "${PREFIX}<engines>${SUFFIX}": ${description}`);
  }
  return description.slice(PREFIX.length, description.indexOf(SUFFIX)).split(", ");
}

describe("the chart description names published engines and no count, and the keywords follow the external engines", () => {
  test("the description states no number of engines", () => {
    expect(chart.description).not.toMatch(ENGINE_COUNT);
    expect("supporting forty-three engines").toMatch(ENGINE_COUNT);
    expect("for 42 database engines").toMatch(ENGINE_COUNT);
  });

  test("every engine the description names is a published external engine, and it names fewer than all", () => {
    const named = namedEngines(chart.description);
    const published = new Set(PUBLISHED.map(chartName));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => !published.has(name))).toEqual([]);
    expect(named.length).toBeLessThan(published.size);
  });

  test("every external engine has its keyword", () => {
    for (const { type } of PUBLISHED) expect(chart.keywords).toContain(KEYWORD_ALIAS[type] ?? type);
  });
});
