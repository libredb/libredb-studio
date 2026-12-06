import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import type { TypedConfirmationAsk } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { admittedManifest } from "./package-catalog";
import { publishedPlantedClientCatalog } from "./planted-client-catalog";

/**
 * A confirmation-gate vocabulary row of a test's own, under the type id `STAND_IN_TYPE`, a planted provider package
 * engine of the tests' own.
 *
 * The stand-in is a package engine planted beside the distribution's packages (`standInCatalog`): the SDK's minimal
 * manifest under `STAND_IN_TYPE`, a SQL engine whose texts are read under its declared grammar, with a register row
 * that reviews that grammar and grants every other claim its restrictive value, which grants no row's decides-alone
 * claim (`decidesAlone` false) and reads its texts as SQL (`readsSqlText`). It states no statement language as data,
 * so its catalog entry carries no confirmation part.
 *
 * A row of `NON_SQL_DESTRUCTIVE_VOCABULARY` is the only input the browser's readers of the gate's `typedConfirmation`
 * and `safetyAnalysis` fields, `QuerySafetyDialog`, and the editor's `refuse` and `maxTextBytes` readers take for an
 * engine whose catalog entry carries no confirmation part: they read it under the entry's id on each call
 * (`engineStatementLanguageRow`; #1089). The distribution's table holds no row, since every engine is served by its
 * provider package (#3182), and the table goes with the legacy machinery (backlog PP398); until then a test installs
 * the stand-in's row here, which pins each rule apart from any engine's own language, and removes it when it ends. A
 * test of a server reader, which reads the engine's record and never this table, hands the same row on the stand-in's
 * record instead (`tests/helpers/stand-in-record.ts`). Every test file runs in a bun process of its own, so no other
 * file ever reads the table while the row is in it.
 *
 * The row declares `decidesAlone: true`, and the stand-in's grants do not grant that claim, so the gate reads the
 * stand-in's texts as SQL as well as through the row. A stand-in text is therefore one that holds no SQL write; a test
 * that needs the row to be the whole answer grants the claim on a package engine of its own.
 *
 * The id is outside the published `DatabaseType` union, as every package engine's id but the published ones is; it is
 * typed as one where a connection carries it, as a package engine's connection is.
 */
export const STAND_IN_TYPE = "acmestandin" as DatabaseType;

/**
 * The published catalog with the stand-in planted after the distribution's packages, the server's and the browser's:
 * its register row reviews the grammar its declaration states and grants nothing else beyond the restrictive values.
 */
export function standInCatalog(): { readonly server: ServerCatalog; readonly client: ClientCatalog } {
  const sqlText = admittedManifest(STAND_IN_TYPE).engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the stand-in's manifest states no SQL text");
  const { server, client } = publishedPlantedClientCatalog(
    [STAND_IN_TYPE],
    [],
    {},
    {},
    {
      [STAND_IN_TYPE]: { grammarSha256: grammarSha256(sqlText.grammar) },
    },
  );
  return { server, client };
}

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
  const table = NON_SQL_DESTRUCTIVE_VOCABULARY as unknown as Record<string, unknown>;
  if (STAND_IN_TYPE in table) {
    throw new Error(`A stand-in vocabulary row is already installed under "${STAND_IN_TYPE}": remove it first`);
  }
  table[STAND_IN_TYPE] = { operations: new Set<string>(), read: () => [], decidesAlone: true, ...fields };
  return () => {
    delete table[STAND_IN_TYPE];
  };
}
