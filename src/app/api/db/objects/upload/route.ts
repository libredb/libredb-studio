import { UPLOAD_PART_BYTES, UPLOAD_TEXT_MAX, type UploadExpected, uploadPartBytes } from "@libredb/provider-sdk/calls";
import type { NextRequest } from "next/server";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { packageFingerprint } from "@/lib/api/object-edit-session";
import {
  type EditSessionRun,
  handleObjectRequest,
  ObjectRouteError,
  requireObjectPath,
  requireString,
  requireUploader,
  type TreeRequestContext,
} from "@/lib/api/object-route";
import { objectUpload, uploadOutcomeUnknown } from "@/lib/api/object-upload";
import {
  carriesBytes,
  freeUploadPlace,
  holdUploadBody,
  readUploadBody,
  requireUploadSize,
  requireUploadsOn,
  takeUploadPlace,
  uploadMaxBytes,
} from "@/lib/api/object-upload-limits";
import {
  type LookSeal,
  mintUploadToken,
  type UploadSeal,
  type UploadSealHolder,
  verifyUploadToken,
} from "@/lib/api/object-upload-token";
import type { UploadBeginning, UploadLook, UploadWritten } from "@/lib/api/object-upload-wire";
import { type AuditReason, emitAuditEvent } from "@/lib/audit";
import { QueryCancelledError } from "@/lib/db/errors";
import { providerSentence, withholdProviderError } from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import { runRecorded, type UnitEnd } from "@/lib/query-events/recorded-run";
import { sessionPrincipal } from "@/lib/session-principal";

export const dynamic = "force-dynamic";

const ROUTE = "api/db/objects/upload";

/**
 * A file put under an object's name: whole, or in parts.
 *
 * The body is a JSON object, or, where the request carries bytes of the file, a multipart form of that object and the
 * bytes (`readUploadBody` in src/lib/api/object-upload-limits.ts). It names what is asked, `action`:
 *
 * - `look`, with the object's `path` and `kind`, answers what a file put there would replace, the most bytes a file may
 *   hold and the bytes of one part, and `token`, sealed over the object and what is there; or `{ refused }`, why the name
 *   takes no file.
 * - `whole`, with a look's `token`, the file's `size`, `mediaType` and bytes, puts a file of one part at most.
 * - `begin`, with a look's `token`, `size` and `mediaType`, begins a larger one and answers its own `token`.
 * - `part`, with that token, the part's `number` and its bytes, answers `receipt`.
 * - `finish`, with that token and the `receipts` in order, makes the object. Where another file came to stand there in
 *   between it answers `changed` and the parts are kept: with a new look's token as `look` it is asked again.
 * - `abort`, with that token, gives the upload up.
 *
 * A write answers `{ size, notices }`, `{ changed: true }`, nothing written, or `{ unconfirmed }`, it may be stored. All
 * three are 200: a client must be able to tell them from what a proxy or a crash answers, after which it may be stored
 * too. No write is ever sent twice by Studio.
 *
 * THE TOKENS are the only address of a write (src/lib/api/object-upload-token.ts), so no request can put a file under
 * another name than the one the person was shown.
 *
 * WHAT IS REFUSED, AND WHEN. Before the route reads the body: a fifth request of the account that carries bytes, while
 * four run. Before the open: a body the route cannot read, a token that does not verify, uploads turned off, an operator's
 * limit that is not known, a connection in read-only mode, a file over that limit, bytes that are not the ones announced,
 * a third upload of the account, and a replacement whose connection name was not typed (`confirmation`), which the server
 * compares as the console's typed confirmation is. After it, before the call: a kind that takes no file, or none of that
 * size.
 *
 * THE RECORD. A whole, a begin, a finish and an abort are one `object-upload` query event each (docs/GOVERNANCE.md,
 * "Query events"), a part is none; the events of one upload share their correlation id. The audit's decision event comes
 * before each write and is not caught, so an upload nobody could audit is not made; the outcome event comes after it and
 * is caught, since the provider has acted by then.
 *
 * WHO HAS NO WAY HERE. The agent and MCP call no route, and neither they nor any other caller reads `objectUpload`
 * (tests/unit/lib/api/object-content-callers.test.ts).
 */
export async function POST(req: NextRequest) {
  let release: (() => void) | undefined;
  try {
    return await handleObjectRequest(req, ROUTE, (open, body, context) => answer({ open, body, context, req }), {
      writes: "upload",
      readBody: async (request, session) => {
        // Held until the request ends, whose bytes are in memory for as long.
        if (carriesBytes(request)) release = holdUploadBody(sessionPrincipal(session));
        return await readUploadBody(request);
      },
    });
  } finally {
    release?.();
  }
}

/** One request of the route, as each action reads it. */
interface UploadRequestScope {
  readonly open: Parameters<EditSessionRun>[0];
  readonly body: Record<string, unknown>;
  readonly context: TreeRequestContext;
  readonly req: NextRequest;
}

/** A request's scope with who its tokens are for. */
interface SealedScope extends UploadRequestScope {
  readonly holder: UploadSealHolder;
}

/** The scope of an action that puts bytes, or says what may be put: the operator's limit is known and above 0. */
interface LimitedScope extends SealedScope {
  readonly maxBytes: number;
}

/** Every action but `abort`, which needs no limit. */
const LIMITED_ACTIONS = Object.freeze({ look, whole, begin, part, finish });

const ACTIONS: readonly string[] = [...Object.keys(LIMITED_ACTIONS), "abort"];

const READ_ONLY = "This connection is in read-only mode, so Studio puts no file through it.";

const NAME_NOT_TYPED = "An object is there already: type the connection's name to put this file in its place.";

const NAME_MISSING =
  "An object is there already, and replacing it asks for the connection's name to be typed, but this connection has no name. Give it one first.";

/** Studio's sentence for a write it sent and read no answer of. */
const MAY_BE_STORED =
  "Studio sent the file and read no answer it could use, so it may be stored all the same. Look at the object before you send it again.";

/** Studio's sentence for a begin it sent and read no answer of: the file is not stored, and something may be left. */
const MAY_BE_OPEN =
  "Studio asked for the upload and read no answer it could use. Your file is not stored, but an unfinished upload may be left on the server.";

async function answer(scope: UploadRequestScope): Promise<unknown> {
  const { body, context } = scope;
  const action = body.action;
  if (typeof action !== "string" || !ACTIONS.includes(action)) {
    throw new ObjectRouteError(`"action" must be one of ${ACTIONS.join(", ")}`, 400);
  }
  // An upload begun earlier can still be given up once uploads are off, or while the limit is not known.
  if (action === "abort") return await abort({ ...scope, holder: await holderOf(context) });
  const maxBytes = uploadMaxBytes();
  requireUploadsOn(maxBytes);
  const holder = await holderOf(context);
  return await LIMITED_ACTIONS[action as keyof typeof LIMITED_ACTIONS]({ ...scope, holder, maxBytes });
}

/** Who the request's tokens are for. */
async function holderOf({ connection, engine, session }: TreeRequestContext): Promise<UploadSealHolder> {
  return { fingerprint: await packageFingerprint(connection, engine), session };
}

/** What a file put under the object's name would replace. */
async function look({ open, body, context, req, holder, maxBytes }: LimitedScope): Promise<UploadLook> {
  const path = requireObjectPath(body);
  const kind = requireString(body, "kind");
  if (context.connection.readOnly === true) return { refused: READ_ONLY };

  const target = await open();
  const kindBytes = requireUploader(target.session, context.engine.id, kind);
  const upload = await objectUpload(target, path, kind, ROUTE);
  const looked = await upload.look(req.signal);
  if ("refused" in looked) return { refused: providerSentence(context.words, looked.refused) };
  const { there } = looked;
  const expected: UploadExpected =
    there === null ? { state: "absent" } : { state: "revision", revision: there.revision };
  return {
    token: await mintUploadToken("look", { path, kind, expected }, holder),
    there: there === null ? null : { size: there.size, replaced: providerSentence(context.words, there.replaced) },
    maxBytes: Math.min(maxBytes, kindBytes),
    partBytes: UPLOAD_PART_BYTES,
  };
}

/** Puts a whole file, of one part at most. */
async function whole(scope: LimitedScope): Promise<UploadWritten> {
  const { open, body, context, maxBytes } = scope;
  const seal = await sealed("look", scope, "token");
  const size = requireSize(body);
  const mediaType = optionalMediaType(body);
  const bytes = requireBytes(body, size);
  requireUploadSize(size, maxBytes, "server");
  requireTypedName(seal.expected, scope);

  const id = crypto.randomUUID();
  const place = takeUploadPlace(sessionPrincipal(context.session), id);
  try {
    const target = await open();
    requireUploadSize(size, requireUploader(target.session, context.engine.id, seal.kind), "kind");
    const upload = await objectUpload(target, seal.path, seal.kind, ROUTE);
    return await recordedWrite(scope, { action: "PUT", id, size, seal, unknown: MAY_BE_STORED }, async () =>
      written(context, await upload.whole({ expected: seal.expected, mediaType, bytes })),
    );
  } finally {
    place.free();
  }
}

/** Begins an upload in parts, which keeps its place among the account's until it ends. */
async function begin(scope: LimitedScope): Promise<UploadBeginning> {
  const { open, body, context, req, holder, maxBytes } = scope;
  const seal = await sealed("look", scope, "token");
  const size = requireSize(body);
  const mediaType = optionalMediaType(body);
  if (size <= UPLOAD_PART_BYTES) {
    throw new ObjectRouteError(`a file of ${UPLOAD_PART_BYTES} bytes or fewer goes up whole`, 400);
  }
  requireUploadSize(size, maxBytes, "server");
  requireTypedName(seal.expected, scope);

  const id = crypto.randomUUID();
  const account = sessionPrincipal(context.session);
  const place = takeUploadPlace(account, id);
  let begun = false;
  try {
    const target = await open();
    requireUploadSize(size, requireUploader(target.session, context.engine.id, seal.kind), "kind");
    const upload = await objectUpload(target, seal.path, seal.kind, ROUTE);
    const answered = await recordedWrite(scope, { action: "BEGIN", id, size, seal, unknown: MAY_BE_OPEN }, () =>
      upload.begin({ expected: seal.expected, mediaType, size }),
    );
    if (!("upload" in answered)) return answered;
    // A browser that left meanwhile never learns of the upload, so nobody else would give it up.
    if (req.signal.aborted) {
      await recordedAbort(scope, { ...seal, id, size, upload: answered.upload }, () => upload.abort(answered.upload));
      throw new QueryCancelledError("The browser left before the upload was begun, so Studio gave it up.");
    }
    const token = await mintUploadToken("upload", { ...seal, id, size, upload: answered.upload }, holder);
    begun = true;
    return { token };
  } finally {
    if (begun) place.keep();
    else place.free();
  }
}

/** Puts one part. It is no write of the object, so it leaves no event. */
async function part(scope: SealedScope): Promise<{ readonly receipt: string }> {
  const { open, body, context, req } = scope;
  const seal = await sealed("upload", scope, "token");
  const { number } = body;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || number > partsOf(seal.size)) {
    throw new ObjectRouteError(`"number" must be a part's, 1 to ${partsOf(seal.size)}`, 400);
  }
  const bytes = requireBytes(body, uploadPartBytes({ size: seal.size, number }));

  const place = takeUploadPlace(sessionPrincipal(context.session), seal.id);
  let taken = false;
  try {
    const upload = await objectUpload(await open(), seal.path, seal.kind, ROUTE);
    const { receipt } = await upload.part({ upload: seal.upload, size: seal.size, number, bytes }, req.signal);
    taken = true;
    return { receipt };
  } finally {
    if (taken) place.keep();
    else place.failed();
  }
}

/** Makes the object from its parts. */
async function finish(scope: SealedScope): Promise<UploadWritten> {
  const { open, body, context } = scope;
  const seal = await sealed("upload", scope, "token");
  const receipts = requireReceipts(body, partsOf(seal.size));
  const { expected } = body.look === undefined ? seal : await lookedAgain(scope, seal);

  const upload = await objectUpload(await open(), seal.path, seal.kind, ROUTE);
  const { id, size } = seal;
  const unit = { action: "FINISH", id, size, seal: { ...seal, expected }, unknown: MAY_BE_STORED } as const;
  const answered = await recordedWrite(scope, unit, async () =>
    written(context, await upload.finish({ upload: seal.upload, expected, size, receipts })),
  );
  // After `changed` the parts are still there, and after an error the client gives the upload up.
  if (!("changed" in answered)) freeUploadPlace(sessionPrincipal(context.session), seal.id);
  return answered;
}

/** Gives an upload up, also where uploads have been turned off since it was begun or the limit is not known. */
async function abort(scope: SealedScope): Promise<{ readonly aborted: true }> {
  const seal = await verified("upload", scope, "token");
  try {
    requireWritable(scope, seal);
    const upload = await objectUpload(await scope.open(), seal.path, seal.kind, ROUTE);
    await recordedAbort(scope, seal, () => upload.abort(seal.upload));
    return { aborted: true };
  } finally {
    // Also where it is refused: read-only mode ends the upload too, and leaves its parts to the store. Not before the
    // store has answered, or a part it still receives would take the place again.
    freeUploadPlace(sessionPrincipal(scope.context.session), seal.id);
  }
}

/** What a new look of the same object answered, for a finish whose target changed, with its replacement confirmed anew. */
async function lookedAgain(scope: SealedScope, upload: UploadSeal): Promise<LookSeal> {
  const seal = await sealed("look", scope, "look");
  if (seal.kind !== upload.kind || JSON.stringify(seal.path) !== JSON.stringify(upload.path)) {
    throw new ObjectRouteError('"look" is a look at another object than this upload\'s', 400);
  }
  requireTypedName(seal.expected, scope);
  return seal;
}

/** What the token in the body's `field` seals, on a connection that may write. */
async function sealed<Kind extends "look" | "upload">(kind: Kind, scope: SealedScope, field: string) {
  const seal = await verified(kind, scope, field);
  requireWritable(scope, seal);
  return seal;
}

/** One audit event for a refusal below: a decision about a write that never happened. */
function auditRefusal(context: TreeRequestContext, reason: AuditReason, target: string): void {
  emitAuditEvent({ ...auditIdentity(context), target, action: "PLAN", result: "failure", reason });
}

/**
 * What the token in the body's `field` seals.
 *
 * @throws {ObjectRouteError} 400 `UPLOAD_TOKEN_INVALID` in the verdict's own sentence.
 */
async function verified<Kind extends "look" | "upload">(
  kind: Kind,
  { body, context, holder }: SealedScope,
  field: string,
): Promise<Kind extends "look" ? LookSeal : UploadSeal> {
  const verdict = await verifyUploadToken(kind, requireString(body, field), holder);
  if (!verdict.valid) {
    auditRefusal(context, "object_upload_token_invalid", "unverified");
    throw new ObjectRouteError(verdict.reason, 400, ApiErrorCode.UPLOAD_TOKEN_INVALID);
  }
  return verdict.seal as Kind extends "look" ? LookSeal : UploadSeal;
}

/** Refuses a write of what `seal` names through a connection in read-only mode, 403. */
function requireWritable({ context }: SealedScope, seal: LookSeal): void {
  if (context.connection.readOnly !== true) return;
  auditRefusal(context, "object_upload_refused", auditTarget(seal));
  throw new ObjectRouteError(READ_ONLY, 403, ApiErrorCode.OBJECT_UPLOAD_REFUSED);
}

/** How many parts a file of `size` bytes has. */
function partsOf(size: number): number {
  return Math.ceil(size / UPLOAD_PART_BYTES);
}

function requireSize({ size }: Record<string, unknown>): number {
  if (typeof size === "number" && Number.isSafeInteger(size) && size >= 0) return size;
  throw new ObjectRouteError('"size" must be the file\'s size in bytes', 400);
}

/** The file's type as the browser states it, or null where it states none. */
function optionalMediaType({ mediaType }: Record<string, unknown>): string | null {
  if (mediaType === null || mediaType === undefined || mediaType === "") return null;
  if (typeof mediaType === "string" && mediaType.length <= UPLOAD_TEXT_MAX.mediaType) return mediaType;
  throw new ObjectRouteError(`"mediaType" must be a text of at most ${UPLOAD_TEXT_MAX.mediaType} characters`, 400);
}

/** The bytes the request carries, `expected` of them: a file that changed while the browser read it is no longer it. */
function requireBytes({ bytes }: Record<string, unknown>, expected: number): Uint8Array {
  if (!(bytes instanceof Uint8Array)) throw new ObjectRouteError("this request carried no bytes of the file", 400);
  if (bytes.length === expected) return bytes;
  throw new ObjectRouteError(
    `${expected.toLocaleString("en-US")} bytes of the file were announced and ${bytes.length.toLocaleString("en-US")} arrived, so Studio sent none of them: the file may have changed on disk. Choose it again.`,
    400,
  );
}

/** What each of the `parts` parts answered, in their order. */
function requireReceipts({ receipts }: Record<string, unknown>, parts: number): readonly string[] {
  const readable = (receipt: unknown) =>
    typeof receipt === "string" && receipt !== "" && receipt.length <= UPLOAD_TEXT_MAX.receipt;
  if (Array.isArray(receipts) && receipts.length === parts && receipts.every(readable)) return receipts;
  throw new ObjectRouteError(`"receipts" must hold what each of the ${parts} parts answered, in their order`, 400);
}

/**
 * Refuses a write over an object that is there unless the body's `confirmation` is the connection's name, compared as the
 * console's typed confirmation is: exactly, and an empty name is no name.
 */
function requireTypedName(expected: UploadExpected, { body, context }: UploadRequestScope): void {
  if (expected.state === "absent") return;
  const { name } = context.connection;
  if (name === "") throw new ObjectRouteError(NAME_MISSING, 400);
  if (body.confirmation !== name) throw new ObjectRouteError(NAME_NOT_TYPED, 400);
}

/** What a whole or a finish answered, as the client reads it under the record's grant of the provider's words. */
function written(
  { words }: TreeRequestContext,
  answered: Awaited<ReturnType<Awaited<ReturnType<typeof objectUpload>>["whole"]>>,
): UploadWritten {
  if ("changed" in answered) return { changed: true };
  if ("unconfirmed" in answered) return { unconfirmed: providerSentence(words, answered.unconfirmed) };
  return { size: answered.size, notices: answered.notices.map((notice) => providerSentence(words, notice)) };
}

/** One write of an upload, as its events name it. */
interface UploadUnit {
  readonly action: "PUT" | "BEGIN" | "FINISH";
  readonly id: string;
  readonly size: number;
  readonly seal: LookSeal;
  /** Studio's sentence where it sent the write and read no answer. */
  readonly unknown: string;
}

/**
 * Makes one write under its query event and its two audit events. One whose outcome Studio does not know answers
 * `{ unconfirmed }` in Studio's sentence, its error logged; any other error says that nothing was written, and is the
 * request's.
 */
async function recordedWrite<Answer extends object>(
  { context }: UploadRequestScope,
  { action, id, size, seal, unknown }: UploadUnit,
  write: () => Promise<Answer>,
): Promise<Answer | { readonly unconfirmed: string }> {
  const audit = {
    ...auditIdentity(context),
    target: auditTarget(seal),
    details: `${size} bytes, ${seal.expected.state === "absent" ? "a new object" : "in place of an object"}`,
    correlationId: id,
  };
  return await runRecorded<Answer | { readonly unconfirmed: string }>(
    { ...eventUnit(context, seal, size), correlationId: id },
    async () => {
      emitAuditEvent({ ...audit, action: "PLAN", result: "success" });
      const started = Date.now();
      const outcome = (reason: AuditReason | undefined) =>
        emitOutcome({
          ...audit,
          action,
          result: reason === undefined ? "success" : "failure",
          ...(reason === undefined ? {} : { reason }),
          duration: Date.now() - started,
        });
      try {
        const answered = await write();
        outcome(reasonOf(answered));
        return answered;
      } catch (error) {
        if (!uploadOutcomeUnknown(error)) {
          outcome("object_upload_failed");
          throw error;
        }
        logger.error("The outcome of an upload is not known", withholdProviderError(context.scrub, error), {
          route: ROUTE,
        });
        outcome("object_upload_unconfirmed");
        return { unconfirmed: unknown };
      }
    },
    undefined,
    endOf,
  );
}

/** Gives an upload up under its query event, `cancelled`, and its audit event, which cannot stop it: it writes nothing. */
async function recordedAbort(
  { context }: UploadRequestScope,
  { id, size, ...seal }: UploadSeal,
  giveUp: () => Promise<unknown>,
): Promise<void> {
  const audit = { ...auditIdentity(context), target: auditTarget(seal), action: "ABORT", correlationId: id };
  await runRecorded(
    { ...eventUnit(context, seal, size), correlationId: id },
    async () => {
      try {
        await giveUp();
      } catch (error) {
        emitOutcome({ ...audit, result: "failure", reason: "object_upload_failed" });
        throw error;
      }
      emitOutcome({ ...audit, result: "success" });
    },
    undefined,
    () => ({ status: "cancelled" }),
  );
}

/** The audit's reason for an answer that is not the file stored, or an upload begun. */
function reasonOf(answered: object): AuditReason | undefined {
  if ("changed" in answered) return "object_upload_changed";
  return "unconfirmed" in answered ? "object_upload_unconfirmed" : undefined;
}

/** How the query event of a write that answered ends, where the file is not stored or may not be. */
function endOf(answered: object): UnitEnd | undefined {
  if ("changed" in answered) return { status: "error", errorCode: ApiErrorCode.OBJECT_CHANGED };
  if (!("unconfirmed" in answered)) return undefined;
  return {
    status: "error",
    errorCode: ApiErrorCode.OBJECT_UPLOAD_UNCONFIRMED,
    errorMessage: String(answered.unconfirmed),
  };
}

/** The query event of one unit: the object's path, quoted by segment, and the file's size. */
function eventUnit({ session, connection, scrub }: TreeRequestContext, { path }: LookSeal, size: number) {
  const statement = `${path.map((segment) => JSON.stringify(segment)).join(".")} ${size} bytes`;
  return { source: "object-upload", session, connection, scrub, statement, statementType: "OTHER" } as const;
}

/** Emits an outcome event, which is never the request's failure: by then the provider has acted. */
function emitOutcome(event: Parameters<typeof emitAuditEvent>[0]): void {
  try {
    emitAuditEvent(event);
  } catch (auditError) {
    logger.error("Failed to record an upload's outcome audit event", auditError, { route: ROUTE });
  }
}

/** The fields every audit event of the route holds. */
function auditIdentity({ connection, session }: TreeRequestContext) {
  return {
    type: "object_upload",
    connectionName: connection.name || connection.database || "unknown",
    user: session.username,
  } as const;
}

/** The object as the audit names it, a label for a reader and never a key. */
function auditTarget({ kind, path }: LookSeal): string {
  return `${kind}:${path.join("/")}`;
}
