import { CONTENT_TEXT_MAX } from "@libredb/provider-sdk/calls";
import { type NextRequest, NextResponse } from "next/server";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { type ObjectContent, objectContent } from "@/lib/api/object-content";
import {
  downloadFileName,
  downloadMaxBytes,
  type ObjectDownload,
  requireDownloadsOn,
  startDownload,
  takeDownloadSlot,
} from "@/lib/api/object-download";
import {
  type ContentRequestContext,
  handleObjectRequest,
  ObjectRouteError,
  requireContentReader,
  requireObjectPath,
  requireString,
} from "@/lib/api/object-route";
import { providerSentence } from "@/lib/db/operations/provider-text";
import { runRecorded } from "@/lib/query-events/recorded-run";
import { sessionPrincipal } from "@/lib/session-principal";

export const dynamic = "force-dynamic";

/**
 * One object's stored bytes: what they are, or the file itself.
 *
 * The body names the object by `path` and `kind` as the source route's does, an older `version` of it where its kind
 * states versions, and what is asked, `action`:
 *
 * - `stat` answers `{ size, fileName, mediaType, maxBytes }`: the file a download would hand over and the most bytes
 *   this server hands over, 0 where downloads are off, so a page can say that a file is too large before anyone starts
 *   it; or `{ unavailable }`, the reason its bytes are not handed over. The revision stays on the server.
 * - `download` answers the file, `application/octet-stream` whatever the object's own type is, with its size in
 *   `X-LibreDB-Object-Size`, which a client compares the bytes it received with.
 *   src/lib/api/object-download.ts holds what it may cost and what it promises. An object this route hands over is the
 *   stored one: no display masking is applied to it, as none is to the Source tab (docs/FEATURES.md).
 *
 * WHAT IS REFUSED, AND WHEN. A body this route cannot read, a limit that is not known and a download where downloads are
 * off, before any open. A kind the session hands over no content for (`requireContentReader`) and a third download of one
 * account, before the package is called. An object larger than the limit, before its first byte.
 *
 * THE RECORD. A download that reaches the engine is one `object-content` query event, written when the file ended, so
 * its status is how it ended and its duration how long it took: `success` once the last byte left the server,
 * `cancelled` when the browser left or stopped taking it, `error` otherwise, with the code of the refusal. Its statement is the object's path,
 * each segment quoted as JSON writes a string and joined by dots, and the version named after it. A `stat` reads no
 * content and records nothing, as every catalog read. Under `queryLog.onSinkFailure: refuse` the admission gate comes
 * before the first call.
 *
 * WHO HAS NO WAY HERE. The agent and MCP call no route, and neither they nor any other caller reads `objectContent`
 * (tests/unit/lib/api/object-content-callers.test.ts).
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/objects/content",
    async (open, body, context) => {
      const path = requireObjectPath(body);
      const kind = requireString(body, "kind");
      const version = optionalVersion(body);
      const action = requireAction(body);
      const maxBytes = downloadMaxBytes();
      if (action === "download") requireDownloadsOn(maxBytes);

      const target = await open();
      requireContentReader(target.session, context.engine.id, kind);
      const object = await objectContent(target, path, kind, context.route);
      const stat = async () => {
        const stated = await object.stat(version, req.signal);
        return "unavailable" in stated ? { unavailable: providerSentence(context.words, stated.unavailable) } : stated;
      };
      if (action === "stat") {
        const stated = await stat();
        if ("unavailable" in stated) return NextResponse.json(stated);
        const { size, fileName, mediaType } = stated;
        return NextResponse.json({ size, fileName: downloadFileName(fileName), mediaType, maxBytes });
      }
      return await recordedDownload(context, contentStatement(path, version), object, async () => {
        const stated = await stat();
        if ("unavailable" in stated) {
          throw new ObjectRouteError(stated.unavailable, 409, ApiErrorCode.OBJECT_CONTENT_UNAVAILABLE);
        }
        return await startDownload(object, stated, maxBytes, req.signal);
      });
    },
    { reads: "content" },
  );
}

/** What is asked of the object, `stat` or `download`. */
function requireAction(body: Record<string, unknown>): "stat" | "download" {
  const { action } = body;
  if (action === "stat" || action === "download") return action;
  throw new ObjectRouteError('"action" must be "stat" or "download"', 400);
}

/**
 * The version of the object the body names, or undefined for the object as it is now. It is the engine's own id, handed
 * over as it came, so a space at either end is part of it; one longer than the contract carries is refused here, as the
 * caller's mistake.
 */
function optionalVersion({ version }: Record<string, unknown>): string | undefined {
  if (version === undefined) return undefined;
  if (typeof version === "string" && version !== "" && version.length <= CONTENT_TEXT_MAX.version) return version;
  throw new ObjectRouteError(`"version" must be a text of 1 to ${CONTENT_TEXT_MAX.version} characters`, 400);
}

/** The statement of a download's query event: the object's path, quoted by segment, and the version it names. */
function contentStatement(path: readonly string[], version: string | undefined): string {
  const quoted = path.map((segment) => JSON.stringify(segment)).join(".");
  return version === undefined ? quoted : `${quoted} version ${JSON.stringify(version)}`;
}

/**
 * The response of the download `start` begins, one of the account's (`takeDownloadSlot`), recorded as one
 * `object-content` query event. The event's unit is the whole file and not its beginning, so it is written, the slot
 * given back and the session no longer held once the body ended, whichever way. A failure before the response is the
 * request's; one after it broke the body off and is logged (`ContentRequestContext.brokeOff`).
 */
async function recordedDownload(
  context: ContentRequestContext,
  statement: string,
  object: ObjectContent,
  start: () => Promise<ObjectDownload>,
): Promise<Response> {
  const giveBack = takeDownloadSlot(sessionPrincipal(context.session));
  const letGo = object.hold();
  const answered = Promise.withResolvers<Response>();
  let failed = answered.reject;
  const { session, connection, scrub } = context;
  runRecorded({ source: "object-content", session, connection, scrub, statement, statementType: "OTHER" }, async () => {
    const { response, ended } = await start();
    failed = context.brokeOff;
    answered.resolve(response);
    await ended;
  })
    .catch((error: unknown) => failed(error))
    .finally(() => {
      letGo();
      giveBack();
    });
  return await answered.promise;
}
