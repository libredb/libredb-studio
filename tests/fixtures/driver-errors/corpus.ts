/**
 * The inputs the driver error classification parity test runs through `mapDatabaseError`: every message beside every
 * set of driver code fields, for two providers. `golden-classification.json` holds what the classification answered
 * for each before each driver's rules moved beside its provider, so a move that changes one answer fails. SQL Server's
 * two messages, its four `number` field sets and its `ECANCEL` code left with its rules into its provider package,
 * whose classification test holds their answers, and their entries left the golden file by index. So did MySQL's
 * `Query execution was interrupted` message and its four field sets of an `errno` beside a `sqlState`, the inputs whose
 * answer only MySQL's rules gave; MySQL's other fields stay, answered by the shared words as before. So did Oracle's ten
 * messages and its eight `errorNum` field sets, which its package's classification test holds. Db2's two field sets of
 * an access refusal's SQLCODE, `-1060` beside `08004` and `-30082` alone, left the same way with Db2's rules for its
 * provider package, whose error tests hold their answers. The second provider stays the label `oracle`: the
 * classification writes the label into a message and reads nothing else of it, so each entry the golden file keeps is
 * the answer it recorded before the move.
 */

/** Messages, as drivers spell them, each reaching one branch of the classification or none. */
export const CORPUS_MESSAGES: readonly string[] = [
  "",
  "connect ECONNREFUSED 127.0.0.1:5432",
  "getaddrinfo ENOTFOUND db",
  "permission denied for table orders",
  'password authentication failed for user "app"',
  "Access denied for user 'app'@'%'",
  'syntax error at or near "SELEC"',
  "canceling statement due to statement timeout",
  "canceling statement due to lock timeout",
  "canceling statement due to user request",
  "Query was cancelled",
  "KILL QUERY was issued",
  "Canceled.",
  "Connection timed out",
  "operation timeout",
  'column "x" does not exist',
  'relation "y" does not exist',
  "pool is draining",
  "Too many connections",
  "something else entirely",
];

/** Driver code fields, each as one installed driver puts them on its errors, plus none at all. */
export const CORPUS_FIELDS: readonly Readonly<Record<string, unknown>>[] = [
  {},
  { code: "42601", position: 8 },
  { code: "42P01" },
  { code: "28P01" },
  { code: "42501" },
  { code: "08006" },
  { code: "57014" },
  { code: "40001" },
  { sqlState: "42000", errno: 1064 },
  { errno: 1226 },
  { errno: 1142 },
  { sqlstate: "42704", sqlcode: -204 },
  { code: "ECANCELED" },
  { code: "EPIPE" },
];

/** The providers each input is mapped for: the classification names the provider in some messages. */
export const CORPUS_PROVIDERS = ["postgres", "oracle"] as const;

/** One input: an Error with the message and the fields, and a statement. */
export function corpusError(message: string, fields: Readonly<Record<string, unknown>>): Error {
  return Object.assign(new Error(message), fields);
}

/** What one classification answered, as the golden file stores it. */
export function classificationOf(error: {
  readonly name: string;
  readonly message: string;
  readonly code?: unknown;
  readonly sqlstate?: unknown;
  readonly position?: unknown;
  readonly query?: unknown;
}): readonly unknown[] {
  return [
    error.name,
    error.message,
    error.code ?? null,
    error.sqlstate ?? null,
    error.position ?? null,
    error.query ?? null,
  ];
}
