import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { publishedExternalEngines } from "../helpers/published-engines";

/**
 * The search words of the three desktop entries, held to the published external engines
 * (tests/helpers/published-engines.ts), as the chart's keywords are (chart-description.test.ts): an application menu
 * finds Studio by them, so an engine absent here is one nobody finds that way.
 */
const ROOT = path.resolve(import.meta.dir, "../..");
const ENTRIES = [
  "desktop/src-tauri/desktop-entry.hbs",
  "packaging/flatpak/org.libredb.Studio.desktop",
  "packaging/flatpark/org.libredb.Studio.desktop",
];

/** The keyword a person types, where it is not the type id itself. */
const KEYWORD_ALIAS: Readonly<Record<string, string>> = { mssql: "sqlserver", postgres: "postgresql" };

function keywords(file: string): string[] {
  const line = /^Keywords=(.+);$/m.exec(readFileSync(path.join(ROOT, file), "utf8"))?.[1];
  if (line === undefined) throw new Error(`${file} states no Keywords ending in a semicolon`);
  return line.split(";");
}

describe("the desktop entries' keywords follow the external engines", () => {
  test.each(ENTRIES)("%s has a keyword for every external engine, each once", (file) => {
    const words = keywords(file).map((word) => word.toLowerCase());
    expect(new Set(words).size).toBe(words.length);
    const missing = publishedExternalEngines()
      .map(({ type }) => KEYWORD_ALIAS[type] ?? type)
      .filter((word) => !words.includes(word));
    expect(missing).toEqual([]);
  });

  test("the three entries state the same keywords", () => {
    const [first, ...others] = ENTRIES.map(keywords);
    for (const other of others) expect(other).toEqual(first as string[]);
  });
});
