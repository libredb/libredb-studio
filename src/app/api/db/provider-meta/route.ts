import { NextRequest, NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { recordCapabilities, recordResumesBilledCompute, withSessionRunControls } from "@/lib/db/client-capabilities";
import { assertOpenable } from "@/lib/db/open-check";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { connectionObjectModel, servesCatalogSessions } from "@/lib/db/catalog-scope";
import { servedPackage } from "@/lib/db/server-catalog";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { cachedSessionRunControls } from "@/lib/api/session-run-controls";

export const dynamic = "force-dynamic";

/**
 * Return provider capabilities/labels without opening a live DB connection.
 * Metadata methods are sync and type-driven; connecting would needlessly contend
 * for exclusive file locks (file-addressed engines) and network pools.
 *
 * The connection resolves for any engine the server serves (`resolveServedConnection`), a provider package's, which
 * answers its record's body, `{ engine: { id, displayName }, objectModel, capabilities }`: the object model its declared session holds,
 * composed with each member its declaration leaves out at its absent reading (`composeObjectModel`), null where it states none, with the engine's server level above its levels where the connection serves catalog sessions
 * (`connectionObjectModel` in src/lib/db/catalog-scope.ts), and the capabilities `recordCapabilities` composes from its record,
 * that model and its session's declared calls and maintenance: its cancel, transaction and object tree offers and its
 * maintenance controls as the session states them, Format withheld from an SQL engine whose SQL text the browser is
 * not served, and every other member its record does not state at the value its absence reads as, with the
 * labels its presentation declares and none where it declares none (docs/providers/CONTRACT.md, clauses C-107 and
 * C-119): a `labels` member only where the record's presentation states labels. Where the record's billed compute names
 * the connection (`recordResumesBilledCompute`), the capabilities state `resumesBilledCompute: true`, read from the
 * connection's own fields and host, so the browser sends it no background check. Where the connection serves catalog
 * sessions (`servesCatalogSessions`: its record grants the server level, and it leaves the level's field empty and
 * names no connection string), the capabilities state `catalogSessions: true`, so the browser draws its databases and names one with each
 * request. That body is read without opening a session, after
 * core's open check refuses by name, not-sent, a connection it could never open.
 * Where the editor cache already holds the connection's editor session under the caller's own key, the body answers
 * that session's run controls over the declared ones (`cachedSessionRunControls`, laid over them by
 * `withSessionRunControls`), its cancel offer, its blocking claim and the plan its open stated, and states
 * `runControls: "session"`; otherwise the declared calls answer and it states `runControls:
 * "declared"`, so the browser knows whether to ask again once a run opened the session. The browser reads a package's engine,
 * its client facts and the grants it reads, from `GET /api/engines` (src/app/api/engines/route.ts), not from this body.
 */
export async function POST(req: NextRequest) {
  // Moved ahead of body parsing: an unauthenticated caller no longer gets a body parsed on its
  // behalf, and the rate limiter sees the request before any work is done for it.
  const guard = await guardRoute({ route: "POST /api/db/provider-meta", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // Core's scrub of the resolved connection, held out here for the `catch` below: before the connection resolves no
  // provider ran.
  let scrub: ProviderTextScrub | undefined;
  try {
    let body;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Empty request body" }, { status: 400 });
    }

    if (!body || (typeof body === "object" && Object.keys(body).length === 0)) {
      return NextResponse.json({ error: "Empty request body" }, { status: 400 });
    }

    // The resolve refuses a connection that names no type, or none the server serves, before anything is read.
    const { connection: named, engine } = await resolveServedConnection(
      body.connectionId ? body : body.connection ? body : { connection: body },
      guard.session,
    );
    scrub = connectionTextScrub(named, undefined, "any");

    // Core's checks of any open, to their declarations step: a connection core could never open is refused by name
    // before anything of the engine is answered.
    const execution = editorExecutionContext(guard.session, named);
    assertOpenable(engine, named, execution, "declarations");
    const objectModel = connectionObjectModel(engine, named);
    const labels = engine.presentation?.labels;
    const controls = await cachedSessionRunControls(named, execution);
    const declared = {
      ...recordCapabilities(engine, objectModel, servedPackage(engine).session),
      ...(recordResumesBilledCompute(engine, named) ? { resumesBilledCompute: true as const } : {}),
      ...(servesCatalogSessions(engine, named) ? { catalogSessions: true as const } : {}),
    };
    return NextResponse.json({
      engine: { id: engine.id, displayName: engine.displayName },
      objectModel,
      capabilities: controls === null ? declared : withSessionRunControls(declared, controls),
      runControls: controls === null ? "declared" : "session",
      ...(labels === undefined ? {} : { labels }),
    });
  } catch (error) {
    return createErrorResponse(error, { route: "api/db/provider-meta", scrub });
  }
}
