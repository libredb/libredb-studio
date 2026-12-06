import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  EDIT_CENSUS_TYPES,
  EXPECTED_EDITABLE_KINDS,
  EXPECTED_EDIT_ABSTAINERS,
} from "../../helpers/object-edit-expectation";

describe("the Phase 3 census expectation", () => {
  test("the two populations partition the fleet exactly once", () => {
    const declaring = new Set(EXPECTED_EDITABLE_KINDS.map(([type]) => String(type)));
    const abstaining = new Set(EXPECTED_EDIT_ABSTAINERS.map(String));
    // No type-id may be in both, and every type-id must be in one. A fleet that grew an engine
    // with neither row fails HERE, before the census ever runs.
    expect([...declaring].filter((type) => abstaining.has(type))).toEqual([]);
    expect([...declaring, ...abstaining].sort()).toEqual([...EDIT_CENSUS_TYPES].map(String).sort());
  });

  // "both populations are held: some engines declare editable kinds, and the rest abstain (#1089)" read the legacy census:
  // no legacy engine is left to abstain since LibreDB, the last, moved into its provider package (#3182), and a package's
  // edit is held by tests/unit/lib/api/object-route-edit.test.ts (backlog PP398).

  test("no pair is written twice", () => {
    const keys = EXPECTED_EDITABLE_KINDS.map(([type, kind]) => `${type}/${kind}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
