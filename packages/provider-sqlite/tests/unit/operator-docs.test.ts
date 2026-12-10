/**
 * What the package's doc (docs/sqlite.md) states for an operator: the child process's environment, whose every name is
 * one the manifest's `runtime.env` declares, in its order, and the measurements table, whose every number is the
 * package's own, read from its source, so a row that disagrees with the manifest or the code fails.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SQLITE_OPEN_BUSY_TIMEOUT_MS } from "../../src/handle";

const DOC = readFileSync(path.join(import.meta.dir, "..", "..", "docs", "sqlite.md"), "utf8");

/** The text of the doc's section under `heading` (a `## ` heading), up to the next `## ` heading. */
function section(heading: string): string {
  const start = DOC.indexOf(`\n## ${heading}\n`);
  if (start < 0) throw new Error(`the doc has no ${heading} section`);
  const rest = DOC.slice(start + 1);
  const end = rest.indexOf("\n## ");
  return end < 0 ? rest : rest.slice(0, end);
}

/** The first two backticked cells of each table row in `text`. */
function rows(text: string): [string, string][] {
  return text
    .split("\n")
    .map((line) => /^\| `([A-Za-z_]+)` \| (?:`([^`]+)`)?/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => [match[1] as string, match[2] ?? ""]);
}

describe("the doc", () => {
  test("the child's environment table names the manifest's declared environment, in its order", () => {
    expect(rows(section("Where a statement runs")).map(([name]) => name)).toEqual(
      manifest.runtime.env.map(({ name }) => name),
    );
  });

  test("the measurements table states the package's constants", () => {
    expect(Object.fromEntries(rows(section("Measurements")))).toEqual({
      SQLITE_OPEN_BUSY_TIMEOUT_MS: String(SQLITE_OPEN_BUSY_TIMEOUT_MS),
    });
  });
});
