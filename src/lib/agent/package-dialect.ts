/**
 * A provider package engine's server dialect, composed from its record:
 * the members of the server facet of its SQL dialect that its admitted declaration states at
 * `agent.overlay.dialect`, each a composition Studio reads.
 *
 * Server tier, read through `engineServerDialect` below, which every core reader of an engine's dialect calls,
 * `servedPackageDialects`, which a rule across engines reads, and the requirement lists of ./languages/server.ts. Only a provider package's engine whose register row grants the
 * statement language its declaration requests, which the validator admits a dialect beside only for the SQL family, has
 * one; any other engine has none and none of its functions is ever called. Each function member calls the package's function through Studio's one entry
 * (`callPackageFunction` in src/lib/provider-host/package-functions.ts), by the slot it fills, never by a name, and
 * answers what that entry answers: a composer is handed the selector and the literal writer the engine's SQL writing names
 * (`EngineRecord.sqlWriting`, `escapeLiteral`), by reference, which a dialect is stated only beside; the
 * schema fold, the retry's match and rewrite, the row mapper, the two shape tests and the statistics builder their own
 * arguments, the retry's match the refused read's message and its rewrite the refused statement, the row mapper's
 * answer Studio's frozen copy of the catalog rows; the capture builder the rows of
 * each kind its capture read and a resolver of the declared kind words, through `callCaptureBuilder`; and the plan
 * reading's summary the rows an estimating plan answered, through `readPackagePlanSummary`, which answers an unknown
 * access where the summary fails. Every other member
 * is the declared data: the estimating plan as stated, the profile's type patterns compiled here once, the statistics
 * probe and limit note, data of the exact bytes the engine's register row grants the language under, and a capture's kinds in declared order and its kind words as a null-prototype record, so a word
 * the declaration does not state, one an object inherits included, has no entry. Whether a capture's reads can be sent
 * is the read-only statement session's own answer. A member the declaration leaves out, and a catalog read or a
 * capture it states as null, is `"unsupported"`. The catalog read states no `commandShaped`: whether
 * its statement is admitted as a command is the engine record's grant, `grants.catalogReadCommandShaped`, which the
 * catalog read's admission reads (`catalogReadAdmission` in ./tools.ts).
 *
 * Composed once per record and cached by it, so a reader holds one object per installed catalog's record.
 *
 * The overlay's planning (`agent.overlay.planning`, data) is composed here too, by `packageServerFacet`: the
 * derivation of the family's grounding, which adds the declared rules
 * as the plan run's planning rules and sets whether the relations block is shown. It is read under the same grant as
 * the dialect, of any family.
 */
import type {
  AgentCatalogCapture,
  AgentCatalogKind,
  AgentCatalogRead,
  AgentCatalogRows,
  AgentCatalogSelector,
  AgentPlanEstimate,
  AgentStatisticsReading,
  CatalogRows,
  ComposedKindResolver,
} from "@libredb/provider-sdk/agent";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { ProfileTypePattern, SqlDialect } from "@libredb/provider-sdk/manifest";
import { admitted } from "@/lib/db/admitted";
import { grantedDialect, grantedOverlay } from "@/lib/db/granted-dialect";
import { type EngineRecord, servedEngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { callCaptureBuilder, callPackageFunction, readPackagePlanSummary } from "@/lib/provider-host/package-functions";
import type {
  AgentColumnValuesReading,
  AgentEngineServerDialect,
  AgentLanguageGrounding,
  AgentLanguageServerPack,
  AgentPlanReading,
  AgentServerProfileComposition,
} from "./languages/pack";

/** Each package engine's composed dialect, by its record. */
const PACKAGE_DIALECTS = new WeakMap<EngineRecord, AgentEngineServerDialect>();

/** The slot of each catalog kind's composer. */
const COMPOSER_SLOTS = Object.freeze({
  columns: "/agent/overlay/dialect/catalogRead/compose/columns",
  relations: "/agent/overlay/dialect/catalogRead/compose/relations",
  indexes: "/agent/overlay/dialect/catalogRead/compose/indexes",
  statistics: "/agent/overlay/dialect/catalogRead/compose/statistics",
} as const satisfies Record<AgentCatalogKind, string>);

/** `pattern` as the RegExp it states. */
function compiled(pattern: ProfileTypePattern): RegExp {
  return new RegExp(pattern.source, pattern.flags);
}

/**
 * The server dialect of `engine` where it is a provider package's engine whose register row grants the statement
 * language its declaration requests and whose declaration states a dialect (`grantedDialect` in
 * src/lib/db/granted-dialect.ts), composed from that
 * dialect once per record; undefined for any other engine.
 *
 * @throws {Error} A host defect, for a dialect stated beside no SQL writing, which the SDK's validator refuses before
 *   admission.
 */
export function packageServerDialect(engine: EngineRecord): AgentEngineServerDialect | undefined {
  let dialect = PACKAGE_DIALECTS.get(engine);
  if (dialect === undefined) {
    const declared = grantedDialect(engine);
    if (declared === undefined) return undefined;
    dialect = composedDialect(engine, declared);
    PACKAGE_DIALECTS.set(engine, dialect);
  }
  return dialect;
}

/** What an engine with no dialect answers: every member unsupported, and its plan reading unverified. */
const NO_SERVER_DIALECT: AgentEngineServerDialect = Object.freeze({
  catalogRead: "unsupported",
  planEstimate: "unsupported",
  profileComposition: "unsupported",
  statistics: "unsupported",
  catalogCapture: "unsupported",
  columnValues: "unsupported",
  planReading: "unverified",
});

/**
 * Engine `id`'s dialect: its record's (`packageServerDialect`), or `NO_SERVER_DIALECT` for an engine whose record states
 * none, as grounding and statistics need. The record is read first (`servedEngineRecord`), so an id the catalog serves
 * no record of, `toString` included, is refused as the catalog refuses it.
 *
 * @throws {UnknownProviderError | ProviderUnavailableError} For an id the server's engine catalog serves no record of.
 */
export function engineServerDialect(id: string): AgentEngineServerDialect {
  return packageServerDialect(servedEngineRecord(id)) ?? NO_SERVER_DIALECT;
}

/** Each served provider package engine's dialect (`packageServerDialect`), in catalog order. */
export function servedPackageDialects(): readonly AgentEngineServerDialect[] {
  return [...servedEngines().values()].flatMap((engine) => packageServerDialect(engine) ?? []);
}

/**
 * The dialect of `engine`, composed from `declared`, the dialect its declaration states; see `packageServerDialect`.
 * Each member the declaration leaves out is read from the SDK's table of absent readings (`absentReading`): a dialect
 * that leaves its estimating plan, its profile, its statistics or its column values out composes that member as `"unsupported"`; a catalog
 * read that leaves its schema fold, its retry or its row mapper out composes none; a profile that leaves its
 * uncountable type out composes none, so the profile counts every type; statistics that leave the probe out read
 * with none, and leave the limit note out say none; and a dialect that leaves its plan reading out composes it as
 * `"unverified"`, and a reading that leaves `costed` out is uncosted.
 */
function composedDialect(engine: EngineRecord, declared: SqlDialect): AgentEngineServerDialect {
  const writing = admitted(engine.sqlWriting, "agent-dialect-without-sql-writing", `The engine ${engine.id}'s dialect`);
  const quoteLiteral = writing.escapeLiteral;
  const compose = (kind: AgentCatalogKind) => (selector: AgentCatalogSelector) =>
    callPackageFunction(engine, COMPOSER_SLOTS[kind], [selector, quoteLiteral]);

  const catalogRead: AgentCatalogRead | "unsupported" =
    declared.catalogRead === null
      ? "unsupported"
      : Object.freeze({
          compose: Object.freeze({
            columns: compose("columns"),
            relations: compose("relations"),
            indexes: compose("indexes"),
            statistics: compose("statistics"),
          }),
          ...((declared.catalogRead.declaredSchema ??
            absentReading("engines[].agent.overlay.dialect.catalogRead.declaredSchema")) !== null && {
            declaredSchema: (schema: string) =>
              callPackageFunction(engine, "/agent/overlay/dialect/catalogRead/declaredSchema", [schema]),
          }),
          ...((declared.catalogRead.retry ?? absentReading("engines[].agent.overlay.dialect.catalogRead.retry")) !==
            null && {
            retry: Object.freeze({
              matches: (message: string) =>
                callPackageFunction(engine, "/agent/overlay/dialect/catalogRead/retry/matches", [message]),
              rewrite: (sql: string) =>
                callPackageFunction(engine, "/agent/overlay/dialect/catalogRead/retry/rewrite", [sql]),
            }),
          }),
          ...((declared.catalogRead.mapRows ?? absentReading("engines[].agent.overlay.dialect.catalogRead.mapRows")) !==
            null && {
            mapRows: (kind: AgentCatalogKind, rows: readonly Record<string, unknown>[]): AgentCatalogRows =>
              callPackageFunction(engine, "/agent/overlay/dialect/catalogRead/mapRows", [kind, rows]),
          }),
        });

  const plan = declared.planEstimate ?? absentReading("engines[].agent.overlay.dialect.planEstimate");
  const planEstimate: AgentPlanEstimate | "unsupported" = plan === null ? "unsupported" : Object.freeze({ ...plan });

  const profile = declared.profileComposition ?? absentReading("engines[].agent.overlay.dialect.profileComposition");
  const uncountableType =
    profile === null
      ? null
      : (profile.uncountableType ??
        absentReading("engines[].agent.overlay.dialect.profileComposition.uncountableType"));
  const profileComposition: AgentServerProfileComposition | "unsupported" =
    profile === null
      ? "unsupported"
      : Object.freeze({
          quoteIdentifier: writing.quoteIdentifier,
          shapeTests: Object.freeze({
            email: (quoted: string, likePattern: string) =>
              callPackageFunction(engine, "/agent/overlay/dialect/profileComposition/shapeTests/email", [
                quoted,
                likePattern,
              ]),
            digitRun: (quoted: string, runLength: number) =>
              callPackageFunction(engine, "/agent/overlay/dialect/profileComposition/shapeTests/digitRun", [
                quoted,
                runLength,
              ]),
          }),
          incomparableType: compiled(profile.incomparableType),
          ...(uncountableType !== null && { uncountableType: compiled(uncountableType) }),
        });

  const reading = declared.statistics ?? absentReading("engines[].agent.overlay.dialect.statistics");
  const limitNote =
    reading === null
      ? null
      : (reading.limitNote ?? absentReading("engines[].agent.overlay.dialect.statistics.limitNote"));
  const statistics: AgentStatisticsReading | "unsupported" =
    reading === null
      ? "unsupported"
      : Object.freeze({
          probe: reading.probe ?? absentReading("engines[].agent.overlay.dialect.statistics.probe"),
          build: (rows: readonly Record<string, unknown>[]) =>
            new Map(callPackageFunction(engine, "/agent/overlay/dialect/statistics/build", [rows])),
          ...(limitNote !== null && { limitNote }),
        });

  const capture = declared.catalogCapture;
  const catalogCapture: AgentCatalogCapture | "unsupported" =
    capture === null
      ? "unsupported"
      : Object.freeze({
          kinds: Object.freeze([...capture.kinds]),
          kindWords: kindWordRecord(capture.kindWords),
          build: (rows: CatalogRows, kindOf: ComposedKindResolver) => callCaptureBuilder(engine, rows, kindOf),
        });

  const declaredReading = declared.planReading ?? absentReading("engines[].agent.overlay.dialect.planReading");
  const planReading: AgentPlanReading | "unverified" =
    declaredReading === null
      ? "unverified"
      : Object.freeze({
          costed: declaredReading.costed ?? absentReading("engines[].agent.overlay.dialect.planReading.costed"),
          summarise: (rows: readonly Record<string, unknown>[]) => readPackagePlanSummary(engine, rows),
        });

  const valuesReading = declared.columnValues ?? absentReading("engines[].agent.overlay.dialect.columnValues");
  const columnValues: AgentColumnValuesReading | "unsupported" =
    valuesReading === null
      ? "unsupported"
      : Object.freeze({
          compose: (most: number) => callPackageFunction(engine, "/agent/overlay/dialect/columnValues/compose", [most]),
          build: (rows: readonly Record<string, unknown>[], most: number) =>
            callPackageFunction(engine, "/agent/overlay/dialect/columnValues/build", [rows, most]),
        });

  return Object.freeze({
    catalogRead,
    planEstimate,
    profileComposition,
    statistics,
    catalogCapture,
    columnValues,
    planReading,
  });
}

/** The declared kind words as a frozen null-prototype record of each word's kind, in declared order. */
function kindWordRecord(
  words: NonNullable<SqlDialect["catalogCapture"]>["kindWords"],
): Readonly<Record<string, string>> {
  const record: Record<string, string> = Object.create(null);
  for (const { word, kind } of words) record[word] = kind;
  return Object.freeze(record);
}

/** Each package engine's server facet whose overlay states planning, by its record (`packageServerFacet`). */
const PACKAGE_SERVER_FACETS = new WeakMap<EngineRecord, AgentLanguageServerPack>();

/**
 * The server facet a run on `engine` reads where it speaks the family of `base`, that family's pack: `base` with the
 * grounding derived from the planning the overlay of `engine` states as data (`agent.overlay.planning`), where `engine`
 * is a provider package's engine whose register row grants the statement language its declaration requests and whose
 * overlay states planning; `base` itself for any other engine. The derived grounding is a frozen copy of the family's
 * with `relations` as declared and the declared rules as its `planningRules`, in order, which
 * `planningStatementContract` in ./investigation.ts says after the statement contract's own sentences; every other
 * member is the family's. Derived once per record, so every read of one record's facet is one object, and a
 * reinstalled catalog's record derives its own. Read by `runServerPack` (./languages/server.ts), which hands
 * a package engine's run here only where the engine speaks the run's family.
 */
export function packageServerFacet(engine: EngineRecord, base: AgentLanguageServerPack): AgentLanguageServerPack {
  const planning = grantedOverlay(engine)?.planning;
  if (planning === undefined) return base;
  let facet = PACKAGE_SERVER_FACETS.get(engine);
  if (facet === undefined) {
    const rules = Object.freeze([...planning.rules]);
    const grounding: AgentLanguageGrounding = Object.freeze({
      ...base.grounding,
      relations: planning.relations,
      planningRules: rules,
    });
    facet = Object.freeze({ ...base, grounding });
    PACKAGE_SERVER_FACETS.set(engine, facet);
  }
  return facet;
}
