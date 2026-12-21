/**
 * The level above the deepest, as every provider that declares a grounding walk scope marks it.
 *
 * The grounding walk reads one fact off that level: which parent is the session's. `scopeReadsUnder` in
 * `src/lib/db/container-walk.ts` reads below a parent marked `isSessionDefault`, so a failed listing of it is a part
 * of the inventory not read rather than a parent the scope left out, and `whenNoDefault` reads the children of that
 * same parent. A scoped provider that marked its deepest default and not the parent above it would lose both with no
 * failing test of its own: its session's catalog, failing to list, would be named as a parent the scope left out, and
 * the run grounded on nothing of the session's.
 *
 * No provider class is driven here: every scoped provider, Snowflake and Apache Spark the last, moved into its provider
 * package. This file holds the check itself on planted listings: a listing that marks both levels passes it, and one
 * that stops marking the parent, or marks another, fails it by name.
 */
import { describe, expect, test } from "bun:test";
import { scopeReadsUnder, sessionDefaultContainer } from "@/lib/db/container-walk";
import type { Container, ProviderCapabilities } from "@/lib/db/types";

/** A provider's `listContainers` on one session: the top level, or the level below `parent`. */
type Listing = (parent?: readonly string[]) => Promise<readonly Container[]>;

/**
 * What the walk needs of a scoped provider's listing and did not get, empty when it got all of it: one container of
 * the top level marked as the session's, the parent of `sessionDefault`; the scope reading below it; and
 * `sessionDefault` marked below it. The second holds for every marked parent while `scopeReadsUnder` reads the mark,
 * so it is the finding a `scopeReadsUnder` that stopped reading it would meet.
 */
async function parentMarkFindings(
  scope: ProviderCapabilities["agentWalkScope"],
  listing: Listing,
  sessionDefault: readonly string[],
): Promise<string[]> {
  const parent = sessionDefault.slice(0, -1);
  const marked = (await listing()).filter((container) => container.isSessionDefault === true);
  if (marked.length !== 1 || JSON.stringify(marked[0].path) !== JSON.stringify(parent)) {
    return [
      `the top level marks ${JSON.stringify(marked.map((container) => container.path))} as the session's, not ${JSON.stringify(parent)}`,
    ];
  }
  const below = sessionDefaultContainer(await listing(parent));
  return [
    ...(scopeReadsUnder(scope, marked[0]) ? [] : [`the scope reads nothing below ${JSON.stringify(parent)}`]),
    ...(JSON.stringify(below) === JSON.stringify(sessionDefault)
      ? []
      : [`below ${JSON.stringify(parent)} the session's container is not ${JSON.stringify(sessionDefault)}`]),
  ];
}

describe("the check refuses a listing that stops marking the session's parent", () => {
  const scope: ProviderCapabilities["agentWalkScope"] = {
    mode: "session-default",
    whenNoDefault: { walk: "parent-default-children" },
  };
  const SESSION = ["spark_catalog", "studio"];
  /** A two-level listing: the top level as given, and below any parent its `studio` marked as the session's. */
  const planted =
    (top: readonly Container[], marksBelow = true): Listing =>
    async (parent) =>
      parent === undefined
        ? top
        : [
            { path: [parent[0], "default"], name: "default", level: 1 },
            marksBelow
              ? { path: [parent[0], "studio"], name: "studio", level: 1, isSessionDefault: true }
              : { path: [parent[0], "studio"], name: "studio", level: 1 },
          ];
  const catalog = (name: string, isSessionDefault?: true): Container =>
    isSessionDefault === undefined
      ? { path: [name], name, level: 0 }
      : { path: [name], name, level: 0, isSessionDefault };

  test("the deepest default marked and its parent not", async () => {
    expect(
      await parentMarkFindings(scope, planted([catalog("spark_catalog"), catalog("lake")]), SESSION),
    ).toStrictEqual(['the top level marks [] as the session\'s, not ["spark_catalog"]']);
  });

  test("two parents marked", async () => {
    expect(
      await parentMarkFindings(scope, planted([catalog("spark_catalog", true), catalog("lake", true)]), SESSION),
    ).toStrictEqual(['the top level marks [["spark_catalog"],["lake"]] as the session\'s, not ["spark_catalog"]']);
  });

  test("another parent marked", async () => {
    expect(
      await parentMarkFindings(scope, planted([catalog("spark_catalog"), catalog("lake", true)]), SESSION),
    ).toStrictEqual(['the top level marks [["lake"]] as the session\'s, not ["spark_catalog"]']);
  });

  test("the parent marked and nothing below it", async () => {
    expect(
      await parentMarkFindings(scope, planted([catalog("spark_catalog", true), catalog("lake")], false), SESSION),
    ).toStrictEqual(['below ["spark_catalog"] the session\'s container is not ["spark_catalog","studio"]']);
  });
});
