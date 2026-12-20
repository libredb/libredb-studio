import { describe, expect, test } from "bun:test";
import { namedList } from "@/lib/agent/engine-support";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

// "the agent execution review rows" held the legacy providers to their register rows in both directions: a reviewed
// engine has the protected read path (`queryReadOnly`), and a provider that gains one fails until a review row is
// written. No legacy provider or legacy row is left since LibreDB, the last, moved into its provider package (#3182): a
// package engine's grant of agent execution and its read-only statement session are its register row's and its
// manifest's, held by tests/isolated/factory-package-read-only-session.test.ts and the register admission tests, and
// the review rows' census goes with the legacy machinery in M18a (backlog PP398).

/**
 * The engine list is now THREE names long, and "A and B and C" is what a two-name join
 * produces when a third engine arrives. Both surfaces that print it - the login hero
 * (`src/components/login/hero-proof.tsx`) and the agent posture popover
 * (`src/lib/agent/posture.ts`) - carried their own copy of that join, so the next engine
 * would have reopened it in two places. One helper, tested here, is what closes it.
 */
describe("control 3.42: namedList", () => {
  test("one name is itself and two are joined with 'and'", () => {
    expect(namedList([])).toBe("");
    expect(namedList(["PostgreSQL"])).toBe("PostgreSQL");
    expect(namedList(["PostgreSQL", "SQLite"])).toBe("PostgreSQL and SQLite");
  });

  test("three or more read as a list, not as a chain of 'and'", () => {
    expect(namedList(["PostgreSQL", "SQLite", "DuckDB"])).toBe("PostgreSQL, SQLite and DuckDB");
    expect(namedList(["a", "b", "c", "d"])).toBe("a, b, c and d");
  });

  test("the engines agent mode executes on read as one list", () => {
    // Derived from the published catalog's engines Studio grants agent execution rather than typed out, so this stays
    // true of the next engine and fails only if the JOIN regresses.
    const names = [...publishedServerCatalog().engines.values()]
      .filter(({ grants }) => grants.agentExecution)
      .map(({ displayName }) => displayName);
    const sentence = namedList(names);

    expect(names.length).toBeGreaterThan(2);
    for (const name of names) expect(sentence).toContain(name);
    expect(sentence.match(/ and /g)?.length ?? 0).toBe(1);
  });
});
