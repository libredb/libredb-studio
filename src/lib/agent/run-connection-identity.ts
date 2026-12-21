import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { SeedConnectionError } from "@/lib/seed/resolve-connection";
import { isOwnConnectionId } from "@/lib/own-connections/vocabulary";
import { connectionIdentity } from "./context-snapshot";

/** The answer to a drive or a hand-over whose own: connection no longer addresses what its run started on. */
export const CONNECTION_CHANGED_MESSAGE =
  "This run's connection was changed while the run was open: its address, its login or its connection string is not the one the run started on. Start a new run on the connection as it is now.";

/**
 * A run on a user's own connection whose connection was changed while the run was open (#3632): answered 409, since
 * the request is well formed and the caller entitled to the run, and recorded as `connection-changed`.
 */
export class RunConnectionChangedError extends SeedConnectionError {
  constructor() {
    super(CONNECTION_CHANGED_MESSAGE, 409);
    this.name = "RunConnectionChangedError";
  }
}

/**
 * For an own: run, refuses a connection whose identity differs from the one recorded at start; a seed run is not
 * compared.
 *
 * A user's own connection is a store row its owner edits while the run is open, so a drive and a hand-over hold it to
 * the identity the start route recorded (`connectionIdentity`, over the connection the run reads: the catalog session's
 * connection when the run reads a database of a server-level connection). That identity frames the address, the
 * login and the connection string, and no secret field, no name and no colour, so a new password, a rename or a
 * recolour keeps the run going. Its limit: Studio cannot read an engine's connection string engine-neutrally, so the
 * string is compared whole, and a new password inside a connection string stops the run as changed; the sentence names
 * the connection string for that reason. A run recorded with no identity has none to match, so it is refused as
 * changed. An operator's seed connection is changed
 * only by the operator, and its runs follow it, as they always have.
 *
 * @throws RunConnectionChangedError when an own: run's connection is not the one it started on.
 */
export function assertRunConnectionUnchanged(
  run: { readonly connectionId: string; readonly connectionIdentity?: string },
  runConnection: EngineConnection,
  engine: EngineRecord,
): void {
  if (!isOwnConnectionId(run.connectionId)) return;
  if (connectionIdentity(runConnection, engine.connection.agentIdentityFields) !== run.connectionIdentity) {
    throw new RunConnectionChangedError();
  }
}
