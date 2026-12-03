/**
 * Redis's object source position and bound: Redis's two rows of the citation table in the shared test
 * tests/unit/lib/api/object-route-edit.test.ts ("the source sites object-route.ts cites in its docblocks"), moved here
 * with the facts they pinned, read from Redis's provider file as there. src/lib/api/object-route.ts's docblock no
 * longer cites Redis's sites: it names the producers of `edit` in core and says an engine whose provider produces
 * `edit` holds the same gates and bound in its own tests, and that the engine taking the offer-on-a-truncated-part
 * position pins it beside its reader. These are those tests for Redis. Redis's switch removes tests/unit/db/redis/
 * whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC_REDIS = join(import.meta.dir, "../../../../src/lib/db/providers/keyvalue/redis.ts");

/** Whether `text` holds `method` of `owner`, as a member declaration of the class. */
function holdsMethod(text: string, owner: string, method: string): boolean {
  return (
    text.includes(`class ${owner} `) &&
    new RegExp(`^\\s+(?:(?:public|private|protected)\\s+)?(?:async\\s+)?${method}\\(`, "m").test(text)
  );
}

describe("Redis's object source sites", () => {
  test("RedisProvider.readObjectSource offers the edit on a truncated part as a decided position, gated on the declaration", () => {
    const text = readFileSync(SRC_REDIS, "utf8");
    expect(holdsMethod(text, "RedisProvider", "readObjectSource")).toBe(true);
    expect(text).toContain("spec.acceptsSourceEdits === true");
    expect(text).toContain("IT IS OFFERED ON A TRUNCATED PART TOO");
  });

  test("RedisProvider.buildObjectEdit refuses a read definition longer than EDIT_CHARACTER_LIMIT", () => {
    const text = readFileSync(SRC_REDIS, "utf8");
    expect(holdsMethod(text, "RedisProvider", "buildObjectEdit")).toBe(true);
    expect(text).toContain("if (definition.length > EDIT_CHARACTER_LIMIT) {");
  });
});
