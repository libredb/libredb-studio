/**
 * MTConnect's own declared facts: its case of tests/unit/lib/sql/fence-tags.test.ts ("fenceTagEngine"), moved here with
 * its title, describe path, inputs and assertions kept. The rule over every fence tag stays in that file, on the other
 * tags. MTConnect's switch ports or retires tests/unit/db/mtconnect/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("mtconnectread names mtconnect, the agent's name for the MTConnect read request language", () => {
    expect(fenceTagEngine("mtconnectread", BUNDLED_FENCE_TAGS)).toBe("mtconnect");
    expect(isQueryFenceTag("mtconnectread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("mtconnect", BUNDLED_FENCE_TAGS)).toBe("mtconnect");
  });
});
