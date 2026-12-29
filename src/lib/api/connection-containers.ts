import { objectTreeWithinCall } from "@/lib/api/object-tree";
import { type OneShotWithin, withOneShotSession } from "@/lib/api/one-shot-session";
import { isPackageFailure, packageFailureAnswer } from "@/lib/api/package-errors";
import { entryTreeTarget } from "@/lib/api/session-target";
import { catalogServerLevel } from "@/lib/db/catalog-scope";
import { composeConnection, composeFormEntry } from "@/lib/db/connection-compose";
import { DatabaseConfigError, markNotSent, waitedSeconds } from "@/lib/db/errors";
import { connectionTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { EditorExecutionContext } from "@/lib/db/types";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";

/** What the request that lists the names hands the read. */
export interface ContainersRequest {
  /** The label every log line carries. */
  readonly route: string;
  /** The request's signal: a person who left ends the listing. */
  readonly caller: AbortSignal;
  /**
   * Set true when the failure this rejects with was logged already, as the provider package's (`isPackageFailure`), so
   * a caller that logs the failures it answers writes no second line.
   */
  readonly failure: { logged: boolean };
  /** When the budget starts; the call's own time where it is left out. */
  readonly now?: number;
}

/** The sentence of a listing its engine's connect budget of `budgetMs` ended. */
function listingDeadlineSentence(budgetMs: number): string {
  return `The server did not list its names within ${waitedSeconds(budgetMs)}: check the address, the port, the network path and that the server is running.`;
}

/** The refusal of a connection whose engine has no names to offer for it, not-sent. */
function noListRefusal(engine: EngineRecord): DatabaseConfigError {
  const refused = new DatabaseConfigError(`${engine.displayName} offers no list of names for this connection.`);
  markNotSent(refused);
  return refused;
}

/** `connection` without its field `field`. */
function withoutField(connection: EngineConnection, field: string): EngineConnection {
  const copy: Record<string, unknown> = { ...connection };
  delete copy[field];
  return copy as unknown as EngineConnection;
}

/**
 * The connection the names are read on, and whether it opens the server's own session: `connection` as typed, or, where
 * the engine states a server level, a copy without that level's field, once its record grants the level for the copy
 * (`catalogServerLevel`): one that names its database in another field of the level opens that database alone, so it
 * has no list.
 *
 * @throws {DatabaseConfigError} Not-sent, where the engine states no container field, or a server level its record does
 *   not grant for this connection.
 */
function listedOn(
  connection: EngineConnection,
  engine: EngineRecord,
): { readonly connection: EngineConnection; readonly serverLevel?: true } {
  if (composeFormEntry(engine.client.connection.form).dialog.containerField === null) throw noListRefusal(engine);
  const { serverLevel } = composeConnection(engine.declaration.connection);
  if (serverLevel === null) return { connection };
  const copy = withoutField(connection, serverLevel.field);
  if (catalogServerLevel(engine, copy) === null) throw noListRefusal(engine);
  return { connection: copy, serverLevel: true };
}

/**
 * The names the container field of `connection`'s engine can take (`connection.dialog.containerField` of its
 * declaration), a server's databases on most engines: `connection` is opened once, the top of its object tree is read
 * with one call and the session is closed, inside the frame Test Connection runs in (`withOneShotSession`,
 * ./one-shot-session), which holds the field rules, the open checks, the SSH tunnel, the open under `execution`, its
 * failure's answer and the close. The open and the listing share the engine's connect budget.
 *
 * The connection is opened as typed (`listedOn` states the one exception), and the names are answered as the package
 * gave them, in its order. Nothing is cached.
 *
 * A listing that fails is answered by `packageFailureAnswer` (./package-errors), which logs a package's failure once.
 *
 * @throws {DatabaseConfigError} Not-sent, when the engine offers no names for this connection, or when a field rule or
 *   an open check refuses it.
 * @throws {ConnectionError} When the open failed or the budget ended the run.
 * @throws {QueryCancelledError} When `request.caller` aborted before the names were read.
 */
export async function connectionContainers(
  connection: EngineConnection,
  engine: EngineRecord,
  execution: EditorExecutionContext,
  request: ContainersRequest,
): Promise<{ readonly containers: readonly string[] }> {
  const { route, caller, failure, now } = request;
  const listed = listedOn(connection, engine);
  const scrub = connectionTextScrub(connection, undefined, "any");
  const list = async (
    opened: OpenedPackageSession,
    effective: EngineConnection,
    { deadline, expired }: OneShotWithin,
  ): Promise<{ readonly containers: readonly string[] }> => {
    // The session is in no cache, so the entry its target reads is a value of its own.
    const target = entryTreeTarget({ opened, engine, lastUsed: Date.now(), running: 0 }, effective);
    // Built outside the `try` below: a host core not yet installed throws here by name, never as the package's failure.
    const tree = objectTreeWithinCall(target, { deadline, caller, timeRefusal: expired, route });
    try {
      const containers = await tree.listContainers();
      return { containers: containers.map(({ path }) => path[0]) };
    } catch (error) {
      failure.logged = isPackageFailure(error);
      throw packageFailureAnswer(engine, "tree read", error, scrub, route);
    }
  };
  return await withOneShotSession(
    listed.connection,
    engine,
    execution,
    {
      route,
      failure,
      deadlineSentence: listingDeadlineSentence,
      closeWarning: "The session that listed a typed connection's names did not close",
      now,
      serverLevel: listed.serverLevel,
    },
    list,
  );
}
