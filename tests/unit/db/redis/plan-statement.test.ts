/**
 * A Redis reading is not judged by a SQL reader: Redis's case moved out of the shared test
 * tests/unit/lib/agent/plan-statement.test.ts, under its describe path "an engine whose statements are not SQL is not
 * judged by a SQL reader (#414)", with its title, inputs and assertions kept (the PostgreSQL inventory copied). The rule
 * over every engine whose statements are not SQL stays in that file on MongoDB's aggregation. Redis's switch removes
 * tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { validatePlanStatement } from "@/lib/agent/plan-statement";
import type { AgentInventory } from "@/lib/agent/types";

/** The shared file's PostgreSQL capture: the inventory the run HAS, which the identifier check still declines. */
const INVENTORY: AgentInventory = {
  objects: [
    { name: "public.film", kind: "table", columns: [], indexes: [] },
    { name: "public.actor", kind: "table", columns: [], indexes: [] },
    { name: "public.film_ratings", kind: "view", columns: [], indexes: [] },
  ],
  kinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
};

describe("an engine whose statements are not SQL is not judged by a SQL reader (#414)", () => {
  test("a Redis reading is treated the same way, whatever its leading word happens to be", () => {
    for (const command of ["INFO memory", 'SCAN 0 MATCH "user:*" COUNT 100']) {
      const validation = validatePlanStatement(command, INVENTORY, "json");
      expect(validation.guardApplicable, command).toBe(false);
      expect(validation.identifiers, command).toEqual({ kind: "not-applicable" });
    }
  });
});
