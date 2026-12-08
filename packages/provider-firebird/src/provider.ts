/**
 * Firebird's provider implementation: Firebird SQL over node-firebird, served from ./session.
 *
 * COMPOSITION AND DELEGATION ONLY. The session holds the pool, the statements and their result sources; the
 * connection's reading and the dial's address are ./connection; the driver's shape is ./driver; the error kinds are
 * ./errors. What stays here is the SDK's side of each call: which session method answers it, and its answer in the
 * contract's shapes.
 *
 * THE DRIVER IS REACHED LAZILY. The open reaches the session by one literal `import("./session")`, the only way the
 * record reaches the session and the driver, so importing the package's entry loads no driver (the boot budget rule
 * G10; build-steps.mjs holds it on the bundle, and tests/unit/seam-guard.test.ts on the sources).
 *
 * THE OPEN. The session reads the connection, refuses an open handed no socket egress service before anything is
 * dialled, resolves the host through the service, and attaches once to prove the server reachable and the credentials
 * accepted, reading the server's version. The engine user it answers is the user the connection signs in as.
 *
 * THE PAGE. The session never rewrites a statement: it pages the statement's cursor, skipping the page's offset and
 * answering at most its limit, so `pageApplied` is true exactly where the statement opened a cursor, and the manifest
 * states the session's own paging (`sqlText.readQueryForms.sessionPaging`) and no host paging.
 *
 * `close` closes every attachment of the session's pool. `health` reaches the engine by reading its version, and
 * answers no measure of its own: Firebird's monitoring tables are read by no panel of this package.
 */
import {
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type OpenAnswer,
  type OpenContext,
  type ProviderImpl,
} from "@libredb/provider-sdk/calls";
import { toThrown } from "./errors";
import type { FirebirdSession } from "./session";

/** What the health answer says where a measure is not read. */
export const NOT_MEASURED = "N/A";

async function open(ctx: OpenContext): Promise<OpenAnswer<FirebirdSession>> {
  try {
    const { FirebirdSession } = await import("./session");
    const { session, serverVersion } = await FirebirdSession.open(ctx);
    const user = ctx.connection.user;
    return {
      handle: session,
      serverVersion,
      ...(typeof user === "string" && user.trim() !== "" ? { engineUser: user.trim() } : {}),
    };
  } catch (error) {
    throw toThrown(error);
  }
}

async function execute(session: FirebirdSession, request: ExecuteRequest): Promise<ExecuteAnswer> {
  const started = performance.now();
  try {
    const { source, pageApplied } = await session.run(request.statement, request.params ?? [], request.page);
    return {
      results: [source],
      warnings: [],
      executionTimeMs: Math.round(performance.now() - started),
      pageApplied,
    };
  } catch (error) {
    throw toThrown(error);
  }
}

async function health(session: FirebirdSession): Promise<HealthInfo> {
  try {
    await session.serverVersion();
    return { databaseSize: NOT_MEASURED, cacheHitRatio: NOT_MEASURED, slowQueries: [], activeSessions: [] };
  } catch (error) {
    throw toThrown(error);
  }
}

async function close(session: FirebirdSession): Promise<void> {
  try {
    await session.close();
  } catch (error) {
    throw toThrown(error);
  }
}

/** The implementation the package's record serves. */
export const firebirdProviderImpl: ProviderImpl<FirebirdSession> = {
  open,
  close,
  health,
  console: { execute },
};
