/**
 * In-process fixed-window rate limiting.
 *
 * THIS IS A PER-PROCESS LIMITER BY DESIGN. Do not replace it with a distributed one, and do not
 * present it anywhere as one. The Helm chart defaults to replicaCount: 1 with autoscaling and the
 * PDB off (`replicaCount` in charts/libredb-studio/values.yaml), the Dockerfile runs a single `node server.js`,
 * and the storage abstraction (src/lib/storage/types.ts) is a per-user blob store whose
 * read-modify-write cycle is unsuitable for counters. Where the counters are per process, the
 * limits are per replica; multi-replica operators are directed to enforce at the ingress, and
 * that is documented in .env.example and charts/libredb-studio/README.md rather than implemented.
 * Do not add a dependency (e.g. a shared key-value store) to fix this - it is a deliberate scope boundary, not an
 * oversight waiting to be corrected.
 *
 * There are no timers here. A setInterval would hold the event loop open and leak one per process;
 * entries expire lazily on access instead.
 *
 * Memory bound: MAX_ENTRIES_PER_BUCKET (1000) x 10 buckets = 10000 counters total. Each counter is a
 * map entry keyed by up to MAX_KEY_LENGTH (200) UTF-16 characters (~400 bytes) plus a small
 * {count, resetAt, notified} object and Map/object overhead, so the realistic bound is roughly
 * 5-6 MB, not a flat "100 bytes per counter" - correct this comment again if either constant
 * changes. Nobody may add a second, unbounded map alongside these.
 *
 * Capacity is partitioned PER BUCKET, not shared across buckets: see pruneIfAtCapacity. A single
 * shared eviction pool would let an attacker flood a cheap, address-keyed bucket (login_client,
 * anon - rotate X-Forwarded-For, each rotation is a free new key) to evict entries out of a
 * different bucket (login_account) map-wide, and eviction resets a counter to zero by design. That
 * would let an attacker who just tripped login_account on a victim's account reset it for free by
 * generating unrelated traffic elsewhere - defeating the one bucket that is immune to header
 * spoofing. Partitioning makes that cross-bucket eviction structurally impossible: traffic in one
 * bucket can only ever evict entries already in that same bucket's own store.
 */

import type { EditableSettingName } from "@/lib/settings/definitions";
import { readSetting, type SettingReading, type SettingSource } from "@/lib/settings/values";

export type RateLimitBucket =
  | "login_client"
  | "login_account"
  | "passkey_client"
  | "ai"
  | "query"
  | "upload"
  | "import"
  | "paste"
  | "settings"
  | "anon";

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  /** True only on the request that crossed the limit. Audit emits on the transition. */
  tripped: boolean;
}

export class RateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(`Too many requests. Try again in ${retryAfterSeconds} seconds.`);
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A budget of two settings, which the environment or the stored settings hold. */
interface ConfiguredBucket {
  maxVar: EditableSettingName;
  windowVar: EditableSettingName;
  maxDefault: number;
  windowDefault: number;
}

/** A budget only the operator sets, with two variables. */
interface EnvironmentBucket {
  environmentOnly: true;
  maxVar: string;
  windowVar: string;
  maxDefault: number;
  windowDefault: number;
}

/** A budget no variable changes. */
interface FixedBucket {
  max: number;
  windowSeconds: number;
}

interface Counter {
  count: number;
  resetAt: number;
  /** Latched once the first rejection has been reported, so audit sees one line per window. */
  notified: boolean;
}

/**
 * Per-bucket cap - see the module docstring for why this is partitioned rather than shared.
 * Exported so tests can derive a flood size that is guaranteed to force eviction (cap + 1) instead
 * of hardcoding a number that silently stops proving anything if this constant ever moves.
 */
export const MAX_ENTRIES_PER_BUCKET = 1000;
const MAX_KEY_LENGTH = 200;
const MAX_LIMIT = 1_000_000;
const MAX_WINDOW_SECONDS = 86_400;

/** Exported for Admin, Settings, which shows the variables and defaults this module reads (src/lib/settings/screen.ts). */
export const BUCKETS: Record<Exclude<RateLimitBucket, "settings" | "anon">, ConfiguredBucket> & {
  settings: FixedBucket;
  anon: EnvironmentBucket;
} = {
  // Failed logins per client key. The sixth within the window returns 429.
  login_client: {
    maxVar: "RATE_LIMIT_LOGIN_MAX",
    windowVar: "RATE_LIMIT_LOGIN_WINDOW_SEC",
    maxDefault: 5,
    windowDefault: 300,
  },
  // Failed logins per submitted account. Immune to X-Forwarded-For spoofing, which is the whole
  // reason it exists. Bounded at 20 per 5 minutes and cleared by a successful login. A per-account
  // cap is ALWAYS a denial-of-login handle on a known account, not something a smarter design can
  // remove: whoever trips it locks the real owner out for the rest of the window, renewable
  // indefinitely afterwards at roughly one trip per window. That is the accepted trade for
  // bounding brute force against an operator-set password. The bucket shipped with a 900-second
  // window, which made the lockout longer than the trade justified; 300 seconds keeps the same
  // order-of-magnitude guess ceiling with a smaller blast radius. RATE_LIMIT_LOGIN_ACCOUNT_MAX=0
  // is the documented break-glass for an operator who needs the bucket off entirely - verified
  // in decide() below, a limit of 0 allows every request unconditionally rather than blocking
  // everything. This bucket's own capacity partition is what keeps it immune to eviction pressure
  // from login_client/anon too - see the module docstring.
  login_account: {
    maxVar: "RATE_LIMIT_LOGIN_ACCOUNT_MAX",
    windowVar: "RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SEC",
    maxDefault: 20,
    windowDefault: 300,
  },
  // Failed passkey sign-ins per client key. A bucket of its own: a signature cannot be guessed, so
  // this bounds CPU, database reads and audit volume rather than guessing, and sharing
  // login_client would let passkey retries lock an address out of password sign-in.
  passkey_client: {
    maxVar: "RATE_LIMIT_PASSKEY_MAX",
    windowVar: "RATE_LIMIT_PASSKEY_WINDOW_SEC",
    maxDefault: 10,
    windowDefault: 300,
  },
  // Shared by every route that starts model work, so that rotating between them cannot multiply
  // the budget: the /api/ai/* routes, POST /api/agent/runs and the PATCH of a run, which resumes it.
  //
  // The agent's other routes are in the query bucket (#3890): they read what is stored, stop a run,
  // or run a recorded statement again. One question takes a page several of those requests, and
  // opening an old conversation takes more, so counting them here refused a person's questions for
  // having read. The control plane's ai.enabled still refuses them (aiAssistance in guardRoute).
  //
  // GET /api/agent/config and GET /api/agent/window verify their session with getSession instead of
  // guardRoute and are charged nothing: they start no model work, and a surface that must ask
  // whether the agent exists before rendering cannot be limited by the budget of the work itself.
  //
  // A slot is not a unit of cost. One spent on POST /api/agent/runs starts a run that then makes
  // many model calls of its own, so this bounds how often LLM work is STARTED, never how much it
  // spends.
  ai: { maxVar: "RATE_LIMIT_AI_MAX", windowVar: "RATE_LIMIT_AI_WINDOW_SEC", maxDefault: 20, windowDefault: 60 },
  // Shared across every route that reaches a database. RE-MEASURED 2026-09-12 (#789 Phase 2),
  // because the previous count was stale in both directions: it said TWENTY and named four schema
  // routes that no longer exist. `src/lib/api/schema-route.ts`, `db/schema`, `db/schema/list`,
  // `db/schema/relations` and `db/schema-snapshot` were all removed with the object surface, and
  // the object routes it never mentioned had joined.
  //
  // RE-COUNTED 2026-09-14 (#789 Phase 3), because the sentence three paragraphs down asks by name
  // for exactly that and the object half of the count moved: the previous figure was TWENTY-THREE
  // over seven object routes, and the edit surface adds two.
  //
  // RE-COUNTED 2026-10-03, when db/maintenance/preview joined: the figure below had said seventeen
  // files while the grep it cites already answered twenty-one, because admin/accounts,
  // admin/accounts/[email], auth/passkey and auth/totp had joined without it.
  //
  // RE-COUNTED 2026-10-07, when admin/seed-sources joined (Spec A): one more direct call site.
  //
  // RE-COUNTED 2026-10-15, when admin/governance joined: one more direct call site.
  //
  // RE-COUNTED 2026-11-04, when db/statement/analyze joined (#2204): one more direct call site. The
  // same count found db/keys/scan, which reaches this bucket through handleObjectRequest as the
  // object routes do and was never counted, so the total had been one short since it joined.
  //
  // RE-COUNTED 2026-12-02, when db/objects/request joined: one more object route.
  //
  // RE-COUNTED 2026-12-06, when db/sql-writing joined: one more route through handleObjectRequest.
  //
  // RE-COUNTED 2026-12-15, when the provider install screen's five routes joined (#3539): six more
  // direct call sites, since admin/providers had joined (#3537) without this count.
  //
  // RE-COUNTED 2026-12-16, when admin/storage-owners and storage/owner joined: two more
  // direct call sites, since admin/storage-owners passes both its methods through one.
  //
  // RE-COUNTED 2026-12-23, when storage/migrate was removed (#3802): one direct call site less.
  //
  // RE-COUNTED 2026-12-23, when the agent's reads, Stop and the statements it runs again moved here
  // from the ai bucket (#3890): three more direct call sites, and five files through accessAgentRun.
  //
  // RE-COUNTED 2026-12-23, when the agent's hand-over route was removed (#3891): one direct call site less.
  //
  // RE-COUNTED again that day, when db/objects/content joined: one more object route. A download is one
  // slot however many ranges it reads, and how many one account runs at once is bounded beside it
  // (src/lib/api/object-download.ts).
  //
  // RE-COUNTED 2026-12-27, when db/connection-containers joined: one more direct call site.
  //
  // RE-COUNTED 2027-01-02, when admin/engines joined: two more direct call sites, its GET and its POST.
  //
  // FIFTY-SEVEN route files today, and there are four ways in, which is why one grep under-counts.
  // Directly, thirty-nine route files that pass bucket: "query" to guardRoute themselves, with one
  // call site in each but admin/engines, auth/passkey and auth/totp, which have one per method, two
  // each, so forty-two call sites: admin/accounts, admin/accounts/[email], admin/discovery,
  // admin/engines, admin/fleet-health, admin/governance, admin/providers, admin/providers/catalog,
  // admin/providers/packages/[name], admin/providers/plans, admin/providers/plans/[id]/apply,
  // admin/providers/rollout, admin/seed-sources, admin/storage-owners, agent/conversations,
  // agent/conversations/[conversationId], agent/runs (its GET), auth/passkey, auth/totp, db/cancel,
  // db/connection-containers, db/disconnect, db/health, db/maintenance, db/maintenance/preview,
  // db/monitoring, db/multi-query,
  // db/pool-stats, db/profile, db/provider-meta, db/query, db/schema-migration, db/statement/analyze,
  // db/test-connection, db/transaction, mcp/token, and the
  // three storage routes (storage, storage/[collection], storage/owner). Note db/health: only its
  // POST is metered, because the GET is the container health probe and takes no connection. mcp/token
  // runs no query: its POST is metered here because the credential it mints reaches this workload,
  // and its GET reads the channel status with getSession and is charged nothing, as
  // GET /api/agent/config is in the ai bucket.
  // Through accessAgentRun, which takes the bucket from the route, the four files under
  // agent/runs/[runId]: the run itself (its GET and its DELETE, which is Stop), stream, artifacts and
  // results/[resultId]/read. So grep -rl 'bucket: "query"' src/app/api/ answers
  // forty-three files. The last one reaches the person's database; the others read the ledger.
  // Indirectly, the ELEVEN object routes under db/objects (containers, counts, list, describe,
  // search, inventory, source, content, edit-plan, edit-apply, request), which reach this bucket through
  // handleObjectRequest in object-route.ts and so carry no bucket literal of their own. Counted
  // from the route directories under src/app/api/db/objects/ and not from a grep, which is the
  // whole reason this second paragraph exists: those eleven carry no literal to find. All eleven
  // directories exist. db/keys/scan is the twelfth and db/sql-writing the thirteenth: neither is an
  // object route, but each hands its request to handleObjectRequest all the same. So
  // grep -rl 'handleObjectRequest(' src/app/api/ answers fourteen files, these thirteen and
  // db/objects/upload, which handleObjectRequest charges to the upload bucket below and not to this one.
  // And by calling consumeRateLimit("query", ...) with no bucket literal at all, which is what
  // POST /api/mcp does: it verifies a bearer token instead of a session, so it cannot use
  // guardRoute, and it charges one slot per authenticated POST before reading the body, keyed on
  // the user the token was issued to, exactly as guardRoute keys a session.
  //
  // A SLOT IS NOT A UNIT OF COST HERE EITHER, and the two new routes are the sharpest example in
  // this bucket. An edit-apply slot runs DDL against a live engine; a db/pool-stats slot reads a
  // counter. They share one budget because the workload they share is a connection, and a bucket
  // per cost class would be a configurable pair per route.
  //
  // The same workload reached through a different endpoint must not get a second budget -
  // re-verify and correct this comment again if guardRoute or consumeRateLimit("query", ...) grows
  // a new call site.
  // Account administration (`/api/admin/accounts`) and TOTP enrolment (`/api/auth/totp`) share
  // this bucket: both read and write the storage database.
  //
  // The discovery status (`/api/admin/discovery`) reaches no database or LLM provider: it is an
  // admin-only status read that may open TCP reachability probes, so it shares the bucket the other
  // metered admin routes use.
  //
  // The seed-sources status (`/api/admin/seed-sources`) reaches no database or LLM provider either: it
  // reads the operator seed sources, seed files on disk and the process environment, and shares the
  // bucket for the reason the discovery status does.
  //
  // The governance status (`/api/admin/governance`) reaches no database or LLM provider, nor the
  // governance source: it reads the in-process governance state, and shares the bucket for the same
  // reason.
  //
  // The provider packages status (`/api/admin/providers`) reads the package states boot recorded in
  // this process and, in store mode, the desired provider set from the storage database; the provider
  // install screen's catalog, plans, plans/[id]/apply, packages/[name] and rollout routes read and write
  // that database, and the catalog and plans routes run an installer child, one trial at a time per
  // replica. All six share the bucket the storage database's other admin routes use.
  //
  // The storage family joined when AU1 moved it onto the shared 401 (2026-08-22), and that gave it
  // a limiter it never had. It belongs here rather than in a bucket of its own: under
  // every STORAGE_PROVIDER but local these routes read and write a real database, which is what
  // this bucket meters. A bucket of its own would be one more configurable pair for a workload
  // that is debounced write-through sync, far under 120 requests a minute in normal use.
  query: {
    maxVar: "RATE_LIMIT_QUERY_MAX",
    windowVar: "RATE_LIMIT_QUERY_WINDOW_SEC",
    maxDefault: 120,
    windowDefault: 60,
  },
  // Uploads per signed-in user: POST /api/db/objects/upload, which reaches this bucket through handleObjectRequest. A
  // bucket of its own because a file goes up in parts of 8 MiB, one request each: the largest file the default limit
  // admits is 256 of them, and in the query bucket one upload would spend the budget of the person's browsing twice over.
  // 600 a minute lets about 80 MB a second through. How many uploads one account runs at once is bounded beside it
  // (src/lib/api/object-upload-limits.ts).
  upload: {
    maxVar: "RATE_LIMIT_UPLOAD_MAX",
    windowVar: "RATE_LIMIT_UPLOAD_WINDOW_SEC",
    maxDefault: 600,
    windowDefault: 60,
  },
  // Connection imports per signed-in user: POST /api/connections/import, the one route that
  // passes bucket: "import" to guardRoute, which hands a pasted text to a provider package's
  // importer on the server's event loop. A bucket of its own because one import costs up to about
  // 1.3 s of synchronous CPU for a 1 MiB text (measured 2026-12-04 with the browser's kubeconfig
  // reader), where the query bucket's 120 a minute would let one account hold the event loop for
  // the whole minute; an import is a person's action, a few a minute at most, so 10 per minute
  // bounds one account to about 13 s of the minute at that cost.
  import: {
    maxVar: "RATE_LIMIT_IMPORT_MAX",
    windowVar: "RATE_LIMIT_IMPORT_WINDOW_SEC",
    maxDefault: 10,
    windowDefault: 60,
  },
  // Connection pastes per signed-in user: POST /api/connections/paste, the one route that passes
  // bucket: "paste" to guardRoute, which hands a pasted connection string to a provider package's
  // paste reader on the server's event loop. A bucket of its own, apart from imports, because a
  // paste is a smaller and more frequent action: its text is at most 16 KiB, a connection string a
  // person pastes into the Paste URL box and may correct and paste again, so 30 per minute leaves
  // room for that while one account cannot spend the event loop on the import bucket's terms.
  paste: {
    maxVar: "RATE_LIMIT_PASTE_MAX",
    windowVar: "RATE_LIMIT_PASTE_WINDOW_SEC",
    maxDefault: 30,
    windowDefault: 60,
  },
  // The routes of Admin, Settings (/api/admin/settings and below it), which read and store the settings of this server
  // and reach no user database. Its budget is fixed, so that no value of a rate limit can keep an administrator from the
  // page that shows it.
  settings: { max: 120, windowSeconds: 60 },
  // Bounds permission_denied audit volume from unauthenticated probes. Without it an internet
  // scanner can fill a container log volume. It stays in the environment: src/proxy.ts and the routes without a session
  // spend it, and neither has the stored settings checked first.
  anon: {
    environmentOnly: true,
    maxVar: "RATE_LIMIT_ANON_MAX",
    windowVar: "RATE_LIMIT_ANON_WINDOW_SEC",
    maxDefault: 5,
    windowDefault: 300,
  },
};

/**
 * One Map per bucket, never one shared Map. This is the partition itself: pruneIfAtCapacity only
 * ever receives the store for the bucket being written to, so it can only evict entries that
 * already live in that same store.
 */
const bucketStores: Record<RateLimitBucket, Map<string, Counter>> = {
  login_client: new Map(),
  login_account: new Map(),
  passkey_client: new Map(),
  ai: new Map(),
  query: new Map(),
  upload: new Map(),
  import: new Map(),
  paste: new Map(),
  settings: new Map(),
  anon: new Map(),
};

/**
 * A clamped integer from the text of a setting. One helper rather than a branch per variable, so the
 * coverage cost of nineteen configurable numbers is one small tested function.
 * A value of 0 for a *_MAX means unlimited; the caller decides what 0 means for its own variable.
 * Unlike the boolean flags in src/lib/security/config.ts, an out-of-range number here silently
 * falls back rather than warning: these are budget knobs, not a security posture toggle, and this
 * function backs eighteen of them plus TRUSTED_PROXY_HOPS - warning here would either fire on every
 * request or need its own per-variable latch for a case that isn't a security-relevant mistake.
 */
export function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

/** The text of a value that is known. An unknown one counts as none: it must not stop every route. */
function textOf(reading: SettingReading): string | undefined {
  return "text" in reading ? reading.text : undefined;
}

/**
 * The budget of `bucket` as it is now. decide() asks for it on each request, so a changed number holds for the next one;
 * a window that is already running keeps the end it was opened with.
 */
export function limitFor(
  bucket: RateLimitBucket,
  source: SettingSource = readSetting,
): { max: number; windowSeconds: number } {
  const spec = BUCKETS[bucket];
  if ("max" in spec) return spec;
  const [max, window] =
    "environmentOnly" in spec
      ? [process.env[spec.maxVar], process.env[spec.windowVar]]
      : [textOf(source(spec.maxVar)), textOf(source(spec.windowVar))];
  return {
    max: parsePositiveInt(max, spec.maxDefault, MAX_LIMIT),
    // A window of 0 would make every request its own window, which reads as "configured a limit"
    // while enforcing nothing. One second is the smallest honest answer.
    windowSeconds: Math.max(1, parsePositiveInt(window, spec.windowDefault, MAX_WINDOW_SECONDS)),
  };
}

/** Bounds the key alone (no bucket prefix needed - each bucket already has its own store). */
function truncatedKey(key: string): string {
  return key.slice(0, MAX_KEY_LENGTH);
}

/**
 * Takes the target bucket's own store, and only that store - never the full bucketStores map -
 * which is what makes eviction pressure in one bucket unable to reach another bucket's counters
 * (module docstring). Eviction fails OPEN - an evicted attacker key restarts at zero - because a
 * counter must never become an availability control. That is also why the cap is generous.
 *
 * CALLED BEFORE THE NEW KEY IS INSERTED, on purpose, whenever the store is already at capacity -
 * ensuring there is room for one more entry. This is load-bearing, not a style choice: a Counter
 * always starts at count 0, and 0 is the smallest a count can ever be, so if the entry about to be
 * created were itself a candidate for "lowest count", it would always win and evict itself. That
 * was this function's actual bug in an earlier version of this file: pruning ran AFTER insert, the
 * newly-inserted entry was always the unique minimum, and it always evicted itself - meaning any
 * entry that had ever reached count >= 1 became permanently immune to eviction. A bucket seeded
 * with MAX_ENTRIES_PER_BUCKET disposable decoys, each hit exactly once and audit-silent because
 * none of them trip, would then protect a REAL target forever: the target's own entry could never
 * be created, because every attempt to create it would trigger a prune that evicted the
 * just-created entry rather than a decoy. Pruning before insert removes the entry from candidacy
 * entirely, so the decoys - sitting at the bucket's actual lowest count - become the cheapest
 * victims instead.
 *
 * Two phases, in order:
 * 1. Reclaim expired entries first. They cost nothing to discard (their window is already over)
 *    and this alone is often enough, so it runs before the more expensive phase below.
 * 2. If still at capacity, evict the EXISTING entry with the LOWEST count, not the oldest by
 *    insertion. Ties (e.g. a flood of same-count decoys) resolve to the earliest inserted, because
 *    Map iteration order is insertion order and only a STRICTLY lower count replaces the running
 *    minimum - so a homogeneous flood behaves like a sliding window, always giving up its oldest
 *    member, never a genuinely different one.
 *
 * Why lowest-count and not oldest-first: an eviction policy should discard the entry doing the
 * LEAST work. A high count means that entry is actively limiting somebody; a count of one is a
 * stranger who knocked once and costs nothing to forget. Oldest-first throws away exactly the
 * wrong entry, because a determined attacker's target - the one closest to tripping - is, by
 * construction, the entry that has been sitting in the map the longest: it was created first and
 * has been accumulating count ever since. That made oldest-first eviction a bypass for the one
 * bucket (login_account) whose key is fully attacker-chosen (hmacHex of the submitted email):
 * burn a target's budget, then flood the bucket with ~1000 disposable single-guess accounts to
 * evict the target's entry and buy a fresh budget for the price of the flood.
 *
 * Lowest-count eviction (excluding the entry being inserted) does not require an attacker to push
 * decoys PAST a target's count - only to TIE it. Ties resolve to the earliest inserted (phase 2
 * above), and a real target predates every decoy raised to catch up with it, so once every OTHER
 * entry in the bucket reaches the target's own count, the target - being the earliest member of
 * that tied group - is what loses the tie-break, not a decoy. A long-established entry can lose to
 * a newer one that has merely caught up, never overtaken it. This is a known, accepted property of
 * this policy, not an oversight: the alternative tie-break (favour evicting the newest) was
 * considered and rejected, because the two earlier changes to this function's eviction rule each
 * introduced a worse flaw than the one they fixed, and the cost below is a real deterrent on its
 * own without touching the policy a third time.
 *
 * What this DOES cost the attacker: tying a target sitting at count N costs roughly
 * (MAX_ENTRIES_PER_BUCKET - 1) x N decoy requests, NOT a flat MAX_ENTRIES_PER_BUCKET - 1 - each of
 * the ~999 decoys must itself be raised from 0 to N, not merely inserted once, before the tie-break
 * can fire. At login_account's current default (20), a target one guess from tripping (N=20 -
 * decide() checks entry.count >= limit.max BEFORE incrementing, so the entry sits at count 20, not
 * 19, with one guess left in its budget) costs on the order of 999 x 20 - about twenty thousand
 * decoy requests to buy back that one guess, not "about a thousand". It is still a real, linear
 * cost multiplier over simply guessing (linear in both the bucket size and how deep the target
 * already is), and it is NOT audit-visible: catching up to a target's count never requires a decoy
 * to reach its OWN max, so no decoy bucket trips and no rate_limit_exceeded event fires. Do not
 * describe this as self-defeating or as leaving an audit trail; it does neither. (This residual
 * belongs in the backlog - not added here.)
 *
 * Complexity note: this function runs once per request for a key with no live entry, before that
 * entry is created, so it is never asked to make room for more than one new arrival at a time - a
 * single full-store scan for the minimum is enough; no loop is needed.
 */
function pruneIfAtCapacity(store: Map<string, Counter>, now: number): void {
  if (store.size < MAX_ENTRIES_PER_BUCKET) return;
  for (const [id, entry] of store) {
    if (now >= entry.resetAt) store.delete(id);
  }
  if (store.size < MAX_ENTRIES_PER_BUCKET) return;

  // Seeded with entries[0] rather than left to reduce()'s no-initial-value form (SonarCloud
  // typescript:S6959): behaviourally identical when non-empty - the seed compares against itself
  // as a no-op on the first iteration - but reduce() with no initial value throws on an empty
  // array, and Sonar's static analysis cannot see that the two size checks above already rule
  // that out here. Explicit is also correct if a future refactor ever loses one of those guards.
  const entries = [...store];
  const [victimId] = entries.reduce(
    (min, candidate) => (candidate[1].count < min[1].count ? candidate : min),
    entries[0],
  );
  store.delete(victimId);
}

function decide(bucket: RateLimitBucket, key: string, consume: boolean): RateLimitDecision {
  const limit = limitFor(bucket);
  if (limit.max === 0) return { allowed: true, retryAfterSeconds: 0, tripped: false };

  const store = bucketStores[bucket];
  const now = Date.now();
  const id = truncatedKey(key);
  const existing = store.get(id);
  const live = existing !== undefined && now < existing.resetAt;

  // Make room BEFORE creating the new entry, while it is still just a key with no Counter of its
  // own - see pruneIfAtCapacity's doc comment for why the ordering itself is the fix.
  if (!live) pruneIfAtCapacity(store, now);

  const entry: Counter = live
    ? (existing as Counter)
    : { count: 0, resetAt: now + limit.windowSeconds * 1000, notified: false };

  if (!live) store.set(id, entry);

  // resetAt is always strictly greater than now on both paths, so this is never below 1.
  const retryAfterSeconds = Math.ceil((entry.resetAt - now) / 1000);

  if (entry.count >= limit.max) {
    const tripped = !entry.notified;
    entry.notified = true;
    return { allowed: false, retryAfterSeconds, tripped };
  }

  if (consume) entry.count += 1;
  return { allowed: true, retryAfterSeconds, tripped: false };
}

/** Spends one unit of the bucket's budget when the budget allows it. */
export function consumeRateLimit(bucket: RateLimitBucket, key: string): RateLimitDecision {
  return decide(bucket, key, true);
}

/**
 * Reads the bucket without spending budget. It still latches the one-time trip notice, so a
 * rejection observed only through peek is audited exactly once.
 */
export function peekRateLimit(bucket: RateLimitBucket, key: string): RateLimitDecision {
  return decide(bucket, key, false);
}

/** Clears one key. A successful login calls this on both of its keys. */
export function resetRateLimit(bucket: RateLimitBucket, key: string): void {
  bucketStores[bucket].delete(truncatedKey(key));
}

/**
 * Test seam. These counters are module state, and `bun run test` gives each test FILE its own
 * process but not each test, so every test in a file that exercises a rate-limited route shares
 * them, and one such file calls this in beforeEach.
 */
export function clearRateLimitState(): void {
  for (const store of Object.values(bucketStores)) store.clear();
}
