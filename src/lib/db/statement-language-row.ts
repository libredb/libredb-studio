import type { ConsoleData, OperationReaderKind, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { consoleRouteReader } from "@/lib/db/console-route-reader";
import type { DestructiveVocabulary, OperationReader } from "@/lib/db/destructive-vocabulary";
import type { TypedConfirmationAsk } from "@/lib/db/types";

/**
 * One engine's statement language row, and the confirmation gate's readers of it, the row the gate is handed with the
 * statement and never looks up: what the row's reader names, whether the row is the gate's whole answer, what the row
 * asks the person to type, the console text bound it states and why it refuses a text.
 *
 * A row has the shape `DestructiveVocabulary` in `./destructive-vocabulary.ts` states. Null is no row: the engine's
 * statements are SQL, or it states no SQL text and no statement language data, and the gate reads them under its
 * grammar or asks about every one.
 * `statementLanguageRow` is the one answer to which row an engine has: the row compiled from the statement language
 * data its declaration states, else Studio's code row of a legacy engine whose language is still a module of Studio's,
 * else none. Both composers of the server's engine records call it, so a record holds its row (`EngineRecord` in
 * `./server-catalog.ts`), and the browser's gate compiles its own copy from the engine's catalog entry. This module
 * imports types and core's engine-neutral `console-route` reader (`./console-route-reader.ts`) only, and names no
 * engine and no language, so the gate reads every engine's row through the same steps, in the browser and on the
 * server.
 */

/** The confirmation part of statement language data, the one member a row is compiled from. */
type ConfirmationPart = Pick<NonNullable<StatementLanguageData>, "confirmation">;

/**
 * The console an engine states as data, as a row is compiled with it: its Monaco id, also its dialect's id, and the
 * data its declaration states (`editor.language.consoleData`).
 */
export interface StatedConsole {
  readonly monacoId: string;
  readonly data: ConsoleData;
}

/**
 * The console an engine whose editor renders in Monaco id `monacoId` states as `data`, or null where it states none:
 * what each composer hands `statementLanguageRow` from the same declaration it hands the language from.
 */
export function statedConsole(monacoId: string, data: ConsoleData | undefined): StatedConsole | null {
  return data === undefined ? null : Object.freeze({ monacoId, data });
}

/** A reader's two functions: what it names of a text, and, where it states one, why it refuses a text. */
interface CompiledReader {
  readonly read: OperationReader;
  readonly refuse?: (text: string) => string | undefined;
}

/**
 * Core's engine-neutral reader of the kind `reader` (`OperationReaderKind` of the manifest schema), for engine `engine`
 * stating `console`:
 * - `names-no-operation` reads a request language whose statements name no operation, so it names none for any text
 *   and reads no console;
 * - `console-route` reads the console the engine states as data (`consoleRouteReader`), naming the class of the route
 *   a text matches and refusing a text its grammar refuses with the grammar's sentence.
 *
 * @throws {Error} Naming the engine, a host defect, for `console-route` with no console: admission refuses that
 * declaration (`console-route-without-console`). Naming the engine and the kind, for a kind core does not hold: the
 * manifest schema's enum holds only core's kinds, so an admitted declaration never names another.
 */
function readerOf(engine: string, reader: OperationReaderKind, console: StatedConsole | null): CompiledReader {
  switch (reader) {
    case "names-no-operation":
      return { read: () => [] };
    case "console-route":
      if (console === null) {
        throw new Error(
          `The engine ${JSON.stringify(engine)} declares the console-route reader and states no console as data: a host defect, since admission refuses that declaration.`,
        );
      }
      return consoleRouteReader(console.monacoId, console.data);
    default:
      throw new Error(
        `The engine ${JSON.stringify(engine)} declares the operation reader kind ${JSON.stringify(reader)}, which core does not hold: a host defect, since admission validates the kind against the manifest schema.`,
      );
  }
}

/**
 * The row compiled from statement language data `data` engine `engine` declares beside `console`: its operations as a
 * frozen set, core's reader of the kind it names (`readerOf`) with that reader's refusal where it states one, its
 * decides-alone claim as declared, `safetyAnalysis: false` only where it declares false, since the row's shape reads an
 * absent key as sending, and `maxTextBytes` only where it states a bound. The row states no typed confirmation, which
 * the data cannot state. A frozen `Set` still answers `add`: its type is `ReadonlySet` and no reader writes it.
 *
 * @throws {Error} `readerOf`'s host defects.
 */
function compiledRow(engine: string, data: ConfirmationPart, console: StatedConsole | null): DestructiveVocabulary {
  const { operations, reader, decidesAlone, safetyAnalysis, maxTextBytes } = data.confirmation;
  const { read, refuse } = readerOf(engine, reader, console);
  return Object.freeze({
    operations: Object.freeze(new Set(operations)),
    read,
    ...(refuse === undefined ? {} : { refuse }),
    decidesAlone,
    ...(safetyAnalysis ? {} : { safetyAnalysis: false as const }),
    ...(maxTextBytes === null ? {} : { maxTextBytes }),
  });
}

/**
 * Engine `engine`'s statement language row: the row compiled from `declared`, the confirmation part of the statement
 * language data its declaration states, with `console`, the console the same declaration states as data or null
 * (`statedConsole`), where that is not null; else `codeRow`, Studio's code row of a legacy engine
 * whose language is still a module of Studio's (`codeStatementLanguageRow` in `./destructive-commands.ts`); else null,
 * where the engine's statements are SQL or it states no SQL text.
 *
 * The legacy composer hands its declared data, projected, its client facts' console and Studio's code row of its id;
 * the package composer, its declaration's console and no code row; the browser's gate, the confirmation part and the
 * console the engine's catalog entry carries (`engineStatementLanguageRow` in `./destructive-commands.ts`). What the row's claims count for is the engine's grants
 * (`rowDecidesAlone`).
 *
 * @throws {Error} Naming the engine, a host defect, where both are present: Studio holds a code row only for an engine
 * whose declaration states no data. `readerOf`'s host defects.
 */
export function statementLanguageRow(
  engine: string,
  declared: ConfirmationPart | null,
  console: StatedConsole | null,
  codeRow: DestructiveVocabulary | null,
): DestructiveVocabulary | null {
  if (declared !== null && codeRow !== null) {
    throw new Error(
      `The engine ${JSON.stringify(engine)} declares its statement language as data and Studio also holds a code row for it: a host defect, since the change that writes a language as data deletes its code row.`,
    );
  }
  if (declared !== null) return compiledRow(engine, declared, console);
  return codeRow;
}

/**
 * The grants of an engine's record the confirmation gate reads (`EngineGrants` in `./claim-grants.ts`): whether its
 * register row reviewed the grammar it declares, and the grant of each claim that loosens the gate for that grammar.
 */
export type GateGrants = Pick<EngineGrants, "reviewedGrammar" | "readsSqlText" | "confirmExemptForms" | "decidesAlone">;

/**
 * Whether `row`'s reader names an operation the row asks about in `statement`, handed as it was written: true where
 * the reader cannot tell what would run (`undefined`), false where it names none of the row's operations, and false
 * for no row.
 */
export function rowNamesAsked(row: DestructiveVocabulary | null, statement: string): boolean {
  if (row === null) return false;
  const named = row.read(statement);
  if (named === undefined) return true;
  return named.some((name) => row.operations.has(name));
}

/**
 * Whether `row` is the gate's whole answer: the row claims it (`decidesAlone`) and `grants`, the engine's record's
 * grants, grant that claim. A claim the grants leave out is read as if the row had not made it, so the gate reads the
 * text as SQL and reads the row beside it. False for no row.
 */
export function rowDecidesAlone(row: DestructiveVocabulary | null, grants: GateGrants): boolean {
  return row !== null && row.decidesAlone && grants.decidesAlone;
}

/**
 * What `row` asks the person to type before `statement` runs, or undefined where the row asks nothing typed, or for
 * no row (#1089, section 5.5). The text reaches the row as it was written.
 */
export function rowTypedAsk(row: DestructiveVocabulary | null, statement: string): TypedConfirmationAsk | undefined {
  return row?.typedConfirmation?.(statement);
}

/** The console text bound `row` states, in UTF-8 bytes, or undefined where it states none, and for no row. */
export function rowTextByteLimit(row: DestructiveVocabulary | null): number | undefined {
  return row?.maxTextBytes;
}

/**
 * The UTF-8 length of a text, counted without encoding it: a surrogate pair is one code point of four bytes, and a
 * lone surrogate counts three, as `TextEncoder` and `Buffer.byteLength` write it as U+FFFD.
 */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) {
      bytes += 1;
    } else if (unit < 0x800) {
      bytes += 2;
    } else if (unit >= 0xd800 && unit <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** The sentence a text over `limit` bytes is refused with, naming its size and the bound and never quoting it. */
export function consoleTextOverLimit(text: string, limit: number): string | undefined {
  const bytes = utf8Bytes(text);
  if (bytes <= limit) return undefined;
  return `The statement is ${bytes} bytes in UTF-8, over the ${limit}-byte limit for this connection type. Shorten it to run it.`;
}

/**
 * Why `row` refuses `text`, or undefined to send it: the row's text bound first, so the row's own verdict never reads
 * an oversize text, then the row's `refuse`. Undefined for no row, and for a row that states neither.
 */
export function rowRefusal(row: DestructiveVocabulary | null, text: string): string | undefined {
  if (row === null) return undefined;
  if (row.maxTextBytes !== undefined) {
    const over = consoleTextOverLimit(text, row.maxTextBytes);
    if (over !== undefined) return over;
  }
  return row.refuse?.(text);
}
