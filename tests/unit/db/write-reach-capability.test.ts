import { describe, expect, test } from "bun:test";
import { shippedEngines } from "../../helpers/shipped-engines";

/**
 * The write reach Studio grants the served engines, Studio's review of `policy.writeReach` in each engine's register
 * row. The census that built every shipped provider through the factory's `createDatabaseProvider` and held the review
 * row, the provider's `writeReach` and its real write surface equal went with the legacy factory in M18a (#3204), and
 * the legacy rows it read went with the legacy register.
 */
describe("control 3.8: the served engines' write reach", () => {
  test("every write reach is granted to some shipped engine", () => {
    const reaches = shippedEngines().map(({ grants }) => grants.writeReach);
    for (const reach of ["open", "guarded", "none"]) {
      expect([reach, reaches.filter((each) => each === reach).length > 0]).toEqual([reach, true]);
    }
  });
});
