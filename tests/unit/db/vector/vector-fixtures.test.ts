/**
 * The vector family's fixtures as a whole (tests/fixtures/vector/, captured by tests/live/vector-evidence.ts;
 * vector-family spec 7.3 and 8.2): no file under the directory holds a key or a certificate, and the README renders
 * every generated block, its every command naming the compose project and its services. Each engine's captures,
 * manifest, derived files and measured claims are held by its own tests,
 * tests/unit/db/<engine>/vector-captures.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const DIR = path.join(ROOT, "tests/fixtures/vector");

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(path.join(directory, entry.name)) : [path.join(directory, entry.name)],
  );
}

describe("the vector fixtures", () => {
  test("no file holds a key or a certificate", () => {
    const files = filesUnder(DIR);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const where = path.relative(ROOT, file);
      expect({ where, key: /-----BEGIN|PRIVATE KEY/.test(readFileSync(file, "utf8")) }).toEqual({ where, key: false });
    }
  });

  test("the README renders every generated block, and every command names the compose project and its services", () => {
    const readme = readFileSync(path.join(DIR, "README.md"), "utf8");
    for (const block of ["provenance", "cross-check", "catalog"]) {
      expect(readme).toMatch(new RegExp(`<!-- generated:${block} -->\\n\\|`));
    }
    const commands = readme.split("\n").filter((line) => line.startsWith("docker compose"));
    expect(commands).toHaveLength(2);
    for (const command of commands) {
      expect(command).toMatch(/^docker compose -p libredb-studio -f database-compose\.yml up -d (--wait )?[a-z]/);
    }
  });
});
