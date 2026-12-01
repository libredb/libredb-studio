/**
 * Facts ClickHouse's declaration states, read through the readers core composes from them: its fence tag. It was a
 * member of the per-engine lists of tests/unit/lib/sql/fence-tags.test.ts ("a canonical type-id names its own engine")
 * and tests/components/rich-text.test.tsx ("offers a fence tagged with any engine the product speaks"), whose other
 * members keep those rules. ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("the fence tag clickhouse names ClickHouse", () => {
    expect(fenceTagEngine("clickhouse", BUNDLED_FENCE_TAGS)).toBe("clickhouse");
  });
});
