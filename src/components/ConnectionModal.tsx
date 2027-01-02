"use client";

import { type ReactNode, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DatabaseConnection,
  ConnectionEnvironment,
  ENVIRONMENT_COLORS,
  ENVIRONMENT_LABELS,
  SSLMode,
} from "@/lib/types";
import {
  Database,
  Zap,
  Globe,
  Link,
  CircleCheck,
  CircleX,
  TriangleAlert,
  ClipboardPaste,
  Lock,
  ChevronDown,
  Terminal,
  Settings2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  connectionFieldLabel,
  connectionFieldPlaceholder,
  engineConnectionForm,
  isFileBased,
  offersSshTunnel,
  READ_ONLY_FIXED_HINT,
  READ_ONLY_TOGGLE_HINT,
  sslPanelOffered,
  type ConnectionField,
} from "@/lib/db-ui-config";
import { type BodyFieldDescriptor, isBodyConnectionField, savedFieldValues } from "@/lib/db/connection-fields";
import { connectionFormLayout, type DrawnField } from "@/lib/db/connection-field-layout";
import { savedDeclaredValues } from "@/lib/db/connection-form";
import {
  ConnectionFieldControl,
  ConnectionFieldGroupRow,
  DeclaredFieldHint,
  describedByHint,
} from "@/components/ConnectionFieldControl";
import { ContainerListControl } from "@/components/ContainerListControl";
import { motion, AnimatePresence } from "framer-motion";
import { CONNECTION_FORM_DEFAULTS, type ConnectionForm, useConnectionForm } from "@/hooks/use-connection-form";
import type { ListDatabasesAnswer } from "@/hooks/use-container-list";
import { useIsMobile } from "@/hooks/use-mobile";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { ConnectionEnginePicker, type ConnectionEnginePickerHandle } from "@/components/ConnectionEnginePicker";
import { WireCompatibilityHint } from "@/components/WireCompatibilityHint";
import { ConnectionImportPanel } from "@/components/ConnectionImportPanel";
import type { ServerImportAnswer } from "@/lib/connection-import";
import type { ServerPasteAnswer } from "@/lib/connection-string-parser";
import { unavailableConnectionNotice } from "@/lib/connection-availability";

/**
 * What each SSL mode actually does, in the panel where it is chosen.
 *
 * `verify-system` is the one that needs the sentence most (D26): without it a reader cannot
 * tell it from `verify-ca` and goes looking for a CA file that mode does not want. The
 * SSLMode union is published (src/lib/types.ts), so this Record is exhaustive by type - a
 * mode added there without copy here fails typecheck rather than rendering an empty hint.
 */
const SSL_MODE_HINTS: Record<SSLMode, string> = {
  disable: "Plaintext. Nothing is encrypted.",
  require: "Encrypts but verifies nothing - any certificate is accepted, including a forged one.",
  "verify-system":
    "Encrypts and verifies the certificate chain and host name against the system trust store - no certificate to paste. Use this for a managed endpoint whose certificate a public authority signed.",
  "verify-ca": "Encrypts and verifies the chain against the CA certificate below. Paste one for a private CA.",
  "verify-full":
    "Encrypts and verifies the chain against the CA certificate below, and that it names the host you typed.",
};

/**
 * The id of the Host box's refusal, drawn right under the box so the person sees why an address was not split
 * without scrolling to the result banner, which repeats it.
 */
const HOST_ERROR_ID = "host-error";

/**
 * A statement that fixes a refusal, under the refusal's sentence: monospace, wrapped anywhere so a long key never
 * scrolls the dialog sideways, with a Copy button that writes exactly the statement. The sentence above still holds
 * the statement, so a host that shows only the message loses nothing.
 */
function FixStatement({ statement }: { readonly statement: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <pre
        data-testid="connection-fix-statement"
        className="whitespace-pre-wrap break-all rounded-md border border-hairline bg-panel p-2 font-mono text-xs text-fg"
      >
        {statement}
      </pre>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard.writeText(statement).then(() => setCopied(true));
          }}
          className="h-7 px-3 text-xs"
        >
          Copy
        </Button>
        <output data-testid="connection-fix-statement-copied" className="text-xs text-fg-muted">
          {copied ? "Copied" : ""}
        </output>
      </div>
    </div>
  );
}

export interface ConnectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnect: (conn: DatabaseConnection) => void;
  /**
   * The connection to edit. A host may hand any record it holds: one whose type the dialog's engine catalog does not
   * serve (the page's, or the library's in the published dialog), has no type, has a type that is not text, or names
   * an engine only refused packages name is refused by name in place of the form when the dialog opens, whether it was
   * handed the record open or closed, and nothing is tested or saved for it.
   */
  editConnection?: DatabaseConnection | null;
  /** Optional API adapter: when provided, bypasses the built-in /api/db/test-connection fetch. */
  onTestConnection?: (
    connection: DatabaseConnection,
  ) => Promise<{ success: boolean; latency?: number; error?: string; fixStatement?: string }>;
  /**
   * Optional API adapter: when provided, bypasses the built-in POST /api/db/connection-containers, which reads the names
   * the List button beside the Database box offers. A host that passes `onTestConnection` passes this one as well to
   * keep the button: without it that dialog draws none, since Studio's own route may not be there to ask.
   *
   * It opens `connection` once, reads the names at the top of the engine's object tree and closes the session; where
   * that fails it answers the failure's own words. Where the engine's manifest states a server level
   * (`connection.serverLevel`), it leaves that level's field out of what it opens and opens the server's own session,
   * since the tree lists the server's names only without it. A connection that names its database in another field of
   * that level (`connection.serverLevel.alsoNamedBy`) opens that database alone and has no list, so it answers a refusal
   * and opens nothing. Since the level's field is left out, the dialog adds nothing about the name in the box after a
   * failure of such an engine.
   */
  onListDatabases?: (connection: DatabaseConnection) => Promise<ListDatabasesAnswer>;
  /**
   * Optional API adapter: when provided, bypasses the built-in POST /api/connections/import for an import read on the
   * server. Handed the engine's type and the pasted text, it answers what that route answers.
   */
  onReadConnectionImport?: (type: string, text: string) => Promise<ServerImportAnswer>;
  /**
   * Optional API adapter: when provided, bypasses the built-in POST /api/connections/paste for a paste a provider
   * package's reader reads on the server. Handed the engine's type and the claimed text, it answers what that route
   * answers.
   */
  onReadConnectionPaste?: (type: string, text: string) => Promise<ServerPasteAnswer>;
}

/** Draws the engines not in use with what adds one: below the cards, and under a pasted address of one. */
export interface UnusedEnginesSlot {
  readonly list: (query: string) => ReactNode;
  readonly pasted: (engine: string) => ReactNode;
  /** What a screen reader hears of both, drawn once. */
  readonly announcements: ReactNode;
}

/**
 * The dialog's props in Studio's own pages: the published props and the AI access panel (#3632). The published
 * `ConnectionModal` (src/workspace/library-components.tsx) declares `ConnectionModalProps` alone and hands no panel, so
 * the package's declarations carry neither the member nor the form it is handed.
 */
export interface StudioConnectionModalProps extends ConnectionModalProps {
  /**
   * The AI access panel the standalone app draws for the chosen engine, handed the form and the connection being
   * edited: drawn last, after the connection's settings (query timeout, no-scan, read-only), for every engine. Only the
   * app's shell (src/components/studio/StudioOverlays.tsx) passes one.
   */
  aiAccessPanel?: (form: ConnectionForm, editConnection: DatabaseConnection | null) => ReactNode;
  /** What the app draws of the engines not in use for an administrator; absent for everybody else. */
  unusedEngines?: UnusedEnginesSlot;
  /** The text the engine search opens with. */
  initialSearch?: string;
}

export function ConnectionModal({
  isOpen,
  onClose,
  onConnect,
  editConnection,
  onTestConnection,
  onListDatabases,
  onReadConnectionImport,
  onReadConnectionPaste,
  aiAccessPanel,
  unusedEngines,
  initialSearch,
}: StudioConnectionModalProps) {
  const isMobile = useIsMobile();
  const engineCatalog = useEngineCatalog();
  const form = useConnectionForm({
    isOpen,
    onClose,
    onConnect,
    editConnection,
    onTestConnection,
    onReadConnectionImport,
    onReadConnectionPaste,
    canAddEngines: unusedEngines !== undefined,
  });
  const {
    // Connection fields
    type,
    setType,
    name,
    setName,
    host,
    setHost,
    setPort,
    connectionString,
    connectionMode,
    environment,
    setEnvironment,

    // UI state
    isTesting,
    testResult,
    setTestResult,
    withdrawResult,
    pasteInput,
    setPasteInput,
    showPasteInput,
    setShowPasteInput,
    isEditMode,

    // Handlers
    handleTestConnection,
    handleConnect,
    handlePasteConnectionString,

    // Derived data
    dbTypes,
    pasteFormats,
    editRefusal,
  } = form;

  /**
   * The notice that refuses an edit target the dialog's engine catalog does not serve (`editRefusal`), in the wording
   * the shells' pickers use; null for every other target and in create mode.
   */
  const editNotice =
    editRefusal === null ? null : unavailableConnectionNotice({ name: editConnection?.name }, editRefusal);

  /**
   * Whether the server's names can be listed for this connection: not where a host answers Test Connection itself and
   * lists none, and not for an editable copy of a seed (`seed:<id>`), whose fields the server reads from the operator's
   * file, so its route refuses what is typed here.
   */
  const offersList =
    (onListDatabases !== undefined || onTestConnection === undefined) && !editConnection?.id?.startsWith("seed:");

  /** The answer panel, so the press that produced it can bring it on screen (below). */
  const testResultRef = useRef<HTMLDivElement | null>(null);

  /** The engine picker, which Escape reaches before the dialog closes. */
  const pickerRef = useRef<ConnectionEnginePickerHandle | null>(null);

  /** Turns the form to `chosen`, an engine other than the one it holds, picked in the engine picker. */
  const chooseEngine = (chosen: string) => {
    // The chosen engine's form, from its entry in the page's catalog, for every served engine.
    const cfg = engineConnectionForm(engineCatalog, chosen);
    setType(chosen);
    if (cfg.defaultPort) setPort(cfg.defaultPort);
    /*
     * `localhost` IS NOT AN ENDPOINT URL, and this box held it. An engine whose whole
     * address is one URL (its form lists no port) was offered the generic host
     * default, so a reader who picked it, typed nothing
     * and pressed Test Connection was refused for a value Studio put there. Measured
     * in a browser: the box read `localhost` under the label "Endpoint URL", beside a
     * placeholder showing `opc.tcp://plc.example.net:4840/`. Only the UNTOUCHED default
     * is cleared, so nothing a reader typed is lost, and it comes back when they pick
     * an engine that is addressed by host and port.
     */
    const addressIsOneUrl = !cfg.connectionFields.includes("port");
    if (addressIsOneUrl && host === CONNECTION_FORM_DEFAULTS.host) setHost("");
    if (!addressIsOneUrl && host === "") setHost(CONNECTION_FORM_DEFAULTS.host);
    setTestResult(null);
  };

  /**
   * Escape clears a search typed in the engine picker, else closes a list Change opened, else closes the dialog.
   * Asked here, on the shell's own prop: Radix listens on the document in the capture phase, so a key handler inside the
   * picker would run after the dialog closed.
   */
  const undoInPickerFirst = (event: KeyboardEvent) => {
    if (pickerRef.current?.escape(event.target)) event.preventDefault();
  };

  const formContent = (
    <>
      {/* Progress bar — fixed top */}
      <div className="shrink-0 h-2 w-full bg-brand-solid/20">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: "100%" }}
          className="h-full bg-brand-tint shadow-[0_0_15px_rgba(59,130,246,0.5)]"
        />
      </div>

      {/*
        Scrollable body. A change to any field in it withdraws the result banner (SF-043): a Test result describes the
        fields it ran on, and stood beside a changed key or user as if it still did.
      */}
      <div className="flex-1 overflow-y-auto p-4 md:p-8" onChangeCapture={withdrawResult}>
        <div className="mb-4 md:mb-8">
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2 rounded-xl bg-brand-tint/10 border border-brand-tint/20">
              <Zap strokeWidth={1.5} className="w-5 h-5 text-brand" />
            </div>
            <h2 className="text-xs md:text-[0.8125rem] font-medium">
              {isEditMode ? "Edit Connection" : "New Connection"}
            </h2>
          </div>
          <div className="flex items-center justify-between">
            <p className="text-xs text-fg-muted">
              {isEditMode
                ? "Update your database connection parameters."
                : "Configure your database connection parameters securely."}
            </p>
            {!isEditMode && (
              <button
                onClick={() => setShowPasteInput(!showPasteInput)}
                className="flex items-center gap-1.5 text-xs font-medium text-brand hover:text-brand-bright transition-colors px-2 py-1 rounded-md hover:bg-brand-tint/10"
              >
                <ClipboardPaste strokeWidth={1.5} className="w-3 h-3" />
                Paste URL
              </button>
            )}
          </div>
        </div>

        {/* Paste Connection String Input */}
        <AnimatePresence>
          {showPasteInput && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="mb-6 overflow-hidden"
            >
              <div className="p-3 rounded-lg border border-brand-tint/20 bg-brand-tint/5 space-y-2">
                <Label className="text-xs font-medium text-brand">Paste Connection URL</Label>
                <div className="flex gap-2">
                  <Input
                    value={pasteInput}
                    onChange={(e) => setPasteInput(e.target.value)}
                    placeholder="scheme://user:pass@host:port/database"
                    // A pasted URL can carry a password or a token: never offered back by the browser, never spell-checked.
                    autoComplete="off"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="off"
                    className="h-9 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 text-xs font-mono flex-1"
                    onKeyDown={(e) => e.key === "Enter" && handlePasteConnectionString()}
                  />
                  <Button
                    size="sm"
                    onClick={handlePasteConnectionString}
                    className="bg-brand-solid hover:bg-brand-solid-hover text-white h-9 px-4 text-xs font-medium"
                  >
                    Parse
                  </Button>
                </div>
                {pasteFormats !== "" && (
                  <p data-testid="paste-formats" className="text-xs text-fg-muted">
                    Supports: {pasteFormats}
                  </p>
                )}
                {/*
                  The result box below is no live region, so what a paste answers other than a filled form is heard
                  here. Mounted with the paste box and empty until then, so a screen reader announces the sentence.
                */}
                <output data-testid="paste-answer" className="sr-only">
                  {testResult !== null && testResult.tone !== "success" ? testResult.message : ""}
                </output>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="space-y-4 md:space-y-6">
          {/* Connection Name - always visible */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 mb-1">
              <Database strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
              <Label htmlFor="name" className="text-xs font-medium text-fg-muted">
                Connection Name
              </Label>
            </div>
            <Input
              id="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My Database"
              className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs"
            />
          </div>

          {/* Environment Selector */}
          <div className="space-y-2">
            <Label className="text-xs font-medium text-fg-muted">Environment</Label>
            <div className="flex flex-wrap items-center gap-2">
              {(Object.keys(ENVIRONMENT_COLORS) as ConnectionEnvironment[]).map((env) => (
                <button
                  key={env}
                  onClick={() => setEnvironment(env)}
                  className={cn(
                    "flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all border",
                    environment === env
                      ? "border-edge bg-fill text-fg"
                      : "border-transparent text-fg-muted hover:text-fg-secondary hover:bg-fill",
                  )}
                >
                  <div className="w-2 h-2 rounded-full" style={{ backgroundColor: ENVIRONMENT_COLORS[env] }} />
                  {env === "other" ? "Other" : ENVIRONMENT_LABELS[env]}
                </button>
              ))}
            </div>
          </div>

          {/* The engine's fields and the connection's settings wait for the choice (`ChosenEngineForm`, below). */}
          <ConnectionEnginePicker
            ref={pickerRef}
            engines={dbTypes}
            unused={engineCatalog.notInUse ?? []}
            type={type}
            locked={isEditMode}
            onChoose={chooseEngine}
            unusedList={unusedEngines?.list}
            initialQuery={initialSearch}
          />
          {unusedEngines?.announcements}

          {type !== null && (
            <ChosenEngineForm
              type={type}
              form={form}
              offersList={offersList}
              onListDatabases={onListDatabases}
              aiAccess={aiAccessPanel?.(form, editConnection ?? null)}
            />
          )}

          {/*
            THE ANSWER COMES TO THE PRESS. This panel is the last child of the dialog's SCROLLING
            body while the buttons that produce it are pinned to the bottom, so on a form as long as
            this one the answer was painted under the footer: measured in a browser on one engine's
            form, 24 of its 163 pixels were on screen and not one character was readable, at every
            window size and in both themes - the reader pressed Test Connection and the screen did
            not change. It is no one engine's defect (the same measurement reproduces on two other
            engines' forms), and
            it is the only feedback the connect path has, so it is fixed here rather than recorded:
            when a result arrives, the panel scrolls itself into view.
          */}
          <AnimatePresence>
            {testResult && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                /*
                 * WHEN IT HAS A HEIGHT, not when it mounts. The panel opens from `height: 0`, so a
                 * scroll on mount aims at a box of no height at the very bottom of the body and
                 * lands it right back under the footer - which is what the first attempt at this did,
                 * measured in a browser: the press still looked like nothing happened. Framer's own
                 * completion callback is the moment the box is the size the reader will read.
                 */
                onAnimationComplete={() =>
                  // `block: "center"` rather than `nearest`: the footer overlays the body's last
                  // scroll position, so "just inside the viewport" is still behind the buttons.
                  // INSTANT, not smooth: a smooth scroll is still travelling when the reader (and a
                  // screenshot) looks, which is how the first two attempts at this still showed a
                  // dialog that had not moved.
                  testResultRef.current?.scrollIntoView({ block: "end", behavior: "auto" })
                }
                className="overflow-hidden"
              >
                <div
                  ref={testResultRef}
                  data-testid="connection-test-result"
                  data-tone={testResult.tone}
                  className={cn(
                    // `scroll-mb-28` is what keeps the scroll above the PINNED FOOTER: the footer
                    // overlays the bottom of the scrolling body, so an element scrolled flush to the
                    // container's bottom edge is still behind the buttons - measured, the answer
                    // landed at y=618 of a 720 window with the footer starting near 600, inside the
                    // window and unreadable. The margin is the footer's height and a little over.
                    "scroll-mb-28 flex items-center gap-2 p-3 rounded-lg border text-xs",
                    testResult.tone === "success"
                      ? "bg-success-tint/5 border-success-tint/20 text-success"
                      : testResult.tone === "warning"
                        ? "bg-warning-tint/5 border-warning-tint/20 text-warning"
                        : "bg-danger-tint/5 border-danger-tint/20 text-danger",
                  )}
                >
                  {testResult.tone === "success" ? (
                    <CircleCheck strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
                  ) : testResult.tone === "warning" ? (
                    <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <CircleX strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1 space-y-2">
                    {/*
                      A block that breaks a word longer than the line: a key-pair refusal carries a fingerprint and
                      public-key bodies with no space in them, which the banner's overflow-hidden parent would clip.
                    */}
                    <p data-testid="connection-test-message" className="leading-relaxed break-words">
                      {testResult.message}
                    </p>
                    {testResult.fixStatement !== undefined && <FixStatement statement={testResult.fixStatement} />}
                    {testResult.unusedEngine !== undefined && unusedEngines?.pasted(testResult.unusedEngine)}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Sticky footer */}
      <div className="shrink-0 bg-panel p-4 md:p-6 border-t border-hairline">
        <div className="flex flex-col-reverse gap-3 md:flex-row md:items-center md:justify-between">
          <Button
            variant="ghost"
            onClick={onClose}
            className="w-full md:w-auto text-fg-muted hover:text-fg hover:bg-fill dark:hover:bg-fill text-xs font-medium"
          >
            Cancel
          </Button>
          {/* Test and save only once an engine is chosen: a new connection names none until then. */}
          {type !== null && (
            <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-2">
              <Button
                variant="outline"
                onClick={handleTestConnection}
                disabled={isTesting}
                className="w-full md:w-auto border-hairline-strong dark:border-hairline-strong text-fg-tertiary hover:text-fg-bright hover:bg-fill dark:hover:bg-fill text-xs font-medium h-10 px-4"
              >
                {isTesting ? (
                  <div className="flex items-center gap-2">
                    {/* On an outline button, so the spinner follows the text ramp. */}
                    <div className="w-3 h-3 border-2 border-fg-tertiary/30 border-t-fg-tertiary rounded-full animate-spin" />
                    Testing...
                  </div>
                ) : (
                  "Test Connection"
                )}
              </Button>
              <Button
                onClick={handleConnect}
                disabled={
                  isTesting ||
                  (engineConnectionForm(engineCatalog, type).showConnectionStringToggle &&
                    connectionMode === "connectionString" &&
                    !connectionString.trim())
                }
                className="w-full md:w-auto min-w-0 md:min-w-[140px] bg-brand-solid hover:bg-brand-solid-hover text-white font-medium text-xs h-10 shadow-lg shadow-blue-900/20 group relative overflow-hidden"
              >
                {/*
                The label follows isTesting in the same render, never through an exit animation: AnimatePresence
                in "wait" mode kept "Connecting..." on this button until its fade-out ended, after the answer was
                already on screen (measured 2026-10-11 against a host that drops the packets).
              */}
                {isTesting ? (
                  <div className="flex items-center gap-2">
                    {/* Inside a solid blue button: white is right on either ground. */}
                    <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Connecting...
                  </div>
                ) : (
                  <div className="flex items-center gap-2">{isEditMode ? "Save Changes" : "Establish Connection"}</div>
                )}
              </Button>
            </div>
          )}
        </div>
      </div>
    </>
  );

  // Drawn in place of the form for a refused edit target: the notice and one Close, so nothing can be tested or saved,
  // and the record is never drawn as a new connection, which names no engine.
  const body =
    editNotice === null ? (
      formContent
    ) : (
      <div className="flex flex-col gap-4 p-6">
        <div className="flex items-start gap-3">
          <TriangleAlert strokeWidth={1.5} className="w-4 h-4 mt-0.5 shrink-0 text-warning" />
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-medium text-fg">{editNotice.title}</h2>
            <p data-testid="connection-edit-refusal" className="text-xs leading-relaxed text-fg-muted break-words">
              {editNotice.description}
            </p>
          </div>
        </div>
        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose} className="text-xs font-medium">
            Close
          </Button>
        </div>
      </div>
    );
  const description = editNotice?.description ?? "Configure database connection parameters.";

  if (isMobile) {
    return (
      <Drawer
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DrawerContent
          className="max-h-[95dvh] bg-surface border-hairline text-fg p-0 flex flex-col"
          onEscapeKeyDown={undoInPickerFirst}
        >
          <DrawerHeader className="sr-only">
            <DrawerTitle>{isEditMode ? "Edit Connection" : "New Connection"}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          {body}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent
        className="sm:max-w-[500px] lg:max-w-[540px] max-h-[90vh] bg-surface border-hairline text-fg p-0 overflow-hidden shadow-2xl flex flex-col"
        showCloseButton={false}
        onEscapeKeyDown={undoInPickerFirst}
      >
        <DialogTitle className="sr-only">{isEditMode ? "Edit Connection" : "New Connection"}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        {body}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Everything the connection dialog draws under the chosen engine: the wire-compatibility hint, the import panel, the
 * address and field body, Advanced, the SSL / TLS and SSH panels, the connection's settings (query timeout, no-scan,
 * read-only) and the AI access panel a shell hands in. The settings are the connection's, not the engine's, and stand
 * after its fields so that they do not push the address and the login down. Drawn only once an engine is chosen, since
 * a new connection names none until the person chooses one; the dialog's footer draws Test Connection and Establish
 * Connection under the same condition.
 */
function ChosenEngineForm({
  type,
  form,
  offersList,
  onListDatabases,
  aiAccess,
}: {
  readonly type: string;
  readonly form: ConnectionForm;
  /** Whether the field its engine lets the server's list fill gets the List button. */
  readonly offersList: boolean;
  readonly onListDatabases: ConnectionModalProps["onListDatabases"];
  /** The shell's AI access panel, drawn last for every engine; absent in the published library. */
  readonly aiAccess: ReactNode;
}) {
  const {
    host,
    setHost,
    takeHostAddress,
    settleHost,
    hostError,
    hostHint,
    port,
    setPort,
    database,
    setDatabase,
    allowInsecureAuth,
    setAllowInsecureAuth,
    connectionString,
    setConnectionString,
    connectionMode,
    setConnectionMode,
    fieldValues,
    declaredValues,
    setFieldValue,
    isEditMode,
    showSSL,
    setShowSSL,
    sslMode,
    setSSLMode,
    caCert,
    setCaCert,
    clientCert,
    setClientCert,
    clientKey,
    setClientKey,
    showAdvanced,
    setShowAdvanced,
    showSSH,
    setShowSSH,
    sshEnabled,
    setSSHEnabled,
    sshHost,
    setSSHHost,
    sshPort,
    setSSHPort,
    sshUsername,
    setSSHUsername,
    sshAuthMethod,
    setSSHAuthMethod,
    sshPassword,
    setSSHPassword,
    sshPrivateKey,
    setSSHPrivateKey,
    sshPassphrase,
    setSSHPassphrase,
    queryTimeout,
    setQueryTimeout,
    skipObjectScan,
    setSkipObjectScan,
    offersObjectScanChoice,
    readOnly,
    setReadOnly,
    readOnlyControl,
    applyImported,
    readImportOnServer,
    credentialWarning,
    buildConnection,
    hostAddressRefusal,
    fieldRulesRefusal,
    withdrawResult,
  } = form;
  const engineCatalog = useEngineCatalog();

  // What an engine DECLARES for a connection field wins over this dialog's own words (#1085): an
  // engine that names a field differently says so in its catalog entry's connection form instead of growing an
  // `isX` branch here. An engine that declares nothing reads the dialog's own words below.
  const uiConfig = engineConnectionForm(engineCatalog, type);
  /**
   * The body's rows, from the engine's declared fields and their descriptors (src/lib/db/connection-field-layout.ts):
   * the dialog draws the address row itself and maps every other field through the one renderer, so it never asks
   * whether this engine takes a given field. A field shown under a condition (`fieldShownWhen`) is drawn while the
   * form's values as a save writes them meet it (`savedFieldValues`), the rule `buildConnection` writes by, so a select
   * left at None reads as its declared absent value in the dialog as in the saved connection.
   */
  const layout = connectionFormLayout(uiConfig, {
    ...savedFieldValues(fieldValues),
    ...savedDeclaredValues(uiConfig, declaredValues),
  });
  const takesInsecureAuthConsent = layout.takesInsecureAuthConsent;
  /** Whether this engine takes an SSH tunnel: Studio's grant, read from the engine's entry in the page's catalog. */
  const offersTunnel = offersSshTunnel(engineCatalog, type);
  /** Whether this engine's address has a port of its own, beside the host box. */
  const takesPort = layout.takesPort;
  const databaseLabel = connectionFieldLabel(uiConfig, "database", "Database Name");
  // The port box shares the Host row's label; an engine that declares a port label of its own gets it drawn above the
  // box, and every other engine's row stays as it was.
  const portLabel = connectionFieldLabel(uiConfig, "port", "");
  const portBox = (
    <Input
      id="port"
      value={port}
      onChange={(e) => setPort(e.target.value)}
      autoComplete="off"
      aria-describedby={describedByHint(uiConfig, "port")}
      className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs font-mono"
    />
  );

  /**
   * A field Test refuses empty (its declared rule has `required`), marked on its label with an asterisk drawn by CSS,
   * so the label's text stays the field's name, and on its box with `aria-required` (SF-043).
   */
  const isRequired = (field: ConnectionField): boolean => uiConfig.fieldRules?.[field]?.required !== undefined;
  const labelClass = (field: ConnectionField): string =>
    cn("text-xs font-medium text-fg-muted", isRequired(field) && "after:ml-0.5 after:text-danger after:content-['*']");
  const requiredProps = (field: ConnectionField) => (isRequired(field) ? { "aria-required": true as const } : {});

  /** One field the engine takes, drawn by its descriptor: a core field's, or one the engine declares for itself. */
  const fieldControl = ({
    field,
    descriptor,
  }: {
    readonly field: DrawnField;
    readonly descriptor: BodyFieldDescriptor;
  }) => {
    const control = {
      config: uiConfig,
      field,
      descriptor,
      value: isBodyConnectionField(field) ? fieldValues[field] : (declaredValues[field] ?? ""),
      onChange: setFieldValue,
      credentialWarning,
    };
    if (!offersList || field !== uiConfig.containerField) return <ConnectionFieldControl key={field} {...control} />;
    return (
      <ContainerListControl
        key={field}
        {...control}
        list={{
          connection: buildConnection,
          refusal: () => hostAddressRefusal() ?? fieldRulesRefusal(),
          onListDatabases,
        }}
        onPick={withdrawResult}
      />
    );
  };

  return (
    <>
      {/*
            Wire-compatible engines served by the selected driver (#424). Keyed by the type, so another engine's notes
            start closed, and with a prefix, since the import panel beside it is keyed by the type alone.
          */}
      <WireCompatibilityHint key={`wire-compat-${type}`} type={type} />

      {/*
            The import the selected engine declares, read from its entry rather than an isX branch, and only for a
            new connection. Keyed by the type, so a switch to another engine drops whatever the import had read.
          */}
      {!isEditMode && uiConfig.connectionImport !== undefined && (
        <ConnectionImportPanel
          key={type}
          declaration={uiConfig.connectionImport}
          readOnServer={readImportOnServer}
          onApply={applyImported}
        />
      )}

      <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
        <>
          {/* Connection string mode toggle */}
          {uiConfig.showConnectionStringToggle && (
            <div className="flex items-center gap-2 p-1 rounded-lg bg-panel border border-hairline">
              <button
                onClick={() => setConnectionMode("host")}
                className={cn(
                  "flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium transition-all",
                  connectionMode === "host"
                    ? "bg-brand-solid/20 text-brand border border-brand-tint/30"
                    : "text-fg-muted hover:text-fg-secondary",
                )}
              >
                <Globe strokeWidth={1.5} className="w-3 h-3" />
                Host / Port
              </button>
              <button
                onClick={() => setConnectionMode("connectionString")}
                className={cn(
                  "flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium transition-all",
                  connectionMode === "connectionString"
                    ? "bg-brand-solid/20 text-brand border border-brand-tint/30"
                    : "text-fg-muted hover:text-fg-secondary",
                )}
              >
                <Link strokeWidth={1.5} className="w-3 h-3" />
                Connection String
              </button>
            </div>
          )}

          {uiConfig.showConnectionStringToggle && connectionMode === "connectionString" ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center gap-2 mb-1">
                  <Link strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                  <Label htmlFor="connectionString" className="text-xs font-medium text-fg-muted">
                    {connectionFieldLabel(uiConfig, "connectionString", "Connection URI")}
                  </Label>
                </div>
                <Input
                  id="connectionString"
                  value={connectionString}
                  onChange={(e) => setConnectionString(e.target.value)}
                  placeholder={connectionFieldPlaceholder(uiConfig, "connectionString", "")}
                  autoComplete="off"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  aria-describedby={describedByHint(uiConfig, "connectionString")}
                  className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs font-mono"
                />
                <DeclaredFieldHint config={uiConfig} field="connectionString" />
              </div>
              <div className="space-y-2">
                <div className="flex items-center gap-2 mb-1">
                  <Database strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                  <Label htmlFor="database" className="text-xs font-medium text-fg-muted">
                    {databaseLabel} (optional override)
                  </Label>
                </div>
                {/* No engine hint: it says what an empty box opens, and here the string's path names that. */}
                <Input
                  id="database"
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder="Extracted from URI if not provided"
                  className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs font-mono"
                />
              </div>
            </>
          ) : isFileBased(uiConfig) ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 mb-1">
                <Database strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                <Label htmlFor="database" className="text-xs font-medium text-fg-muted">
                  {connectionFieldLabel(uiConfig, "database", "Database File Path")}
                </Label>
              </div>
              <Input
                id="database"
                value={database}
                onChange={(e) => setDatabase(e.target.value)}
                placeholder="/path/to/database file"
                aria-describedby={describedByHint(uiConfig, "database")}
                className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs font-mono"
              />
              <DeclaredFieldHint config={uiConfig} field="database" />
            </div>
          ) : (
            <>
              {/*
                    The body in the engine's own order (src/lib/db/connection-field-layout.ts): the address row the
                    dialog draws itself, and every other field through the one renderer, alone or in a row, so a box
                    exists exactly where `buildConnection` writes a value and nowhere else.
                  */}
              {layout.body.map((slot) => {
                if (slot.kind === "address") {
                  return (
                    <div key="address" className="space-y-2">
                      <div className="flex items-center gap-2 mb-1">
                        <Globe strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                        <Label htmlFor="host" className={labelClass("host")}>
                          {connectionFieldLabel(uiConfig, "host", "Host & Instance")}
                        </Label>
                      </div>
                      <div className={cn("grid grid-cols-1 md:grid-cols-4 gap-3", portLabel !== "" && "items-end")}>
                        <Input
                          id="host"
                          {...requiredProps("host")}
                          value={host}
                          onChange={(e) => setHost(e.target.value, (e.nativeEvent as InputEvent).inputType)}
                          onBlur={settleHost}
                          onPaste={(e) => {
                            if (takeHostAddress(e.clipboardData.getData("text/plain"))) e.preventDefault();
                          }}
                          onDrop={(e) => {
                            if (takeHostAddress(e.dataTransfer.getData("text/plain"))) e.preventDefault();
                          }}
                          // An engine whose address is not a bare host name says so: where an engine's
                          // whole address is one endpoint URL, "localhost" would be a wrong example.
                          placeholder={connectionFieldPlaceholder(uiConfig, "host", "localhost")}
                          // An engine's Host box can take a pasted URL, an account URL among them.
                          autoComplete="off"
                          /*
                           * AN ADDRESS IS NOT PROSE. A host box is never spell checked, corrected or
                           * capitalised by the browser, and on an engine whose whole address is a URL
                           * it is also a field that could carry a credential - which is why
                           * `tests/components/ConnectionModal-secret-fields.test.tsx` holds every box
                           * whose placeholder contains `://` to the same rule as a password.
                           */
                          spellCheck={false}
                          autoCorrect="off"
                          autoCapitalize="off"
                          aria-invalid={hostError === undefined ? undefined : true}
                          aria-describedby={
                            [
                              describedByHint(uiConfig, "host", hostHint),
                              hostError === undefined ? undefined : HOST_ERROR_ID,
                            ]
                              .filter((id) => id !== undefined)
                              .join(" ") || undefined
                          }
                          className={cn(
                            "h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs",
                            takesPort ? "md:col-span-3" : "md:col-span-4",
                          )}
                        />
                        {/*
                                THE PORT BOX IS DRAWN ONLY WHERE THE ENGINE TAKES ONE, by the same rule as
                                every other field rather than for every engine with a host. An engine whose
                                whole address is one endpoint URL carries its port in it, and this box was
                                drawn beside such a URL holding its port: measured in a browser, a reader could
                                type another port into it and the dial went to the port in the URL, so the box
                                offered a correction it could not make. The host takes the full row where it is
                                gone, and an engine that declares a port label of its own still gets it. An
                                engine reached on one fixed port takes none either.
                              */}
                        {takesPort &&
                          (portLabel === "" ? (
                            portBox
                          ) : (
                            <div className="space-y-2">
                              <Label htmlFor="port" className="text-xs font-medium text-fg-muted">
                                {portLabel}
                              </Label>
                              {portBox}
                            </div>
                          ))}
                      </div>
                      {hostError !== undefined && (
                        <p id={HOST_ERROR_ID} data-testid={HOST_ERROR_ID} role="alert" className="text-xs text-danger">
                          {hostError}
                        </p>
                      )}
                      <DeclaredFieldHint config={uiConfig} field="host" derived={hostHint} />
                      {takesPort && <DeclaredFieldHint config={uiConfig} field="port" />}
                    </div>
                  );
                }
                if (slot.kind === "group") {
                  return (
                    <ConnectionFieldGroupRow
                      key={slot.group}
                      config={uiConfig}
                      fields={slot.fields}
                      values={fieldValues}
                      onChange={setFieldValue}
                      credentialWarning={credentialWarning}
                    />
                  );
                }
                return fieldControl(slot);
              })}
            </>
          )}
        </>
      </div>

      {/* Advanced Settings: drawn for an engine that declares a field behind it (`dialog.advanced`). */}
      {layout.advanced.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="flex items-center gap-2 w-full px-3 py-2 rounded-lg border border-hairline hover:border-hairline-strong bg-panel text-xs font-medium text-fg-tertiary hover:text-fg transition-all"
          >
            <Settings2 strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-orange" />
            <span>Advanced</span>
            {layout.advanced.some(({ field }) => (declaredValues[field] ?? "") !== "") && (
              <span className="ml-1 px-1.5 py-0.5 rounded text-[0.625rem] bg-hue-orange-tint/10 text-hue-orange border border-hue-orange-tint/20">
                SET
              </span>
            )}
            <ChevronDown className={cn("w-3 h-3 ml-auto transition-transform", showAdvanced && "rotate-180")} />
          </button>
          <AnimatePresence>
            {showAdvanced && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="p-3 rounded-lg border border-hue-orange-tint/10 bg-hue-orange-tint/5 space-y-3">
                  {layout.advanced.map(fieldControl)}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* SSL/TLS & SSH Panels - only for non-file-based providers, each half only where offered */}
      {!isFileBased(uiConfig) && (sslPanelOffered(uiConfig) || offersTunnel || takesInsecureAuthConsent) && (
        <div className="space-y-2">
          {sslPanelOffered(uiConfig) && (
            <>
              {/* SSL/TLS Toggle */}
              <button
                type="button"
                onClick={() => setShowSSL(!showSSL)}
                className="flex items-center gap-2 w-full px-3 py-2 rounded-lg border border-hairline hover:border-hairline-strong bg-panel text-xs font-medium text-fg-tertiary hover:text-fg transition-all"
              >
                <Lock strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-emerald" />
                <span>SSL / TLS</span>
                {sslMode !== "disable" && (
                  <span className="ml-1 px-1.5 py-0.5 rounded text-[0.625rem] bg-hue-emerald-tint/10 text-hue-emerald border border-hue-emerald-tint/20">
                    {sslMode.toUpperCase()}
                  </span>
                )}
                <ChevronDown className={cn("w-3 h-3 ml-auto transition-transform", showSSL && "rotate-180")} />
              </button>
              <AnimatePresence>
                {showSSL && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    className="overflow-hidden"
                  >
                    <div className="p-3 rounded-lg border border-hue-emerald-tint/10 bg-hue-emerald-tint/5 space-y-3">
                      <div className="space-y-2">
                        <Label className="text-xs font-medium text-fg-muted">SSL Mode</Label>
                        <div className="flex flex-wrap gap-1.5">
                          {/* The modes the engine's provider takes, in its declaration's order. */}
                          {uiConfig.tlsModes.map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setSSLMode(mode)}
                              className={cn(
                                "px-2.5 py-1.5 rounded-md text-xs font-medium transition-all border",
                                sslMode === mode
                                  ? "border-hue-emerald-tint/30 bg-hue-emerald-tint/10 text-hue-emerald"
                                  : "border-transparent text-fg-muted hover:text-fg-secondary hover:bg-fill",
                              )}
                            >
                              {mode}
                            </button>
                          ))}
                        </div>
                        <p data-testid="ssl-mode-hint" className="text-xs text-fg-muted">
                          {SSL_MODE_HINTS[sslMode]}
                        </p>
                      </div>
                      {sslMode !== "disable" && (
                        <div className="space-y-3">
                          <div className="space-y-1.5">
                            <Label className="text-xs font-medium text-fg-muted">CA Certificate (PEM)</Label>
                            <textarea
                              value={caCert}
                              onChange={(e) => setCaCert(e.target.value)}
                              placeholder="-----BEGIN CERTIFICATE-----&#10;Paste CA cert content here...&#10;-----END CERTIFICATE-----"
                              autoComplete="off"
                              spellCheck={false}
                              autoCorrect="off"
                              autoCapitalize="off"
                              rows={3}
                              className="w-full rounded-md bg-panel border border-hairline focus:border-hue-emerald-tint/50 text-xs font-mono text-fg-secondary p-2 resize-none placeholder:text-fg-subtle"
                            />
                          </div>
                          {(sslMode === "verify-ca" || sslMode === "verify-full") && (
                            <>
                              <div className="space-y-1.5">
                                <Label className="text-xs font-medium text-fg-muted">Client Certificate (PEM)</Label>
                                <textarea
                                  value={clientCert}
                                  onChange={(e) => setClientCert(e.target.value)}
                                  placeholder="-----BEGIN CERTIFICATE-----&#10;Optional client cert...&#10;-----END CERTIFICATE-----"
                                  autoComplete="off"
                                  spellCheck={false}
                                  autoCorrect="off"
                                  autoCapitalize="off"
                                  rows={3}
                                  className="w-full rounded-md bg-panel border border-hairline focus:border-hue-emerald-tint/50 text-xs font-mono text-fg-secondary p-2 resize-none placeholder:text-fg-subtle"
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs font-medium text-fg-muted">Client Private Key (PEM)</Label>
                                <textarea
                                  value={clientKey}
                                  onChange={(e) => setClientKey(e.target.value)}
                                  placeholder="-----BEGIN PRIVATE KEY-----&#10;Optional client key...&#10;-----END PRIVATE KEY-----"
                                  autoComplete="off"
                                  spellCheck={false}
                                  autoCorrect="off"
                                  autoCapitalize="off"
                                  rows={3}
                                  className="w-full rounded-md bg-panel border border-hairline focus:border-hue-emerald-tint/50 text-xs font-mono text-fg-secondary p-2 resize-none placeholder:text-fg-subtle"
                                />
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}

          {/*
                The consent to a cleartext password (#786), outside the accordion so it is seen while
                SSL Mode is disable: the provider of a type that takes it refuses such a connection
                without it, and the refusal names this box. The sentence under it is the type's own
                declared hint, never a fallback; tests/unit/lib/db-ui-config.test.ts
                holds every type that takes the field to declaring one.
              */}
          {takesInsecureAuthConsent && sslMode === "disable" && (
            <div className="space-y-1 p-3 rounded-lg border border-warning-tint/10 bg-warning-tint/5">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  id="allowInsecureAuth"
                  type="checkbox"
                  checked={allowInsecureAuth}
                  onChange={(e) => setAllowInsecureAuth(e.target.checked)}
                  aria-describedby={describedByHint(uiConfig, "allowInsecureAuth")}
                  className="rounded border-edge bg-panel"
                />
                <span className="text-xs font-medium text-warning">
                  {connectionFieldLabel(uiConfig, "allowInsecureAuth", "Send the password without TLS")}
                </span>
              </label>
              <DeclaredFieldHint config={uiConfig} field="allowInsecureAuth" />
            </div>
          )}

          {/*
                The SSH half only where the engine offers a tunnel (#1088). A client of a broker
                cluster reaches every broker at the address that broker advertises, which a tunnel does not carry,
                so its TLS panel above stays and this does not; `buildConnection` reads the same
                rule, so a tunnel switched on under another engine is not sent either.
              */}
          {offersTunnel && (
            <>
              {/* SSH Tunnel Toggle */}
              <button
                type="button"
                onClick={() => setShowSSH(!showSSH)}
                className="flex items-center gap-2 w-full px-3 py-2 rounded-lg border border-hairline hover:border-hairline-strong bg-panel text-xs font-medium text-fg-tertiary hover:text-fg transition-all"
              >
                <Terminal strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-purple" />
                <span>SSH Tunnel</span>
                {sshEnabled && (
                  <span className="ml-1 px-1.5 py-0.5 rounded text-[0.625rem] bg-hue-purple-tint/10 text-hue-purple border border-hue-purple-tint/20">
                    ON
                  </span>
                )}
                <ChevronDown className={cn("w-3 h-3 ml-auto transition-transform", showSSH && "rotate-180")} />
              </button>
              <AnimatePresence>
                {showSSH && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    className="overflow-hidden"
                  >
                    <div className="p-3 rounded-lg border border-hue-purple-tint/10 bg-hue-purple-tint/5 space-y-3">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={sshEnabled}
                          onChange={(e) => setSSHEnabled(e.target.checked)}
                          className="rounded border-edge bg-panel"
                        />
                        <span className="text-xs font-medium text-fg-secondary">Enable SSH Tunnel</span>
                      </label>
                      {sshEnabled && (
                        <div className="space-y-3">
                          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                            <div className="md:col-span-3 space-y-1.5">
                              <Label className="text-xs font-medium text-fg-muted">SSH Host</Label>
                              <Input
                                value={sshHost}
                                onChange={(e) => setSSHHost(e.target.value)}
                                placeholder="bastion.example.com"
                                autoComplete="off"
                                className="h-9 bg-panel dark:bg-panel border-hairline focus:border-hue-purple-tint/50 text-xs"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label className="text-xs font-medium text-fg-muted">Port</Label>
                              <Input
                                value={sshPort}
                                onChange={(e) => setSSHPort(e.target.value)}
                                autoComplete="off"
                                className="h-9 bg-panel dark:bg-panel border-hairline focus:border-hue-purple-tint/50 text-xs font-mono"
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs font-medium text-fg-muted">Username</Label>
                            <Input
                              value={sshUsername}
                              onChange={(e) => setSSHUsername(e.target.value)}
                              placeholder="ubuntu"
                              autoComplete="off"
                              className="h-9 bg-panel dark:bg-panel border-hairline focus:border-hue-purple-tint/50 text-xs"
                            />
                          </div>
                          <div className="space-y-2">
                            <Label className="text-xs font-medium text-fg-muted">Auth Method</Label>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setSSHAuthMethod("password")}
                                className={cn(
                                  "flex-1 px-3 py-1.5 rounded-md text-xs font-medium transition-all border",
                                  sshAuthMethod === "password"
                                    ? "border-hue-purple-tint/30 bg-hue-purple-tint/10 text-hue-purple"
                                    : "border-transparent text-fg-muted hover:text-fg-secondary hover:bg-fill",
                                )}
                              >
                                Password
                              </button>
                              <button
                                type="button"
                                onClick={() => setSSHAuthMethod("privateKey")}
                                className={cn(
                                  "flex-1 px-3 py-1.5 rounded-md text-xs font-medium transition-all border",
                                  sshAuthMethod === "privateKey"
                                    ? "border-hue-purple-tint/30 bg-hue-purple-tint/10 text-hue-purple"
                                    : "border-transparent text-fg-muted hover:text-fg-secondary hover:bg-fill",
                                )}
                              >
                                Private Key
                              </button>
                            </div>
                          </div>
                          {sshAuthMethod === "password" ? (
                            <div className="space-y-1.5">
                              <Label className="text-xs font-medium text-fg-muted">SSH Password</Label>
                              <Input
                                type="password"
                                value={sshPassword}
                                onChange={(e) => setSSHPassword(e.target.value)}
                                placeholder="••••••••"
                                autoComplete="new-password"
                                spellCheck={false}
                                autoCorrect="off"
                                autoCapitalize="off"
                                className="h-9 bg-panel dark:bg-panel border-hairline focus:border-hue-purple-tint/50 text-xs"
                              />
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <div className="space-y-1.5">
                                <Label className="text-xs font-medium text-fg-muted">Private Key (PEM)</Label>
                                <textarea
                                  value={sshPrivateKey}
                                  onChange={(e) => setSSHPrivateKey(e.target.value)}
                                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;Paste private key here...&#10;-----END OPENSSH PRIVATE KEY-----"
                                  autoComplete="off"
                                  spellCheck={false}
                                  autoCorrect="off"
                                  autoCapitalize="off"
                                  rows={4}
                                  className="w-full rounded-md bg-panel border border-hairline focus:border-hue-purple-tint/50 text-xs font-mono text-fg-secondary p-2 resize-none placeholder:text-fg-subtle"
                                />
                              </div>
                              <div className="space-y-1.5">
                                <Label className="text-xs font-medium text-fg-muted">Passphrase (optional)</Label>
                                <Input
                                  type="password"
                                  value={sshPassphrase}
                                  onChange={(e) => setSSHPassphrase(e.target.value)}
                                  placeholder="Key passphrase (if encrypted)"
                                  autoComplete="new-password"
                                  spellCheck={false}
                                  autoCorrect="off"
                                  autoCapitalize="off"
                                  className="h-9 bg-panel dark:bg-panel border-hairline focus:border-hue-purple-tint/50 text-xs"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="queryTimeout" className="text-xs font-medium text-fg-muted">
          Query Timeout (ms)
        </Label>
        <Input
          id="queryTimeout"
          type="number"
          min={1}
          max={2147483647}
          step={1}
          value={queryTimeout}
          onChange={(e) => setQueryTimeout(e.target.value)}
          placeholder="60000"
          aria-describedby="queryTimeout-hint"
          className="h-10 bg-panel dark:bg-panel border-hairline focus:border-brand-tint/50 transition-all text-xs"
        />
        <p id="queryTimeout-hint" className="text-xs text-fg-muted">
          Leave blank to use the default of 60 seconds.
        </p>
      </div>

      {/*
        The no-scan escape hatch (#765). Beside the timeout rather than behind the
        Advanced accordion, since the connection that holds tens of thousands of objects
        is the one that knows it does. Drawn only where the engine lists objects: elsewhere
        there is no list to leave unread, and no panel offers the load action.
      */}
      {offersObjectScanChoice && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              id="skipObjectScan"
              type="checkbox"
              checked={skipObjectScan}
              onChange={(e) => setSkipObjectScan(e.target.checked)}
              aria-describedby="skipObjectScan-hint"
              className="rounded border-edge bg-panel"
            />
            <span className="text-xs font-medium text-fg-muted">Do not read the object list on connect</span>
          </label>
          <p id="skipObjectScan-hint" className="text-xs text-fg-muted">
            The editor still works. The object panel offers a load action instead.
          </p>
        </div>
      )}

      {/*
        The read-only mode (#1089), drawn as the form's `readOnlyControl` names it: a box where every write path
        of the engine is gated, and never on a copy of a seed, whose mode the server re-resolves from the
        operator's file; a fixed label where Studio has no write path, since there is nothing to choose; nothing
        where a path is open. Beside the no-scan choice, because it too is about what this connection does rather
        than how it is reached.
      */}
      {readOnlyControl === "toggle" && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              id="readOnly"
              type="checkbox"
              checked={readOnly}
              onChange={(e) => setReadOnly(e.target.checked)}
              aria-describedby="readOnly-hint"
              className="rounded border-edge bg-panel"
            />
            <span className="text-xs font-medium text-fg-muted">Read-only</span>
          </label>
          <p id="readOnly-hint" className="text-xs text-fg-muted">
            {READ_ONLY_TOGGLE_HINT}
          </p>
        </div>
      )}
      {readOnlyControl === "fixed" && (
        <fieldset aria-labelledby="readOnly-label" aria-describedby="readOnly-hint" className="space-y-2">
          <p id="readOnly-label" className="text-xs font-medium text-fg-muted">
            Read-only
          </p>
          <p id="readOnly-hint" className="text-xs text-fg-muted">
            {READ_ONLY_FIXED_HINT}
          </p>
        </fieldset>
      )}

      {aiAccess}
    </>
  );
}
