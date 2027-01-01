"use client";

import React, { type RefObject } from "react";
import type { DatabaseConnection } from "@/lib/types";
import { engineRefusal } from "@/lib/catalog/client-catalog";
import { connectionPulseTitle, type ConnectionPulse } from "@/hooks/use-connection-pulse";
import type { QueryEditorRef } from "@/components/QueryEditor";
import { CancelQueryButton, type CancelControlMode } from "./QueryToolbar";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  TextAlignStart,
  Bot,
  ChevronDown,
  Copy,
  Database,
  PenLine,
  Gauge,
  KeyRound,
  ShieldCheck,
  LogOut,
  EllipsisVertical,
  Pencil,
  Play,
  CirclePlay,
  Plus,
  Save,
  Settings,
  Trash2,
  Upload,
  User,
  Zap,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { GitHubRepoLink } from "@/components/github-repo-link";
import { ReadOnlyMarker, showsReadOnlyMarker } from "@/components/read-only-marker";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { ThemeToggle } from "@/components/theme-toggle";
import { writeToClipboard } from "@/components/copy-button";
import { toast } from "sonner";

interface StudioMobileHeaderProps {
  connections: DatabaseConnection[];
  activeConnection: DatabaseConnection | null;
  connectionPulse: ConnectionPulse | null;
  user: { role?: string } | null;
  isAdmin: boolean;
  activeMobileTab: "database" | "schema" | "editor";
  isExecuting: boolean;
  queryEditorRef: RefObject<QueryEditorRef | null>;
  transactionActive: boolean;
  playgroundMode: boolean;
  editingEnabled: boolean;
  onSelectConnection: (conn: DatabaseConnection) => void;
  /**
   * Opens the connection dialog. Omitted while the server refuses custom connections
   * (`ALLOW_CUSTOM_CONNECTIONS`), and neither Add item is then rendered.
   */
  onAddConnection?: () => void;
  onLogout: () => void;
  onSaveQuery: () => void;
  onClearQuery: () => void;
  onExecuteQuery: () => void;
  onCancelQuery: () => void;
  /**
   * What the Cancel control can do on this connection (`cancelControlMode`, #1364), as in
   * `QueryToolbar`. Omitted means the provider can cancel.
   */
  cancelMode?: CancelControlMode;
  /**
   * The transaction trio, supplied together or not at all — the same contract
   * `QueryToolbar` states. A caller whose provider declares no transaction session
   * omits all three and BEGIN/COMMIT/ROLLBACK do not render, instead of offering
   * three items that answer HTTP 400 (#464).
   */
  onBeginTransaction?: () => void;
  onCommitTransaction?: () => void;
  onRollbackTransaction?: () => void;
  /**
   * Omitted where the caller cannot run sandboxed queries: the sandbox auto-rolls-back
   * through the same transaction route, so it is withheld with the trio (#464).
   */
  onTogglePlayground?: () => void;
  /** Omitted where the provider declares no inline row editing (issue #269). */
  onToggleEditing?: () => void;
  onImport: () => void;
  onExplain?: () => void;
  /**
   * False where the provider declares `supportsSqlFormat: false`, the capability the editor's own Format button
   * and menu entry read; the "Format SQL" item is then not rendered. Omitted means Format is offered.
   */
  offersFormat?: boolean;
  /**
   * Asks the agent about what the editor is holding (#331 T3). It replaced a button
   * that toggled the in-editor AI chat through `queryEditorRef`; the chat is gone,
   * and WHAT to ask about is the shell's decision rather than this header's.
   *
   * Omitted while the agent runtime is off — the same rule `onToggleEditing` above
   * follows, and the control is then not rendered at all.
   */
  onAskAgent?: () => void;
}

export const StudioMobileHeader = React.memo(function StudioMobileHeader({
  connections,
  activeConnection,
  connectionPulse,
  user,
  isAdmin,
  activeMobileTab,
  isExecuting,
  queryEditorRef,
  transactionActive,
  playgroundMode,
  editingEnabled,
  onSelectConnection,
  onAddConnection,
  onLogout,
  onSaveQuery,
  onClearQuery,
  onExecuteQuery,
  onCancelQuery,
  cancelMode = "cancel",
  onBeginTransaction,
  onCommitTransaction,
  onRollbackTransaction,
  onTogglePlayground,
  onToggleEditing,
  onImport,
  onExplain,
  offersFormat = true,
  onAskAgent,
}: StudioMobileHeaderProps) {
  const router = useRouter();
  const engineCatalog = useEngineCatalog();
  // Bundled so the three cannot be half-supplied, the rule QueryToolbar follows: an
  // item that BEGINs without one that COMMITs would strand the user inside a
  // transaction it cannot close.
  const transaction =
    onBeginTransaction && onCommitTransaction && onRollbackTransaction
      ? { begin: onBeginTransaction, commit: onCommitTransaction, rollback: onRollbackTransaction }
      : null;

  return (
    <header className="md:hidden border-b border-hairline bg-surface/95 backdrop-blur-xl sticky top-0 z-30">
      {/* Row 1: DB Selector + Connection Info + User */}
      <div className="h-12 flex items-center justify-between px-3">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-2 gap-1 bg-overlay dark:bg-overlay border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill text-fg-secondary max-w-[160px]"
              >
                <Database strokeWidth={1.5} className="w-3 h-3 text-brand shrink-0" />
                <span className="truncate text-xs font-medium">
                  {activeConnection ? activeConnection.name : "Select DB"}
                </span>
                <ChevronDown strokeWidth={1.5} className="w-3 h-3 text-fg-muted shrink-0" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64 bg-raised border-hairline-strong">
              {connections.length === 0 ? (
                onAddConnection && (
                  <DropdownMenuItem onClick={onAddConnection} className="text-fg-tertiary cursor-pointer">
                    <Plus strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Add Connection
                  </DropdownMenuItem>
                )
              ) : (
                <>
                  {connections.map((c) => {
                    // Marked as every list marks a connection whose type no served engine has; the pick goes to the
                    // shell's setter, which refuses it by name.
                    const refusal = engineRefusal(engineCatalog, c.type);
                    return (
                      <DropdownMenuItem
                        key={c.id}
                        onClick={() => onSelectConnection(c)}
                        className={cn(
                          "cursor-pointer",
                          activeConnection?.id === c.id && "bg-brand-solid/20 text-brand",
                        )}
                      >
                        <Database strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" />
                        <span className="truncate">{c.name}</span>
                        {refusal !== null && (
                          <span className="ml-auto text-[0.625rem] text-fg-muted shrink-0" title={refusal.sentence}>
                            {refusal.word}
                          </span>
                        )}
                        {activeConnection?.id === c.id && (
                          <div className="ml-auto w-1.5 h-1.5 rounded-full bg-brand-tint" />
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                  {onAddConnection && (
                    <DropdownMenuItem
                      onClick={onAddConnection}
                      className="text-fg-muted cursor-pointer border-t border-hairline mt-1"
                    >
                      <Plus strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Add New
                    </DropdownMenuItem>
                  )}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {activeConnection && showsReadOnlyMarker(engineCatalog, activeConnection) && <ReadOnlyMarker />}
          {activeConnection &&
            (connectionPulse === "not-checked" ? (
              <span className="text-xs text-fg-muted font-medium px-1.5 py-0.5 rounded bg-fill">Not checked</span>
            ) : (
              <span className="text-xs text-success font-medium px-1.5 py-0.5 rounded bg-success-tint/10">Online</span>
            ))}
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-fg-muted hover:text-hue-purple"
            onClick={() => router.push("/monitoring")}
          >
            <Gauge strokeWidth={1.5} className="w-3.5 h-3.5" />
          </Button>
          {/* Sized as the icon buttons beside it (h-8 w-8), not as the desktop's inline icon. */}
          <GitHubRepoLink className="h-8 w-8 shrink-0 text-fg-tertiary hover:text-fg-bright" />
          {connectionPulse && (
            <div
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-fill"
              title={connectionPulseTitle(connectionPulse)}
            >
              <div
                className={cn(
                  "w-1.5 h-1.5 rounded-full",
                  connectionPulse === "healthy" && "bg-success-tint animate-pulse",
                  connectionPulse === "degraded" && "bg-warning-tint",
                  connectionPulse === "error" && "bg-danger-tint",
                  connectionPulse === "not-checked" && "bg-fg-subtle",
                )}
              />
            </div>
          )}
          {user && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
                  <User strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-tertiary" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="bg-raised border-hairline-strong">
                {isAdmin && (
                  <DropdownMenuItem onClick={() => router.push("/admin")} className="cursor-pointer">
                    <Settings strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Admin Dashboard
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => router.push("/monitoring")} className="cursor-pointer">
                  <Gauge strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Monitoring
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => router.push("/settings/mcp")} className="cursor-pointer">
                  <KeyRound strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> MCP
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => router.push("/settings/authenticator")} className="cursor-pointer">
                  <ShieldCheck strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Sign-in security
                </DropdownMenuItem>
                <div className="border-t border-hairline my-1" />
                {/*
                 * A button, deliberately NOT a `DropdownMenuItem`: an item is a
                 * `menuitem`, and a button inside one is two interactive roles in the
                 * same row. It also carries its own label rather than borrowing a
                 * caption from this menu, so the embedded surface — where the toggle
                 * renders nothing — is left with no orphan row (#401).
                 */}
                <ThemeToggle showLabel className="w-full px-2 py-1.5 text-sm" />
                <div className="border-t border-hairline my-1" />
                <DropdownMenuItem onClick={onLogout} className="text-danger cursor-pointer">
                  <LogOut strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Logout
                </DropdownMenuItem>
                <div className="border-t border-hairline mt-1 pt-1 px-2 pb-1">
                  <span className="text-xs text-fg-muted font-mono">v{process.env.NEXT_PUBLIC_APP_VERSION}</span>
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Row 2: Actions + RUN (only show when on editor tab) */}
      {activeMobileTab === "editor" && (
        <div className="h-10 flex items-center justify-between px-3 border-t border-hairline bg-sunken">
          <div className="flex items-center gap-1 min-w-0">
            {/*
              Says what it DOES, not what it opens (review of #331 T3). Labelling it
              "Agent" put a second control with that name and that icon on the editor
              tab, beside `MobileNav`'s, which opens the panel and asks nothing, and
              the two were told apart by nothing a user can see. This one carries the
              editor's statement in with it, so it names the statement.

              `shrink` overrides the Button base's `shrink-0` so the longer label
              gives way to RUN instead of pushing it off a narrow screen; the label
              then truncates, which needs `min-w-0` on both the row and the span.
            */}
            {onAskAgent && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 gap-1 text-xs font-medium text-fg-muted hover:text-brand shrink min-w-0"
                onClick={onAskAgent}
              >
                <Bot strokeWidth={1.5} className="w-3 h-3" />
                <span className="truncate min-w-0">Ask about this query</span>
              </Button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="h-7 px-2 gap-1 text-xs text-fg-muted">
                  <EllipsisVertical strokeWidth={1.5} className="w-3 h-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="bg-raised border-hairline-strong w-48">
                {offersFormat && (
                  <DropdownMenuItem onClick={() => queryEditorRef.current?.format()} className="cursor-pointer text-xs">
                    <TextAlignStart strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Format SQL
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => {
                    // `writeToClipboard` rather than `navigator.clipboard` directly (B43):
                    // that API is absent over plain HTTP off loopback, which several
                    // distribution channels are, and this menu closes on click — a toast is
                    // the only place left to say the clipboard is still empty.
                    // The header no longer receives `currentQuery` (X5): it changed on every
                    // keystroke and re-rendered this memoized header, and the fallback it
                    // provided was dead — the editor is mounted on every surface that can
                    // reach this menu item.
                    const query = queryEditorRef.current?.getValue() ?? "";
                    void writeToClipboard(query).then((copied) => {
                      if (!copied) toast.error("Could not copy the query — select the text and copy it yourself");
                    });
                  }}
                  className="cursor-pointer text-xs"
                >
                  <Copy strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Copy Query
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onClearQuery} className="cursor-pointer text-xs text-danger">
                  <Trash2 strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Clear
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onSaveQuery} className="cursor-pointer text-xs">
                  <Save strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Save Query
                </DropdownMenuItem>

                {onExplain && (
                  <>
                    <DropdownMenuSeparator className="bg-fill" />
                    <DropdownMenuItem onClick={onExplain} className="cursor-pointer text-xs text-hue-amber">
                      <Zap strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Explain Plan
                    </DropdownMenuItem>
                  </>
                )}

                <DropdownMenuSeparator className="bg-fill" />
                <div className="px-2 py-1">
                  <span className="text-[0.625rem] font-medium text-fg-subtle">Advanced</span>
                </div>

                {transaction !== null &&
                  (!transactionActive ? (
                    <DropdownMenuItem
                      onClick={transaction.begin}
                      className="cursor-pointer text-xs"
                      disabled={!activeConnection}
                    >
                      <CirclePlay strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> BEGIN Transaction
                    </DropdownMenuItem>
                  ) : (
                    <>
                      <DropdownMenuItem onClick={transaction.commit} className="cursor-pointer text-xs text-success">
                        <CirclePlay strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> COMMIT
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={transaction.rollback} className="cursor-pointer text-xs text-danger">
                        <CirclePlay strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> ROLLBACK
                      </DropdownMenuItem>
                    </>
                  ))}

                {onTogglePlayground && (
                  <DropdownMenuItem onClick={onTogglePlayground} className="cursor-pointer text-xs">
                    <Pencil strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" />
                    {playgroundMode ? "Disable Sandbox" : "Enable Sandbox"}
                  </DropdownMenuItem>
                )}

                {onToggleEditing && (
                  <DropdownMenuItem onClick={onToggleEditing} className="cursor-pointer text-xs">
                    <PenLine strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" />
                    {editingEnabled ? "Disable Editing" : "Enable Editing"}
                  </DropdownMenuItem>
                )}

                <DropdownMenuItem onClick={onImport} className="cursor-pointer text-xs" disabled={!activeConnection}>
                  <Upload strokeWidth={1.5} className="w-3.5 h-3.5 mr-2" /> Import Data
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Status badges */}
            {transactionActive && (
              <span className="text-[0.625rem] font-medium text-warning px-1.5 py-0.5 rounded bg-warning-tint/10 border border-warning-tint/20">
                TXN
              </span>
            )}
            {playgroundMode && (
              <span className="text-[0.625rem] font-medium text-hue-purple px-1.5 py-0.5 rounded bg-hue-purple-tint/10 border border-hue-purple-tint/20">
                SANDBOX
              </span>
            )}
          </div>

          {isExecuting ? (
            <CancelQueryButton mode={cancelMode} onCancel={onCancelQuery} className="gap-1.5" />
          ) : (
            <Button
              size="sm"
              className="bg-brand-solid hover:bg-brand-solid-hover text-white font-medium text-xs h-7 px-4 gap-1.5"
              onClick={onExecuteQuery}
              disabled={!activeConnection}
            >
              <Play strokeWidth={1.5} className="w-3 h-3 fill-current" />
              RUN
            </Button>
          )}
        </div>
      )}
    </header>
  );
});
