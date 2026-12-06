/**
 * Golden snapshots of what every engine's SQL grammar produces today, through the public
 * functions that read it. `UPDATE_GOLDEN=1 bun tests/run-tests.ts tests/unit/db/sql-grammar/golden.test.ts`
 * rewrites the files; a run without it compares against them.
 *
 * LibreDB's case, every statement redacted to `?`, left with its engine for its provider package: a granted `none`
 * redaction is held over a crafted grant by tests/unit/db/sql-grammar/statement-redaction.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GOLDEN_KEYS, renderGolden } from "./fixtures";

const GOLDEN_DIR = join(import.meta.dir, "golden");
const UPDATE = process.env.UPDATE_GOLDEN === "1";

describe("sql grammar golden output", () => {
  for (const key of GOLDEN_KEYS) {
    test(key, () => {
      const file = join(GOLDEN_DIR, `${key}.txt`);
      const actual = renderGolden(key);
      if (UPDATE) {
        mkdirSync(GOLDEN_DIR, { recursive: true });
        writeFileSync(file, actual);
        throw new Error("golden files written, commit them");
      }
      expect(existsSync(file)).toBe(true);
      expect(actual).toBe(readFileSync(file, "utf8"));
    });
  }
});
