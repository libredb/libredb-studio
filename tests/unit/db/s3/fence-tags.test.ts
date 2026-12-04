/**
 * S3's fence tags: describe "fenceTagEngine" > "s3api names s3, the agent's name for the only metadata read command
 * language S3 runs" and "s3 has no alias: aws, sh, bash and shell name no engine", moved out of the shared test
 * tests/unit/lib/sql/fence-tags.test.ts with their titles, describe path, inputs, assertions and comment kept. The rules
 * over every engine stay in that file: a canonical type-id names its own engine, and the shell tags name no engine on
 * the title "the shell tags name no engine: `sql` and an untagged fence get the same answer (#1089)". S3's switch ports
 * or removes tests/unit/db/s3/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("fenceTagEngine", () => {
  test("s3api names s3, the agent's name for the only metadata read command language S3 runs", () => {
    expect(fenceTagEngine("s3api", BUNDLED_FENCE_TAGS)).toBe("s3");
    expect(isQueryFenceTag("s3api", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("s3", BUNDLED_FENCE_TAGS)).toBe("s3");
  });

  test("s3 has no alias: aws, sh, bash and shell name no engine", () => {
    // `aws` names every AWS service, and the shell tags name no engine.
    for (const tag of ["aws", "sh", "bash", "shell"]) expect(fenceTagEngine(tag, BUNDLED_FENCE_TAGS)).toBeNull();
    expect(fenceTagEngine("s3", BUNDLED_FENCE_TAGS)).toBe("s3");
  });
});
