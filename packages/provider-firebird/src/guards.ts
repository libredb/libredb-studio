/**
 * The refusals the session raises after a statement's prepare and before its execute, each from what the prepare
 * described, so a statement is refused before the server runs it and is never rewritten:
 *
 * - `refuseDecfloatColumns`: node-firebird 2.21.0 cannot decode a DECFLOAT value (the server's -804 when the output is
 *   first read), so a result holding a DECFLOAT column is refused naming each such column, its type, and the CAST that
 *   reads it as text. The refusal is raised from the output description, so it never blames another cause of -804.
 * - `refuseZonedParameters`: the driver sends a value bound to a TIMESTAMP WITH TIME ZONE or a TIME WITH TIME ZONE
 *   parameter as the wall time of the machine it runs on, labelled UTC, so a non-null one is refused naming the type
 *   and showing a literal with its zone, which the server reads the zone from; a null is sent. Studio's own edit of
 *   such a column binds nothing (`firebirdBoundEdit` in ./sql-writing).
 * - `refuseTransactionControl`: Firebird runs a COMMIT, a ROLLBACK or a SET TRANSACTION statement on the transaction
 *   the statement is executed in, which is the one Studio holds for it, so one is refused and the editor's transaction
 *   controls are named instead.
 */
import { type FirebirdColumn, STATEMENT_TYPES } from "./driver";
import { QueryError } from "./errors";
import { columnTypeName, SQL_TYPE_CODES as C } from "./values";

/** The words every refusal here opens with. */
const NOT_RUN = "This statement was not run:";

/** A name Firebird reads unquoted: a letter, then letters, digits, `_` and `$`, in upper case. */
const PLAIN_IDENTIFIER = /^[A-Z][A-Z0-9_$]*$/;

/** `name` as Firebird reads it back: as it is where it is plain, otherwise double-quoted with each quote doubled. */
function identifier(name: string): string {
  return PLAIN_IDENTIFIER.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

const DECFLOAT_TYPES = new Set<number>([C.SQL_DEC16, C.SQL_DEC34]);

/**
 * Refuses a result holding a DECFLOAT column.
 *
 * @throws {QueryError} Naming each DECFLOAT column of `output`, its type, and the CAST that reads it as text.
 */
export function refuseDecfloatColumns(output: readonly FirebirdColumn[]): void {
  const decfloat = output.filter((column) => DECFLOAT_TYPES.has(column.type));
  if (decfloat.length === 0) return;
  const named = decfloat.map((column) => `column ${column.alias} is ${columnTypeName(column)}`).join(", ");
  const casts = decfloat.map((column) => `CAST(${identifier(column.alias ?? "")} AS VARCHAR(60))`).join(", ");
  throw new QueryError(
    `${NOT_RUN} node-firebird cannot read a DECFLOAT value, and ${named}. Select ${decfloat.length === 1 ? "it" : "them"} as text instead, with ${casts}.`,
  );
}

/** Each zoned parameter type, by its codes, with a literal of it that states its zone. */
const ZONED_LITERALS: readonly (readonly [ReadonlySet<number>, string])[] = [
  [new Set([C.SQL_TIMESTAMP_TZ, C.SQL_TIMESTAMP_TZ_EX]), "TIMESTAMP '2024-07-15 12:00:00 Europe/Istanbul'"],
  [new Set([C.SQL_TIME_TZ, C.SQL_TIME_TZ_EX]), "TIME '12:00:00 Europe/Istanbul'"],
];

/**
 * Refuses a non-null value bound to a TIMESTAMP WITH TIME ZONE or a TIME WITH TIME ZONE parameter.
 *
 * @throws {QueryError} Naming the first such parameter by its position and type, with a literal that states its zone.
 */
export function refuseZonedParameters(input: readonly FirebirdColumn[], params: readonly unknown[]): void {
  for (const [index, parameter] of input.entries()) {
    const value = params[index];
    if (value === null || value === undefined) continue;
    const zoned = ZONED_LITERALS.find(([types]) => types.has(parameter.type));
    if (zoned === undefined) continue;
    throw new QueryError(
      `${NOT_RUN} node-firebird sends a value bound to a ${columnTypeName(parameter)} parameter as the wall time of the machine it runs on, labelled UTC, so parameter ${index + 1} would have been stored wrong. Write the value as a literal with its zone instead, such as ${zoned[1]}.`,
    );
  }
}

/** The transaction controls by their statement types, each with the words that name it. */
const TRANSACTION_CONTROLS: ReadonlyMap<number, string> = new Map([
  [STATEMENT_TYPES.startTransaction, "SET TRANSACTION"],
  [STATEMENT_TYPES.commit, "COMMIT"],
  [STATEMENT_TYPES.rollback, "ROLLBACK"],
]);

/**
 * Refuses a statement of a transaction control's type.
 *
 * @throws {QueryError} Naming the control and the editor's transaction controls.
 */
export function refuseTransactionControl(type: number): void {
  const words = TRANSACTION_CONTROLS.get(type);
  if (words === undefined) return;
  throw new QueryError(
    `${NOT_RUN} Firebird runs ${words} on the transaction Studio holds for the statement, which would end it behind Studio's back. Use the editor's transaction controls to begin, commit or roll back a transaction.`,
  );
}
