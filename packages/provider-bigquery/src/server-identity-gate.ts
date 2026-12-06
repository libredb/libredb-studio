/**
 * The one rule for the server's own cloud identity: a connection may use it only when it is server-written (the open's
 * policy says it is `managed`, an operator's seed, and not a seed-file row read in literal mode) and the operator's
 * opt-in is exactly "true". `managed` alone does not say the server side wrote the credential text: a seed file read in
 * literal mode (SEED_LITERAL_VALUES) is written by a platform from data its users control, and the host states it as
 * `literalSeedFile`. The gate carries its opt-in variable and its three refusal sentences; nothing here reads more of
 * the environment than that one variable.
 *
 * A copy of Studio's gate (src/lib/db/auth/server-identity-gate.ts at 99045ca7a), since the package imports nothing of
 * Studio's: it reads the two flags of the open's policy (`OpenPolicy.managed`, `OpenPolicy.literalSeedFile`) where
 * Studio's read the connection record and its literal-mode marker.
 */
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./errors";

/** The environment as a value: the caller decides whether it is a snapshot or read at each call. */
export type AuthEnv = Readonly<Record<string, string | undefined>>;

/** The opt-in: an environment variable whose name ends in _SERVER_CREDENTIALS, and its three refusals. */
export interface ServerIdentityGate {
  readonly optIn: `${string}_SERVER_CREDENTIALS`;
  /** Raised when the connection is not managed. */
  readonly unmanaged: string;
  /** Raised when the connection is managed and is a seed-file row read in literal mode. */
  readonly literalSeedFile: string;
  /** Raised when the connection is server-written and env[optIn] is not exactly "true". */
  readonly withoutOptIn: string;
}

/** What the gate reads of an open: its policy's managed flag and literal-mode flag. */
export type ServerIdentityRecord = Pick<OpenPolicy, "managed" | "literalSeedFile">;

/** Managed exactly true, and not a seed-file row read in literal mode. */
export function isServerWritten(connection: ServerIdentityRecord): boolean {
  return connection.managed === true && connection.literalSeedFile !== true;
}

/**
 * Admits only when isServerWritten(connection) and env[optIn] is exactly "true". Throws DatabaseConfigError(unmanaged)
 * when managed is not exactly true, DatabaseConfigError(literalSeedFile) when the row was read in literal mode, then
 * DatabaseConfigError(withoutOptIn); reads nothing of the environment but env[optIn], and that only last.
 */
export function admitServerIdentity(gate: ServerIdentityGate, connection: ServerIdentityRecord, env: AuthEnv): void {
  if (!isServerWritten(connection)) {
    throw new DatabaseConfigError(connection.managed === true ? gate.literalSeedFile : gate.unmanaged);
  }
  if (env[gate.optIn] !== "true") throw new DatabaseConfigError(gate.withoutOptIn);
}
