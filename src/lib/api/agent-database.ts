/** The database a request of the agent is about: what its body names, and the admission of one of a whole server. */
import { openWithinBudget } from "@/lib/api/editor-query";
import { editorExecutionContext } from "@/lib/api/execution-context";
import type { UserPayload } from "@/lib/auth";
import { catalogServerLevel, catalogSessionConnection } from "@/lib/db/catalog-scope";
import { admitCatalog } from "@/lib/db/factory";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { packageConnectBudget } from "@/lib/provider-host/open-context";

interface Refusal {
  readonly refusal: string;
}

/** The connection a body names, and its database where it names one, or why the request is refused. */
export function requestedDatabase(
  body: Record<string, unknown>,
): { readonly connectionId: string; readonly catalog: string | undefined } | Refusal {
  const { connection, connectionId, catalog } = body;
  if (connection !== undefined) {
    return {
      refusal: "A question needs a connectionId the server can resolve; an inline connection cannot be read again",
    };
  }
  if (typeof connectionId !== "string" || connectionId.trim().length === 0) {
    return { refusal: "connectionId must be a non-empty string" };
  }
  if (catalog !== undefined && (typeof catalog !== "string" || catalog.trim().length === 0)) {
    return { refusal: "catalog must be a non-empty string when provided" };
  }
  return { connectionId, catalog };
}

/**
 * The connection the agent reads through: the one naming `catalog` on a server-level connection, else its own.
 *
 * ON A SERVER-LEVEL CONNECTION A RUN READS ONE DATABASE (#1530), named in `catalog` and decided here, once: the
 * connection itself names none, and a run that walked every database on the server to ground itself would open a session
 * in each. Required exactly where the connection serves catalog sessions (`catalogServerLevel`: its record grants the
 * server level, and it leaves the level's field empty and names no connection string), and refused on every other
 * connection. The catalog is admitted on the server session's listing (`admitCatalog`) before the run exists, so a
 * database the connection cannot open (one the package's listing leaves out, a template among them) is refused here
 * rather than after the run's first drive. The admission waits within the engine's connect budget and the request's own
 * signal: a client that leaves is answered 499 at once and an open past the budget 504, both not-sent, and no run is
 * opened.
 */
export async function admitAgentDatabase({
  session,
  connection,
  engine,
  catalog,
  caller,
}: {
  readonly session: UserPayload;
  readonly connection: EngineConnection;
  readonly engine: EngineRecord;
  readonly catalog: string | undefined;
  readonly caller: AbortSignal;
}): Promise<{ readonly connection: EngineConnection } | Refusal> {
  const serverLevel = catalogServerLevel(engine, connection);
  if (catalog === undefined) {
    if (serverLevel === null) return { connection };
    return {
      refusal: "This connection reaches every database on its server: name the database the question reads in catalog",
    };
  }
  if (serverLevel === null) {
    return {
      refusal: "catalog names a database only on a connection that reaches a whole server, and this one names its own",
    };
  }
  const execution = editorExecutionContext(session, connection);
  await openWithinBudget(caller, packageConnectBudget(engine), (wait) =>
    admitCatalog(connection, engine, execution, catalog, wait),
  );
  return { connection: catalogSessionConnection(serverLevel, connection, catalog) };
}
