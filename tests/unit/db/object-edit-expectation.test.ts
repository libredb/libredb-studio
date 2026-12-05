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

  test("both populations are held: some engines declare editable kinds, and the rest abstain (#1089)", () => {
    // The abstainers are written down in each engine's census module (`editableKinds`), which is where a new engine
    // states its own; the census holds the catalog's engines.
    // No legacy engine declares an editable kind since PostgreSQL, the last that did, moved into its provider package
    // (#3177), which offers object edit through its manifest: a package's edit is held by tests/unit/lib/api/object-route-edit.test.ts.
    const declaring = new Set(EXPECTED_EDITABLE_KINDS.map(([type]) => type));
    expect(declaring.size).toBe(0);
    expect(EXPECTED_EDIT_ABSTAINERS.length).toBeGreaterThan(0);
    expect(EXPECTED_EDITABLE_KINDS.length).toBeGreaterThanOrEqual(declaring.size);
    expect([...EDIT_CENSUS_TYPES].sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
  });

  test("no pair is written twice", () => {
    const keys = EXPECTED_EDITABLE_KINDS.map(([type, kind]) => `${type}/${kind}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
