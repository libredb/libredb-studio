/**
 * Driver error messages, as drivers spell them, which the matching of a credential's forms is held to
 * (tests/unit/db/server-text-ordinary-text.test.ts).
 */

/** Messages, as drivers spell them, each reaching one branch of the classification or none. */
export const CORPUS_MESSAGES: readonly string[] = [
  "",
  "connect ECONNREFUSED 127.0.0.1:5432",
  "getaddrinfo ENOTFOUND db",
  "permission denied for table orders",
  'password authentication failed for user "app"',
  "Access denied for user 'app'@'%'",
  "Query was cancelled",
  "KILL QUERY was issued",
  "Canceled.",
  "Connection timed out",
  "operation timeout",
  "pool is draining",
  "Too many connections",
  "something else entirely",
];
