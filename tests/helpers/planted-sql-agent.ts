/**
 * The agent segment of a planted provider package SQL engine (docs/providers/CONTRACT.md, clauses M-67 and M-68): it
 * requests the SQL language and states a dialect of eight function names, an estimating prefix no bundled engine
 * states, a statistics probe and a limit note, and a catalog capture built by a ninth, `captureBuild`, where one is
 * stated. Data only, so a test that writes a package through boot admission
 * (tests/helpers/package-session-fixture.ts) states the dialect the in-memory plant (./planted-sql-overlay) states.
 */

/** The estimating prefix the plant declares: a prefix no bundled engine states. */
export const PLANTED_ESTIMATE_PREFIX = "EXPLAIN ACMEPLAN";

/** A planted catalog capture: the kinds it reads, in order, and the engine's words for a relation with their kinds. */
export interface PlantedCaptureDeclaration {
  readonly kinds: readonly ("columns" | "relations" | "indexes" | "statistics")[];
  readonly kindWords: readonly { readonly word: string; readonly kind: string }[];
}

/**
 * The agent segment stating the planted dialect, with `probe`, left out where it is null, and `limitNote`, requesting
 * the SQL language; its catalog read claims no command and states no row mapper, both left out, and its catalog capture
 * is `capture`, built by the function named `captureBuild`, and none where `capture` is null.
 */
export function plantedSqlAgent(
  probe: string | null,
  limitNote: string,
  capture: PlantedCaptureDeclaration | null = null,
): Record<string, unknown> {
  return {
    statementLanguage: "sql",
    overlay: {
      dialect: {
        catalogRead: {
          compose: {
            columns: "catalogColumns",
            relations: "catalogRelations",
            indexes: "catalogIndexes",
            statistics: "catalogStatistics",
          },
          declaredSchema: "declaredSchema",
        },
        planEstimate: { kind: "prefix", prefix: PLANTED_ESTIMATE_PREFIX },
        profileComposition: {
          shapeTests: { email: "emailShapeTest", digitRun: "digitRunShapeTest" },
          incomparableType: { source: "\\bacmeblob\\b", flags: "i" },
        },
        statistics: { ...(probe === null ? {} : { probe }), build: "statisticsBuild", limitNote },
        catalogCapture:
          capture === null
            ? null
            : {
                kinds: [...capture.kinds],
                build: "captureBuild",
                kindWords: capture.kindWords.map(({ word, kind }) => ({ word, kind })),
              },
      },
    },
  };
}
