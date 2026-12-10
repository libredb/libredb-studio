/**
 * Wire compatibility (issue #424, Phase 0) and the read roots refusal.
 *
 * Some engines speak the wire protocol of an engine Studio serves, so they work through that engine's provider package
 * with no code of their own. Which ones is each package's to state: a provider package's engine's relatives are the
 * ones its manifest's `compatibility` declares, each with the versions a live probe tested, which the connection dialog
 * and the login line read from its record (`EngineRecord.relatives` in ./server-catalog). Studio holds no relative of
 * its own, and this module counts the declared ones (`connectableProductCount`).
 */

/**
 * The refusal of an agent-mode Start whose workflow sends statements, on a connection of an engine granted
 * `policy.readRootsRequired` that declares no read roots, and of a provider package's read-only statement session on
 * such a connection (`handedReadRoots` in ./read-roots). Worded without naming an engine, since the runs route and the
 * open answer it for every engine so granted.
 */
export const READ_ROOTS_REQUIRED_SENTENCE =
  "This connection declares no read roots: agent mode reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.";

/**
 * What `connectableProductCount` reads of a served engine record (`EngineRecord` in ./server-catalog): its location and
 * its declared relatives. Stated here rather than imported, so this module's type graph stays off the server catalog's,
 * which every module reading the connection form would otherwise typecheck (tests/unit/lib/db/connection-form.test.ts).
 */
interface CountedRecord {
  readonly client: { readonly location: string };
  readonly relatives: readonly unknown[];
}

/**
 * The counting rule for #424's claim discipline: a published count is the external
 * engines plus the relatives an actual probe verified, and nothing else.
 *
 * Renamed from `verifiedEngineCount`, and the rename is the fix rather than a
 * tidy-up. That function counted every shipped engine, the embedded store
 * included, so it answered 33 while README.md published 32 for the same
 * claim. Both numbers were defensible and neither said which set it was counting,
 * which is precisely the failure a single definition exists to prevent: a count is
 * wrong when its denominator is unstated, not when its digit is stale.
 *
 * The name now says the set. A product is countable here when a user can point the
 * app at it, so the embedded store is out of both halves of the sum.
 *
 * It counts the served records `engines` hands it: each one whose location is external, then every relative a served
 * record's package declares (`EngineRecord.relatives`), so a relative counts exactly once.
 *
 * Still no runtime consumer: README.md and the docs table are markdown and quote the
 * number as prose, and the login hero prints the two halves separately - the external
 * count in the proof row, the relatives count in the relatives line - rather than their
 * sum. This exists
 * so the arithmetic has one definition, and the unit test pins it.
 */
export function connectableProductCount(engines: ReadonlyMap<string, CountedRecord>): number {
  const records = [...engines.values()];
  return (
    records.filter(({ client }) => client.location === "external").length +
    records.reduce((count, { relatives }) => count + relatives.length, 0)
  );
}
