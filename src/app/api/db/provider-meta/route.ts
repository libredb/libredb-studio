import { NextRequest, NextResponse } from "next/server";
import { readProviderDeclarations } from "@/lib/db";
import { createErrorResponse } from "@/lib/api/errors";
import { recordCapabilities, recordResumesBilledCompute, withSessionRunControls } from "@/lib/db/client-capabilities";
import { assertOpenable } from "@/lib/db/open-check";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { declaredSessionModel, legacyConnection, legacyProviderType, servedPackage } from "@/lib/db/server-catalog";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { cachedSessionRunControls } from "@/lib/api/session-run-controls";

export const dynamic = "force-dynamic";

/**
 * Return provider capabilities/labels without opening a live DB connection.
 * Metadata methods are sync and type-driven; connecting would needlessly contend
 * for exclusive file locks (SQLite / LibreDB) and network pools.
 *
 * The connection resolves for any engine the server serves (`resolveServedConnection`). A record that offers
 * connection declarations (`EngineOffers.connectionDeclarations`), a legacy engine's, answers its provider's
 * capabilities and labels. Any other, a provider package's engine, answers its record's body instead,
 * `{ engine: { id, displayName }, objectModel, capabilities }`: the object model its declared session states, null
 * where it states none (`declaredSessionModel`), and the capabilities `recordCapabilities` composes from its record,
 * that model and its session's declared calls and maintenance: its cancel, transaction and object tree offers and its
 * maintenance controls as the session states them, Format withheld from an SQL engine whose SQL text the browser is
 * not served, and every other member its record does not state at the value its absence reads as, with the
 * labels its presentation declares and none where it declares none (docs/providers/CONTRACT.md, clauses C-107 and
 * C-119): a `labels` member only where the record's presentation states labels. Where the record's billed compute names
 * the connection (`recordResumesBilledCompute`), the capabilities state `resumesBilledCompute: true`, read from the
 * connection's own fields and host, so the browser sends it no background check. That body is read without opening a session, after
 * core's open check refuses by name, not-sent, a connection it could never open.
 * Where the editor cache already holds the connection's editor session under the caller's own key, the body answers
 * that session's run controls over the declared ones (`cachedSessionRunControls`, laid over them by
 * `withSessionRunControls`), its cancel offer, its blocking claim and the plan its open stated, and states
 * `runControls: "session"`; otherwise the declared calls answer and it states `runControls:
 * "declared"`, so the browser knows whether to ask again once a run opened the session. A legacy engine's body states
 * no `runControls`. The browser reads a package's engine,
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
    scrub = connectionTextScrub(named, legacyProviderType(engine), "any");

    if (!engine.offers.connectionDeclarations) {
      // Core's checks of any open, to their declarations step: a connection core could never open is refused by name
      // before anything of the engine is answered, as a legacy record's declarations read refuses it.
      const execution = editorExecutionContext(guard.session, named);
      assertOpenable(engine, named, execution, "declarations");
      const objectModel = declaredSessionModel(engine);
      const labels = engine.presentation?.labels;
      const controls = await cachedSessionRunControls(named, execution);
      const declared = {
        ...recordCapabilities(engine, objectModel, servedPackage(engine).session),
        ...(recordResumesBilledCompute(engine, named) ? { resumesBilledCompute: true as const } : {}),
      };
      return NextResponse.json({
        engine: { id: engine.id, displayName: engine.displayName },
        objectModel,
        capabilities: controls === null ? declared : withSessionRunControls(declared, controls),
        runControls: controls === null ? "declared" : "session",
        ...(labels === undefined ? {} : { labels }),
      });
    }
    const connection = legacyConnection(engine, named);

    // No `withOneShotTunnel` here, unlike test-connection and schema-snapshot (#457): this route never connects.
    // Capabilities and labels are type-driven and read by `readProviderDeclarations` without a socket and without
    // opening the connection's tunnel, and it hands back data, never a provider (FND-2 slice 5). The execution context
    // is passed as the other routes pass it (non-admin DuckDB file access): the factory refuses a connection whose
    // engine refuses a denied posture under one that denies it (SQLite), with the sentence its connect gives, before
    // the provider is built, so a caller who could never open it gets that refusal here too.
    const declarations = await readProviderDeclarations(connection, editorExecutionContext(guard.session, connection));

    return NextResponse.json({
      // `supportsQueryCancel` is read off the provider's surface rather than declared by
      // it: it is the cancel route's own check, so the two cannot disagree (#1364).
      capabilities: { ...declarations.capabilities, supportsQueryCancel: declarations.supportsQueryCancel },
      labels: declarations.labels,
    });
  } catch (error) {
    return createErrorResponse(error, { route: "api/db/provider-meta", scrub });
  }
}
