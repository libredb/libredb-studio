/**
 * #647: `SQLBaseProvider` has no placeholder logic. The real home is `positionalPlaceholder()` in
 * `src/lib/sql/values.ts`. The guard that held docs/DATABASE_PROVIDERS.md to that left with the document, which is
 * parked outside the repository until M18b (owner, 2026-12-04); the source rule stays: if the helper later moves into
 * `sql-base.ts`, the assertion goes red and is rewritten on purpose.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");

const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

describe("the placeholder helper's home (#647)", () => {
  test("positionalPlaceholder is declared in values.ts; sql-base declares no placeholder member", () => {
    expect(read("src/lib/sql/values.ts")).toMatch(/^export function positionalPlaceholder\(/m);
    expect(read("src/lib/db/providers/sql/sql-base.ts")).not.toMatch(/placeholder/i);
  });
});
