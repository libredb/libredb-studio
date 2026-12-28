import {
  CONFIRMATION_TEXT_MAX_BYTES,
  type ConfirmationConnection,
  type ConfirmationReading,
} from "@libredb/provider-sdk/calls";
import type { ComposedStatementLanguageData, ConsoleData } from "@libredb/provider-sdk/manifest";
import { admitted } from "@/lib/db/admitted";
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
 * data its declaration states, else none. Both composers of the server's engine records call it, so a record holds its row (`EngineRecord` in
 * `./server-catalog.ts`), and the browser's gate compiles its own copy from the engine's catalog entry. A language
 * whose reader is its package's own (`package-function`) is read by that reader on the server only: the server's
 * composer hands the row the bound reader, and the browser, which holds no package code, compiles a row that cannot
 * tell what any text runs, so its gate asks about every statement and the server gives the verdict: Studio's run gate,
 * or, for the published library's embedded workspace, its host's server through `readStatementVerdict`. This
 * module imports types, the SDK's bound of a confirmation reader's text and core's engine-neutral `console-route`
 * reader (`./console-route-reader.ts`) only, and names no engine and no language, so the gate reads every engine's row
 * through the same steps, in the browser and on the server.
 */

/**
 * A package's confirmation reader as the server's composer binds it: handed a statement's text and, when supplied,
 * the sanitized connection context (`ConfirmationConnection`), it answers the reading Studio holds to its form, every
 * failure of the package's function read as `unreadable` (`readPackageConfirmation` in
 * src/lib/provider-host/package-functions.ts).
 */
export type PackageConfirmationReader = (text: string, connection?: ConfirmationConnection) => ConfirmationReading;

/**
 * The confirmation part of statement language data as composed (`composeStatementLanguageData` in the SDK), each claim
 * the data leaves out at its none: the one member a row is compiled from.
 */
type ConfirmationPart = Pick<ComposedStatementLanguageData, "confirmation">;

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

/**
 * A reader's functions: what it names of a text and, where it states them, what it asks the person to type, why it
 * refuses a text, and that the server's run gate reads that refusal.
 */
interface CompiledReader {
  readonly read: OperationReader;
  readonly typedConfirmation?: (text: string, connection?: ConfirmationConnection) => TypedConfirmationAsk | undefined;
  readonly refuse?: (text: string, connection?: ConfirmationConnection) => string | undefined;
  readonly refusesOnServer?: true;
}

/** The reading of a text no package reader is handed: Studio cannot tell what it runs, so the gate asks. */
const UNREADABLE: ConfirmationReading = Object.freeze({ kind: "unreadable" });

/**
 * A deterministic, collision-safe key for a confirmation reader's optional connection context: empty text when absent,
 * otherwise a JSON tuple of `readOnly`, optional own `seedId`, sorted own defined `fields` (preserving value types,
 * `-0` vs `0`, and list order), and `withheld` (preserving order and duplicates). Never keys on a connection's id or
 * object identity.
 */
function confirmationConnectionKey(connection: ConfirmationConnection | undefined): string {
  if (connection === undefined) return "";
  const fields = Object.keys(connection.fields)
    .sort()
    .flatMap((name) => {
      const value = connection.fields[name];
      if (value === undefined) return [];
      const encoded = Array.isArray(value) ? ["a", ...value] : Object.is(value, -0) ? ["-0"] : ["v", value];
      return [[name, encoded]];
    });
  const seedId = Object.hasOwn(connection, "seedId") && connection.seedId !== undefined ? [connection.seedId] : null;
  return JSON.stringify([connection.readOnly, seedId, fields, [...connection.withheld]]);
}

/**
 * The reader of a `package-function` language over `packageReader`, the package's confirmation reader as the server's
 * composer binds it: each of the row's readers reads one reading of a text and optional connection context, `read` its
 * operations (none where it is unreadable or a refusal, so the gate asks about it), `typedConfirmation` its typed ask,
 * and `refuse` its refusal's sentence, which the server's run gate reads (`refusesOnServer`).
 *
 * The reader is handed a text only where its UTF-8 length is at most `maxTextBytes`, the language's declared bound,
 * and at most `CONFIRMATION_TEXT_MAX_BYTES`, the SDK's ceiling, which bounds the one call no worker or timeout bounds; a
 * longer text is read as unreadable, so the gate asks and nothing is typed or refused by the reader. Because the bound
 * is here, no caller's order (a route that reads its own text bound after the gate) can hand the reader a longer text.
 *
 * The three readers of one verdict share one call: the last text and sanitized connection key the row read, for any
 * caller, and its reading are kept, and an equal text and connection key are answered from them, so `read`,
 * `typedConfirmation` and `refuse` of one statement call the reader once and log one failure, and the same statement
 * and connection read again at once are not read twice. Because the key includes whether a connection was handed and
 * every member handed (`readOnly`, `seedId`, `fields`, `withheld`), never a connection id, editing a connection or
 * reading for another connection or without context calls the reader again. A miss calls the reader again, so no
 * answer depends on what was kept.
 */
function packageFunctionReader(maxTextBytes: number | null, packageReader: PackageConfirmationReader): CompiledReader {
  const bound =
    maxTextBytes === null ? CONFIRMATION_TEXT_MAX_BYTES : Math.min(maxTextBytes, CONFIRMATION_TEXT_MAX_BYTES);
  let last: { readonly text: string; readonly connectionKey: string; readonly reading: ConfirmationReading } | null =
    null;
  const readingOf = (text: string, connection?: ConfirmationConnection): ConfirmationReading => {
    const connectionKey = confirmationConnectionKey(connection);
    if (last !== null && last.text === text && last.connectionKey === connectionKey) return last.reading;
    // Every UTF-16 code unit encodes to at least one byte, so a longer text is past the bound uncounted.
    const handed = text.length <= bound && utf8Bytes(text) <= bound;
    const reading = handed
      ? connection === undefined
        ? packageReader(text)
        : packageReader(text, connection)
      : UNREADABLE;
    last = { text, connectionKey, reading };
    return reading;
  };
  return {
    read: (text, connection) => {
      const reading = readingOf(text, connection);
      return reading.kind === "operations" ? reading.operations : undefined;
    },
    typedConfirmation: (text, connection) => {
      const reading = readingOf(text, connection);
      return reading.kind === "operations" ? reading.typed : undefined;
    },
    refuse: (text, connection) => {
      const reading = readingOf(text, connection);
      return reading.kind === "refusal" ? reading.sentence : undefined;
    },
    refusesOnServer: true,
  };
}

/**
 * The reader of the kind the confirmation part `confirmation` of engine `engine` names (`OperationReaderKind` of the
 * manifest schema), stating `console`, with `packageReader` the package's bound confirmation reader or null:
 * - `names-no-operation` reads a request language whose statements name no operation, so it names none for any text
 *   and reads no console;
 * - `console-route` reads the console the engine states as data (`consoleRouteReader`), naming the class of the route
 *   a text matches and refusing a text its grammar refuses with the grammar's sentence;
 * - `package-function` reads with the package's own reader where the server's composer binds one
 *   (`packageFunctionReader`); with none, in the browser or for an engine whose register row did not review the
 *   language data, it cannot tell what any text runs: it names nothing, so the gate asks about every statement, and it
 *   asks nothing typed and refuses nothing.
 *
 * @throws {Error} Naming the engine, a host defect, for `console-route` with no console: admission refuses that
 * declaration (`console-route-without-console`). Naming the engine and the kind, for a package reader handed for a
 * kind other than `package-function`: only the server's composer binds one, for that kind alone. Naming the engine and
 * the kind, for a kind core does not hold: the manifest schema's enum holds only these kinds, so an admitted
 * declaration never names another.
 */
function readerOf(
  engine: string,
  confirmation: ConfirmationPart["confirmation"],
  console: StatedConsole | null,
  packageReader: PackageConfirmationReader | null,
): CompiledReader {
  const { reader } = confirmation;
  if (packageReader !== null && reader !== "package-function") {
    throw new Error(
      `The engine ${JSON.stringify(engine)} is handed a package confirmation reader for the operation reader kind ${JSON.stringify(reader)}: a host defect, since only the package-function reader is bound to one.`,
    );
  }
  switch (reader) {
    case "names-no-operation":
      return { read: () => [] };
    case "console-route": {
      const stated = admitted(
        console,
        "console-route-without-console",
        `The engine ${JSON.stringify(engine)}'s console-route reader`,
      );
      return consoleRouteReader(stated.monacoId, stated.data);
    }
    case "package-function":
      return packageReader === null
        ? { read: () => undefined }
        : packageFunctionReader(confirmation.maxTextBytes, packageReader);
    default:
      throw new Error(
        `The engine ${JSON.stringify(engine)} declares the operation reader kind ${JSON.stringify(reader)}, which core does not hold: a host defect, since admission validates the kind against the manifest schema.`,
      );
  }
}

/**
 * The row compiled from statement language data `data` engine `engine` declares beside `console`, with `packageReader`
 * its package's bound confirmation reader or null: its operations as a frozen set, the reader of the kind it names
 * (`readerOf`) with that reader's typed ask, refusal and server refusal where it states them, its decides-alone claim as
 * composed, `safetyAnalysis: false` only where the composed data reads false, the data's none whether it states false
 * or leaves the claim out, since the row's shape reads an absent key as sending, and `maxTextBytes` only where it states
 * a bound. Only a package's own reader states a typed ask, which the
 * data itself cannot state. A frozen `Set` still answers `add`: its type is `ReadonlySet` and no reader writes it.
 *
 * @throws {Error} `readerOf`'s host defects.
 */
function compiledRow(
  engine: string,
  data: ConfirmationPart,
  console: StatedConsole | null,
  packageReader: PackageConfirmationReader | null,
): DestructiveVocabulary {
  const { operations, decidesAlone, safetyAnalysis, maxTextBytes } = data.confirmation;
  const { read, typedConfirmation, refuse, refusesOnServer } = readerOf(
    engine,
    data.confirmation,
    console,
    packageReader,
  );
  return Object.freeze({
    operations: Object.freeze(new Set(operations)),
    read,
    ...(typedConfirmation === undefined ? {} : { typedConfirmation }),
    ...(refuse === undefined ? {} : { refuse }),
    ...(refusesOnServer === undefined ? {} : { refusesOnServer }),
    decidesAlone,
    ...(safetyAnalysis ? {} : { safetyAnalysis: false as const }),
    ...(maxTextBytes === null ? {} : { maxTextBytes }),
  });
}

/**
 * Engine `engine`'s statement language row: the row compiled from `declared`, the confirmation part of the statement
 * language data its declaration states, with `console`, the console the same declaration states as data or null
 * (`statedConsole`), and `packageReader`, its package's bound confirmation reader or null, where that is not null; else
 * null, where the engine's statements are SQL or it states no SQL text.
 *
 * The package composer hands its declaration's console and, for a `package-function` language whose register row
 * reviewed its data, the package's reader; the browser's gate, the confirmation part and the console the engine's
 * catalog entry carries and no package reader (`engineStatementLanguageRow` in `./destructive-commands.ts`). What the
 * row's claims count for is the engine's grants (`rowDecidesAlone`).
 *
 * @throws {Error} `readerOf`'s host defects.
 */
export function statementLanguageRow(
  engine: string,
  declared: ConfirmationPart | null,
  console: StatedConsole | null,
  packageReader: PackageConfirmationReader | null,
): DestructiveVocabulary | null {
  return declared === null ? null : compiledRow(engine, declared, console, packageReader);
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
export function rowNamesAsked(
  row: DestructiveVocabulary | null,
  statement: string,
  connection?: ConfirmationConnection,
): boolean {
  if (row === null) return false;
  const named = connection === undefined ? row.read(statement) : row.read(statement, connection);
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
export function rowTypedAsk(
  row: DestructiveVocabulary | null,
  statement: string,
  connection?: ConfirmationConnection,
): TypedConfirmationAsk | undefined {
  if (row?.typedConfirmation === undefined) return undefined;
  return connection === undefined ? row.typedConfirmation(statement) : row.typedConfirmation(statement, connection);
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
export function rowRefusal(
  row: DestructiveVocabulary | null,
  text: string,
  connection?: ConfirmationConnection,
): string | undefined {
  if (row === null) return undefined;
  if (row.maxTextBytes !== undefined) {
    const over = consoleTextOverLimit(text, row.maxTextBytes);
    if (over !== undefined) return over;
  }
  if (row.refuse === undefined) return undefined;
  return connection === undefined ? row.refuse(text) : row.refuse(text, connection);
}
