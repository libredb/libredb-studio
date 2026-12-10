/**
 * The mapping of a MongoDB driver error onto the package's error kinds: Studio's `mapDatabaseError`
 * (src/lib/db/map-database-error.ts at 99045ca7a) as the legacy provider reached it for MongoDB, read with the driver's
 * row of this package (`MONGODB_DRIVER_ERRORS` in driver-errors.ts) alone, so a ported module that mapped a failure
 * through Studio's mapper maps it through this one and answers the same kind in the same words.
 *
 * WHAT IS LEFT OUT. Studio's mapper reads every driver's row; the rows of the SQL drivers read fields a MongoDB driver
 * error does not carry (a SQLSTATE string, MySQL's `errno`, SQL Server's `number`), and MongoDB's row states no
 * configuration refusal, missing database, statement fault, timeout, cancellation or late reading, so the branches
 * those rows alone answer are not copied: on a MongoDB error they answered nothing.
 */
import type { DriverErrorFields } from "@libredb/provider-sdk/errors";
import { MONGODB_DRIVER_ERRORS } from "./driver-errors";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseError,
  PermissionDeniedError,
  PoolExhaustedError,
  QueryCancelledError,
  TimeoutError,
  isDatabaseError,
} from "./kinds";

/** The words of a refused credential, read only in an error that carries no code. */
const CREDENTIAL_WORDS = ["password", "authentication", "access denied"];

/** The words of a cancelled statement any driver may use. */
const CANCELLED_WORDS = ["query was cancelled", "kill query"];

/** Studio's mapper named the engine by its type id in the two sentences that name it; the package keeps the words. */
const ENGINE = "mongodb";

/**
 * Whether the driver's code fields say the server refused the caller, and how: a refusal, `null` when the code names
 * neither, and `undefined` when the error carries no code the row reads. Only the last is read by its words.
 */
function accessRefusalOf(error: Error): "privilege" | "credential" | null | undefined {
  const fields = error as DriverErrorFields;
  const refusal = MONGODB_DRIVER_ERRORS.accessRefusal(fields);
  if (refusal !== undefined) return refusal;
  return MONGODB_DRIVER_ERRORS.carriesCode(fields) ? null : undefined;
}

/** A driver failure as the package's error of its kind; a package database error passes through unchanged. */
export function mapMongoError(error: unknown): DatabaseError {
  if (isDatabaseError(error)) return error;
  if (!(error instanceof Error)) return new DatabaseError(String(error));
  const message = error.message.toLowerCase();

  if (
    message.includes("econnrefused") ||
    message.includes("connection refused") ||
    message.includes("connect etimedout") ||
    message.includes("getaddrinfo")
  ) {
    return new ConnectionError(`Failed to connect to ${ENGINE} database: ${error.message}`);
  }

  const refusal = accessRefusalOf(error);
  if (refusal === "privilege" || (refusal === undefined && message.includes("permission denied"))) {
    return new PermissionDeniedError(`Permission denied: ${error.message}`);
  }
  if (refusal === "credential" || (refusal === undefined && CREDENTIAL_WORDS.some((word) => message.includes(word)))) {
    return new AuthenticationError(`Authentication failed: ${error.message}`);
  }

  if (CANCELLED_WORDS.some((word) => message.includes(word))) {
    return new QueryCancelledError("Query was cancelled");
  }

  if (message.includes("timeout") || message.includes("timed out")) {
    return new TimeoutError(`Query timeout: ${error.message}`);
  }

  if (message.includes("pool") || message.includes("too many connections")) {
    return new PoolExhaustedError(`Connection pool error: ${error.message}`);
  }

  return new DatabaseError(error.message);
}
