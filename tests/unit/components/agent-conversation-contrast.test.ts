/**
 * Every colour the conversation's own components write text in, measured on the grounds they stand on, in both themes
 * (#3891). The classes are read from the components, so a paler one added later is measured too.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { composite, contrast, parseColor } from "../../helpers/contrast";

const ROOT = join(import.meta.dir, "../../..");
const COMPONENTS = ["AnswerText", "Fold", "Notice", "QueryCard", "ResultCard", "StepsLine"];
const theme = readFileSync(join(ROOT, "src/styles/theme.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function tokensOf(selector: string): ReadonlyMap<string, string> {
  const start = theme.indexOf(`${selector} {`);
  const block = theme.slice(start, theme.indexOf("\n}", start));
  return new Map(
    [...block.matchAll(/--studio-([a-z0-9-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]),
  );
}

const source = COMPONENTS.map((name) => readFileSync(join(ROOT, `src/components/agent/${name}.tsx`), "utf8")).join(
  "\n",
);
const text = [
  ...new Set([...source.matchAll(/\btext-((?:fg|warning|danger|success|brand)[a-z-]*)\b/g)].map((match) => match[1])),
];

describe.each([":root", ".dark"])("text of the conversation in %s", (selector) => {
  const tokens = tokensOf(selector);
  const color = (token: string) => {
    const value = tokens.get(token);
    if (value === undefined) throw new Error(`theme.css declares no --studio-${token} in ${selector}`);
    return parseColor(value);
  };

  test("the scan finds the components' colours", () => {
    expect(text).toEqual(expect.arrayContaining(["fg", "fg-secondary", "fg-tertiary", "warning-bright"]));
  });

  test.each(text)("%s reads at 4.5 to 1 on the panel and on a query's ground", (token) => {
    for (const ground of ["surface", "sunken"]) {
      const { rgb: behind } = color(ground);
      const { rgb, alpha } = color(token);
      expect(contrast(composite(rgb, behind, alpha), behind)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
