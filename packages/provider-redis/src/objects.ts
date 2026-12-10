/**
 * The Redis object surface: the numbered databases as the one container level, the key patterns a bounded `SCAN`
 * groups and the function libraries `FUNCTION LIST` names as the two kinds, and a library's Lua source. Ported from
 * Studio's legacy provider (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f: `listContainers`, `countObjects`,
 * `listObjects`, `describeObject`, `describeObjects`, `readObjectSource`, `withDatabase`, `scanKeyGroups` and the
 * readers beside them) with its readings and sentences, and the key browser's walk (`redisKeyScanPage`, the legacy
 * `scanKeysPage`). A library's source part offers its edit where the model's kind accepts one; the edit itself is
 * object-edit.ts's.
 *
 * THE MODEL IS THE MANIFEST'S. The levels and kinds every read checks a path or a kind against are the manifest's
 * `objects` (`REDIS_OBJECT_MODEL`), handed to each read as a parameter, so a read never takes a database from a fixed
 * position or answers for a kind the model does not declare: a container level is found by its id and a path's
 * length follows the declared levels.
 *
 * A CONNECTION OF ITS OWN FOR A READ OF A DATABASE (`withDatabase`). The tree names the database it reads, and a
 * `SELECT` on the session's client would move every other user of the stored connection, so each count, listing and
 * description of a key pattern opens a client in that database, reads and closes it. That connection is opened within
 * the read's own call, waiting what the call has left, and every wait ends when the call's signal aborts. The database
 * list and a library's source are server-wide and are read on the session's client, as the legacy provider read them.
 *
 * AGENT MODE. A session opened read-only (`session.agentProfile`: the agent read-only profile's, or the operations
 * profile's, which plan mode grounds on) names no stored value: a key with no delimiter is counted under one grouping
 * and never named (`agentKeyGrouping`), and a server refusal is worded without the ACL user it names. A session of the
 * read-only profile that is sent the agent's statements (`session.options.readOnlyProfile`) reads its own database
 * alone, counts nothing, lists no key or library name, and refuses a grouping's detail: key names count as stored
 * values, and its reads are the agent's own (`agent-read.ts`).
 */
import type Redis from "ioredis";
import {
  applySourceBound,
  type ColumnSchema,
  type Container,
  type DatabaseObject,
  type KeyScanAnswer,
  type KeyScanRequest,
  type KindCount,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type SourceRequest,
  type TreeAnswer,
  PAGE_MAX_BYTES,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/compose";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { comparePaths } from "@libredb/provider-sdk/objects";
import manifest from "../libredb-provider.json" with { type: "json" };
import { KEY_NAMES_WITHHELD, PROFILE_SURFACE_REFUSED } from "./agent-surface";
import { agentRefusalReason, isServerErrorReply, openRedisClient, redisError } from "./client";
import { ConnectionError, QueryError, RefusedBeforeSendError } from "./kinds";
import { integerReply } from "./monitoring";
import { isStop, liveClient, type RedisSession, SESSION_CLOSED } from "./session";
import { type CallTime, within } from "./time";

/** One container level of the model. */
export interface RedisContainerLevel {
  readonly id: string;
  readonly label: string;
  readonly labelPlural: string;
}

/** One object kind of the model, with the members the surface reads. */
export interface RedisObjectKind {
  readonly id: string;
  readonly role: string;
  readonly label: string;
  readonly labelPlural: string;
  readonly hasSource?: boolean;
  readonly sourceLanguage?: string | null;
  readonly hasColumns?: boolean;
  readonly acceptsSourceEdits?: boolean;
}

/** The levels and kinds the surface reads its paths and kinds against. */
export interface RedisObjectModel {
  readonly containerLevels: readonly RedisContainerLevel[];
  readonly objectKinds: readonly RedisObjectKind[];
}

/** The manifest's object model composed (`composeObjectModel`): the one the record serves. */
export const REDIS_OBJECT_MODEL: RedisObjectModel = composeObjectModel(manifest.engines[0].objects as ObjectModel);

/** How many keys one `SCAN` walk samples before it stops: the key pattern kind's whole bound. */
const KEY_SCAN_LIMIT = 1000;

/**
 * What a key pattern count was counted from when the walk stopped on its key budget: a walk that stopped early counted
 * the groupings it saw, so the count is a floor, while a walk whose cursor came back to 0 saw the whole keyspace and
 * is exact. Phrased to follow "counted from".
 */
const KEY_SCAN_SAMPLE_SENTENCE = `the first ${KEY_SCAN_LIMIT.toLocaleString("en-US")} keys of one SCAN walk`;

/**
 * The second of the two bounds a bulk column read reports: not the caller's, but the walk's own, reported on an
 * unbounded read too, in the words the count's sample sentence uses.
 */
const SCAN_BOUND_SENTENCE = `the key walk stopped at ${KEY_SCAN_SAMPLE_SENTENCE}`;

/** The one part id a function library's source document has: the read mints it, and the edit refuses any other. */
export const REDIS_SOURCE_PART_ID = "definition";

/**
 * The sentence a bulk column read cut by its caller's limit says, as every provider says it: a copy of Studio core's
 * sentence, which a package imports nothing of Studio to reach.
 */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/** The declared container levels, at most two deep, as Studio reads a declaration's depth. */
function declaredLevels(model: RedisObjectModel): readonly RedisContainerLevel[] {
  return model.containerLevels.slice(0, Math.min(model.containerLevels.length, 2));
}

export function findKind(model: RedisObjectModel, id: string): RedisObjectKind | undefined {
  return model.objectKinds.find((kind) => kind.id === id);
}

/**
 * Refuses a container path that is not the declared levels, one segment each: the manifest states the `exact` path
 * shape, so a partial path, which would leave a level unbound and answer an empty folder, is refused as a longer one is.
 */
function assertContainerPathShape(model: RedisObjectModel, container: readonly string[]): void {
  const levels = declaredLevels(model);
  if (container.length === levels.length) return;
  const shape = levels.length === 0 ? "empty" : `[${levels.map((level) => level.label.toLowerCase()).join(", ")}]`;
  throw new QueryError(`A Redis container path is ${shape}, received ${JSON.stringify(container)}`);
}

/** Refuses an object path that is not the declared levels and the object's name: no kind is attached to another. */
export function assertObjectPathShape(model: RedisObjectModel, kind: string, path: readonly string[]): void {
  const shape = [...declaredLevels(model).map((level) => level.label.toLowerCase()), "name"];
  if (path.length === shape.length) return;
  throw new QueryError(`A Redis "${kind}" path is [${shape.join(", ")}], received ${JSON.stringify(path)}`);
}

/** The segment of `path` belonging to the declared container level `id`, never a fixed position. */
function containerSegment(model: RedisObjectModel, path: readonly string[], id: string): string {
  const levels = declaredLevels(model);
  const index = levels.findIndex((level) => level.id === id);
  const segment = index < 0 ? undefined : path.slice(0, levels.length)[index];
  if (segment === undefined) {
    throw new QueryError(
      `A Redis path needs a "${id}" container level and a segment for it; the declaration is ` +
        `[${levels.map((level) => level.id).join(", ")}] and the path is ${JSON.stringify(path)}`,
    );
  }
  return segment;
}

/**
 * The numbered database one container path names. A path of the wrong length and a segment that is not a number are
 * refused rather than read as database 0, which on this engine is a different set of keys entirely. A number no server
 * has is not refused here: the server answers "ERR DB index is out of range" in its own words, which name the
 * deployment's real limit.
 */
function containerDatabase(model: RedisObjectModel, container: readonly string[]): number {
  assertContainerPathShape(model, container);
  const segment = containerSegment(model, container, "schema");
  if (!/^\d+$/.test(segment)) {
    throw new QueryError(`A Redis database is a number, received ${JSON.stringify(segment)}`);
  }
  return Number(segment);
}

/**
 * The grouping one key belongs to on an editor session: `user:123` and `user:456` are both `user:*`, and a key with no
 * colon is its own. An agent-mode session groups through `agentKeyGrouping`, which defers to this one for every
 * delimited key, so the same keyspace is never grouped two different ways.
 */
function keyGrouping(key: string): string {
  const colonIdx = key.indexOf(":");
  if (colonIdx > 0) {
    return key.substring(0, colonIdx) + ":*";
  }
  return key;
}

/**
 * The one grouping an agent-mode session counts every key with no delimiter under. Such a key is its own grouping in
 * the editor, so naming it would hand the agent the whole key name. It cannot collide with a delimited grouping, which
 * always ends in `:*`.
 */
const UNDELIMITED_KEY_GROUP = "(keys with no delimiter)";

/** `keyGrouping` on an agent-mode session: a delimited key names its leading segment, any other key none. */
function agentKeyGrouping(key: string): string {
  return key.indexOf(":") > 0 ? keyGrouping(key) : UNDELIMITED_KEY_GROUP;
}

/** How `session` groups a key: `agentKeyGrouping` on an agent-mode session, `keyGrouping` on an editor one. */
function groupingOf(session: RedisSession): (key: string) => string {
  return session.agentProfile ? agentKeyGrouping : keyGrouping;
}

/** Refuses a read that sends nothing on a closed session, as every read that sends something refuses it. */
function refuseClosed(session: RedisSession): void {
  if (session.closed) throw new RefusedBeforeSendError(SESSION_CLOSED);
}

/**
 * The three columns every row of a key grouping has, derived rather than read from a catalog: Redis publishes no schema
 * for a key, so `key` is the real key name and the primary one, and `value` and `type` carry the value types sampled
 * from the grouping's keys until three distinct ones are held (`scanKeyGroups`), which is why a grouping holding strings
 * and hashes reads `string/hash`.
 */
function keyGroupColumns(sampledTypes: ReadonlySet<string>): ColumnSchema[] {
  const types = Array.from(sampledTypes);
  return [
    { name: "key", type: "string", nullable: false, isPrimary: true },
    { name: "value", type: types.join("/"), nullable: true, isPrimary: false },
    { name: "type", type: types.join(", "), nullable: false, isPrimary: false },
  ];
}

/**
 * The `databases` value out of a `CONFIG GET databases` reply, found by its key: `CONFIG GET` accepts a glob and
 * answers every matching parameter, so a position is a property of the request. A reply with no usable value raises,
 * since 16 would be a number nobody measured and 1 would hide fifteen databases that may hold keys.
 */
function parseDatabaseCount(reply: unknown): number {
  const entries = Array.isArray(reply) ? reply : [];
  for (let index = 0; index + 1 < entries.length; index += 2) {
    if (String(entries[index]) !== "databases") continue;
    const count = Number(entries[index + 1]);
    if (Number.isInteger(count) && count > 0) return count;
    throw new QueryError(`Redis answered a CONFIG GET databases value of ${JSON.stringify(entries[index + 1])}`);
  }
  throw new QueryError("Redis answered no databases value to CONFIG GET databases");
}

/**
 * The library names out of a `FUNCTION LIST` reply, in the server's order. Measured against redis 8.10.0 through
 * ioredis (RESP2): one entry per library, each a flat key/value list, so the name is read by its key `library_name`,
 * never at `entry[1]`; an entry with no `library_name` is skipped, since a row that cannot be addressed must not become
 * a tree node that opens onto nothing.
 */
function parseFunctionLibraries(reply: unknown): string[] {
  const names: string[] = [];
  for (const entry of Array.isArray(reply) ? reply : []) {
    if (!Array.isArray(entry)) continue;
    for (let index = 0; index + 1 < entry.length; index += 2) {
      if (String(entry[index]) !== "library_name") continue;
      const name = entry[index + 1];
      if (typeof name === "string") names.push(name);
      break;
    }
  }
  return names;
}

/**
 * One library's `library_code` out of a `FUNCTION LIST ... WITHCODE` reply, selected byte-equal. Measured on redis
 * 8.10.0: the library dictionary is case-sensitive, so `libredb_probe` and `LIBREDB_PROBE` coexist, while the
 * `LIBRARYNAME` argument is a case-insensitive glob, so one lookup for either name answers both, in no order the
 * protocol promises. Undefined is absence: `FUNCTION LIST LIBRARYNAME no_such_library` answers an empty array, not an
 * error.
 */
function parseFunctionLibraryCode(reply: unknown, name: string): string | undefined {
  for (const entry of Array.isArray(reply) ? reply : []) {
    if (!Array.isArray(entry)) continue;
    let matched = false;
    let code: string | undefined;
    for (let index = 0; index + 1 < entry.length; index += 2) {
      const key = String(entry[index]);
      const value = entry[index + 1];
      if (key === "library_name" && value === name) matched = true;
      if (key === "library_code" && typeof value === "string") code = value;
    }
    if (matched) return code;
  }
  return undefined;
}

/**
 * Whether a driver rejection is the server refusing the command itself (#2163): an unknown or renamed command ("ERR
 * unknown command ...") or an ACL denial ("NOPERM ..."), both measured on valkey 9.1.3 for `CONFIG GET`.
 */
function isRefusedCommandReply(error: unknown): boolean {
  if (!isServerErrorReply(error)) return false;
  return error.message.startsWith("ERR unknown command") || error.message.startsWith("NOPERM ");
}

/** The words of a failure, a server refusal or a driver's own. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One key grouping a walk saw: how many of its keys, and the value types sampled under it. */
interface KeyGroup {
  count: number;
  readonly types: Set<string>;
}

/**
 * One bounded `SCAN` walk of the client's database, collapsed to one entry per key grouping: the one enumerator of the
 * key pattern kind, so a count and a listing are the same walk. Bounded at `KEY_SCAN_LIMIT` keys, since a full walk of
 * a production keyspace is unbounded work on the server, and never `KEYS *`, which blocks the server for the walk.
 * A cursor back at "0" means the server walked everything it holds; anything else means the budget stopped the walk.
 *
 * Each key's `TYPE` is read while its grouping holds fewer than three distinct types, so a grouping whose keys all hold
 * one type has every key it saw typed, one `TYPE` each (a grouping of 1,000 strings sends 1,000). A `TYPE` the server
 * refuses leaves no type for that key rather than a guessed one.
 */
async function scanKeyGroups(
  client: Redis,
  groupKey: (key: string) => string,
): Promise<{ groups: Map<string, KeyGroup>; truncated: boolean }> {
  const groups = new Map<string, KeyGroup>();
  let cursor = "0";
  let totalScanned = 0;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page starts at the cursor the one before it answered.
    const [nextCursor, keys] = await client.scan(cursor, "COUNT", 100);
    cursor = nextCursor;
    for (const key of keys) {
      totalScanned++;
      const prefix = groupKey(key);
      let group = groups.get(prefix);
      if (group === undefined) {
        group = { count: 0, types: new Set() };
        groups.set(prefix, group);
      }
      group.count++;
      if (group.types.size < 3) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- a grouping samples types until it holds three.
          group.types.add(await client.type(key));
        } catch {
          // A refused TYPE leaves the key untyped: no type is guessed for it.
        }
      }
    }
  } while (cursor !== "0" && totalScanned < KEY_SCAN_LIMIT);
  return { groups, truncated: cursor !== "0" };
}

/** One walk turned into its key groupings, sorted by path: `SCAN` promises no order, not even between two walks. */
async function keyspaceEntries(
  client: Redis,
  container: readonly string[],
  groupKey: (key: string) => string,
): Promise<{ entries: { object: DatabaseObject; types: ReadonlySet<string> }[]; truncated: boolean }> {
  const { groups, truncated } = await scanKeyGroups(client, groupKey);
  const entries = [...groups.entries()]
    .map(([pattern, info]) => ({
      // The keys this walk saw under the prefix: a sample wherever the keyspace is larger than the bound.
      object: { path: [...container, pattern], name: pattern, kind: "keyspace", rowCount: info.count },
      types: info.types as ReadonlySet<string>,
    }))
    .sort((left, right) => comparePaths(left.object.path, right.object.path));
  return { entries, truncated };
}

/** One walked grouping as its detail, shared by the single and the bulk read so the two spell it alike. */
function keyspaceDetail(path: readonly string[], types: ReadonlySet<string>): ObjectDetail {
  return { path: [...path], columns: keyGroupColumns(types), indexes: [], foreignKeys: [] };
}

/**
 * The objects of one kind in one database, and whether the read was bounded: the one reader of either catalog, so a
 * count, its rows and its completeness come from one read. A function library is server-scoped and the folder is per
 * database, so the same library is listed under every database: `FUNCTION LIST` takes no database and `SELECT` does
 * not change its answer (measured on redis 8.10.1).
 */
async function listIn(
  client: Redis,
  container: readonly string[],
  kind: string,
  groupKey: (key: string) => string,
): Promise<{ objects: DatabaseObject[]; sampledFrom?: string }> {
  if (kind === "keyspace") {
    const { entries, truncated } = await keyspaceEntries(client, container, groupKey);
    const objects = entries.map((entry) => entry.object);
    return truncated ? { objects, sampledFrom: KEY_SCAN_SAMPLE_SENTENCE } : { objects };
  }
  if (kind === "function") {
    const reply = await client.call("FUNCTION", "LIST");
    return {
      objects: parseFunctionLibraries(reply)
        .map((name) => ({ path: [...container, name], name, kind }))
        .sort((left, right) => comparePaths(left.path, right.path)),
    };
  }
  throw new QueryError(`Redis declares the kind "${kind}" but has no command that lists it`);
}

/**
 * `read` on a client of its own in database `db`, opened within `call` and closed after the read, whatever it answered.
 * A closed session refuses before anything is opened. A failure the read raised itself and the call's stop leave as
 * they are; on an agent-mode session a server refusal is worded without the ACL user its words name; anything else
 * the driver or the server failed is the editor's "Redis error: ...", or the refusal of a reconnect's `SELECT` of the
 * database on this connection.
 */
async function withDatabase<T>(
  session: RedisSession,
  db: number,
  call: CallTime,
  read: (client: Redis) => Promise<T>,
): Promise<T> {
  if (session.closed) throw new RefusedBeforeSendError(SESSION_CLOSED);
  const hold = await openRedisClient(
    session.driver,
    session.options,
    { db, agentProfile: session.agentProfile, oneCommand: false },
    call,
  );
  try {
    return await within(call, "command", () => read(hold.client));
  } catch (error) {
    if (isStop(error) || error instanceof QueryError) throw error;
    if (session.agentProfile && isServerErrorReply(error)) {
      throw new QueryError(`Redis refused the read: ${agentRefusalReason(error)}`);
    }
    throw redisError(hold, error);
  } finally {
    hold.client.disconnect();
  }
}

/**
 * The numbered databases this deployment has, from `CONFIG GET databases`: a stock server answers 16 and the same image
 * in cluster mode answers 1, so the reply carries the deployment's shape. Every database is listed, the empty ones
 * included, since all exist at all times. A server that refuses the command itself (renamed away, or an ACL user
 * without it) lists the session's database alone, the one database known to exist; any other failure raises. A session
 * of the agent read-only profile lists its own database alone and sends nothing: the agent reads that database alone,
 * and `CONFIG GET` is an admin command its user is refused.
 */
async function listContainers(
  session: RedisSession,
  parent: readonly string[] | undefined,
  call: CallTime,
): Promise<Container[]> {
  refuseClosed(session);
  if (parent !== undefined && parent.length > 0) return [];
  const own = session.options.database;
  if (session.options.readOnlyProfile) return [sessionDatabaseAlone(own)];
  const hold = await liveClient(session, call);
  let reply: unknown;
  try {
    reply = await within(call, "command", () => hold.client.call("CONFIG", "GET", "databases"));
  } catch (error) {
    if (isStop(error)) throw error;
    if (isRefusedCommandReply(error)) return [sessionDatabaseAlone(own)];
    throw redisError(hold, error);
  }
  const count = parseDatabaseCount(reply);
  return Array.from({ length: count }, (_, index) => ({
    path: [String(index)],
    name: String(index),
    level: 0,
    // A connection is in one database at all times, so the session's default is never ambiguous.
    isSessionDefault: index === own,
  }));
}

/** The container list's one entry when it holds only the database the session is in. */
function sessionDatabaseAlone(database: number): Container {
  return { path: [String(database)], name: String(database), level: 0, isSessionDefault: true };
}

/**
 * How many objects of each declared kind one database holds: each the length of its kind's listing, so a badge and
 * its folder cannot disagree, and per kind, so a relative with no `FUNCTION` command carries its refusal there while
 * its keyspace count stands. A count from a walk the key budget cut is a floor, marked with what it was counted from.
 * A session of the agent read-only profile counts nothing: a keyspace count is a count of groupings of key names,
 * which the agent is not given, so every kind answers why.
 */
async function countObjects(
  session: RedisSession,
  container: readonly string[],
  call: CallTime,
  model: RedisObjectModel,
): Promise<Record<string, KindCount>> {
  const db = containerDatabase(model, container);
  if (session.options.readOnlyProfile) {
    refuseClosed(session);
    return Object.fromEntries(model.objectKinds.map((kind) => [kind.id, { unavailable: KEY_NAMES_WITHHELD }]));
  }
  const groupKey = groupingOf(session);
  return withDatabase(session, db, call, async (client) => {
    const counts: Record<string, KindCount> = {};
    for (const kind of model.objectKinds) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- the kinds are read one after another on the one connection.
        const { objects, sampledFrom } = await listIn(client, container, kind.id, groupKey);
        counts[kind.id] =
          sampledFrom === undefined ? { count: objects.length } : { count: objects.length, sampledFrom };
      } catch (error) {
        // The server's own sentence, unprefixed: it is shown as the reason a folder has no number.
        counts[kind.id] = { unavailable: messageOf(error) };
      }
    }
    return counts;
  });
}

/**
 * One kind's objects in one database, the kind checked against the model before anything is opened. A session of the
 * agent read-only profile lists none.
 */
async function listObjects(
  session: RedisSession,
  container: readonly string[],
  kind: string,
  call: CallTime,
  model: RedisObjectModel,
): Promise<DatabaseObject[]> {
  if (findKind(model, kind) === undefined) throw new QueryError(`Redis declares no object kind "${kind}"`);
  const db = containerDatabase(model, container);
  if (session.options.readOnlyProfile) {
    refuseClosed(session);
    return [];
  }
  const groupKey = groupingOf(session);
  return withDatabase(session, db, call, async (client) => (await listIn(client, container, kind, groupKey)).objects);
}

/**
 * What one object of one kind is made of. A function library answers three empty lists with no round trip: it has no
 * columns, indexes or foreign keys, which is a fact of the kind. A key grouping the current walk no longer holds
 * raises, since a grouping derived from a walk ceases to exist with its last key. A session of the agent read-only
 * profile refuses the read, and a closed session refuses a library's as it refuses every read.
 */
async function describeObject(
  session: RedisSession,
  path: readonly string[],
  kind: string,
  call: CallTime,
  model: RedisObjectModel,
): Promise<ObjectDetail> {
  if (findKind(model, kind) === undefined) throw new QueryError(`Redis declares no object kind "${kind}"`);
  assertObjectPathShape(model, kind, path);
  if (session.options.readOnlyProfile) throw new QueryError(PROFILE_SURFACE_REFUSED);
  if (kind !== "keyspace") {
    refuseClosed(session);
    return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
  }
  const db = containerDatabase(model, path.slice(0, declaredLevels(model).length));
  // The last segment, never `path[1]`: at depth 2 the second segment is a container.
  const name = path[path.length - 1];
  const groupKey = groupingOf(session);
  return withDatabase(session, db, call, async (client) => {
    const info = (await scanKeyGroups(client, groupKey)).groups.get(name);
    if (info === undefined) {
      throw new QueryError(
        `No key under ${JSON.stringify(name)} was found in the ${KEY_SCAN_LIMIT}-key SCAN of database ${db}`,
      );
    }
    return keyspaceDetail(path, info.types);
  });
}

/**
 * Every key grouping's detail in one database from ONE walk, at most `limit` of them in path order. Two bounds are
 * reported and named apart: the caller's limit, and the walk's own key budget, reported on an unbounded read too. The
 * guards run in order: the kind, the container, the limit, which is refused rather than clamped. A function library
 * folder answers an empty batch with no round trip, and so does every folder on a session of the agent read-only
 * profile; a closed session refuses either, as it refuses every read.
 */
async function describeObjects(
  session: RedisSession,
  container: readonly string[],
  kind: string,
  limit: number | undefined,
  call: CallTime,
  model: RedisObjectModel,
): Promise<ObjectDetailBatch> {
  if (findKind(model, kind) === undefined) throw new QueryError(`Redis declares no object kind "${kind}"`);
  const db = containerDatabase(model, container);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new QueryError(`A Redis bulk column read limit must be a positive whole number, received ${limit}`);
  }
  if (kind === "function" || session.options.readOnlyProfile) {
    refuseClosed(session);
    return { details: [] };
  }
  if (kind !== "keyspace") throw new QueryError(`Redis declares the kind "${kind}" but has no command that lists it`);
  const groupKey = groupingOf(session);
  return withDatabase(session, db, call, async (client) => {
    const { entries, truncated: scanTruncated } = await keyspaceEntries(client, container, groupKey);
    const bounded = limit !== undefined && entries.length > limit;
    const details = (bounded ? entries.slice(0, limit) : entries).map((entry) =>
      keyspaceDetail(entry.object.path, entry.types),
    );
    if (!bounded && !scanTruncated) return { details };
    const reasons = [
      ...(bounded ? [callerBoundTruncationReason(limit)] : []),
      ...(scanTruncated ? [SCAN_BOUND_SENTENCE] : []),
    ];
    // The caller's limit whenever it bit; otherwise the number this read produced, since the walk's bound is a key
    // budget and not an object count, and `reason` carries what stopped it.
    return { details, truncated: { limit: bounded ? limit : details.length, reason: reasons.join(", and ") } };
  });
}

/** One tree request on the session, against `model`, the manifest's unless a test hands another. */
export async function redisTree(
  session: RedisSession,
  request: TreeRequest,
  call: CallTime,
  model: RedisObjectModel = REDIS_OBJECT_MODEL,
): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: await listContainers(session, request.parent, call) };
    case "count":
      return { counts: await countObjects(session, request.container, call, model) };
    case "list":
      return { objects: await listObjects(session, request.container, request.kind, call, model) };
    case "describe":
      return { detail: await describeObject(session, request.path, request.kind, call, model) };
    case "describeMany":
      return describeObjects(session, request.container, request.kind, request.limit, call, model);
  }
}

/**
 * A function library's Lua source, `FUNCTION LIST LIBRARYNAME <name> WITHCODE` on the session's client, the library
 * selected byte-equal. The kind must declare source and its language, both read off the model before anything is
 * sent; the path must be the declared levels and the name. A library the server does not hold, or holds with no code,
 * raises, since an empty editor over a definition that was never read is no answer. The server refusing the command is
 * the part's refusal in its own words; a transport failure raises instead, because nobody answering is not the
 * server's "no" (KeyDB, DragonflyDB and Garnet have no `FUNCTION` command and each refuses in its own words, measured
 * 2026-09-11). `limit`, where given, bounds the text as the SDK bounds it.
 *
 * The part offers its edit where the model's kind accepts one (`acceptsSourceEdits`), read off the declaration and
 * never off the kind's id, and on a part the caller's bound cut too: the bound is the request's, the same library read
 * without one is whole, and the edit's plan refuses a definition over the edit bound itself. A kind that accepts no
 * edit answers no `edit` member at all, a different fact from an edit not offered.
 */
export async function readRedisObjectSource(
  session: RedisSession,
  request: SourceRequest,
  call: CallTime,
  model: RedisObjectModel = REDIS_OBJECT_MODEL,
  limit?: number,
): Promise<ObjectSourceDocument> {
  const { path, kind } = request;
  const spec = findKind(model, kind);
  if (spec?.hasSource !== true) throw new QueryError(`Redis declares no readable source for the kind "${kind}"`);
  const language = spec.sourceLanguage;
  if (language === undefined || language === null) {
    throw new QueryError(
      `Redis declares readable source for the kind "${kind}" and no sourceLanguage to render it with`,
    );
  }
  assertObjectPathShape(model, kind, path);
  const name = path[path.length - 1];
  const hold = await liveClient(session, call);
  let reply: unknown;
  try {
    reply = await within(call, "command", () => hold.client.call("FUNCTION", "LIST", "LIBRARYNAME", name, "WITHCODE"));
  } catch (error) {
    if (isStop(error)) throw error;
    if (!isServerErrorReply(error)) {
      throw new ConnectionError(
        `Failed to read the Redis function library ${JSON.stringify(name)}: ${messageOf(error)}`,
      );
    }
    return {
      path: [...path],
      kind,
      parts: [{ id: REDIS_SOURCE_PART_ID, label: "Definition", unavailable: error.message }],
    };
  }
  const code = parseFunctionLibraryCode(reply, name);
  if (code === undefined || code.trim() === "") {
    throw new QueryError(`Redis holds no function library called "${name}"`);
  }
  const bounded = applySourceBound(code, limit);
  return {
    path: [...path],
    kind,
    parts: [
      {
        id: REDIS_SOURCE_PART_ID,
        label: "Definition",
        text: bounded.text,
        language,
        form: "complete",
        origin: "stored",
        ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
        ...(spec.acceptsSourceEdits === true ? { edit: { offered: true as const } } : {}),
      },
    ],
  };
}

/**
 * Whether an `INFO cluster` reply says the deployment is clustered: a cluster node answers `cluster_enabled:1` and a
 * plain server `cluster_enabled:0`. Only the literal `1` is true and `0` false; a missing line, any other value, or a
 * reply that is not text (how a refused `INFO cluster` arrives in a pipeline) is undefined, the deployment not having
 * said, since a refusal is no evidence either way. The field is found by its name, never by its position.
 */
function parseClusterEnabled(reply: unknown): boolean | undefined {
  if (typeof reply !== "string") return undefined;
  for (const line of reply.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("cluster_enabled:")) continue;
    const value = trimmed.substring("cluster_enabled:".length).trim();
    if (value === "1") return true;
    if (value === "0") return false;
    return undefined;
  }
  return undefined;
}

/**
 * Every key's value type in one round trip: `TYPE` takes one key and Redis has no batch form, so the page pipelines one
 * per key. A key whose `TYPE` the connection could not complete has no entry, and a pipeline that answered nothing
 * (a null `exec`) leaves every key without one: nothing truthful is recorded for them, and nothing is guessed.
 */
async function readKeyTypes(client: Redis, keys: readonly string[]): Promise<Record<string, string>> {
  if (keys.length === 0) return {};
  const pipeline = client.pipeline();
  for (const key of keys) pipeline.call("TYPE", key);
  const replies = await pipeline.exec();
  if (replies === null) return {};
  const types: Record<string, string> = {};
  replies.forEach(([error, reply], index) => {
    if (error === null && typeof reply === "string") types[keys[index] as string] = reply;
  });
  return types;
}

/**
 * The refusal of a page whose key names pass what one page may carry. Redis keys may be up to 512 MB, so a page of long
 * keys can pass the SDK's `PAGE_MAX_BYTES`, which the host would refuse as the package's defect; the walk can go on
 * from the same cursor with a smaller count.
 */
const PAGE_TOO_LARGE = `The keys of this page come to more than ${PAGE_MAX_BYTES / 1048576} MiB, the most one page of the walk carries: walk with a smaller count or a narrower pattern.`;

/**
 * The bytes the SDK's key scan check counts for a page (`checkKeyScanAnswer`): each key, each described key again with
 * its type, and the skipped sentence.
 */
function pageBytes(
  keys: readonly string[],
  types: Readonly<Record<string, string>>,
  skipped: string | undefined,
): number {
  let bytes = skipped === undefined ? 0 : Buffer.byteLength(skipped, "utf8");
  for (const key of keys) bytes += Buffer.byteLength(key, "utf8");
  for (const [key, type] of Object.entries(types))
    bytes += Buffer.byteLength(key, "utf8") + Buffer.byteLength(type, "utf8");
  return bytes;
}

/** Why a page left out a key whose name is empty, completing "N keys left out of this walk: ". */
const EMPTY_KEY_NAME_SKIPPED =
  'its name is empty, and the key browser shows no key without a name; the console reads it as "".';

/**
 * One page of the key browser's walk of one numbered database: `SCAN <cursor> [MATCH <pattern>] COUNT <count>`, the
 * database's own `DBSIZE` as the page's total, whether the deployment is clustered, and each key's type.
 *
 * A CONNECTION OF ITS OWN (`withDatabase`), in the database the request names, else the session's: `SELECT` on the
 * session's client would move everyone else using the stored connection. A database the server does not have is its
 * `SELECT` refusal in the server's words, never a walk of database 0. A session of the agent read-only profile walks
 * nothing: key names count as stored values.
 *
 * THE CURSOR AND THE PATTERN ARE THE REQUEST'S, sent to the server as they came: the server reads the cursor and
 * refuses one it did not write, and matches the glob. A request with no pattern sends no `MATCH`, and Studio refuses an
 * empty one before the call, since `MATCH ""` would match no key. `COUNT` is the server's hint, so a page may hold more keys than asked (the shape's `count: "hint"`).
 *
 * `DBSIZE` and `INFO cluster` ride one pipeline, the round trip the count already pays; a count the pipeline did not
 * bring back fails the page, since a total nobody measured is no total. The `TYPE` batch is separate, sent only for a
 * page holding keys (`readKeyTypes`).
 *
 * `SCAN` may return a key twice, even within one page, and promises no order; the page answers each key once, in the
 * server's order, and a later page may name a key again. A key whose name is empty is left out and counted under
 * `skipped`, since the key browser shows no key without a name.
 *
 * A page whose bytes, as the SDK counts them (`pageBytes`), pass `PAGE_MAX_BYTES` is refused as a `QueryError`
 * (`PAGE_TOO_LARGE`): before the `TYPE` batch where its keys alone pass it, after it where their types tip it past.
 */
export async function redisKeyScanPage(
  session: RedisSession,
  request: KeyScanRequest,
  call: CallTime,
): Promise<KeyScanAnswer> {
  refuseClosed(session);
  if (session.options.readOnlyProfile) throw new QueryError(PROFILE_SURFACE_REFUSED);
  const db = request.database ?? session.options.database;
  return withDatabase(session, db, call, async (client) => {
    const [cursor, scanned] =
      request.pattern === undefined
        ? await client.scan(request.cursor, "COUNT", request.count)
        : await client.scan(request.cursor, "MATCH", request.pattern, "COUNT", request.count);
    const replies = await client.pipeline().dbsize().info("cluster").exec();
    const total = integerReply(replies?.[0]?.[1]);
    if (total === undefined) {
      throw replies?.[0]?.[0] ?? new QueryError("Redis answered no key count for this page of the walk");
    }
    const clustered = parseClusterEnabled(replies?.[1]?.[1]);
    const keys = [...new Set(scanned.filter((key) => key !== ""))];
    const emptyNames = scanned.filter((key) => key === "").length;
    const skippedReason = emptyNames === 0 ? undefined : EMPTY_KEY_NAME_SKIPPED;
    if (pageBytes(keys, {}, skippedReason) > PAGE_MAX_BYTES) throw new QueryError(PAGE_TOO_LARGE);
    const types = await readKeyTypes(client, keys);
    if (pageBytes(keys, types, skippedReason) > PAGE_MAX_BYTES) throw new QueryError(PAGE_TOO_LARGE);
    return {
      keys,
      cursor,
      types,
      total,
      ...(clustered === undefined ? {} : { clustered }),
      ...(skippedReason === undefined ? {} : { skipped: { count: emptyNames, reason: skippedReason } }),
    };
  });
}
