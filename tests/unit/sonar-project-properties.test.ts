/**
 * SonarCloud reads `src/` as source and `tests/` and `e2e/` as tests, and the scanner waits long enough for the
 * report to upload.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const text = readFileSync(path.resolve(import.meta.dir, "../../sonar-project.properties"), "utf8");

/** The comma-separated values of one property, which the file states once. */
function values(key: string): string[] {
  const lines = text.split("\n").filter((line) => line.startsWith(`${key}=`));
  expect(lines).toHaveLength(1);
  return lines[0]
    .slice(key.length + 1)
    .split(",")
    .map((value) => value.trim());
}

describe("sonar-project.properties and the analysed directories", () => {
  test("sonar.sources names src, and sonar.tests names tests and e2e", () => {
    expect(values("sonar.sources")).toEqual(["src"]);
    expect(values("sonar.tests")).toEqual(["tests", "e2e"]);
  });
});

describe("sonar-project.properties and the report upload", () => {
  test("the scanner waits long enough for the analysis report to upload", () => {
    // The report reached 49 MB zipped, and its upload to api/ce/submit failed at the scanner's
    // 60 second default, so both waits that bound one web service call are raised.
    for (const key of ["sonar.scanner.socketTimeout", "sonar.scanner.responseTimeout"]) {
      expect(Number(values(key)[0])).toBeGreaterThanOrEqual(600);
    }
  });
});
