/**
 * The Redis monitoring reads: the health answer, the overview, performance, slow queries, sessions and storage panels,
 * and the server info a maintenance run answers. Ported from Studio's legacy provider
 * (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f: `getHealth`, `getOverview`, `getPerformanceMetrics`,
 * `getSlowQueries`, `getActiveSessions`, `getStorageStats`, `runMaintenance`, `parseRedisInfo` and
 * `calculateHitRatio`) with their readings and sentences.
 *
 * ON THE SESSION'S CLIENT. Every read is one command on the client the console runs on (`liveClient` in session.ts),
 * as the legacy provider read on its one client: a client the package closed is opened again within the call first,
 * and a closed session refuses before anything is sent. Each wait ends when the call's signal aborts (`within`).
 *
 * WHAT A FAILED READ ANSWERS, per read, as the legacy provider answered it: the overview, performance and storage
 * panels raise the editor's "Redis error: ..." (`onSharedConnection`); the health read raises the server's words after
 * "Failed to get Redis health: "; the slow queries and sessions panels answer an empty list, since an ACL user refused
 * `SLOWLOG` or `CLIENT LIST` still reads every other panel; and the server info answers a failed run carrying the
 * server's words. The call's own stop is never one of these answers: it leaves as the call's timeout or cancellation,
 * because an empty panel or a failed run would say the server answered when the call stopped waiting.
 *
 * The Tables and Indexes panels are not offered by the manifest: a key pattern is a grouping of a bounded walk and
 * Redis has no index, so the legacy provider answered both empty.
 *
 * AGENT MODE. On a session opened read-only (`session.agentProfile`), a slow-log entry carries the command name and how
 * many arguments it took, never an argument, since an argument is a key name or a stored value
 * (`agentSlowLogCommand`); a session row carries the command and never the connection name a client set, on every
 * session.
 *
 * Readings Studio's panels and agent grounding were shaped by, moved here from their comments: `analyze` is `INFO`,
 * each `key:value` line one row with the section it sat under, so the count in its message is the row count (#1453);
 * and plan mode, grounded on a seeded server with 17 real prefixes, drafted `KEYS user:*` and `ZCARD user:*` against
 * the derived groupings it had been handed as tables (#414), which name no key.
 */
import {
  CallRefusalError,
  type ActiveSessionDetails,
  type DatabaseOverview,
  type HealthInfo,
  type MaintenanceRunAnswer,
  type MaintenanceRunRequest,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type PerformanceMetrics,
  type SessionActivity,
  type SlowQueryStats,
  type StorageStats,
} from "@libredb/provider-sdk/calls";
import { QueryError } from "./kinds";
import { labelServerVersion } from "./labels";
import { parseInfoResult } from "./replies";
import { isStop, liveClient, onSharedConnection, type RedisSession } from "./session";
import { type CallTime, within } from "./time";

/** `INFO`'s `key:value` lines by key, the `# Section` headers and blank lines left out. */
function parseRedisInfo(info: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of info.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx > 0) {
      result[trimmed.substring(0, colonIdx)] = trimmed.substring(colonIdx + 1);
    }
  }
  return result;
}

/** The keyspace hit ratio as a percentage to one place, "100.0" on a server that has served no read yet. */
function calculateHitRatio(info: Readonly<Record<string, string>>): string {
  const hits = parseInt(info.keyspace_hits || "0");
  const misses = parseInt(info.keyspace_misses || "0");
  const total = hits + misses;
  if (total === 0) return "100.0";
  return ((hits / total) * 100).toFixed(1);
}

/**
 * A duration as the panels show it: milliseconds under a second, then seconds, minutes and hours to two places. A copy
 * of Studio's own formatter, which a package imports nothing of Studio to reach.
 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(2)}m`;
  return `${(ms / 3600000).toFixed(2)}h`;
}

/**
 * A count the server answered as an integer reply, or undefined when it answered anything else.
 *
 * The connection sets `stringNumbers`, so ioredis hands every integer reply over as its digits and `DBSIZE` answers
 * `"42"`, not `42`. A count is far inside the safe range, so it is read back as a number here; a check for
 * `typeof reply === "number"` alone would refuse every one of them. A number is accepted as well, so a client built
 * without the option reads the same.
 */
export function integerReply(reply: unknown): number | undefined {
  if (typeof reply === "number") return Number.isInteger(reply) ? reply : undefined;
  return typeof reply === "string" && /^-?\d+$/.test(reply) ? Number(reply) : undefined;
}

/** `CLIENT LIST` flags. `b` is a client blocked on a command; every other flag, including `N`, is idle. */
function redisSessionActivity(flags: string): SessionActivity {
  return flags.includes("b") ? "waiting" : "idle";
}

/** `SLOWLOG_ENTRY_MAX_ARGC`: past it, Redis keeps 31 words and makes the 32nd `... (N more arguments)`. */
const SLOW_LOG_MAX_WORDS = 32;
const SLOW_LOG_CUT_MARKER = /^\.\.\. \((\d+) more arguments\)$/;
const SLOW_LOG_ENTRY_WITHHELD = "(the entry's command words were not a list, so none is shown)";

/**
 * A slow-log entry's command words as an agent-mode session reports them: the command name and how many arguments it
 * took, never an argument, since an argument is a key name or a stored value. The cut marker is read only on an entry
 * of exactly 32 words, the one place Redis writes it, so an argument that merely reads like it is counted as the one
 * argument it is.
 */
function agentSlowLogCommand(words: unknown): string {
  if (!Array.isArray(words) || words.length === 0) return SLOW_LOG_ENTRY_WITHHELD;
  const [command, ...args] = words.map(String);
  const marker = words.length === SLOW_LOG_MAX_WORDS ? SLOW_LOG_CUT_MARKER.exec(args[args.length - 1]) : null;
  const count = marker === null ? args.length : args.length - 1 + Number(marker[1]);
  return `${command} (${count} ${count === 1 ? "argument" : "arguments"})`;
}

/** A failure's own words, for the reads that carry them. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The health answer: the connected clients, the memory in use and the keyspace hit ratio from one `INFO`. A refused or
 * failed `INFO` raises the server's words, never zeros for a read that did not happen: an ACL user without `+info`
 * connects and browses keys, and its health is the server's refusal.
 */
export async function readRedisHealth(session: RedisSession, call: CallTime): Promise<HealthInfo> {
  const { client } = await liveClient(session, call);
  let info: string;
  try {
    info = await within(call, "command", () => client.info());
  } catch (error) {
    if (isStop(error)) throw error;
    throw new QueryError(`Failed to get Redis health: ${messageOf(error)}`);
  }
  const parsed = parseRedisInfo(info);
  return {
    activeConnections: parseInt(parsed.connected_clients || "0"),
    databaseSize: parsed.used_memory_human || "0B",
    cacheHitRatio: calculateHitRatio(parsed),
    slowQueries: [],
    activeSessions: [],
  };
}

/**
 * The overview: the server named by `labelServerVersion`, its uptime, clients and memory from `INFO`, and its key count
 * from `DBSIZE`. A `DBSIZE` reply that is not a count is refused: `tableCount` is required, so the only alternative
 * would be a stand-in number nobody measured.
 */
async function readOverview(session: RedisSession, call: CallTime): Promise<DatabaseOverview> {
  const hold = await liveClient(session, call);
  const parsed = parseRedisInfo(await onSharedConnection(hold, call, () => hold.client.info()));
  const dbsize = integerReply(await onSharedConnection(hold, call, () => hold.client.dbsize()));
  if (dbsize === undefined) throw new QueryError("Redis answered no key count for the overview");
  return {
    version: labelServerVersion(parsed),
    uptime: formatDuration(parseInt(parsed.uptime_in_seconds || "0") * 1000),
    activeConnections: parseInt(parsed.connected_clients || "0"),
    // Dragonfly publishes this limit as `max_clients` (underscored); every other relative that publishes one (Redis,
    // Valkey, KeyDB) uses `maxclients`.
    maxConnections: parseInt(parsed.maxclients || parsed.max_clients || "0"),
    databaseSize: parsed.used_memory_human || "0B",
    databaseSizeBytes: parseInt(parsed.used_memory || "0"),
    tableCount: dbsize,
    indexCount: 0,
  };
}

/** The keyspace hit ratio and the operations per second, from one `INFO`. */
async function readPerformance(session: RedisSession, call: CallTime): Promise<PerformanceMetrics> {
  const hold = await liveClient(session, call);
  const parsed = parseRedisInfo(await onSharedConnection(hold, call, () => hold.client.info()));
  return {
    cacheHitRatio: parseFloat(calculateHitRatio(parsed)),
    queriesPerSecond: parseFloat(parsed.instantaneous_ops_per_sec || "0"),
  };
}

/**
 * The newest `limit` `SLOWLOG` entries, each one call of its duration in milliseconds (the log writes microseconds),
 * its command words joined, or written as they are when the server answered them as something other than a list; on
 * an agent-mode session, the command name and its argument count alone (`agentSlowLogCommand`).
 */
async function readSlowQueries(session: RedisSession, limit: number, call: CallTime): Promise<SlowQueryStats[]> {
  const { client } = await liveClient(session, call);
  let slowlog: unknown;
  try {
    slowlog = await within(call, "command", () => client.call("SLOWLOG", "GET", String(limit)));
  } catch (error) {
    if (isStop(error)) throw error;
    return [];
  }
  if (!Array.isArray(slowlog)) return [];
  return slowlog.map((entry: unknown[]) => ({
    queryId: String(entry[0]),
    query: session.agentProfile
      ? agentSlowLogCommand(entry[3])
      : Array.isArray(entry[3])
        ? (entry[3] as string[]).join(" ")
        : String(entry[3]),
    calls: 1,
    totalTime: Number(entry[2]) / 1000,
    avgTime: Number(entry[2]) / 1000,
    rows: 0,
  }));
}

/** The first `limit` clients `CLIENT LIST` names, in its order, the user from its `user` field. */
async function readActiveSessions(
  session: RedisSession,
  limit: number,
  call: CallTime,
): Promise<ActiveSessionDetails[]> {
  const { client } = await liveClient(session, call);
  let clientList: string;
  try {
    clientList = (await within(call, "command", () => client.client("LIST"))) as string;
  } catch (error) {
    if (isStop(error)) throw error;
    return [];
  }
  const sessions: ActiveSessionDetails[] = [];
  for (const line of clientList.split("\n")) {
    if (sessions.length >= limit) break;
    if (!line.trim()) continue;
    const fields = Object.fromEntries(
      line.split(" ").map((pair) => {
        const eq = pair.indexOf("=");
        return eq > 0 ? [pair.substring(0, eq), pair.substring(eq + 1)] : [pair, ""];
      }),
    );
    sessions.push({
      pid: fields.id || "0",
      user: fields.user || "default",
      database: fields.db || "0",
      state: fields.flags || "N",
      activity: redisSessionActivity(fields.flags || "N"),
      query: fields.cmd || "idle",
      duration: `${Math.round(parseInt(fields.idle || "0"))}s`,
      durationMs: parseInt(fields.idle || "0") * 1000,
      clientAddr: fields.addr || "",
    });
  }
  return sessions;
}

/** The one storage row: the memory in use, and its share of `maxmemory` where one is configured. */
async function readStorage(session: RedisSession, call: CallTime): Promise<StorageStats[]> {
  const hold = await liveClient(session, call);
  const parsed = parseRedisInfo(await onSharedConnection(hold, call, () => hold.client.info("memory")));
  return [
    {
      name: "Memory",
      size: parsed.used_memory_human || "0B",
      sizeBytes: parseInt(parsed.used_memory || "0"),
      usagePercent:
        parsed.maxmemory && parsed.maxmemory !== "0"
          ? (parseInt(parsed.used_memory || "0") / parseInt(parsed.maxmemory)) * 100
          : undefined,
    },
  ];
}

/** One panel the manifest offers, read on the session's client within `call`. */
export async function readRedisPanel(
  session: RedisSession,
  request: MonitoringPanelRequest,
  call: CallTime,
): Promise<MonitoringPanelAnswer> {
  switch (request.panel) {
    case "overview":
      return { overview: await readOverview(session, call) };
    case "performance":
      return { performance: await readPerformance(session, call) };
    case "slowQueries":
      return { slowQueries: await readSlowQueries(session, request.limit, call) };
    case "activeSessions":
      return { activeSessions: await readActiveSessions(session, request.limit, call) };
    case "storage":
      return { storage: await readStorage(session, call) };
    default:
      // Studio's host and the SDK's serve send only a panel the manifest offers (`checkMonitoringPanelRequest`), so
      // another one is a caller that skipped that check, refused as they refuse it, with the SDK's call refusal of the
      // panel rule; it is no provider error kind.
      throw new CallRefusalError([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
}

/**
 * The server info, the one maintenance operation the manifest lists (`analyze`, labelled Server Info): `INFO` as one
 * row per `key:value` metric, through the reader a typed `INFO` uses, timed on the call's clock. A refused or failed
 * `INFO` answers a failed run carrying the server's words; any other operation is refused before anything is sent.
 */
export async function runRedisMaintenance(
  session: RedisSession,
  request: MaintenanceRunRequest,
  call: CallTime,
): Promise<MaintenanceRunAnswer> {
  if (request.operation !== "analyze") {
    throw new QueryError(`Unsupported maintenance type for Redis: ${request.operation}`);
  }
  const { client } = await liveClient(session, call);
  const started = call.now();
  try {
    const info = await within(call, "command", () => client.info());
    const executionTime = Math.round(call.now() - started);
    const parsed = parseInfoResult(info);
    return {
      success: true,
      executionTime,
      message: `Server info retrieved (${parsed.rowCount} metrics)`,
      rows: parsed.rows,
      fields: parsed.fields,
    };
  } catch (error) {
    if (isStop(error)) throw error;
    return { success: false, executionTime: Math.round(call.now() - started), message: messageOf(error) };
  }
}
