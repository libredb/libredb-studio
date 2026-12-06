/** The `database` argument of both tools that take it (#1530). */
export const DATABASE_ARGUMENT_DESCRIPTION =
  "The database to read, required on a connection that reaches every database on its server and refused on one that names its own.";

/** A database-choice refusal, in Studio's words rather than the engine's (#1530). */
export class McpDatabaseChoiceError extends Error {}

/** The refusal of a database named on a connection that reads only its own. */
const READS_ITS_OWN_DATABASE_TEXT = "This connection reads only the database it names; call again without database.";

/**
 * The database choice of a provider package's connection, made before its session opens: a package's session opens no
 * catalog session (clause C-66), so its connection reads only the database it names, and a call that names one is
 * refused in Studio's words.
 *
 * @throws {McpDatabaseChoiceError} When the call names a database.
 */
export function packageDatabaseChoice(database: string | undefined): void {
  if (database !== undefined) throw new McpDatabaseChoiceError(READS_ITS_OWN_DATABASE_TEXT);
}
