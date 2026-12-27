import { NextRequest, NextResponse } from "next/server";
import { connectionContainers } from "@/lib/api/connection-containers";
import { createErrorResponse } from "@/lib/api/errors";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { INVALID_REQUEST_BODY, readJsonObject } from "@/lib/api/json-object-body";
import { guardRoute } from "@/lib/api/require-session";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { isRecord } from "@/lib/is-record";
import { isOwnConnectionId } from "@/lib/own-connections/vocabulary";
import { type ConnectionBody, resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";

const ROUTE = "api/db/connection-containers";

const STORED_CONNECTION_REFUSAL = "Only a connection typed in the dialog can list its server's names.";

/**
 * Whether `body` names a connection the server holds: by a `connectionId`, or by an inline id in the operator's `seed:`
 * or the user's own `own:` namespace, either of which the resolve would answer from its store.
 */
function namesStoredConnection(body: Record<string, unknown>): boolean {
  if (body.connectionId != null) return true;
  const id = isRecord(body.connection) ? body.connection.id : undefined;
  return typeof id === "string" && (id.startsWith("seed:") || isOwnConnectionId(id));
}

/**
 * The names the container field of a connection typed in the dialog can take, a server's databases on most engines, read
 * once on a session opened for it and closed. It holds the guards of `POST /api/db/test-connection`, in its order, and
 * refuses a stored connection besides: the names answered are those of the server the person typed.
 */
export async function POST(req: NextRequest) {
  // Before the body is read: a caller without a session, or past its rate, gets no work done for it.
  const guard = await guardRoute({ route: "POST /api/db/connection-containers", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // Core's scrub of the resolved connection, held out here for the `catch` below: before the connection resolves no
  // provider ran.
  let scrub: ProviderTextScrub | undefined;
  // Whether the failure the `catch` below answers was logged already, as the provider package's.
  const failure = { logged: false };
  try {
    const body = await readJsonObject(req);
    if (body === null) return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    // Before the resolve, which would answer such an id with a server the person did not type.
    if (namesStoredConnection(body)) throw new SeedConnectionError(STORED_CONNECTION_REFUSAL, 400);

    const { connection, engine } = await resolveServedConnection(
      { connection: body.connection as ConnectionBody["connection"] },
      guard.session,
    );
    scrub = connectionTextScrub(connection, undefined, "any");

    return NextResponse.json(
      // The file-access posture is derived from the session's role and the resolved connection, never from the body.
      await connectionContainers(connection, engine, editorExecutionContext(guard.session, connection), {
        route: ROUTE,
        caller: req.signal,
        failure,
      }),
    );
  } catch (error) {
    return createErrorResponse(error, { route: ROUTE, scrub, logged: failure.logged });
  }
}
