/**
 * The per-engine census modules (tests/helpers/engine-census/) and their loader.
 *
 * Each legacy engine keeps its census expectations in one module, so a switch deletes that module and edits no census
 * test. This file holds the module set equal to the legacy engines and every module to every census key, and holds the
 * loader's refusals by name.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseType } from "@/lib/types";
import { censusConnection } from "../helpers/census-connection";
import { censusOf, ENGINE_CENSUS_KEYS, loadEngineCensus } from "../helpers/engine-census";
import { legacyEngineIds, packageEngineIds } from "../helpers/shipped-engines";

const DIRECTORY = path.resolve(import.meta.dir, "..", "helpers", "engine-census");
const TESTS = path.resolve(import.meta.dir, "..");

/**
 * A read of the census connection record by a literal engine id: as `.<id>` or `["<id>"]`, or by an object pattern
 * assigned from the record, typed or not, whose keys are literal ids too. An import that renames the record is refused
 * as well, since every read through the new name would escape the first two forms.
 */
const LITERAL_READ = new RegExp(
  `${"CENSUS_CONNECTION"}(?:\\.[A-Za-z_$]|\\[["'\`])|\\}\\s*(?::[^=;]*)?=\\s*${"CENSUS_CONNECTION"}\\b(?!\\s*[[.])|\\b${"CENSUS_CONNECTION"}\\s+as\\s`,
);

/** The engine ids the directory holds a module for: every `.ts` file but the loader. */
const moduleIds = (directory: string): string[] =>
  readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && name !== "index.ts")
    .map((name) => name.slice(0, -".ts".length));

describe("the engine census modules", () => {
  test("every legacy engine has exactly one census module, no package engine has one, and every module states every census key", () => {
    const ids = moduleIds(DIRECTORY);
    expect([...ids].sort()).toEqual([...legacyEngineIds()].sort());
    expect(ids.filter((id) => packageEngineIds().includes(id))).toEqual([]);
    expect(ENGINE_CENSUS_KEYS.length).toBeGreaterThan(0);
    for (const id of legacyEngineIds()) {
      expect([id, Object.keys(censusOf(id)).sort()]).toEqual([id, [...ENGINE_CENSUS_KEYS].sort()]);
    }
  });
});

describe("the loader refuses by name", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  test("the loader refuses an id with no module and a module whose id is not a legacy engine, by name", async () => {
    expect(() => censusOf("planted")).toThrow(/planted has no census module/);

    // A copy of the directory plus one module named for no legacy engine. The loader checks every file's id before it
    // imports any module, so nothing in the copy is imported. The module is written here: no legacy engine's module is
    // left to copy since LibreDB, the last legacy engine, moved into its provider package (#3182).
    const root = mkdtempSync(path.join(tmpdir(), "engine-census-"));
    roots.push(root);
    const copy = path.join(root, "engine-census");
    cpSync(DIRECTORY, copy, { recursive: true });
    writeFileSync(path.join(copy, "planted.ts"), "export {};\n");
    await expect(loadEngineCensus(copy, legacyEngineIds())).rejects.toThrow(
      /planted\.ts .*planted.*not a legacy engine/,
    );
  });
});

describe("a census connection is read through the accessor", () => {
  test("censusConnection refuses an id with no census module by name, and no test reads the record by a literal engine id", () => {
    expect(() => censusConnection("planted" as DatabaseType)).toThrow(/planted has no census module/);
    // A literal read left behind when its engine moves out would answer undefined, not a refusal by name.
    const literal = readdirSync(TESTS, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => LITERAL_READ.test(readFileSync(path.join(TESTS, file), "utf8")));
    expect(literal).toEqual([]);
  });

  test("the literal-read guard matches a dotted, a bracketed, a destructuring, a typed destructuring and an aliased read, and not a computed one", () => {
    const record = "CENSUS_CONNECTION";
    for (const read of [
      `${record}.sqlite`,
      `${record}["sqlite"]`,
      `const { sqlite } = ${record};`,
      `const { sqlite: connection, mysql } =\n  ${record};`,
      `const { sqlite }: Readonly<Record<string, DatabaseConnection>> = ${record};`,
      `import { ${record} as connections } from "../helpers/census-connection";\nconnections.sqlite;`,
      `import {\n  censusConnection,\n  ${record} as C,\n} from "../helpers/census-connection";`,
    ]) {
      expect([read, LITERAL_READ.test(read)]).toEqual([read, true]);
    }
    expect(LITERAL_READ.test(`${record}[type]`)).toBe(false);
    expect(LITERAL_READ.test(`function read({ type }: Census) {\n  const connection = ${record}[type];\n}`)).toBe(
      false,
    );
  });
});
