import { NextRequest } from "next/server";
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
import { containerDepth } from "@/lib/db/object-kinds";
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
 * finite by definition, which is true of every catalog-backed engine and false of a Redis key
 * space: there is no prefix index to list from, only `SCAN`, and `SCAN` answers a cursor
 * rather than a listing. A caller that stops at one page holds a SAMPLE, and the only way to
 * hold more is to come back with the cursor it was given. That is a different contract, so it
 * is a different route rather than a flag on an existing one — `includeColumns`-style options
 * on the object routes are exactly how a whole-database eager read got built once before.
 *
 * THE CALLER OWNS THE CURSOR, so this route holds no session and a page costs one round trip.
 * Nothing is cached between two calls, which is what makes `Scan more` a button rather than a
 * state machine, and what lets a cursor survive a reload: a Redis cursor is a position in a
 * hash table, not a handle on this process.
 *
 * THE GATE IS THE DECLARATION, NOT THE METHOD. `getCapabilities().keyScan` is what says this
 * engine has a key space to walk, and it is checked first so a Postgres connection is refused
 * in the route's own words rather than by a provider error from somewhere further down.
 *
 * THE PAIR IS CHECKED TOO, AND IT IS NOT DEAD CODE HERE. `ProviderCapabilities` and
 * `DatabaseProvider` are both published (`src/exports/types.ts`), so an external implementer
 * can declare `keyScan` before writing `scanKeysPage`; that is a real intermediate state, and
 * without this branch it would arrive as a TypeError reading like a crash instead of as the
 * named defect it is. A first-party provider cannot reach it, and a provider test keeps that
 * true.
 *
 * NO DEFAULTS ARE INVENTED FOR A BAD BATCH SIZE. `count` above `maxCount` is refused rather
 * than clamped: clamping would answer a request for 10,000 with 1,000 and say nothing, and the
 * caller can always ask again. `count` is optional, and its default comes from the provider's
 * own declaration rather than from a number written here — two defaults for one engine is how
 * a panel and its provider come to disagree about what a batch is.
 *
 * THE CURSOR AND THE PATTERN ARE READ IN THE DECLARED SHAPE (spec 3.4, 4.6), and neither is parsed. A
 * `decimal` cursor, Redis's, is shape-checked as a run of digits: Redis cursors are opaque, and their
 * decimal spelling is an implementation detail (`SCAN` also accepts `MATCH`-independent reverse-binary
 * forms on a rehashing table), so the check refuses an obviously malformed one in this route's own
 * words while leaving the value itself untouched on the way through. An `opaque` cursor, etcd's, is
 * any non-empty string, passed through as it came, because only the provider that wrote it can read
 * it and that provider refuses one it did not write. A `glob` pattern is trimmed and forwarded; a
 * `prefix` pattern is forwarded as typed, because it is bytes and ` a/` is a different range from
 * `a/`.
 *
 * `database` IS TAKEN ONLY WHERE THERE IS ONE TO NAME. It names the numbered database a walk reads,
 * so an engine that declares a walk and no container level (etcd, whose connection is one key space)
 * is refused it in this route's own words rather than handed a number it has no use for (spec 3.4).
 * `containerDepth` is the rule the Keys panel applies before it sends one at all.
 *
 * `level: true` ASKS FOR ONE LEVEL, AND A LEVEL PAGE IS CHECKED BEFORE IT IS ANSWERED (Keys panel levels, spec 3.3).
 * Only an engine that declares `levels` takes it, and only on an uncounted prefix walk; any other value is refused, and a request without it forwards exactly the four fields it always did.
 * The panel draws each folder a level page answers as complete for its level, so a folder from another level, or one drawn twice, would be a wrong tree with no visible error.
 * Every prefix must therefore sit exactly one separator under the pattern and appear once, every key must sit directly under the pattern, and the page must hold no more entries than the `count` it was asked for.
 * A key walk must carry no prefixes at all, and its count is never checked, because a Redis `SCAN` page may hold more keys than `COUNT`.
 * A page that passes these checks answers its keys, prefixes and figures as given, and its skipped reason and read outcome sentences as the record grants the engine its words, through the connection's scrub on every legacy record.
 *
 * A PROVIDER PACKAGE'S WALK (docs/providers/CONTRACT.md, clause C-117) is its `objects.keyScan`, walked on its record's
 * editor session through the host core (`keyScanPage` in src/lib/api/key-scan.ts) under the shape its declaration
 * states (`objects.keyScan` of its object model), which `handleObjectRequest` hands its `sessionRun` for any record that
 * offers the key scan and no per-connection declarations; a legacy record keeps its provider's walk. The request is
 * read by the same `walkRequest` and refused in the same words before the call: a `database` is taken exactly where the
 * declared shape states `database: "numbered"`, and handed to the package on its request, never applied to the
 * connection, so the walk runs on the stored connection's own session; a shape that states none is refused one as a
 * legacy walk that declares no container level is, whatever the model's levels; and its `levels` reach `walkRequest`
 * as a legacy declaration's do (`capabilityKeyScan`), so a `level` is forwarded to a package whose shape states levels
 * and refused, as for a legacy walk that declares none, to one whose shape states none. An
 * `opaque` cursor is then held to the SDK's spelling (`keyScanCursorRefusal`: a bounded run of a closed character set),
 * refused 400 in the legacy opaque walk's words before the call, and otherwise handed over as it came. The
 * host core holds the request to the shape again and the page to `checkKeyScanAnswer`, which holds a level page to its
 * level as `checkAnswer` holds a legacy one, so this route checks no page of a package's itself. Its sentences reach the client as the record grants
 * the engine its words, and the page is recorded as the same `key-scan` event.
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
    async (provider, body, context) => {
      const capabilities = provider.getCapabilities();
      const capability = capabilities.keyScan;
      if (capability === undefined) {
        throw new ObjectRouteError(
          `${provider.type} declares no key-space walk: its objects are enumerated from a catalog, so there is nothing to page`,
          400,
        );
      }

      const walk = provider.scanKeysPage;
      if (walk === undefined) {
        throw new ObjectRouteError(`${provider.type} declares keyScan but implements no scanKeysPage`, 500);
      }

      const shape = keyScanShape(capability);
      // A level declaration on a walk that is not an uncounted prefix walk is a defect of the DECLARATION
      // (Keys panel levels, spec 3.3), so it is refused on every request, whether or not the request asks
      // for a level, in the words the method check above uses for the same kind of state.
      if (capability.levels !== undefined && (shape.pattern !== "prefix" || shape.totalScope !== "none")) {
        throw new ObjectRouteError(
          `${provider.type} declares levels on a walk that is not an uncounted prefix walk: ` +
            `levels need pattern "prefix" and totalScope "none"`,
          500,
        );
      }
      const forwarded = walkRequest(provider.type, capability, containerDepth(capabilities) > 0, body);
      return await recordedPage(context, forwarded, async () => {
        const page = await walk.call(provider, forwarded);
        checkAnswer(provider.type, page, forwarded, shape.separator);
        return scrubKeyScanPage(context.words, page);
      });
    },
    {
      request: "keyScan",
      // A provider package's walk, on its editor session through the host core, under the shape its declaration
      // states: a numbered database is taken exactly where the shape states one, and refused in the provider arm's
      // words otherwise, and a level is taken exactly where the shape states levels.
      sessionRun: async (target, body, context) => {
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
    },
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
  const shape = declaredSessionModel(engine)?.keyScan ?? null;
  if (shape === null) {
    throw new Error(
      `The engine ${quoteTypeId(engine.id)} offers the key scan and its declaration states no key scan shape, which admission refuses: a host defect.`,
    );
  }
  return shape;
}

/**
 * The page request `body` asks of a walk of `capability`'s shape, read and refused as every walk's is, whoever walks:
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
 * (docs/GOVERNANCE.md#query-events), with the keys it answered as its row count. Each arm's `read` answers its page's
 * skipped and read outcome sentences under the record's grant of the engine's words (`scrubKeyScanPage`): through the
 * connection's scrub where it grants them, as every legacy record does, and as Studio's sentence where it does not; the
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
 * real values a caller can send, and a fractional `COUNT` is not something Redis accepts
 * meaningfully even though its parser would take it. The sentences are `keyScanCountRefusal`'s, which the published
 * library's session-backed provider throws too.
 */
function readCount(body: Record<string, unknown>, capability: KeyScanCapability): number {
  if (body.count === undefined) return capability.defaultCount;
  const refusal = keyScanCountRefusal(body.count, capability.maxCount);
  if (refusal !== undefined) throw new ObjectRouteError(refusal, 400);
  return body.count as number;
}

/**
 * Hold a provider's answer to the level contract, or name how it broke it (Keys panel levels, spec 3.3).
 *
 * A key walk's page is never counted here: a Redis `SCAN` page may hold more keys than `COUNT`.
 * A level page is held to its level: with `p` the pattern (or `""`) and `s` the separator, a prefix
 * starts with `p` and ends at the first `s` found from the end of `p` (so it ends with `s` and holds no
 * `s` before that one, overlapping occurrences of a longer separator included);
 * no prefix appears twice; a key is not empty, starts with `p` and holds no `s` after it (a key equal
 * to `p`, a folder marker, passes); no key appears twice; and keys and prefixes together fit in `count`.
 */
function checkAnswer(type: string, page: KeyScanPage, options: KeyScanOptions, separator: string): void {
  if (options.level !== true) {
    if (page.prefixes !== undefined) {
      throw new ObjectRouteError(`${type} answered folder prefixes to a walk that asked for keys only`, 500);
    }
    return;
  }
  const pattern = options.pattern ?? "";
  const prefixes = page.prefixes ?? [];
  const seen = new Set<string>();
  for (const prefix of prefixes) {
    // Searching from the end of the pattern, not between it and the last separator: "x:::" under "::"
    // holds no "::" in "x:", yet its first one starts at index 1, so its level's folder is "x::". A search
    // that finds nothing answers -1, which a folder one character shorter than the separator would match.
    const first = prefix.indexOf(separator, pattern.length);
    const inLevel = prefix.startsWith(pattern) && first !== -1 && first === prefix.length - separator.length;
    if (!inLevel) {
      throw new ObjectRouteError(
        `${type} answered a folder outside the level it was asked for: ${JSON.stringify(prefix)}`,
        500,
      );
    }
    if (seen.has(prefix)) {
      throw new ObjectRouteError(`${type} answered the folder ${JSON.stringify(prefix)} twice on one level page`, 500);
    }
    seen.add(prefix);
  }
  const seenKeys = new Set<string>();
  for (const key of page.keys) {
    // A key equal to the pattern passes as a folder marker, and a marker is never empty: an empty key
    // would be a nameless row on the top level.
    if (key === "" || !key.startsWith(pattern) || key.slice(pattern.length).includes(separator)) {
      throw new ObjectRouteError(
        `${type} answered a key outside the level it was asked for: ${JSON.stringify(key)}`,
        500,
      );
    }
    if (seenKeys.has(key)) {
      throw new ObjectRouteError(`${type} answered the key ${JSON.stringify(key)} twice on one level page`, 500);
    }
    seenKeys.add(key);
  }
  const entries = page.keys.length + prefixes.length;
  if (entries > options.count) {
    throw new ObjectRouteError(`${type} answered ${entries} entries to a level page of at most ${options.count}`, 500);
  }
}
