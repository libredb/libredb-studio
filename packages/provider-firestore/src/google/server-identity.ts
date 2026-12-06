/**
 * The one rule for the server's own Google identity: a connection may use it only when it is server-written (the open
 * policy's `managed` true and its `literalSeedFile` false) and the operator's opt-in is exactly "true". `managed`
 * alone does not say the server side wrote the credential text: a seed file read in literal mode (SEED_LITERAL_VALUES)
 * is written by a platform from data its users control, and Studio's host marks its rows `literalSeedFile`. The opt-in
 * variable and the three refusal sentences are the caller's; nothing here reads more of the environment than that one
 * variable, and that through the call's declared environment reader.
 *
 * A copy of Studio's server-identity gate (src/lib/db/auth/server-identity-gate.ts at e2f35740b), reading the SDK's
 * open policy in place of Studio's connection record, since the package imports nothing of Studio's.
 */
import type { EnvReader, OpenPolicy } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "../kinds";

/** The operator's opt-in: an environment variable whose name ends in _SERVER_CREDENTIALS, and its three refusals. */
export interface ServerIdentityGate {
  readonly optIn: `${string}_SERVER_CREDENTIALS`;
  /** Raised when the connection is not managed. */
  readonly unmanaged: string;
  /** Raised when the connection is managed and a seed-file row read in literal mode. */
  readonly literalSeedFile: string;
  /** Raised when the connection is server-written and the opt-in is not exactly "true". */
  readonly withoutOptIn: string;
}

/** What the gate reads of the open policy. */
export type ServerIdentityPolicy = Pick<OpenPolicy, "managed" | "literalSeedFile">;

/** Managed, and not a seed-file row read in literal mode. */
export function isServerWritten(policy: ServerIdentityPolicy): boolean {
  return policy.managed && !policy.literalSeedFile;
}

/**
 * Admits only when isServerWritten(policy) and env.get(optIn) is exactly "true". Reads nothing of the environment
 * but the opt-in, and that only last.
 *
 * @throws {DatabaseConfigError} `unmanaged` when the connection is not managed, `literalSeedFile` when it is a
 * seed-file row read in literal mode, then `withoutOptIn`.
 */
export function admitServerIdentity(gate: ServerIdentityGate, policy: ServerIdentityPolicy, env: EnvReader): void {
  if (!isServerWritten(policy)) {
    throw new DatabaseConfigError(policy.managed ? gate.literalSeedFile : gate.unmanaged);
  }
  if (env.get(gate.optIn) !== "true") throw new DatabaseConfigError(gate.withoutOptIn);
}
