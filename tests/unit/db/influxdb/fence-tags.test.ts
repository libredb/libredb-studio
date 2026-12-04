/**
 * InfluxDB's fence tags: describe "fenceTagEngine" > "influxql names influxdb, the only type-id that runs InfluxQL;
 * flux names nothing and is no query tag", moved out of the shared test tests/unit/lib/sql/fence-tags.test.ts with its
 * title, describe path, inputs, assertions and comments kept. The rules over every engine's fence tags stay in that
 * file: each legacy engine's id names itself, and a language tag one type-id runs names that engine on the Cypher
 * title. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("influxql names influxdb, the only type-id that runs InfluxQL; flux names nothing and is no query tag", () => {
    // The rule of a language tag one type-id runs: InfluxQL is a language, and `influxdb3` runs SQL, so a
    // ```influxql block on any other connection was written for another engine.
    expect(fenceTagEngine("influxql", BUNDLED_FENCE_TAGS)).toBe("influxdb");
    expect(isQueryFenceTag("influxql", BUNDLED_FENCE_TAGS)).toBe(true);
    // No type-id runs Flux (I3): an alias would make a Flux block look runnable on `influxdb`.
    expect(fenceTagEngine("flux", BUNDLED_FENCE_TAGS)).toBeNull();
    expect(isQueryFenceTag("flux", BUNDLED_FENCE_TAGS)).toBe(false);
    // `influxdb3` has no alias: its blocks are DataFusion SQL, and `sql` names no engine.
    expect(fenceTagEngine("influxdb3", BUNDLED_FENCE_TAGS)).toBe("influxdb3");
    expect(isQueryFenceTag("influxdb3", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("sql", BUNDLED_FENCE_TAGS)).toBeNull();
  });
});
