/**
 * Redis's fence tag: Redis's case moved out of the shared test tests/unit/lib/sql/fence-tags.test.ts, under its describe
 * path "fenceTagEngine", with its title, inputs and assertions kept. The rule over every engine's fence tags stays in
 * that file on each legacy engine's id and LibreDB's alias. Redis's switch removes tests/unit/db/redis/ whole and names
 * each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("rediscli names redis, the agent's name for the only command language redis runs", () => {
    expect(fenceTagEngine("rediscli", BUNDLED_FENCE_TAGS)).toBe("redis");
    expect(isQueryFenceTag("rediscli", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("redis", BUNDLED_FENCE_TAGS)).toBe("redis");
  });
});
