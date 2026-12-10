/**
 * The plan view's goldens: how a golden is written and read. tests/components/plan-view-goldens.test.tsx holds what
 * `VisualExplain` draws for each planted plan (tests/fixtures/plan-view/planted-plans.json) to the markup golden beside
 * it, one `DrawnCase` per plan: `opens`, the label of the tab it opens on (the markup itself where it shows no tab
 * strip), `tabs`, each tab of its strip by the tab's label, and `aiPlan`, the plan the AI tab sends to
 * `/api/ai/explain`. An icon is held by its classes alone.
 *
 * `PLAN_GOLDENS=write` rewrites a golden from the code as it is. Without it the tests compare.
 *
 * The files are written with every character outside printable ASCII as a `\u` escape, so no invisible or
 * bidirectional character is ever written literally into the tree; `JSON.parse` reads the escapes back.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** True when the run rewrites the goldens' answers instead of comparing them. */
export const WRITING_GOLDENS = process.env.PLAN_GOLDENS === "write";

/** One case's drawing: the tab it opens on (or its markup), each tab by its label, and the plan the AI tab sends. */
export interface DrawnCase {
  readonly name: string;
  readonly opens: string;
  readonly tabs: Readonly<Record<string, string>>;
  readonly aiPlan?: unknown;
}

/** `value` as indented JSON with every character outside printable ASCII escaped, and a final newline. */
export function goldenText(value: unknown): string {
  const text = JSON.stringify(value, null, 2).replace(
    /[^\n\x20-\x7e]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${text}\n`;
}

/** The parsed JSON of `file`, or an error naming it. */
export function readGoldenFile<T>(file: string): T {
  if (!existsSync(file)) throw new Error(`${file} is missing: run the golden test with PLAN_GOLDENS=write to write it`);
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/** Writes `value` to `file` in the goldens' text form. */
export function writeGoldenFile(file: string, value: unknown): void {
  writeFileSync(file, goldenText(value));
}
