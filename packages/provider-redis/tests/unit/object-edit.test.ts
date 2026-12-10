/**
 * The function library's edit (`objects.edit`, src/object-edit.ts): the legacy provider suite's "object edit (#789)"
 * titles, over the stand-in driver (tests/helpers/fake-ioredis.ts, its `functionCall` standing for the legacy suite's
 * `mockCall`) in place of `mock.module("ioredis")`. Every answer is read back through the SDK's own check
 * (`checkEditAnswer`), so each is the form Studio reads.
 *
 * The legacy suite drove `buildObjectEdit` and `applyObjectEdit`; the package answers the edit call's three actions,
 * `plan`, `current` and `apply`, and Studio writes what the legacy plan carried beside them (its version, id, time,
 * engine, address and the server's fingerprint), seals it and compares the part's current text before an apply. A
 * plan here is the package's answer, and an apply is handed what Studio hands it: the sealed plan's address, strategy,
 * unit, session pins, revision and consequences, never the reader's text.
 *
 * The legacy titles that swapped a declaration in by spying on `getCapabilities` hand the package a model instead.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  checkEditAnswer,
  EDIT_CHARACTER_LIMIT,
  type EditApplyAnswer,
  type EditApplyRequest,
  type EditCurrentAnswer,
  type EditPlanAnswer,
  type EditRequest,
  type EditSegment,
  type ObjectSourceDocument,
} from "@libredb/provider-sdk/calls";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { redisObjectEdit } from "../../src/object-edit";
import { REDIS_OBJECT_MODEL, type RedisObjectModel, readRedisObjectSource } from "../../src/objects";
import { redisProviderImpl } from "../../src/provider";
import { openRedisSession, type RedisSession } from "../../src/session";
import { testCall } from "../helpers/call";
import { redisInput } from "../helpers/connection";
import { fakeCall, openContext, refusalOf, rejection as refusedCall } from "../helpers/served";
import {
  FakeRedisServer,
  LEGACY_LIBRARY_CODE,
  LEGACY_UPPER_LIBRARY_CODE,
  libraryEntry,
  replyError,
} from "../helpers/fake-ioredis";

/** The library the tests address, and the two libraries the server answers for it. */
const LOWER_NAME = "libredb_probe";
const UPPER_NAME = "LIBREDB_PROBE";
const LIBRARY_LOWER = libraryEntry(LOWER_NAME, ["libredb_ping", "libredb_echo_key"], LEGACY_LIBRARY_CODE);
const LIBRARY_UPPER = libraryEntry(UPPER_NAME, ["LIBREDB_UPPER_PING"], LEGACY_UPPER_LIBRARY_CODE);

/** The reader's edit: the fixture library with `'pong'` changed to `'PONG!'`, a change to the body, not the shebang. */
const EDITED = LEGACY_LIBRARY_CODE.replace("return 'pong'", "return 'PONG!'");
/** The same edit on the one-function library. */
const EDITED_UPPER = LEGACY_UPPER_LIBRARY_CODE.replace("return 'PONG'", "return 'PONG!!'");

/** A two-level declaration, the legacy suite's spied-in shape: the library name is the path's last segment. */
const TWO_LEVELS: RedisObjectModel = {
  ...REDIS_OBJECT_MODEL,
  containerLevels: [
    { id: "catalog", label: "Cluster", labelPlural: "Clusters" },
    { id: "schema", label: "Database", labelPlural: "Databases" },
  ],
};

let server: FakeRedisServer;
let session: RedisSession;

beforeEach(async () => {
  server = new FakeRedisServer();
  session = await openRedisSession(server.driver, buildRedisConnectionOptions(redisInput()), false, testCall());
  server.calls.length = 0;
});

/** Every (command, args) the package sent since the last reset, one line each. */
const commandsSent = (): string[] => server.calls.map((entry) => [entry.command, ...entry.args].join(" "));

/** Every `FUNCTION` command is answered `reply`, whatever it asks. */
function answerAll(reply: unknown): void {
  server.functionCall = () => reply;
}

/** One edit call, its answer held to the SDK's check of its request. */
async function edit<R extends EditRequest>(request: R, model?: RedisObjectModel): Promise<unknown> {
  const answer = await redisObjectEdit(session, request, testCall(), model);
  const check = checkEditAnswer(request, answer);
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

/** The plan request for `text` at `path`. */
const request = (text: string, path: readonly string[] = ["0", LOWER_NAME]) => ({
  action: "plan" as const,
  path,
  kind: "function",
  partId: "definition",
  text,
});

/** A plan answer. */
const plan = async (text: string, path?: readonly string[], model?: RedisObjectModel) =>
  (await edit(request(text, path), model)) as EditPlanAnswer;

/** A plan that was built, or a failed test naming its refusal. */
async function built(text: string, path?: readonly string[], model?: RedisObjectModel) {
  const answer = await plan(text, path, model);
  if (!answer.built) throw new Error(answer.refusal.sentence);
  return answer;
}

/** A plan's refusal, or a failed test when it was built. */
async function refusedPlan(text: string, path?: readonly string[]) {
  const answer = await plan(text, path);
  if (answer.built) throw new Error("expected a refusal");
  return answer.refusal;
}

/** The apply request Studio hands the package for a built plan of `path`: the sealed plan, never the reader's text. */
function applyRequest(
  answer: Extract<EditPlanAnswer, { built: true }>,
  path: readonly string[] = ["0", LOWER_NAME],
): EditApplyRequest {
  return {
    action: "apply",
    path,
    kind: "function",
    partId: "definition",
    strategy: answer.strategy,
    unit: answer.unit,
    session: answer.session,
    revision: answer.revision,
    consequences: answer.consequences,
  };
}

/** An apply's outcome, held to the SDK's check. */
const apply = async (applied: EditApplyRequest, model?: RedisObjectModel) =>
  (await edit(applied, model)) as EditApplyAnswer;

/** The segments laid end to end over the reader's text: what a preview of them shows. */
function renderSegments(text: string, segments: readonly EditSegment[]): string {
  return segments
    .map((segment) => (segment.from === "user" ? text.slice(segment.start, segment.end) : segment.text))
    .join("");
}

/**
 * One apply against a server whose function list changes across the write: `before` is what the library registered
 * when the plan was built and when the apply re-read it, `after` what it registers once the load landed, and `reply`
 * what `FUNCTION LOAD REPLACE` answered, the library name the server read out of the shebang.
 */
async function applyAgainst(options: {
  readonly before: readonly string[];
  readonly after: readonly string[];
  readonly reply: string;
}): Promise<EditApplyAnswer> {
  answerAll([libraryEntry(LOWER_NAME, options.before, LEGACY_LIBRARY_CODE)]);
  const answer = await built(EDITED);
  let lists = 0;
  server.functionCall = (args) => {
    if (args[0] === "LOAD") return options.reply;
    lists += 1;
    return lists === 1
      ? [libraryEntry(LOWER_NAME, options.before, LEGACY_LIBRARY_CODE)]
      : [libraryEntry(LOWER_NAME, options.after, EDITED)];
  };
  server.calls.length = 0;
  return apply(applyRequest(answer));
}

/** The same apply, with the load rejecting with `failure`, a server's error reply or a driver's own failure. */
async function applyWithLoadFailure(failure: unknown): Promise<EditApplyAnswer> {
  answerAll([LIBRARY_LOWER]);
  const answer = await built(EDITED);
  server.functionCall = (args) => {
    if (args[0] === "LOAD") throw failure;
    return [LIBRARY_LOWER];
  };
  return apply(applyRequest(answer));
}

const applyWithRedisError = (message: string) => applyWithLoadFailure(replyError(message));

/** The call's failure, or a failed test when it answered. */
async function rejection(run: () => Promise<unknown>): Promise<Error> {
  return run().then(
    () => new Error("the call answered"),
    (failure: Error) => failure,
  );
}

describe("object edit (#789)", () => {
  test("declares acceptsSourceEdits on the function library and NOT on the key pattern", () => {
    const kinds = REDIS_OBJECT_MODEL.objectKinds;
    expect(kinds.filter((kind) => kind.acceptsSourceEdits === true).map((kind) => kind.id)).toEqual(["function"]);
    // `keyspace` is a prefix grouping the server derived from a bounded SCAN: nobody wrote a definition for it.
    expect(kinds.filter((kind) => kind.acceptsSourceEdits !== true).map((kind) => kind.id)).toEqual(["keyspace"]);
  });

  test("every function part the reader is shown carries the edit affordance", async () => {
    const part = async (limit?: number) => {
      const document: ObjectSourceDocument = await readRedisObjectSource(
        session,
        { path: ["0", LOWER_NAME], kind: "function" },
        testCall(),
        REDIS_OBJECT_MODEL,
        limit,
      );
      const [first] = document.parts;
      if (!("text" in first)) throw new Error("the fixture library is readable");
      return first;
    };
    expect((await part()).edit).toEqual({ offered: true });
    // A part cut by its caller's bound offers it too: the bound is the request's, and the same library read without
    // one is whole; the plan refuses a definition over the edit bound itself.
    const cut = await part(10);
    expect(cut.truncated?.limit).toBe(10);
    expect(cut.edit).toEqual({ offered: true });
  });

  // The affordance is read off the declaration, and its false arm is given a population: a kind that has source and
  // does not accept edits. The absent member and an `offered: false` are different facts.
  test("a kind that declares source and NOT edits is read with no edit affordance at all", async () => {
    const model: RedisObjectModel = {
      ...REDIS_OBJECT_MODEL,
      // oxlint-disable-next-line no-map-spread -- the manifest's kinds are frozen data, so the changed kind is a copy.
      objectKinds: REDIS_OBJECT_MODEL.objectKinds.map((kind) =>
        kind.id === "function" ? { ...kind, acceptsSourceEdits: false } : kind,
      ),
    };
    const document = await readRedisObjectSource(
      session,
      { path: ["0", LOWER_NAME], kind: "function" },
      testCall(),
      model,
    );
    const [part] = document.parts;
    if (!("text" in part)) throw new Error("the fixture library is readable");
    expect(part.edit).toBeUndefined();
  });

  test("the build reads WITHCODE and selects the library BYTE FOR BYTE", async () => {
    // `LIBRARYNAME` is a case-insensitive glob over a case-sensitive dictionary, so the reply can hold more than one
    // library and the selection is a byte comparison of `library_name`.
    answerAll([LIBRARY_UPPER, LIBRARY_LOWER]);
    const answer = await built(EDITED);
    expect(answer.preimage).toEqual({ text: LEGACY_LIBRARY_CODE, language: "lua" });
    expect(commandsSent()).toEqual(["FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE"]);
  });

  test("the unit is a COMMAND, and the payload is the reader's bytes verbatim", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    expect(answer.unit).toEqual({
      medium: "command",
      name: "FUNCTION",
      arguments: ["LOAD", "REPLACE"],
      payload: { text: EDITED, language: "lua", segments: [{ from: "user", start: 0, end: EDITED.length }] },
    });
    // There is no splice, so a compile error's line number is already the reader's own.
    expect(answer.strategy).toBe("replace-in-place-command");
    expect(answer.session).toEqual([]);
  });

  test("the revision is a content hash of the bytes the read answered", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    expect(answer.revision).toEqual({
      check: "compared",
      token: createHash("sha256").update(LEGACY_LIBRARY_CODE).digest("hex"),
      basis: "FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE",
      scope: "server",
    });
  });

  test("the payload's segment map renders back to the payload's own bytes", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    if (answer.unit.medium !== "command") throw new Error("narrowing");
    const { payload } = answer.unit;
    expect(renderSegments(EDITED, payload.segments)).toBe(payload.text);
  });

  test("the SHEBANG is the identity, and a consistent rename is refused", async () => {
    // A consistent rename of the library and its functions succeeds on the server, creates a second library and
    // leaves the original answering, so the reader's edit would be nowhere on the screen.
    answerAll([LIBRARY_LOWER]);
    const refusal = await refusedPlan(EDITED.replace("name=libredb_probe", "name=libredb_probe_v2"));
    expect(refusal.refusal).toBe("identity");
  });

  test("a text with no shebang names no library, so it names not this one", async () => {
    answerAll([LIBRARY_LOWER]);
    const refusal = await refusedPlan(EDITED.split("\n").slice(1).join("\n"));
    expect(refusal.refusal).toBe("identity");
    expect(refusal.at).toEqual({ within: "none" });
    expect(refusal.sentence).toContain("#!lua name=libredb_probe");
  });

  test("a shebang differing only in CASE is a different library, and is refused", async () => {
    answerAll([LIBRARY_LOWER]);
    const refusal = await refusedPlan(EDITED.replace("name=libredb_probe", "name=LIBREDB_PROBE"));
    expect(refusal.refusal).toBe("identity");
  });

  test("THE COLLATERAL RUNS IN BOTH DIRECTIONS, over a fixture that holds one of each", async () => {
    answerAll([LIBRARY_LOWER]);
    expect((await built(EDITED)).consequences).toEqual([
      {
        loses: "replaces-whole-container",
        fact: { source: "FUNCTION LIST LIBRARYNAME libredb_probe", observed: "libredb_echo_key, libredb_ping" },
      },
    ]);
    // The empty direction: a reply the parser reads a library out of and no functions list. A live server cannot
    // produce it (a load registering nothing is refused), and a warning naming nothing is worse than none.
    answerAll([["library_name", LOWER_NAME, "engine", "LUA", "library_code", LEGACY_LIBRARY_CODE]]);
    expect((await built(EDITED)).consequences).toEqual([]);
  });

  test("a ONE-function library names that function, because the apply can lose it and does", async () => {
    answerAll([LIBRARY_UPPER]);
    const one = await built(EDITED_UPPER, ["0", UPPER_NAME]);
    expect(one.consequences).toEqual([
      {
        loses: "replaces-whole-container",
        fact: { source: `FUNCTION LIST LIBRARYNAME ${UPPER_NAME}`, observed: "LIBREDB_UPPER_PING" },
      },
    ]);
  });

  test("the consequence's observed value is sorted, so two reads word it the same", async () => {
    answerAll([libraryEntry(LOWER_NAME, ["libredb_ping", "libredb_echo_key"], LEGACY_LIBRARY_CODE)]);
    const first = await built(EDITED);
    answerAll([libraryEntry(LOWER_NAME, ["libredb_echo_key", "libredb_ping"], LEGACY_LIBRARY_CODE)]);
    const second = await built(EDITED);
    expect(first.consequences).toEqual(second.consequences);
  });

  test("a text identical to the server's bytes is refused rather than applied for nothing", async () => {
    answerAll([LIBRARY_LOWER]);
    const refusal = await refusedPlan(LEGACY_LIBRARY_CODE);
    expect(refusal.refusal).toBe("definition");
    expect(refusal.sentence).toContain("identical");
  });

  test("a definition over the read bound is refused, and the fixture holds one", async () => {
    const oversized = `#!lua name=libredb_bulk\n--[[${"-".repeat(1_000_100)}]]\nredis.register_function('libredb_bulk_ping', function() return 'bulk' end)`;
    expect(oversized.length).toBeGreaterThan(EDIT_CHARACTER_LIMIT);
    answerAll([libraryEntry("libredb_bulk", ["libredb_bulk_ping"], oversized)]);
    const refusal = await refusedPlan(oversized.slice(0, 24), ["0", "libredb_bulk"]);
    expect(refusal.refusal).toBe("guard");
    expect(refusal.sentence).toContain(oversized.length.toLocaleString("en-US"));
  });

  test("a library the server does not hold RAISES, because an empty reply is absence", async () => {
    answerAll([]);
    const error = await rejection(() => edit(request(EDITED, ["0", "no_such_library"])));
    expect(error.message).toMatch(/Redis holds no function library called "no_such_library"/);
  });

  test("the entry guards refuse a kind, a part and a path shape, each by name", async () => {
    expect((await rejection(() => edit({ ...request(EDITED), kind: "stream" }))).message).toMatch(
      /Redis declares no object kind "stream"/,
    );
    expect((await rejection(() => edit({ ...request(EDITED), kind: "keyspace" }))).message).toMatch(
      /Redis does not apply an edited definition for the kind "keyspace"/,
    );
    expect((await rejection(() => edit({ ...request(EDITED), partId: "body" }))).message).toMatch(
      /one source part, "definition", received "body"/,
    );
    expect((await rejection(() => edit(request(EDITED, [])))).message).toMatch(/\[database, name\]/);
  });

  test("the build follows a two-level declaration to the library name it binds", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED, ["main", "3", LOWER_NAME], TWO_LEVELS);
    expect(commandsSent()).toEqual(["FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE"]);
    expect(answer.consequences[0]?.fact.source).toBe("FUNCTION LIST LIBRARYNAME libredb_probe");
  });

  test("a body that registers BOTH functions is `applied`", async () => {
    const outcome = await applyAgainst({
      before: ["libredb_echo_key", "libredb_ping"],
      after: ["libredb_echo_key", "libredb_ping"],
      reply: "libredb_probe",
    });
    expect(outcome.outcome).toBe("applied");
  });

  test("the apply sends the PLAN'S OWN unit, between a re-read and a re-read", async () => {
    await applyAgainst({ before: ["libredb_ping"], after: ["libredb_ping"], reply: "libredb_probe" });
    expect(commandsSent()).toEqual([
      "FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE",
      `FUNCTION LOAD REPLACE ${EDITED}`,
      "FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE",
    ]);
  });

  test("the applied outcome carries the NEW revision, never the one the plan came with", async () => {
    const outcome = await applyAgainst({ before: ["libredb_ping"], after: ["libredb_ping"], reply: "libredb_probe" });
    if (outcome.outcome !== "applied") throw new Error("narrowing");
    expect(outcome.revision).toEqual({
      check: "compared",
      token: createHash("sha256").update(EDITED).digest("hex"),
      basis: "FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE",
      scope: "server",
    });
  });

  test("a body that registers only ONE is `applied-with-collateral` naming what disappeared", async () => {
    // `lost` is a catalog fact read after the apply: the plan said what would be lost, this says what was.
    const outcome = await applyAgainst({
      before: ["libredb_echo_key", "libredb_ping"],
      after: ["libredb_ping"],
      reply: "libredb_probe",
    });
    if (outcome.outcome !== "applied-with-collateral") throw new Error("narrowing");
    expect(outcome.lost).toEqual([
      {
        loses: "replaces-whole-container",
        fact: { source: "FUNCTION LIST LIBRARYNAME libredb_probe", observed: "libredb_echo_key" },
      },
    ]);
  });

  test("every function the apply reports LOST was named in the plan, at ONE function", async () => {
    const before = ["libredb_ping"];
    answerAll([libraryEntry(LOWER_NAME, before, LEGACY_LIBRARY_CODE)]);
    const answer = await built(EDITED);
    let lists = 0;
    server.functionCall = (args) => {
      if (args[0] === "LOAD") return LOWER_NAME;
      lists += 1;
      return lists === 1
        ? [libraryEntry(LOWER_NAME, before, LEGACY_LIBRARY_CODE)]
        : [libraryEntry(LOWER_NAME, ["libredb_other"], EDITED)];
    };
    const outcome = await apply(applyRequest(answer));
    if (outcome.outcome !== "applied-with-collateral") throw new Error("narrowing");
    expect(outcome.lost).toEqual([
      {
        loses: "replaces-whole-container",
        fact: { source: "FUNCTION LIST LIBRARYNAME libredb_probe", observed: "libredb_ping" },
      },
    ]);
    const warned = answer.consequences.flatMap((consequence) => consequence.fact.observed.split(", "));
    const lost = outcome.lost.flatMap((entry) => entry.fact.observed.split(", "));
    expect(lost.length).toBeGreaterThan(0);
    expect(lost.filter((name) => !warned.includes(name))).toEqual([]);
  });

  test("a reply naming a DIFFERENT library is `applied-elsewhere` carrying the server's own reply", async () => {
    const outcome = await applyAgainst({
      before: ["libredb_ping"],
      after: ["libredb_ping"],
      reply: "libredb_probe_v2",
    });
    expect(outcome).toEqual({ outcome: "applied-elsewhere", undone: false, wrote: "libredb_probe_v2" });
  });

  test("a reply differing from the addressed name ONLY IN CASE is `applied-elsewhere` too", async () => {
    const outcome = await applyAgainst({ before: ["libredb_ping"], after: ["libredb_ping"], reply: UPPER_NAME });
    expect(outcome).toEqual({ outcome: "applied-elsewhere", undone: false, wrote: UPPER_NAME });
  });

  test("a read-only replica maps to PRIVILEGE, because the reader's action is the same", async () => {
    const outcome = await applyWithRedisError("READONLY You can't write against a read only replica.");
    if (outcome.outcome !== "refused") throw new Error("narrowing");
    expect(outcome.refusal.refusal).toBe("privilege");
  });

  test("an ACL refusal maps to PRIVILEGE too, and carries the server's own sentence", async () => {
    const sentence = "NOPERM User libredb_nofunction has no permissions to run the 'function|load' command";
    const outcome = await applyWithRedisError(sentence);
    if (outcome.outcome !== "refused") throw new Error("narrowing");
    expect(outcome.refusal).toEqual({ refusal: "privilege", sentence, code: "NOPERM", at: { within: "none" } });
  });

  test("a compile error's line number is already the READER's, because there is no splice", async () => {
    const outcome = await applyWithRedisError(
      "ERR Error compiling function: user_function:4: unexpected symbol near 'retur'",
    );
    if (outcome.outcome !== "refused") throw new Error("narrowing");
    expect(outcome.refusal.refusal).toBe("definition");
    expect(outcome.refusal.at).toEqual({ within: "user", line: 4, column: 1 });
  });

  test("a line number past the end of the reader's text is OUTSIDE, never clamped", async () => {
    const outcome = await applyWithRedisError(
      "ERR Error compiling function: user_function:400: unexpected symbol near 'retur'",
    );
    if (outcome.outcome !== "refused") throw new Error("narrowing");
    expect(outcome.refusal.at).toEqual({ within: "outside" });
  });

  test("a line the reader's text does not have is OUTSIDE, and a trailing newline makes one", async () => {
    const unterminated = "#!lua name=libredb_probe\nlocal function ping(keys, args)\n";
    const refusedAt = async (text: string, sentence: string) => {
      answerAll([LIBRARY_LOWER]);
      const answer = await built(text);
      server.functionCall = (args) => {
        if (args[0] === "LOAD") throw replyError(sentence);
        return [LIBRARY_LOWER];
      };
      const outcome = await apply(applyRequest(answer));
      if (outcome.outcome !== "refused") throw new Error("narrowing");
      return outcome.refusal.at;
    };
    expect(
      await refusedAt(
        unterminated,
        "ERR Error compiling function: user_function:3: 'end' expected (to close 'function' at line 2) near '<eof>'",
      ),
    ).toEqual({ within: "outside" });
    // The control: the same body without the newline, where the engine's number is a line the reader has.
    expect(
      await refusedAt(
        unterminated.trimEnd(),
        "ERR Error compiling function: user_function:2: 'end' expected near '<eof>'",
      ),
    ).toEqual({ within: "user", line: 2, column: 1 });
  });

  test("the command line is the PLAN'S, verb and arguments included", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    if (answer.unit.medium !== "command") throw new Error("narrowing");
    server.functionCall = (args) => (args[0] === "LOAD" ? LOWER_NAME : [LIBRARY_LOWER]);
    server.calls.length = 0;
    await apply({ ...applyRequest(answer), unit: { ...answer.unit, arguments: ["LOAD"] } });
    expect(commandsSent()[1]).toBe(`FUNCTION LOAD ${EDITED}`);
  });

  test("the engine's other refusals are `definition` with the engine's own words", async () => {
    for (const sentence of [
      "ERR No functions registered",
      "ERR Missing library metadata",
      "ERR Engine 'moon' not found",
      "ERR Function libredb_ping already exists",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is planned and applied in turn on the one server.
      const outcome = await applyWithRedisError(sentence);
      if (outcome.outcome !== "refused") throw new Error("narrowing");
      expect(outcome.refusal).toEqual({ refusal: "definition", sentence, code: "ERR", at: { within: "none" } });
    }
  });

  test("a TRANSPORT failure is INTERRUPTED and never a refusal", async () => {
    // Nobody answering is not the server answering no, and the load may have landed.
    const outcome = await applyWithLoadFailure(new Error("Connection is closed."));
    expect(outcome).toEqual({ outcome: "interrupted", committed: "unknown", sentence: "Connection is closed." });
  });

  test("a library that moved between the read and the write is a CONFLICT, and nothing is sent", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    const moved = `${LEGACY_LIBRARY_CODE}\n-- somebody else got here first`;
    answerAll([libraryEntry(LOWER_NAME, ["libredb_ping"], moved)]);
    server.calls.length = 0;
    const outcome = await apply(applyRequest(answer));
    expect(outcome).toEqual({
      outcome: "conflict",
      conflict: "object-changed",
      current: { text: moved, language: "lua" },
    });
    expect(commandsSent()).toEqual(["FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE"]);
  });

  test("a library DELETED between the read and the write conflicts with the empty text", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    answerAll([]);
    const outcome = await apply(applyRequest(answer));
    if (outcome.outcome !== "conflict" || outcome.conflict !== "object-changed") throw new Error("narrowing");
    expect(outcome.current.text).toBe("");
  });

  test("a plan carrying an UNAVAILABLE revision is not one this provider issued, and it raises", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    server.calls.length = 0;
    const error = await rejection(() =>
      edit({
        ...applyRequest(answer),
        revision: { check: "unavailable", reason: "this provider publishes no revision" },
      }),
    );
    expect(error.message).toMatch(/carries a compared revision, received "unavailable"/);
    // It raises before the re-read and the write, so a foreign plan costs no round trip and cannot half-apply.
    expect(commandsSent()).toEqual([]);
  });

  test("a plan carrying a STATEMENT unit is not one this provider issued, and it raises", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    const error = await rejection(() =>
      edit({
        ...applyRequest(answer),
        unit: {
          medium: "statement",
          steps: [{ text: "SELECT 1", language: "sql", segments: [{ from: "provider", text: "SELECT 1" }] }],
        },
      }),
    );
    expect(error.message).toMatch(/carries a command unit, received a statement/);
  });

  test("the apply re-resolves the kind on the DECLARATION, and refuses one it will not write", async () => {
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED);
    const error = await rejection(() => edit({ ...applyRequest(answer), kind: "keyspace" }));
    expect(error.message).toMatch(/Redis does not apply an edited definition for the kind "keyspace"/);
  });

  test("the apply follows a two-level declaration to the library name it binds", async () => {
    const path = ["main", "3", LOWER_NAME];
    answerAll([LIBRARY_LOWER]);
    const answer = await built(EDITED, path, TWO_LEVELS);
    let lists = 0;
    server.functionCall = (args) => {
      if (args[0] === "LOAD") return LOWER_NAME;
      lists += 1;
      return lists === 1 ? [LIBRARY_LOWER] : [libraryEntry(LOWER_NAME, ["libredb_ping"], EDITED)];
    };
    server.calls.length = 0;
    const outcome = await apply(applyRequest(answer, path), TWO_LEVELS);
    expect(outcome.outcome).toBe("applied-with-collateral");
    expect(commandsSent()[0]).toBe("FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE");
  });
});

describe("what the package's edit call answers beyond the legacy titles", () => {
  test("the current read answers the library's text as a plan reads it, cut at the edit bound, or empty when absent", async () => {
    const current = async () =>
      (
        (await edit({
          action: "current",
          path: ["0", LOWER_NAME],
          kind: "function",
          partId: "definition",
        })) as EditCurrentAnswer
      ).current;
    answerAll([LIBRARY_UPPER, LIBRARY_LOWER]);
    expect(await current()).toEqual({ text: LEGACY_LIBRARY_CODE, language: "lua" });
    expect(commandsSent()).toEqual(["FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE"]);
    // A library the server no longer holds is the empty text, which differs from every text a plan read.
    answerAll([]);
    expect(await current()).toEqual({ text: "", language: "lua" });
    // A text over the edit bound is cut there and marked, so Studio's compare reads it as changed.
    const oversized = `#!lua name=libredb_probe\n--[[${"-".repeat(EDIT_CHARACTER_LIMIT)}]]`;
    answerAll([libraryEntry(LOWER_NAME, ["libredb_ping"], oversized)]);
    const cut = await current();
    expect(cut.text).toBe(oversized.slice(0, EDIT_CHARACTER_LIMIT));
    expect(cut.truncated?.limit).toBe(EDIT_CHARACTER_LIMIT);
  });

  test("a read the server refuses raises in the server's words, and nothing is written", async () => {
    server.functionCall = () => {
      throw replyError("NOPERM User probe has no permissions to run the 'function|list' command");
    };
    const error = await rejection(() => edit(request(EDITED)));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: NOPERM User probe has no permissions to run the 'function|list' command");
    expect(commandsSent()).toEqual(["FUNCTION LIST LIBRARYNAME libredb_probe WITHCODE"]);
  });

  test("a server refusal holding a character the preview cannot show answers it as an escape", async () => {
    // A compile error quotes the reader's own token, which may be a format or control character; the SDK refuses a
    // sentence holding one, so the package writes each such character as a \u escape and keeps every other word.
    const sentence = "ERR Error compiling function: user_function:2: unexpected symbol near '\u202E'";
    const outcome = await applyWithRedisError(sentence);
    if (outcome.outcome !== "refused") throw new Error("narrowing");
    expect(outcome.refusal.sentence).toBe(
      "ERR Error compiling function: user_function:2: unexpected symbol near '\\u202e'",
    );
    expect(outcome.refusal.at).toEqual({ within: "user", line: 2, column: 1 });
  });

  test("a shebang naming a library with a character the preview cannot show is refused, the character escaped", async () => {
    answerAll([LIBRARY_LOWER]);
    const refusal = await refusedPlan(EDITED.replace("name=libredb_probe", "name=libredb\u200Bprobe"));
    expect(refusal.refusal).toBe("identity");
    expect(refusal.sentence).toContain('this text declares the library "libredb\\u200bprobe"');
  });

  test("a session opened read-only plans, reads and applies no edit, and sends nothing", async () => {
    session = await openRedisSession(server.driver, buildRedisConnectionOptions(redisInput()), true, testCall());
    answerAll([LIBRARY_LOWER]);
    server.calls.length = 0;
    for (const call of [
      request(EDITED),
      { action: "current" as const, path: ["0", LOWER_NAME], kind: "function", partId: "definition" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each action is refused in turn on the one session.
      const error = await rejection(() => redisObjectEdit(session, call, testCall()));
      expect(error).toBeInstanceOf(RefusedBeforeSendError);
      expect(error.message).toBe(
        "A Redis session opened read-only plans and applies no object edit, so nothing was sent.",
      );
    }
    expect(commandsSent()).toEqual([]);
  });

  test("a server refusal with no words is refused in a sentence of the package's own, with no code", async () => {
    // The SDK refuses a refusal whose sentence or code is empty, so the server's empty error reply would leave Studio
    // an answer off its form; the package names the refusal itself and states no code it was not given.
    const outcome = await applyWithRedisError("");
    expect(outcome).toEqual({
      outcome: "refused",
      refusal: {
        refusal: "definition",
        sentence: "Redis refused the load and gave no reason.",
        at: { within: "none" },
      },
    });
  });

  test("a driver failure with no words is an interruption in a sentence of the package's own", async () => {
    const outcome = await applyWithLoadFailure(new Error(""));
    expect(outcome).toEqual({
      outcome: "interrupted",
      committed: "unknown",
      sentence:
        "The connection failed while the load was sent, and Redis gave no reason, so whether it was applied is unknown.",
    });
  });

  test("the record serves a function library edit's plan, current text and apply through objects.edit, and a refusal leaves as the package's kind", async () => {
    const record = redisProviderImpl({ driver: server.driver, now: () => 0 });
    const { handle } = await record.open(openContext({ host: "127.0.0.1", port: 6379 }));
    const edit = record.objects?.edit;
    if (edit === undefined) throw new Error("the record serves no objects.edit");
    answerAll([LIBRARY_LOWER]);
    const planned = await edit(handle, request(EDITED), fakeCall());
    const plan = checkEditAnswer(request(EDITED), planned);
    if (plan.kind !== "read" || !(plan.answer as EditPlanAnswer).built) throw new Error("the plan was not built");
    const current = { action: "current" as const, path: ["0", LOWER_NAME], kind: "function", partId: "definition" };
    const read = checkEditAnswer(current, await edit(handle, current, fakeCall()));
    expect(read.kind).toBe("read");
    server.functionCall = (args) => (args[0] === "LOAD" ? LOWER_NAME : [LIBRARY_LOWER]);
    const applied = applyRequest(plan.answer as Extract<EditPlanAnswer, { built: true }>);
    const outcome = checkEditAnswer(applied, await edit(handle, applied, fakeCall()));
    if (outcome.kind !== "read") throw new Error("the SDK refused the apply's answer");
    expect((outcome.answer as EditApplyAnswer).outcome).toBe("applied");
    const refused = await refusedCall(edit(handle, { ...request(EDITED), kind: "keyspace" }, fakeCall()));
    expect(refusalOf(refused)).toMatchObject({ kind: "query" });
    await record.close(handle, fakeCall());
  });
});
