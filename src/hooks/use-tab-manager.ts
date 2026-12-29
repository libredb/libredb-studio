"use client";

import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import type { DialectRequestColumn, DialectRequestScope } from "@libredb/provider-sdk/calls";
import type { ColumnSchema, DatabaseConnection, QueryTab } from "@/lib/types";
import type { DatabaseObject } from "@/lib/db/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { generateTableQuery, generateSelectQuery, generateCountQuery, objectSegment } from "@/lib/query-generators";
import { rowActionsForKind } from "@/lib/db/object-kinds";
import {
  GeneratorRefusedError,
  requestFunctionNamed,
  requestWrittenOnServer,
  type ServerRequestForm,
} from "@/lib/db/query-generators";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { tabTypeOf } from "@/lib/catalog/editor-facts";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { logger } from "@/lib/logger";
import { newLocalId } from "@/lib/ids";
import { holdsAccountWorkspace, workspaceTabsKey } from "@/lib/storage/local-storage";
import { useStableCallback } from "@/hooks/use-stable-callback";

/**
 * What `generate` answers, or undefined once a toast has said why there is none.
 *
 * One refusal is the user's to read rather than a defect: an engine whose query language or dialect Studio writes no
 * statement in is refused with `GeneratorRefusedError` and Studio's sentence.
 * Thrown out of a click handler, it left the user with no tab and no word; the toast carries the refusal instead, and
 * nothing opens. Any other error is raised.
 */
function generatedOrRefused<Answer>(generate: () => Answer): Answer | undefined {
  try {
    return generate();
  } catch (error) {
    if (!(error instanceof GeneratorRefusedError)) throw error;
    toast.error(error.message);
    return undefined;
  }
}

/**
 * The sentence a tree click and Generate Query are refused with on an engine whose requests its provider package writes
 * on Studio's server, in a shell that hands the tab manager no `writeServerRequest`, and a row action on such an engine
 * in a shell that hands it no `writeServerRowAction`: a fixed sentence, naming nothing.
 */
export const SERVER_REQUEST_UNAVAILABLE_SENTENCE =
  "This workspace cannot open this object: its provider package writes the object's request on Studio's server, which this workspace does not reach.";

/**
 * What the browser states of a request's scope (`DialectRequestScope`): whether the path names one key the key browser
 * opened, and the object's readable pieces where the tree listed some. The connection's read-only mode is not among it:
 * the server reads it from the connection it serves.
 */
export type ServerRequestScope = Omit<DialectRequestScope, "readOnly">;

/**
 * Fetches the request an engine's provider package writes for the object at `path` on a server: the tree click's
 * (`table`), Generate Query's (`select`) or Generate Count Query's (`count`), written from the path, `columns`, the object's columns as the tree holds
 * them (the key browser's own for a key, an empty list where the tree holds none), of which only each column's name and
 * type reach the package, and `scope`, whether the path names one key the key browser opened and the object's readable
 * pieces where the tree listed some. Rejects with a sentence the user reads where it was refused.
 */
export type ServerRequestWriter = (
  form: ServerRequestForm,
  path: readonly string[],
  columns: readonly DialectRequestColumn[],
  scope: ServerRequestScope,
) => Promise<string>;

/**
 * Fetches the request an engine's provider package writes on a server for the row action `action.id` on the object at
 * `path`, whose kind is `action.kind`: the action and the kind as the row menu read them from the engine's object
 * model, which the server checks against that model before the package is called. Rejects with a sentence the user
 * reads where it was refused.
 */
export type ServerRowActionWriter = (
  path: readonly string[],
  action: { readonly id: string; readonly kind: string },
) => Promise<string>;

/** The scope of a tree click and Generate Query, whose path names the object the tree drew and no single key. */
const NO_KEY: ServerRequestScope = Object.freeze({ namesKey: false });

/** The scope of a key the key browser opened, whose path names that one key. */
const ONE_KEY: ServerRequestScope = Object.freeze({ namesKey: true });

/**
 * `scope` with the readable pieces of the schema entry `table` where the tree listed some (`DetailedObject.readRanges`),
 * and with no such member where it listed none or the browser holds no entry for the object, so the package reads
 * every piece as readable then.
 */
function withReadRanges(scope: ServerRequestScope, table: DetailedObject | undefined): ServerRequestScope {
  return table?.readRanges === undefined ? scope : Object.freeze({ ...scope, readRanges: table.readRanges });
}

/** A tab `closeTab` removed, where it sat, and the workspace it sat in, so its Undo can put it back (#747). */
interface ClosedTab {
  tab: QueryTab;
  index: number;
  /** The tab to its right when it closed, or null when it was last: the anchor that survives other closes. */
  nextTabId: string | null;
  workspaceKey: string;
}

/**
 * How many rows a tree click asks for (#816).
 *
 * It used to be written into the generated statement — `LIMIT 50`, `FETCH FIRST 50 ROWS
 * ONLY`, `SELECT TOP 50` — and that is exactly what disengaged pagination: a statement
 * carrying its own bound is returned untouched by the limiter, which drops the requested
 * offset with it, so the page after the first was the first again. Carried as an
 * EXECUTION OPTION instead, the preview cap is a bound this layer applied and can
 * advance, and a `LIMIT n` in the editor means only what the user meant by it.
 *
 * It matches the "Select Top 50" label in `ProviderLabels.selectAction`.
 */
export const PREVIEW_PAGE_SIZE = 50;

/**
 * How a shell runs the statement a tree click just opened.
 *
 * Wider than the two arguments this used to take, because the page size now travels
 * beside the query rather than inside it. Both shells satisfy it with their own
 * `executeQuery` — `useQueryExecution` in `Studio.tsx`, `useQueryAdapter` in
 * `StudioWorkspace.tsx` — and the embedded one forwards the options to its host's
 * `onQueryExecute`, which has always accepted them (`src/workspace/types.ts`).
 */
export type RunTabStatement = (query: string, tabId: string, isExplain?: boolean, options?: { limit?: number }) => void;

/** The tab on screen until a workspace is loaded, and for good where workspaces are not kept. */
const DEFAULT_TAB: QueryTab = {
  id: "default",
  name: "Query 1",
  query: "",
  result: null,
  isExecuting: false,
  type: "sql",
};

/** The tab a Source read is mounted in: an ADDRESS, an empty query and no result (#789). */
function sourceTab(id: string, object: DatabaseObject): QueryTab {
  return {
    id,
    // The QUALIFIED path and not the object's label: two containers may hold a routine of the
    // same name, and the tab strip is the only place a reader can tell two open Source tabs
    // apart.
    name: `Source: ${objectPathLabel(object.path)}`,
    query: "",
    result: null,
    isExecuting: false,
    type: "sql",
    source: { path: object.path, kind: object.kind },
  };
}

interface PersistedTabState {
  id: string;
  name: string;
  query: string;
  type: QueryTab["type"];
  /**
   * A Source tab's ADDRESS, and never one character of its definition (#789 Phase 2).
   *
   * `SourceTabState` also carries the document, the failure sentence, the active part and the
   * read token; none of the four is written here, and the reason is arithmetic rather than
   * taste. This record is one `JSON.stringify` of the WHOLE workspace, written by the
   * `setItem` below with no `try`/`catch` around it, against an origin quota of about 5 MiB
   * that ten other collections in this application already share. A definition the user did
   * not type is unbounded from the shell's point of view - the route bounds one part at a
   * million characters - so persisting it is a `QuotaExceededError` waiting for a large enough
   * object, and the symptom would not be a broken Source tab: an uncaught throw in that timer
   * stops tab persistence for EVERYTHING.
   *
   * So a restored Source tab carries the address alone and RE-READS, which costs one request
   * per restored tab and is the same read the tab issued when it was opened. The viewer
   * already treats "no document and no failure" as its cue to read, so nothing else is needed
   * to make it happen.
   */
  source?: { path: readonly string[]; kind: string };
  /**
   * The numbered database a key tab belongs to, and the one extra field here that costs
   * nothing to keep (the #1095 review).
   *
   * It is one small INTEGER that only the engine's own database list can produce and nothing
   * in the shell can grow, so it is not the unbounded payload the `source` docblock above
   * refuses: that refusal exists so a large object cannot exhaust the origin quota this record
   * shares, and no input makes this number large. Dropping the field, on the other hand, puts
   * the reviewer's `(nil)` back in a form nobody would notice: the statement that reads the key
   * cannot name its database, so a restored key tab with no override silently runs against the
   * session's database and answers the same `(nil)` a fresh activation used to.
   *
   * ABSENT AND ABSENT ALONE, which is why this key is written only for a tab that has one and
   * restored only when the stored value is a number. `0` is a database somebody walked and is
   * persisted as one; an ordinary tab's record is the record it has always been, so nothing
   * downstream can read a `0`, a `null` or a string as an override that was never there.
   *
   * THE EMBEDDED SHELL CANNOT MINT ONE, and that is why nothing in `use-query-adapter` reads
   * this field. Its host callback is keyed by connection id and takes no per-run database, and
   * the key panel, the only surface that walks one database, is withheld from that shell by
   * `Sidebar`'s `objectSource` gate, added by the same commit that added
   * `QueryTab.databaseOverride`. A tab in the embedded shell therefore never carries an
   * override to honour, and persisting this field does not hand the embedded path a value it
   * must act on.
   */
  databaseOverride?: number;
}

/**
 * Is what came back out of `JSON.parse` an ADDRESS, rather than something shaped like one?
 *
 * This is the first persisted field anything DEREFERENCES, and that is the whole reason it
 * needs a check the other four do not (#789 Phase 2, round 1 finding 2). `id`, `name`,
 * `query` and `type` are strings that get rendered; a truncated or hand-edited one is a wrong
 * label. `source` is branched on by the editor pane and its `path` is read by the viewer's
 * `pathKey(path)` on the first line of its body, so a record carrying `source: {}` renders a
 * pane that throws "undefined is not an object (evaluating 'path.join')". MEASURED before this
 * function existed: that throw happens during a mount rather than inside the LOAD effect's
 * `try`, nothing here catches it, there is no error boundary around the pane, and the whole
 * shell white-screens with the reader unable to reach the tab strip to close the tab.
 *
 * `source: null` was survivable only by accident: it threw on `tab.source.path` INSIDE the
 * effect's `try`, so the fallback ran and every other tab in the workspace was lost with it.
 * Both shapes are now dropped key by key, so a bad address costs its own tab's source arm and
 * nothing else. An unreadable stored value is not a state to recover into: the entry says the
 * tab is a Source tab and cannot say for which object, and the honest answer is the ordinary
 * empty tab the record's other four fields already describe.
 *
 * The elements of `path` are deliberately NOT walked. A non-string segment reaches the route,
 * which validates the whole request shape server-side and answers its own sentence, and the
 * viewer renders that sentence: one refusal in the pane beats a second vocabulary here.
 */
function isStoredSourceAddress(value: unknown): value is { path: readonly string[]; kind: string } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { path?: unknown; kind?: unknown };
  return Array.isArray(candidate.path) && typeof candidate.kind === "string";
}

interface PersistedWorkspaceState {
  activeTabId: string;
  tabs: PersistedTabState[];
}

/** The tabs of a connection, or of a page with none open, and which of them is in front. */
interface Workspace {
  tabs: QueryTab[];
  activeTabId: string;
}

/** A workspace as a page begins with it, and whether the storage held one at all. */
interface StoredWorkspace extends Workspace {
  held: boolean;
}

const NO_CONNECTION_KEY = workspaceTabsKey(null);

/**
 * The id of the Source tab of the object at `address`, of which a workspace holds one at most.
 *
 * ENCODED, and that is not decoration. Every tab id somebody mints in this shell is random
 * alphanumeric, and `StudioTabBar` moves focus with
 * `querySelector('[role="tab"][data-tab-id="<id>"]')`, so putting an object NAME inside
 * an id puts it inside a CSS selector. MEASURED: a routine segment carrying its signature,
 * `"char"(integer)`, made that selector invalid and the arrow key threw a DOMException
 * that took the whole strip down. `encodeURIComponent` leaves only characters an
 * attribute selector accepts, and it is applied to each part separately so that no two
 * can run together: an encoded part cannot contain the separator.
 */
function sourceTabId(workspaceKey: string, address: { path: readonly string[]; kind: string }): string {
  return ["source", workspaceKey, address.kind, pathKey(address.path)].map(encodeURIComponent).join(":");
}

/**
 * The id a stored tab has on this page. No id stands in two workspaces: a run finds the tab for its answer by the id
 * alone, and the editor keeps one undo history per id, so the rows and the text of one connection would come up on
 * another.
 *
 * - The tabs of a page with no connection open get new ids each time they are loaded. They go along to whichever
 *   connection opens, and two browser tabs can take the same stored ones to two connections.
 * - A Source tab has the id of its address.
 * - The tab a connection's workspace begins with, `default` in what earlier versions stored of any connection, has the
 *   connection's. It is derived and not random, so that a running statement finds it for whoever leaves the connection
 *   before its tabs were stored and comes back.
 * - Every other tab was given a random id as it was opened, and keeps it.
 */
function loadedTabId(workspaceKey: string, tab: Pick<PersistedTabState, "id" | "source">): string {
  if (workspaceKey === NO_CONNECTION_KEY) return newLocalId();
  if (isStoredSourceAddress(tab.source)) return sourceTabId(workspaceKey, tab.source);
  return tab.id === DEFAULT_TAB.id ? `first:${encodeURIComponent(workspaceKey)}` : tab.id;
}

/** A workspace nobody has written in. */
function blankWorkspace(workspaceKey: string): Workspace {
  const id = loadedTabId(workspaceKey, DEFAULT_TAB);
  return { tabs: [{ ...DEFAULT_TAB, id }], activeTabId: id };
}

/** What `storage` holds of a workspace: a blank one where it holds nothing, or nothing that can be read. */
function storedWorkspace(storage: Storage, workspaceKey: string): StoredWorkspace {
  let held = false;
  try {
    const raw = storage.getItem(workspaceKey);
    held = raw !== null;
    if (!raw) return { ...blankWorkspace(workspaceKey), held };

    const parsed = JSON.parse(raw) as PersistedWorkspaceState;
    if (!parsed || !Array.isArray(parsed.tabs) || parsed.tabs.length === 0) {
      return { ...blankWorkspace(workspaceKey), held };
    }

    const tabs: QueryTab[] = parsed.tabs.map((tab) => ({
      id: loadedTabId(workspaceKey, tab),
      name: tab.name,
      query: tab.query,
      type: tab.type,
      result: null,
      isExecuting: false,
      // The address only, and an absent OR malformed key stays absent: every record written
      // before this field existed is a tab that is not a Source tab, and there is no
      // migration because "no source" is exactly what those records mean. The three
      // read-state fields are deliberately not restored, so the viewer issues the read
      // (#789). See `isStoredSourceAddress` for why this one field is checked and the other
      // four are not.
      ...(isStoredSourceAddress(tab.source) ? { source: { path: tab.source.path, kind: tab.source.kind } } : {}),
      // The same spread-not-write rule as the factory that mints a key tab, and the same
      // reason: `undefined` is not database `0`, it is the absence of an override, so a
      // restored ordinary tab comes back without the key at all. The check is a `typeof`
      // against `"number"` and deliberately no heavier: a stored `true` is a hand-edited
      // record rather than the record this hook writes, and refusing it costs that tab an
      // override instead of sending a database nobody walked. See `PersistedTabState`.
      ...(typeof tab.databaseOverride === "number" ? { databaseOverride: tab.databaseOverride } : {}),
    }));
    const inFront = parsed.tabs.findIndex((tab) => tab.id === parsed.activeTabId);
    return { tabs, activeTabId: tabs[Math.max(inFront, 0)].id, held };
  } catch (error) {
    logger.warn("Failed to restore workspace tabs; falling back to a single empty tab", {
      route: "use-tab-manager",
      error: error instanceof Error ? error.message : String(error),
    });
    return { ...blankWorkspace(workspaceKey), held };
  }
}

/** The text a workspace is stored as. */
function workspaceText({ tabs, activeTabId }: Workspace): string {
  const persisted: PersistedWorkspaceState = {
    activeTabId,
    tabs: tabs.map((tab) => ({
      id: tab.id,
      name: tab.name,
      query: tab.query,
      type: tab.type,
      // Two fields of `SourceTabState` and never the other four: see `PersistedTabState`.
      ...(tab.source === undefined ? {} : { source: { path: tab.source.path, kind: tab.source.kind } }),
      // Spread for the same reason the restore spreads: an ordinary tab's record must
      // not grow a `databaseOverride` key, because a stored `undefined` reads back as
      // "the connection's own database" by accident rather than by the type saying so.
      ...(tab.databaseOverride === undefined ? {} : { databaseOverride: tab.databaseOverride }),
    })),
  };
  return JSON.stringify(persisted);
}

/** Whether `tab` is the one a workspace begins with and nobody has written in it or named it. */
function isUntouched(tab: QueryTab): boolean {
  return tab.name === DEFAULT_TAB.name && /^\s*$/.test(tab.query);
}

/**
 * The workspace of a connection that opens over `shown`, the tabs of a page with none open: what was written there
 * belongs to it from then on. Answers `stored` itself where nothing was.
 *
 * The written tabs stand after those the connection has of its own, which `stored` holds, or take the place of its
 * untouched one, and the tab in front stays there. A tab that only has its number for a name is numbered by its new
 * place.
 */
function openedOver(stored: Workspace, shown: Workspace): Workspace {
  const written = shown.tabs.filter((tab) => !isUntouched(tab));
  if (written.length === 0) return stored;
  if (stored.tabs.every(isUntouched)) return shown;

  const tabs = [
    ...stored.tabs,
    ...written.map((tab, index) =>
      /^Query \d+$/.test(tab.name) ? { ...tab, name: `Query ${stored.tabs.length + index + 1}` } : tab,
    ),
  ];
  const isWritten = written.some((tab) => tab.id === shown.activeTabId);
  return { tabs, activeTabId: isWritten ? shown.activeTabId : stored.activeTabId };
}

interface UseTabManagerParams {
  activeConnection: DatabaseConnection | null;
  metadata: ProviderMetadata | null;
  schema: readonly DetailedObject[];
  persistWorkspace?: boolean;
  /**
   * What fetches the request of an engine whose dialect row names request functions (`requestWrittenOnServer`), whose
   * text its provider package writes on a server: the standalone shell's fetch of `POST /api/db/objects/request` for the
   * active connection, and the embedded workspace's ask of its host's `writeObjectRequest` (src/workspace/types.ts),
   * which the host's server answers with the library's providers entry. Absent where the shell reaches no such server,
   * and then a tree click, Generate Query and Generate Count Query on such an engine are refused with
   * `SERVER_REQUEST_UNAVAILABLE_SENTENCE`. Every other engine's text is written in
   * the browser and never asks it.
   */
  writeServerRequest?: ServerRequestWriter;
  /**
   * What fetches the request of a row action on an engine whose dialect row names request functions, whose text its
   * provider package writes on a server: the standalone shell's fetch of `POST /api/db/objects/request`'s `rowAction`
   * form for the active connection, and the embedded workspace's ask of its host's `writeObjectRequest` with the
   * `rowAction` input (src/workspace/types.ts). Absent where the shell reaches no such server, and then such an
   * engine's row action is refused with `SERVER_REQUEST_UNAVAILABLE_SENTENCE`. No other engine has a row action
   * written: admission refuses one declaring row actions with no function to write them, so a row action of another
   * engine raises before it is asked (`openRowActionTab`).
   */
  writeServerRowAction?: ServerRowActionWriter;
}

export function useTabManager({
  activeConnection,
  metadata,
  schema,
  persistWorkspace,
  writeServerRequest,
  writeServerRowAction,
}: UseTabManagerParams) {
  const [tabs, setTabs] = useState<QueryTab[]>([DEFAULT_TAB]);
  const [activeTabId, setActiveTabId] = useState<string>("default");
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabName, setEditingTabName] = useState("");
  const [isWorkspaceHydrated, setIsWorkspaceHydrated] = useState(false);
  // The key of the workspace `tabs` were loaded from, or null while none was. The LOAD EFFECT sets it in the same pass as
  // the tabs, so it lags behind `workspaceKey` in the render right after a connection switch, which still holds the old
  // tabs.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  // The active connection's served engine, whose catalog entry types every tab opened here.
  const engineCatalog = useEngineCatalog();
  const activeEngine = useMemo(
    () => (activeConnection === null ? null : servedEngine(engineCatalog, activeConnection.type)),
    [engineCatalog, activeConnection],
  );
  const workspaceKey = useMemo(() => workspaceTabsKey(activeConnection?.id ?? null), [activeConnection?.id]);
  const shouldPersistWorkspace = persistWorkspace ?? process.env.NODE_ENV !== "test";

  const currentTab = tabs.find((t) => t.id === activeTabId) || tabs[0];

  // The active connection's id as of the last commit, read when a server's request arrives: an answer written for a
  // connection that is no longer active opens nothing.
  const activeConnectionId = useRef(activeConnection?.id);
  useEffect(() => {
    activeConnectionId.current = activeConnection?.id;
  }, [activeConnection?.id]);

  /**
   * Asks the shell's writer for `form`'s request of the object at `path` and its `columns`, once per scope of `scopes`,
   * and hands `open` the texts in that order once every one arrived, only while the connection that asked is still the
   * active one. A refusal of any one is toasted in the writer's sentence and opens nothing; with no writer, the click is
   * refused with `SERVER_REQUEST_UNAVAILABLE_SENTENCE`. Answers the promise that settles once the answers are handled,
   * or `undefined` where nothing was asked.
   */
  const fetchServerRequest = useCallback(
    (
      form: ServerRequestForm,
      path: readonly string[],
      columns: readonly DialectRequestColumn[],
      scopes: readonly ServerRequestScope[],
      open: (texts: readonly string[]) => void,
    ): Promise<void> | undefined => {
      if (writeServerRequest === undefined) {
        toast.error(SERVER_REQUEST_UNAVAILABLE_SENTENCE);
        return undefined;
      }
      const askedFor = activeConnection?.id;
      return Promise.all(scopes.map((scope) => writeServerRequest(form, path, columns, scope))).then(
        (texts) => {
          if (activeConnectionId.current === askedFor) open(texts);
        },
        (error: unknown) => {
          if (!(error instanceof Error)) throw error;
          toast.error(error.message);
        },
      );
    },
    [activeConnection?.id, writeServerRequest],
  );

  /*
   * The tree clicks whose request the server is still writing, by connection, path and database override. A data tab
   * is found and focused only once it exists, and a server-written one exists only when the answer arrives, so a second
   * activation in between would ask again, open a second identical tab and run the request twice. It asks nothing
   * instead; the key leaves the set when the answer is handled or refused, so a later click asks again.
   */
  const tableRequestsInFlight = useRef(new Set<string>());

  /*
   * The row activations whose request the server is still writing, by connection, path and action, for the reason of
   * `tableRequestsInFlight`: an activation's tab is found and focused only once it exists. A menu press is not held
   * here, since each press opens and runs a tab of its own.
   */
  const rowActivationsInFlight = useRef(new Set<string>());

  // What this page last loaded from under `loadedKey`, or stored there: the text of the workspace, a blank one where
  // none could be read, and whether the storage held one at all.
  const lastStored = useRef({ text: "", held: false });

  /** Store the tabs on screen under the key they were loaded from. */
  const storeTabs = useStableCallback((storage: Storage) => {
    // A copy another tab has handed to a different account is not this page's to write.
    if (loadedKey === null || !holdsAccountWorkspace(storage)) return;
    const text = workspaceText({ tabs, activeTabId });
    storage.setItem(loadedKey, text);
    lastStored.current = { text, held: true };
  });

  /**
   * Store at once what the SAVE EFFECT still waits to store: the connection or the page is being left. A workspace that
   * was stored and is gone was removed since, as with its connection or at a sign-out, and is not brought back.
   */
  const storeUnstoredTabs = useStableCallback(() => {
    const { text, held } = lastStored.current;
    if (loadedKey === null || text === workspaceText({ tabs, activeTabId })) return;
    try {
      const storage = globalThis.localStorage;
      if (!held || storage.getItem(loadedKey) !== null) storeTabs(storage);
    } catch (error) {
      logger.warn("Failed to store the last change of the tabs before they were left", {
        route: "use-tab-manager",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const loadWorkspace = useStableCallback((storage: Storage) => {
    // React runs a layout effect again when it shows a page again that it had hidden, with these tabs still on it.
    if (loadedKey === workspaceKey) return;

    const stored = storedWorkspace(storage, workspaceKey);
    const workspace = loadedKey === NO_CONNECTION_KEY ? openedOver(stored, { tabs, activeTabId }) : stored;

    setTabs(workspace.tabs);
    setActiveTabId(workspace.activeTabId);
    setLoadedKey(workspaceKey);
    lastStored.current = { text: workspaceText(stored), held: stored.held };

    // What went along is stored with the connection at once, and only then no longer without one: a page that closes now
    // loses nothing, and the next one does not bring the same tabs again.
    if (workspace === stored || !holdsAccountWorkspace(storage)) return;
    try {
      const text = workspaceText(workspace);
      storage.setItem(workspaceKey, text);
      lastStored.current = { text, held: true };
      storage.removeItem(NO_CONNECTION_KEY);
    } catch (error) {
      logger.warn("Failed to store the tabs written before the connection opened; they stay stored without one", {
        route: "use-tab-manager",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // LOAD EFFECT: restore tabs from localStorage on connection switch. In a LAYOUT effect, so that no keystroke falls
  // between the switch and the tabs that belong to it: a connection can open while somebody types.
  useLayoutEffect(() => {
    // Deliberate: this flag has no derivable value during render (it exists purely to gate
    // the SAVE EFFECT below from writing back a load in progress), so there is no "don't use
    // an effect" alternative here — it is intentionally the reset half of a two-effect
    // load/ready handshake, not state that could be computed instead of set.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setIsWorkspaceHydrated(false);
    if (!shouldPersistWorkspace) return;

    const storage = typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : null;
    if (storage) {
      storeUnstoredTabs();
      loadWorkspace(storage);
    }
    // NOTE: hydration flag stays false — set by ready effect below.
  }, [workspaceKey, shouldPersistWorkspace, storeUnstoredTabs, loadWorkspace]);

  // READY EFFECT — flips the flag on the first render after the LOAD EFFECT reset it
  useEffect(() => {
    if (!shouldPersistWorkspace || isWorkspaceHydrated) return;
    // Deliberate: this is the flip half of the same handshake as the LOAD EFFECT's reset
    // above — it must run in an effect because it depends on that reset having already
    // committed. The flag is the only trigger it needs: the LOAD EFFECT is the sole writer
    // of `tabs`/`activeTabId` on a connection switch and it resets the flag in the same
    // pass, so every render in which this effect has work to do is already a render in
    // which `isWorkspaceHydrated` changed. Listing the tabs here only re-ran the guard.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setIsWorkspaceHydrated(true);
  }, [shouldPersistWorkspace, isWorkspaceHydrated]);

  // SAVE EFFECT — debounced write to localStorage (500ms)
  useEffect(() => {
    if (!shouldPersistWorkspace) return;
    const storage = typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : null;
    if (!isWorkspaceHydrated || !storage) return;

    const timer = setTimeout(() => storeTabs(storage), 500);

    return () => clearTimeout(timer);
  }, [tabs, activeTabId, workspaceKey, shouldPersistWorkspace, isWorkspaceHydrated, storeTabs]);

  // LEAVE EFFECT: the page is closed or loaded again (`pagehide`), or another page of the application takes its place
  // (the cleanup). The LOAD EFFECT does the same for a connection that is left.
  useEffect(() => {
    window.addEventListener("pagehide", storeUnstoredTabs);
    return () => {
      window.removeEventListener("pagehide", storeUnstoredTabs);
      storeUnstoredTabs();
    };
  }, [storeUnstoredTabs]);

  const updateTabById = useCallback((tabId: string, updates: Partial<QueryTab>) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, ...updates } : t)));
  }, []);

  const updateCurrentTab = useCallback(
    (updates: Partial<QueryTab>) => {
      updateTabById(activeTabId, updates);
    },
    [activeTabId, updateTabById],
  );

  /** Open a new active tab that holds `query`. Nothing is run. */
  const openQueryTab = useCallback(
    (query: string) => {
      const newId = newLocalId();
      setTabs((prev) => [
        ...prev,
        {
          id: newId,
          name: `Query ${prev.length + 1}`,
          query,
          result: null,
          isExecuting: false,
          type: tabTypeOf(activeEngine),
        },
      ]);
      setActiveTabId(newId);
    },
    [activeEngine],
  );

  const addTab = useCallback(() => openQueryTab(""), [openQueryTab]);

  /*
   * The Undo toasts still on screen, and the workspace the hook is showing (#747).
   *
   * Each toast closes over the tab it names rather than sharing one "last closed" slot: sonner
   * keeps several toasts up at once, so a shared slot let the Undo under `Closed "Query 1"`
   * restore Query 2. A closed tab belongs to the workspace it was closed in, so a connection
   * switch dismisses the outstanding toasts, and a click that lands during the dismissal is
   * checked against the workspace key: restored into another connection, the tab would be
   * stored with that one.
   */
  const undoToastIdsRef = useRef<Array<string | number>>([]);
  const workspaceKeyRef = useRef(workspaceKey);
  useEffect(() => {
    workspaceKeyRef.current = workspaceKey;
    for (const id of undoToastIdsRef.current) toast.dismiss(id);
    undoToastIdsRef.current = [];
  }, [workspaceKey]);

  const reopenClosedTab = useCallback((closed: ClosedTab) => {
    if (closed.workspaceKey !== workspaceKeyRef.current) return;
    setTabs((prev) => {
      // A tab id is unique in a workspace. It is already present when this Undo was clicked
      // before, or when a Source tab, whose id is derived from its address, was opened again.
      if (prev.some((t) => t.id === closed.tab.id)) return prev;
      // Back before its right-hand neighbour when that tab is still open. The index alone is
      // stale as soon as another tab to its left closes too, which is the ordinary way to tidy up.
      const anchor = closed.nextTabId === null ? -1 : prev.findIndex((t) => t.id === closed.nextTabId);
      const next = [...prev];
      next.splice(anchor === -1 ? Math.min(closed.index, next.length) : anchor, 0, closed.tab);
      return next;
    });
    setActiveTabId(closed.tab.id);
  }, []);

  // One identity for the strip, whose memoized bar must not re-render on a keystroke (X5):
  // the handler reads `tabs` and `activeTabId`, both of which change with the query on
  // every keystroke, so a plain `useCallback` would mint a new function each time.
  //
  // Answers whether the tab closed, so the shell can stop the run the tab started (SF-023): a closed tab leaves no
  // Stop button behind, and its statement used to run on, billed, until the browser closed. The Undo snapshot is
  // therefore never a running tab; Undo brings back the tab's text, not a spinner nothing would clear.
  const closeTab = useStableCallback((id: string, e: React.MouseEvent): boolean => {
    e.stopPropagation();
    if (tabs.length === 1) return false;
    const index = tabs.findIndex((t) => t.id === id);
    if (index === -1) return false;
    const closed: ClosedTab = {
      tab: { ...tabs[index], isExecuting: false, isLoadingMore: false },
      index,
      nextTabId: tabs[index + 1]?.id ?? null,
      workspaceKey,
    };

    // The last-tab guard is evaluated again inside the updater, against the state actually
    // being written: two closes batched into one commit both pass the check above.
    setTabs((prev) => (prev.length === 1 ? prev : prev.filter((t) => t.id !== id)));
    if (activeTabId === id) {
      const remaining = tabs.filter((t) => t.id !== id);
      setActiveTabId(remaining[remaining.length - 1].id);
    }

    const toastId = toast(`Closed "${closed.tab.name}"`, {
      action: { label: "Undo", onClick: () => reopenClosedTab(closed) },
    });
    undoToastIdsRef.current.push(toastId);
    return true;
  });

  /**
   * Open a tab holding the statement for one object and RUN it, or focus the one already open
   * for that object, on this connection, while its statement is unedited. A focused tab whose
   * last run failed is run again, in place. Takes the object's PATH and nothing else (#789).
   *
   * The path is the address and the name is only a label (standing ruling 2), so the
   * lookup that finds this object's columns joins on the path, segment by segment, the
   * same key `describeObjects` joins on. It used to compare `t.name === tableName`, which
   * both missed an object outside the session default container and could match the wrong
   * one where two containers hold the same name.
   *
   * The tab is still named after the object's own segment, which is what it was named
   * before: a tab reading `customers` over a statement that says `app.customers` is the
   * label doing its job.
   *
   * Takes executeQuery as a callback param to avoid a circular dependency.
   */
  const handleTableClick = useCallback(
    (
      path: readonly string[],
      executeQueryFn: RunTabStatement,
      /**
       * Columns to generate from, for an object the schema cache does NOT hold.
       *
       * A key-value engine's generator is type-aware and reads a key's type off a `type` column (#427), which
       * the schema carries for a prefix GROUP and cannot for one key: a key is not a schema node. The
       * key browser knows the type already — the server sends each key's type with the page it
       * arrived in — so it hands it over. The alternative is worse than one more parameter: the
       * generator would fall back to asking `TYPE`, and the editor would open on a command that only
       * reports the type of the value nobody has read yet.
       */
      columnsOverride?: readonly ColumnSchema[],
      /**
       * The numbered database this tab belongs to, for a caller that knows the object came from one
       * that is not the connection's own.
       *
       * The key browser is the only such caller: it walks ONE numbered database and every key is a
       * key OF that one, which is a fact the statement reading it cannot carry (the engine has no
       * database-qualified key syntax) and the schema cache cannot answer (see `QueryTab`). Absent
       * means the ordinary activation, whose tab reaches whatever database the connection names.
       */
      databaseOverride?: number,
      /**
       * The path names one key and never a prefix group, for the key browser, whose keys can be named
       * like the group the tree draws (`cache:*`). Where it changes the statement it reaches the generator
       * as `GeneratorScope.namesKey`, or a package's request function as `DialectRequestScope.namesKey`, and
       * the tab's origin, so the group's tab never captures the key's activation, or the reverse; elsewhere
       * it is dropped, and the key shares the tree's tab.
       */
      namesKey?: boolean,
    ) => {
      const key = pathKey(path);
      const capabilities = metadata?.capabilities;
      const tableName = objectSegment(path);
      // Look the object up exactly as handleGenerateSelect does: a key-value generator is
      // type-aware, and the sampled key type lives on the schema node's `type` column (#427).
      const table = schema.find((t) => pathKey(t.path) === key);
      const columns = columnsOverride ?? table?.columns ?? [];
      const generate = (marked: boolean) =>
        capabilities
          ? generateTableQuery(path, activeEngine ?? undefined, capabilities, columns, marked ? { namesKey: true } : {})
          : `SELECT * FROM ${path.join(".")};`;
      /*
       * The mark counts only where it changes the statement, which is a key spelled like a prefix group
       * (`cache:*`). Every other key the key browser opens reads the same with or without it, so it shares
       * the tree's tab, and a tab saved before the mark existed, instead of opening a second one. An
       * engine whose package writes its requests on the server answers both texts only once the server
       * wrote them, so its key's mark is read then (`keyOnServer`, below).
       */
      const onServer = requestWrittenOnServer(activeEngine ?? undefined);
      const keyOnServer = namesKey === true && onServer;
      const marked =
        namesKey === true && !onServer ? generatedOrRefused(() => generate(true) !== generate(false)) : false;
      if (marked === undefined) return;
      /*
       * A data tab already open for this object, on this connection, in this database, and still
       * on the statement it was opened with, is FOCUSED and not run again: the rule
       * `openSourceTab` keeps for a Source tab. Measured before this, three activations of one
       * table left three identical tabs and three reads, and clicking twice did what pressing
       * Space twice does.
       *
       * The connection is part of the match because two connections can hold the same path, and
       * a tab opened on one can outlive the switch to another where storage is unavailable: the
       * load effect then returns before it resets the tabs.
       *
       * A matched tab whose last run FAILED is run again, in that tab. It holds no rows to keep,
       * only the error, and activating the object is the reader asking for its data.
       *
       * The query comparison is what keeps the reader's work out of reach. A tab whose
       * statement has been edited is never captured, so the activation opens a fresh one.
       *
       * Read from the committed `tabs`, as `openSourceTab` reads it. Two activations inside one
       * React batch both miss and both open, which no gesture reaches: separate DOM events flush
       * between them. The id is not derived from the address the way a Source tab's is, because
       * an edited tab and a fresh one for the same object must be able to stand side by side.
       */
      const focused = (marked: boolean): boolean => {
        const open = tabs.find(
          (tab) =>
            tab.origin !== undefined &&
            tab.origin.connectionId === activeConnection?.id &&
            pathKey(tab.origin.path) === key &&
            tab.origin.databaseOverride === databaseOverride &&
            (tab.origin.namesKey === true) === marked &&
            tab.origin.rowAction === undefined &&
            tab.query === tab.origin.query,
        );
        if (open === undefined) return false;
        setActiveTabId(open.id);
        if (open.runError !== undefined) {
          // The same call, options and deferral as the fresh tab's run below.
          setTimeout(() => executeQueryFn(open.query, open.id, false, { limit: PREVIEW_PAGE_SIZE }), 100);
        }
        return true;
      };
      // A server-written key's mark is known only once the server answered, so its tab is looked for then.
      if (!keyOnServer && focused(marked)) return;

      const openTab = (newQuery: string, marked: boolean) => {
        const newId = newLocalId();
        const newTab: QueryTab = {
          id: newId,
          name: tableName,
          query: newQuery,
          result: null,
          isExecuting: false,
          type: tabTypeOf(activeEngine),
          // Spread rather than written, so an ordinary activation's tab is the record it has always
          // been: absent means "the connection's own database" and a key of `undefined` is not that.
          ...(databaseOverride === undefined ? {} : { databaseOverride }),
          // Written with the same spread rule, so the origin says "no override" by absence too.
          origin: {
            path,
            ...(activeConnection === null ? {} : { connectionId: activeConnection.id }),
            ...(databaseOverride === undefined ? {} : { databaseOverride }),
            ...(marked ? { namesKey: true as const } : {}),
            query: newQuery,
          },
        };
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newId);
        // The preview cap travels HERE and not in `newQuery`. `isExplain` is false
        // explicitly because the options are the fourth argument, and a tree click is a
        // results run.
        setTimeout(() => executeQueryFn(newQuery, newId, false, { limit: PREVIEW_PAGE_SIZE }), 100);
      };

      /*
       * The package's request, fetched from the server, runs through the same run path as any other tab's text. A key
       * the key browser opened is asked for twice, as that key and as the object the tree drew, and is marked where the
       * two texts differ, the rule above: the key's text opens or is focused under that mark, in the committed `tabs`
       * this activation read.
       */
      if (onServer) {
        const inFlight = JSON.stringify([activeConnection?.id ?? null, key, databaseOverride ?? null, keyOnServer]);
        if (tableRequestsInFlight.current.has(inFlight)) return;
        const asked = keyOnServer
          ? fetchServerRequest(
              "table",
              path,
              columns,
              [withReadRanges(ONE_KEY, table), withReadRanges(NO_KEY, table)],
              ([keyText, objectText]) => {
                const keyMarked = keyText !== objectText;
                if (!focused(keyMarked)) openTab(keyText as string, keyMarked);
              },
            )
          : fetchServerRequest("table", path, columns, [withReadRanges(NO_KEY, table)], ([text]) =>
              openTab(text as string, false),
            );
        if (asked === undefined) return;
        tableRequestsInFlight.current.add(inFlight);
        void asked.finally(() => tableRequestsInFlight.current.delete(inFlight));
        return;
      }
      const newQuery = generatedOrRefused(() => generate(marked));
      if (newQuery === undefined) return;
      openTab(newQuery, marked);
    },
    [activeConnection, activeEngine, fetchServerRequest, metadata, schema, tabs],
  );

  /** The same address and the same join as `handleTableClick`, without the run (#789). */
  const handleGenerateSelect = useCallback(
    (path: readonly string[]) => {
      const capabilities = metadata?.capabilities;
      const tableName = objectSegment(path);
      const key = pathKey(path);
      const table = schema.find((t) => pathKey(t.path) === key);
      const columns = table?.columns || [];

      const openTab = (newQuery: string) => {
        const newId = newLocalId();
        setTabs((prev) => [
          ...prev,
          {
            id: newId,
            name: `Query: ${tableName}`,
            query: newQuery,
            result: null,
            isExecuting: false,
            type: tabTypeOf(activeEngine),
          },
        ]);
        setActiveTabId(newId);
      };
      if (requestFunctionNamed(activeEngine ?? undefined, "select")) {
        fetchServerRequest("select", path, columns, [withReadRanges(NO_KEY, table)], ([text]) =>
          openTab(text as string),
        );
        return;
      }

      const newQuery = generatedOrRefused(() =>
        capabilities
          ? generateSelectQuery(path, columns, activeEngine ?? undefined, capabilities)
          : `SELECT\n${columns.map((c) => `  ${c.name}`).join(",\n") || "  *"}\nFROM ${path.join(".")}\nWHERE 1=1\nLIMIT 100;`,
      );
      if (newQuery === undefined) return;
      openTab(newQuery);
    },
    [activeEngine, fetchServerRequest, metadata, schema],
  );

  /**
   * Generate Count Query: a tab holding the count statement for the object at `path`, not run. An engine whose
   * provider package names a count function (`requestFunctionNamed`) has it written on a server, fetched as Generate
   * Query's is, from the path and the object's columns as the tree holds them; every other engine's is written in the
   * browser (`generateCountQuery`), which also answers whether one is offered at all.
   */
  const handleGenerateCount = useCallback(
    (path: readonly string[]) => {
      const capabilities = metadata?.capabilities;
      if (capabilities === undefined) return;
      const openTab = (query: string) => {
        const id = newLocalId();
        setTabs((prev) => [
          ...prev,
          {
            id,
            name: `Count: ${objectSegment(path)}`,
            query,
            result: null,
            isExecuting: false,
            type: tabTypeOf(activeEngine),
          },
        ]);
        setActiveTabId(id);
      };
      if (requestFunctionNamed(activeEngine ?? undefined, "count")) {
        const table = schema.find((t) => pathKey(t.path) === pathKey(path));
        fetchServerRequest("count", path, table?.columns ?? [], [withReadRanges(NO_KEY, table)], ([text]) =>
          openTab(text as string),
        );
        return;
      }
      const query = generatedOrRefused(() => generateCountQuery(path, activeEngine ?? undefined, capabilities));
      if (query === undefined || query === null) return;
      openTab(query);
    },
    [activeEngine, fetchServerRequest, metadata, schema],
  );

  /**
   * Open a new tab for one row action the provider declared on this object's kind, and run it.
   *
   * The row menu's item (`runRowAction`) calls it every time: a new tab and a new run per press, never
   * the focus-or-reuse rule `handleTableClick` keeps for a data tab. That rule keys on the path alone,
   * so Logs after Describe on one pod would focus the Describe tab and never run, and a second Describe
   * would show the first answer again rather than read the object as it is now. Running the tab again
   * re-reads.
   *
   * The action must be one the provider declared for the object's kind: the menu offers no other, so
   * any other id is a caller defect and raises rather than opening a tab nobody asked for. The tab is
   * named after the action and the object, and runs with the same preview bound a tree click uses.
   *
   * `activation` is set by `activateRowAction` alone, and records the gesture on the tab's `origin` so
   * that a later activation can find it; a menu item's tab carries no origin and is never focused.
   *
   * The statement is written on a server by the engine's provider package, whose dialect row names request functions
   * (`requestWrittenOnServer`): it is asked of `writeServerRowAction` with the path, the action's id and the
   * object's kind, and the tab opens when the answer arrives, only while the connection that asked is still the active
   * one. A refusal is toasted in the writer's sentence and opens nothing; with no writer, the action is refused with
   * `SERVER_REQUEST_UNAVAILABLE_SENTENCE`. An activation asked again while its request is in flight asks nothing
   * (`rowActivationsInFlight`), so it opens one tab.
   *
   * Every engine that declares a row action has it written on the server: admission refuses a package engine declaring
   * row actions whose dialect row names no row action function (`row-actions-unwritten`), and Studio writes no row
   * action in the browser. So a row action of any other engine raises, a host defect, and opens nothing.
   */
  const openRowActionTab = useCallback(
    (object: DatabaseObject, actionId: string, executeQueryFn: RunTabStatement, activation: boolean) => {
      const capabilities = metadata?.capabilities;
      if (capabilities === undefined) return;
      const action = rowActionsForKind(capabilities, object.kind).find((declared) => declared.id === actionId);
      if (action === undefined) {
        throw new Error(`no row action "${actionId}" is declared for the kind "${object.kind}"`);
      }
      if (!requestWrittenOnServer(activeEngine ?? undefined)) {
        throw new Error(
          `the row action "${actionId}" is written only on the server, and the engine "${activeEngine?.id}" names no request functions`,
        );
      }
      const openTab = (query: string) => {
        const id = newLocalId();
        setTabs((prev) => [
          ...prev,
          {
            id,
            name: `${action.label}: ${object.name}`,
            query,
            result: null,
            isExecuting: false,
            type: tabTypeOf(activeEngine),
            ...(activation
              ? {
                  origin: {
                    path: object.path,
                    ...(activeConnection === null ? {} : { connectionId: activeConnection.id }),
                    query,
                    rowAction: actionId,
                  },
                }
              : {}),
          },
        ]);
        setActiveTabId(id);
        // Deferred like a tree click's run, so the tab exists before the run writes into it.
        setTimeout(() => executeQueryFn(query, id, false, { limit: PREVIEW_PAGE_SIZE }), 100);
      };

      if (writeServerRowAction === undefined) {
        toast.error(SERVER_REQUEST_UNAVAILABLE_SENTENCE);
        return;
      }
      const inFlight = JSON.stringify([activeConnection?.id ?? null, pathKey(object.path), actionId]);
      if (activation && rowActivationsInFlight.current.has(inFlight)) return;
      const askedFor = activeConnection?.id;
      const asked = writeServerRowAction(object.path, { id: actionId, kind: object.kind }).then(
        (text) => {
          if (activeConnectionId.current === askedFor) openTab(text);
        },
        (error: unknown) => {
          if (!(error instanceof Error)) throw error;
          toast.error(error.message);
        },
      );
      if (activation) {
        rowActivationsInFlight.current.add(inFlight);
        void asked.finally(() => rowActivationsInFlight.current.delete(inFlight));
      }
    },
    [activeConnection, activeEngine, metadata, writeServerRowAction],
  );

  /** The row menu's item: see `openRowActionTab`. */
  const runRowAction = useCallback(
    (object: DatabaseObject, actionId: string, executeQueryFn: RunTabStatement) =>
      openRowActionTab(object, actionId, executeQueryFn, false),
    [openRowActionTab],
  );

  /**
   * A row ACTIVATION that runs a declared row action (`KindRowAction.activates`): a click, Enter or
   * Space on a pod runs its Logs, the way activating a table previews its rows.
   *
   * It keeps the rule `handleTableClick` keeps, and not the menu item's: a tab this gesture opened for
   * the same object and the same action, on this connection, still on the statement it was opened with,
   * is FOCUSED rather than opened again, and run again in place only when its last run failed. A second
   * press on one row is the reader going back to what they opened, and the menu item is still there to
   * read the object afresh in a new tab.
   */
  const activateRowAction = useCallback(
    (object: DatabaseObject, actionId: string, executeQueryFn: RunTabStatement) => {
      const key = pathKey(object.path);
      const open = tabs.find(
        (tab) =>
          tab.origin !== undefined &&
          tab.origin.rowAction === actionId &&
          tab.origin.connectionId === activeConnection?.id &&
          pathKey(tab.origin.path) === key &&
          tab.query === tab.origin.query,
      );
      if (open === undefined) {
        openRowActionTab(object, actionId, executeQueryFn, true);
        return;
      }
      setActiveTabId(open.id);
      if (open.runError !== undefined) {
        setTimeout(() => executeQueryFn(open.query, open.id, false, { limit: PREVIEW_PAGE_SIZE }), 100);
      }
    },
    [activeConnection, openRowActionTab, tabs],
  );

  /**
   * Open one object's DEFINITION in a read-only Source tab, or focus the one already open
   * against that object (#789 Phase 2).
   *
   * The tab carries the ADDRESS and nothing else. It holds no document, no failure and no
   * read token, and that absence is the instruction: the viewer reads when it is handed
   * neither, so a freshly opened tab and a tab restored from storage take the same path.
   *
   * The match is `pathKey(path)` plus the KIND, and both halves are load-bearing.
   * `pathKey` rather than a join or a `JSON.stringify` per standing ruling 5g: its separator
   * is a control character no engine admits inside an identifier, so `["a.b"]` and
   * `["a", "b"]` cannot collide, while JSON escaping rewrites exotic names. And the kind,
   * because one name addresses more than one object of different kinds in one container on
   * three shipped engines, measured in this epic, so matching on the path alone would
   * focus the procedure's tab for a reader who asked for the table's definition.
   *
   * `type` is the neutral `"sql"`. Nothing reads it on a Source tab: the tab bar's icon and
   * the editor pane both branch on `source` being present, and the definition's own Monaco
   * language travels on the PART the provider built rather than on the tab.
   */
  const openSourceTab = useCallback(
    (object: DatabaseObject) => {
      const key = pathKey(object.path);
      const matchesAddress = (tab: QueryTab): boolean =>
        tab.source !== undefined && tab.source.kind === object.kind && pathKey(tab.source.path) === key;
      /*
       * A Source tab already open for this address is FOCUSED rather than minted again. It is found by its address and
       * not by its id, which names the connection it was opened on: where workspaces are not kept, the same tabs stay on
       * screen across a switch.
       */
      const open = tabs.find(matchesAddress);
      if (open !== undefined) {
        setActiveTabId(open.id);
        /*
         * Re-read on reactivation, clearing the same fields the viewer's own `reread`
         * does (#1407): a second click on the same row is the reader asking what this object
         * holds NOW, and the only way back before this was the stale banner, shown only after
         * a DDL ran in THIS session, which a change from another client never trips.
         *
         * Skipped while the tab is DIRTY, and the open tab's own flag rather than a fresh
         * read of the draft store: overwriting an unsaved edit on a second click is the exact
         * defect the stale banner's control already refuses elsewhere, and the pane keeps
         * showing it until the reader saves or discards it deliberately. A dirty reactivation
         * is marked stale INSTEAD, with the sentinel token `-1`: `objectRefreshToken` only ever
         * counts up from 0, so `-1` can never equal it and the banner shows without this hook
         * needing the shell's own counter to say so. The viewer's own `reread` button is the
         * way back, and it is itself disabled while dirty for the same reason.
         */
        if (open.source !== undefined) {
          setTabs((prev) =>
            prev.map((tab) =>
              tab.id === open.id && tab.source !== undefined
                ? {
                    ...tab,
                    source:
                      tab.source.dirty === true
                        ? { ...tab.source, readAtToken: -1 }
                        : {
                            ...tab.source,
                            document: undefined,
                            failure: undefined,
                            readAtToken: undefined,
                            readAt: undefined,
                          },
                  }
                : tab,
            ),
          );
        }
        return;
      }
      /*
       * The id is DERIVED FROM THE ADDRESS rather than minted, and that is what makes two
       * opens inside one React batch safe (#789 Phase 2, round 1 finding 3).
       *
       * The defect: the dedup above reads the `tabs` of the render that built this callback,
       * so two calls in ONE batch both miss and, with a minted id, both append. The tab strip
       * then held two tabs with identical names, the first orphaned and read by nothing. Two
       * separate DOM events flush between them, which is why no gesture in this shell reaches
       * it; a host callback calling the embedded adapter twice does.
       *
       * MEASURED, and it is why the dedup was not simply moved inside the updater, which is
       * the obvious fix: `setActiveTabId` runs when the event runs, while the updater runs at
       * the next render, so an id resolved inside the updater is not yet known at the moment
       * the active tab is set. With that shape the strip held one tab and `activeTabId` named
       * the second call's unused id, so `currentTab` fell back to `tabs[0]` and the reader
       * pressing View Source twice landed on the query tab.
       *
       * Deriving the id closes both halves at once: both calls in the batch compute the same
       * id, so the second finds the first's append inside the updater and neither the strip
       * nor the active id can disagree. Uniqueness is not weakened: the address of a Source
       * tab is unique by construction, because this is the only function that mints one and
       * it refuses to mint a second for an address already open.
       */
      const newId = sourceTabId(workspaceKey, object);
      setTabs((prev) => (prev.some(matchesAddress) ? prev : [...prev, sourceTab(newId, object)]));
      setActiveTabId(newId);
    },
    [tabs, workspaceKey],
  );

  return {
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    currentTab,
    editingTabId,
    setEditingTabId,
    editingTabName,
    setEditingTabName,
    addTab,
    openQueryTab,
    closeTab,
    updateCurrentTab,
    updateTabById,
    handleTableClick,
    handleGenerateSelect,
    handleGenerateCount,
    runRowAction,
    activateRowAction,
    openSourceTab,
  };
}
