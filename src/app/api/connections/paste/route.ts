import { CONNECTION_PASTE_TEXT_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { readServedPaste } from "@/lib/api/connection-paste";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";
import { CUSTOM_CONNECTIONS_DISABLED_MESSAGE, customConnectionsAllowed } from "@/lib/config/custom-connections";
import { servedEngineRecord } from "@/lib/db/server-catalog";

export const dynamic = "force-dynamic";

/** The route as the audit trail and the rate limiter's refusal name it. */
const ROUTE = "POST /api/connections/paste";

/**
 * The most bytes of a body this route reads: six times `CONNECTION_PASTE_TEXT_MAX_BYTES`, the worst case of JSON's
 * escape of one UTF-8 byte (a control character is written `\u001f`, six bytes), plus 4,096 for the object around it
 * and the engine's id, so every text within the text bound arrives within it however it is escaped. Far under the
 * 10 MB the proxy buffers a body to, past which the proxy truncates a body rather than refuse it.
 */
const CONNECTION_PASTE_BODY_MAX_BYTES = 6 * CONNECTION_PASTE_TEXT_MAX_BYTES + 4_096;

/** An engine's id as a connection's `type` names it: the form of the manifest schema's `engineId`. */
const ENGINE_ID = /^[a-z][a-z0-9]{0,31}$/;

/** The sentences the route refuses a request's body with; none quotes a value of the body. */
const BODY_TOO_LARGE = "The request body is larger than this route reads.";
const BODY_NOT_JSON = "The request body is not JSON.";
const BODY_NOT_PASTE = "The request body must be a JSON object of type and text.";
const TYPE_NOT_ENGINE = "type must name an engine";
const TEXT_NOT_STRING = "text must be a string";

/** `response` with `Cache-Control: no-store`: no answer of this route, which can hold a credential, is ever cached. */
function noStore<T extends NextResponse>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** A refusal of the request with a fixed sentence and `status`. */
function refused(status: 400 | 413, sentence: string): NextResponse {
  return noStore(NextResponse.json({ error: sentence }, { status }));
}

/**
 * POST /api/connections/paste - reads a text the person pasted into the connection dialog's Paste URL box, for an
 * engine a provider package serves whose paste names a reader (`connection.connectionString.paste.reader`), with the
 * reader its package exports, and answers what it read for the dialog to fill the form from. The dialog sends a text
 * only where it starts with one of the engine's declared claims, and the route holds it to them again. A paste that
 * states a URL form is read in the browser by Studio's reader and never here.
 *
 * In this order, so each refusal reads no more than it must, the import route's order
 * (src/app/api/connections/import/route.ts):
 * 1. `guardRoute`: the session, then the `paste` rate limit bucket (src/lib/api/rate-limit.ts);
 * 2. custom connections off (`customConnectionsAllowed`, governance mode among them): 403
 *    `CUSTOM_CONNECTIONS_DISABLED`, before a byte of the body is read, since a paste only fills a connection the person
 *    supplies and a server that takes none reads no credential text;
 * 3. the body within `CONNECTION_PASTE_BODY_MAX_BYTES` (`readBoundedJson`): 413, and a body that is not JSON: 400;
 * 4. the body exactly `{ type, text }`, `type` of the engine id form and `text` a string: 400;
 * 5. the engine the catalog serves for `type` (`servedEngineRecord`), else the catalog's own refusal;
 * 6. `readServedPaste` (src/lib/api/connection-paste.ts): an engine whose paste names a package's reader (400), the
 *    text within `CONNECTION_PASTE_TEXT_MAX_BYTES` UTF-8 bytes (413), claimed by one of its declared claims (400), and
 *    then the reader: 200 with its reading (`unclaimed`, `read` with fields, notices and cautions, or `refused` with a
 *    sentence and `discardPaste`), a sentence quoting a secret field withheld, or 200 `{ outcome: "failed" }` for every
 *    failure of the package's code.
 *
 * Every answer is `no-store`. The text is held for the call only: the route stores nothing, records no query event,
 * opens no provider, puts no part of the body in a log line, an audit line or a refusal's sentence, and answers no
 * value of the body but the fields the reader read. Its `catch` receives only Studio's own errors (the catalog's
 * refusal, a host defect), since the reader's throw is never rethrown.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: ROUTE, bucket: "paste", request });
  if ("response" in guard) return noStore(guard.response);

  try {
    if (!customConnectionsAllowed()) {
      return noStore(
        NextResponse.json(
          { error: CUSTOM_CONNECTIONS_DISABLED_MESSAGE, code: ApiErrorCode.CUSTOM_CONNECTIONS_DISABLED },
          { status: 403 },
        ),
      );
    }

    const read = await readBoundedJson(request, CONNECTION_PASTE_BODY_MAX_BYTES);
    if (!read.ok) return read.status === 413 ? refused(413, BODY_TOO_LARGE) : refused(400, BODY_NOT_JSON);
    const body = read.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) return refused(400, BODY_NOT_PASTE);
    const keys = Object.keys(body);
    if (keys.length !== 2 || !keys.includes("type") || !keys.includes("text")) return refused(400, BODY_NOT_PASTE);
    const { type, text } = body as { type: unknown; text: unknown };
    if (typeof type !== "string" || !ENGINE_ID.test(type)) return refused(400, TYPE_NOT_ENGINE);
    if (typeof text !== "string") return refused(400, TEXT_NOT_STRING);

    const pasted = readServedPaste(servedEngineRecord(type), text);
    if (pasted.kind === "refused") return refused(pasted.status, pasted.sentence);
    return noStore(NextResponse.json(pasted.answer));
  } catch (error) {
    return noStore(createErrorResponse(error, { route: "api/connections/paste" }));
  }
}
