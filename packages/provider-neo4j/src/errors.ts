/**
 * The Neo4j error table (Neo4j provider spec 5.6).
 *
 * The Bolt client has already classified every failure (`GraphClientError.category`, decided by the
 * server's status code where there is one); this table turns each category into the package's failure
 * kind (`kinds.ts`), which Studio answers by its kind. The server's own words follow the provider's, and its
 * status code travels as the `QueryError`'s engine code.
 *
 * A write refused by the READ session is never the server's sentence alone: "Writing in read access mode
 * not allowed" reads as a fault, and the fact the user needs is that the connection is read-only. A
 * statement refused for the user's privileges is not called a write: `Security.Forbidden` answers a read
 * the user may not run, such as `SHOW INDEXES` without `SHOW INDEX`, as well as a write, so it is worded
 * as the privilege refusal it is, with the server's words, which name what was refused.
 */
import type { GraphClientError } from "./client";
import {
  AuthenticationError,
  ConnectionError,
  type Neo4jFailure,
  QueryCancelledError,
  QueryError,
  TimeoutError,
} from "./kinds";

/** A transport failure to the package's failure kind (see the file comment). */
export function mapNeo4jError(error: GraphClientError): Neo4jFailure {
  const message = error.message.trim();
  switch (error.category) {
    case "auth":
      return new AuthenticationError(`Neo4j refused the sign-in: ${message}`);
    case "connection":
      return new ConnectionError(`Neo4j could not be reached: ${message}`);
    case "tls":
      return new ConnectionError(`The TLS connection to Neo4j failed: ${message}`);
    case "timeout":
      return new TimeoutError(`The query did not finish in time: ${message}`);
    case "cancelled":
      return new QueryCancelledError("The query was cancelled.");
    case "access-mode":
      return new QueryError("The server refused a write: Neo4j connections are read-only in this version.", error.code);
    case "forbidden":
      return new QueryError(`The server refused this statement for this user's privileges: ${message}`, error.code);
    case "syntax":
    case "query":
      return new QueryError(error.message, error.code);
  }
}
