/**
 * The edit of a Redis function library (`objects.edit`): its plan, the text it holds now, and the apply of a plan
 * Studio sealed. Ported from Studio's legacy provider (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f:
 * `buildObjectEdit`, `applyObjectEdit` and the readers beside them) with its measurements and sentences.
 *
 * WHAT IS THE PACKAGE'S AND WHAT IS STUDIO'S. The package answers what an apply would send, what the part holds now and
 * what an apply did. Studio writes the plan's identity (its version, id, time, engine, address and the fingerprint of
 * the server), seals it, refuses an edit while the connection's read-only mode holds, bounds the reader's text and the
 * unit, compares the part's current text with the text the plan read before it calls the apply, measures the apply's
 * duration, and reads every answer through the SDK's `checkEditAnswer`. The package's own guard is its revision: the
 * apply reads the library again as its first round trip and refuses to write over a library that moved.
 *
 * THE EDITABLE UNIT IS THE LIBRARY, never one function: `function` is the kind, its objects are libraries, and Redis
 * publishes no command that writes one registered function. The apply is `FUNCTION LOAD REPLACE <library code>`, one
 * command (`replace-in-place-command`), whose reply, measured on redis 8.10.0, is the library name the server read out
 * of the text's shebang.
 *
 * Both axes, measured on 8.10.0: a failure cannot lose the library (a compile error, a body registering nothing, a
 * missing shebang and an unknown engine each left `FCALL libredb_ping 0` answering `pong`), and a success can destroy
 * something, since `REPLACE` replaces the whole library and deletes every function the body does not register again.
 * So every plan names what the library registers today (`libraryCollateral`), read in the same round trip as its text,
 * and every apply names what it registers no longer. No Lua parser is involved anywhere: the warning is a catalog fact,
 * never a prediction about the text.
 *
 * WHAT THE PREVIEW CANNOT SHOW. The SDK refuses a sentence or a one-line datum holding a control, format, line or
 * paragraph separator character, since the preview claims to show what is sent. A server's refusal quotes the reader's
 * own token, and a shebang names what the reader wrote, so each such character in a sentence the package writes is a
 * `\u` escape (`shown`); the text sent and the text read are the reader's and the server's, untouched.
 *
 * Every command runs on the session's client: `FUNCTION` is server-scoped, one load is visible from every numbered
 * database and `SELECT` does not change what `FUNCTION LIST` answers, so nothing here depends on the database a borrower
 * of the connection is in. A session opened read-only edits nothing.
 *
 * On Redis 8.10.0 the unit is the library, and a body registering fewer functions deletes the others and reports
 * success.
 */
import { createHash } from "node:crypto";
import {
  applySourceBound,
  EDIT_CHARACTER_LIMIT,
  type EditAnswer,
  type EditApplyAnswer,
  type EditApplyRequest,
  type EditApplyRevision,
  type EditConsequence,
  type EditCurrentAnswer,
  type EditPlanAnswer,
  type EditPlanRequest,
  type EditPosition,
  type EditRefusalClass,
  type EditRequest,
  type EditRevision,
  type EditStep,
  type EditText,
} from "@libredb/provider-sdk/calls";
import { isServerErrorReply, redisError } from "./client";
import { QueryError, RefusedBeforeSendError } from "./kinds";
import {
  assertObjectPathShape,
  findKind,
  messageOf,
  REDIS_OBJECT_MODEL,
  REDIS_SOURCE_PART_ID,
  type RedisObjectModel,
} from "./objects";
import { isStop, liveClient, type RedisSession } from "./session";
import { type CallTime, within } from "./time";

/** The refusal of every edit action on a session opened read-only: an agent-mode session writes nothing. */
const READ_ONLY_SESSION = "A Redis session opened read-only plans and applies no object edit, so nothing was sent.";

/**
 * The command every apply of this strategy sends, as the engine spells it, in one place. Its verb and literal
 * arguments are the plan's own members, and the apply sends the plan's, so the bytes the reader approved in the preview
 * are the bytes the server receives.
 */
const REDIS_LOAD_COMMAND = Object.freeze({ name: "FUNCTION", arguments: Object.freeze(["LOAD", "REPLACE"]) });

/**
 * The error codes whose reader action is "use a different connection", measured on 8.10.0: `NOPERM User ... has no
 * permissions to run the 'function|load' command` from an ACL user without `+function`, and `READONLY You can't write
 * against a read only replica.` from a replica. Redis's first word is its error code.
 */
const REDIS_PRIVILEGE_CODES: readonly string[] = Object.freeze(["NOPERM", "READONLY"]);

/** A character the preview cannot show: a control (C0, DEL, C1), format, line or paragraph separator character. */
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** `text` with each character the preview cannot show written as its `\u` escape, every other character kept. */
function shown(text: string): string {
  return text.replace(UNSHOWABLE, (character) => {
    const code = character.codePointAt(0) as number;
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

/** One library as the edit reads it: its code where the reply carried one, and the functions it registers. */
interface FunctionLibrary {
  readonly code: string | undefined;
  readonly functions: readonly string[];
}

/**
 * The function names a library registers, out of a `FUNCTION LIST` entry's `functions` value, each found by its key
 * `name`, sorted: the server answers them in an internal order, and a warning built from it would change its words
 * between two reads of an unchanged library.
 */
function registeredFunctionNames(value: unknown): string[] {
  const names: string[] = [];
  for (const registered of Array.isArray(value) ? value : []) {
    if (!Array.isArray(registered)) continue;
    for (let index = 0; index + 1 < registered.length; index += 2) {
      if (String(registered[index]) !== "name") continue;
      const name = registered[index + 1];
      if (typeof name === "string") names.push(name);
      break;
    }
  }
  return names.sort((left, right) => left.localeCompare(right));
}

/**
 * One library out of a `FUNCTION LIST LIBRARYNAME <name> WITHCODE` reply, selected byte-equal, with its code and its
 * registered functions from the same round trip, so the warning names the functions of the library whose code the
 * preview shows. The library dictionary is case-sensitive and `LIBRARYNAME` a case-insensitive glob (measured on
 * 8.10.0), so one lookup can answer both `libredb_probe` and `LIBREDB_PROBE`. Undefined is absence: the reply for a
 * library the server does not hold is an empty array, not an error.
 */
function parseFunctionLibrary(reply: unknown, name: string): FunctionLibrary | undefined {
  for (const entry of Array.isArray(reply) ? reply : []) {
    if (!Array.isArray(entry)) continue;
    let matched = false;
    let code: string | undefined;
    let functions: readonly string[] = [];
    for (let index = 0; index + 1 < entry.length; index += 2) {
      const key = String(entry[index]);
      const value = entry[index + 1];
      if (key === "library_name" && value === name) matched = true;
      if (key === "library_code" && typeof value === "string") code = value;
      if (key === "functions") functions = registeredFunctionNames(value);
    }
    if (matched) return { code, functions };
  }
  return undefined;
}

/**
 * The library's revision token: a SHA-256 of its bytes, hex. Sound on this engine because `FUNCTION LIST WITHCODE`
 * answers the bytes as loaded, with no reformatting (measured on 8.10.0), so two reads of an unchanged library are
 * byte-identical. The package alone produces and compares it.
 */
function libraryDigest(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** The command the revision token is a digest of: the library's name is in it, so two libraries' tokens never compare. */
function libraryReadBasis(name: string): string {
  return `FUNCTION LIST LIBRARYNAME ${name} WITHCODE`;
}

/**
 * The library name a text declares on its shebang line, or undefined where its first line does not read as one. The
 * shebang is the library's whole identity: `FUNCTION LOAD` takes no name, so an edited shebang does not fail but
 * writes elsewhere (measured on 8.10.0): a consistent rename creates a second library and leaves this one answering, and
 * the name of another existing library replaces that one wholesale. Undefined is the safe direction, a false refusal;
 * a body with no shebang is refused by the server too (`ERR Missing library metadata`). The engine word is not checked:
 * an unknown one is refused loudly and harmlessly (`ERR Engine 'moon' not found`).
 */
function shebangLibraryName(text: string): string | undefined {
  const [first] = text.split("\n");
  return /^#!\s*(\S+)\s+name=(\S+)\s*$/.exec(first ?? "")?.[2];
}

/** What a collateral warning was read from, and what the read answered: the library's registered functions. */
function libraryFact(name: string, functions: readonly string[]): EditConsequence["fact"] {
  return { source: `FUNCTION LIST LIBRARYNAME ${name}`, observed: functions.join(", ") };
}

/**
 * What a successful load of the library would destroy, from what it registers today: every function, one as readily
 * as two, since `REPLACE` deletes each one the text does not register again and nothing here reads what the text
 * registers (D84, measured live on 8.10.0: a one-function library loaded again with a body registering another name
 * lost the first, and the load reported success). A library the reply names no function of answers none: a load
 * registering nothing is refused (`ERR No functions registered`), so a live server never reaches it, and a warning
 * naming nothing is worse than none.
 */
function libraryCollateral(name: string, functions: readonly string[]): EditConsequence[] {
  if (functions.length === 0) return [];
  return [{ loses: "replaces-whole-container", fact: libraryFact(name, functions) }];
}

/**
 * The reader's own text, recovered from a step alone: each `user` segment names a range of the reader's text, and its
 * bytes sit at a computable offset of the step's text. Undefined where the user segments leave a gap, or where a
 * segment ends before it starts: the SDK's plan check refuses such a segment before Studio stores the plan an apply
 * hands back, so that guard holds a defect only, as Studio's own reader of the same name does.
 */
function userTextOf(step: EditStep): string | undefined {
  const pieces: { readonly start: number; readonly text: string }[] = [];
  let sent = 0;
  for (const segment of step.segments) {
    if (segment.from === "provider") {
      sent += segment.text.length;
      continue;
    }
    const length = segment.end - segment.start;
    if (length < 0) return undefined;
    pieces.push({ start: segment.start, text: step.text.slice(sent, sent + length) });
    sent += length;
  }
  let recovered = "";
  for (const piece of [...pieces].sort((left, right) => left.start - right.start)) {
    if (piece.start > recovered.length) return undefined;
    const overlap = recovered.length - piece.start;
    if (overlap < piece.text.length) recovered += piece.text.slice(overlap);
  }
  return recovered;
}

/**
 * Where an offset into the sent text lands in the reader's text, 1-based on both axes, or `outside` where it is past
 * the end, in a segment the package wrote, or in a step whose user text has a gap: an editor clamps a coordinate past
 * its text in silence, so a position that is not in the reader's text is never a number.
 */
function userPositionOf(step: EditStep, sentOffset: number): EditPosition {
  if (!Number.isInteger(sentOffset) || sentOffset < 0 || sentOffset >= step.text.length) return { within: "outside" };
  let cursor = 0;
  for (const segment of step.segments) {
    const length = segment.from === "provider" ? segment.text.length : segment.end - segment.start;
    if (sentOffset < cursor + length) {
      if (segment.from === "provider") return { within: "outside" };
      const userText = userTextOf(step);
      if (userText === undefined) return { within: "outside" };
      const userOffset = segment.start + (sentOffset - cursor);
      const before = userText.slice(0, userOffset);
      return { within: "user", line: before.split("\n").length, column: userOffset - before.lastIndexOf("\n") };
    }
    cursor += length;
  }
  return { within: "outside" };
}

/**
 * Where a refusal points in the reader's text. A compile error names its line, `user_function:<line>:`, 1-based and
 * counting the shebang line, which is the reader's line 1 (measured on 8.10.0 at two lines), so the map is the
 * identity; it is still read through the step's segments, which refuse a line the reader's text does not have: a body
 * ending in a line break is told of an error on the line after its last (measured), which is `outside`. Every other
 * refusal is about the body as a whole, so it points nowhere.
 */
function redisErrorPosition(payload: EditStep, sentence: string): EditPosition {
  const match = /user_function:(\d+):/.exec(sentence);
  if (match === null) return { within: "none" };
  const line = Number(match[1]);
  let offset = 0;
  for (let seen = 1; seen < line; seen += 1) {
    const next = payload.text.indexOf("\n", offset);
    if (next < 0) return { within: "outside" };
    offset = next + 1;
  }
  return userPositionOf(payload, offset);
}

/** The refusal's sentence where the server's error reply holds no words. */
const NO_WORDS_REFUSED = "Redis refused the load and gave no reason.";

/** The interruption's sentence where the driver's failure holds no words. */
const NO_WORDS_INTERRUPTED =
  "The connection failed while the load was sent, and Redis gave no reason, so whether it was applied is unknown.";

/**
 * A `FUNCTION LOAD` rejection as the outcome it is. The first question is whether the server spoke: a dropped socket
 * rejects with the driver's own error, nobody answering, and the load may have landed, so it is `interrupted` with
 * `committed: "unknown"`, never `rolled-back`, which only a package that opened its own transaction may claim. A server
 * error reply is a refusal in the server's words and its first word as the code: `privilege` for the codes whose
 * reader action is another connection, `definition` for every other, since the shapes measured are all about the body.
 * A failure with no words is answered in the package's own sentence (`NO_WORDS_REFUSED`, `NO_WORDS_INTERRUPTED`) and
 * states no code, since the SDK refuses an answer whose sentence or code is empty.
 */
function redisApplyFailure(payload: EditStep, error: unknown): EditApplyAnswer {
  const words = shown(messageOf(error));
  if (!isServerErrorReply(error)) {
    const sentence = words === "" ? NO_WORDS_INTERRUPTED : words;
    return { outcome: "interrupted", committed: "unknown", sentence };
  }
  const sentence = words === "" ? NO_WORDS_REFUSED : words;
  const code = words.split(" ")[0] as string;
  const refusal: EditRefusalClass = REDIS_PRIVILEGE_CODES.includes(code) ? "privilege" : "definition";
  return {
    outcome: "refused",
    refusal: {
      refusal,
      sentence,
      ...(code === "" ? {} : { code }),
      at: refusal === "privilege" ? { within: "none" } : redisErrorPosition(payload, sentence),
    },
  };
}

/**
 * The kind `kind` of `model` where it accepts an edited definition, with its source language, or the legacy entry
 * guard's refusal: a kind the engine never declared, a declared kind it does not write back, and an editable kind with
 * no language, each in its own sentence.
 */
function editableKind(model: RedisObjectModel, kind: string): { readonly label: string; readonly language: string } {
  const spec = findKind(model, kind);
  if (spec === undefined) throw new QueryError(`Redis declares no object kind "${kind}"`);
  if (spec.acceptsSourceEdits !== true) {
    throw new QueryError(`Redis does not apply an edited definition for the kind "${kind}"`);
  }
  const language = spec.sourceLanguage;
  if (language === undefined || language === null) {
    throw new QueryError(`Redis declares an editable kind "${kind}" and no sourceLanguage to render it with`);
  }
  return { label: spec.label, language };
}

/** The library `path` names, after its kind, its part and its path shape are checked against `model`. */
function addressed(
  model: RedisObjectModel,
  request: EditRequest,
): { readonly name: string; readonly language: string } {
  const spec = editableKind(model, request.kind);
  if (request.partId !== REDIS_SOURCE_PART_ID) {
    throw new QueryError(
      `A Redis ${spec.label.toLowerCase()} has one source part, "${REDIS_SOURCE_PART_ID}", received "${request.partId}"`,
    );
  }
  assertObjectPathShape(model, request.kind, request.path);
  // The last segment, never a fixed position: at a deeper declaration the second segment is a container.
  return { name: request.path[request.path.length - 1] as string, language: spec.language };
}

/**
 * `FUNCTION LIST LIBRARYNAME <name> WITHCODE` on the session's client within `call`, the library selected byte-equal.
 * A read that fails raises: a server refusal leaves the edit knowing nothing of the library, so there is no plan to
 * build and no fact to compare, and the Source pane's own read has already shown the server's words.
 */
async function readLibrary(session: RedisSession, name: string, call: CallTime): Promise<FunctionLibrary | undefined> {
  const hold = await liveClient(session, call);
  try {
    const reply = await within(call, "command", () =>
      hold.client.call("FUNCTION", "LIST", "LIBRARYNAME", name, "WITHCODE"),
    );
    return parseFunctionLibrary(reply, name);
  } catch (error) {
    if (isStop(error)) throw error;
    throw redisError(hold, error);
  }
}

/**
 * The plan: the library read, then three refusals in this order, each before anything is written, then the one
 * command. A definition over the edit bound could only be shown cut, and submitting the cut text back would delete
 * everything past it (the fixture's `libredb_bulk`, 1,000,243 characters, measured). A text identical to the server's
 * bytes would spend a write, an audit row and a round trip on nothing. A text whose shebang names another library, or
 * none, would write elsewhere. A library the server does not hold raises, as its source read does.
 */
async function planEdit(
  session: RedisSession,
  request: EditPlanRequest,
  call: CallTime,
  model: RedisObjectModel,
): Promise<EditPlanAnswer> {
  const { name, language } = addressed(model, request);
  const library = await readLibrary(session, name, call);
  if (library?.code === undefined || library.code.trim() === "") {
    throw new QueryError(`Redis holds no function library called "${name}"`);
  }
  const definition = library.code;
  // Nothing was sent, so no engine reported a position.
  const refuse = (refusal: EditRefusalClass, sentence: string): EditPlanAnswer => ({
    built: false,
    refusal: { refusal, sentence, at: { within: "none" } },
  });
  if (definition.length > EDIT_CHARACTER_LIMIT) {
    return refuse(
      "guard",
      `this definition is ${definition.length.toLocaleString("en-US")} characters and the Source pane is ` +
        `bounded at ${EDIT_CHARACTER_LIMIT.toLocaleString("en-US")} characters, so the text you edited is a ` +
        "truncation of it and submitting it back would delete everything past the bound",
    );
  }
  if (request.text === definition) {
    return refuse("definition", "this text is identical to the definition on the server");
  }
  const declared = shebangLibraryName(request.text);
  if (declared !== name) {
    const wanted = shown(`#!${language} name=${name}`);
    return refuse(
      "identity",
      (declared === undefined
        ? `this text has no library shebang on its first line, so it names no library at all, and the ` +
          `object being edited declares "${wanted}"`
        : `this text declares the library "${shown(declared)}" and the object being edited is "${shown(name)}"`) +
        ". MEASURED on Redis 8.10.0, FUNCTION LOAD takes no name argument and the shebang IS the address: a " +
        "body naming another library creates a second one, or REPLACES an existing one wholesale, and " +
        "either way this object is unchanged and your edit is not where you are looking. Put the original " +
        "name back, or load the new library with a FUNCTION LOAD of your own in the editor",
    );
  }
  return {
    built: true,
    strategy: "replace-in-place-command",
    unit: {
      medium: "command",
      name: REDIS_LOAD_COMMAND.name,
      arguments: [...REDIS_LOAD_COMMAND.arguments],
      // One segment, the whole of it the reader's: the command carries the body verbatim.
      payload: { text: request.text, language, segments: [{ from: "user", start: 0, end: request.text.length }] },
    },
    // None: the load is server-scoped, so nothing it does depends on a session setting another borrower can move.
    session: [],
    revision: { check: "compared", token: libraryDigest(definition), basis: libraryReadBasis(name), scope: "server" },
    consequences: libraryCollateral(name, library.functions),
    preimage: { text: definition, language },
  };
}

/** A library's text as an edit reads it: the empty text where the server holds none, cut at the edit bound. */
function editText(library: FunctionLibrary | undefined, language: string): EditText {
  const bounded = applySourceBound(library?.code ?? "", EDIT_CHARACTER_LIMIT);
  return { text: bounded.text, language, ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }) };
}

/**
 * The apply of a plan Studio sealed, sending the plan's own unit and never the reader's text again, in at most three
 * round trips, in this order. A plan this package never issues (a statement unit, an unavailable revision) raises
 * before any round trip, so it costs nothing and cannot half-apply.
 *
 * 1. The read again, the revision's compare, first, so nothing of the package's sits between the compare and the write:
 *    a library that moved, or was deleted, is `conflict` with its text as read, and nothing is written. It narrows the
 *    window and does not close it; no transaction on this engine spans a read and a load.
 * 2. The load. Its reply is the library name the server read from the shebang; a name other than the addressed one,
 *    byte for byte, is `applied-elsewhere` with the server's reply, never undone, since Redis offers nothing to take it
 *    back with. The plan's shebang check already refused such a text, so this control catches a defect of that check.
 * 3. The read after, for the new revision and for `lost`: the functions the library registered before and does not
 *    now, a catalog fact read after the write. Skipped on `applied-elsewhere`, where the addressed library was not
 *    written.
 */
async function applyEdit(
  session: RedisSession,
  request: EditApplyRequest,
  call: CallTime,
  model: RedisObjectModel,
): Promise<EditApplyAnswer> {
  const { unit } = request;
  if (unit.medium !== "command") {
    throw new QueryError("A Redis object edit plan carries a command unit, received a statement");
  }
  const { name } = addressed(model, request);
  const revision: EditApplyRevision = request.revision;
  if (revision.check === "unavailable") {
    throw new QueryError(`A Redis object edit plan carries a compared revision, received "${revision.check}"`);
  }
  const before = await readLibrary(session, name, call);
  if (libraryDigest(before?.code ?? "") !== revision.token) {
    return { outcome: "conflict", conflict: "object-changed", current: editText(before, unit.payload.language) };
  }
  const hold = await liveClient(session, call);
  let reply: unknown;
  try {
    reply = await within(call, "command", () =>
      hold.client.call(unit.name, ...unit.arguments, unit.payload.text, ...(unit.trailing ?? [])),
    );
  } catch (error) {
    if (isStop(error)) throw error;
    return redisApplyFailure(unit.payload, error);
  }
  const wrote = String(reply);
  if (wrote !== name) return { outcome: "applied-elsewhere", undone: false, wrote: shown(wrote) };
  const after = await readLibrary(session, name, call);
  const applied: EditRevision = {
    check: "compared",
    token: libraryDigest(after?.code ?? ""),
    basis: libraryReadBasis(name),
    scope: "server",
  };
  const registered = after?.functions ?? [];
  const disappeared = (before?.functions ?? []).filter((previous) => !registered.includes(previous));
  if (disappeared.length > 0) {
    return {
      outcome: "applied-with-collateral",
      lost: [{ loses: "replaces-whole-container", fact: libraryFact(name, disappeared) }],
      revision: applied,
    };
  }
  return { outcome: "applied", revision: applied };
}

/**
 * One edit call on the session, against `model`, the manifest's unless a test hands another: the plan, the part's
 * current text, or the apply, by the request's action. A session opened read-only is refused before anything is sent.
 */
export async function redisObjectEdit(
  session: RedisSession,
  request: EditRequest,
  call: CallTime,
  model: RedisObjectModel = REDIS_OBJECT_MODEL,
): Promise<EditAnswer> {
  if (session.agentProfile) throw new RefusedBeforeSendError(READ_ONLY_SESSION);
  switch (request.action) {
    case "plan":
      return planEdit(session, request, call, model);
    case "current": {
      const { name, language } = addressed(model, request);
      const answer: EditCurrentAnswer = { current: editText(await readLibrary(session, name, call), language) };
      return answer;
    }
    case "apply":
      return applyEdit(session, request, call, model);
  }
}
