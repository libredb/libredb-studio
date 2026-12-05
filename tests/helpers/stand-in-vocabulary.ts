import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import type { TypedConfirmationAsk } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";

/**
 * A confirmation-gate vocabulary row of a test's own, under the type id `STAND_IN_TYPE`.
 *
 * A row of `NON_SQL_DESTRUCTIVE_VOCABULARY` is the only input the browser's readers of the gate's `typedConfirmation`
 * and `safetyAnalysis` fields, `QuerySafetyDialog`, and the editor's `refuse` and `maxTextBytes` readers take for an
 * engine whose catalog entry carries no confirmation part: they read it under the entry's id on each call
 * (`engineStatementLanguageRow`; #1089; several shipped rows declare the last two). So a test installs one here,
 * which pins each rule apart from any shipped vocabulary row, and removes it when it ends; a test of a server reader,
 * which reads the engine's record and never this table, hands the same row on a record instead
 * (`tests/helpers/stand-in-record.ts`); the texts it is handed are read under the embedded store's grammar, the
 * compatibility default, as `SHIPS_A_STAND_IN_ROW` says. Every test file runs in a bun process of its own, so no other file ever reads the table
 * while the row is in it. A shipped row is pinned with its own commands in its engine's own unit tests.
 *
 * The row declares `decidesAlone: true`, and the embedded store's register row does not grant that claim (`decidesAlone` of
 * `legacyEngineGrants` in src/lib/db/claim-grants.ts, which its catalog entry's grants carry), so the gate reads the
 * stand-in's texts as SQL under that grammar as well as through the row. A stand-in text is therefore one that holds
 * no SQL write; a test that needs the row to be the whole answer uses a shipped row, and the stand-in's claim is never
 * granted in the register.
 */
export const STAND_IN_TYPE: DatabaseType = "libredb";

/**
 * Whether the shipped table already holds a row under `STAND_IN_TYPE`, read once when this module loads.
 *
 * `libredb`, the embedded store, is a legacy type id whose text is read as SQL (its declaration's `readsSqlText`) under
 * the compatibility grammar and which ships no vocabulary row, so every check that refuses a value outside the
 * `DatabaseType` union (FND-1) passes it and installing the stand-in replaces no shipped row; the texts the stand-in
 * tests use hold no run a SQL grammar could not resolve. It was `postgres` until PostgreSQL moved into its provider
 * package (#3177), and the legacy adapter serves only the legacy engines. If a `libredb` row ever ships, the install
 * refuses by name instead of replacing it.
 */
const SHIPS_A_STAND_IN_ROW = Object.hasOwn(NON_SQL_DESTRUCTIVE_VOCABULARY, STAND_IN_TYPE);

/** The fields a stand-in row declares; the rest of the row asks about nothing and decides alone. */
export interface StandInFields {
  /**
   * The operations the row asks about: a text whose reading names one of them reaches the row's typed ask and the
   * gate's question. The stand-in asks about none (the empty set) unless a test passes them.
   */
  readonly operations?: ReadonlySet<string>;
  /**
   * The row's reader: the operations the text names, or undefined where it cannot read them, which the gate asks
   * about. The stand-in reads nothing (`[]`) unless a test passes one, such as a reader that throws.
   */
  readonly read?: (text: string) => readonly string[] | undefined;
  readonly typedConfirmation?: (text: string) => TypedConfirmationAsk | undefined;
  readonly safetyAnalysis?: false;
  readonly refuse?: (text: string) => string | undefined;
  readonly maxTextBytes?: number;
}

/** Installs the stand-in row with `fields` and returns the function that removes it. */
export function installStandInVocabulary(fields: StandInFields): () => void {
  if (SHIPS_A_STAND_IN_ROW) {
    throw new Error(
      `NON_SQL_DESTRUCTIVE_VOCABULARY ships a row under "${STAND_IN_TYPE}", so the stand-in would replace it: pick another stand-in type id`,
    );
  }
  const table = NON_SQL_DESTRUCTIVE_VOCABULARY as unknown as Record<string, unknown>;
  if (STAND_IN_TYPE in table) {
    throw new Error(`A stand-in vocabulary row is already installed under "${STAND_IN_TYPE}": remove it first`);
  }
  table[STAND_IN_TYPE] = { operations: new Set<string>(), read: () => [], decidesAlone: true, ...fields };
  return () => {
    delete table[STAND_IN_TYPE];
  };
}
