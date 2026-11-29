import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { namedList } from "@/lib/agent/engine-support";
import { getDBConfig } from "@/lib/db-ui-config";
import { BaseDatabaseProvider } from "@/lib/db/base-provider";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { DatabaseType } from "@/lib/types";
import { legacyRegisterEngines } from "../../../helpers/legacy-register";

/** The engines whose legacy row of the grant register grants agent execution, in catalog order. */
const AGENT_EXECUTION = legacyRegisterEngines("agentExecution");

/**
 * The engines whose legacy row of the grant register grants `agentExecution`, each engine record's
 * `grants.agentExecution` (`src/lib/db/claim-grants.ts`), are Studio's review record of the engines agent and MCP
 * statements run on, and every statement gate reads that grant at run time from each engine record: the start of a
 * run, the factory's statement profiles and the core read path refuse an engine it does not list with
 * `PROFILE_ENGINE_NOT_REVIEWED`, whatever its provider implements. A provider's `queryReadOnly` is a
 * second precondition, required and never enough.
 *
 * So this file holds the first-party providers to the record in both directions. A reviewed engine
 * always has the protected read path, so no engine on the record is refused for want of one; and a
 * first-party provider that gains one fails here until a review row is written, rather than shipping
 * a path every gate would refuse.
 *
 * It measures the providers instead of reciting the list a second time - a test that repeats
 * `["postgres", "sqlite"]` on both sides pins nothing. It closes the loop over EVERY id in the
 * `DatabaseType` union, and derives all three inputs from source:
 *
 * 1. the union itself, parsed out of `src/lib/types.ts` (the ids are erased at runtime);
 * 2. the module specifier and class name per id, parsed out of the `openLegacyEngine` switch
 *    in `src/lib/provider-host/legacy-adapter/open.ts` - the same map the factory dispatches on;
 * 3. `typeof Class.prototype.queryReadOnly`, read off the real class after importing it.
 *    Property lookup walks the prototype chain, so an implementation inherited from
 *    `SQLBaseProvider` counts exactly as the factory's `typeof provider.queryReadOnly`
 *    would count it.
 *
 * Adding `queryReadOnly` to any provider, adding a provider, or adding a `DatabaseType`
 * therefore fails this file until the engine's legacy row is updated to match.
 */

const repoRoot = join(import.meta.dir, "..", "..", "..", "..");
const typesSource = readFileSync(join(repoRoot, "src", "lib", "types.ts"), "utf8");
const openSource = readFileSync(join(repoRoot, "src", "lib", "provider-host", "legacy-adapter", "open.ts"), "utf8");

/** Every member of the `DatabaseType` union, parsed from its declaration in `src/lib/types.ts`. */
function parseDatabaseTypes(): DatabaseType[] {
  // The declaration ends at the semicolon after a quoted arm, not at the first `;` at a line end: a
  // comment inside the union may end its line with one (the neo4j arm's does), which cut the parse short.
  const declaration = /export type DatabaseType =([\s\S]*?")\s*;\n/.exec(typesSource);
  if (!declaration) throw new Error("could not locate the DatabaseType declaration in src/lib/types.ts");
  const ids = [...declaration[1].matchAll(/^\s*\|\s*"([a-z0-9]+)"/gm)].map((match) => match[1] as DatabaseType);
  if (ids.length === 0) throw new Error("parsed no ids out of the DatabaseType declaration");
  // A union arm whose id the `[a-z0-9]+` class cannot spell (a hyphen, an underscore) would be
  // dropped SILENTLY, and the factory scan below would drop it in the same way, so the
  // parity test would still pass and the new engine would go unmeasured. Counting the
  // arms independently of their spelling makes that a hard failure instead.
  const arms = [...declaration[1].matchAll(/^\s*\|/gm)].length;
  if (arms !== ids.length) {
    throw new Error(`the DatabaseType declaration has ${arms} arms but ${ids.length} parsed as ids`);
  }
  return ids;
}

/** type-id -> { class name, module specifier }, parsed from the `openLegacyEngine` switch. */
function parseFactoryDispatch(): Map<DatabaseType, { exportName: string; specifier: string }> {
  const dispatch = new Map<DatabaseType, { exportName: string; specifier: string }>();
  // `(?:(?!case ")[\s\S])*?` instead of a bare `[\s\S]*?`: a lazy any-run would let a case
  // that constructs its provider WITHOUT its own `await import(...)` borrow the specifier of
  // the NEXT case, silently measuring the wrong provider class for it. Refusing to cross a
  // `case "` boundary makes such a case fail to parse, which the union-parity test below
  // then reports as a missing id.
  const cases = openSource.matchAll(
    /case "([a-z0-9]+)": \{(?:(?!case ")[\s\S])*?const \{ (\w+) \} = await import\("(@\/[^"]+)"\)/g,
  );
  for (const [, id, exportName, specifier] of cases) {
    dispatch.set(id as DatabaseType, { exportName, specifier });
  }
  if (dispatch.size === 0) throw new Error("parsed no cases out of the openLegacyEngine switch");
  return dispatch;
}

const databaseTypes = parseDatabaseTypes();
const dispatch = parseFactoryDispatch();
/**
 * The union's members the bundled catalog serves: the published union also keeps the id of an engine a provider
 * package now serves, which the legacy adapter opens no class for.
 */
const bundledTypes = databaseTypes.filter((type) => (SHIPPED_DATABASE_TYPES as readonly string[]).includes(type));

/**
 * mongodb is measured like every other engine now: its module imports under the Bun this
 * suite runs on, and #1614 gave its provider a `queryReadOnly` of its own. The source-scan
 * branch this replaced existed because the module could not be imported under Bun 1.3.14
 * (`bson` reached `node:v8 isBuildingSnapshot`), and its conservative fallback - "no mention
 * of the method at all" - was only ever able to be too strict. The import has been verified
 * to work under the current Bun (`bun -e` against the module, 2026-10-15); if it ever fails
 * again, the failure is loud right here, and the honest fix is to re-measure, not to fold
 * back to a scan that cannot see a method it was written to assume absent.
 */
async function hasReadOnlyPath(type: DatabaseType): Promise<boolean> {
  const entry = dispatch.get(type);
  if (!entry) throw new Error(`no openLegacyEngine case for "${type}"`);
  const modulePath = join(repoRoot, "src", entry.specifier.slice("@/".length));

  const imported = (await import(modulePath)) as Record<string, unknown>;
  const exported = imported[entry.exportName];
  if (typeof exported !== "function") {
    throw new Error(`${entry.specifier} exports no class named ${entry.exportName}`);
  }
  const prototype = (exported as { prototype: { queryReadOnly?: unknown } }).prototype;
  return typeof prototype.queryReadOnly === "function";
}

describe("the agent execution review rows", () => {
  test("the factory dispatches on exactly the DatabaseType union members the bundled catalog serves", () => {
    expect<readonly string[]>([...SHIPPED_DATABASE_TYPES].sort()).toEqual([...bundledTypes].sort());
    expect([...dispatch.keys()].sort()).toEqual([...bundledTypes].sort());
  });

  test("every listed engine is a real DatabaseType", () => {
    for (const type of AGENT_EXECUTION) {
      expect(databaseTypes).toContain(type);
    }
  });

  test("the base class that mongodb inherits from exposes no read-only path", () => {
    expect(typeof (BaseDatabaseProvider.prototype as { queryReadOnly?: unknown }).queryReadOnly).not.toBe("function");
  });

  test("names exactly the engines whose provider offers queryReadOnly", async () => {
    const results = await Promise.all(bundledTypes.map(hasReadOnlyPath));
    const measured = bundledTypes.filter((_, index) => results[index]);
    expect(measured.sort()).toEqual([...AGENT_EXECUTION].sort());
  });

  test("firestore offers its metadata-only read path, so agent mode executes on it", async () => {
    expect(databaseTypes).toContain("firestore");
    expect(await hasReadOnlyPath("firestore")).toBe(true);
    expect(AGENT_EXECUTION).toContain("firestore");
  });

  test("mqtt now offers the read-only statement path, so agent mode executes on it", async () => {
    expect(databaseTypes).toContain("mqtt");
    expect(await hasReadOnlyPath("mqtt")).toBe(true);
    expect(AGENT_EXECUTION).toContain("mqtt");
  });

  test("sparkplug now offers the read-only statement path, so agent mode executes on it", async () => {
    expect(databaseTypes).toContain("sparkplug");
    expect(await hasReadOnlyPath("sparkplug")).toBe(true);
    expect(AGENT_EXECUTION).toContain("sparkplug");
  });

  test("spark still offers no read-only statement path, so agent mode does not execute on it", async () => {
    expect(databaseTypes).toContain("spark");
    expect(await hasReadOnlyPath("spark")).toBe(false);
    expect(AGENT_EXECUTION).not.toContain("spark");
  });
});

/**
 * The engine list is now THREE names long, and "A and B and C" is what a two-name join
 * produces when a third engine arrives. Both surfaces that print it - the login hero
 * (`src/components/login/hero-proof.tsx`) and the agent posture popover
 * (`src/lib/agent/posture.ts`) - carried their own copy of that join, so the next engine
 * would have reopened it in two places. One helper, tested here, is what closes it.
 */
describe("namedList", () => {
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
    // Derived from the array rather than typed out, so this stays true of the next engine
    // and fails only if the JOIN regresses.
    const names = AGENT_EXECUTION.map((type) => getDBConfig(type).label);
    const sentence = namedList(names);

    for (const name of names) expect(sentence).toContain(name);
    expect(sentence.match(/ and /g)?.length).toBe(1);
  });
});
