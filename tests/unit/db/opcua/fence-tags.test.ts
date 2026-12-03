/**
 * OPC UA's fence tag: the title "fenceTagEngine > opcuaread names opcua, the agent's name for the OPC UA read request
 * language" moved out of the shared test tests/unit/lib/sql/fence-tags.test.ts, its describe path, title and assertions
 * kept. The rules over every tag stay in that file, read from the bundled fence tags ("a canonical type-id names its own
 * engine" and each other statement language's tag). OPC UA's switch removes tests/unit/db/opcua/ whole and names each
 * title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("opcuaread names opcua, the agent's name for the OPC UA read request language", () => {
    expect(fenceTagEngine("opcuaread", BUNDLED_FENCE_TAGS)).toBe("opcua");
    expect(isQueryFenceTag("opcuaread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("opcua", BUNDLED_FENCE_TAGS)).toBe("opcua");
  });
});
