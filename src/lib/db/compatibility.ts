/**
 * Wire-compatibility registry (issue #424, Phase 0).
 *
 * Some engines speak the wire protocol of a driver we already ship, so they work
 * through an existing provider with no code of their own. This module is the one
 * place that records which ones, and it deliberately records only what a live
 * probe measured:
 *
 * - `probedVersion` is the version string the engine itself reported during a
 *   gate-4 probe. It is not a supported range and not a guess. An entry without
 *   one fails the unit tests, which is how #424's claim discipline ("connects is
 *   not supported") is enforced rather than merely written down.
 * - `tier` exists because the probes refuted the assumption behind a boolean.
 *   Citus answers all fifteen introspection surfaces; Materialize answers none of
 *   them while still running SQL fine. Both "work", and publishing them under one
 *   word would be the overclaim the issue warns about.
 * - `caveats` are what the probe found broken or misleading, in the user's terms.
 *
 * Two consumers read this: the connection dialog (so a Citus user knows to pick
 * PostgreSQL) and the compatibility table in `docs/providers/README.md`. Neither may
 * hold its own copy of the data. These rows are Studio's own relatives only: a
 * provider package's engine's relatives are the ones its manifest's `compatibility`
 * declares, which the dialog and the login line read from its record
 * (`EngineRecord.relatives` in ./server-catalog), never from here.
 */
import type { DatabaseType } from "@/lib/types";

/**
 * The refusal of an agent-mode Start whose workflow sends statements, on a connection of an engine granted
 * `policy.readRootsRequired` that declares no read roots, and of a provider package's read-only statement session on
 * such a connection (`handedReadRoots` in ./read-roots). Worded without naming an engine, since the runs route and the
 * open answer it for every engine so granted.
 */
export const READ_ROOTS_REQUIRED_SENTENCE =
  "This connection declares no read roots: agent mode reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.";

/**
 * How much of the product works against a wire-compatible engine.
 *
 * - `full` - every introspection surface answered. Caveats may still record data
 *   that is present but inaccurate, which is why a `full` engine can have them.
 * - `partial` - some surfaces answered, some did not. The editor works; parts of
 *   the browser or the monitoring dashboard are blank.
 * - `query-only` - the SQL editor works and nothing else does. Usable, but not as
 *   a managed database.
 */
export type CompatibilityTier = "full" | "partial" | "query-only";

export interface WireCompatibleEngine {
  /** The engine's name as a user would say it, e.g. "Citus". */
  name: string;
  /** The shipped type-id whose driver serves it unchanged. */
  via: DatabaseType;
  /** How much of the product worked during the probe. */
  tier: CompatibilityTier;
  /** The exact server version a live gate-4 probe reported. Never a range. */
  probedVersion: string;
  /** One-line, user-facing notes on what does not work or misleads. */
  caveats: readonly string[];
}

/**
 * Verified relatives, each measured by a live gate-4 probe on 2026-08-18, with
 * TimescaleDB, YugabyteDB, TiDB and StarRocks added from a second probe run on
 * 2026-08-20, Apache Cloudberry and Vitess from a third run the same day,
 * AlloyDB Omni from a fourth run the same day, OceanBase Community Edition
 * and SingleStore from a fifth run the same day, ScyllaDB from a sixth run on
 * 2026-08-21/22, Apache Doris, Garnet and both Percona distributions from a seventh run
 * on 2026-08-26, ParadeDB and OrioleDB from an eighth on 2026-08-27, and
 * VictoriaMetrics, the first relative of the `prometheus` driver, from a ninth on 2026-09-23.
 * Databend, probed in the eighth run, is no longer a relative: it ships as the `databend`
 * type-id over its own HTTP query API, and one product is never counted twice.
 * The MySQL-wire relatives among them (MariaDB, both Percona Server for MySQL, TiDB, StarRocks, Apache Doris, Vitess,
 * OceanBase and SingleStore) are no rows here either: MySQL is served from its provider package, whose manifest's
 * `compatibility` states them (packages/provider-mysql/libredb-provider.json).
 * The PostgreSQL-wire relatives among them (Citus, TimescaleDB, YugabyteDB, Apache Cloudberry, AlloyDB Omni, Percona
 * Distribution for PostgreSQL, ParadeDB, OrioleDB, CockroachDB, Materialize and RisingWave) are no rows here: PostgreSQL
 * is served from its provider package, whose manifest's `compatibility` states them
 * (packages/provider-postgres/libredb-provider.json).
 * Names still awaiting an instance are tracked in issue #424, never here: there
 * is no "pending" state on purpose, because a reader cannot tell a pending entry
 * from a probed one. A name that WAS probed and did not earn an entry has no
 * representation here either - Cloud Spanner's PostgreSQL dialect answered 1 of 15
 * surfaces, and QuestDB 10.0.1 failed the one surface a query-only row exists to claim -
 * so those results are recorded in `docs/providers/README.md` beside this table, with the
 * number that refused each of them.
 *
 * QuestDB is the entry NOT to add back without re-reading that section. It looks like a
 * query-only relative from the provider's side and is not one from the product's: the
 * editor always attaches a `queryId`, the provider then issues `SELECT pg_backend_pid()`
 * first, and QuestDB has no such function - so `provider.query(sql)` answers three rows
 * while pressing Run answers a 500. Same shape as Cloud Spanner, found the same way,
 * and only in a browser.
 */
export const WIRE_COMPATIBLE_ENGINES: readonly WireCompatibleEngine[] = [];

/** The verified relatives served by one shipped driver, in registry order; none for any other engine id. */
export function compatibleEnginesFor(type: string): readonly WireCompatibleEngine[] {
  return WIRE_COMPATIBLE_ENGINES.filter((engine) => engine.via === type);
}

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
 * It counts the served records `engines` hands it: each one whose location is external,
 * then Studio's own relatives (`WIRE_COMPATIBLE_ENGINES`), none today, then every relative a
 * served record's package declares (`EngineRecord.relatives`), so a relative counts
 * exactly once whichever side states it.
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
    WIRE_COMPATIBLE_ENGINES.length +
    records.reduce((count, { relatives }) => count + relatives.length, 0)
  );
}
