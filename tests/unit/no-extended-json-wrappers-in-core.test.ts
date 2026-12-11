/**
 * Studio's source writes no MongoDB Extended JSON wrapper: `$oid`, `$date`, `$uuid`, `$numberLong` and
 * `$numberDecimal` are how one engine's requests spell an ObjectId, a date, a UUID, a 64-bit integer and a Decimal128,
 * so only that engine's provider package writes or reads them (its Generate Test Data request among them, #3429).
 * A wrapper key in a tracked file under src/ is core holding an engine's request format, which this guard refuses by
 * file and line.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");

/** A wrapper key as a word of its own: `${date}` in a template literal is not one, since a brace stands between. */
const WRAPPER_KEY = /\$(?:oid|date|uuid|numberLong|numberDecimal)\b/;

/** Every tracked file under src/, as git lists it. */
function trackedSourceFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "--", "src"], { cwd: ROOT });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\n").filter(Boolean);
}

describe("Extended JSON wrappers in Studio's source", () => {
  test("no tracked file under src/ writes an Extended JSON wrapper key", () => {
    const files = trackedSourceFiles();
    expect(files.length).toBeGreaterThan(0);
    const found = files.flatMap((file) =>
      readFileSync(path.join(ROOT, file), "utf8")
        .split("\n")
        .flatMap((line, index) => (WRAPPER_KEY.test(line) ? [`${file}:${index + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });

  test("the pattern finds each wrapper key and passes a template literal's placeholder", () => {
    for (const key of ["$oid", "$date", "$uuid", "$numberLong", "$numberDecimal"]) {
      expect(WRAPPER_KEY.test(`{ "${key}": "x" }`)).toBe(true);
    }
    expect(WRAPPER_KEY.test("`${date}`")).toBe(false);
    expect(WRAPPER_KEY.test("$dates")).toBe(false);
  });
});
