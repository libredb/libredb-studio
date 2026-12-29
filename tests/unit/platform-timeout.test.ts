/**
 * Unit tests for tests/helpers/platform-timeout.ts - the Windows-only raise a heavy test
 * applies to the bound it sets for itself.
 *
 * The whole point of the helper is the Windows branch, and the machine running this is not
 * Windows, so the platform is injected. The Linux and macOS cases are the paired control:
 * without them every case here would pass just as well for a helper that raised the bound
 * everywhere, which is the thing not wanted.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { platformTimeoutMs, WINDOWS_SLOW_FACTOR } from "../helpers/platform-timeout";
import { trackedFiles } from "../helpers/repo-text-scope";
import { DEFAULT_FILE_TIMEOUT_MS, WINDOWS_PER_TEST_TIMEOUT_MS } from "../runner/options";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");

/** The helper, this file and the check that reads bounds from the tree: none passes it a bound of a test's own. */
const NOT_A_TEST_BOUND = new Set([
  "tests/helpers/platform-timeout.ts",
  "tests/unit/platform-timeout.test.ts",
  "tests/unit/bounded-node-child-bounds.test.ts",
]);

/** A call of the helper, capturing its first argument as written. */
const CALL = /\bplatformTimeoutMs\(\s*([^,)]*?)\s*[,)]/g;

/** A bound written as a number literal, the one form this file can read: digits, with `_` separators allowed. */
const NUMBER_LITERAL = /^\d[\d_]*$/;

/** A bound a test passes the helper: the file that passes it and the argument as written there. */
interface BoundInUse {
  path: string;
  argument: string;
}

/**
 * Every bound that passes through the helper today, read from the tracked TypeScript under tests/ rather than listed
 * here, so a test that sets a new one is held to the two lines below as soon as it lands.
 */
const BOUNDS_IN_USE: readonly BoundInUse[] = trackedFiles(REPOSITORY_ROOT)
  .filter((file) => file.startsWith("tests/") && /\.(ts|tsx|mts|cts)$/.test(file) && !NOT_A_TEST_BOUND.has(file))
  .flatMap((file) =>
    [...readFileSync(path.join(REPOSITORY_ROOT, file), "utf8").matchAll(CALL)].map((match) => ({
      path: file,
      argument: match[1],
    })),
  );

/** `path: argument` for each bound in use whose Windows value breaks `holds`, so a failure names what to change. */
function boundsWhoseWindowsValueBreaks(holds: (windowsMs: number) => boolean): string[] {
  return BOUNDS_IN_USE.filter(
    (bound) => !holds(platformTimeoutMs(Number(bound.argument.replaceAll("_", "")), "win32")),
  ).map((bound) => `${bound.path}: ${bound.argument}`);
}

describe("the Windows raise a self-bounded test applies", () => {
  test("Windows multiplies the bound, because its temp I/O costs an order of magnitude more", () => {
    expect(platformTimeoutMs(120_000, "win32")).toBe(120_000 * WINDOWS_SLOW_FACTOR);
  });

  test("Linux and macOS keep the bound they were given, so a real slowdown stays visible there", () => {
    expect(platformTimeoutMs(120_000, "linux")).toBe(120_000);
    expect(platformTimeoutMs(120_000, "darwin")).toBe(120_000);
  });

  test("the bounds in use are read from the tests that set them, each a number literal", () => {
    // Without a bound read the two checks below pass over nothing.
    expect(BOUNDS_IN_USE.length).toBeGreaterThan(0);
    expect(
      BOUNDS_IN_USE.filter((bound) => !NUMBER_LITERAL.test(bound.argument)).map(
        (bound) => `${bound.path}: ${bound.argument}`,
      ),
      "pass the helper a number literal, so the bound is checked here",
    ).toEqual([]);
  });

  test("the raised bound stays under the runner's per-file budget", () => {
    // At or above the budget the file's own kill fires first and the failure is reported
    // as a hang instead of as the test that ran long, which is what the per-test bound
    // exists to avoid.
    expect(boundsWhoseWindowsValueBreaks((windowsMs) => windowsMs < DEFAULT_FILE_TIMEOUT_MS)).toEqual([]);
  });

  test("the raised bound is above the per-test default the runner already gives Windows children", () => {
    // At or below that default the helper would leave the timeout where it was or lower it:
    // a test only sets its own bound because it needs more than the default.
    expect(boundsWhoseWindowsValueBreaks((windowsMs) => windowsMs > WINDOWS_PER_TEST_TIMEOUT_MS)).toEqual([]);
  });
});
