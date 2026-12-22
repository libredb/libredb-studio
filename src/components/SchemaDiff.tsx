"use client";

import { absentReading } from "@libredb/provider-sdk/absent-readings";
import { appFetch } from "@/lib/config/base-path";
import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useReadGeneration } from "@/hooks/use-read-generation";
import { buildConnectionPayload, catalogField } from "@/hooks/use-connection-payload";
import { readOwner } from "@/lib/connection-read-target";
import {
  GitCompare,
  Plus,
  Minus,
  PenLine,
  Camera,
  FileCode,
  ChevronRight,
  ChevronDown,
  Clock,
  Database,
  Play,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
  CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { BoundedMessage } from "@/components/BoundedMessage";
import { CopyButton } from "@/components/copy-button";
import { QuerySafetyDialog } from "@/components/QuerySafetyDialog";
import { cn } from "@/lib/utils";
import type { SchemaSnapshot, DatabaseConnection } from "@/lib/types";
import { detailedObjects, type DetailedObject } from "@/lib/db/detailed-object";
import { containerDepth, declaresCatalogSessions, relationKindIds } from "@/lib/db/object-kinds";
import type { Container, ProviderCapabilities } from "@/lib/db/types";
import type { MigrationExecutionResult, UnresolvedMigrationLock } from "@/lib/schema-diff/migration-execution-types";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { NO_ACTIVE_TRANSACTION } from "@/lib/db/errors";
import { typedConfirmationFor } from "@/lib/editor/statement-analysis";
import { storage } from "@/lib/storage";
import { newLocalId } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { useAllConnections } from "@/hooks/use-all-connections";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import { generateMigrationSQL } from "@/lib/schema-diff/migration-generator";
import { migrationSafety, migrationWarningText, type MigrationSafetySummary } from "@/lib/schema-diff/migration-safety";
import {
  MigrationApplyError,
  migrationConfirmationContext,
  migrationSessionKey,
  unresolvedLockFromError,
  unresolvedLockFromResult,
  type SchemaMigrationApplyRequest,
} from "@/lib/schema-diff/apply-migration";
import { migrationWrittenOnServer } from "@/lib/db/migration-ddl";
import { httpSqlWriter } from "@/hooks/server-request";
import { SQL_WRITER_UNAVAILABLE_SENTENCE, type ServerSqlWriter } from "@/lib/export/sql-export-chunks";
import type { SchemaDiff as SchemaDiffType, TableDiff } from "@/lib/schema-diff/types";
import { SnapshotTimeline } from "@/components/SnapshotTimeline";
import { UnavailableTypeMarker } from "@/components/connection-type-label";
import { type ClientCatalog, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";

interface SchemaDiffProps {
  schema: readonly DetailedObject[];
  connection: DatabaseConnection | null;
  capabilities?: ProviderCapabilities;
  /** The database a server-level connection reads (#1530), which `readLiveSchema` takes from the browser's store. */
  activeCatalog?: string;
  onOpenInEditor?: (sql: string) => void;
  onApplyMigration?: (request: SchemaMigrationApplyRequest) => Promise<MigrationExecutionResult>;
  onSchemaChanged?: () => void | Promise<void>;
  unresolvedMigration?: UnresolvedMigrationLock | null;
  onUnresolvedMigrationChange?: (sessionKey: string, lock: UnresolvedMigrationLock | null) => void;
}

/** A diffed object's identity in the list: two schemas' `t1` are two rows (SF-047). */
function diffKey(table: TableDiff): string {
  return table.key ?? table.tableName;
}

/** The one container of a level the session says is its own, or undefined when none or several say so. */
function sessionDefaultOf(level: readonly Container[]): readonly string[] | undefined {
  const defaults = level.filter((container) => container.isSessionDefault === true);
  return defaults.length === 1 ? defaults[0].path : undefined;
}

/**
 * A connection whose scope a schema diff refuses to read (SF-004). Not a read that failed: nothing was read, so the
 * side it stands for is not compared at all, rather than replaced by the explorer's copy as a failed read is.
 */
class ScopeRefusal extends Error {}

/**
 * The containers a schema diff reads on an engine that declares `schemaDiffScope: "agent-walk"` beside its
 * `agentWalkScope` (SF-004): the session's own,
 * found one level at a time from the top, and never every container the account holds.
 *
 * Without a scope the inventory covers every container, and on a cloud warehouse that is every database the role
 * can see, the shared sample databases included: a diff of two connections read the same whole account twice for
 * minutes and answered "No differences found" whatever their Database and Schema said. The rule is the agent
 * grounding walk's own (`scopeGroundingContainers` in `src/lib/db/container-walk.ts`), so the two never disagree about
 * what a connection is: the deepest level's session default plus every path `alsoWalk` names, or, where that level
 * marks none and the scope declares `whenNoDefault`, the children of the level above's default minus each name it
 * skips. A level with no default above the deepest is refused in a sentence, since reading every container there is
 * the defect; so is a scope that would read no container, which the inventory would take as "every one".
 */
async function sessionScopedContainers(
  conn: DatabaseConnection,
  capabilities: ProviderCapabilities,
  list: (parent?: readonly string[]) => Promise<Container[]>,
): Promise<readonly (readonly string[])[]> {
  const walk = capabilities.agentWalkScope;
  const depth = containerDepth(capabilities);
  const levels = capabilities.containerLevels ?? [];
  const alsoWalk = walk?.alsoWalk ?? absentReading("engines[].objects.agentWalkScope.alsoWalk");
  let parentDefault: readonly string[] | undefined;
  let level = await list();
  for (let at = 1; at < depth; at++) {
    parentDefault = sessionDefaultOf(level);
    if (parentDefault === undefined) {
      const label = (levels[at - 1]?.label ?? "container").toLowerCase();
      throw new ScopeRefusal(
        `${conn.name} names no ${label}, so a schema diff would read every ${label} it can see; set its ${label} and compare again`,
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- each level is listed under the default the level above named.
    level = await list(parentDefault);
  }
  const own = sessionDefaultOf(level);
  const skipped = new Set(walk?.whenNoDefault?.skip ?? []);
  const containers =
    own !== undefined
      ? [own]
      : walk?.whenNoDefault !== undefined && parentDefault !== undefined
        ? level.filter((container) => !skipped.has(container.name)).map((container) => container.path)
        : [];
  const seen = new Set(containers.map((path) => JSON.stringify(path)));
  const scoped = [...containers, ...alsoWalk.filter((path) => !seen.has(JSON.stringify(path)))];
  if (scoped.length === 0) {
    const label = (levels[depth - 1]?.label ?? "container").toLowerCase();
    throw new ScopeRefusal(
      `${conn.name} names no ${label} a schema diff can compare; set its ${label} and compare again`,
    );
  }
  return scoped;
}

/**
 * Which container a read of one connection is narrowed to (#1791): a name, or null for the whole connection.
 * Absent: the engine's own default, which is the container the server says the session is in.
 */
export interface DiffScope {
  readonly container: string | null;
}

/** The migration view's line while Studio's server writes the migration of an engine whose package writes it. */
const SERVER_MIGRATION_PENDING = "-- Studio's server is writing this migration.";

/** The picker's values: a database name can be anything, so it is prefixed and the whole connection is not a prefix of one. */
const WHOLE_CONNECTION = "whole";
const DATABASE_PREFIX = "db:";

/** What a read of one connection answered, and the scopes it could have been narrowed to (#1791). */
export interface LiveRead {
  readonly objects: DetailedObject[];
  /** What the connection's provider answered for it; absent from an embedded host's read, which asks no provider. */
  readonly capabilities?: ProviderCapabilities;
  /** Server-level active catalog read during `readLiveSchema` when `declaresCatalogSessions` holds. */
  readonly catalog?: string;
  /** Present only on an engine that declares `schemaDiffScope: "session-container"`; `selected` null is the whole connection. */
  readonly scopes?: { readonly names: readonly string[]; readonly selected: string | null };
}

interface MigrationApplyReport {
  readonly target: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly sql: string;
  readonly result: MigrationExecutionResult | null;
  readonly error: string | null;
  readonly refreshError: string | null;
  readonly uncertain: boolean;
}

/**
 * Read one connection's objects from the database.
 *
 * Two reads of the object surface, where this used to be one call to
 * `POST /api/db/schema-snapshot` (#789). That route read the flat schema, which no longer
 * exists, and the two things it hand-rolled around that read are things `getOrCreateProvider`
 * does for every object route already: it opens the SSH tunnel (#457), and it returns the
 * handle this connection already holds rather than opening a second one, which is what #498
 * needed on an engine that admits only one writer to its file.
 *
 * `provider-meta` decides which kinds are asked for, exactly as the object browser's own read
 * does, and for the same measured reason: a diff is over relations, and asking for every
 * declared kind would list routines and triggers this comparison cannot use.
 *
 * It sits outside the component because BOTH sides of a diff need it. The remote side always
 * called it; the "Current Schema" side read a prop instead, so a diff taken right after a DDL
 * change compared the database against a copy of itself from before the change and reported
 * no differences (#884).
 *
 * A connection whose engine `catalog` does not serve is refused first, before any request, as the server refuses it
 * (`servedEngine`), so a pick of it in the target list fails by name on the panel's own failure line.
 *
 * @param onDatabase Told the database a server-level connection is read in as soon as it is chosen, so a read that
 * then fails still names it.
 * @throws {UnknownProviderError} When `conn.type` is absent, not text, or names no engine the catalog serves or names
 * unavailable.
 * @throws {ProviderUnavailableError} When `conn.type` is an engine only refused provider packages name.
 */
async function readLiveSchema(
  conn: DatabaseConnection,
  catalog: ClientCatalog,
  requested?: DiffScope,
  onDatabase?: (database: string) => void,
): Promise<LiveRead> {
  servedEngine(catalog, conn.type);
  const payload = buildConnectionPayload(conn);
  const post = (path: string, body: unknown) =>
    appFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const metaRes = await post("/api/db/provider-meta", payload);
  const meta = await metaRes.json();
  if (!metaRes.ok) throw new Error(meta.error);
  const kinds = relationKindIds(meta.capabilities as ProviderCapabilities);
  if (kinds.length === 0) throw new Error(`${conn.name} declares no object kinds a schema diff can compare`);

  // A server-level connection is compared one database at a time (#1530): its active one, else the
  // first it lists, since a read of every database on the server is refused.
  let scope: { containers?: readonly (readonly string[])[] } = {};
  let scopes: LiveRead["scopes"];
  let resolvedCatalog: string | undefined;
  const capabilities = meta.capabilities as ProviderCapabilities;
  if (declaresCatalogSessions(capabilities)) {
    const listRes = await post("/api/db/objects/containers", payload);
    const listed = await listRes.json();
    if (!listRes.ok) throw new Error(listed.error);
    const names = (listed as { name: string }[]).map((container) => container.name);
    const stored = storage.getActiveCatalog(conn.id);
    const database = stored !== null && names.includes(stored) ? stored : names[0];
    if (database === undefined) throw new Error(`${conn.name} lists no database this role can open`);
    onDatabase?.(database);
    resolvedCatalog = database;
    const schemasRes = await post("/api/db/objects/containers", { ...payload, parent: [database] });
    const schemas = await schemasRes.json();
    if (!schemasRes.ok) throw new Error(schemas.error);
    // A database with no schema reads as empty: the inventory refuses an empty `containers`.
    if ((schemas as unknown[]).length === 0) return { objects: [], capabilities, catalog: database };
    scope = { containers: (schemas as { path: string[] }[]).map((schema) => schema.path) };
  } else if (
    capabilities.schemaDiffScope === "agent-walk" &&
    capabilities.agentWalkScope !== undefined &&
    containerDepth(capabilities) > 0
  ) {
    // An engine whose connection names its containers compares those, not the whole account (SF-004). One whose walk
    // default is only a container the server holds (a broker's `/`) does not declare it and reads every container.
    const containers = await sessionScopedContainers(conn, capabilities, async (parent) => {
      const res = await post("/api/db/objects/containers", parent === undefined ? payload : { ...payload, parent });
      const listed = await res.json();
      if (!res.ok) throw new Error(listed.error);
      return listed as Container[];
    });
    scope = { containers };
  } else if (capabilities.schemaDiffScope === "session-container" && containerDepth(capabilities) === 1) {
    // A one-level engine whose connection names its container (#1791): the session's own, unless the picker says
    // otherwise, and the whole connection only when asked for or when the server places the session in none.
    const listRes = await post("/api/db/objects/containers", payload);
    const listed = await listRes.json();
    if (!listRes.ok) throw new Error(listed.error);
    const level = listed as Container[];
    const wanted = requested?.container;
    const path =
      wanted === undefined
        ? sessionDefaultOf(level)
        : wanted === null
          ? undefined
          : level.find((c) => c.name === wanted)?.path;
    if (typeof wanted === "string" && path === undefined) {
      const label = (capabilities.containerLevels?.[0]?.label ?? "container").toLowerCase();
      throw new Error(`${conn.name} has no ${label} named ${wanted}`);
    }
    if (path !== undefined) scope = { containers: [path] };
    scopes = { names: level.map((c) => c.name), selected: path?.[0] ?? null };
  }

  // `includeDefaultSql`: the SQL a migration pastes after DEFAULT, captured now, while the table
  // is still the table this snapshot describes. On some engines it costs one DDL read per table with a
  // default, which a user-initiated read can afford and the agent's inventory does not ask for (#1031).
  const res = await post("/api/db/objects/inventory", {
    ...payload,
    ...scope,
    kinds,
    includeColumns: true,
    includeDefaultSql: true,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);

  return {
    objects: [...detailedObjects(data.objects ?? [], data.details ?? [])],
    capabilities,
    ...(resolvedCatalog !== undefined ? { catalog: resolvedCatalog } : {}),
    scopes,
  };
}

/**
 * Where the panel reads a connection's objects for Current Schema and a compared connection, which connections it
 * offers to compare against, and who writes a migration Studio's server writes (`migrationWrittenOnServer`).
 *
 * Standalone Studio reads through its own routes (`readLiveSchema`), lists every connection the browser and the server
 * hold (`useAllConnections`) and posts a migration to its route (`httpSqlWriter`); the embedded workspace reads through
 * its host's `onSchemaFetch`, lists the host's connections and asks the host's `writeEngineSql`, because a host serves
 * none of Studio's routes. The panel's reads key on `read` and `targetKey` and its migration on `sqlWriter`, never on
 * this object, so a source rebuilt with a new list of connections starts no read.
 */
export interface SchemaDiffSource {
  readonly connections: readonly DatabaseConnection[];
  readonly read: (conn: DatabaseConnection, catalog: ClientCatalog, requested?: DiffScope) => Promise<LiveRead>;
  /**
   * Which database `read` would reach for `conn`, as a string two renders can compare: what every read of the open
   * connection is keyed on and matched against. Standalone it is `readOwner`, over the connection's id, the payload
   * `readLiveSchema` posts and the active database it reads, so a change of any reads again (#3811); embedded it is the connection's
   * id, the only thing the host's `onSchemaFetch` is addressed by. Called during render, so it must be pure and stable.
   */
  readonly targetKey: (conn: DatabaseConnection, catalog: ClientCatalog) => string;
  /** The writer of `connection`'s migration, or undefined where the shell has none: the migration is then refused. */
  readonly sqlWriter: (connection: DatabaseConnection) => ServerSqlWriter | undefined;
}

/** The panel in standalone Studio, reading through Studio's own routes. */
export function SchemaDiff({ activeCatalog, ...props }: SchemaDiffProps) {
  const { connections } = useAllConnections();
  const engineCatalog = useEngineCatalog();
  const reach = props.connection ? readOwner(props.connection, engineCatalog) : "";
  /**
   * The database the first read of what is open now reached, unknown until that read has chosen it.
   *
   * A server-level connection opens with no active database, and its first read chooses one, as the connection manager's
   * own read does. The manager reports its choice while that read is in flight, so a key that took it as a move would
   * read the same database twice and drop a snapshot saved in between. The active database is therefore in the key only
   * once it differs from this one: a person's choice, or a first read that reached another (#3811).
   */
  const [opening, setOpening] = useState<{ readonly reach: string; readonly database?: string }>({ reach });
  if (opening.reach !== reach) setOpening({ reach });
  const chosen = opening.database === undefined || opening.database === activeCatalog ? undefined : activeCatalog;
  /** Down once the panel is gone, so a read that ends afterwards writes nothing here either. */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Both apart from `source`, which a new list of connections rebuilds: the panel's reads key on their identity.
  const read = useCallback<SchemaDiffSource["read"]>(
    (conn, catalog, requested) =>
      readLiveSchema(conn, catalog, requested, (database) => {
        if (!mounted.current) return;
        // A read of a compared connection, or of the one open before, is not the opening's.
        const reached = readOwner(conn, catalog);
        setOpening((prev) =>
          prev.reach === reached && prev.database === undefined ? { reach: reached, database } : prev,
        );
      }),
    [],
  );
  const targetKey = useCallback<SchemaDiffSource["targetKey"]>(
    (conn, catalog) => readOwner(conn, catalog, chosen),
    [chosen],
  );
  const source = useMemo<SchemaDiffSource>(
    () => ({ connections, read, targetKey, sqlWriter: httpSqlWriter }),
    [connections, read, targetKey],
  );
  return <SchemaDiffPanel {...props} activeCatalog={activeCatalog} source={source} />;
}

/** The panel over the `SchemaDiffSource` its shell supplies. */
export function SchemaDiffPanel({
  schema,
  connection,
  capabilities,
  activeCatalog,
  onOpenInEditor,
  onApplyMigration,
  onSchemaChanged,
  unresolvedMigration,
  onUnresolvedMigrationChange,
  source,
}: SchemaDiffProps & { readonly source: SchemaDiffSource }) {
  const engineCatalog = useEngineCatalog();
  const { read: readSchema, targetKey, sqlWriter } = source;
  const [snapshots, setSnapshots] = useState<SchemaSnapshot[]>(() => storage.getSchemaSnapshots());
  const [sourceId, setSourceId] = useState<string>("current");
  const [targetId, setTargetId] = useState<string>("");
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [showMigration, setShowMigration] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState("");
  const [showLabelInput, setShowLabelInput] = useState(false);
  /** True while a snapshot's own read is in flight. State, because the button reads it. */
  const [snapshotting, setSnapshotting] = useState(false);
  /**
   * The same fact as a ref, because the GUARD cannot read the state.
   *
   * Two Enter presses land in the same tick, before React has re-rendered, so both see the
   * `snapshotting` the callback closed over — `false` — and both save. A ref is written and
   * read synchronously, which is what a re-entrancy guard needs.
   */
  const snapshotInFlight = useRef(false);
  /**
   * The reason the last snapshot was not saved, and the connection it was about.
   *
   * Carried together for the reason `liveRead` is: a failure on the connection the user has
   * left is not a failure of the one they are looking at, and a banner about the other
   * database over a working panel is its own small lie. Derived rather than cleared by an
   * effect, so there is no render where the wrong one is on screen.
   *
   * THREE things clear it and no read is among them: a new attempt (`takeSnapshot` clears it
   * before it begins, so the report always describes the latest press of Save), a snapshot
   * that succeeds, and the Dismiss on the banner. A read of the connection that works used to
   * clear it as well, which is how the message the whole fix existed for lasted one tick -
   * the read that overtakes a snapshot IS such a read. What a read may say is whether Current
   * Schema is fresh; that is `liveRead.error`, a different fact on its own line, and the two
   * never write each other.
   */
  const [snapshotFailure, setSnapshotFailure] = useState<{
    connectionId: string;
    reason: string;
    /** True for a scope refusal's sentence and an overtaken save's; any other reason is bounded (#3832). */
    drawnWhole: boolean;
  } | null>(null);

  /**
   * Which read is the current one.
   *
   * Three things read this connection now - the panel opening, a snapshot, and a target
   * being chosen to compare against - and any of them can settle after another has already
   * started. A counter is what settles that, and the repository already states the rule
   * once in `useReadGeneration`: begin a read, and every write it performs asks first
   * whether it is still the one that matters.
   *
   * Comparing the connection OBJECT instead was the earlier attempt and it is not safe:
   * `use-connection-adapter.ts` builds `activeConnection` with a `useMemo` over a prop the
   * embedded host supplies, so a host that hands over a fresh array per render produces a
   * fresh object per render, and a read would then be discarded on a connection that never
   * changed - the snapshot silently not saved, with nothing on screen.
   */
  const reads = useReadGeneration();

  /**
   * The same rule for the OTHER connection's reads, on a counter of its own.
   *
   * `fetchRemoteSchema` was outside any counter, so two of them in a row raced: whichever
   * landed LAST wrote its snapshot and made itself the target, which is the connection the
   * user asked for FIRST, and whichever landed first cleared "Fetching..." while the other
   * was still out. It gets its own counter rather than sharing `reads`, because the two
   * sequence different things: a remote read is a read of a DIFFERENT database, and
   * putting them on one counter would have the panel's own read of the connection on screen
   * discarded because someone fetched a schema from somewhere else - Current Schema then
   * silently falling back to the explorer's copy, which is the defect this panel exists to
   * have stopped doing.
   */
  const remoteReads = useReadGeneration();

  /**
   * Nothing this panel started may write after the panel is gone.
   *
   * `BottomPanel` mounts one view at a time, so LEAVING the Diff tab unmounts this. The
   * label input and Cancel are locked while a snapshot's read is in flight, to stop the save
   * being closed out from under it - and changing tabs walked straight past that lock: the
   * read settled afterwards and the snapshot was written for a panel that was gone, with no
   * banner, no refreshed list and nothing on screen that it had happened. Superseding both
   * counters on the way out makes every write those reads still intend to perform ask a
   * question whose answer is already no.
   *
   * Both counters are stable for the life of the hook, so this cleanup runs on unmount and
   * at no other time - it does not supersede reads on an ordinary re-render.
   *
   * The counters are not the whole answer, and `mounted` is the rest of it. A counter says
   * whether a read is still the one that MATTERS; it cannot say whether anyone is left to
   * be told, and those are different questions the moment a write runs WHATEVER the counter
   * answers. Three do: a superseded snapshot reports "press Save again", and both `finally`
   * blocks hand their button back deliberately unconditionally, because a read that loses
   * the race still has to stop the panel reading "Reading..." for good. Every one of them is
   * right while the panel is on screen and is a write to a dead component after it is gone.
   * So the same cleanup that supersedes the reads also puts this down, and the three writes
   * that do not ask the counter ask this instead - one bit, set in one place, rather than a
   * second mechanism beside the first.
   *
   * Re-armed in the effect BODY, not just initialised: React's StrictMode mounts, runs this
   * cleanup and mounts again, and a flag only ever set to false there would leave the panel
   * unable to report anything for the rest of its life in development.
   */
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reads.supersede();
      remoteReads.supersede();
    };
  }, [reads, remoteReads]);

  /**
   * The objects the database holds, and WHICH DATABASE they were read from.
   *
   * Carried together rather than cleared on a switch, because the panel outlives one:
   * holding the previous database's objects made "Current Schema" mean the OTHER connection
   * until the new read landed, and for good if that read failed.
   *
   * The target is the source's `targetKey` answer and not the connection object, because the object
   * is the wrong keepsake twice over: held, it is a captured copy of something the host
   * rebuilds, and compared, its identity moves when nothing about the database did.
   *
   * `error` is the other half. The panel falls back to the explorer's copy, and that copy is
   * precisely what #884 is about, so the reason is state that reaches the screen rather than
   * a log line that reaches nobody standing in front of the panel.
   */
  const [liveRead, setLiveRead] = useState<{
    target: string;
    objects: readonly DetailedObject[] | null;
    capabilities?: ProviderCapabilities;
    catalog?: string;
    /** The containers the picker offers and the one this read used (#1791). Kept across a failed read, or the picker would vanish. */
    scopes?: LiveRead["scopes"];
    error: string | null;
    /** The error is a `ScopeRefusal`: nothing was read, and Current Schema is not compared at all. */
    refused?: boolean;
  } | null>(null);

  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [applyingMigration, setApplyingMigration] = useState(false);
  const applyInFlight = useRef(false);
  const [applyReport, setApplyReport] = useState<MigrationApplyReport | null>(null);
  const [internalUnresolvedBySession, setInternalUnresolvedBySession] = useState<
    Record<string, UnresolvedMigrationLock>
  >({});
  const [recoveringSession, setRecoveringSession] = useState(false);
  const recoveryInFlight = useRef(false);

  /**
   * What every read of this panel's own connection is keyed on, and what every read of it is
   * matched against. The empty string is "no connection", which no real key can be.
   *
   * It is one value for both because they are one question asked twice - "would a read reach
   * the same database?" - and answering it two different ways is what the two findings this
   * closes were. The effect asked it by OBJECT IDENTITY, so a host handing over a rebuilt
   * object read again and destroyed the snapshot in flight. The guard asked it by ID, so a
   * connection edited to point at another host matched the previous database's read and
   * showed it as Current Schema.
   *
   * The id is still exactly right for a different question, and both remaining uses ask that
   * one: WHICH CONNECTION, as the user's list names it, not which database it reaches.
   * `snapshotFailure` carries the id so a report is not shown over a connection the user has
   * moved to, and a stored snapshot is stamped with it so the list can say where it came
   * from. An in-place edit is the same entry in that list and keeps its report; choosing
   * another connection is a different entry and does not. What the id cannot answer is
   * whether the objects in hand came from where this connection now points.
   */
  const readTarget = connection ? targetKey(connection, engineCatalog) : "";

  /**
   * The connection object itself, for the effects below that are keyed on `readTarget`.
   *
   * They need the object to read with and must not re-run when only its identity changes, and
   * those two cannot both be served by the dependency list. A ref serves the first. It is
   * written in an effect rather than during render - a render-phase write is impure, and this
   * is declared ABOVE every reader so React has already run it by the time any fires on
   * the same commit - and it is read rather than captured, so a read always goes out with the
   * host's CURRENT object and never a stale copy of it.
   */
  /**
   * The container the user picked for this connection's reads (#1791), and which connection the pick was made on.
   *
   * Carried with its target for the reason `liveRead` is: a pick made on the connection the user has left must not
   * narrow the one they are looking at. `null` is "Whole connection"; undefined is no pick, which is the engine's default.
   * State is what the picker SHOWS; `pickRef` is what the reads USE. `beginRead` reads the ref, so a pick does not
   * change its identity and re-run the effects that depend on it: that was two reads for one pick (the open effect and
   * the target effect), the first superseded but already on the wire. `pickScope` makes the one read itself.
   */
  const [scopePick, setScopePick] = useState<{ target: string; container: string | null } | null>(null);
  const pickRef = useRef<{ target: string; container: string | null } | null>(null);
  const pickedContainer = scopePick?.target === readTarget ? scopePick.container : undefined;

  const latestConnection = useRef(connection);
  useEffect(() => {
    latestConnection.current = connection;
  }, [connection]);

  const readForThisConnection = liveRead?.target === readTarget ? liveRead : null;
  const liveSchema = readForThisConnection?.objects ?? null;
  const liveCapabilities = readForThisConnection?.capabilities ?? capabilities;
  const serverCatalogActive =
    connection !== null &&
    liveCapabilities !== undefined &&
    declaresCatalogSessions(liveCapabilities) &&
    !connection.database &&
    !connection.connectionString;
  const requestCatalog = serverCatalogActive ? activeCatalog || readForThisConnection?.catalog : undefined;
  const serverCatalogForLock = requestCatalog;
  const sessionKey = connection ? migrationSessionKey(connection, engineCatalog, serverCatalogForLock) : null;
  const latestUnresolvedLock = useRef<UnresolvedMigrationLock | null>(null);
  const setSessionUnresolvedLock = useCallback(
    (key: string, next: UnresolvedMigrationLock | null) => {
      if (sessionKey === null || key === sessionKey) {
        latestUnresolvedLock.current = next;
      }
      if (onUnresolvedMigrationChange) {
        onUnresolvedMigrationChange(key, next);
        return;
      }
      if (!mounted.current) return;
      setInternalUnresolvedBySession((prev) => {
        if (next === null) {
          if (!(key in prev)) return prev;
          const copy = { ...prev };
          delete copy[key];
          return copy;
        }
        return { ...prev, [key]: next };
      });
    },
    [onUnresolvedMigrationChange, sessionKey],
  );
  const unresolvedLock =
    unresolvedMigration !== undefined
      ? unresolvedMigration
      : sessionKey !== null
        ? (internalUnresolvedBySession[sessionKey] ?? null)
        : null;
  useEffect(() => {
    latestUnresolvedLock.current = unresolvedLock;
  }, [unresolvedLock]);
  const liveSchemaError = readForThisConnection?.error ?? null;
  const scopes = readForThisConnection?.scopes;
  /**
   * What the picker shows: the pick the user made, else what the last read used.
   *
   * The pick and not the read, because after a pick that failed the read still answers the previous database. The
   * Select reports a choice only when its value changes, so showing the previous one made choosing it again a no-op
   * and left the user with no way back but another database.
   */
  const shownScope = pickedContainer === undefined ? (scopes?.selected ?? null) : pickedContainer;
  /**
   * The sentence a refused read gave (SF-004), or null. Current Schema then has no content to compare: the explorer's
   * copy stood in for it, and on a cloud warehouse connection with no Database that copy is empty, so a diff listed every
   * object of the other side as added and offered a migration that recreated them there.
   */
  const liveRefusal = readForThisConnection?.refused === true ? liveSchemaError : null;
  const snapshotError =
    snapshotFailure !== null && snapshotFailure.connectionId === connection?.id ? snapshotFailure : null;

  /**
   * Begin a read of this connection, and hand back both the promise and the question every
   * write it performs has to ask first.
   *
   * The write is left to the caller rather than done here, and deliberately: a `setState`
   * reached through a helper called straight from an effect is what the React lint rules
   * forbid, and the shape they accept - settle first, then write - is also the honest one,
   * because the two callers want different things from a failure. The panel opening falls
   * back to the explorer's copy and says so; a snapshot does the same and saves nothing at all.
   */
  const beginRead = useCallback(
    (conn: DatabaseConnection) => {
      // A pick made on another connection narrows nothing here.
      const pick = pickRef.current?.target === targetKey(conn, engineCatalog) ? pickRef.current : null;
      return {
        read: readSchema(conn, engineCatalog, pick === null ? undefined : { container: pick.container }),
        isCurrent: reads.begin(),
      };
    },
    [reads, engineCatalog, readSchema, targetKey],
  );

  // Keyed on `readTarget`, not on the connection object. A host that rebuilds the object
  // without moving it re-rendered this panel into a read it had no reason to make, and that
  // read went through the same counter as everything else - so it superseded a snapshot the
  // user had pressed Save on, which saved nothing and blamed them for a race they did not
  // cause. Keyed on the ID instead it would never re-read a connection edited in place, and
  // the previous database's objects would stand as Current Schema for good rather than for a
  // moment. The key is what asks neither of those wrong questions; the embedded source's key is
  // the id because its host's `onSchemaFetch` is addressed by nothing else.
  useEffect(() => {
    const conn = latestConnection.current;
    if (!conn) return;
    const { read, isCurrent } = beginRead(conn);
    read
      .then(({ objects, scopes, capabilities: nextCapabilities, catalog: nextCatalog }) => {
        if (!isCurrent()) return;
        setLiveRead({
          target: readTarget,
          objects,
          scopes,
          capabilities: nextCapabilities,
          catalog: nextCatalog,
          error: null,
        });
        // The snapshot report is NOT touched here, and that is the whole of this fix. This
        // write says one thing - Current Schema is fresh - and a snapshot that was not
        // written stays not written however many reads land afterwards. Clearing it here put
        // the silence straight back, because the read that OVERTAKES a snapshot is exactly a
        // read of this connection that succeeds: in the ordinary order the overtaken one
        // answers first and raises the banner, this one answers a tick later and wiped it.
        // The stale banner this used to guard against is answered by the two things that
        // really do spend the report - pressing Save again, which clears it at the start of
        // the attempt, and the Dismiss on the banner itself - and by the connection it
        // carries, which keeps it off a database the user is not looking at.
      })
      .catch((err) => {
        const reason = err instanceof Error ? err.message : String(err);
        if (isCurrent())
          setLiveRead((prev) => ({
            target: readTarget,
            objects: null,
            scopes: prev?.target === readTarget ? prev.scopes : undefined,
            error: reason,
            refused: err instanceof ScopeRefusal,
          }));
        logger.warn("Failed to read the current schema for a diff; falling back to the explorer's copy", {
          route: "SchemaDiff",
          error: reason,
        });
      });
  }, [readTarget, beginRead]);

  /**
   * A comparison reads the database again.
   *
   * Without this the panel answers the question it was opened with rather than the one being
   * asked: take a snapshot, change the database, pick that snapshot as the target, and both
   * sides are the moment of the snapshot - "No differences found" again, which is the whole
   * defect wearing different clothes. The read happens when a target is CHOSEN, because that
   * is the moment a person asks to be told the difference.
   */
  useEffect(() => {
    // Only when one side of the comparison IS the database. Two snapshots against each
    // other are two files; reading the connection for them is a round trip that changes
    // nothing either side shows.
    const conn = latestConnection.current;
    if (!conn || !targetId) return;
    if (sourceId !== "current" && targetId !== "current") return;
    const { read, isCurrent } = beginRead(conn);
    read
      .then(({ objects, scopes, capabilities: nextCapabilities, catalog: nextCatalog }) => {
        if (!isCurrent()) return;
        setLiveRead({
          target: readTarget,
          objects,
          scopes,
          capabilities: nextCapabilities,
          catalog: nextCatalog,
          error: null,
        });
        // Same rule as the read when the panel opens, and this is the call site that did the
        // damage: choosing a target is the commonest way a snapshot in flight gets overtaken,
        // so this read and the snapshot it superseded are two halves of one gesture. It
        // reports on Current Schema and on nothing else.
      })
      .catch((err) => {
        const reason = err instanceof Error ? err.message : String(err);
        // Falling back to the last copy rather than emptying the side, which would report
        // every object as removed; the banner says why it may be out of date.
        if (isCurrent())
          setLiveRead((prev) => ({
            target: readTarget,
            objects: null,
            scopes: prev?.target === readTarget ? prev.scopes : undefined,
            error: reason,
            refused: err instanceof ScopeRefusal,
          }));
      });
    // On `readTarget` for the reason the effect above is, and it matters here too: a chosen
    // target is the commonest way a snapshot gets overtaken, so a rebuilt object re-running
    // THIS one destroys a snapshot just as surely.
  }, [targetId, sourceId, readTarget, beginRead]);

  /**
   * The picker's change: remember the pick, then read once under it (#1791).
   *
   * Not through an effect keyed on the pick, which read twice when a target was chosen. Not through
   * `refreshCurrentSchema` either: its in-flight guard would drop a pick made while a refresh is out, and the picker
   * would then show a database nothing was read from. The counter settles the race instead - this read supersedes
   * whatever is out, and the one it supersedes writes nothing.
   */
  const pickScope = useCallback(
    (container: string | null) => {
      const conn = latestConnection.current;
      if (!conn) return;
      const pick = { target: readTarget, container };
      pickRef.current = pick;
      setScopePick(pick);
      const { read, isCurrent } = beginRead(conn);
      read
        .then(({ objects, scopes, capabilities: nextCapabilities, catalog: nextCatalog }) => {
          if (isCurrent())
            setLiveRead({
              target: readTarget,
              objects,
              scopes,
              capabilities: nextCapabilities,
              catalog: nextCatalog,
              error: null,
            });
        })
        .catch((err) => {
          const reason = err instanceof Error ? err.message : String(err);
          if (isCurrent())
            setLiveRead((prev) => ({
              target: readTarget,
              objects: null,
              scopes: prev?.target === readTarget ? prev.scopes : undefined,
              error: reason,
              refused: err instanceof ScopeRefusal,
            }));
          logger.warn("Failed to read the current schema for a diff after a scope was picked", {
            route: "SchemaDiff",
            error: reason,
          });
        });
    },
    [readTarget, beginRead],
  );

  /** True while the Refresh button's own read is in flight. State, because the button reads it. */
  const [refreshing, setRefreshing] = useState(false);
  /**
   * The same fact as a ref, because the GUARD cannot read the state - exactly as
   * `snapshotInFlight` cannot read `snapshotting`.
   *
   * Two clicks land in the same tick, before React has re-rendered, so both see the
   * `refreshing` the callback closed over - `false` - and the `disabled` that would have
   * stopped the second is not on the button yet. The counter keeps the older read from
   * WRITING, so the data stays right; what breaks is the screen, and it is the thing
   * `fetchRemoteSchema` was fixed for: the first read to settle runs the `finally` and hands
   * the button back to "Refresh" while the read the user is waiting for is still out.
   */
  const refreshInFlight = useRef(false);

  /**
   * Read the database again on demand.
   *
   * The effect above reads when a target is CHOSEN, and "chosen" is a value CHANGING: the
   * Select reports a selection only when it lands on something else, so picking the target
   * that is already picked re-renders nothing and re-reads nothing. Every other way of
   * asking is worse - there is no target at all to re-pick before one is chosen, and when
   * the target is a snapshot the only way to make the value change is to select something
   * else and come back, which reads the database twice to answer one question. So the panel
   * shipped with exactly one way to see a change: leave the Diff tab and return, because
   * `BottomPanel` mounts one view at a time and returning is a remount. That is the step
   * this whole piece of work exists to remove, and it was still the only one.
   *
   * A button, therefore, rather than a cleverer rule about the Select. It works from any
   * state the panel can be in, it says what it does, and it is the one affordance a person
   * does not have to be told about. It goes through the same counter as every other read of
   * this connection, so a refresh and a snapshot in flight cannot both decide what Current
   * Schema means - the newer one wins and the older says so, exactly as choosing a target
   * already does.
   *
   * Pressed TWICE in one tick it reads once: `disabled` is a re-render behind the second
   * click, so the ref is what actually makes a second read impossible rather than unlikely.
   */
  const reconcileUnresolvedSession = useCallback(
    async (
      conn: DatabaseConnection,
      targetSnapshot: string,
      keySnapshot: string,
      catalogSnapshot: string | undefined,
      mode: "verify" | "rollback",
    ) => {
      if (recoveryInFlight.current || applyInFlight.current || latestUnresolvedLock.current?.inFlight) return;
      const startLock = latestUnresolvedLock.current;
      if (!startLock) return;

      recoveryInFlight.current = true;
      refreshInFlight.current = true;
      if (mounted.current) {
        setRecoveringSession(true);
        setRefreshing(true);
      }

      const failLock = (patch: Partial<UnresolvedMigrationLock>) => {
        const current = latestUnresolvedLock.current ?? startLock;
        setSessionUnresolvedLock(keySnapshot, { ...current, ...patch });
      };

      try {
        if (mode === "rollback") {
          try {
            const rbRes = await appFetch("/api/db/transaction", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...buildConnectionPayload(conn),
                ...catalogField(catalogSnapshot),
                action: "rollback",
              }),
            });
            const rbBody = (await rbRes.json().catch(() => ({}))) as {
              error?: string;
              code?: string;
              inTransaction?: boolean | null;
            };
            const endedAlready =
              rbBody.inTransaction === false ||
              rbBody.code === ApiErrorCode.TRANSACTION_LOST ||
              (rbBody.code === ApiErrorCode.QUERY_ERROR && rbBody.error === NO_ACTIVE_TRANSACTION);
            if (!rbRes.ok && !endedAlready) {
              failLock({ recoveryError: rbBody.error || `Rollback failed (${rbRes.status}).` });
              return;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            failLock({ recoveryError: `Rollback request failed: ${msg}` });
            return;
          }
        }

        let nextCapabilities: ProviderCapabilities | undefined;
        const { read, isCurrent } = beginRead(conn);
        try {
          const { objects, scopes: nextScopes, capabilities: readCaps, catalog: nextCatalog } = await read;
          nextCapabilities = readCaps;
          if (isCurrent() && mounted.current) {
            setLiveRead({
              target: targetSnapshot,
              objects,
              scopes: nextScopes,
              capabilities: readCaps,
              catalog: nextCatalog,
              error: null,
            });
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          if (isCurrent() && mounted.current) {
            setLiveRead((prev) => ({
              target: targetSnapshot,
              objects: prev?.target === targetSnapshot ? prev.objects : null,
              scopes: prev?.target === targetSnapshot ? prev.scopes : undefined,
              capabilities: prev?.target === targetSnapshot ? prev.capabilities : undefined,
              error: reason,
              refused: err instanceof ScopeRefusal,
            }));
          }
          logger.warn("Failed to re-read the current schema for a diff", { route: "SchemaDiff", error: reason });
          failLock({ recoveryError: `Live schema refresh failed: ${reason}` });
          return;
        }

        if (onSchemaChanged) {
          try {
            await onSchemaChanged();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logger.warn("Schema change callback failed during lock verification", { route: "SchemaDiff", error: msg });
            failLock({ recoveryError: `Schema state refresh failed: ${msg}` });
            return;
          }
        }

        if (nextCapabilities?.supportsTransactions !== false) {
          try {
            const statusRes = await appFetch("/api/db/transaction", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...buildConnectionPayload(conn),
                ...catalogField(catalogSnapshot),
                action: "status",
              }),
            });
            const statusBody = (await statusRes.json().catch(() => ({}))) as {
              inTransaction?: boolean | null;
              error?: string;
            };
            if (!statusRes.ok) {
              failLock({
                supportsTransactions: nextCapabilities?.supportsTransactions,
                recoveryError: statusBody.error || `Could not verify session transaction state (${statusRes.status}).`,
              });
              return;
            }
            if (statusBody.inTransaction === true) {
              failLock({
                status: "rollback_failed",
                transactionState: "in-transaction",
                supportsTransactions: true,
                recoveryError:
                  "Database session still has an active transaction. Run Roll Back & Verify before executing another migration.",
              });
              return;
            }
            if (statusBody.inTransaction !== false) {
              failLock({
                transactionState: "unknown",
                supportsTransactions: nextCapabilities?.supportsTransactions,
                recoveryError: "Database transaction state could not be confirmed closed (session may still be busy).",
              });
              return;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            failLock({
              supportsTransactions: nextCapabilities?.supportsTransactions,
              recoveryError: `Transaction status probe failed: ${msg}`,
            });
            return;
          }
        }

        if (applyInFlight.current || latestUnresolvedLock.current?.inFlight) {
          failLock({ recoveryError: "Previous migration execution is still running." });
          return;
        }
        setSessionUnresolvedLock(keySnapshot, null);
      } finally {
        recoveryInFlight.current = false;
        refreshInFlight.current = false;
        if (mounted.current) {
          setRecoveringSession(false);
          setRefreshing(false);
        }
      }
    },
    [beginRead, onSchemaChanged, setSessionUnresolvedLock],
  );

  const refreshCurrentSchema = useCallback(() => {
    if (!connection || refreshInFlight.current) return;
    if (latestUnresolvedLock.current && sessionKey !== null) {
      void reconcileUnresolvedSession(connection, readTarget, sessionKey, serverCatalogForLock, "verify");
      return;
    }
    refreshInFlight.current = true;
    const { read, isCurrent } = beginRead(connection);
    setRefreshing(true);
    read
      .then(({ objects, scopes, capabilities: nextCapabilities, catalog: nextCatalog }) => {
        if (isCurrent()) {
          setLiveRead({
            target: readTarget,
            objects,
            scopes,
            capabilities: nextCapabilities,
            catalog: nextCatalog,
            error: null,
          });
        }
      })
      .catch((err) => {
        const reason = err instanceof Error ? err.message : String(err);
        // Same fallback as the other two reads: the last copy rather than an empty side,
        // which would report every object as removed, and a banner saying why.
        if (isCurrent())
          setLiveRead((prev) => ({
            target: readTarget,
            objects: null,
            scopes: prev?.target === readTarget ? prev.scopes : undefined,
            error: reason,
            refused: err instanceof ScopeRefusal,
          }));
        logger.warn("Failed to re-read the current schema for a diff", {
          route: "SchemaDiff",
          error: reason,
        });
      })
      .finally(() => {
        // Unconditional: a refresh that is superseded still has to give the button back,
        // and the button is disabled while it is true. Asking `isCurrent()` here instead
        // would leave it disabled for good, because a snapshot or a target being chosen
        // supersedes this read on the SAME counter - and the guard above means the read
        // running this `finally` is the only refresh there is.
        //
        // Unconditional on the COUNTER, that is. There is no button to give back once the
        // panel has left the screen, so the state write asks `mounted` - the one question
        // the counter cannot answer. The ref beside it stays unguarded on purpose: it dies
        // with the component, and a remount builds a fresh one.
        refreshInFlight.current = false;
        if (mounted.current) setRefreshing(false);
      });
  }, [connection, readTarget, beginRead, sessionKey, serverCatalogForLock, reconcileUnresolvedSession]);

  /**
   * What "Current Schema" means on both sides of the diff, or null until this panel's read of the open connection has
   * answered or failed (#3752). Nothing stands in for it meanwhile: the explorer's copy may still be the previous connection's, or
   * empty while the explorer's own read is out, and a diff against either offered a migration for objects this
   * connection may not have. A read that failed falls back to the explorer's copy, and the banner says so.
   */
  const currentSchema = connection !== null && readForThisConnection === null ? null : (liveSchema ?? schema);

  /**
   * Freeze the schema the database holds AT THIS MOMENT, not the one the panel read when
   * it opened.
   *
   * #884 moved "Current Schema" off the explorer's copy and onto a read of the connection,
   * but that read sits in an effect keyed on `[connection]` alone, so it happens once and
   * not again for as long as the panel stays open. The sequence the Diff tab exists for —
   * snapshot, change the database, compare — still answered "No differences found": the
   * snapshot froze that first copy, and so did the other side of the comparison. Measured
   * against one shipped engine with the panel left open. Leaving the tab and coming back was
   * the only thing that helped, and it helped because `BottomPanel` mounts one view at a
   * time, so returning is a remount and the effect runs again — not a step anyone would
   * guess, and not one the panel tells you about.
   *
   * Reading here fixes both halves at once, because the same read becomes the new
   * `liveRead`: the snapshot records the database, and the "Current Schema" it will be
   * compared against is refreshed to the same instant.
   *
   * A read that fails saves NOTHING. A snapshot is kept to be compared against later, so a
   * silently stale one is the defect again with a longer fuse; the banner says why and the
   * label stays typed so the button can be pressed again.
   */
  const takeSnapshot = useCallback(async () => {
    if (!connection || snapshotInFlight.current) return;
    snapshotInFlight.current = true;
    setSnapshotting(true);
    setSnapshotFailure(null);
    try {
      // The same read that becomes "Current Schema", so the snapshot and the side it will
      // be compared against are the same instant.
      const { read, isCurrent } = beginRead(connection);
      const {
        objects,
        scopes,
        capabilities: nextCapabilities,
        catalog: nextCatalog,
      } = await read.catch((err) => {
        // This read superseded whatever read of Current Schema was still out, so its failure has to say what Current
        // Schema is now, as every other read's does, or the panel would report a read that no longer exists (#3752).
        // Said here and not in the outer `catch`, which a refused store reaches too, after a read that answered.
        if (isCurrent())
          setLiveRead((prev) => ({
            target: readTarget,
            objects: null,
            scopes: prev?.target === readTarget ? prev.scopes : undefined,
            error: err instanceof Error ? err.message : String(err),
            refused: err instanceof ScopeRefusal,
          }));
        throw err;
      });
      if (!isCurrent()) {
        // Something asked for a newer read while this one was in flight - choosing a target
        // does, and so does this connection being pointed at another database while the read
        // is out. What no longer reaches here is the embedded host handing over a fresh
        // connection OBJECT for the same database: that re-rendered the panel into a read it
        // had no reason to make, and this branch then blamed the user for a race nothing in
        // the world had caused. The two things left are both somebody asking for something
        // newer. Returning quietly here saved nothing and said nothing, so the button came
        // back to "Save" and the user believed it had. The banner stays until the user acts:
        // a later read landing is not a snapshot, and clearing it on one put the silence
        // straight back. Pressing Save again is the retry, Dismiss is the way out.
        //
        // Unless the panel is what superseded it. Leaving the Diff tab supersedes both
        // counters on the way out, so an unmount arrives here looking exactly like a target
        // being chosen - and "Press Save again" is addressed to somebody standing in front
        // of a panel that no longer exists. There is no banner to raise and no Save to press;
        // the write is a write to a dead component, so it is not made.
        if (mounted.current) {
          setSnapshotFailure({
            connectionId: connection.id,
            reason: "the schema was read again before this finished. Press Save again",
            drawnWhole: true,
          });
        }
        return;
      }
      setLiveRead({
        target: readTarget,
        objects,
        scopes,
        capabilities: nextCapabilities,
        catalog: nextCatalog,
        error: null,
      });
      const snapshot: SchemaSnapshot = {
        // Random, not the clock. `Date.now()` is the id two snapshots taken in the same
        // millisecond SHARE, and every use of a snapshot id keys on it being one snapshot:
        // React lists the two Selects by it and complains about duplicate keys, Delete on
        // either one removes BOTH because `deleteSchemaSnapshot` filters by id, and the
        // store keeps only the last 50 - so when the twin that is still selected falls off
        // that end, `?.schema || []` hands the diff an empty side and the panel reports the
        // WHOLE database as removed. Same millisecond is not exotic here: Save twice, or a
        // remote fetch beside a snapshot, and the clock has not moved. `newLocalId` is the
        // generator this repository already uses for the things a browser names for itself,
        // and it works on the plain-HTTP channels where `crypto.randomUUID` is undefined.
        id: newLocalId(),
        connectionId: connection.id,
        connectionName: connection.name,
        databaseType: connection.type,
        schema: JSON.parse(JSON.stringify(objects)),
        createdAt: new Date(),
        label: snapshotLabel.trim() || undefined,
        scope: scopes?.selected ?? undefined,
      };
      // Inside the try as well: snapshots live in localStorage and a snapshot is a whole
      // schema, so a quota refusal is an ordinary outcome rather than an exotic one.
      // Inside the try, so a write that throws reaches the same banner the read failure
      // does rather than escaping as an unhandled rejection.
      //
      // It does NOT catch a full disk. `storage.saveSchemaSnapshot` returns nothing and
      // `local-storage.ts` swallows the quota error, so a refused write is reported here as
      // a snapshot taken. That is the store's to fix - every caller of it has the same
      // problem and none of them can see the failure - and it predates this change.
      storage.saveSchemaSnapshot(snapshot);
      setSnapshots(storage.getSchemaSnapshots());
      setSnapshotLabel("");
      setShowLabelInput(false);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // A read can fail AFTER the panel has gone - the tab is changed, the request then
      // times out - and the banner it would raise has no screen to be raised on. The log
      // below is made either way: a log is a record of what the database said, which is the
      // rule `fetchRemoteSchema` already states, and it is the only trace left of a read
      // that failed for a panel nobody was watching.
      if (mounted.current)
        setSnapshotFailure({ connectionId: connection.id, reason, drawnWhole: err instanceof ScopeRefusal });
      logger.warn("Nothing was saved for this snapshot", { route: "SchemaDiff", error: reason });
    } finally {
      // In `finally`, not at the end of each branch: a throw between them would otherwise
      // leave the button reading "Reading..." for the life of the panel, with nothing on
      // screen saying why, and `snapshotInFlight` stuck true so no later press does anything.
      //
      // Which is a reason to run it whatever the COUNTER says, not whatever is left of the
      // panel: the button it hands back is gone once the panel is, so the state write asks
      // `mounted` first. The ref is left alone for the reason the refresh one is.
      snapshotInFlight.current = false;
      if (mounted.current) setSnapshotting(false);
    }
  }, [connection, readTarget, snapshotLabel, beginRead]);

  // Delete snapshot
  const deleteSnapshot = useCallback(
    (id: string) => {
      storage.deleteSchemaSnapshot(id);
      setSnapshots(storage.getSchemaSnapshots());
      if (sourceId === id) setSourceId("current");
      if (targetId === id) setTargetId("");
    },
    [sourceId, targetId],
  );

  /**
   * The snapshot a side names that the store cannot produce, if there is one.
   *
   * `?.schema || []` used to stand in the memo below, and that empty array is a second
   * defect wearing the id's clothes: "this snapshot is gone" and "this schema was empty"
   * are different statements, and the fallback quietly turned the first into the second.
   * The panel then answered with every table and every column listed as REMOVED - a
   * catastrophe that never happened, on the one screen a user consults to find out whether
   * one did. An id that cannot collide stops two snapshots sharing a row; it does not stop
   * a lookup from failing, so it cannot be the whole of this.
   *
   * A side goes missing for reasons that have nothing to do with a colliding id, which is
   * why this is not the id fix repeated: the store keeps the last 50 snapshots, so a
   * selected one falls off that end once 50 more are taken; localStorage is shared between
   * tabs, so another tab can delete the one this panel is pointing at; and clearing site
   * data empties the store under a panel that is still open. `deleteSnapshot` puts both
   * Selects back when it is the one doing the deleting, and that was the only route ever
   * covered - it cannot see any of the three above.
   *
   * "current" is never looked up: it is not a stored record, and the live side has its own
   * fallback to the explorer's copy and its own banner when a read fails.
   */
  const missingSnapshotId = useMemo(() => {
    if (!targetId) return null;
    const absent = (id: string) => id !== "current" && !snapshots.some((s) => s.id === id);
    if (absent(sourceId)) return sourceId;
    if (absent(targetId)) return targetId;
    return null;
  }, [sourceId, targetId, snapshots]);

  // Compute diff
  const diff = useMemo<SchemaDiffType | null>(() => {
    if (!targetId) return null;
    if (sourceId === targetId) return null;
    // A side that does not exist ends the comparison. The diff engine is not asked a
    // question whose only possible answer is a fiction; the panel says what is actually
    // wrong instead, rendered from `missingSnapshotId`.
    if (missingSnapshotId) return null;
    // A refused side is not compared at all (SF-004); the panel shows the refusal instead.
    if (liveRefusal !== null && (sourceId === "current" || targetId === "current")) return null;

    const side = (id: string) => (id === "current" ? currentSchema : snapshots.find((s) => s.id === id)?.schema);
    const sourceSchema = side(sourceId);
    const targetSchema = side(targetId);
    // The same fact as the guard above, said again in the one place that would otherwise
    // need a `[]` to satisfy the types. Not a second mechanism: a resolution that fails
    // ends the comparison here too, rather than standing an empty array in for a schema.
    if (!sourceSchema || !targetSchema) return null;

    return diffSchemas(sourceSchema, targetSchema);
  }, [sourceId, targetId, currentSchema, snapshots, missingSnapshotId, liveRefusal]);

  // An empty type counted as no connection before; the no-connection dialect is NO_CONNECTION_MIGRATION_DDL's. Every
  // engine is read from its served entry, and only
  // once a diff has changes to write: a type no served engine names is refused by `servedEngine` there, as before.
  const hasChanges = diff?.hasChanges === true;
  const migrationEngine = useMemo(() => {
    const type = connection?.type || undefined;
    return !hasChanges || type === undefined ? undefined : servedEngine(engineCatalog, type);
  }, [hasChanges, connection, engineCatalog]);
  // An engine whose provider package names its own migration function has its migration written by Studio's server
  // (`migrationWrittenOnServer`): the panel hands the diff to its source's writer (`httpSqlWriter` standalone, the host's
  // `writeEngineSql` embedded) and shows the text it answered for that diff, or its refusal as one comment line, and
  // writes nothing of it in the browser. A shell with no writer refuses it with `SQL_WRITER_UNAVAILABLE_SENTENCE`.
  // Keyed on `readTarget` and not on the connection object, for the reason the reads are: a host that rebuilds the
  // object on each render would otherwise be asked for the same migration once per render.
  const serverWritesMigration = migrationWrittenOnServer(migrationEngine);
  const [serverMigration, setServerMigration] = useState<{ diff: SchemaDiffType; text: string } | null>(null);
  useEffect(() => {
    const conn = latestConnection.current;
    if (!serverWritesMigration || !conn || !diff || !diff.hasChanges) return;
    let current = true;
    const writer = sqlWriter(conn);
    (writer === undefined
      ? Promise.reject(new Error(SQL_WRITER_UNAVAILABLE_SENTENCE))
      : writer.write({ form: "migration", diff })
    ).then(
      (answer) => {
        if (current) setServerMigration({ diff, text: answer.text });
      },
      (error: unknown) => {
        const sentence = error instanceof Error ? error.message : String(error);
        if (current) setServerMigration({ diff, text: `-- ${sentence.replace(/[\r\n\u2028\u2029]+/g, " ")}` });
      },
    );
    return () => {
      current = false;
    };
  }, [serverWritesMigration, readTarget, diff, sqlWriter]);

  // Generate migration SQL
  const migrationSQL = useMemo(() => {
    if (!diff || !diff.hasChanges) return "";
    if (serverWritesMigration) {
      return serverMigration !== null && serverMigration.diff === diff
        ? serverMigration.text
        : SERVER_MIGRATION_PENDING;
    }
    return generateMigrationSQL(diff, migrationEngine);
  }, [diff, migrationEngine, serverWritesMigration, serverMigration]);

  // The safety summary above the migration text (#3593). It is read only while the migration view is
  // shown, from the final text and the diff, through the same statement analysis the editor uses.
  // Pending and refused migrations are comments-only text, so `migrationSafety` answers "none" for them.
  const migrationSafetyResult = useMemo(() => {
    if (!showMigration || !migrationSQL || !diff || !diff.hasChanges) return null;
    return migrationSafety(diff, migrationSQL, migrationEngine, connection?.name, connection?.environment);
  }, [showMigration, migrationSQL, diff, migrationEngine, connection]);

  // "none" is a text with no statement in it: a pending or refused migration, or one the engine declined whole.
  const hasMigrationToOpen = migrationSafetyResult !== null && migrationSafetyResult.status !== "none";
  // The migration changes the source side, and an editor tab runs on the active connection (#3592).
  const sourceIsCurrent = sourceId === "current";
  const migrationDatabase = serverCatalogActive
    ? requestCatalog
    : connection?.database || scopes?.selected || activeCatalog || undefined;
  const migrationSchema = connection?.schema || undefined;
  const connectionReadOnly =
    connection?.readOnly === true || (connection as { access?: string } | null)?.access === "read";
  const writeReachNone = migrationEngine?.grants.writeReach === "none";
  const rawConnectionName = typeof connection?.name === "string" ? connection.name : "";
  const migrationTypedConfirmation = useMemo(
    () =>
      connection
        ? typedConfirmationFor(rawConnectionName.trim() === "" ? "" : rawConnectionName, connection.environment)
        : null,
    [connection, rawConnectionName],
  );
  const activeApplyReport = applyReport !== null && applyReport.target === readTarget ? applyReport : null;
  const unresolvedMigrationLock = unresolvedLock !== null;

  const migrationApplyDisabledReason = !sourceIsCurrent
    ? "Switch the source to Current Schema to apply this migration"
    : connectionReadOnly
      ? "Cannot apply migration on a read-only connection"
      : writeReachNone
        ? "Migrations cannot be applied directly for this engine"
        : migrationTypedConfirmation === undefined
          ? "Set a connection name before applying a migration on a production connection"
          : applyingMigration || unresolvedLock?.inFlight
            ? "Migration execution is in progress"
            : unresolvedMigrationLock
              ? unresolvedLock.transactionState === "in-transaction" || unresolvedLock.status === "rollback_failed"
                ? "Previous migration left an active or unrolled-back transaction; roll back and verify before running another migration"
                : "Previous migration outcome could not be verified; verify session state and refresh schema first"
              : null;
  const migrationApplyDisabled = migrationApplyDisabledReason !== null;

  const migrationConfirmDetails = useMemo(() => {
    if (!applyConfirmOpen || !connection || !migrationSQL || !hasMigrationToOpen) return null;
    const summary = migrationSafetyResult.status === "summary" ? migrationSafetyResult.summary : null;
    return migrationConfirmationContext({
      connection,
      engine: migrationEngine,
      capabilities: liveCapabilities,
      sql: migrationSQL,
      summary,
      summaryUnavailable: migrationSafetyResult.status === "unavailable",
      database: migrationDatabase,
      schema: migrationSchema,
    });
  }, [
    applyConfirmOpen,
    connection,
    migrationSQL,
    hasMigrationToOpen,
    migrationSafetyResult,
    migrationEngine,
    liveCapabilities,
    migrationDatabase,
    migrationSchema,
  ]);

  const refreshSchemaAfterMigration = useCallback(async (): Promise<string | null> => {
    const errors: string[] = [];
    if (onSchemaChanged) {
      try {
        await onSchemaChanged();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn("Schema change callback failed after migration", { route: "SchemaDiff", error: message });
        errors.push(message);
      }
    }
    const conn = latestConnection.current;
    if (conn) {
      const { read, isCurrent } = beginRead(conn);
      try {
        const { objects, scopes: nextScopes, capabilities: nextCapabilities, catalog: nextCatalog } = await read;
        if (isCurrent() && mounted.current) {
          setLiveRead({
            target: readTarget,
            objects,
            scopes: nextScopes,
            capabilities: nextCapabilities,
            catalog: nextCatalog,
            error: null,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isCurrent() && mounted.current) {
          setLiveRead((prev) => ({
            target: readTarget,
            objects: prev?.target === readTarget ? prev.objects : null,
            scopes: prev?.target === readTarget ? prev.scopes : undefined,
            capabilities: prev?.target === readTarget ? prev.capabilities : undefined,
            error: message,
            refused: err instanceof ScopeRefusal,
          }));
        }
        logger.warn("Live schema re-read failed after migration", { route: "SchemaDiff", error: message });
        errors.push(message);
      }
    }
    return errors.length > 0 ? errors.join("; ") : null;
  }, [onSchemaChanged, beginRead, readTarget]);

  const handleConfirmApplyMigration = useCallback(
    async (typedConfirmation?: string) => {
      if (
        !onApplyMigration ||
        !connection ||
        !migrationSQL ||
        !hasMigrationToOpen ||
        migrationApplyDisabled ||
        applyInFlight.current ||
        sessionKey === null
      )
        return;
      const targetSnapshot = readTarget;
      const keySnapshot = sessionKey;
      const capsSnapshot = liveCapabilities;
      const sourceSnapshot = sourceId;
      const targetIdSnapshot = targetId;
      const sqlSnapshot = migrationSQL;
      applyInFlight.current = true;
      setApplyingMigration(true);
      setApplyConfirmOpen(false);
      setApplyReport(null);
      // Studio claims the session inside onApplyMigration. Pre-claiming it here would
      // make the callback reject its own request as a concurrent migration.
      if (!onUnresolvedMigrationChange) {
        setSessionUnresolvedLock(keySnapshot, {
          sessionKey: keySnapshot,
          inFlight: true,
          status: "running",
          transactionState: "unknown",
          supportsTransactions: capsSnapshot?.supportsTransactions,
          message: "Migration execution is in progress on this session.",
          recoveryError: null,
        });
      }

      try {
        const result = await onApplyMigration({
          sql: sqlSnapshot,
          ...(typedConfirmation !== undefined ? { typedConfirmation } : {}),
          ...(requestCatalog !== undefined ? { catalog: requestCatalog } : {}),
        });
        const nextLock = unresolvedLockFromResult(keySnapshot, result, capsSnapshot?.supportsTransactions);
        setSessionUnresolvedLock(keySnapshot, nextLock);
        const uncertain = nextLock !== null;
        const refreshError = result.schemaRefreshRecommended ? await refreshSchemaAfterMigration() : null;
        if (nextLock !== null && refreshError !== null) {
          setSessionUnresolvedLock(keySnapshot, {
            ...nextLock,
            recoveryError: `Schema refresh failed: ${refreshError}`,
          });
        }
        if (mounted.current) {
          setApplyReport({
            target: targetSnapshot,
            sourceId: sourceSnapshot,
            targetId: targetIdSnapshot,
            sql: sqlSnapshot,
            result,
            error: null,
            refreshError,
            uncertain,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const nextLock = unresolvedLockFromError(keySnapshot, err, capsSnapshot?.supportsTransactions);
        setSessionUnresolvedLock(keySnapshot, nextLock);
        const uncertain = nextLock !== null;
        const refreshError = uncertain ? await refreshSchemaAfterMigration() : null;
        if (nextLock !== null && refreshError !== null) {
          setSessionUnresolvedLock(keySnapshot, {
            ...nextLock,
            recoveryError: `Schema refresh failed: ${refreshError}`,
          });
        }
        if (mounted.current) {
          setApplyReport({
            target: targetSnapshot,
            sourceId: sourceSnapshot,
            targetId: targetIdSnapshot,
            sql: sqlSnapshot,
            result: null,
            error: message,
            refreshError,
            uncertain,
          });
        }
      } finally {
        applyInFlight.current = false;
        if (mounted.current) setApplyingMigration(false);
      }
    },
    [
      onApplyMigration,
      connection,
      migrationSQL,
      hasMigrationToOpen,
      migrationApplyDisabled,
      sessionKey,
      liveCapabilities,
      readTarget,
      sourceId,
      targetId,
      requestCatalog,
      refreshSchemaAfterMigration,
      onUnresolvedMigrationChange,
      setSessionUnresolvedLock,
    ],
  );

  // The connections a comparison can target, as the source lists them.
  const allConnections = source.connections;
  const [fetchingRemote, setFetchingRemote] = useState(false);
  /**
   * Why the last remote fetch brought nothing back, and which database was asked.
   *
   * The failure reached the log and nowhere else: the spinner went down, the target stayed
   * where it was, and the panel went on showing the comparison the user had just asked to
   * replace - so the screen says "this is that database" when it is not, which is the
   * silent-stale-side defect this panel exists to have stopped, entered by another door.
   *
   * Its own state rather than `snapshotFailure`, though the banner below is deliberately
   * the same shape and the same Dismiss: that report is about the connection ON SCREEN and
   * is keyed to it, this one is about ANOTHER database, and pressing Save must not spend a
   * report about a fetch it has nothing to do with.
   *
   * Spent where the snapshot report is spent and nowhere else - at the start of the next
   * attempt, which is also what a fetch that WORKS clears it with, and the Dismiss on the
   * banner. No read clears it: a later read landing is not the fetch that failed, and
   * clearing on one is how the snapshot message used to last a single tick.
   */
  const [remoteFailure, setRemoteFailure] = useState<{
    connectionName: string;
    reason: string;
    /** A `ScopeRefusal`: the target is cleared, so no comparison stands on screen, and the sentence says why. */
    refused: boolean;
  } | null>(null);

  // Fetch schema from a remote connection
  const fetchRemoteSchema = useCallback(
    async (connId: string) => {
      const conn = allConnections.find((c) => c.id === connId);
      if (!conn) return;

      // Sequenced like every other read in this panel, and it was the one that was not.
      // Pick one connection, change your mind, pick another: two reads are out, and the
      // one that answers LAST wrote its snapshot and made itself the target - so the
      // target ended up being the database asked for first, chosen by network timing. The
      // one that answered first cleared "Fetching..." while the other was still running,
      // so the panel also said it had finished when it had not.
      const isCurrent = remoteReads.begin();
      setFetchingRemote(true);
      // Cleared at the START of the attempt, exactly as `takeSnapshot` clears its own
      // report: the message always describes the latest thing the user asked for, so a
      // fetch that works leaves nothing of the one that failed behind it.
      setRemoteFailure(null);
      try {
        const { objects, scopes } = await readSchema(conn, engineCatalog);
        // A superseded fetch writes NOTHING: not the snapshot, which would litter the list
        // with a database the user turned away from, and above all not the target.
        if (!isCurrent()) return;

        // Auto-save as snapshot
        const snapshot: SchemaSnapshot = {
          // Random for the reason the snapshot above is: `remote-${Date.now()}` collides
          // with a second fetch in the same millisecond exactly as the clock id did.
          id: `remote-${newLocalId()}`,
          connectionId: conn.id,
          connectionName: conn.name,
          databaseType: conn.type,
          schema: objects,
          createdAt: new Date(),
          label: `Live: ${conn.name}`,
          scope: scopes?.selected ?? undefined,
        };
        storage.saveSchemaSnapshot(snapshot);
        setSnapshots(storage.getSchemaSnapshots());
        setTargetId(snapshot.id);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        // Logged whether or not it is still the current read: a log is a record of what the
        // database said, not a claim on the screen.
        logger.warn("Failed to fetch the remote schema for a diff", {
          route: "SchemaDiff",
          error: reason,
        });
        // On screen only for the read the user is actually waiting on, and through the same
        // counter that decides who may write the target - the one question a failure has to
        // ask before it speaks. A connection turned away from, failing afterwards, is not
        // the question being answered; and the unmount supersedes this counter too, so
        // there is no banner raised on a panel that has left the screen.
        if (isCurrent()) {
          const refused = err instanceof ScopeRefusal;
          setRemoteFailure({ connectionName: conn.name, reason, refused });
          // A refused connection is not compared at all (SF-004), so no earlier comparison stays on screen either.
          if (refused) setTargetId("");
        }
      } finally {
        // Only the current read may say the fetching is over. A stale one clearing this is
        // the spinner disappearing while a fetch the user is waiting for is still out.
        if (isCurrent()) setFetchingRemote(false);
      }
    },
    [allConnections, remoteReads, engineCatalog, readSchema],
  );

  /**
   * The user choosing a target that is already stored - which SUPERSEDES the remote side.
   *
   * The counter above sequences remote reads against each other and was never the whole
   * race, because a remote read is not the only thing that sets the target and the other
   * thing is instant: this writes it in the same tick as the click. So pick a connection,
   * change your mind, pick a snapshot from the list, and the read you turned away from
   * landed afterwards and made ITSELF the target - the panel showing a comparison nobody
   * asked for, and the choice the user actually made gone from under them.
   *
   * `supersede()` rather than a third mechanism, and rather than a flag the fetch consults:
   * it is the counter that is already there, saying the one thing that has to be true - a
   * read that was running when the user chose something else is no longer the read that
   * matters, so every write it still intends to perform asks a question whose answer is now
   * no. That covers the snapshot as well as the target, because `fetchRemoteSchema` asks
   * once, before either.
   *
   * The busy indicator is put down HERE and nowhere else, and it has to be: superseding is
   * what stops the abandoned read running `setFetchingRemote(false)` in its `finally`, so
   * leaving it would hang "Fetching..." on screen for the life of the panel with nothing
   * outstanding behind it. It is also the honest reading - nothing the user is waiting for
   * is out any more. A LATER fetch raises it again on its own `begin()`, and only that
   * newest read may clear it, which is the rule the counter held before this and still does.
   *
   * Both ways of choosing a stored target go through here - the Target select and the
   * timeline's Compare, which is on screen precisely while a remote fetch has not landed -
   * so the defect is closed at the choice rather than at one of its two buttons.
   */
  const chooseTarget = useCallback(
    (id: string) => {
      remoteReads.supersede();
      setFetchingRemote(false);
      setTargetId(id);
    },
    [remoteReads],
  );

  const getActionBadge = (action: TableDiff["action"]) => {
    switch (action) {
      case "added":
        return (
          <Badge className="bg-hue-green-tint/20 text-hue-green border-hue-green-tint/30 text-xs">
            <Plus strokeWidth={1.5} className="w-2.5 h-2.5 mr-0.5" />
            {"Added"}
          </Badge>
        );
      case "removed":
        return (
          <Badge className="bg-hue-red-tint/20 text-hue-red border-hue-red-tint/30 text-xs">
            <Minus className="w-2.5 h-2.5 mr-0.5" />
            {"Removed"}
          </Badge>
        );
      case "modified":
        return (
          <Badge className="bg-hue-yellow-tint/20 text-hue-yellow border-hue-yellow-tint/30 text-xs">
            <PenLine strokeWidth={1.5} className="w-2.5 h-2.5 mr-0.5" />
            {"Modified"}
          </Badge>
        );
    }
  };

  const formatSnapshotLabel = (s: SchemaSnapshot) => {
    const date = new Date(s.createdAt).toLocaleString();
    return `${s.label || s.connectionName}${s.scope === undefined ? "" : ` [${s.scope}]`} (${date})`;
  };

  return (
    <div className="h-full flex flex-col bg-sunken">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-hairline bg-surface flex-wrap">
        <GitCompare strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-rose" />
        <span className="text-xs font-medium text-fg-tertiary">Schema Diff</span>

        <div className="h-4 w-px bg-fill-strong" />

        {/* Source selector */}
        <div className="flex items-center gap-1">
          <span className="text-xs text-fg-subtle">Source</span>
          <Select value={sourceId} onValueChange={setSourceId}>
            <SelectTrigger className="h-7 w-[180px] text-xs bg-fill dark:bg-fill border-hairline-strong">
              <SelectValue placeholder="Select source" />
            </SelectTrigger>
            <SelectContent className="bg-overlay border-hairline-strong">
              <SelectItem value="current" className="text-xs">
                <div className="flex items-center gap-1">
                  <Database strokeWidth={1.5} className="w-3 h-3" /> Current Schema
                </div>
              </SelectItem>
              {snapshots.map((s) => (
                <SelectItem key={s.id} value={s.id} className="text-xs">
                  <div className="flex items-center gap-1">
                    <Clock strokeWidth={1.5} className="w-3 h-3" /> {formatSnapshotLabel(s)}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <span className="text-fg-subtle text-xs">vs</span>

        {/* Target selector */}
        <div className="flex items-center gap-1">
          <span className="text-xs text-fg-subtle">Target</span>
          <Select
            value={targetId}
            onValueChange={(v) => {
              if (v.startsWith("conn:")) {
                fetchRemoteSchema(v.replace("conn:", ""));
              } else {
                chooseTarget(v);
              }
            }}
          >
            <SelectTrigger className="h-7 w-[180px] text-xs bg-fill dark:bg-fill border-hairline-strong">
              <SelectValue placeholder="Select target" />
            </SelectTrigger>
            <SelectContent className="bg-overlay border-hairline-strong">
              <SelectItem value="current" className="text-xs">
                <div className="flex items-center gap-1">
                  <Database strokeWidth={1.5} className="w-3 h-3" /> Current Schema
                </div>
              </SelectItem>
              {snapshots.map((s) => (
                <SelectItem key={s.id} value={s.id} className="text-xs">
                  <div className="flex items-center gap-1">
                    <Clock strokeWidth={1.5} className="w-3 h-3" /> {formatSnapshotLabel(s)}
                  </div>
                </SelectItem>
              ))}
              {allConnections.filter((c) => c.id !== connection?.id).length > 0 && (
                <>
                  <div className="px-2 py-1 text-[0.625rem] text-fg-subtle border-t border-hairline mt-1">
                    {"Fetch from connection"}
                  </div>
                  {allConnections
                    .filter((c) => c.id !== connection?.id)
                    .map((c) => (
                      <SelectItem key={`conn:${c.id}`} value={`conn:${c.id}`} className="text-xs">
                        <div className="flex items-center gap-1">
                          <Database strokeWidth={1.5} className="w-3 h-3 text-hue-blue" /> {c.name}
                          <UnavailableTypeMarker type={c.type} />
                          {c.environment === "production" && (
                            <TriangleAlert strokeWidth={1.5} className="w-3 h-3 text-danger" />
                          )}
                        </div>
                      </SelectItem>
                    ))}
                </>
              )}
            </SelectContent>
          </Select>
          {fetchingRemote && <span className="text-xs text-fg-muted animate-pulse">Fetching...</span>}
        </div>

        {/* Which database the current connection is read from (#1791). Shown only where the engine offers a choice. */}
        {scopes !== undefined && (
          <div className="flex items-center gap-1">
            <span className="text-xs text-fg-subtle">Scope</span>
            <Select
              value={shownScope === null ? WHOLE_CONNECTION : `${DATABASE_PREFIX}${shownScope}`}
              onValueChange={(v) => pickScope(v === WHOLE_CONNECTION ? null : v.slice(DATABASE_PREFIX.length))}
            >
              <SelectTrigger
                aria-label="Scope"
                className="h-7 w-[150px] text-xs bg-fill dark:bg-fill border-hairline-strong"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-overlay border-hairline-strong">
                <SelectItem value={WHOLE_CONNECTION} className="text-xs">
                  {"Whole connection"}
                </SelectItem>
                {scopes.names.map((name) => (
                  <SelectItem key={name} value={`${DATABASE_PREFIX}${name}`} className="text-xs">
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="flex-1" />

        {/* Read the database again on demand. The only way to see a change used to be
            leaving the tab and coming back, because that remounts the panel - a step nobody
            would guess and the one this work exists to remove.

            Locked while a SNAPSHOT is reading too, for the reason the label input, Save and
            Cancel are: this goes through the same counter, so a refresh pressed before the
            snapshot's read lands supersedes it, and the user who typed a label and pressed
            Save gets nothing saved and "Press Save again" for their trouble. The lock is one
            way round on purpose - Save is not locked while a refresh is out - because only
            one of the two produces something the user asked to keep, and a refresh that
            loses the race costs a round trip and says so on the button. */}
        <Button
          variant="ghost"
          size="sm"
          className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-1"
          onClick={refreshCurrentSchema}
          disabled={!connection || refreshing || snapshotting}
        >
          <RefreshCw strokeWidth={1.5} className={cn("w-3 h-3", refreshing && "animate-spin")} />{" "}
          {refreshing ? "Refreshing..." : "Refresh"}
        </Button>

        {/* Snapshot controls */}
        {showLabelInput ? (
          <div className="flex items-center gap-1">
            <input
              type="text"
              placeholder="Label (optional)..."
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && takeSnapshot()}
              disabled={snapshotting}
              className="h-7 px-2 text-xs bg-fill border border-hairline-strong rounded text-fg-secondary focus:outline-none focus:border-brand-tint w-32 disabled:opacity-60"
              autoFocus
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-brand"
              onClick={takeSnapshot}
              disabled={snapshotting}
            >
              {snapshotting ? "Reading..." : "Save"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-fg-muted"
              // Closed while a read is in flight: the panel would go away and the snapshot
              // would still be written, which is a save nobody is watching for.
              disabled={snapshotting}
              onClick={() => setShowLabelInput(false)}
            >
              {"Cancel"}
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-1"
            onClick={() => setShowLabelInput(true)}
            disabled={!connection}
          >
            <Camera className="w-3 h-3" /> Snapshot
          </Button>
        )}

        {diff?.hasChanges && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-1"
            onClick={() => setShowMigration(!showMigration)}
          >
            <FileCode className="w-3 h-3" /> {showMigration ? "Diff View" : "SQL Migration"}
          </Button>
        )}
      </div>

      {liveSchemaError && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-hairline bg-warning-tint/10 text-warning">
          <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 text-xs break-words">
            {liveRefusal ?? (
              <>
                {"Current Schema is the explorer's last copy, which may be out of date: "}
                <BoundedMessage message={liveSchemaError} />
              </>
            )}
          </span>
        </div>
      )}

      {/* Its own line, because the panel's read can be failing at the same time and the two
          are different facts: one says what Current Schema means, the other says a snapshot
          you asked for was not written. Showing only the first left the second silent. */}
      {snapshotError !== null && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-hairline bg-warning-tint/10 text-warning">
          <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 text-xs break-words">
            {"No snapshot was saved: "}
            {snapshotError.drawnWhole ? snapshotError.reason : <BoundedMessage message={snapshotError.reason} />}
          </span>
          {/* The way out, and it is a button rather than a rule about which reads clear the
              report - a rule is what wiped the message in the first place. Nothing else here
              is an exit a user could rely on: pressing Save again is a retry that can fail
              again, leaving the connection only hides the report until they come back, and
              "it goes away when you reopen the panel" is something they would have to guess.
              This clears the report and nothing else; the panel's own warning above is
              derived from the last read and has its own way out, the next read that works. */}
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 ml-auto text-xs text-warning hover:text-fg-bright"
            onClick={() => setSnapshotFailure(null)}
          >
            {"Dismiss"}
          </Button>
        </div>
      )}

      {/* A third line, beside the two above, because it is a third fact: not what Current
          Schema means, and not a snapshot that went unwritten, but a database the user asked
          to compare AGAINST that never arrived - so the comparison on screen is still the
          old one. It said nothing at all before this, which is the worst of the three: the
          spinner stopped and the panel looked finished. Same shape and same Dismiss as the
          snapshot report rather than a second style of error surface, because it is the same
          kind of statement - something you asked for was not done, spent only by you. */}
      {remoteFailure !== null && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-hairline bg-warning-tint/10 text-warning">
          <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 text-xs break-words">
            {remoteFailure.refused ? (
              `Nothing was fetched from ${remoteFailure.connectionName}: ${remoteFailure.reason}`
            ) : (
              <>
                {`Nothing was fetched from ${remoteFailure.connectionName}, so the comparison on screen is not that database: `}
                <BoundedMessage message={remoteFailure.reason} />
              </>
            )}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 ml-auto text-xs text-warning hover:text-fg-bright"
            onClick={() => setRemoteFailure(null)}
          >
            {"Dismiss"}
          </Button>
        </div>
      )}

      {unresolvedLock && connection && (
        <UnresolvedMigrationBanner
          lock={unresolvedLock}
          recovering={recoveringSession}
          supportsTransactions={liveCapabilities?.supportsTransactions}
          onVerify={() =>
            void reconcileUnresolvedSession(
              connection,
              readTarget,
              unresolvedLock.sessionKey,
              serverCatalogForLock,
              "verify",
            )
          }
          onRollback={() =>
            void reconcileUnresolvedSession(
              connection,
              readTarget,
              unresolvedLock.sessionKey,
              serverCatalogForLock,
              "rollback",
            )
          }
        />
      )}

      {activeApplyReport && (
        <MigrationExecutionBanner report={activeApplyReport} onDismiss={() => setApplyReport(null)} />
      )}

      {/* Content */}
      <div className="flex-1 overflow-hidden flex">
        {!targetId ? (
          <div className="flex-1 flex flex-col items-center justify-center text-fg-subtle gap-3">
            <GitCompare strokeWidth={1.5} className="w-10 h-10 opacity-30" />
            <p className="text-xs">Select source and target to compare schemas</p>
            <p className="text-xs text-fg-faint">Take a snapshot first, then compare with the current schema</p>

            {/* Snapshot Timeline */}
            {snapshots.length > 0 && (
              <div className="mt-4 w-full max-w-2xl px-4">
                <SnapshotTimeline
                  snapshots={snapshots}
                  onCompare={(sourceId, targetId) => {
                    setSourceId(sourceId);
                    chooseTarget(targetId);
                  }}
                  onDelete={deleteSnapshot}
                />
              </div>
            )}
          </div>
        ) : missingSnapshotId ? (
          /* The snapshot a side names is not in the store any more. What stood here was a
             full diff computed against an empty array - the whole database reported as
             removed - which is the loudest thing this panel can say and was not true. It
             says what is actually the matter instead, and offers the only move there is:
             pick something else. */
          <div className="flex-1 flex flex-col items-center justify-center text-fg-subtle gap-2 px-6 text-center">
            <TriangleAlert strokeWidth={1.5} className="w-5 h-5 text-warning" />
            <span className="text-xs">{"This snapshot is no longer stored, so there is nothing to compare"}</span>
            <span className="text-xs text-fg-faint">
              {"Only the last 50 snapshots are kept, and another tab may have deleted it. Choose a different one."}
            </span>
          </div>
        ) : liveRefusal !== null && (sourceId === "current" || targetId === "current") ? (
          /* Current Schema was refused, not read (SF-004): the sentence above says why, and no diff or migration is
             computed against a side that holds nothing. */
          <div className="flex-1 flex flex-col items-center justify-center text-fg-subtle gap-2 px-6 text-center">
            <TriangleAlert strokeWidth={1.5} className="w-5 h-5 text-warning" />
            <span className="text-xs" data-testid="schema-diff-refusal">
              {"Current Schema was not read, so there is nothing to compare"}
            </span>
          </div>
        ) : currentSchema === null && (sourceId === "current" || targetId === "current") ? (
          /* This panel's read of the open connection has not answered yet (#3752): no diff and no migration is offered
             until it does. */
          <div className="flex-1 flex items-center justify-center text-fg-subtle gap-2">
            <RefreshCw strokeWidth={1.5} className="w-3.5 h-3.5 animate-spin" />
            <span className="text-xs" data-testid="schema-diff-reading-current">
              {"Reading Current Schema..."}
            </span>
          </div>
        ) : showMigration && migrationSQL ? (
          <div className="flex-1 overflow-auto p-4">
            {migrationSafetyResult?.status === "summary" && (
              <MigrationSafetySummaryView summary={migrationSafetyResult.summary} />
            )}
            {migrationSafetyResult?.status === "unavailable" && (
              <div
                data-testid="schema-diff-safety-unavailable"
                className="mb-3 flex items-center gap-2 rounded-lg border border-hairline bg-raised p-3 text-xs text-fg-muted"
              >
                <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0 text-warning" />
                <span>{"Migration safety analysis is unavailable for this engine."}</span>
              </div>
            )}
            <div className="relative">
              <pre className="text-xs font-mono text-fg-secondary bg-raised border border-hairline-strong rounded-lg p-4 overflow-auto max-h-[50vh] whitespace-pre-wrap">
                {migrationSQL}
              </pre>
              {/*
                `CopyButton` rather than a local `copied` flag (B43): the flag flipped in the
                same statement that started the write, which reads "Copied!" over an empty
                clipboard wherever `navigator.clipboard` is absent — plain HTTP off loopback,
                which several distribution channels are.
                Pinned `absolute top-3 right-3` over a `div.relative` with `max-h-[50vh]` on the
                scrollable `pre` (#1080) so the buttons do not scroll away with long migrations.
              */}
              <div className="absolute top-3 right-3 flex items-center gap-2">
                {onApplyMigration && hasMigrationToOpen && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={migrationApplyDisabled}
                    title={migrationApplyDisabledReason ?? "Apply migration to the active connection"}
                    onClick={() => {
                      if (!migrationApplyDisabled) setApplyConfirmOpen(true);
                    }}
                    data-testid="schema-diff-migration-apply"
                    className="h-auto gap-1.5 px-2.5 py-1 rounded-lg bg-brand-solid hover:bg-brand-solid-hover dark:hover:bg-brand-solid-hover text-white text-xs disabled:pointer-events-auto"
                  >
                    <Play strokeWidth={1.5} className="w-3.5 h-3.5" />
                    {applyingMigration ? "Applying..." : "Apply Migration"}
                  </Button>
                )}
                {onOpenInEditor && hasMigrationToOpen && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={!sourceIsCurrent}
                    title={
                      sourceIsCurrent
                        ? "Open migration in a new editor tab"
                        : "Switch the source to Current Schema to open this migration in the active connection's editor"
                    }
                    onClick={() => onOpenInEditor(migrationSQL)}
                    data-testid="schema-diff-migration-open-editor"
                    // Pointer events stay on while disabled, or the title that says why would never show.
                    className="h-auto gap-1.5 px-2.5 py-1 rounded-lg bg-fill-strong hover:bg-edge dark:hover:bg-edge text-xs disabled:pointer-events-auto"
                  >
                    <FileCode strokeWidth={1.5} className="w-3.5 h-3.5" />
                    Open in Editor
                  </Button>
                )}
                <CopyButton
                  text={migrationSQL}
                  testId="schema-diff-migration-copy"
                  className="gap-1.5 px-2.5 py-1 rounded-lg bg-fill-strong hover:bg-edge text-xs"
                />
              </div>
            </div>
          </div>
        ) : diff && diff.hasChanges ? (
          <>
            {/* Table List */}
            <div className="w-64 border-r border-hairline overflow-auto">
              <div className="p-2 border-b border-hairline">
                <div className="text-xs text-fg-muted px-2 mb-1">
                  {diff.summary.added} added, {diff.summary.removed} removed, {diff.summary.modified} modified
                </div>
              </div>
              {diff.tables.map((table) => (
                <button
                  key={diffKey(table)}
                  onClick={() => setSelectedTable(diffKey(table))}
                  className={cn(
                    "w-full text-left px-3 py-2 text-xs flex items-center gap-2 hover:bg-fill transition-colors",
                    selectedTable === diffKey(table) && "bg-fill-strong",
                  )}
                >
                  {selectedTable === diffKey(table) ? (
                    <ChevronDown strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                  ) : (
                    <ChevronRight strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                  )}
                  <span className="text-fg-secondary">{table.label ?? table.tableName}</span>
                  <span className="ml-auto">{getActionBadge(table.action)}</span>
                </button>
              ))}
            </div>

            {/* Table Detail */}
            <div className="flex-1 overflow-auto p-4">
              {selectedTable ? (
                <TableDiffDetail diff={diff.tables.find((t) => diffKey(t) === selectedTable)!} />
              ) : (
                <div className="h-full flex items-center justify-center text-fg-subtle text-xs">
                  {"Select a table to view diff details"}
                </div>
              )}
            </div>
          </>
        ) : diff && !diff.hasChanges ? (
          <div className="flex-1 flex items-center justify-center text-fg-subtle gap-2">
            <span className="text-xs">No differences found between source and target</span>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-fg-subtle gap-2">
            <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5" />
            <span className="text-xs">Cannot compare same schema with itself</span>
          </div>
        )}
      </div>

      {connection && onApplyMigration && (
        <QuerySafetyDialog
          isOpen={applyConfirmOpen && migrationConfirmDetails !== null}
          query={migrationSQL}
          schemaContext=""
          databaseType={connection.type}
          connectionName={connection.name}
          typedConfirmation={migrationTypedConfirmation ?? undefined}
          migrationConfirmation={migrationConfirmDetails ?? undefined}
          onClose={() => setApplyConfirmOpen(false)}
          onProceed={(typed) => void handleConfirmApplyMigration(typed)}
        />
      )}
    </div>
  );
}

function tableNames(tables: readonly string[]): string {
  return tables.length === 0 ? "none" : tables.join(", ");
}

function UnresolvedMigrationBanner({
  lock,
  recovering,
  supportsTransactions,
  onVerify,
  onRollback,
}: {
  lock: UnresolvedMigrationLock;
  recovering: boolean;
  supportsTransactions: boolean | undefined;
  onVerify: () => void;
  onRollback: () => void;
}) {
  const showRollback =
    !lock.inFlight &&
    (lock.status === "rollback_failed" ||
      lock.transactionState === "in-transaction" ||
      (supportsTransactions !== false &&
        lock.supportsTransactions !== false &&
        lock.transactionState !== "not-in-transaction"));

  return (
    <div
      data-testid="schema-diff-unresolved-lock"
      className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-hairline bg-hue-red-tint/10 text-danger text-xs"
    >
      <ShieldAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
      <div className="flex-1 min-w-0 space-y-0.5">
        <div className="font-medium">
          {lock.inFlight
            ? "Migration execution is currently in progress on this session."
            : lock.transactionState === "in-transaction" || lock.status === "rollback_failed"
              ? "Migration locked: the previous transaction rollback failed or remains open. Roll back and verify before applying another migration."
              : "Migration locked: previous execution outcome is unresolved. Verify session state and reconcile schema before applying another migration."}
        </div>
        {lock.recoveryError && <div className="text-fg-secondary">{lock.recoveryError}</div>}
      </div>
      {!lock.inFlight && (
        <div className="flex items-center gap-1.5 shrink-0">
          {showRollback && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs bg-fill-strong hover:bg-edge dark:hover:bg-edge text-fg-bright"
              disabled={recovering}
              onClick={onRollback}
              data-testid="schema-diff-migration-rollback-recover"
            >
              {recovering ? "Verifying..." : "Roll Back & Verify"}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs bg-fill-strong hover:bg-edge dark:hover:bg-edge text-fg-bright"
            disabled={recovering}
            onClick={onVerify}
            data-testid="schema-diff-migration-verify-unlock"
          >
            {recovering ? "Verifying..." : "Verify Session & Refresh"}
          </Button>
        </div>
      )}
    </div>
  );
}

function MigrationExecutionBanner({ report, onDismiss }: { report: MigrationApplyReport; onDismiss: () => void }) {
  const { result, error, refreshError } = report;
  const succeeded = result?.status === "applied";
  const failedStatus = result !== null && !succeeded;

  return (
    <div className="border-b border-hairline">
      <div
        data-testid="schema-diff-migration-result"
        className={cn(
          "flex flex-col gap-1 px-3 py-2 text-xs",
          succeeded
            ? "bg-hue-emerald-tint/10 text-hue-emerald"
            : report.uncertain
              ? "bg-hue-red-tint/10 text-danger"
              : "bg-warning-tint/10 text-warning",
        )}
      >
        <div className="flex items-start gap-2">
          {succeeded ? (
            <CheckCircle2 strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          ) : (
            <ShieldAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          )}
          <div className="flex-1 space-y-0.5">
            <div className="font-medium">{result ? result.message : error}</div>
            {result && (
              <div className="text-fg-muted flex flex-wrap gap-x-3 gap-y-0.5">
                <span>{`Strategy: ${result.strategy}`}</span>
                <span>{`Applied: ${result.appliedStatements.length}/${result.statementCount}`}</span>
                {result.rolledBackStatements.length > 0 && (
                  <span>{`Rolled back: ${result.rolledBackStatements.length}`}</span>
                )}
                {result.notExecutedStatements.length > 0 && (
                  <span>{`${result.notExecutedStatements.length} not executed`}</span>
                )}
                {result.unconfirmedStatements.length > 0 && (
                  <span>{`${result.unconfirmedStatements.length} unconfirmed`}</span>
                )}
                {result.correlationId && <span className="font-mono">{`Ref: ${result.correlationId}`}</span>}
              </div>
            )}
            {failedStatus && result.failedStatement && (
              <div className="text-fg-secondary font-mono text-[0.6875rem]">
                {`Failed at statement ${result.failedStatement.index + 1}: ${result.failedStatement.error}`}
              </div>
            )}
            {failedStatus && result.unansweredStatements.length > 0 && (
              <div className="text-fg-secondary font-mono text-[0.6875rem]">
                {result.unansweredStatements.map((s) => `Statement ${s.index + 1}: ${s.error}`).join(" | ")}
              </div>
            )}
            {result?.auditWarning && <div className="text-warning">{result.auditWarning}</div>}
          </div>
          <Button variant="ghost" size="sm" className="h-5 px-1.5 text-xs hover:text-fg-bright" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
      {refreshError && (
        <div
          data-testid="schema-diff-migration-refresh-error"
          className="flex items-center gap-2 px-3 py-1.5 border-t border-hairline bg-warning-tint/10 text-warning text-xs"
        >
          <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
          <span>{`Schema refresh did not complete after migration (${refreshError}). Click Refresh to inspect the current schema.`}</span>
        </div>
      )}
    </div>
  );
}

/** The safety summary drawn above the generated migration's SQL (#3593). */
function MigrationSafetySummaryView({ summary }: { summary: MigrationSafetySummary }) {
  return (
    <div
      data-testid="schema-diff-safety-summary"
      className="mb-3 rounded-lg border border-hairline bg-raised p-3 text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <TriangleAlert strokeWidth={1.5} className="h-3.5 w-3.5 shrink-0 text-warning" />
        <span className="font-medium text-fg">{"Migration safety"}</span>
        <span className="text-fg-muted" data-testid="schema-diff-safety-statement-count">
          {`${summary.statementCount} ${summary.statementCount === 1 ? "statement" : "statements"}`}
        </span>
        <span className="text-fg-subtle">
          {`Needs confirmation: ${summary.confirmationCount} of ${summary.statementCount}`}
        </span>
      </div>
      <div className="mt-1.5 space-y-0.5 text-fg-muted">
        <div>{`Creates: ${tableNames(summary.createdTables)}`}</div>
        <div>{`Alters: ${tableNames(summary.alteredTables)}`}</div>
        <div>{`Drops: ${tableNames(summary.droppedTables)}`}</div>
      </div>
      {summary.warnings.length > 0 && (
        <ul data-testid="schema-diff-safety-warnings" className="mt-2 space-y-1">
          {summary.warnings.map((warning, index) => (
            <li
              key={`${warning.kind}-${warning.table}-${index}`}
              data-testid="schema-diff-safety-warning"
              className="flex items-start gap-1.5 text-warning"
            >
              <TriangleAlert strokeWidth={1.5} className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{migrationWarningText(warning)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TableDiffDetail({ diff }: { diff: TableDiff }) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Database strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-tertiary" />
        <h3 className="text-xs font-medium text-fg">{diff.label ?? diff.tableName}</h3>
        <Badge
          className={cn(
            "text-xs",
            diff.action === "added" && "bg-hue-green-tint/20 text-hue-green",
            diff.action === "removed" && "bg-hue-red-tint/20 text-hue-red",
            diff.action === "modified" && "bg-hue-yellow-tint/20 text-hue-yellow",
          )}
        >
          {diff.action}
        </Badge>
      </div>

      {/* Columns */}
      {diff.columns.length > 0 && (
        <div>
          <h4 className="text-xs text-fg-muted mb-2 font-medium">Columns</h4>
          <div className="space-y-1">
            {/* Keyed by the name the row is ABOUT, not by its position: the diff is
                recomputed whenever either side changes, and the rows come back in a
                different order, which had React reusing one column's row for another's.
                The inner `changes` lists are keyed by their own text — each entry names a
                different attribute ("Type changed:", "Nullable changed:", …), so the text
                is unique within a row and survives a reorder the way the index did not. */}
            {diff.columns.map((col) => (
              <div
                key={col.columnName}
                className={cn(
                  "px-3 py-2 rounded text-xs flex items-center gap-2",
                  col.action === "added" && "bg-hue-green-tint/5 border border-hue-green-tint/10",
                  col.action === "removed" && "bg-hue-red-tint/5 border border-hue-red-tint/10",
                  col.action === "modified" && "bg-hue-yellow-tint/5 border border-hue-yellow-tint/10",
                )}
              >
                <span className="font-mono text-fg-secondary min-w-[120px]">{col.columnName}</span>
                {col.action === "modified" && (
                  <div className="flex flex-col gap-0.5">
                    {col.changes.map((change) => (
                      <span key={change} className="text-xs text-fg-muted">
                        {change}
                      </span>
                    ))}
                  </div>
                )}
                {col.action === "added" && <span className="text-xs text-hue-green font-mono">{col.targetType}</span>}
                {col.action === "removed" && <span className="text-xs text-hue-red font-mono">{col.sourceType}</span>}
                <span className="ml-auto">{getActionIcon(col.action)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Indexes */}
      {diff.indexes.length > 0 && (
        <div>
          <h4 className="text-xs text-fg-muted mb-2 font-medium">Indexes</h4>
          <div className="space-y-1">
            {diff.indexes.map((idx) => (
              <div
                key={idx.indexName}
                className={cn(
                  "px-3 py-2 rounded text-xs flex items-center gap-2",
                  idx.action === "added" && "bg-hue-green-tint/5 border border-hue-green-tint/10",
                  idx.action === "removed" && "bg-hue-red-tint/5 border border-hue-red-tint/10",
                  idx.action === "modified" && "bg-hue-yellow-tint/5 border border-hue-yellow-tint/10",
                )}
              >
                <span className="font-mono text-fg-secondary">{idx.indexName}</span>
                {idx.changes.map((change) => (
                  <span key={change} className="text-xs text-fg-muted">
                    {change}
                  </span>
                ))}
                <span className="ml-auto">{getActionIcon(idx.action)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Foreign Keys */}
      {diff.foreignKeys.length > 0 && (
        <div>
          <h4 className="text-xs text-fg-muted mb-2 font-medium">Foreign Keys</h4>
          <div className="space-y-1">
            {/* Keyed by the action as well as the column: a foreign key repointed at
                another table is TWO entries under one column name, because the diff
                engine keys an FK by `columnName→table.column` and reports the old one
                removed and the new one added. The column name alone gave React two
                children with the same key. */}
            {diff.foreignKeys.map((fk) => (
              <div
                key={`${fk.action}:${fk.columnName}`}
                className={cn(
                  "px-3 py-2 rounded text-xs flex items-center gap-2",
                  fk.action === "added" && "bg-hue-green-tint/5 border border-hue-green-tint/10",
                  fk.action === "removed" && "bg-hue-red-tint/5 border border-hue-red-tint/10",
                )}
              >
                <span className="font-mono text-fg-secondary">{fk.columnName}</span>
                {fk.changes.map((change) => (
                  <span key={change} className="text-xs text-fg-muted">
                    {change}
                  </span>
                ))}
                <span className="ml-auto">{getActionIcon(fk.action)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function getActionIcon(action: string) {
  switch (action) {
    case "added":
      return <Plus strokeWidth={1.5} className="w-3 h-3 text-hue-green" />;
    case "removed":
      return <Minus className="w-3 h-3 text-hue-red" />;
    case "modified":
      return <PenLine strokeWidth={1.5} className="w-3 h-3 text-hue-yellow" />;
    default:
      return null;
  }
}
