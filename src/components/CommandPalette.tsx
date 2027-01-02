"use client";

import React, { useEffect, useState, useMemo } from "react";
import { SHORTCUTS, matchesShortcut, shortcutLabel } from "@/lib/keyboard-shortcuts";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
} from "@/components/ui/command";
import { UnavailableTypeMarker } from "@/components/connection-type-label";
import {
  Table2,
  Play,
  Plus,
  Clock,
  Bookmark,
  Activity,
  Gauge,
  Layers,
  LogOut,
  Bot,
  TextAlignStart,
  Save,
  Keyboard,
} from "lucide-react";
import { DatabaseConnection, SavedQuery, QueryHistoryItem } from "@/lib/types";
import { relationObjects, type DetailedObject } from "@/lib/db/detailed-object";
import { pathKey } from "@/lib/db/object-path";
import { offersSchemaDiagram, type ProviderCapabilities, type ProviderLabels } from "@/lib/db/types";
import { entityWords, rowNoun } from "@/lib/db/entity-words";
import { storage } from "@/lib/storage";
import { type EngineRefusal, engineOf, engineRefusal, servedEngine } from "@/lib/catalog/client-catalog";
import { enginePresentation, UNAVAILABLE_CONNECTION_ICON } from "@/lib/engine-presentation";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { unavailableSavedQueryNotice } from "@/lib/connection-availability";
import { useToast } from "@/hooks/use-toast";

/**
 * What a search matches a marked row by: its name and the marker's word. cmdk would otherwise read the row's whole text,
 * the marker's sentence for a screen reader in it, and find the row by words nobody sees there.
 */
const markedRowText = (name: string | undefined, { word }: EngineRefusal): string => `${name ?? ""} ${word}`;

interface CommandPaletteProps {
  connections: DatabaseConnection[];
  activeConnection: DatabaseConnection | null;
  schema: readonly DetailedObject[];
  /**
   * The provider's own declaration, used for one thing: which of `schema`'s entries this
   * palette may offer. Selecting an item EXECUTES a generated query through
   * `onTableClick`, so a routine or a trigger here is a statement that fails as soon as it
   * is clicked. Optional because the metadata read is asynchronous and a palette that hid
   * every object until it answered would look like an empty database (#789).
   */
  capabilities?: ProviderCapabilities;
  /**
   * The connected provider's own labels, read for what the engine calls the objects and rows listed below
   * (`entityWords`). Absent while /api/db/provider-meta is in flight or after it failed, and then the palette speaks
   * of tables and rows.
   */
  labels?: ProviderLabels;
  onSelectConnection: (conn: DatabaseConnection) => void;
  onTableClick: (path: readonly string[]) => void;
  /**
   * Opens the connection dialog. Optional, and the item is not rendered without it: the
   * standalone shell withholds it while the server refuses custom connections
   * (`ALLOW_CUSTOM_CONNECTIONS`), the same rule `onAskAgent` below follows.
   */
  onAddConnection?: () => void;
  onExecuteQuery: () => void;
  onLoadSavedQuery: (query: string) => void;
  onLoadHistoryQuery: (query: string) => void;
  onNavigateHealth: () => void;
  onNavigateMonitoring: () => void;
  onShowDiagram: () => void;
  onFormatQuery: () => void;
  onSaveQuery: () => void;
  /**
   * Opens the agent with the focus in its box (#3892). It attaches nothing: the palette is opened from anywhere, so it
   * cannot say what the question is about.
   *
   * Optional, and the item is not rendered without it: the agent runtime is off by
   * default, and an action that could only do nothing is the kind of control this
   * shell declines to offer elsewhere too (`MobileNav.onOpenAgent`).
   */
  onAskAgent?: () => void;
  /** Opens the standalone shell's `ShortcutsDialog` instance (#746). */
  onShowShortcuts: () => void;
  onLogout: () => void;
}

export function CommandPalette({
  connections,
  activeConnection,
  schema,
  capabilities,
  labels,
  onSelectConnection,
  onTableClick,
  onAddConnection,
  onExecuteQuery,
  onLoadSavedQuery,
  onLoadHistoryQuery,
  onNavigateHealth,
  onNavigateMonitoring,
  onShowDiagram,
  onFormatQuery,
  onSaveQuery,
  onAskAgent,
  onShowShortcuts,
  onLogout,
}: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  // Read by the shortcut that opens the palette, so each opening lists what the store holds then.
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [historyItems, setHistoryItems] = useState<QueryHistoryItem[]>([]);
  const { toast } = useToast();
  const engineCatalog = useEngineCatalog();

  // Relations only, by the kind's declared ROLE and never by its id: an item here runs a
  // generated query the moment it is selected (#789).
  const tables = useMemo(() => relationObjects(schema, capabilities), [schema, capabilities]);
  const words = entityWords(labels);

  // Register Cmd+K / Ctrl+K keyboard shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (matchesShortcut(e, SHORTCUTS.commandPalette)) {
        e.preventDefault();
        setSavedQueries(storage.getSavedQueries().slice(0, 10));
        setHistoryItems(storage.getHistory().slice(0, 10));
        setOpen((prev) => !prev);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const runAction = (action: () => void) => {
    setOpen(false);
    // Small delay to let dialog close before action
    setTimeout(action, 100);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      className="sm:max-w-[560px] bg-surface border-hairline-strong"
      showCloseButton={false}
    >
      <CommandInput placeholder="Search tables, connections, queries, actions..." className="text-fg" />
      <CommandList className="max-h-[400px]">
        <CommandEmpty className="text-fg-muted">No results found.</CommandEmpty>

        {/* Quick Actions */}
        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => runAction(onExecuteQuery)}>
            <Play strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-blue" />
            <span>Run Query</span>
            <CommandShortcut>{shortcutLabel(SHORTCUTS.executeQuery)}</CommandShortcut>
          </CommandItem>
          {/* Not where the provider withholds the SQL formatter: the editor's own Format reads the same capability. */}
          {capabilities?.supportsSqlFormat !== false && (
            <CommandItem onSelect={() => runAction(onFormatQuery)}>
              <TextAlignStart strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-tertiary" />
              <span>Format Query</span>
            </CommandItem>
          )}
          <CommandItem onSelect={() => runAction(onSaveQuery)}>
            <Save strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-tertiary" />
            <span>Save Current Query</span>
          </CommandItem>
          <CommandItem onSelect={() => runAction(onShowShortcuts)}>
            <Keyboard strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-tertiary" />
            <span>Keyboard Shortcuts</span>
            <CommandShortcut>?</CommandShortcut>
          </CommandItem>
          {onAskAgent && (
            <CommandItem onSelect={() => runAction(onAskAgent)}>
              <Bot strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-blue" />
              <span>Ask the agent</span>
            </CommandItem>
          )}
          {onAddConnection && (
            <CommandItem onSelect={() => runAction(onAddConnection)}>
              <Plus strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-emerald" />
              <span>New Connection</span>
            </CommandItem>
          )}
          <CommandItem onSelect={() => runAction(onNavigateHealth)}>
            <Activity strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-emerald" />
            <span>Health Dashboard</span>
          </CommandItem>
          <CommandItem onSelect={() => runAction(onNavigateMonitoring)}>
            <Gauge strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-purple" />
            <span>Monitoring</span>
          </CommandItem>
          {/* Not for an engine whose catalog entry withholds the diagram, nor where the session offers no tree. */}
          {activeConnection &&
            offersSchemaDiagram(capabilities, servedEngine(engineCatalog, activeConnection.type).client.editor) && (
              <CommandItem onSelect={() => runAction(onShowDiagram)}>
                <Layers strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-cyan" />
                <span>Schema Diagram (ERD)</span>
              </CommandItem>
            )}
          <CommandItem onSelect={() => runAction(onLogout)}>
            <LogOut strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-red" />
            <span>Logout</span>
          </CommandItem>
        </CommandGroup>

        {/* Connections */}
        {connections.length > 0 && (
          <CommandGroup heading="Connections">
            {connections.map((conn) => {
              // A connection whose type no served engine has (FND-1, or an engine only refused packages name) is
              // listed with the unavailable icon and the refusal's word, and a pick of it reaches onSelectConnection,
              // which refuses it by name.
              const engine = engineOf(engineCatalog, conn.type);
              const refusal = engine === null ? engineRefusal(engineCatalog, conn.type) : null;
              const Icon = engine === null ? UNAVAILABLE_CONNECTION_ICON : enginePresentation(engine).icon;
              return (
                <CommandItem
                  key={conn.id}
                  value={refusal === null ? undefined : markedRowText(conn.name, refusal)}
                  onSelect={() => runAction(() => onSelectConnection(conn))}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{conn.name}</span>
                  <UnavailableTypeMarker type={conn.type} className="ml-auto text-fg-muted" />
                  {activeConnection?.id === conn.id && (
                    <span className="ml-auto text-xs text-success font-medium">Active</span>
                  )}
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}

        {/* Tables */}
        {tables.length > 0 && (
          <CommandGroup heading={words.title}>
            {tables.map((table) => (
              <CommandItem key={pathKey(table.path)} onSelect={() => runAction(() => onTableClick(table.path))}>
                <Table2 strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-muted" />
                <span>{table.name}</span>
                <span className="ml-auto text-xs text-fg-subtle">
                  {table.columns.length} cols
                  {table.rowCount !== undefined && ` / ${table.rowCount} ${rowNoun(table.rowCount, words)}`}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {/* Saved Queries */}
        {savedQueries.length > 0 && (
          <CommandGroup heading="Saved Queries">
            {savedQueries.map((sq: SavedQuery) => {
              // A saved query whose type no served engine has is listed with the reason, and a pick of it is refused
              // by name: nothing is loaded into the active tab, which may belong to another engine.
              const refusal = engineRefusal(engineCatalog, sq.connectionType);
              return (
                <CommandItem
                  key={sq.id}
                  value={refusal === null ? undefined : markedRowText(sq.name, refusal)}
                  onSelect={() =>
                    runAction(() =>
                      refusal === null
                        ? onLoadSavedQuery(sq.query)
                        : toast({ ...unavailableSavedQueryNotice(sq, refusal), variant: "destructive" }),
                    )
                  }
                >
                  <Bookmark strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-purple" />
                  <span>{sq.name}</span>
                  {refusal === null ? (
                    <span className="ml-auto text-xs text-fg-subtle truncate max-w-[150px]">
                      {sq.query.length > 40 ? sq.query.substring(0, 40) + "..." : sq.query}
                    </span>
                  ) : (
                    <UnavailableTypeMarker type={sq.connectionType} className="ml-auto text-fg-muted" />
                  )}
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}

        {/* Recent Queries */}
        {historyItems.length > 0 && (
          <CommandGroup heading="Recent Queries">
            {historyItems.map((item: QueryHistoryItem) => (
              <CommandItem key={item.id} onSelect={() => runAction(() => onLoadHistoryQuery(item.query))}>
                <Clock strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-muted" />
                <span className="truncate max-w-[350px] text-fg-tertiary">{item.query.substring(0, 60)}</span>
                <span className="ml-auto text-xs text-fg-subtle">{item.executionTime}ms</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
