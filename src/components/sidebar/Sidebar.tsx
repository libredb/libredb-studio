"use client";

import React from "react";
import { DatabaseConnection } from "@/lib/types";
import { keyScanShape, offersObjectTree, offersSchemaDiagram, type DatabaseObject } from "@/lib/db/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { connectionPulseTitle, type ConnectionPulse } from "@/hooks/use-connection-pulse";
import { Plus, Zap, Layers, LoaderCircle, CircleAlert, RefreshCw } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ObjectTree,
  type ObjectSource,
  type ObjectTreeHandle,
  type TreeRowActionHandlers,
} from "@/components/object-tree";
import { ObjectTreeNotOffered } from "@/components/object-tree/not-offered";
import type { ObjectUploadRequest } from "@/components/object-upload";
import { KeyBrowser, type KeyPatternRequest } from "@/components/key-browser";
import { prefixPattern } from "@/components/key-browser/tree";
import {
  activationBrowsesKeys,
  containerDepth,
  enumerableKinds,
  keyBrowserKind,
  rowActionsForKind,
} from "@/lib/db/object-kinds";
import { GitHubRepoLink } from "@/components/github-repo-link";
import { getAppVersion } from "@/lib/app-version";
import { cn } from "@/lib/utils";
import { ConnectionsList } from "./ConnectionsList";
import type { ConnectionGroup } from "@/lib/storage/types";
import type { UnavailableSample } from "@/lib/seed/types";

/**
 * The two readings of a connection the sidebar can draw: its objects, or its keys.
 *
 * Named rather than written inline because the state below holds it next to a connection id, and a
 * pair of string literals in that position reads as two unrelated strings.
 */
type SidebarView = "objects" | "keys";

/**
 * A view the reader PRESSED, together with what they could see when they pressed it.
 *
 * `enumeratedNothing` is what tells an informed choice from an inherited one. A reader who presses
 * Objects on a server that enumerates nothing has SEEN what that tab says and asked for it anyway,
 * so the choice travels to the next such server; a reader whose last choice was Objects on an
 * engine with objects chose
 * nothing about an engine with no objects, so that one does not travel.
 */
interface ChosenSidebarView {
  readonly connectionId: string | null;
  readonly view: SidebarView;
  readonly enumeratedNothing: boolean;
}

/**
 * The view ON SCREEN for this connection, derived every render rather than stored, so a default can
 * never outlive the connection it was right for.
 *
 * THREE NAMED ARMS, AND THE THIRD IS THE ONE A STORED DEFAULT GOT WRONG:
 *  - no choice at all: the engine's own default, which is `keys` only where nothing is enumerable;
 *  - a choice made on THIS connection: honoured as it stands, including `objects` on an engine with
 *    nothing to enumerate - a reader who presses that tab asked to see what is there;
 *  - a choice carried from ANOTHER connection: honoured too, except that `objects` is not carried
 *    onto an engine that enumerates nothing, since the tab it names would be empty by design.
 */
function sidebarViewFor(options: {
  readonly chosen: ChosenSidebarView | null;
  readonly connectionId: string | null;
  readonly enumeratesNothing: boolean;
}): SidebarView {
  const { chosen, connectionId, enumeratesNothing } = options;
  if (chosen === null) return enumeratesNothing ? "keys" : "objects";
  const carried = chosen.connectionId !== connectionId;
  if (carried && chosen.view === "objects" && enumeratesNothing && !chosen.enumeratedNothing) return "keys";
  return chosen.view;
}

interface SidebarProps {
  connections: DatabaseConnection[];
  activeConnection: DatabaseConnection | null;
  onSelectConnection: (connection: DatabaseConnection) => void;
  /** Absent means the shell deletes no connection, and no row draws Delete connection. */
  onDeleteConnection?: (id: string) => void;
  onEditConnection?: (conn: DatabaseConnection) => void;
  onDuplicateConnection?: (conn: DatabaseConnection) => void;
  /** Connection ids the user has starred. Renders as a "Favorites" group above the rest. */
  favoriteConnectionIds?: Set<string>;
  onToggleFavoriteConnection?: (id: string) => void;
  /** The user's saved custom order (#748). Absent means reordering is not wired up. */
  connectionOrder?: string[];
  onReorderConnections?: (order: string[]) => void;
  /** The user's own connection groups (#1170) and the callbacks that manage them; see `ConnectionsList`. */
  connectionGroups?: ConnectionGroup[];
  onCreateGroup?: (name: string) => string | null;
  onRenameGroup?: (id: string, name: string) => void;
  onDeleteGroup?: (id: string) => void;
  onToggleGroupCollapsed?: (id: string) => void;
  onMoveConnectionToGroup?: (connectionId: string, groupId: string | null) => void;
  /**
   * Opens the connection dialog. Absent means the shell offers no new connection, and neither
   * the header's New connection nor the empty list's Add Connection is drawn: the standalone shell
   * withholds it while the server refuses custom connections (`ALLOW_CUSTOM_CONNECTIONS`).
   */
  onAddConnection?: () => void;
  /** Under governance: the list holds the granted connections, and an empty one says none are granted yet. */
  governed?: boolean;
  /** Under governance: the granted connections could not be served at the last read. */
  connectionAccessUnavailable?: boolean;
  /** The built-in samples whose copy failed, drawn after the connections with their reason (standalone Studio only). */
  unavailableSamples?: readonly UnavailableSample[];
  /** A row the reader activated, handed over whole: path, kind and the fields the tree loaded. */
  onObjectClick?: (object: DatabaseObject) => void;
  /** Opens the schema diagram. Absent means the shell mounts no diagram, and Show ERD Diagram is not drawn. */
  onShowDiagram?: () => void;
  /**
   * What the provider declares about this connection. The object tree is DRIVEN by the
   * declaration - the container levels decide what it reads first, and the kinds decide
   * which folders exist - so there is nothing to draw until it arrives.
   */
  metadata?: ProviderMetadata | null;
  /**
   * Why the declaration could not be read, in the route's own words (#789).
   *
   * Absence and failure are two different facts and the pending spinner below answers only
   * one of them: with no error the panel is waiting, with one it has nothing more to wait
   * for. The embedded workspace passes neither this nor the retry, because its host DECLARES
   * the capabilities rather than reading them, so there is no read to fail or to re-issue.
   */
  metadataError?: string | null;
  /** Read the declaration again. Absent means the shell has no way to, so none is offered. */
  onRetryMetadata?: () => void;
  /** The active connection reads no catalog until asked (#765). */
  objectScanDeferred?: boolean;
  /**
   * Why, when it is not the connection's own `skipObjectScan`: the shell holds a connection the page opened by
   * itself whose every request can resume billed compute, until the person uses it (CL-CORE-2). Handed to the tree,
   * which says so in its deferred panel.
   */
  deferredForBilledCompute?: boolean;
  /** Perform the read the active connection deferred. */
  onLoadObjects?: () => void;
  /**
   * What the tree's row menu may offer (U22, #789), handed straight through.
   *
   * The shell decides what it CAN do and the tree decides what the declaration ALLOWS, and
   * the sidebar joins neither question: the standalone app passes all six, the embedded
   * workspace passes the four it mounts a modal for.
   */
  objectActions?: TreeRowActionHandlers;
  /**
   * Who answers the object tree's reads, handed straight through (#789, B76).
   *
   * Absent is the standalone shell: the tree posts to this application's own object routes.
   * The embedded workspace supplies one, because the published package carries no routes and the
   * host is the only party that can reach the database.
   */
  objectSource?: ObjectSource;
  /**
   * Whether that source can answer a describe read, handed straight through (#789).
   *
   * Absent is the standalone shell, which passes no source either: its own route always exists,
   * and `ObjectTree` resolves the pair rather than defaulting this one. The embedded workspace
   * declares it, because only its host knows whether it implemented `describeObject`, and an
   * object row offered a twisty over a read the host cannot serve is B76 again.
   */
  objectReadsColumns?: boolean;
  /**
   * Bumped by the shell when a statement it ran changed the catalog (#789), handed straight
   * through. The standalone shell drives it from the same DDL detection that re-reads the flat
   * inventory; the embedded workspace does not, because its host runs the statements.
   */
  objectRefreshToken?: number;
  /** The container the shell runs in, marked in the tree (#1530). */
  currentContainer?: readonly string[];
  /** A container row was activated in the tree, with its path (#1530). */
  onContainerActivate?: (path: readonly string[]) => void;
  /**
   * The active connection's pulse, the same state the header reads, handed through by the standalone shell.
   *
   * `not-checked` draws the footer still and neutral, as the header draws it: Studio sends that connection no health
   * check, so a pulsing "Connected" under it claimed what nothing measured (CL-CORE-4). Every other state, and its
   * absence in the embedded workspace, which has no pulse, keeps the footer as it was.
   */
  connectionPulse?: ConnectionPulse | null;
  /**
   * A key the reader activated in the key browser, with the type the panel already knows for it.
   *
   * Handed through rather than acted on here: the sidebar mounts the panel and joins neither
   * question — what to open, and what a key's type means — exactly as it joins neither for the
   * object tree's own row handlers.
   */
  onOpenKey?: (key: string, type: string | null, database: number | null) => void;
  /** Saves an object's bytes as a file. Offered on a key whose kind states content; absent where the shell saves none. */
  onDownloadObject?: (object: DatabaseObject) => void;
  /** Ask for a file to upload into a folder of the Keys panel. Absent in a shell that has no upload. */
  onUploadObject?: (upload: Omit<ObjectUploadRequest, "connection">) => void;
  /** The object a file last took the place of, a new value each time, for the row of the Keys panel that shows it. */
  replacedObject?: { readonly connectionId: string; readonly kind: string; readonly path: readonly string[] };
}

export const Sidebar = React.memo(function Sidebar({
  connections,
  activeConnection,
  onSelectConnection,
  onDeleteConnection,
  onEditConnection,
  onDuplicateConnection,
  favoriteConnectionIds,
  onToggleFavoriteConnection,
  connectionOrder,
  onReorderConnections,
  connectionGroups,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onToggleGroupCollapsed,
  onMoveConnectionToGroup,
  onAddConnection,
  governed,
  connectionAccessUnavailable,
  unavailableSamples,
  onObjectClick,
  onShowDiagram,
  metadata,
  metadataError = null,
  onRetryMetadata,
  objectScanDeferred = false,
  deferredForBilledCompute,
  onLoadObjects,
  objectActions,
  objectSource,
  objectReadsColumns,
  objectRefreshToken,
  connectionPulse,
  currentContainer,
  onContainerActivate,
  onOpenKey,
  onDownloadObject,
  onUploadObject,
  replacedObject,
}: SidebarProps) {
  const appVersion = getAppVersion();
  const notChecked = connectionPulse === "not-checked";
  const engineCatalog = useEngineCatalog();
  /**
   * The reading of the connection the READER CHOSE, and the connection they chose it on, or null
   * while they have chosen nothing.
   *
   * A CHOICE AND A DEFAULT ARE TWO DIFFERENT THINGS, and holding only the current reading here
   * conflated them. `objects` is the default for every engine that enumerates something: the key
   * browser is an ADDITION to the sidebar rather than a replacement for the object tree, so an
   * engine that gains the capability gains a tab and every engine without it is untouched by it.
   * An engine that enumerates NOTHING defaults to `keys` instead, because that is the only tab it
   * has anything to put in - and that default is derived per connection below, never stored. Storing
   * it is the bug this shape exists to make impossible: one connection that enumerates nothing used to
   * leave `keys` in this state for good, so the next key-value connection opened on a key
   * walk nobody asked for with the object tree simply absent (measured in a browser; the backlog
   * U108 records the sibling defect for `keyPatternRequest`).
   *
   * The CHOICE is deliberately not dropped when the connection changes: a reader who chose Keys and
   * then switched between two key-value servers meant to keep looking at keys. It carries one exception,
   * below - a chosen `objects` is not carried ONTO an engine with nothing to enumerate - and the
   * capability check is what keeps the rest honest: on an engine without the walk, `keys` renders the
   * object tree anyway and the tabs are not drawn at all.
   */
  const [chosenView, setChosenView] = React.useState<ChosenSidebarView | null>(null);
  /**
   * The connection whose key panel is being kept mounted, or null while none is.
   *
   * A WALK IS EXPENSIVE TO REPEAT, so the panel is HIDDEN rather than unmounted when the reader looks
   * at the object tree: `SCAN` has no index and no natural end, so coming back to Keys would otherwise
   * take the sample from cursor `"0"` again — the reader's place in a several-thousand-key walk lost
   * to a glance at something else.
   *
   * It is dropped when the CONNECTION changes, and that is not tidiness: a hidden panel still walks,
   * and the connection this id no longer matches is one nobody is looking at. The id is cleared on the
   * render that sees the new connection rather than in an effect, for the reason `useProviderMetadata`
   * gives about its own reset — an effect commits one render late, which is exactly one render of a
   * walk of the new server that nobody asked for.
   */
  const [keysPanelFor, setKeysPanelFor] = React.useState<string | null>(null);
  const [objectsPanelFor, setObjectsPanelFor] = React.useState<string | null>(null);
  const connectionId = activeConnection?.id ?? null;
  if (keysPanelFor !== null && keysPanelFor !== connectionId) setKeysPanelFor(null);

  /**
   * Whether THIS shell can show a key walk, which is a question about the shell and not the engine.
   *
   * THE EMBEDDED WORKSPACE CANNOT, and this is the one place that knows it. The published package
   * ships no API routes at all, so `/api/db/keys/scan` belongs to whatever server mounted the
   * workspace - and a host that declares `keyScan` (which is about the ENGINE) would be handed a tab
   * whose first page answers HTTP 404. `objectSource` is the same fact `ObjectTree` reads for
   * `readsColumns`: a shell that answers the tree's reads itself is a shell with no routes of its own.
   */
  const keyScan = objectSource === undefined ? metadata?.capabilities.keyScan : undefined;
  /**
   * AN ENGINE THAT ENUMERATES NOTHING OPENS ON KEYS, and that is not a preference: it is the only
   * tab it has anything to put in. `objects` is still the default everywhere else - the key browser
   * is an addition, not a replacement - but an engine may declare a key walk and NO enumerable
   * object kind at all, so the object tree calls `listObjects`, the provider refuses by design, and
   * what a reader meets on their first connect is an empty panel and a red "Schema Error" toast
   * telling them to browse in the Keys panel. Measured in a browser on such an engine, which is how
   * this was found at all: the toast said the engine enumerates its one kind in the Keys panel alone,
   * so no inventory or search lists it, which is true, by design, and drawn as a failure.
   *
   * Read from the DECLARATION rather than a type-id: an engine is treated this way because it says
   * it has nothing to enumerate, which is what `enumerableKinds` answers (#1089 3.4).
   */
  const enumeratesNothing =
    keyScan !== undefined && metadata != null && enumerableKinds(metadata.capabilities).length === 0;
  // Derived every render; the three arms and why they are these three are on `sidebarViewFor`.
  const view: SidebarView = sidebarViewFor({ chosen: chosenView, connectionId, enumeratesNothing });
  /** Whether the connection's session offers the object tree; where it does not, the sidebar reads none of its objects. */
  const treeOffered = metadata != null && offersObjectTree(metadata.capabilities);
  /**
   * A session that offers a key scan and no object tree has the Keys panel as its whole sidebar: no Objects tab is
   * drawn, since that tab would name a tree the session does not offer, and the reader's choice has nothing to choose.
   */
  const showingKeys = keyScan !== undefined && (view === "keys" || !treeOffered);
  const showingObjects = activeConnection !== null && treeOffered && !showingKeys;
  /*
   * A SHOWN PANEL IS A LIVE PANEL, recorded here rather than in each handler that can reach it: the
   * id is what keeps the walk mounted after the reader looks at the object tree, and the one place
   * that knows a walk started is the render that drew it. Set during RENDER for the reason
   * `keysPanelFor` gives above - an effect commits one render late, and a panel that goes missing for
   * one render has taken its sample from cursor `"0"` again by the time it comes back.
   */
  if (showingKeys && keysPanelFor !== connectionId) setKeysPanelFor(connectionId);
  /*
   * Keep the object tree mounted once it has been shown on this connection so switching to Keys and
   * back preserves expanded folders, loaded lists, filter, scroll offset and the active row (#3860).
   * It is NOT mounted before Objects is opened on this connection, so a connection that opens on Keys
   * starts no catalog reads. Cleared when the connection changes or the session stops offering the
   * tree (including while metadata is absent), derived during render for the same reason as
   * `keysPanelFor` above.
   */
  const nextObjectsPanelFor = !treeOffered
    ? null
    : showingObjects
      ? connectionId
      : objectsPanelFor === connectionId
        ? connectionId
        : null;
  if (objectsPanelFor !== nextObjectsPanelFor) setObjectsPanelFor(nextObjectsPanelFor);
  /**
   * The walk's shape, read once through `keyScanShape`, so the handover below builds the pattern the
   * engine's walk reads (spec 3.4, 4.6). Undefined where no walk is shown, which is also where no row
   * offers Browse Keys.
   */
  const keyShape = React.useMemo(() => (keyScan === undefined ? undefined : keyScanShape(keyScan)), [keyScan]);
  /**
   * The container level the walk is pointed at, where the walk names a numbered database.
   *
   * The FIRST declared level is the one a key space belongs to, and only a walk that states a numbered
   * database (`KeyScanCapability.database`) takes one: a walk that names no database walks one key
   * space whatever levels the tree draws, so its panel is handed no level and draws no picker.
   */
  const databaseLevel = keyScan?.database === "numbered" ? metadata?.capabilities.containerLevels?.[0] : undefined;

  /**
   * A key pattern the reader asked to see, handed to the panel when it next renders.
   *
   * A REQUEST AND NOT A VALUE, which is why it is an object: the same pattern asked for twice is a
   * second request, and a bare string would be indistinguishable from the one the panel already has.
   * The panel applies it once and then owns the pattern — the reader can edit it, clear it, or walk
   * something else — so nothing here re-imposes it on a later render.
   */
  const [keyPatternRequest, setKeyPatternRequest] = React.useState<
    { readonly connectionId: string | null; readonly request: KeyPatternRequest } | undefined
  >(undefined);
  /*
   * AND IT BELONGS TO THE CONNECTION IT WAS MADE ON. The request used to be held for the whole
   * sidebar, so the Keys panel of the NEXT connection opened on the previous one's pattern -
   * backlog U108, measured on a glob `bulk:*` carried onto two prefix-walk engines, where it read
   * `Scanned 0`. Clear it when leaving that connection (or when the key scan disappears and the
   * panel unmounts) so returning to the original connection does not replay a stale request (#4002).
   */
  if (keyPatternRequest !== undefined && (keyPatternRequest.connectionId !== connectionId || keyScan === undefined)) {
    setKeyPatternRequest(undefined);
  }
  const patternForThisConnection =
    keyPatternRequest !== undefined && keyPatternRequest.connectionId === connectionId
      ? keyPatternRequest.request
      : undefined;

  /** The Keys tab, which takes the focus when a tree row hands over to its panel. */
  const keysTab = React.useRef<HTMLButtonElement>(null);
  /**
   * Show one row's key pattern in the panel built to walk it.
   *
   * THE SIDEBAR OWNS THIS ONE because it owns both readings: the tree the row was clicked in and the
   * key browser the pattern belongs to. Whether the row may offer the item at all is the declaration's
   * answer, decided in `rowActions`; what the item DOES is this component's, so the shell above is
   * handed back its own handlers untouched apart from this one.
   */
  const browseKeys = React.useCallback(
    (object: DatabaseObject) => {
      /*
       * THE ROW'S OWN DATABASE TRAVELS WITH IT. This item is offered on the key-pattern rows of EVERY
       * database the object tree lists, so a request carrying the pattern alone would walk whichever
       * database the panel happened to be in and answer about a key space nobody pointed at - the
       * reader clicked a row under `Database 2` and got the session's keys.
       *
       * An object's path STARTS with its container's path, so the outermost segment names the
       * container the panel's own choice is made of. Read only where the engine declares a level to
       * name - an engine with none has no container to point at, and its keys are walked as a whole.
       */
      const capabilities = metadata?.capabilities;
      const database = capabilities !== undefined && containerDepth(capabilities) > 0 ? object.path[0] : undefined;
      setKeyPatternRequest({
        connectionId,
        request: {
          // IN THE WALK'S OWN SHAPE, from `prefixPattern`, which reads the row's NAME. The scoped walk
          // holds a path and asks `pathPattern`, which is this helper under `glob`, so the two cannot
          // drift there (#427), and the same rule with no name to read under `prefix`. Under `glob` it is
          // ESCAPED, and only in its prefix half: a key prefix is data that may itself contain a glob
          // metacharacter, while the `*` the row is advertised with is the one the pattern exists for.
          // Under `prefix` it is the bare prefix and its separator, unescaped, so `/apisix/routes/*` hands
          // over `/apisix/routes/` (spec 4.6).
          pattern: prefixPattern(object.name, keyShape),
          ...(database === undefined ? {} : { database }),
        },
      });
      // A choice, and recorded as one: the reader asked for this walk on THIS connection.
      // Browse Keys is only offered where the panel is, so this engine's enumerable kinds are what
      // the flag records; the row menu cannot be reached on an engine without the walk.
      setChosenView({
        connectionId,
        view: "keys",
        enumeratedNothing: capabilities !== undefined && enumerableKinds(capabilities).length === 0,
      });
      // The tree leaves the page with the focus in it, which would drop the focus on the page's body and take a
      // keyboard's place with it. The tab stays, and the panel's first control is one Tab further.
      keysTab.current?.focus();
    },
    [connectionId, keyShape, metadata],
  );
  /**
   * A row activated in the tree, by click, Enter or Space: a key space root opens its keys, every other row is the
   * shell's. Decided here because the panel is this component's; where this shell has none (`keyScan` above), the
   * shell keeps the row, so the gesture always has an answer.
   */
  const activateObject = React.useCallback(
    (object: DatabaseObject) => {
      const capabilities = metadata?.capabilities;
      if (keyScan !== undefined && capabilities !== undefined && activationBrowsesKeys(capabilities, object.kind)) {
        browseKeys(object);
        return;
      }
      onObjectClick?.(object);
    },
    [browseKeys, keyScan, metadata, onObjectClick],
  );
  /**
   * The mounted tree, so the refresh control can ask it to read again (#1986).
   *
   * The tree's own `refresh` rather than the shell's `objectRefreshToken`: that counter also marks
   * every open Source tab stale, and pressing this says nothing about any definition.
   */
  const treeRef = React.useRef<ObjectTreeHandle>(null);
  const actions = React.useMemo<TreeRowActionHandlers>(
    // The panel's own item is offered only where the panel exists: the row menu's gate asks the
    // DECLARATION whether a row may be walked, and this asks whether this shell can show the walk.
    () => (keyScan === undefined ? { ...objectActions } : { ...objectActions, onBrowseKeys: browseKeys }),
    [objectActions, browseKeys, keyScan],
  );
  /**
   * The row actions of the kind the engine declares its keys as, for the menu of a key's row. An engine whose keys are
   * no declared kind has none. A key is run on as its Source tab is opened: an object addressed by its full name alone.
   */
  const keyKind = metadata ? keyBrowserKind(metadata.capabilities) : undefined;
  const keyRowActions = metadata && keyKind ? rowActionsForKind(metadata.capabilities, keyKind.id) : undefined;
  const runRowAction = objectActions?.onRowAction;
  const runKeyRowAction =
    keyKind === undefined || runRowAction === undefined
      ? undefined
      : (key: string, actionId: string): void => runRowAction({ path: [key], kind: keyKind.id, name: key }, actionId);
  const downloadKey =
    keyKind?.hasContent !== true || onDownloadObject === undefined
      ? undefined
      : (key: string): void => onDownloadObject({ path: [key], kind: keyKind.id, name: key });
  const uploadKey =
    keyKind?.takesUpload === undefined || onUploadObject === undefined
      ? undefined
      : (folder: string, written: (key: string) => void): void =>
          onUploadObject({ kind: keyKind.id, target: { folder }, onWritten: written });
  const keyKindId = keyKind?.id;
  const rewrittenKey = React.useMemo(() => {
    const key = replacedObject?.kind === keyKindId ? replacedObject?.path[0] : undefined;
    return key === undefined || replacedObject === undefined
      ? undefined
      : { connectionId: replacedObject.connectionId, key };
  }, [keyKindId, replacedObject]);

  return (
    <div className="flex w-full h-full border-r border-border flex-col bg-background select-none">
      <div className="h-14 px-4 flex items-center justify-between border-b border-border">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 bg-brand-solid rounded flex items-center justify-center">
            <Zap strokeWidth={1.5} className="w-3 h-3 text-white fill-current" />
          </div>
          <span className="font-medium text-xs tracking-tight bg-gradient-to-r from-foreground to-muted-foreground bg-clip-text text-transparent">
            LibreDB Studio
          </span>
        </div>
        <div className="flex items-center gap-1">
          {/*
            A table made by another client reaches the tree only through this (#1986): the shell
            re-reads for statements IT ran. In the header because a control pressed this rarely must
            not cost the panel a row. Drawn only while the tree is the reading on screen, and
            disabled while it is deferred, so it never starts a read the reader opted out of;
            `Load objects` is the way in there. Not drawn where the session offers no tree: there is
            nothing to read again.
          */}
          {activeConnection && treeOffered && !showingKeys && (
            <button
              type="button"
              className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
              aria-label="Read the objects again"
              title="Read the objects again"
              disabled={objectScanDeferred}
              onClick={() => treeRef.current?.refresh()}
            >
              <RefreshCw strokeWidth={1.5} aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}
          {/* Not where the shell mounts no diagram, nor for an engine whose catalog entry withholds it, nor where the
              session offers no tree. */}
          {onShowDiagram &&
            activeConnection &&
            offersSchemaDiagram(
              metadata?.capabilities,
              servedEngine(engineCatalog, activeConnection.type).client.editor,
            ) && (
              <button
                className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
                onClick={onShowDiagram}
                title="Show ERD Diagram"
              >
                <Layers strokeWidth={1.5} className="w-3.5 h-3.5" />
              </button>
            )}
          {onAddConnection && (
            <button
              className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
              aria-label="New connection"
              title="New connection"
              onClick={onAddConnection}
            >
              <Plus strokeWidth={1.5} className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/*
        The connection list scrolls with the sidebar; the tree does NOT, and the split is
        load-bearing rather than cosmetic. The tree windows its rows against the height of
        its own scroll box, so nesting it in this ScrollArea would make it measure a box
        with no bottom and mount rows against the wrong height - and the fixed height that
        hid that is what left it unable to use the panel it is in.
      */}
      <ScrollArea className={cn("min-h-0 px-2 py-4", activeConnection ? "shrink-0 max-h-[45%]" : "flex-1")}>
        <ConnectionsList
          connections={connections}
          activeConnection={activeConnection}
          onSelectConnection={onSelectConnection}
          onDeleteConnection={onDeleteConnection}
          onEditConnection={onEditConnection}
          onDuplicateConnection={onDuplicateConnection}
          favoriteConnectionIds={favoriteConnectionIds}
          onToggleFavoriteConnection={onToggleFavoriteConnection}
          connectionOrder={connectionOrder}
          onReorderConnections={onReorderConnections}
          connectionGroups={connectionGroups}
          onCreateGroup={onCreateGroup}
          onRenameGroup={onRenameGroup}
          onDeleteGroup={onDeleteGroup}
          onToggleGroupCollapsed={onToggleGroupCollapsed}
          onMoveConnectionToGroup={onMoveConnectionToGroup}
          onAddConnection={onAddConnection}
          governed={governed}
          accessUnavailable={connectionAccessUnavailable}
          unavailableSamples={unavailableSamples}
        />
      </ScrollArea>

      {/*
        The object tree replaces the flat table list (#789). It reads the catalog itself,
        lazily, so the sidebar hands it the connection and the declaration and keeps no copy
        of what it found.

        Nothing is drawn while the declaration is missing, and that is not caution: an
        absent `containerLevels` reads as depth 0, which is a REAL answer for every engine
        with no container level, so a placeholder declaration would make a one-level engine
        read the counts of a container that does not exist instead of listing its schemas.

        THE PANEL IS A COLUMN, AND EACH READING OF IT IS ONE FLEX CHILD. Only one of them occupies
        it: whichever panel is inactive is `display:none`, so the active one still measures the whole
        box. `ObjectTree` measures its own scroll box against `h-full`, so a tree left as a direct
        child of this box would be as tall as the box INCLUDING the toggle, and overflow by exactly
        the toggle's height. `flex-1 min-h-0` on the wrapper is what keeps that measurement
        answering the height the tree actually has, which is the same reason the sidebar's own
        comment above refuses to nest it in a ScrollArea. Both panels keep their wrappers while
        hidden once opened on the current connection, so a key walk and the object tree's state each
        survive a look at the other.

        A connection whose session offers no object tree (`offersObjectTree`) draws its Keys panel alone where it
        offers a key scan, and Studio's sentence that the engine lists no objects where it offers neither; the tree is
        never mounted for it, so none of its objects is read.
      */}
      {activeConnection && (
        <div className="flex-1 min-h-0 px-2 pb-4 flex flex-col">
          {metadata && !treeOffered && keyScan === undefined ? (
            <ObjectTreeNotOffered />
          ) : metadata ? (
            <>
              {keyScan !== undefined && treeOffered && (
                <div className="flex items-center gap-1 pb-2" role="tablist" aria-label="Sidebar view">
                  {(["objects", "keys"] as const satisfies readonly SidebarView[]).map((option) => (
                    <button
                      key={option}
                      ref={option === "keys" ? keysTab : undefined}
                      type="button"
                      role="tab"
                      aria-selected={view === option}
                      // The reader's choice, recorded WITH the connection they made it on, so the
                      // engine's default never overrides it and it never becomes another engine's
                      // default. Mounting the panel is the render's job, not this handler's.
                      onClick={() =>
                        setChosenView({ connectionId, view: option, enumeratedNothing: enumeratesNothing })
                      }
                      className={cn(
                        "rounded px-2 py-0.5 text-[10px] font-medium transition-colors",
                        view === option
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {option === "objects" ? "Objects" : "Keys"}
                    </button>
                  ))}
                </div>
              )}
              {/*
                THE KEY PANEL IS HIDDEN RATHER THAN UNMOUNTED, and the tree is drawn beside it while it
                is: a sample that took a walk of the key space to build is not something to throw away
                because somebody looked at the object tree for a moment.
              */}
              {keyScan !== undefined && (showingKeys || keysPanelFor === connectionId) && (
                <div className={cn("flex-1 min-h-0", !showingKeys && "hidden")} data-testid="key-browser-panel">
                  <KeyBrowser
                    key={activeConnection.id}
                    connection={activeConnection}
                    capability={keyScan}
                    databaseLevel={databaseLevel}
                    request={patternForThisConnection}
                    onOpenKey={onOpenKey}
                    rowActions={keyRowActions}
                    onRowAction={runKeyRowAction}
                    onDownload={downloadKey}
                    onUpload={uploadKey}
                    rewritten={rewrittenKey}
                  />
                </div>
              )}
              {/*
                THE OBJECT TREE IS HIDDEN RATHER THAN UNMOUNTED once it has been shown on this
                connection (#3860), mirroring the key panel above: switching to Keys and back keeps
                expanded folders, loaded objects, filter text, scroll position and the active row
                without re-listing. Keyed by `activeConnection.id` so switching connections always
                starts with fresh tree state even when both connections open on Objects directly.
              */}
              {treeOffered && (showingObjects || objectsPanelFor === connectionId) && (
                <div
                  className={cn("flex-1 min-h-0", showingKeys && "hidden")}
                  hidden={showingKeys}
                  data-testid="object-tree-panel"
                >
                  <ObjectTree
                    key={activeConnection.id}
                    ref={treeRef}
                    connection={activeConnection}
                    capabilities={metadata.capabilities}
                    labels={metadata.labels}
                    deferred={objectScanDeferred}
                    deferredForBilledCompute={deferredForBilledCompute}
                    onLoad={onLoadObjects}
                    onObjectClick={activateObject}
                    onContainerActivate={onContainerActivate}
                    currentContainer={currentContainer}
                    actions={actions}
                    source={objectSource}
                    readsColumns={objectReadsColumns}
                    refreshToken={objectRefreshToken}
                    hidden={showingKeys}
                  />
                </div>
              )}
            </>
          ) : metadataError !== null ? (
            <div
              data-testid="sidebar-provider-failure"
              className="flex flex-col items-center justify-center py-12 px-4 text-center"
            >
              <CircleAlert strokeWidth={1.5} className="w-6 h-6 text-warning" />
              <h3 className="mt-3 text-foreground text-xs font-medium mb-1">This connection could not be read</h3>
              <p className="text-xs text-muted-foreground leading-relaxed break-words">{metadataError}</p>
              {onRetryMetadata !== undefined && (
                <button
                  type="button"
                  data-testid="sidebar-provider-retry"
                  onClick={onRetryMetadata}
                  className="mt-3 rounded-md bg-brand-solid hover:bg-brand-solid-hover text-white px-3 py-1.5 text-xs font-medium transition-colors"
                >
                  Try again
                </button>
              )}
            </div>
          ) : (
            <div
              data-testid="sidebar-provider-pending"
              className="flex flex-col items-center justify-center py-12 text-muted-foreground"
            >
              <LoaderCircle strokeWidth={1.5} className="w-6 h-6 animate-spin text-brand/40" />
              <span className="mt-3 text-xs font-medium">Reading the connection...</span>
            </div>
          )}
        </div>
      )}

      <div className="p-3 border-t border-border bg-card/50 backdrop-blur-md">
        <div className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-muted/30 border border-border/50">
          <div
            className="flex items-center gap-2"
            data-testid="sidebar-connection-status"
            title={notChecked ? connectionPulseTitle("not-checked") : undefined}
          >
            <div
              className={cn(
                "w-1.5 h-1.5 rounded-full",
                notChecked ? "bg-fg-subtle" : "bg-hue-green-tint animate-pulse",
              )}
            />
            <span className="text-xs font-medium text-muted-foreground">
              {notChecked ? "Not checked" : "Connected"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {/*
              The sidebar is the one piece of chrome BOTH modes render - the
              standalone app and the embedded workspace, which supplies its own
              header - so the invitation to the repository lives here to reach
              every user rather than only the standalone ones.
            */}
            <GitHubRepoLink className="text-muted-foreground/70 hover:text-foreground" />
            {appVersion && <span className="text-xs font-mono text-muted-foreground/70">v{appVersion}</span>}
          </div>
        </div>
      </div>
    </div>
  );
});
