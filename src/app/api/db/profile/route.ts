import { NextRequest, NextResponse } from "next/server";
import { INVALID_REQUEST_BODY, readJsonObject } from "@/lib/api/json-object-body";
import { createErrorResponse } from "@/lib/api/errors";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { requestCatalog } from "@/lib/db/catalog-scope";
import { assertEditorFieldsOffered, editorTarget } from "@/lib/api/editor-provider";
import { type PackageAnswers, packageAnswers } from "@/lib/api/package-errors";
import { assertObjectProfileOffered, ObjectProfileRefusal, objectProfile } from "@/lib/api/object-profile";
import { type RecordedUnit, runRecorded } from "@/lib/query-events/recorded-run";

/*
 * THE DATA PROFILE ROUTE.
 *
 * The profile itself, its open, its gate, its reads and their failures, is the shared core's (`objectProfile` in
 * src/lib/api/object-profile.ts), which the providers entry's `readObjectProfile` reads too. This route holds what is
 * Studio's own: the session guard, the body's shape, the connection the server serves for it, the record of the run as
 * one `profile` query event, and the answer of every failure as a response.
 *
 * The route opens the editor's console target of the connection's record (`editorTarget` in
 * src/lib/api/editor-provider.ts), in the request's catalog where the connection serves catalog sessions. The
 * connection resolves for any engine the server serves (`resolveServedConnection`). A statement timeout the host cannot
 * wait on, and an engine whose record offers no column profile, are refused before the open
 * (`assertObjectProfileOffered`), the second by name, outcome not-sent, 400 `FACET_NOT_OFFERED`, and so is a catalog on
 * a connection that serves no catalog session (`assertEditorFieldsOffered`). Every failure of the open and of each read
 * is the request's one answer of the engine's failures (`packageAnswers` in src/lib/api/package-errors.ts): Studio's own
 * as themselves, a provider package's in the words its register row grants, logged once, so a kind that ends the
 * profile answers its own status and any other failure is one measure's refusal.
 */

/** The label this route's failures and late failures are logged under. */
const ROUTE = "api/db/profile";

export async function POST(req: NextRequest) {
  // Moved ahead of req.json(): an unauthenticated caller no longer gets a body parsed on its
  // behalf, and the rate limiter sees the request before any work is done for it.
  const guard = await guardRoute({ route: "POST /api/db/profile", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // Core's scrub of the resolved connection and the request's record of a package's failures, held out here for the
  // `catch` below: before the connection resolves no provider ran.
  let scrub: ProviderTextScrub | undefined;
  let answers: PackageAnswers | undefined;
  try {
    // A body that is not a JSON object is a malformed request, refused before any connection resolves.
    const body = await readJsonObject(req);
    if (body === null) {
      return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    }
    const { tablePath, columns } = body;

    // Any engine the server serves resolves, so an engine whose record offers no column profile is refused below by
    // that offer, by name, rather than at the resolve; core's scrub of any record's connection.
    const { connection, engine } = await resolveServedConnection(body, guard.session);
    const connectionScrub = connectionTextScrub(connection, undefined, "any");
    scrub = connectionScrub;
    answers = packageAnswers(engine, connectionScrub, ROUTE);
    const answering = answers;

    // The object's ADDRESS, one element per segment, and it is checked element by element
    // rather than by `Array.isArray` alone: an array is not a path if it holds anything but
    // strings, and the old body carried a dotted STRING that this route split on `.`, which
    // is the defect `path` exists to retire (#789). Refused explicitly here so a caller that
    // lost the address gets a 400 instead of a statement built around `undefined`.
    if (!Array.isArray(tablePath) || tablePath.length === 0 || tablePath.some((s) => typeof s !== "string")) {
      return NextResponse.json(
        { error: "tablePath is required: the object address, one segment per element" },
        { status: 400 },
      );
    }
    // Each column name is quoted into the statement as an identifier, which a non-string
    // cannot be: refused here rather than turned into `"undefined"` or a crash mid-profile.
    if (columns !== undefined && (!Array.isArray(columns) || columns.some((c) => typeof c !== "string"))) {
      return NextResponse.json({ error: "columns must be a list of column names" }, { status: 400 });
    }
    // Before any open: the statement timeout and the record's column profile offer.
    assertObjectProfileOffered(engine, connection);
    // A catalog on a connection that serves no catalog session is refused before the open, as the editor's statement
    // routes refuse it; the profile asks no plan, no database and no unbounded page.
    assertEditorFieldsOffered(engine, { connection, body, explain: false, database: undefined, unlimited: false });

    // One `profile` event per run: a profile reads aggregates of user data, so it is a SELECT whatever engine runs it.
    const profileUnit = (statement: string): RecordedUnit => ({
      source: "profile",
      session: guard.session,
      connection,
      scrub: connectionScrub,
      statement,
      statementType: "SELECT",
    });

    const profile = await objectProfile({
      engine,
      connection,
      path: tablePath as string[],
      columns: (columns ?? []) as string[],
      caller: req.signal,
      route: ROUTE,
      scrub: connectionScrub,
      answer: (call, error) => answering.answer(call, error),
      open: (wait) => editorTarget(guard.session, connection, engine, requestCatalog(body), wait),
      recorded: (statement, run) => runRecorded(profileUnit(statement), run),
    });
    return NextResponse.json(profile);
  } catch (error) {
    if (error instanceof ObjectProfileRefusal)
      return NextResponse.json({ error: error.message }, { status: error.status });
    return createErrorResponse(error, { route: ROUTE, scrub, logged: answers?.logged(error) === true });
  }
}
