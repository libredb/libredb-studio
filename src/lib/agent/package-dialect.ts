/**
 * A provider package engine's server dialect, composed from its record (docs/providers/CONTRACT.md, clauses M-32, M-67
 * and M-68): the members of the SQL server facet its admitted declaration states at `agent.overlay.dialect`, each a
 * composition Studio reads as it reads a bundled engine's overlay.
 *
 * Server tier, read through `engineServerDialect` and `everyEngineServerDialect` in ./languages/engines/server.ts and
 * the requirement lists of ./languages/server.ts. Only a provider package's engine whose register row grants the
 * statement language its declaration requests, which the validator admits a dialect beside only for the SQL family, has
 * one; any other engine has none and none of its functions is ever called. Each function member calls the package's function through Studio's one entry
 * (`callPackageFunction` in src/lib/provider-host/package-functions.ts), by the slot it fills, never by a name, and
 * answers what that entry answers: a composer is handed the selector and the literal writer the engine's SQL writing names
 * (`EngineRecord.sqlWriting`, `escapeLiteral`), by reference, which a dialect is stated only beside (clause M-68); the
 * schema fold, the two shape tests and the statistics builder their own arguments; and the capture builder the rows of
 * each kind its capture read and a resolver of the declared kind words, through `callCaptureBuilder`. Every other member
 * is the declared data: the estimating plan as stated, the profile's type patterns compiled here once, the statistics
 * probe and limit note, data of the exact bytes the engine's register row grants the language under, said where a
 * bundled engine's are, and a capture's kinds in declared order and its kind words as a null-prototype record, so a word
 * the declaration does not state, one an object inherits included, has no entry. Whether a capture's reads can be sent
 * is the read-only statement session's own answer, as for a bundled engine's capture. A member the declaration states as
 * null is `"unsupported"`. The catalog read states no `commandShaped`: whether
 * its statement is admitted as a command is the engine record's grant, `grants.catalogReadCommandShaped`, which the
 * catalog read's admission reads (`catalogReadAdmission` in ./tools.ts), as it does for a bundled engine.
 *
 * Composed once per record and cached by it, so a reader holds one object per installed catalog's record, as a bundled
 * engine's dialect is one object.
 */
import type {
  AgentCatalogCapture,
  AgentCatalogKind,
  AgentCatalogRead,
  AgentCatalogSelector,
  AgentPlanEstimate,
  AgentProfileComposition,
  AgentStatisticsReading,
  CatalogRows,
  ComposedKindResolver,
} from "@libredb/provider-sdk/agent";
import type { ProfileTypePattern, SqlDialect } from "@libredb/provider-sdk/manifest";
import { type EngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { callCaptureBuilder, callPackageFunction } from "@/lib/provider-host/package-functions";
import type { AgentEngineServerDialect } from "./languages/pack";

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
 * The dialect `engine`'s admitted declaration states, where `engine` is a provider package's engine whose register row
 * grants the statement language its declaration requests; undefined otherwise. The SDK's validator admits a dialect only
 * on an engine of the SQL family (`agent-dialect-unspoken`), so a stated dialect names that family.
 */
function grantedDialect(engine: EngineRecord): NonNullable<SqlDialect> | undefined {
  const agent = engine.source.package?.record.manifest.engines.find(({ id }) => id === engine.id)?.agent;
  const granted = engine.grants.statementLanguage;
  if (agent === undefined || granted === null || granted !== agent.statementLanguage) return undefined;
  return agent.overlay?.dialect ?? undefined;
}

/**
 * The server dialect of `engine` where it is a provider package's engine whose register row grants the statement
 * language its declaration requests and whose declaration states a dialect (`grantedDialect`), composed from that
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

/** Each served provider package engine's dialect (`packageServerDialect`), in catalog order. */
export function servedPackageDialects(): readonly AgentEngineServerDialect[] {
  return [...servedEngines().values()].flatMap((engine) => packageServerDialect(engine) ?? []);
}

/** The dialect of `engine`, composed from `declared`, the dialect its declaration states; see `packageServerDialect`. */
function composedDialect(engine: EngineRecord, declared: NonNullable<SqlDialect>): AgentEngineServerDialect {
  const writing = engine.sqlWriting;
  if (writing === null) {
    throw new Error(
      `packageServerDialect: the engine ${engine.id} states a dialect beside no SQL writing: a host defect`,
    );
  }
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
          ...(declared.catalogRead.declaredSchema !== null && {
            declaredSchema: (schema: string) =>
              callPackageFunction(engine, "/agent/overlay/dialect/catalogRead/declaredSchema", [schema]),
          }),
        });

  const planEstimate: AgentPlanEstimate | "unsupported" =
    declared.planEstimate === null ? "unsupported" : Object.freeze({ ...declared.planEstimate });

  const profile = declared.profileComposition;
  const profileComposition: AgentProfileComposition | "unsupported" =
    profile === null
      ? "unsupported"
      : Object.freeze({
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
          ...(profile.uncountableType !== null && { uncountableType: compiled(profile.uncountableType) }),
        });

  const reading = declared.statistics;
  const statistics: AgentStatisticsReading | "unsupported" =
    reading === null
      ? "unsupported"
      : Object.freeze({
          probe: reading.probe,
          build: (rows: readonly Record<string, unknown>[]) =>
            new Map(callPackageFunction(engine, "/agent/overlay/dialect/statistics/build", [rows])),
          ...(reading.limitNote !== null && { limitNote: reading.limitNote }),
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

  return Object.freeze({ catalogRead, planEstimate, profileComposition, statistics, catalogCapture });
}

/** The declared kind words as a frozen null-prototype record of each word's kind, in declared order. */
function kindWordRecord(
  words: NonNullable<NonNullable<SqlDialect>["catalogCapture"]>["kindWords"],
): Readonly<Record<string, string>> {
  const record: Record<string, string> = Object.create(null);
  for (const { word, kind } of words) record[word] = kind;
  return Object.freeze(record);
}
