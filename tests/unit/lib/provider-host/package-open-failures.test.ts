/**
 * The library's record of the failed opens it answers as a provider package's own
 * (src/lib/provider-host/package-open-failures.ts): its writer is called from the library's answer of a failed open
 * alone, the providers entry publishes its reader and never its writer, and the reader answers false for every value
 * the writer did not record. What the library records is held on the real host in
 * tests/unit/lib/provider-host/session-backed-provider.test.ts. The source scan reads the files git lists, by their
 * text, so no file mode, link or line ending is relied on and every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as providersEntry from "@/exports/providers";
import { isProviderPackageOpenFailure } from "@/lib/provider-host/package-open-failures";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");

/** The code a package, a script, the CLI or the extension can reach the writer from. */
const SCANNED_ROOTS = ["src", "packages", "scripts", "bin", "vscode-extension/src"];

/** The source files the scan reads. */
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/;

/** Every source file git lists under the scanned roots, tracked or untracked but not ignored. */
function sourceFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", ...SCANNED_ROOTS], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  return listed
    .split("\n")
    .filter((file) => SOURCE_FILE.test(file) && existsSync(path.join(REPOSITORY_ROOT, file)))
    .sort();
}

describe("the library's record of the failed opens it answers as a provider package's own", () => {
  test("the package open failure record's writer is called from the library's open answer alone, and the providers entry exports only its reader", () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(0);
    const naming = files.filter((file) =>
      readFileSync(path.join(REPOSITORY_ROOT, file), "utf8").includes("recordPackageOpenFailure"),
    );
    expect(naming).toEqual([
      "src/lib/provider-host/package-open-failures.ts",
      "src/lib/provider-host/session-backed-provider.ts",
    ]);
    expect(Object.keys(providersEntry)).toContain("isProviderPackageOpenFailure");
    expect(Object.keys(providersEntry)).not.toContain("recordPackageOpenFailure");

    for (const value of [undefined, null, "a refused open", 7, new Error("a refused open"), {}]) {
      expect({ value, recorded: isProviderPackageOpenFailure(value) }).toEqual({ value, recorded: false });
    }
  });
});
