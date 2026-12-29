"use client";

import React, { useState, useMemo, useCallback } from "react";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { pathKey } from "@/lib/db/object-path";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { ObjectTreeNotOffered } from "@/components/object-tree/not-offered";
import { offersObjectTree } from "@/lib/db/types";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { connectionEngineRefusal, engineRefusalError, servedEngine } from "@/lib/catalog/client-catalog";
import { Search, Hash, LoaderCircle, CircleAlert, Database, Plus, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnimatePresence } from "framer-motion";
import { TableItem } from "./TableItem";

export interface SchemaExplorerProps {
  schema: readonly DetailedObject[];
  isLoadingSchema: boolean;
  /**
   * Why the schema read produced nothing, in the engine's own words. Optional so the
   * embedded shell, which has no error to hand over, is unchanged — undefined and null
   * both mean "nothing failed", not "nothing was wrong".
   */
  schemaError?: string | null;
  onTableClick?: (path: readonly string[]) => void;
  onGenerateSelect?: (path: readonly string[]) => void;
  onGenerateCount?: (path: readonly string[]) => void;
  onCreateTableClick?: () => void;
  isAdmin?: boolean;
  onOpenMaintenance?: (tab?: "global" | "tables" | "sessions", path?: readonly string[]) => void;
  /**
   * The connection's engine type, which the page's engine catalog must serve: its catalog entry's dialect row decides
   * what each row menu offers for Profile, Generate Code and Generate Count Query. Required wherever `metadata` carries
   * capabilities; a type the catalog does not serve, and capabilities with no type, are refused by name as the explorer
   * renders.
   */
  databaseType?: string;
  metadata?: ProviderMetadata | null;
  onProfileTable?: (path: readonly string[]) => void;
  onGenerateCode?: (path: readonly string[]) => void;
  onGenerateTestData?: (path: readonly string[]) => void;
  /** Why Studio writes no generated statement for the engine's objects, or null: each row draws the two disabled. */
  statementsRefused?: string | null;
}

export const SchemaExplorer = React.memo(function SchemaExplorer({
  schema,
  isLoadingSchema,
  schemaError = null,
  onTableClick,
  onGenerateSelect,
  onGenerateCount,
  onCreateTableClick,
  isAdmin = false,
  onOpenMaintenance,
  databaseType,
  metadata,
  onProfileTable,
  onGenerateCode,
  onGenerateTestData,
  statementsRefused = null,
}: SchemaExplorerProps) {
  // Before every other hook, as the query editor's gate: a type the page's catalog does not serve, or capabilities with
  // no type, never reach a row menu. The catalog read is the one hook before the throw, so the hook order never changes.
  const engineCatalog = useEngineCatalog();
  const refusal = connectionEngineRefusal(engineCatalog, databaseType, metadata?.capabilities);
  if (refusal !== null) throw engineRefusalError(refusal);
  // The engine's dialect row, as its catalog entry states it; null with no connection, where no row is drawn.
  const dialect = databaseType === undefined ? null : servedEngine(engineCatalog, databaseType).client.editor.dialect;
  const labels = metadata?.labels;
  // Create Table is offered only once these have loaded: the form writes every typed name in the
  // connection's own quoting and refuses to open without it (#1435).
  const capabilities = metadata?.capabilities;
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());

  // Keyed by the ADDRESS: two objects in two containers share a label, so a label-keyed set
  // expanded both rows at once and gave the list one React key for two objects (#789).
  const toggleTable = useCallback((key: string) => {
    setExpandedTables((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const filteredSchema = useMemo(() => {
    if (!searchQuery) return schema;
    const query = searchQuery.toLowerCase();

    return schema.filter((table) => {
      const tableNameMatch = table.name.toLowerCase().includes(query);
      const columnMatch = table.columns.some((col) => col.name.toLowerCase().includes(query));
      return tableNameMatch || columnMatch;
    });
  }, [schema, searchQuery]);

  // A connection whose session offers no object tree has no list to read, and the connection manager reads none: that
  // is a true statement about the engine, said before any read state, so it never reads as an empty database.
  if (capabilities !== undefined && !offersObjectTree(capabilities)) {
    return <ObjectTreeNotOffered />;
  }

  if (isLoadingSchema) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <div className="relative mb-4">
          <LoaderCircle strokeWidth={1.5} className="w-8 h-8 animate-spin text-brand/20" />
          <Database strokeWidth={1.5} className="w-3.5 h-3.5 absolute inset-0 m-auto text-brand animate-pulse" />
        </div>
        <span className="text-xs font-medium animate-pulse">Scanning Schema...</span>
      </div>
    );
  }

  // A failed read is not an empty database (D31). The tree is empty either way, so
  // the message is the only thing that can say which happened — and it is checked
  // BEFORE the empty state, because "no tables found" over a refused read attributes
  // an absence to the database that was never measured.
  if (schemaError !== null && schema.length === 0) {
    return (
      <div
        data-testid="schema-read-failed"
        className="flex flex-col items-center justify-center py-12 px-6 text-center"
      >
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-4 border border-border">
          <CircleAlert strokeWidth={1.5} className="w-6 h-6 text-warning" />
        </div>
        <h3 className="text-foreground text-xs font-medium mb-1">Schema could not be read</h3>
        <p className="text-xs text-muted-foreground leading-relaxed break-words">{schemaError}</p>
      </div>
    );
  }

  if (schema.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-6 text-center">
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-4 border border-border">
          <CircleAlert strokeWidth={1.5} className="w-6 h-6 text-muted-foreground" />
        </div>
        <h3 className="text-foreground text-xs font-medium mb-1">No structures found</h3>
        <p className="text-xs text-muted-foreground leading-relaxed">
          We couldn&apos;t find any tables or views in this connection.
        </p>
        {capabilities?.createTable !== undefined && (
          <button
            className="mt-3 flex items-center gap-1.5 rounded-md bg-brand-solid hover:bg-brand-solid-hover text-white px-3 py-1.5 text-xs font-medium transition-colors"
            onClick={onCreateTableClick}
            title={`Create ${labels?.entityName || "Table"}`}
          >
            <Plus strokeWidth={1.5} className="w-3.5 h-3.5" />
            Create {labels?.entityName || "Table"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 px-3 pb-3 pt-1 space-y-3 bg-background">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database strokeWidth={1.5} className="w-3.5 h-3.5 text-brand/50" />
            <span className="text-xs font-medium text-muted-foreground">Explorer</span>
          </div>
          <div className="flex items-center gap-1.5">
            {isAdmin && (
              <button
                className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-warning transition-colors"
                onClick={() => onOpenMaintenance?.("global")}
                title="Database Maintenance"
              >
                <Settings strokeWidth={1.5} className="w-3.5 h-3.5" />
              </button>
            )}
            {capabilities?.createTable !== undefined && (
              <button
                className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-brand transition-colors"
                onClick={onCreateTableClick}
                title={`Create ${labels?.entityName || "Table"}`}
              >
                <Plus strokeWidth={1.5} className="w-3.5 h-3.5" />
              </button>
            )}
            <span className="text-[0.625rem] bg-brand-tint/10 text-brand px-1.5 py-0.5 rounded-full font-mono border border-brand-tint/10">
              {schema.length}
            </span>
          </div>
        </div>

        <div className="relative group">
          <Search
            strokeWidth={1.5}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground group-focus-within:text-brand transition-colors"
          />
          <Input
            placeholder={labels?.searchPlaceholder || "Search tables or columns..."}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-8 pl-8 pr-8 text-xs bg-muted/50 dark:bg-muted/50 border-border focus-visible:ring-1 focus-visible:ring-brand-tint/50 placeholder:text-muted-foreground/50"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              title="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <Hash strokeWidth={1.5} className="w-3.5 h-3.5 rotate-45" />
            </button>
          )}
        </div>
      </div>

      <div className="px-2 space-y-1">
        <AnimatePresence mode="popLayout">
          {filteredSchema.map((table) => (
            <TableItem
              key={pathKey(table.path)}
              table={table}
              isExpanded={expandedTables.has(pathKey(table.path))}
              onToggle={() => toggleTable(pathKey(table.path))}
              labels={labels}
              capabilities={capabilities}
              dialect={dialect}
              isAdmin={isAdmin}
              onTableClick={onTableClick}
              onGenerateSelect={onGenerateSelect}
              onGenerateCount={onGenerateCount}
              onProfileTable={onProfileTable}
              onGenerateCode={onGenerateCode}
              onGenerateTestData={onGenerateTestData}
              onOpenMaintenance={onOpenMaintenance}
              statementsRefused={statementsRefused}
            />
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
});
