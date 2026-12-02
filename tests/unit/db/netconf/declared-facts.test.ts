/**
 * NETCONF's own declared facts: its case of tests/unit/lib/sql/fence-tags.test.ts ("fenceTagEngine") and its describe of
 * tests/unit/schema-diff/migration-generator.test.ts ("generateMigrationSQL: the NETCONF reason counts the operations
 * rather than quoting a number"), moved here with their titles, describe paths, inputs, assertions and comments kept.
 * The rules over every fence tag and every census engine's migration reason stay in those files, on the other tags and
 * on the census walk of each legacy engine's `modifiedColumn`. NETCONF's switch ports or removes tests/unit/db/netconf/
 * whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { ALLOWED_OPERATIONS } from "@/lib/db/providers/network/netconf/requests";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { generateMigrationSQL } from "../../../helpers/bundled-migration";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";
import { makeModifiedTableDiff } from "../../../helpers/schema-diff-fixtures";

describe("fenceTagEngine", () => {
  test("netconfrpc names netconf, the agent's name for the only read request language NETCONF runs", () => {
    expect(fenceTagEngine("netconfrpc", BUNDLED_FENCE_TAGS)).toBe("netconf");
    expect(isQueryFenceTag("netconfrpc", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("netconf", BUNDLED_FENCE_TAGS)).toBe("netconf");
  });
});

describe("generateMigrationSQL: the NETCONF reason counts the operations rather than quoting a number", () => {
  /*
   * THE NUMBER IS A FACT HERE TOO, and the census walk of tests/unit/schema-diff/migration-generator.test.ts pins it as
   * a phrase.
   *
   * NETCONF's census module holds this reason as written text (`modifiedColumn`), so it answers "is this sentence
   * present" and never "is this sentence true". The sentence said "five read operations" until
   * 1723 measured the module; the gate was green throughout, because the text matched itself.
   *
   * `tests/unit/db/netconf/provider.test.ts` now derives the count from `ALLOWED_OPERATIONS`, but
   * it covers the provider's own three strings and not this one. Without the assertion below, a
   * read added to that set turns the provider's tests red and leaves THIS sentence quietly wrong.
   */
  test("the count in the emitted comment is the number of reads ALLOWED_OPERATIONS holds", () => {
    const reads = ALLOWED_OPERATIONS.filter((operation) => operation !== "close-session");
    expect(reads.length).toBe(4);
    const counted = ["zero", "one", "two", "three", "four", "five", "six"][reads.length];

    const sql = generateMigrationSQL(makeModifiedTableDiff(), "netconf");
    expect(sql).toContain(`builds ${counted} read operations and a close, and nothing else`);
    // The close is counted and is NOT called a read, which is the half of the old sentence that
    // made "and nothing else" untrue of the operation it had miscounted.
    expect(sql).not.toMatch(/five read operations/);
    expect(sql).not.toContain(`${counted} read operations and nothing else`);
  });
});
