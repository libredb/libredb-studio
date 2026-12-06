/**
 * The `database` argument of both tools that take it (#1530). MCP routes no call to a server-level connection's catalog
 * session (src/lib/db/catalog-scope.ts): every call reads the database its connection's session opens, so the argument
 * is refused wherever it is named.
 */
export const DATABASE_ARGUMENT_DESCRIPTION =
  "Not taken: MCP reads a connection only in the database it opens, the one it names or, where it names none, the one its engine opens without a name, so a call that names a database is refused.";

/** A database-choice refusal, in Studio's words rather than the engine's (#1530). */
export class McpDatabaseChoiceError extends Error {}

/** The refusal of a database named on a call. */
const READS_ITS_OWN_DATABASE_TEXT =
  "MCP reads this connection only in the database it opens; call again without database.";

/**
 * The database choice of a provider package's connection, made before its session opens: MCP opens no catalog session
 * (`DATABASE_ARGUMENT_DESCRIPTION`), so its call reads only the database its connection opens, and a call that names
 * one is refused in Studio's words.
 *
 * @throws {McpDatabaseChoiceError} When the call names a database.
 */
export function packageDatabaseChoice(database: string | undefined): void {
  if (database !== undefined) throw new McpDatabaseChoiceError(READS_ITS_OWN_DATABASE_TEXT);
}
