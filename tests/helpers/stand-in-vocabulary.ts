import type { StatementConfirmation } from "@libredb/provider-sdk/manifest";
import { type ClientCatalog, type ClientEngine, servedEngine } from "@/lib/catalog/client-catalog";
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
 * The browser's readers of the gate (`engineStatementLanguageRow` and the readers over it, `QuerySafetyDialog`, and the
 * editor's `refuse` and `maxTextBytes` readers) compile an engine's row from the confirmation part its catalog entry
 * carries, once per entry object (#1089). A browser test reads the stand-in's entry carrying a confirmation part of the
 * test's own (`standInEntry`, or the catalog holding it, `standInClientCatalog`), which pins each rule apart from any
 * engine's own language. The browser holds no package code, so a part whose reader is the package's own compiles to a
 * row that reads nothing (`read` answering undefined), which the gate asks about, and states no typed ask and no
 * refusal. A test of a server reader, which reads the engine's record, hands a row on the stand-in's record instead
 * (`tests/helpers/stand-in-record.ts`).
 *
 * The part declares `decidesAlone: true`, and the stand-in's grants do not grant that claim, so the gate reads the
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

/** The fields a stand-in row on the server's record declares; the rest of the row asks about nothing and decides alone. */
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

/** The statement language the stand-in's confirmation part is declared under. */
const STAND_IN_LANGUAGE = "acmestandinql";

/**
 * The confirmation part a stand-in entry declares when a test changes nothing: it names no operation, reads none,
 * decides alone, lets its statements reach the AI safety analysis and bounds no text.
 */
const STAND_IN_CONFIRMATION: StatementConfirmation = Object.freeze({
  operations: Object.freeze([]),
  reader: "names-no-operation",
  decidesAlone: true,
  safetyAnalysis: true,
  maxTextBytes: null,
});

/**
 * The stand-in's entry in the browser's copy of the stand-in's catalog (`standInCatalog`), a new object on each call,
 * carrying the confirmation part `STAND_IN_CONFIRMATION` with `confirmation`'s members laid over it, as a package entry
 * whose statement language is declared as data carries its part.
 *
 * @throws {UnknownProviderError} When the stand-in's catalog serves no stand-in, a defect of the stand-in's catalog.
 */
export function standInEntry(confirmation: Partial<StatementConfirmation> = {}): ClientEngine {
  const standIn = servedEngine(standInCatalog().client, STAND_IN_TYPE);
  return {
    ...standIn,
    client: {
      ...standIn.client,
      languageConfirmation: { name: STAND_IN_LANGUAGE, confirmation: { ...STAND_IN_CONFIRMATION, ...confirmation } },
    },
  };
}

/** The browser's copy of the stand-in's catalog with the stand-in's entry `standInEntry(confirmation)`. */
export function standInClientCatalog(confirmation: Partial<StatementConfirmation> = {}): ClientCatalog {
  const { client } = standInCatalog();
  const entry = standInEntry(confirmation);
  return { ...client, engines: client.engines.map((engine) => (engine.id === STAND_IN_TYPE ? entry : engine)) };
}
