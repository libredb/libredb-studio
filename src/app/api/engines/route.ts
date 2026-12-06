import { type NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createErrorResponse } from "@/lib/api/errors";
import { ifNoneMatchMatches } from "@/lib/api/if-none-match";
import { sessionRequiredBody } from "@/lib/api/session-ended";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";

export const dynamic = "force-dynamic";

/**
 * GET /api/engines - the server's engine catalog as a signed-in browser reads it (`servedClientCatalog` in
 * src/lib/catalog/served-client-catalog.ts, its shape `ClientCatalog` in src/lib/catalog/client-catalog.ts).
 *
 * The body holds every engine the server serves, legacy or package alike and in the catalog's order, each with its id,
 * its client facts as its record holds them (declared data: display name, location, connection form and tables,
 * connection string, editor facts, SQL generator forms, SQL writing, migration DDL, its statement language's confirmation part, monitoring panels,
 * its object model) and the grants the browser reads, each Studio's grant from the record, its declared SQL text but
 * its redaction where a register row reviewed the grammar it declares, and the agent rail's words of an engine granted
 * a statement language declared as data, composed by the server; then every id only refused packages name, with the
 * codes they were refused with. It never holds a package's name, version, digest or code, a register row, a claim
 * request, a redaction, a grammar or SQL text no register row reviews, a language's MCP or request-form text, or any
 * agent text of a language but those words.
 *
 * The body is the same for every session and every request of the process, since boot composes the catalog once, so a
 * browser's private cache shared by two accounts holds nothing a sign-in does not show either. It is the catalog's
 * canonical text, with a strong entity tag over it (`ETag`) and `Cache-Control: private, no-cache`: a browser keeps it
 * and revalidates on each read, and a request whose `If-None-Match` matches the tag is answered 304 with no body
 * (`ifNoneMatchMatches` in src/lib/api/if-none-match.ts).
 *
 * A session is required, through a bare `getSession()` like `GET /api/connections/policy`: the answer reaches no
 * database, and metering a read the browser makes once per page load out of the `query` bucket would spend a user's
 * statement budget. Its 401 carries the AUTH_REQUIRED code, which `appFetch` answers by sending the tab to sign in, and
 * is answered before anything is composed. src/proxy.ts keeps the route behind the JWT by not listing it among the
 * public paths.
 *
 * A read while boot composes the catalog, or after a boot that did not finish, is refused by name and answered as a
 * server error through `createErrorResponse`, never with the bundled set.
 */
export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(sessionRequiredBody("Authentication required"), { status: 401 });
  }
  try {
    const served = servedClientCatalog();
    const headers = { "Cache-Control": "private, no-cache", ETag: served.etag };
    if (ifNoneMatchMatches(request.headers.get("if-none-match"), served.etag)) {
      return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(served.text, { status: 200, headers: { ...headers, "Content-Type": "application/json" } });
  } catch (error) {
    return createErrorResponse(error, { route: "api/engines" });
  }
}
