"use client";

import React from "react";
import type { DatabaseConnection } from "@/lib/types";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import { cn } from "@/lib/utils";
import { FlaskConical, Pencil, Play, Save, Square, Terminal, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * What the editor's Cancel control can do on a connection (#1364).
 *
 * - `cancel`: the provider can ask the engine to stop the statement (`cancelQuery`).
 * - `stop-waiting`: it cannot (`supportsQueryCancel: false`). The control still ends the
 *   editor's wait, so it reads "STOP WAITING", and the toast says the statement keeps running
 *   on the server. It used to read CANCEL and report "Query Cancelled" while the engine kept
 *   going (measured on two shipped engines, one of them before it could cancel).
 * - `unavailable`: the engine also blocks the server while it runs
 *   (`blocksServerWhileRunning`, an embedded engine). Nothing the user did next would be answered before
 *   the statement ends, so the control is disabled with the reason.
 *
 * Read on `=== false` / `=== true` only: an embedded host declares its own capabilities, and
 * one that says nothing keeps the Cancel it always had.
 *
 * A provider package's engine answers both members from its declared calls until its editor
 * session is open, and from that session's own answer once it is (`runControls` in
 * `ProviderMetadata`, read again before a run).
 */
export type CancelControlMode = "cancel" | "stop-waiting" | "unavailable";

export function cancelControlMode(metadata: ProviderMetadata | null): CancelControlMode {
  if (metadata?.capabilities.blocksServerWhileRunning === true) return "unavailable";
  if (metadata?.capabilities.supportsQueryCancel === false) return "stop-waiting";
  return "cancel";
}

/** Why the control is disabled in `unavailable` mode. */
export const CANCEL_UNAVAILABLE_REASON =
  "This database runs a statement on the Studio server's own thread and cannot cancel it, so the statement runs until it ends.";

/** What "STOP WAITING" does, on hover. */
export const STOP_WAITING_HINT =
  "This database cannot cancel a running statement. Stop waiting ends the editor's wait; the statement keeps running on the server.";

/**
 * The Cancel control of both editor shells' toolbars, in the mode `cancelControlMode` gives.
 *
 * The disabled reason sits on a wrapper, not on the button: a disabled `Button` takes no
 * pointer events (`disabled:pointer-events-none`), so a title on the button never shows.
 */
export function CancelQueryButton({
  mode,
  onCancel,
  className,
}: {
  mode: CancelControlMode;
  onCancel: () => void;
  className?: string;
}) {
  const button = (
    <Button
      size="sm"
      className={cn("bg-danger-solid hover:bg-danger-solid-hover text-white font-medium text-xs h-7 px-4", className)}
      onClick={onCancel}
      disabled={mode === "unavailable"}
      title={mode === "stop-waiting" ? STOP_WAITING_HINT : undefined}
    >
      <Square strokeWidth={1.5} className="w-3 h-3 fill-current" />
      {mode === "stop-waiting" ? "STOP WAITING" : "CANCEL"}
    </Button>
  );
  return mode === "unavailable" ? (
    <span title={CANCEL_UNAVAILABLE_REASON} className="inline-flex">
      {button}
    </span>
  ) : (
    button
  );
}

interface QueryToolbarProps {
  activeConnection: DatabaseConnection | null;
  metadata: ProviderMetadata | null;
  isExecuting: boolean;
  playgroundMode: boolean;
  transactionActive: boolean;
  editingEnabled: boolean;
  /** Omitted where the caller offers nowhere to save a query to. */
  onSaveQuery?: () => void;
  onExecuteQuery: () => void;
  onCancelQuery: () => void;
  /**
   * The transaction trio, supplied together or not at all. A caller that cannot
   * run transactions omits all three and BEGIN/COMMIT/ROLLBACK do not render —
   * the embedded shell passed `noop` for them and, once it started passing real
   * provider metadata, showed three buttons that did nothing (#427).
   */
  onBeginTransaction?: () => void;
  onCommitTransaction?: () => void;
  onRollbackTransaction?: () => void;
  /** Omitted where the caller cannot run sandboxed (auto-rolled-back) queries. */
  onTogglePlayground?: () => void;
  /** Omitted where the provider declares no inline row editing (issue #269). */
  onToggleEditing?: () => void;
  /** Omitted where the caller offers no data import. */
  onImport?: () => void;
}

export const QueryToolbar = React.memo(function QueryToolbar({
  activeConnection,
  metadata,
  isExecuting,
  playgroundMode,
  transactionActive,
  editingEnabled,
  onSaveQuery,
  onExecuteQuery,
  onCancelQuery,
  onBeginTransaction,
  onCommitTransaction,
  onRollbackTransaction,
  onTogglePlayground,
  onToggleEditing,
  onImport,
}: QueryToolbarProps) {
  // Bundled so the three cannot be half-supplied: a caller offering BEGIN without
  // COMMIT would strand the user inside a transaction it cannot close.
  const transaction =
    onBeginTransaction && onCommitTransaction && onRollbackTransaction
      ? { begin: onBeginTransaction, commit: onCommitTransaction, rollback: onRollbackTransaction }
      : null;
  // The group's border and separator are chrome for its members; with no member to
  // show, the whole group goes rather than leaving an empty rule (#427).
  const hasGroupControls = transaction !== null || !!onTogglePlayground || !!onToggleEditing || !!onImport;

  return (
    <>
      {/* Playground Mode Banner */}
      {playgroundMode && (
        <div className="hidden md:flex items-center justify-center gap-2 px-4 py-1 bg-success-tint/10 border-b border-success-tint/20 text-success">
          <FlaskConical strokeWidth={1.5} className="w-3 h-3" />
          <span className="text-xs font-medium">Sandbox Mode — All changes will be auto-rolled back</span>
        </div>
      )}

      {/* Desktop Query Toolbar */}
      <div className="hidden md:flex items-center justify-between px-4 py-1.5 bg-surface border-b border-hairline">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 px-2 py-0.5 rounded bg-hue-blue-tint/5 border border-hue-blue-tint/10">
            <Terminal strokeWidth={1.5} className="w-3 h-3 text-hue-blue" />
            <span className="text-xs font-medium text-hue-blue">Query</span>
          </div>
          {/* The separator is chrome for Save; with Save withheld it would be a rule
              standing alone, the same reason the control group drops its border (#427). */}
          {onSaveQuery && (
            <>
              <div className="h-4 w-px bg-fill" />
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-2"
                onClick={onSaveQuery}
              >
                <Save strokeWidth={1.5} className="w-3 h-3" /> Save
              </Button>
            </>
          )}
        </div>
        {isExecuting ? (
          <CancelQueryButton mode={cancelControlMode(metadata)} onCancel={onCancelQuery} className="gap-2" />
        ) : (
          <Button
            size="sm"
            className="bg-brand-solid hover:bg-brand-solid-hover text-white font-medium text-xs h-7 px-4 gap-2"
            onClick={onExecuteQuery}
            disabled={!activeConnection}
          >
            <Play strokeWidth={1.5} className="w-3 h-3 fill-current" />
            RUN
          </Button>
        )}

        {/* Transaction Controls + Playground + Import + Edit */}
        {activeConnection && metadata?.capabilities.queryLanguage === "sql" && hasGroupControls && (
          <div className="flex items-center gap-1 ml-2 pl-2 border-l border-hairline-strong">
            {transaction !== null &&
              (transactionActive ? (
                <>
                  <span className="text-[0.625rem] font-medium text-warning px-1.5 py-0.5 bg-warning-tint/10 rounded border border-warning-tint/20 mr-1">
                    TXN
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs font-medium text-success hover:text-success-bright hover:bg-success-tint/10 dark:hover:bg-success-tint/10 gap-1"
                    onClick={transaction.commit}
                  >
                    COMMIT
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs font-medium text-danger hover:text-danger-bright hover:bg-danger-tint/10 dark:hover:bg-danger-tint/10 gap-1"
                    onClick={transaction.rollback}
                  >
                    ROLLBACK
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-1"
                  onClick={transaction.begin}
                  disabled={playgroundMode}
                >
                  BEGIN
                </Button>
              ))}

            {onTogglePlayground && (
              <Button
                size="sm"
                variant="ghost"
                className={cn(
                  "h-7 text-xs font-medium gap-1",
                  playgroundMode
                    ? "text-success bg-success-tint/10 hover:bg-success-tint/20 dark:hover:bg-success-tint/20"
                    : "text-fg-muted hover:text-fg-bright",
                )}
                onClick={onTogglePlayground}
                disabled={transactionActive}
                title="Playground mode: queries are auto-rolled back"
              >
                <FlaskConical strokeWidth={1.5} className="w-3 h-3" />
                SANDBOX
              </Button>
            )}

            {onToggleEditing && (
              <Button
                size="sm"
                variant="ghost"
                className={cn(
                  "h-7 text-xs font-medium gap-1",
                  editingEnabled
                    ? "text-warning bg-warning-tint/10 hover:bg-warning-tint/20 dark:hover:bg-warning-tint/20"
                    : "text-fg-muted hover:text-fg-bright",
                )}
                onClick={onToggleEditing}
                title="Enable inline data editing"
              >
                <Pencil strokeWidth={1.5} className="w-3 h-3" />
                EDIT
              </Button>
            )}

            {onImport && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs font-medium text-fg-muted hover:text-fg-bright gap-1"
                onClick={onImport}
                title="Import data from CSV/JSON"
              >
                <Upload strokeWidth={1.5} className="w-3 h-3" />
                IMPORT
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
});
