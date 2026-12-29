/**
 * The Node heap the standalone payload build and its smoke test run under: Node's default, as
 * `tests/unit/ci-node-heap.test.ts` states for every build, with the measurement.
 *
 * The release payload build once raised it: under TypeScript 6 `next build` type-checked the whole tree inside Node.js,
 * and the 0.18.0 tag stopped on macos-14 and macos-15-intel with "JavaScript heap out of memory" at about 2 GB.
 * The pull request checks build on Linux only, so this file holds the release script to the same rule.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const script = readFileSync(join(import.meta.dir, "..", "..", "scripts/build-standalone-payload.sh"), "utf8");

test("the standalone payload build and its smoke test set no Node heap", () => {
  expect(script).toMatch(/\bbun run build\n/);
  expect(script).toContain('if [ "$RUN_SMOKE" = "true" ]');
  expect(script).not.toContain("max-old-space-size");
});
