import { NextRequest } from "next/server";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { KeyScanShape as DeclaredKeyScanShape } from "@libredb/provider-sdk/manifest";
import { keyScanCountRefusal, keyScanCursorRefusal, keyScanLevelRefusal, keyScanPage } from "@/lib/api/key-scan";
import {
  handleObjectRequest,
  ObjectRouteError,
  optionalDatabase,
  requireString,
  type TreeRequestContext,
} from "@/lib/api/object-route";
import { capabilityKeyScan } from "@/lib/db/client-capabilities";
import { declaredSessionModel, type EngineConnection, type EngineRecord } from "@/lib/db/server-catalog";
import { quoteTypeId } from "@/lib/db/type-id";
import { scrubKeyScanPage } from "@/lib/db/operations/provider-text";
import {
  keyScanShape,
  type KeyScanCapability,
  type KeyScanOptions,
  type KeyScanPage,
  type KeyScanShape,
} from "@/lib/db/types";
import { runRecorded } from "@/lib/query-events/recorded-run";

export const dynamic = "force-dynamic";

/**
 * One page of a resumable walk of an engine's own key space.
 *
 * WHY THIS IS NOT AN OBJECT ROUTE. `listObjects` answers a whole folder in one call and is
 * finite by definition, which is true of every catalog-backed engine and false of a key-value engine's key
 * space: there is no prefix index to list from, only `SCAN`, and `SCAN` answers a cursor
 * rather than a listing. A caller that stops at one page holds a SAMPLE, and the only way to
 * hold more is to come back with the cursor it was given. That is a different contract, so it
 * is a different route rather than a flag on an existing one — `includeColumns`-style options
 * on the object routes are exactly how a whole-database eager read got built once before.
 *
 * THE CALLER OWNS THE CURSOR, so this route holds no session and a page costs one round trip.
 * Nothing is cached between two calls, which is what makes `Scan more` a button rather than a
 * state machine, and what lets a cursor survive a reload: a `decimal` cursor is a position in a
 * hash table, not a handle on this process.
 *
 * THE GATE IS THE RECORD'S OFFER. An engine whose record does not offer the key scan, one whose package offers no
 * `objects.keyScan`, is refused by name before any open (`handleObjectRequest`).
 *
 * NO DEFAULTS ARE INVENTED FOR A BAD BATCH SIZE. `count` above `maxCount` is refused rather
 * than clamped: clamping would answer a request for 10,000 with 1,000 and say nothing, and the
 * caller can always ask again. `count` is optional, and its default comes from the provider's
 * own declaration rather than from a number written here — two defaults for one engine is how
 * a panel and its provider come to disagree about what a batch is.
 *
 * THE CURSOR AND THE PATTERN ARE READ IN THE DECLARED SHAPE (spec 3.4, 4.6), and neither is parsed. A
 * `decimal` cursor is shape-checked as a run of digits: such cursors are opaque, and their
 * decimal spelling is an implementation detail (`SCAN` also accepts `MATCH`-independent reverse-binary
 * forms on a rehashing table), so the check refuses an obviously malformed one in this route's own
 * words while leaving the value itself untouched on the way through. An `opaque` cursor is
 * any non-empty string, passed through as it came, because only the provider that wrote it can read
 * it and that provider refuses one it did not write. A `glob` pattern is trimmed and forwarded; a
 * `prefix` pattern is forwarded as typed, because it is bytes and ` a/` is a different range from
 * `a/`.
 *
 * `database` IS TAKEN ONLY WHERE THERE IS ONE TO NAME. It names the numbered database a walk reads,
 * so an engine that declares a walk and no container level (its connection is one key space)
 * is refused it in this route's own words rather than handed a number it has no use for (spec 3.4).
 * `containerDepth` is the rule the Keys panel applies before it sends one at all.
 *
 * `level: true` ASKS FOR ONE LEVEL (Keys panel levels, spec 3.3).
 * Only an engine whose shape states `levels` takes it; any other value is refused, and a request without it forwards exactly the four fields it always did.
 *
 * A PROVIDER PACKAGE'S WALK (docs/providers/CONTRACT.md, clause C-117) is its `objects.keyScan`, walked on its record's
 * editor session through the host core (`keyScanPage` in src/lib/api/key-scan.ts) under the shape its declaration
 * states (`objects.keyScan` of its object model), which `handleObjectRequest` hands its `run` for any record that offers
 * the key scan. The request is read by `walkRequest` and refused before the call: a `database` is taken exactly where
 * the declared shape states `database: "numbered"`, and handed to the package on its request, never applied to the
 * connection, so the walk runs on the stored connection's own session; a shape that states none is refused one,
 * whatever the model's levels; and its `levels` reach `walkRequest` as capabilities (`capabilityKeyScan`), so a
 * `level` is forwarded to a package whose shape states levels and refused to one whose shape states none. An `opaque`
 * cursor is then held to the SDK's spelling (`keyScanCursorRefusal`: a bounded run of a closed character set), refused
 * 400 before the call, and otherwise handed over as it came. The host core holds the request to the shape again and
 * the page to `checkKeyScanAnswer`, which holds a level page to its level, so this route checks no page itself. Its
 * sentences reach the client as the record grants the engine its words, and the page is recorded as a `key-scan`
 * event.
 *
 * Budget: shared, through `handleObjectRequest`, with the object routes and `POST /api/db/query`
 * (`src/lib/api/object-route.ts`). A walk a person drives with a progress bar spends the same
 * allowance their statements do, which is why `Scan all` loops client-side on this route rather
 * than asking the server for one unbounded walk.
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/keys/scan",
    // A provider package's walk, on its editor session through the host core, under the shape its declaration states:
    // a numbered database is taken exactly where the shape states one, and refused otherwise, and a level is taken
    // exactly where the shape states levels.
    async (target, body, context) => {
      const shape = declaredKeyScan(context.engine);
      const forwarded = walkRequest(context.engine.id, capabilityKeyScan(shape), shape.database === "numbered", body);
      // An opaque cursor is held to the SDK's spelling here, so one the session would refuse is the caller's mistake,
      // answered in this route's words before the call; a decimal one already met the same rule in `readCursor`.
      const cursorRefusal = keyScanCursorRefusal(shape, forwarded.cursor);
      if (cursorRefusal !== undefined) throw new ObjectRouteError(cursorRefusal, 400);
      return await recordedPage(context, forwarded, async () =>
        scrubKeyScanPage(context.words, await keyScanPage(target, forwarded, req.signal, context.route)),
      );
    },
    { request: "keyScan" },
  );
}

/**
 * The key scan shape `engine`'s declaration states, which the host core holds the package's session to: a record offers
 * the key scan only where its package offers `objects.keyScan`, and admission requires a shape of every engine of such
 * a package (docs/providers/CONTRACT.md, clause C-117).
 *
 * @throws {Error} A host defect, naming the engine, when the declaration states none.
 */
function declaredKeyScan(engine: EngineRecord): DeclaredKeyScanShape {
  const shape = declaredSessionModel(engine)?.keyScan ?? absentReading("engines[].objects.keyScan");
  if (shape === null) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} offers the key scan and its declaration states no key scan shape, which admission refuses: a host defect.`,
    );
  }
  return shape;
}

/**
 * The page request `body` asks of a walk of `capability`'s shape:
 * the cursor, the pattern and the count in the declared shape (`readCursor`, `readPattern`, `readCount`), a `database`
 * refused where `takesDatabase` is false, which names a walk with no numbered database to name, and a `level` other
 * than the literal `true`, or one asked of a walk that declares no levels (`keyScanLevelRefusal`), each in this route's
 * own words naming `type`, the engine's id.
 */
function walkRequest(
  type: string,
  capability: KeyScanCapability,
  takesDatabase: boolean,
  body: Record<string, unknown>,
): KeyScanOptions {
  const shape = keyScanShape(capability);
  const options = {
    cursor: readCursor(body, shape),
    pattern: readPattern(body, shape),
    count: readCount(body, capability),
    // Absent means the provider's own session database, which is the provider's answer to give:
    // `SELECT` state lives on the connection and not in this route.
    database: optionalDatabase(body, "database"),
  };
  if (options.database !== undefined && !takesDatabase) {
    throw new ObjectRouteError(
      `${type} walks one key space and declares no database level: "database" names the numbered ` +
        `database to walk, and this engine has none to name`,
      400,
    );
  }
  // Read after the database refusal, so a request that engine refused before "level" existed is
  // refused in the same words now.
  const levelRefusal = keyScanLevelRefusal(type, capability.levels !== undefined, body.level);
  if (levelRefusal !== undefined) throw new ObjectRouteError(levelRefusal, 400);
  // `level` travels only when asked, so a walk without it hands the provider exactly the four keys it
  // always did, with no `level` key at all.
  return { ...options, ...(body.level === true ? { level: true as const } : {}) };
}

/**
 * The page `read` answers for `forwarded`, recorded as one `key-scan` query event, which reads key names
 * (docs/GOVERNANCE.md#query-events), with the keys it answered as its row count. `read` answers its page's
 * skipped and read outcome sentences under the record's grant of the engine's words (`scrubKeyScanPage`): through the
 * connection's scrub where it grants them, and as Studio's sentence where it does not; the
 * keys, the descriptors and the counts are data and kept.
 */
async function recordedPage(
  context: Pick<TreeRequestContext, "session" | "scrub"> & { readonly connection: EngineConnection },
  forwarded: KeyScanOptions,
  read: () => Promise<KeyScanPage>,
): Promise<KeyScanPage> {
  return await runRecorded(
    {
      source: "key-scan",
      session: context.session,
      connection: context.connection,
      scrub: context.scrub,
      statement: scanStatement(forwarded),
      statementType: "OTHER",
    },
    read,
    (page) => page.keys.length,
  );
}

/**
 * The page request as a query event records it, `SCAN <cursor> [MATCH <pattern>] COUNT <count>`, whatever engine
 * walks: the capture mode reads it as that engine's statement, so under `redacted` neither the cursor nor the pattern
 * is kept.
 */
function scanStatement(options: KeyScanOptions): string {
  const match = options.pattern === undefined ? "" : ` MATCH ${options.pattern}`;
  return `SCAN ${options.cursor}${match} COUNT ${options.count}`;
}

/**
 * The cursor the previous page answered with; `"0"` starts a walk.
 *
 * Absent means start, because that is what a caller with no cursor has: a `Scan` button and a
 * `Scan more` button differ in whether they pass one, and requiring the caller to spell `"0"` would
 * make the first press of the first button an error to be fixed rather than a walk to be started.
 *
 * Read in the declared shape: a `decimal` cursor must be a run of digits, and an `opaque` one any
 * non-empty string, handed over exactly as it came.
 */
function readCursor(body: Record<string, unknown>, shape: KeyScanShape): string {
  if (body.cursor === undefined) return "0";
  if (shape.cursor === "opaque") {
    if (typeof body.cursor !== "string" || body.cursor === "") {
      throw new ObjectRouteError('"cursor" must be the cursor the previous page answered with', 400);
    }
    return body.cursor;
  }
  const cursor = requireString(body, "cursor");
  if (!/^\d+$/.test(cursor)) {
    throw new ObjectRouteError('"cursor" must be a decimal cursor the previous page answered with', 400);
  }
  return cursor;
}

/**
 * The walk's pattern, or absent for every key. An empty string is refused rather than passed.
 *
 * A `glob` pattern is trimmed, as every string this route family reads is; a `prefix` pattern is not,
 * because a prefix is bytes and a space at either end is part of the range it names (spec 4.6).
 */
function readPattern(body: Record<string, unknown>, shape: KeyScanShape): string | undefined {
  if (body.pattern === undefined) return undefined;
  if (shape.pattern === "glob") return requireString(body, "pattern");
  if (typeof body.pattern !== "string" || body.pattern === "") {
    throw new ObjectRouteError('"pattern" must be a non-empty string', 400);
  }
  return body.pattern;
}

/**
 * The batch size, defaulted from the provider's declaration and bounded by it.
 *
 * `Number.isSafeInteger` rather than a truthiness test: `0`, `-1`, `1.5` and `NaN` are all
 * real values a caller can send, and a fractional `COUNT` is not something a key-value engine accepts
 * meaningfully even though its parser would take it. The sentences are `keyScanCountRefusal`'s, which the published
 * library's session-backed provider throws too.
 */
function readCount(body: Record<string, unknown>, capability: KeyScanCapability): number {
  if (body.count === undefined) return capability.defaultCount;
  const refusal = keyScanCountRefusal(body.count, capability.maxCount);
  if (refusal !== undefined) throw new ObjectRouteError(refusal, 400);
  return body.count as number;
}
