/**
 * The skip helper the package's live-environment test uses for a fixture that stands a POSIX stub on PATH: copied from
 * Studio's tests/helpers/posix-tools.ts (`MISSING_POSIX_FILE_MODES`, `testIf`), whose other helpers this package reads
 * none of, so that a test of this package reaches no file of Studio's by path.
 */
import { test } from "bun:test";

/**
 * Null on Linux and macOS, a reason on Windows. NTFS carries no POSIX mode bits (chmod there only toggles the
 * read-only flag, and stat reads back 0o666 or 0o444), and CreateProcess cannot exec an extension-less `#!` script, so
 * a fixture that stands a `chmod 0755` stub on PATH has nothing to stand. Platform rather than a probe on purpose: a
 * probe that answers "no" on Linux would turn a real regression into a skip.
 */
export const MISSING_POSIX_FILE_MODES: string | null =
  process.platform === "win32"
    ? "POSIX file modes: NTFS has no exec bit and Windows cannot exec an extension-less #! stub"
    : null;

/**
 * `test` when `missing` is null, else a skipped test whose title carries the reason.
 *
 * The body may be async: bun awaits what it returns, so an assertion after an `await` still fails the test.
 */
export function testIf(missing: string | null, title: string, body: () => void | Promise<unknown>): void {
  if (missing === null) {
    test(title, body);
    return;
  }
  console.warn(`posix: skipping "${title}" - ${missing}`);
  test.skip(`${title} [skipped: ${missing}]`, body);
}
