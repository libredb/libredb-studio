"use client";

import { appFetch, SESSION_REQUIRED_CODE } from "@/lib/config/base-path";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { createElement, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { BoundedMessage } from "@/components/BoundedMessage";
import type { DatabaseConnection } from "@/lib/types";
import { detailedObjects, schemaContextOf, type DetailedObject } from "@/lib/db/detailed-object";
import { containerDepth, declaresCatalogSessions, relationKindIds } from "@/lib/db/object-kinds";
import { sessionDefaultContainer } from "@/lib/db/container-walk";
import {
  type Container,
  type DatabaseObject,
  type ObjectDetail,
  offersObjectTree,
  type ProviderCapabilities,
} from "@/lib/db/types";
import { useReadGeneration } from "@/hooks/use-read-generation";
import { useToast } from "@/hooks/use-toast";
import { storage } from "@/lib/storage";
import type { UnavailableSample } from "@/lib/seed/types";
import { logger } from "@/lib/logger";
import { startManagedListRefresh } from "@/lib/connection-refresh";
import { type ClientCatalog, engineRefusal } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { unavailableConnectionNotice } from "@/lib/connection-availability";
import { readOwner } from "@/lib/connection-read-target";
import {
  connectionAllowed,
  connectionsUnderPolicy,
  CUSTOM_CONNECTIONS_ALLOWED,
  OWN_CONNECTIONS_PENDING,
  ownConnectionsKnownOf,
  readConnectionPolicy,
  type ConnectionPolicy,
  type OwnConnectionsKnown,
} from "@/lib/connection-policy";
import {
  buildConnectionPayload,
  NO_SERVED_SEEDS,
  SEED_CONFIG_UNREADABLE_REASON,
  type ManagedConnectionPayload,
  type ServedSeeds,
} from "./use-connection-payload";

/**
 * The connections of `list` whose type names an engine `catalog` serves (FND-1,
 * `engineRefusal`). Every selection the hook makes by itself chooses among these: a stored connection whose type names
 * no served engine is listed, marked unavailable by each list, and never made active, so no per-engine table, editor or
 * agent surface is ever handed its type. Availability is derived here and never written into the record, so a later
 * save cannot change what was stored.
 */
function availableConnections(catalog: ClientCatalog, list: readonly DatabaseConnection[]): DatabaseConnection[] {
  return list.filter((connection) => engineRefusal(catalog, connection.type) === null);
}

/** Pending-seed poll: 1s ticks, give up after 30. NEXT_PUBLIC_MANAGED_POLL_MS
 * shortens the tick in source builds and tests only — NEXT_PUBLIC_ values are
 * inlined at build time, so packaged artifacts always use the default. */
const MANAGED_POLL_MAX_ATTEMPTS = 30;

/**
 * The query parameter a link uses to open the editor on one connection, by the connection's full id
 * in this browser: `seed:<id>` for a seed, as `GET /api/connections/managed` lists it.
 */
const CONNECTION_LINK_PARAM = "connection";

/**
 * The connection id the address asks the editor to open, or null when it names none. The parameter
 * leaves the address bar as it is read, whether or not it names a connection this reader can open:
 * it is an instruction for this load, and kept there a reload would follow it again and a copied
 * address would pass it on.
 *
 * Read from `window.location`, not through `useSearchParams` or the page's `searchParams` prop. The
 * editor's page is prerendered: a client component that calls `useSearchParams` there fails
 * `next build` without a Suspense boundary above it, which would put a fallback in place of the
 * prerendered editor, and the `searchParams` prop would render the page per request instead. The
 * link is wanted once, after the list has loaded, and only the effect that loads the list knows
 * that moment.
 *
 * Removed with `history.replaceState` and a null state. Next's router patches `replaceState` so it
 * follows a change made this way, but it passes through untouched any call whose state already
 * carries its own `__NA` marker. `window.history.state` carries it, so handing that back would leave
 * the router holding the old address, which it writes back into the address bar on its next update.
 */
function takeLinkedConnectionId(): string | null {
  const url = new URL(window.location.href);
  const linked = url.searchParams.get(CONNECTION_LINK_PARAM);
  if (linked === null) return null;
  url.searchParams.delete(CONNECTION_LINK_PARAM);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return linked;
}

/**
 * The containers a connect-time schema read should scan, scoped to the session default on a
 * two-level engine so a multi-catalog cluster is not walked whole on every connect (#1402).
 *
 * Left unscoped (`undefined`), `/api/db/objects/inventory` enumerates every container itself: on a
 * depth-2 engine (catalog to schema) that is one `listContainers()` call per catalog, which on a
 * federated cluster with metastore-backed catalogs is a full metastore walk on every page load. The top
 * level alone marks which catalog is the session default (every provider sets `isSessionDefault`
 * there, #789), so one cheap top-level listing decides whether a second, narrower listing is worth
 * making at all - the other catalogs are left for the tree to read lazily, same as it always has.
 *
 * A single-level engine (`depth` 0 or 1) has nothing to scope: `enumerateContainers` there is
 * already one listing, so this returns `undefined` and leaves the route to make it as before. It
 * also falls back to `undefined` - the unscoped read - when no catalog is pinned or the pinned one
 * has no schemas of its own, rather than inventing a "scan nothing" request the route rejects.
 */
interface ScopedContainers {
  readonly containers: readonly (readonly string[])[];
  /**
   * The deepest-level default among the scoped containers, read with `sessionDefaultContainer`
   * (`container-walk.ts`) so a provider defect that flags more than one container declines here
   * exactly as it would in the unscoped route, instead of this picking the first one.
   */
  readonly defaultContainer?: readonly string[];
}

async function scopedContainers(payload: object, depth: 0 | 1 | 2): Promise<ScopedContainers | undefined> {
  if (depth !== 2) return undefined;

  const post = (body: unknown): [string, RequestInit] => [
    "/api/db/objects/containers",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  ];

  const topRes = await appFetch(...post(payload));
  if (!topRes.ok) return undefined;
  const top = (await topRes.json()) as Container[];
  const defaultTopPath = sessionDefaultContainer(top);
  if (defaultTopPath === undefined) return undefined;

  const childRes = await appFetch(...post({ ...payload, parent: defaultTopPath }));
  if (!childRes.ok) return undefined;
  const children = (await childRes.json()) as Container[];
  if (children.length === 0) return undefined;

  const defaultContainer = sessionDefaultContainer(children);
  return {
    containers: children.map((container) => container.path),
    ...(defaultContainer === undefined ? {} : { defaultContainer }),
  };
}

/**
 * What the last catalog read that ended wrote: the objects or why there are none, the container the read's session
 * resolves a bare name in, and the owner the read was for (`readOwner`), whether it answered or ended with nothing
 * read, or null for none (#3762).
 */
interface SchemaRead {
  readonly owner: string | null;
  readonly objects: readonly DetailedObject[];
  readonly defaultContainer?: readonly string[];
  /** Why the read failed, in the engine's own words; absent when it did not. */
  readonly error?: string;
}

/** No objects. One value, so every render that hands out none hands out the same empty list. */
const NO_OBJECTS: readonly DetailedObject[] = Object.freeze([]);

/** No read has ended. */
const NO_SCHEMA_READ: SchemaRead = Object.freeze({ owner: null, objects: NO_OBJECTS });

/** A read of `owner` that ended with no objects: it failed, or nothing of it is read. */
const nothingRead = (owner: string): SchemaRead => Object.freeze({ owner, objects: NO_OBJECTS });

/** Whether `conn` holds its catalog reads back, given the id of the connection whose read the reader asked for. */
const scanDeferredUnder = (conn: DatabaseConnection, requestedId: string | null): boolean =>
  conn.skipObjectScan === true && requestedId !== conn.id;

export function useConnectionManager(storageReady = false) {
  const engineCatalog = useEngineCatalog();
  const [connections, setConnections] = useState<DatabaseConnection[]>([]);
  const [activeConnection, setActiveConnection] = useState<DatabaseConnection | null>(null);
  /**
   * The active connection as last committed, for the managed refresh and for `fetchSchema`: the
   * refresh runs inside the storage effect, whose closure never sees a later render, and it has to
   * know which connection is open to keep it open or to say that it is gone, and `fetchSchema` can
   * be called with a connection that is no longer the open one. It holds `visibleActive`, the
   * connection the user sees, so a connection the custom connections policy hides never counts as
   * the open one.
   */
  const activeConnectionRef = useRef<DatabaseConnection | null>(null);
  /**
   * The id of a `?connection=` link the first load could not open, which a later managed refresh
   * opens or decides (settlePendingLink in the storage effect). A ref rather than a variable of
   * that effect because the reader's own selection, made through the setter this hook returns,
   * cancels it.
   */
  const pendingLinkIdRef = useRef<string | null>(null);
  /**
   * The connection the person has used in this page, by id: picked it, loaded its objects, or sent it a statement.
   *
   * A connection the page made active by itself (the one open last time at sign-in or on a reload, a linked one, a
   * fallback) has not been used, and while it has not, a connection whose provider declares `resumesBilledCompute`
   * reads nothing past its declaration (CL-CORE-2): measured on one shipped cloud engine, a sign-in with no click read the
   * inventory twice, and each read resumes a suspended warehouse, which is billed while it runs. The ref is what a read
   * already in flight asks, so a pick made while it waits for the declaration is honoured by it.
   */
  const [usedId, setUsedId] = useState<string | null>(null);
  const usedIdRef = useRef<string | null>(null);
  /** The connection whose catalog read stopped at its declaration for the reason above, to be read once it is used. */
  const heldIdRef = useRef<string | null>(null);
  /**
   * The databases asked for on a server-level connection, the wanted one first, until a read has the server's list and
   * chooses. A ref, because another read may take the place of the first one before that.
   */
  const askedCatalogsRef = useRef<{ readonly connectionId: string; readonly names: readonly string[] } | null>(null);
  const markUsed = useCallback((id: string | null) => {
    usedIdRef.current = id;
    setUsedId(id);
  }, []);
  /**
   * The server's own seed descriptors, kept alongside the merged list rather than
   * folded into it. The merge deliberately prefers an existing editable copy over the
   * server's version, so afterwards there is no way to tell a copy that still matches
   * its seed from one the user has since pointed elsewhere — and that is exactly the
   * question a run has to answer before it may persist a bare `seed:<id>`.
   */
  const [servedSeeds, setServedSeeds] = useState<ServedSeeds>(NO_SERVED_SEEDS);
  /**
   * What the server lets this user do with connections of their own (`ALLOW_CUSTOM_CONNECTIONS`),
   * read once from `GET /api/connections/policy` before any connection is made active.
   *
   * The list and the active connection this hook RETURNS are derived from it rather than filtered
   * into state. The shell rebuilds `connections` from storage after a save or a delete
   * (`src/components/Studio.tsx`), and a list filtered once on load would take a refused
   * connection back in on the next rebuild; a derived one cannot. The refused connections stay in
   * the user's storage, so they come back if the operator switches custom connections on again.
   */
  const [policy, setPolicy] = useState<ConnectionPolicy>(CUSTOM_CONNECTIONS_ALLOWED);
  /** What the policy read said of the user's own connections: `pending` until the first read settles. */
  const [ownConnections, setOwnConnections] = useState<OwnConnectionsKnown>(OWN_CONNECTIONS_PENDING);
  /**
   * Whether the managed route last answered 503 GOVERNANCE_UNAVAILABLE: under governance the server
   * could not serve the connections an administrator granted, which is an outage and never an empty
   * list. The next managed read that answers clears it. Never set without governance.
   */
  const [connectionAccessUnavailable, setConnectionAccessUnavailable] = useState(false);
  /**
   * The built-in samples whose copy failed on the server, as the managed route last answered them (an absent or
   * non-list field reads as none), without the ones this browser dismissed. Each is drawn as a row with its reason and
   * no action, and is never a connection. A managed read that fails leaves it as it was.
   */
  const [unavailableSamples, setUnavailableSamples] = useState<readonly UnavailableSample[]>([]);
  const visibleConnections = useMemo(() => connectionsUnderPolicy(connections, policy), [connections, policy]);
  /** Null rather than a connection the server refuses, whichever path made it active. */
  const visibleActive =
    activeConnection !== null && connectionAllowed(activeConnection, policy) ? activeConnection : null;
  /**
   * The objects the last catalog read that ended wrote and the container that read's session resolves a bare name in,
   * with the owner the read was for (`readOwner`), written together, or none (#3762). `schema` and `defaultContainer`
   * below hand them out only while the open connection and its active database are that owner, and `isLoadingSchema`
   * reads from it whether the open connection's read has ended yet.
   */
  const [schemaRead, setSchemaRead] = useState<SchemaRead>(NO_SCHEMA_READ);
  /** A server-level connection's active database, the one everything reads (#1530). */
  const [catalogState, setCatalogState] = useState<{
    readonly connectionId: string;
    readonly active?: string;
  } | null>(null);
  /** The id of the connection whose catalog read is in flight, or null while none is. */
  const [readingFor, setReadingFor] = useState<string | null>(null);
  /**
   * The connection whose deferred catalog read the reader has explicitly asked for, by
   * id. Null means nobody has asked for any, which is where a session starts.
   */
  const [scanRequested, setScanRequested] = useState<string | null>(null);
  /** The same request, for a `fetchSchema` a caller took before it was made: the statement refresh holds one. */
  const scanRequestedRef = useRef<string | null>(null);

  const { toast } = useToast();

  /**
   * Which catalog read is the CURRENT one (#789 review, Minor 8).
   *
   * Stated once in `useReadGeneration` and used by both shells: the embedded adapter had the
   * same race and shipped without the guard, because the rule lived inside this hook rather
   * than beside both of its readers. What it costs, and why a counter rather than an abort
   * signal, is written there.
   */
  const reads = useReadGeneration();

  /*
    One read of the object surface, and it is the only catalog reading this hook does (#789).

    It was three requests until the flat schema reading was deleted: `/api/db/schema/list` for
    names and columns, `/api/db/objects/inventory` for the kind and the address, and
    `/api/db/schema/relations` for foreign keys and indexes, with a join on the display NAME
    holding the first two together. That join is gone with the reading it existed for, and so is
    every defect it carried: a name containing a dot lost its columns, a bare `orders` answered to
    every `orders` on the server, and an object the flat read never named could not be tagged at
    all.

    `/api/db/provider-meta` still comes first, and it is the cheapest read in the app: it
    constructs the provider and reads its capabilities WITHOUT opening a connection, so the extra
    request costs no socket, no pool client and no catalog statement; for a provider package's
    engine it composes them from its record, opening nothing. Its answer decides which kinds are
    asked for, and whether any is: an engine whose session offers no object tree is read nothing.

    ONLY THE RELATION KINDS ARE ASKED FOR. Measured against the dvdrental sample on one shipped engine while the
    join still existed: 7 listings returning 59 objects for every kind against 3 listings
    returning 22 for the relation kinds, per container, on every connection select and every
    DDL-triggered refresh (`use-query-execution.ts`). The consumers of this list draw rows,
    columns and foreign keys, which is what `role: "relation"` declares; a routine or a trigger in
    it would be a row the diagram and the import target cannot use. The kinds come from the
    provider`s own declaration and never from a list written here.

    Unguarded on purpose: `fetchSchema` below is the guarded entry point every caller uses, and
    `loadObjects` is the one call that is allowed past the guard.
  */
  const readSchema = useCallback(
    async (conn: DatabaseConnection) => {
      /** Whether this read is still the one on screen. Every write below asks first. */
      const isCurrent = reads.begin();
      heldIdRef.current = null;
      setReadingFor(conn.id);

      /** What this read's result belongs to: the connection, then the database it chose on a server-level one. */
      let owner = readOwner(conn, engineCatalog);
      const payload = buildConnectionPayload(conn);
      const init = (path: string, body: unknown = payload): [string, RequestInit] => [
        path,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      ];

      try {
        const metaRes = await appFetch(...init("/api/db/provider-meta"));
        if (!metaRes.ok) {
          const body = await metaRes.json().catch(() => ({}));
          throw new Error(body.error || `The provider metadata could not be read (${metaRes.status})`);
        }
        const { capabilities } = (await metaRes.json()) as { capabilities: ProviderCapabilities };
        // The declaration opens no connection; the inventory does, and on a connection whose every request can resume
        // compute billed while it runs, it is read only once the person uses the connection (`usedIdRef` above).
        if (capabilities.resumesBilledCompute === true && usedIdRef.current !== conn.id) {
          if (isCurrent()) {
            heldIdRef.current = conn.id;
            // Nothing was read for THIS connection, so the previous one's objects may not stay as its own (D31).
            setSchemaRead(nothingRead(owner));
          }
          return;
        }

        // A true statement about the engine, as the no-relation-kind return below, not a failure: its session offers no
        // object tree, so none of its objects is read and nothing is reported.
        if (!offersObjectTree(capabilities)) {
          if (isCurrent()) {
            setCatalogState(null);
            setSchemaRead(nothingRead(owner));
          }
          return;
        }

        // A server-level connection reads one database (#1530): the first the server lists of those asked for and the
        // remembered one, else the first it has. The one that opened is remembered, never one the server does not list.
        let scoped: ScopedContainers | undefined;
        if (declaresCatalogSessions(capabilities)) {
          const containersRes = await appFetch(...init("/api/db/objects/containers"));
          if (!containersRes.ok) {
            const body = await containersRes.json().catch(() => ({}));
            throw new Error(body.error || "Failed to list the server's databases");
          }
          const listed = ((await containersRes.json()) as Container[]).map((container) => container.name);
          if (!isCurrent()) return;
          const asked = askedCatalogsRef.current;
          const wanted = [...(asked?.connectionId === conn.id ? asked.names : []), storage.getActiveCatalog(conn.id)];
          const chosen = wanted.find((name) => name !== null && listed.includes(name)) ?? listed[0];
          askedCatalogsRef.current = null;
          owner = readOwner(conn, engineCatalog, chosen);
          setCatalogState({
            connectionId: conn.id,
            ...(chosen === undefined ? {} : { active: chosen }),
          });
          if (chosen === undefined) {
            setSchemaRead(nothingRead(owner));
            return;
          }
          storage.setActiveCatalog(conn.id, chosen);
          const schemasRes = await appFetch(...init("/api/db/objects/containers", { ...payload, parent: [chosen] }));
          if (!schemasRes.ok) {
            const body = await schemasRes.json().catch(() => ({}));
            throw new Error(body.error || "Failed to list the database's schemas");
          }
          const schemas = (await schemasRes.json()) as Container[];
          // A database with no schema reads as empty: the inventory refuses an empty `containers`.
          if (schemas.length === 0) {
            if (isCurrent()) {
              setSchemaRead(nothingRead(owner));
            }
            return;
          }
          const schemaDefault = sessionDefaultContainer(schemas);
          scoped = {
            containers: schemas.map((schema) => schema.path),
            ...(schemaDefault === undefined ? {} : { defaultContainer: schemaDefault }),
          };
        } else if (isCurrent()) {
          setCatalogState(null);
        }

        const kinds = relationKindIds(capabilities);
        // A true statement about the engine rather than a failure: nothing declared a kind whose
        // rows this list renders, so there is nothing to ask for and nothing to show. It is not
        // reported as an error, because no reading failed.
        if (kinds.length === 0) {
          if (isCurrent()) {
            setSchemaRead(nothingRead(owner));
          }
          return;
        }

        scoped ??= await scopedContainers(payload, containerDepth(capabilities));
        const objectsRes = await appFetch(
          ...init("/api/db/objects/inventory", {
            ...payload,
            kinds,
            includeColumns: true,
            ...(scoped === undefined ? {} : { containers: scoped.containers }),
          }),
        );
        if (!objectsRes.ok) {
          const body = await objectsRes.json().catch(() => ({}));
          throw new Error(body.error || "Failed to read the database objects");
        }
        // Scoping this read bypasses the route's own enumeration, so its `defaultContainer` -
        // computed only on the walk we skipped - is never on this response; the one `scoped`
        // read off the same containers call stands in for it.
        const {
          objects,
          details,
          truncated,
          defaultContainer: routeDefaultContainer,
        } = (await objectsRes.json()) as {
          objects?: DatabaseObject[];
          details?: ObjectDetail[];
          truncated?: { limit: number; reason: string };
          defaultContainer?: readonly string[];
        };
        if (!Array.isArray(objects)) throw new Error("The object inventory answered a body this list cannot render");
        if (!isCurrent()) return;
        // A saturated inventory leaves its tail out of the list entirely, and an object nobody
        // was shown reads as an object the database does not hold. Stating it in the log is the
        // weaker half of the answer: a surface a READER can see is still owed and is tracked on
        // issue #789, which is what this cites now. The path it used to cite is git-ignored, so
        // the citation reached every clone and the published package pointing at nothing.
        if (truncated !== undefined) {
          logger.warn("Object inventory truncated; objects beyond the limit are not listed", {
            route: "use-connection-manager",
            limit: truncated.limit,
            reason: truncated.reason,
          });
        }
        setSchemaRead({
          owner,
          objects: detailedObjects(objects, details ?? []),
          defaultContainer: scoped?.defaultContainer ?? routeDefaultContainer,
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Unknown error";
        // A read the reader has moved on from reports nothing at all, toast included: the
        // failure belongs to a connection that is no longer on screen, and clearing the
        // list or naming an error here would blame the CURRENT connection for a read that
        // was never issued against it.
        if (!isCurrent()) return;
        // Nothing read for THIS connection, so nothing may stay on screen as its
        // objects - the previous connection's list is not evidence about this one.
        setSchemaRead({ ...nothingRead(owner), error: errorMessage });
        toast({
          title: "Schema Error",
          description: createElement(BoundedMessage, { message: errorMessage }),
          variant: "destructive",
        });
      } finally {
        // Only the current read owns the flag; a superseded one clearing it would report
        // the newer read as finished while it is still in flight.
        if (isCurrent()) setReadingFor(null);
      }
    },
    [engineCatalog, reads, toast],
  );

  /**
   * Whether THIS connection's catalog reads are deferred right now (#765).
   *
   * One rule with one reader, deliberately: the two shells and the statement-refresh
   * path all reach the catalog through `fetchSchema`, and a guard written at each call
   * site is three copies of a rule that only has to be wrong in one of them to make the
   * escape hatch read the catalog anyway.
   *
   * The reader's request is held as the connection's ID rather than as a boolean, and
   * the answer is DERIVED from it. A boolean would leave the NEXT deferred connection
   * already loaded, and clearing it in an effect is both a frame late and an error under
   * `react/set-state-in-effect`.
   */
  const scanDeferred = useCallback(
    (conn: DatabaseConnection) => scanDeferredUnder(conn, scanRequested),
    [scanRequested],
  );

  /**
   * Reads the open connection's objects, when `requested` is still the connection that is open.
   *
   * A caller can hold a connection the person has since left or edited: a statement's own refresh is asked for when the
   * statement ends, with the connection it ran on (`use-query-execution.ts`). A read of one left would supersede the
   * open connection's read and end with objects no surface may show, so it is not started (#3811). One edited in place
   * keeps its id and is read as it is open now, never as `requested`, whose host, login or deferred scan may be older.
   * The two are not compared by what they reach: a new password changes that answer and not the database, and the
   * statement's own change would then stay out of the list.
   */
  const fetchSchema = useCallback(
    async (requested: DatabaseConnection) => {
      const conn = activeConnectionRef.current;
      if (conn === null || conn.id !== requested.id) return;
      if (scanDeferredUnder(conn, scanRequestedRef.current)) {
        // This supersedes any read in flight, exactly as a read does (Minor 8): the reader
        // has moved to a connection that reads NOTHING, so an answer still on its way for the
        // previous one must not land under this connection's name.
        reads.supersede();
        // Nothing was read for THIS connection, so nothing may stay on screen or in the AI
        // prompt as its objects. `readSchema` is the only other writer, so returning
        // without clearing them leaves the PREVIOUS connection's tables under this
        // connection's name - D31 again (see `readSchema`'s own catch), and the grounding
        // failure #414 measured, since `schemaContext` is what the AI panels and the agent
        // panel are handed.
        setSchemaRead(nothingRead(readOwner(conn, engineCatalog)));
        // The superseded read will not clear this: its own `finally` asks whether it is still
        // current and it is not. Nothing is being read here, so a spinner would report a read
        // that is never going to answer.
        setReadingFor(null);
        return;
      }
      await readSchema(conn);
    },
    [engineCatalog, readSchema, reads],
  );

  /**
   * Read what opening this connection would have read, because the reader asked.
   *
   * It records the request against the connection's id before reading, so the tree's own
   * root read is released by the same press: the panel that offers this action is
   * rendered from `objectScanDeferred`.
   */
  const loadObjects = useCallback(() => {
    const conn = visibleActive;
    if (conn === null) return;
    markUsed(conn.id);
    scanRequestedRef.current = conn.id;
    setScanRequested(conn.id);
    void readSchema(conn);
  }, [visibleActive, readSchema, markUsed]);

  /**
   * Says that `connection` cannot be opened and why, in the refusal's own sentence (FND-1). The same toast answers a
   * pick from any list, a link that names the connection and a saved active id that names it. Its wording is
   * `unavailableConnectionNotice`'s, which also calls a record with no name "This connection", as the delete dialog
   * calls it.
   */
  const refuseUnavailable = useCallback(
    (connection: DatabaseConnection, sentence: string) => {
      toast({ ...unavailableConnectionNotice(connection, sentence), variant: "destructive" });
    },
    [toast],
  );

  /**
   * The setter the shell picks connections with, and every picker gets it (sidebar, mobile list and header, command
   * palette). A selection of the reader's own cancels a pending link, so a refresh that lists the linked connection
   * later does not switch away from the reader's choice and discard its editor state. The hook's own selections use
   * the raw setter.
   *
   * A pick is a use of the connection. Picking the one already active changes nothing the shell's
   * connection effect reads, so the read a restore held for it is taken here.
   *
   * `catalog` is the database a server-level connection is opened for, in place of the one it remembers. Where the
   * server does not list it, the remembered one opens.
   *
   * Answers whether it selected: a connection whose type names no provider is refused by name and changes nothing,
   * not the active connection, not the used id, not a pending link (FND-1).
   */
  const selectConnection = useCallback(
    (next: DatabaseConnection | null, catalog?: string): boolean => {
      const refusal = next === null ? null : engineRefusal(engineCatalog, next.type);
      if (next !== null && refusal !== null) {
        refuseUnavailable(next, refusal.sentence);
        return false;
      }
      pendingLinkIdRef.current = null;
      askedCatalogsRef.current =
        next === null || catalog === undefined ? null : { connectionId: next.id, names: [catalog] };
      markUsed(next?.id ?? null);
      setActiveConnection(next);
      if (next !== null && next === activeConnectionRef.current && heldIdRef.current === next.id) {
        void fetchSchema(next);
      }
      return true;
    },
    [engineCatalog, fetchSchema, markUsed, refuseUnavailable],
  );

  /**
   * The setter the shell makes a connection active with when the person deleted the active one: the
   * first one left is the page's choice, not the person's, so it is not marked used, and a connection
   * whose requests resume billed compute is held as a restored one is (CL-CORE-2). The delete is the
   * person's own act, though, so it cancels a pending link as a pick does.
   */
  const activateFallback = useCallback((next: DatabaseConnection | null) => {
    pendingLinkIdRef.current = null;
    setActiveConnection(next);
  }, []);

  /**
   * The person sent the active connection a statement, which uses it as a pick does: the read a
   * restore held for it is taken now, while the statement already wakes its compute.
   */
  const markActiveUsed = useCallback(() => {
    const conn = visibleActive;
    if (conn === null || usedIdRef.current === conn.id) return;
    markUsed(conn.id);
    if (heldIdRef.current === conn.id) void fetchSchema(conn);
  }, [visibleActive, markUsed, fetchSchema]);

  // Only the active connection's (#1530): a database chosen for the one before it is not this one's.
  const activeCatalog =
    catalogState !== null && catalogState.connectionId === visibleActive?.id ? catalogState.active : undefined;

  /** Makes `catalog` the active database (#1530) and reads it. Where the server does not list it, the open one stays. */
  const setActiveCatalog = useCallback(
    (catalog: string) => {
      const conn = visibleActive;
      if (conn === null) return;
      const names = activeCatalog === undefined ? [catalog] : [catalog, activeCatalog];
      askedCatalogsRef.current = { connectionId: conn.id, names };
      void readSchema(conn);
    },
    [visibleActive, readSchema, activeCatalog],
  );

  /**
   * Whether the last read that ended was a read of what is open now: of its active database, or one that ended before
   * it chose a database, which speaks for the connection whichever is active.
   */
  const openReadEnded =
    visibleActive !== null &&
    (schemaRead.owner === readOwner(visibleActive, engineCatalog, activeCatalog) ||
      schemaRead.owner === readOwner(visibleActive, engineCatalog));

  /**
   * The open connection's objects and default container: the last read's only while it was a read of the connection
   * open now, none otherwise (#3762). Derived during render, so the render that opens another connection, or this one
   * edited to reach another database (#3811), before the shell's effect has issued its read, already hands no surface
   * the previous objects under the new name. The container is the editor's, so it can tell which tables complete to a
   * qualified name (#1397), and it moves with the objects, so it never describes another connection's catalog.
   */
  const openRead = openReadEnded ? schemaRead : NO_SCHEMA_READ;
  const schema = openRead.objects;
  const defaultContainer = openRead.defaultContainer;
  /**
   * Why the object browser is empty, in the engine's own words, or null when it is
   * empty because the database really has nothing in it.
   *
   * Kept because a failed read used to leave the PREVIOUS connection's tables on
   * screen under the new connection's name, row counts and all (D31, measured in
   * Chrome across two connections). Clearing the tree alone would fix the lie and
   * leave a second one: an empty explorer reads as "no tables here", which is not
   * what happened. It is the open connection's read's, as `schema` is, so no render names
   * the connection the reader left.
   *
   * While the same connection is read again this keeps the last read's message until the new read ends, where the
   * embedded workspace withdraws it as the read starts (`readSchema` in src/workspace/hooks/use-connection-adapter.ts).
   * The difference is intended (#3832): here every failed read raises a toast of its own, so a second failure with the
   * same message is still announced, and the surfaces that draw this keep saying why they are empty meanwhile, all but
   * the ER diagram, which draws its loading state.
   */
  const schemaError = openRead.error ?? null;

  /**
   * Whether the open connection's objects are being read: its read is in flight, or no read of it has ended yet and one is
   * coming, because the shell reads every connection it opens unless its scan is deferred (#3762). Derived during render
   * like `schema`, so the render that opens another connection, before the shell's effect has issued its read, already
   * shows the loading state rather than an empty database. False with no connection open.
   */
  const isLoadingSchema =
    visibleActive !== null && (readingFor === visibleActive.id || (!openReadEnded && !scanDeferred(visibleActive)));

  /**
   * The schema as the AI panels and the agent panel are handed it.
   *
   * MEASURED after the object surface was joined in, because the review asked what the two
   * new fields cost the prompt (#789). Against a live `dvdrental` database on one shipped engine,
   * 15 objects with their columns, indexes and foreign keys: 13,179 bytes before, 13,825
   * after. That is 646 bytes, +4.9 percent, roughly 160 tokens, and it is a per-OBJECT
   * constant of about 43 bytes rather than anything that scales with columns, so a 500-object
   * schema pays about 21 KB on a serialisation already over 400 KB. Both fields stay: `path`
   * is the only thing in here that ADDRESSES an object, which is what a model otherwise
   * guesses at when it qualifies a name (#414), and `kind` is what stops it drafting an
   * INSERT against a view or a routine. A prompt that is 5 percent larger and says what its
   * objects are is the better trade, and the number is recorded so the next reader does not
   * have to measure it again.
   *
   * `schemaContextOf` rather than a bare `JSON.stringify`, for the one field a prompt may not
   * carry: a group's `readRanges`, which can name a key (spec E13). Every other byte is
   * the same.
   */
  const schemaContext = useMemo(() => schemaContextOf(schema), [schema]);

  // Initialize connections once storage sync is ready
  useEffect(() => {
    if (!storageReady) return;

    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    // The policy this mount read, for the seed poll and the managed refresh as well as the first selection.
    let currentPolicy: ConnectionPolicy = CUSTOM_CONNECTIONS_ALLOWED;
    const stopPoll = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    // Merge the server's managed (seed) connections with the user's own,
    // persisting editable copies of new seeds. Used by the initial fetch AND
    // the pending-seed poll below, so both produce identical lists.
    const mergeManagedConnections = (managedConns: ManagedConnectionPayload[]): DatabaseConnection[] => {
      const userConns = storage.getConnections();
      const dismissed = new Set(storage.getDismissedSeeds());
      const merged: DatabaseConnection[] = [];

      // Add managed:true connections (always from server)
      for (const mc of managedConns) {
        // A seed whose type names no provider is listed managed whatever the file says (FND-1), so a dismissal the
        // user recorded by deleting their copy of it is kept while it is listed so.
        if (mc.seedId && dismissed.has(mc.seedId) && engineRefusal(engineCatalog, mc.type) !== null) continue;
        if (mc.managed) {
          merged.push({ ...mc, createdAt: new Date(mc.createdAt) });
        } else {
          // managed:false — editable user copy
          if (mc.seedId && dismissed.has(mc.seedId)) continue; // user deleted it; do not re-add
          const existingCopy = userConns.find((uc: DatabaseConnection) => uc.seedId === mc.seedId);
          if (existingCopy && existingCopy.agentColumnValues === mc.agentColumnValues) {
            merged.push(existingCopy);
          } else if (existingCopy) {
            // The server goes by the file, so the copy does too. Stored, because a save or a delete reads the list again.
            const followed: DatabaseConnection = { ...existingCopy, agentColumnValues: mc.agentColumnValues };
            storage.followSeed(followed);
            merged.push(followed);
          } else {
            const userCopy: DatabaseConnection = { ...mc, createdAt: new Date(mc.createdAt), managed: false };
            storage.saveConnection(userCopy);
            merged.push(userCopy);
          }
        }
      }

      // Add remaining user connections (not from seeds)
      const seedIds = new Set(managedConns.map((mc) => mc.seedId));
      const mergedIds = new Set(merged.map((c) => c.id));
      for (const uc of userConns) {
        // Skip if this user connection came from a seed (by seedId or id match)
        if (uc.seedId && seedIds.has(uc.seedId)) continue;
        if (mergedIds.has(uc.id)) continue;
        merged.push(uc);
      }

      return merged;
    };

    const fetchManaged = async ({
      quiet = false,
    }: {
      quiet?: boolean;
    } = {}): Promise<{
      merged: DatabaseConnection[] | null;
      pendingSeeds: string[];
      failed: boolean;
      cacheHint: number | null;
      sessionEnded: boolean;
      unavailable: boolean;
    }> => {
      const managedRes = await appFetch("/api/connections/managed");
      // A non-OK response is a transient failure, NOT "nothing pending" — the
      // poll below must keep retrying (bounded by its attempt budget) instead
      // of treating it as an authoritative empty pendingSeeds.
      if (!managedRes.ok) {
        // A failure the server ATTRIBUTED to its own seed configuration is recorded as
        // an unread seed list rather than left as the empty one this state started with
        // (B37): downstream, "the server serves no seeds" and "nobody could read the
        // seeds" are different sentences, and only this response can tell them apart.
        // Any other failure — a 404 where the route does not exist at all, as in the
        // platform embed — is not evidence about that configuration and says nothing.
        // A quiet read (the refresh below) records nothing on failure: only the initial load and the
        // pending-seed poll may mark the served seeds unread, so a refresh that fails changes nothing at all.
        const body = (await managedRes.json().catch(() => ({}))) as { reason?: string; code?: string };
        if (!quiet && !cancelled && body.reason === SEED_CONFIG_UNREADABLE_REASON) {
          setServedSeeds({ loaded: false });
        }
        // The session-required answer, which appFetch has already handed to the page's session-ended
        // handler: the first load then leaves a `?connection=` link for the page sign-in returns to.
        const sessionEnded = managedRes.status === 401 && body.code === SESSION_REQUIRED_CODE;
        // Governance could not serve the granted connections (docs/GOVERNANCE.md): an outage the
        // list reports, never "nothing granted". Quiet or not, the refresh keeps reading until it ends.
        const unavailable = managedRes.status === 503 && body.code === ApiErrorCode.GOVERNANCE_UNAVAILABLE;
        if (unavailable && !cancelled) setConnectionAccessUnavailable(true);
        return { merged: null, pendingSeeds: [], failed: true, cacheHint: null, sessionEnded, unavailable };
      }
      const {
        connections: managedConns,
        pendingSeeds,
        cacheHint,
        unavailableSamples: failedSamples,
      } = (await managedRes.json()) as {
        connections?: ManagedConnectionPayload[];
        pendingSeeds?: string[];
        cacheHint?: unknown;
        unavailableSamples?: unknown;
      };
      if (!cancelled) {
        setServedSeeds({ loaded: true, seeds: managedConns ?? [] });
        setConnectionAccessUnavailable(false);
        const dismissed = new Set(storage.getDismissedSeeds());
        setUnavailableSamples(
          Array.isArray(failedSamples)
            ? (failedSamples as UnavailableSample[]).filter((sample) => !dismissed.has(sample.seedId))
            : [],
        );
      }
      return {
        merged: managedConns && managedConns.length > 0 ? mergeManagedConnections(managedConns) : null,
        pendingSeeds: pendingSeeds ?? [],
        failed: false,
        // The server's seed cache lifetime in ms (SEED_CACHE_TTL_MS); the refresh interval follows it,
        // between the floor and the one-minute cap (managedRefreshIntervalMs).
        cacheHint: typeof cacheHint === "number" && Number.isFinite(cacheHint) ? cacheHint : null,
        sessionEnded: false,
        unavailable: false,
      };
    };

    // A seed being created asynchronously on the server (e.g. the embedded
    // sample file copy at boot) is advertised via pendingSeeds. Poll quietly
    // until it appears so the sample shows up without a page refresh; give up
    // after the attempt budget and never surface errors — the sample is a
    // nicety, not a dependency.
    const startSeedPoll = (pendingSeeds: string[]) => {
      const dismissed = new Set(storage.getDismissedSeeds());
      if (!pendingSeeds.some((seedId) => !dismissed.has(seedId))) return;

      const pollMs = Number(process.env.NEXT_PUBLIC_MANAGED_POLL_MS) || 1000;
      let attempts = 0;
      let inFlight = false;
      pollTimer = setInterval(() => {
        if (inFlight) return;
        inFlight = true;
        attempts += 1;
        fetchManaged()
          .then(({ merged, pendingSeeds: stillPending, failed }) => {
            if (cancelled) return;
            if (merged) {
              setConnections(merged);
              setActiveConnection((prev) =>
                prev !== null && connectionAllowed(prev, currentPolicy)
                  ? prev
                  : (availableConnections(engineCatalog, connectionsUnderPolicy(merged, currentPolicy))[0] ?? null),
              );
            }
            if (failed) return; // transient HTTP failure — keep polling until the attempt budget runs out
            const dismissedNow = new Set(storage.getDismissedSeeds());
            if (!stillPending.some((seedId) => !dismissedNow.has(seedId))) stopPoll();
          })
          .catch(() => {
            // Silent — same contract as the initial managed fetch.
          })
          .finally(() => {
            inFlight = false;
            if (attempts >= MANAGED_POLL_MAX_ATTEMPTS) stopPoll();
          });
      }, pollMs);
    };

    let stopRefresh: (() => void) | undefined;

    /*
      A `?connection=` link the first load could not open (selectInitialConnection below). The
      server re-reads its seed file only once its seed cache has expired, so a link for a database
      created moments ago can arrive before that database is listed: a refresh that lists it opens
      it, whenever it runs. A miss counts only one seed-cache lifetime (the first load's cacheHint,
      recorded in initializeConnections) after the first load answered, because a refresh on focus
      or visibilitychange runs at once and the server answers it from the cache that load read.
      Only the first miss after that tells the user. A connection the reader chooses meanwhile
      cancels the link (selectConnection above).
    */
    pendingLinkIdRef.current = null;
    let firstLoadAnsweredAt = 0;
    let firstLoadCacheHint: number | null = null;

    const settlePendingLink = (next: DatabaseConnection[]) => {
      const linkedId = pendingLinkIdRef.current;
      if (linkedId === null) return;
      const linked = connectionsUnderPolicy(next, currentPolicy).find((c) => c.id === linkedId);
      if (linked !== undefined) {
        pendingLinkIdRef.current = null;
        // Listed now but no provider can open it: decided at once by name, as the first load decides it (FND-1).
        const refusal = engineRefusal(engineCatalog, linked.type);
        if (refusal === null) setActiveConnection(linked);
        else refuseUnavailable(linked, refusal.sentence);
        return;
      }
      if (Date.now() < firstLoadAnsweredAt + (firstLoadCacheHint ?? 0)) return;
      pendingLinkIdRef.current = null;
      toast({
        title: "Connection not available",
        description: "The link names a connection that is not available to you, so it was not opened.",
        variant: "destructive",
      });
    };

    /*
      The active connection keeps its object identity while its id is still listed, and the
      refreshed list carries that same object in place of its fresh copy: every way of picking a
      connection (sidebar, mobile list and header, command palette) hands the list's object to
      setActiveConnection, and a new object for the same connection resets the transaction,
      discards edits and re-reads the schema (Studio's connection-change effect). When its id is
      gone, the first remaining connection becomes active and the user is told, once, because
      the next refresh finds the new active connection listed.

      Listed means listed for the user: the policy's view of the new list, the view this hook
      returns, so a connection ALLOW_CUSTOM_CONNECTIONS hides is never kept, chosen or made
      active. The hidden ones stay in the list state, as they do after the first load.

      The active object is kept only while its refreshed record is available. A refresh that lists
      the active id with a type that names no provider (FND-1: the operator changed the type, or a
      Studio without that provider now serves the list) lists the refreshed record, moves to the
      first available connection, and says why in the refusal's own sentence rather than that the
      connection was removed.
    */
    const applyManagedRefresh = (next: DatabaseConnection[]) => {
      const active = activeConnectionRef.current;
      const selectable = availableConnections(engineCatalog, connectionsUnderPolicy(next, currentPolicy));
      const refreshed = active === null ? undefined : next.find((c) => c.id === active.id);
      const refusal = refreshed === undefined ? null : engineRefusal(engineCatalog, refreshed.type);
      setConnections(
        active !== null && refreshed !== undefined && refusal === null
          ? next.map((c) => (c.id === active.id ? active : c))
          : next,
      );
      if (active === null) {
        setActiveConnection((prev) =>
          prev !== null && connectionAllowed(prev, currentPolicy) ? prev : (selectable[0] ?? null),
        );
        return;
      }
      if (selectable.some((c) => c.id === active.id)) return;
      setActiveConnection(selectable[0] ?? null);
      if (refreshed !== undefined && refusal !== null) refuseUnavailable(refreshed, refusal.sentence);
      else toast({ title: "Connection removed", description: `${active.name} is no longer available.` });
    };

    const refreshManaged = async () => {
      const { merged, failed } = await fetchManaged({ quiet: true });
      if (cancelled || failed) return;
      // An empty list is an answer too: the server withdrew every managed entry, and
      // fetchManaged maps it to `merged: null`, so what remains is the user's own list.
      const next = merged ?? storage.getConnections();
      applyManagedRefresh(next);
      settlePendingLink(next);
    };

    /**
     * The first selection of this load, made from the connections the reader will see, the
     * policy's view of `list`: the connection a link names, else the one the reader had open last
     * time, else the first of them.
     *
     * A link naming nothing in that view keeps the default. When the managed list answered, the
     * refreshes decide (settlePendingLink above), because the seed may not be listed yet. When
     * it did not answer, the reader is told that the list could not be loaded, never that the
     * connection is unavailable, which nothing here knows. When the session has ended, the link
     * stays where it is: the session-ended handler has already sent the tab to sign in with this
     * address, link included, as the page to come back to.
     *
     * A miss reads the same whatever its cause: an id that does not exist, a seed the server did
     * not list for this reader's role, and a connection of the user's own that the
     * custom-connections policy hides. The first two read the same on purpose, because telling
     * them apart would tell a reader which seed ids exist for other roles; the third is a
     * connection the server would refuse to open, so it is not one the link may open either.
     */
    const selectInitialConnection = (
      list: DatabaseConnection[],
      { answered, sessionEnded }: { answered: boolean; sessionEnded: boolean },
    ) => {
      const listed = connectionsUnderPolicy(list, currentPolicy);
      const selectable = availableConnections(engineCatalog, listed);
      const linkedId = sessionEnded ? null : takeLinkedConnectionId();
      const linked = linkedId === null ? undefined : listed.find((c) => c.id === linkedId);
      const linkRefusal = linked === undefined ? null : engineRefusal(engineCatalog, linked.type);
      // A link naming a connection the list shows but no provider can open is decided now, by name, and the default
      // selection below applies: waiting for a refresh would only repeat the answer (FND-1).
      if (linked !== undefined && linkRefusal !== null) refuseUnavailable(linked, linkRefusal.sentence);
      if (linked !== undefined && linkRefusal === null) {
        setActiveConnection(linked);
        return;
      }
      if (linkedId !== null && linked === undefined && answered) pendingLinkIdRef.current = linkedId;
      if (linkedId !== null && linked === undefined && !answered) {
        toast({
          title: "Connections not loaded",
          description:
            "The link names a connection, but the connection list could not be loaded, so it was not opened. Reload the page to try again.",
          variant: "destructive",
        });
      }
      const savedId = storage.getActiveConnectionId();
      // The connection the reader had open last time, when no provider can open it, is not replaced or left closed in
      // silence, even when nothing else can be opened. A link naming that same connection has already said so above.
      const savedListed = savedId && savedId !== linkedId ? listed.find((c) => c.id === savedId) : undefined;
      const savedRefusal = savedListed === undefined ? null : engineRefusal(engineCatalog, savedListed.type);
      if (savedListed !== undefined && savedRefusal !== null) refuseUnavailable(savedListed, savedRefusal.sentence);
      if (selectable.length === 0) return;
      const saved = savedId ? selectable.find((c: DatabaseConnection) => c.id === savedId) : null;
      setActiveConnection(saved ?? selectable[0]);
    };

    const initializeConnections = async () => {
      const loadedConnections = storage.getConnections();
      // Read before anything is selected, so the first active connection is one the server opens.
      currentPolicy = await readConnectionPolicy();
      if (cancelled) return;
      setPolicy(currentPolicy);
      setOwnConnections(ownConnectionsKnownOf(currentPolicy));

      // Fetch managed (seed) connections
      let managedMerged = false;
      // Only an initial fetch that ANSWERED starts the refresh, for the reason the catch below
      // gives for the seed poll: where this route does not exist, every refresh would be one
      // more useless request.
      let managedAnswered = false;
      let managedCacheHint: number | null = null;
      let managedSessionEnded = false;
      // An outage under governance starts the refresh too, so the list comes back without a reload.
      let managedUnavailable = false;
      try {
        const { merged, pendingSeeds, failed, cacheHint, sessionEnded, unavailable } = await fetchManaged();
        if (cancelled) return;
        managedAnswered = !failed;
        managedUnavailable = unavailable;
        managedCacheHint = cacheHint;
        managedSessionEnded = sessionEnded;
        firstLoadAnsweredAt = Date.now();
        firstLoadCacheHint = cacheHint;
        if (merged) {
          setConnections(merged);
          managedMerged = true;
          selectInitialConnection(merged, { answered: true, sessionEnded: false });
        }
        startSeedPoll(pendingSeeds);
      } catch {
        // Managed connections are optional — don't break app. Deliberately NO
        // speculative seed poll when this initial fetch fails (rejection here,
        // or failed:true reaching startSeedPoll as empty pendingSeeds): when
        // embedded in libredb-platform this endpoint does not exist, and
        // polling on failure would fire up to 30 useless requests per mount.
        // A transient boot-time failure is rare (this same server just served
        // the page) and self-heals on refresh; the failure tolerance inside
        // the poll only guards the window where a pending seed was actually
        // observed.
      }

      // A load whose managed request threw after it was unmounted selects nothing and says nothing,
      // so a link stays in the address bar for the mount that replaces this one.
      if (cancelled) return;
      if (!managedMerged) {
        setConnections(loadedConnections);
        selectInitialConnection(loadedConnections, { answered: managedAnswered, sessionEnded: managedSessionEnded });
      }

      stopRefresh = startManagedListRefresh({
        answered: managedAnswered,
        unavailable: managedUnavailable,
        cacheHint: managedCacheHint,
        refresh: refreshManaged,
        route: "use-connection-manager",
      });
    };

    initializeConnections().catch((err) => {
      logger.warn("Connection initialization failed", {
        route: "use-connection-manager",
        error: err instanceof Error ? err.message : String(err),
      });
    });

    return () => {
      cancelled = true;
      stopPoll();
      stopRefresh?.();
    };
  }, [storageReady, toast, refuseUnavailable, engineCatalog]);

  // Persist active connection ID
  useEffect(() => {
    activeConnectionRef.current = visibleActive;
    if (visibleActive) {
      storage.setActiveConnectionId(visibleActive.id);
    }
  }, [visibleActive]);

  return {
    connections: visibleConnections,
    setConnections,
    servedSeeds,
    activeConnection: visibleActive,
    setActiveConnection: selectConnection,
    schema,
    schemaError,
    isLoadingSchema,
    fetchSchema,
    /**
     * Whether the active connection is holding its catalog reads back. False with no
     * active connection: there is nothing to defer, not a deferral.
     */
    objectScanDeferred: visibleActive !== null && scanDeferred(visibleActive),
    loadObjects,
    /**
     * Whether the page made the active connection active by itself, at sign-in, on a reload, from a
     * link or as a fallback, and the person has not used it since. While it is, a connection whose
     * provider declares `resumesBilledCompute` reads nothing past its declaration: this hook holds
     * the inventory, and the shell holds the object tree with the same answer. False with no active
     * connection.
     */
    activeAwaitsUse: visibleActive !== null && usedId !== visibleActive.id,
    markActiveUsed,
    activateFallback,
    schemaContext,
    defaultContainer,
    activeCatalog,
    setActiveCatalog,
    /**
     * Whether the server lets this user create, edit or open connections of their own. The shell
     * withholds every control that would make one while it is false.
     */
    customConnections: policy.customConnections,
    /** Whether the server runs under governance, where the list holds the connections granted to this user. */
    governance: policy.governance === true,
    /** What the query log records of each statement under governance; the editor says so when it is `full`. */
    statementCapture: policy.statementCapture,
    /**
     * Whether Agent, Plan and MCP may use a connection this user keeps in the server's storage, and what keeps
     * them off: `pending` until the first policy read settles, `unread` when it could not be read.
     */
    ownConnections,
    /** Whether governance could not serve the granted connections at the last read; the refresh keeps trying. */
    connectionAccessUnavailable,
    /** The built-in samples whose copy failed, each with the reason the sidebar shows; never connections. */
    unavailableSamples,
  };
}
