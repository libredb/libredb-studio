/**
 * The level above the deepest, as every provider that declares a grounding walk scope marks it.
 *
 * The grounding walk reads one fact off that level: which parent is the session's. `scopeReadsUnder` in
 * `src/lib/db/container-walk.ts` reads below a parent marked `isSessionDefault`, so a failed listing below it ends the
 * capture rather than being named as not read, and `whenNoDefault` reads the children of that same parent. A scoped
 * provider that marked its deepest default and not the parent above it would lose both with no failing test of its own:
 * its session's catalog, failing to list, would be named as not read, and the run grounded on nothing of the session's.
 *
 * So each scoped provider with a level above the deepest is driven here through its provider class's own
 * `listContainers`, connected on one session through the seam its own tests use; none is held since Snowflake and Apache
 * Spark, the last, moved into their provider packages. A provider class that stops passing the mark
 * through to either level the walk reads fails here by name. A provider whose census states one container level
 * (`groundingWalkScope` in tests/helpers/engine-census/index.ts) lists no parent, so `scopeReadsUnder` is never asked;
 * its depth is held instead. The census builds every shipped provider unconnected, as the capability censuses do, and
 * fails on a provider that declares a scope its census does not state, or whose stated parent is not proven here, so a
 * new scoped provider arrives with its proof. The check itself is proven both ways: each
 * provider's listing passes it, and that listing with the mark dropped at either level fails it by name, as does a
 * planted listing that stops marking the parent.
 */
import { describe, expect, test } from "bun:test";
import { scopeReadsUnder, sessionDefaultContainer } from "@/lib/db/container-walk";
import type { Container, DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";

/** A provider's `listContainers` on one session: the top level, or the level below `parent`. */
type Listing = (parent?: readonly string[]) => Promise<readonly Container[]>;

/** The provider class's own `listContainers`, the method the walk calls. */
const listingOf =
  (provider: DatabaseProvider): Listing =>
  (parent) =>
    parent === undefined ? provider.listContainers() : provider.listContainers(parent);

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
