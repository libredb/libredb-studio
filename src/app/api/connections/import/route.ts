import { CONNECTION_IMPORT_TEXT_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";
import { CUSTOM_CONNECTIONS_DISABLED_MESSAGE, customConnectionsAllowed } from "@/lib/config/custom-connections";
import { CONNECTION_IMPORT_TEXT_TOO_LARGE, NO_SERVER_IMPORT } from "@/lib/connection-import";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { readPackageConnectionImport } from "@/lib/provider-host/package-functions";

export const dynamic = "force-dynamic";

/** The route as the audit trail and the rate limiter's refusal name it. */
const ROUTE = "POST /api/connections/import";

/**
 * The most bytes of a body this route reads: six times `CONNECTION_IMPORT_TEXT_MAX_BYTES`, the worst case of JSON's
 * escape of one UTF-8 byte (a control character is written `\u001f`, six bytes), plus 4,096 for the object around it
 * and the engine's id, so every text within the text bound arrives within it however it is escaped. It is under the
 * 10 MB the proxy buffers a body to (`DEFAULT_BODY_CLONE_SIZE_LIMIT` in next's body-streams.js), past which the proxy
 * truncates a body rather than refuse it, so a body over this bound reaches the route whole and is refused here.
 */
const CONNECTION_IMPORT_BODY_MAX_BYTES = 6 * CONNECTION_IMPORT_TEXT_MAX_BYTES + 4_096;

/** An engine's id as a connection's `type` names it: the form of the manifest schema's `engineId`. */
const ENGINE_ID = /^[a-z][a-z0-9]{0,31}$/;

/** The sentences the route refuses a request's body with; none quotes a value of the body. */
const BODY_TOO_LARGE = "The request body is larger than this route reads.";
const BODY_NOT_JSON = "The request body is not JSON.";
const BODY_NOT_IMPORT = "The request body must be a JSON object of type and text.";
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

/** The UTF-8 length of `text`, or more than `max` without encoding it where its UTF-16 length already is. */
function utf8Bytes(text: string, max: number): number {
  // Every UTF-16 code unit encodes to at least one byte, so a longer text is over the bound unread.
  if (text.length > max) return text.length;
  return Buffer.byteLength(text, "utf8");
}

/**
 * POST /api/connections/import - reads a text the person pasted into the connection dialog's import, for an engine a
 * provider package serves whose declaration states an import (`connection.import`), with the importer its package
 * exports, and answers the entries it found for the person to fill the form from. A legacy engine's import is read in
 * the browser and never here.
 *
 * In this order, so each refusal reads no more than it must:
 * 1. `guardRoute`: the session, then the `import` rate limit bucket (src/lib/api/rate-limit.ts);
 * 2. custom connections off (`customConnectionsAllowed`, governance mode among them): 403
 *    `CUSTOM_CONNECTIONS_DISABLED`, before a byte of the body is read, since an import only fills a connection the
 *    person supplies and a server that takes none reads no credential text;
 * 3. the body within `CONNECTION_IMPORT_BODY_MAX_BYTES` (`readBoundedJson`: a declared length over it before reading,
 *    else as soon as the sum passes it): 413, and a body that is not JSON: 400;
 * 4. the body exactly `{ type, text }`, `type` of the engine id form and `text` a string: 400;
 * 5. the engine the catalog serves for `type` (`servedEngineRecord`), else the catalog's own refusal, which names the
 *    id step 4 held to its form;
 * 6. an engine a package serves whose declaration states an import: 400 `NO_SERVER_IMPORT`;
 * 7. the text within `CONNECTION_IMPORT_TEXT_MAX_BYTES` UTF-8 bytes: 413;
 * 8. the importer (`readPackageConnectionImport`): 200 `{ outcome: "read", entries, refusals }`, or 200
 *    `{ outcome: "failed" }` for every failure of the package's code, logged there by engine, slot and kind.
 *
 * Every answer is `no-store`. The text is held for the call only: the route stores nothing, records no query event,
 * opens no provider, puts no part of the body in a log line, an audit line or an answer's sentence, and answers no
 * value of the body but the entries the importer read. Its `catch` receives only Studio's own errors (the catalog's
 * refusal, a host defect), since the importer's throw is never rethrown.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: ROUTE, bucket: "import", request });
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

    const read = await readBoundedJson(request, CONNECTION_IMPORT_BODY_MAX_BYTES);
    if (!read.ok) return read.status === 413 ? refused(413, BODY_TOO_LARGE) : refused(400, BODY_NOT_JSON);
    const body = read.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) return refused(400, BODY_NOT_IMPORT);
    const keys = Object.keys(body);
    if (keys.length !== 2 || !keys.includes("type") || !keys.includes("text")) return refused(400, BODY_NOT_IMPORT);
    const { type, text } = body as { type: unknown; text: unknown };
    if (typeof type !== "string" || !ENGINE_ID.test(type)) return refused(400, TYPE_NOT_ENGINE);
    if (typeof text !== "string") return refused(400, TEXT_NOT_STRING);

    const engine = servedEngineRecord(type);
    const served = engine.source.package;
    const declaration = served?.manifest.engines.find((candidate) => candidate.id === engine.id);
    if (declaration === undefined || declaration.connection.import === null) return refused(400, NO_SERVER_IMPORT);
    if (utf8Bytes(text, CONNECTION_IMPORT_TEXT_MAX_BYTES) > CONNECTION_IMPORT_TEXT_MAX_BYTES) {
      return refused(413, CONNECTION_IMPORT_TEXT_TOO_LARGE);
    }

    const imported = readPackageConnectionImport(engine, text);
    return noStore(
      NextResponse.json(
        imported.kind === "read"
          ? { outcome: "read", entries: imported.entries, refusals: imported.refusals }
          : { outcome: "failed" },
      ),
    );
  } catch (error) {
    return noStore(createErrorResponse(error, { route: "api/connections/import" }));
  }
}
