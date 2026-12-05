import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SQL_COMMIT_KEYWORD } from "@/lib/db/execution-ui/shared";

/**
 * The commit keyword the engine modules share, held to the answer the Task 8.1 golden pins for libredb: the postgres
 * golden that pinned it left with PostgreSQL's move into its provider package (#3177).
 */
describe("execution UI shared building block", () => {
  test("SQL_COMMIT_KEYWORD is COMMIT", () => {
    expect(SQL_COMMIT_KEYWORD).toBe("COMMIT");
  });

  test("the libredb golden names it in the rolled-back notice", () => {
    const golden = readFileSync(join(import.meta.dir, "golden", "libredb.txt"), "utf8");
    expect(golden).toContain(`Add ${SQL_COMMIT_KEYWORD} to keep them.`);
  });
});
