"use client";

import { appFetch } from "@/lib/config/base-path";
import { readTextStream } from "@/lib/llm/utils/read-text-stream";
import { ApiErrorCode } from "@/lib/api/error-codes";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { ShieldAlert, ShieldCheck, TriangleAlert, LoaderCircle, Play, X, Info } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TypedConfirmField } from "@/components/typed-confirm";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { QUERY_SAFETY_ANALYSIS_TIMEOUT_MS } from "@/lib/llm/query-safety";
import { cn } from "@/lib/utils";
import { vocabularySendsToModel } from "@/lib/db/destructive-commands";
import { knownRowCountText } from "@/lib/db/detailed-object";
import { engineOf, engineRefusal } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import type { TypedConfirmation } from "@/lib/editor/statement-analysis";
import { hasUnreadableRun } from "@/lib/sql/dangerous-query";
import type { MigrationConfirmationContext } from "@/lib/schema-diff/apply-migration";
import { migrationWarningText } from "@/lib/schema-diff/migration-safety";
import { unavailableConnectionNotice } from "@/lib/connection-availability";

// The gate lives in `@/lib/sql/dangerous-query` so the VS Code extension's child, which bundles no component, asks
// the same question; `isDangerousQuery` stays importable from here.
export { isDangerousQuery } from "@/lib/sql/dangerous-query";

interface SafetyAnalysis {
  riskLevel: "safe" | "low" | "medium" | "high" | "critical";
  summary: string;
  warnings: {
    type: string;
    severity: string;
    message: string;
    detail: string;
  }[];
  affectedRows: string;
  cascadeEffects: string;
  recommendation: string;
}

interface QuerySafetyDialogProps {
  isOpen: boolean;
  query: string;
  schemaContext: string;
  /**
   * The type of the connection the statement is about to run on, an engine id of the page's engine catalog, as a plain
   * string because this dialog is published. Omitted, the statement is read as with no connection open. A value that
   * names no engine the catalog serves, the empty string and `null` included, is refused by name (FND-1, or the
   * server's sentence for an engine only refused packages name): the dialog draws the Connection unavailable notice in
   * place of the analysis, sends nothing to be analysed and keeps Execute disabled.
   */
  databaseType?: string;
  /**
   * The name of the connection the statement is about to run on, which names it in the notice of a refused type.
   */
  connectionName?: string;
  /**
   * What the person types before the statement runs, as a caller already read it: the server's ask (its confirmation result), the
   * verdict on a connection whose environment the caller knows (FND-5 slice 6c), or the embedded workspace's host's
   * verdict (`onStatementVerdict` in src/workspace/types.ts). Given, the field and its targets are
   * drawn from it; `null` or omitted draws no field. The dialog reads no typed ask of its own: the browser's row of an
   * engine states none, since only a package's own confirmation reader, which runs on the server, states one.
   */
  typedConfirmation?: TypedConfirmation | null;
  onClose: () => void;
  /**
   * Called by Proceed with the value the person typed where the dialog drew a typed field, and with no value where it
   * drew none. The field compares exactly, so the value handed on is the expected value it matched.
   */
  onProceed: (typed?: string) => void;
  /** Optional schema migration confirmation metadata when confirming an Apply Migration action. */
  migrationConfirmation?: MigrationConfirmationContext;
  /**
   * Optional API adapter: when provided, bypasses the built-in /api/ai/query-safety fetch. `signal` aborts when the
   * dialog stops waiting (the person skipped the analysis, the wait ran out, or the dialog closed); an adapter that
   * honours it stops its own request, and an answer that arrives after it is ignored either way.
   */
  onAnalyzeSafety?: (params: { query: string; schemaContext: string; signal?: AbortSignal }) => Promise<SafetyAnalysis>;
}

function parseSafetyResponse(text: string): SafetyAnalysis | null {
  try {
    const match = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    if (match) {
      return JSON.parse(match[1].trim());
    }
    // Try parsing the entire text as JSON
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

/**
 * Said where the vocabulary keeps the statement from the AI analysis, beside the dialog's own local sentence
 * (#1089, E10): the classification that opened this dialog is the editor's, and nothing was sent to be judged.
 */
const LOCAL_CLASSIFICATION =
  "This editor checked the statement itself: statements for this engine are not sent to an AI provider for a risk analysis.";

/**
 * Why the dialog stopped waiting for the AI analysis before it answered: the person chose to skip it, or it did not
 * finish within QUERY_SAFETY_ANALYSIS_TIMEOUT_MS. Either way Execute no longer waits on it.
 */
type AnalysisStopped = "skipped" | "timed-out";

const ANALYSIS_STOPPED_NOTICE: Record<AnalysisStopped, { title: string; detail: string }> = {
  "timed-out": {
    title: "AI analysis could not be completed",
    detail: `The AI safety analysis did not finish within ${QUERY_SAFETY_ANALYSIS_TIMEOUT_MS / 1000} seconds and was stopped. Review the statement yourself before running it.`,
  },
  skipped: {
    title: "AI analysis skipped",
    detail: "The AI analysis was stopped before it answered. Review the statement yourself before running it.",
  },
};

const RISK_CONFIG = {
  safe: {
    color: "text-hue-emerald",
    bg: "bg-hue-emerald-tint/10",
    border: "border-hue-emerald-tint/20",
    icon: ShieldCheck,
    label: "Safe",
  },
  low: {
    color: "text-hue-blue",
    bg: "bg-hue-blue-tint/10",
    border: "border-hue-blue-tint/20",
    icon: ShieldCheck,
    label: "Low Risk",
  },
  medium: {
    color: "text-hue-amber",
    bg: "bg-hue-amber-tint/10",
    border: "border-hue-amber-tint/20",
    icon: TriangleAlert,
    label: "Medium Risk",
  },
  high: {
    color: "text-hue-orange",
    bg: "bg-hue-orange-tint/10",
    border: "border-hue-orange-tint/20",
    icon: ShieldAlert,
    label: "High Risk",
  },
  critical: {
    color: "text-hue-red",
    bg: "bg-hue-red-tint/10",
    border: "border-hue-red-tint/20",
    icon: ShieldAlert,
    label: "Critical Risk",
  },
};

export function QuerySafetyDialog({
  isOpen,
  query,
  schemaContext,
  databaseType,
  connectionName,
  typedConfirmation,
  onClose,
  onProceed,
  migrationConfirmation,
  onAnalyzeSafety,
}: QuerySafetyDialogProps) {
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<SafetyAnalysis | null>(null);
  const [rawResponse, setRawResponse] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState<AnalysisStopped | null>(null);
  // The analysis in flight, so Skip, the wait running out and closing the dialog can all stop it.
  const analysisRun = useRef<AbortController | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const skipButton = useRef<HTMLButtonElement>(null);
  // Whether the typed confirmation's field matches (#1089, section 5.5). The field reports it when it mounts and on
  // every change, so each opening starts from false: the field's own state lives inside the dialog content.
  const [typedMatches, setTypedMatches] = useState(false);
  // Counts the openings, so each one draws a new field. The content's exit animation keeps it mounted for a moment
  // after it closes, and an opening within that moment would otherwise keep the field, and what was typed in it,
  // whenever it asks for the same value: the server's ask for the next row of an inline edit asks for the same name (FND-5 6c).
  // Counted while rendering from the previous `isOpen`, React's pattern for state that follows a prop.
  const [opening, setOpening] = useState({ count: 0, open: isOpen });
  if (opening.open !== isOpen) setOpening({ count: isOpen ? opening.count + 1 : opening.count, open: isOpen });
  // Radix hands focus back only to an AlertDialogTrigger, and the editor opens this dialog without
  // one, so the dialog keeps what had focus when it opened and puts focus back there on close.
  const returnFocus = useReturnFocus();
  // Why `databaseType` is refused, or null for an engine the page's catalog serves and for no type at all (FND-1, and
  // the server's sentence for an engine only refused packages name). Every reader below checks it first and reads the
  // served engine's catalog entry, so a refused value never reaches a grammar or a statement language row.
  const catalog = useEngineCatalog();
  const typeRefusal = databaseType === undefined ? null : engineRefusal(catalog, databaseType);
  const engine = databaseType === undefined ? undefined : (engineOf(catalog, databaseType) ?? undefined);
  const refusalNotice =
    typeRefusal === null ? null : unavailableConnectionNotice({ name: connectionName }, typeRefusal.sentence);

  /**
   * Whether the client-side reading that opened this dialog could not resolve part
   * of the statement (#297).
   *
   * Recomputed here rather than passed in: the gate is a pure function of the text
   * and the dialect, both of which this component already has, and a new required
   * prop would be a breaking change for the published package. `databaseType`
   * arrives as a plain string from the host application, and a value that names no
   * engine of the page's catalog is refused before the gate reads it (FND-1), so only
   * a served engine's catalog entry or no connection at all reaches it.
   *
   * Memoised because the analysis stream re-renders this component per chunk while
   * the query text does not change, and the scan is linear in that text.
   *
   * The gate's own predicate, so the notice and the gate cannot disagree; it answers
   * false where the text is not SQL, which this notice must never call unreadable.
   */
  const unreadableRun = useMemo(
    () => typeRefusal === null && hasUnreadableRun(query, engine),
    [query, engine, typeRefusal],
  );

  // What the caller asks the person to type before the statement runs (#1089, section 5.5), as it read the ask.
  const typedAsk = useMemo((): { readonly targets?: readonly string[]; readonly expected: string } | undefined => {
    if (typedConfirmation === undefined || typedConfirmation === null) return undefined;
    const { expected } = typedConfirmation;
    return typedConfirmation.type === "connection-name"
      ? { targets: typedConfirmation.targets, expected }
      : { expected };
  }, [typedConfirmation]);
  const typedExpected = typedAsk?.expected;
  // Proceed waits for the analysis and for an exact match, and a refusal in place of the field is never a match,
  // whatever was typed before it replaced the field. The wait for the analysis is bounded: Skip ends it at once and
  // QUERY_SAFETY_ANALYSIS_TIMEOUT_MS ends it anyway, so a slow or hung model can no longer hold every write back.
  // A refused type never proceeds.
  const proceedBlocked = typeRefusal !== null || isAnalyzing || (typedAsk !== undefined && !typedMatches);
  // False keeps the statement on this device (#1089, E10), and migration confirmations never auto-send DDL to AI.
  const sendsToModel = typeRefusal === null && migrationConfirmation === undefined && vocabularySendsToModel(engine);

  /**
   * Stops waiting for `run`, the analysis in flight: aborts its request, drops what it streamed so far (half a
   * verdict is not one) and says why Execute no longer waits for it. A run that already ended is left alone.
   */
  function stopWaiting(run: AbortController, why: AnalysisStopped) {
    if (analysisRun.current !== run) return;
    analysisRun.current = null;
    run.abort();
    // The Skip button leaves with the wait it ended. Focus that was on it goes to Cancel, where the dialog put it
    // on opening, rather than to the Execute button this just enabled.
    if (document.activeElement === skipButton.current) cancelButton.current?.focus();
    setIsAnalyzing(false);
    setRawResponse("");
    setStopped(why);
  }

  // Declared above the effect that calls it: react-compiler
  // (react-hooks/immutability) rejects reading a `const` binding from a position
  // earlier than its declaration. Stable, so the effect lists it and only an opening, a new statement or
  // a changed `sendsToModel` asks: a schema or an `onAnalyzeSafety` that changes while the dialog is open does not.
  const analyzeQuery = useStableCallback(async () => {
    const run = new AbortController();
    analysisRun.current = run;
    const { signal } = run;
    const timer = setTimeout(() => stopWaiting(run, "timed-out"), QUERY_SAFETY_ANALYSIS_TIMEOUT_MS);
    setIsAnalyzing(true);
    setError(null);
    setStopped(null);

    try {
      let filteredSchema = "";
      if (schemaContext) {
        try {
          const tables = JSON.parse(schemaContext);
          filteredSchema = tables
            .slice(0, 30)
            .map((t: { name: string; rowCount?: number; columns?: { name: string; type: string }[] }) => {
              const cols =
                t.columns
                  ?.slice(0, 8)
                  .map((c) => `${c.name} (${c.type})`)
                  .join(", ") || "";
              return `${t.name}${knownRowCountText(t)}: ${cols}`;
            })
            .join("\n");
        } catch {
          filteredSchema = schemaContext.substring(0, 2000);
        }
      }

      if (onAnalyzeSafety) {
        // Platform adapter: use callback instead of fetch
        const result = await onAnalyzeSafety({ query, schemaContext: filteredSchema, signal });
        if (signal.aborted) return;
        setAnalysis(result);
      } else {
        // Default: existing fetch behavior
        const response = await appFetch("/api/ai/query-safety", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, schemaContext: filteredSchema, databaseType }),
          signal,
        });

        if (!response.ok) {
          const errData = await response.json();
          // AI is optional; an unconfigured provider still leaves the local confirmation in place.
          if (errData.code === ApiErrorCode.LLM_UNCONFIGURED) return;
          throw new Error(errData.error || "Analysis failed");
        }

        const reader = response.body?.getReader();
        if (!reader) throw new Error("No reader");

        const fullResponse = await readTextStream(reader, setRawResponse, () => !signal.aborted);
        // A run stopped while its answer was on its way: what it streamed is no longer shown.
        if (fullResponse === null) return;

        const parsed = parseSafetyResponse(fullResponse);
        if (parsed) {
          setAnalysis(parsed);
        }
      }
    } catch (err) {
      // An aborted run was stopped on purpose, and the reason is already on screen.
      if (signal.aborted) return;
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      clearTimeout(timer);
      // A run that was stopped already said so, and a newer run may be the one in flight now.
      if (analysisRun.current === run) {
        analysisRun.current = null;
        setIsAnalyzing(false);
      }
    }
  });

  const skipAnalysis = () => {
    if (analysisRun.current) stopWaiting(analysisRun.current, "skipped");
    // A click does not always focus the button it lands on (Safari, a pointer that moved), so Cancel takes focus
    // here whatever had it.
    cancelButton.current?.focus();
  };

  useEffect(() => {
    // A vocabulary that keeps its statements on this device posts nothing and calls no adapter (#1089, E10).
    if (isOpen && query && sendsToModel) {
      void analyzeQuery();
    }
    return () => {
      // Closing the dialog, or a new statement, ends the wait for this one: its request stops too.
      analysisRun.current?.abort();
      analysisRun.current = null;
      // The aborted run's own `finally` no longer owns the spinner, so it is cleared here: the dialog stays
      // mounted between openings, and the next one may post nothing at all.
      setIsAnalyzing(false);
      setAnalysis(null);
      setRawResponse("");
      setError(null);
      setStopped(null);
    };
  }, [isOpen, query, sendsToModel, analyzeQuery]);

  const risk = analysis ? RISK_CONFIG[analysis.riskLevel] || RISK_CONFIG.medium : null;
  const RiskIcon = risk?.icon || ShieldAlert;
  const statementPreview = (
    <pre className="text-xs font-mono text-fg-tertiary whitespace-pre-wrap max-h-24 overflow-auto">
      {query.length > 300 ? query.substring(0, 300) + "..." : query}
    </pre>
  );

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent
        className="p-0 gap-0 bg-overlay border border-hairline-strong rounded-xl shadow-2xl overflow-hidden"
        {...returnFocus}
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-hairline">
          <div className="flex items-center gap-2">
            <ShieldAlert strokeWidth={1.5} className="w-3.5 h-3.5 text-warning" />
            <AlertDialogTitle className="text-xs font-medium text-fg">
              {migrationConfirmation !== undefined ? "Confirm Schema Migration" : "Query Safety Check"}
            </AlertDialogTitle>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="p-1 rounded hover:bg-fill text-fg-muted"
          >
            <X strokeWidth={1.5} className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-5 py-3 bg-surface border-b border-hairline">
          {refusalNotice === null ? (
            <AlertDialogDescription asChild>{statementPreview}</AlertDialogDescription>
          ) : (
            statementPreview
          )}
        </div>

        {/*
          Drawn in place of the analysis for a refused type (FND-1), and the dialog's accessible description while it
          is, as the connection dialog's refusal is: the statement above stays on screen as plain text.
        */}
        {refusalNotice !== null ? (
          <div className="px-5 py-4">
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-warning-tint/10 border border-warning-tint/20">
              <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
              <div>
                <span className="text-xs font-medium text-warning">{refusalNotice.title}</span>
                <AlertDialogDescription
                  data-testid="query-safety-refusal"
                  className="text-xs text-fg-tertiary mt-0.5 break-words"
                >
                  {refusalNotice.description}
                </AlertDialogDescription>
              </div>
            </div>
          </div>
        ) : (
          <div className="px-5 py-4 max-h-80 overflow-auto">
            {/*
            Said before the analysis and kept beside it: the reason this dialog
            opened is the client-side reading, and a risk verdict produced from text
            whose reading stopped early may not describe what the statement does.
          */}
            {unreadableRun && (
              <div className="mb-3 flex items-start gap-2 px-3 py-2 rounded-lg bg-warning-tint/10 border border-warning-tint/20">
                <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
                <div>
                  <span className="text-xs font-medium text-warning">Part of this statement could not be read</span>
                  <p className="text-xs text-fg-tertiary mt-0.5">
                    A quoted, commented or bracketed run in it never closes (or its closing quote sits behind a
                    backslash, or a comment holds a lone carriage return, which dialects read differently), so nothing
                    written after that point could be checked. It may hide a write, which is why you are being asked.
                  </p>
                </div>
              </div>
            )}

            {migrationConfirmation !== undefined && (
              <MigrationConfirmationSection confirmation={migrationConfirmation} />
            )}

            {!sendsToModel && migrationConfirmation === undefined && (
              <p className="mb-3 text-xs text-fg-tertiary">{LOCAL_CLASSIFICATION}</p>
            )}

            {isAnalyzing && (
              <div className="flex items-center justify-center gap-2 py-8 text-fg-muted">
                <LoaderCircle strokeWidth={1.5} className="w-5 h-5 animate-spin" />
                <span className="text-xs">Analyzing query safety...</span>
              </div>
            )}

            {/*
            A live region (an output is role="status") mounted for as long as the dialog is, so a screen reader
            hears why the Execute button just became usable: a region inserted together with its text is often
            not announced at all.
          */}
            <output className="block">
              {stopped && (
                <div className="mb-3 flex items-start gap-2 px-3 py-2 rounded-lg bg-warning-tint/10 border border-warning-tint/20">
                  <Info strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
                  <div>
                    <span className="text-xs font-medium text-warning">{ANALYSIS_STOPPED_NOTICE[stopped].title}</span>
                    <p className="text-xs text-fg-tertiary mt-0.5">{ANALYSIS_STOPPED_NOTICE[stopped].detail}</p>
                  </div>
                </div>
              )}
            </output>

            {error && (
              <div className="bg-danger-tint/10 border border-danger-tint/20 rounded-lg p-3 text-xs text-danger">
                {error}
              </div>
            )}

            {analysis && risk && (
              <div className="space-y-3">
                <div className={cn("flex items-center gap-2 px-3 py-2 rounded-lg", risk.bg, "border", risk.border)}>
                  <RiskIcon className={cn("w-5 h-5", risk.color)} />
                  <div>
                    <span className={cn("text-xs font-medium", risk.color)}>{risk.label}</span>
                    <p className="text-xs text-fg-tertiary mt-0.5">{analysis.summary}</p>
                  </div>
                </div>

                {analysis.warnings?.length > 0 && (
                  <div className="space-y-2">
                    {analysis.warnings.map((w, i) => (
                      <div
                        key={i}
                        className={cn(
                          "px-3 py-2 rounded-lg border text-xs",
                          w.severity === "critical"
                            ? "bg-danger-tint/5 border-danger-tint/20"
                            : w.severity === "warning"
                              ? "bg-warning-tint/5 border-warning-tint/20"
                              : "bg-brand-tint/5 border-brand-tint/20",
                        )}
                      >
                        <p className="font-medium text-fg-secondary">{w.message}</p>
                        <p className="text-fg-muted mt-0.5">{w.detail}</p>
                      </div>
                    ))}
                  </div>
                )}

                {analysis.affectedRows && analysis.affectedRows !== "none" && (
                  <div className="text-xs">
                    <span className="text-fg-muted">Affected rows: </span>
                    <span className="text-fg-secondary font-mono">{analysis.affectedRows}</span>
                  </div>
                )}

                {analysis.cascadeEffects && analysis.cascadeEffects !== "none" && (
                  <div className="text-xs">
                    <span className="text-fg-muted">Cascade effects: </span>
                    <span className="text-fg-secondary">{analysis.cascadeEffects}</span>
                  </div>
                )}

                {analysis.recommendation && (
                  <div className="bg-surface rounded-lg p-3 border border-hairline">
                    <p className="text-xs font-medium text-fg-muted mb-1">Recommendation</p>
                    <p className="text-xs text-fg-secondary">{analysis.recommendation}</p>
                  </div>
                )}
              </div>
            )}

            {!isAnalyzing && !analysis && rawResponse && !error && (
              <div className="text-xs text-fg-tertiary whitespace-pre-wrap">{rawResponse}</div>
            )}
            {!isAnalyzing && !analysis && !rawResponse && !error && (
              <p className="text-xs text-fg-tertiary">
                This statement may change data, database objects, or permissions. Review the query before proceeding.
              </p>
            )}
          </div>
        )}

        {/*
          The typed confirmation the vocabulary asks for (#1089, section 5.5), right above the Proceed button it holds
          disabled until the typed value matches exactly. The field keeps what was typed in its own state, inside this
          content, which unmounts on close, so every opening starts empty; it is keyed by the text it compares with,
          so a new ask starts empty too.
        */}
        {typedAsk !== undefined && (
          <div className="px-5 py-3 border-t border-hairline space-y-3">
            {typedAsk.targets !== undefined && typedAsk.targets.length > 0 && (
              <div>
                <p className="text-xs text-fg-muted">Targets</p>
                <ul className="mt-1 space-y-0.5">
                  {typedAsk.targets.map((target, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- the ask's own fixed list, never reordered, and a target may repeat.
                    <li key={index} className="text-xs font-mono text-fg-secondary whitespace-pre-wrap break-all">
                      {target}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <TypedConfirmField
              key={`${opening.count}:${typedAsk.expected}`}
              expected={typedAsk.expected}
              match="exact"
              onMatchChange={setTypedMatches}
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-hairline bg-surface">
          {isAnalyzing && (
            <button
              ref={skipButton}
              type="button"
              onClick={skipAnalysis}
              className="mr-auto px-3 py-2 rounded-lg text-xs font-medium text-fg-tertiary hover:bg-fill hover:text-fg-secondary transition-colors"
            >
              Skip analysis
            </button>
          )}
          <AlertDialogCancel
            ref={cancelButton}
            className="h-auto border-0 bg-fill px-4 py-2 text-xs font-medium text-fg-tertiary shadow-none transition-colors hover:bg-fill-strong dark:bg-fill dark:hover:bg-fill-strong hover:text-fg-tertiary rounded-lg"
          >
            <span>Cancel</span>
          </AlertDialogCancel>
          <button
            onClick={() => (typedExpected !== undefined ? onProceed(typedExpected) : onProceed())}
            disabled={proceedBlocked}
            className={cn(
              "px-4 py-2 rounded-lg text-white text-xs font-medium transition-colors flex items-center gap-1.5",
              analysis?.riskLevel === "critical" || analysis?.riskLevel === "high"
                ? "bg-danger-solid hover:bg-danger-solid-hover"
                : "bg-brand-solid hover:bg-brand-solid-hover",
              proceedBlocked && "opacity-50 cursor-not-allowed",
            )}
          >
            <Play strokeWidth={1.5} className="w-3 h-3 fill-current" />
            {migrationConfirmation !== undefined
              ? "Apply Migration"
              : analysis?.riskLevel === "critical"
                ? "Execute Anyway"
                : analysis?.riskLevel === "high"
                  ? "Proceed with Caution"
                  : "Execute Query"}
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function MigrationConfirmationSection({ confirmation }: { confirmation: MigrationConfirmationContext }) {
  const { summary, summaryUnavailable } = confirmation;
  return (
    <div data-testid="migration-confirmation-details" className="mb-3 space-y-2.5 text-xs">
      <div className="rounded-lg border border-hairline bg-surface p-3 space-y-1">
        <div>
          <span className="text-fg-muted">Connection: </span>
          <span className="font-medium text-fg">{confirmation.connectionName}</span>
        </div>
        {confirmation.database && (
          <div>
            <span className="text-fg-muted">Database: </span>
            <span className="font-mono text-fg-secondary">{confirmation.database}</span>
          </div>
        )}
        {confirmation.schema && (
          <div>
            <span className="text-fg-muted">Schema: </span>
            <span className="font-mono text-fg-secondary">{confirmation.schema}</span>
          </div>
        )}
      </div>

      {summary !== null && (
        <div className="rounded-lg border border-hairline bg-surface p-3 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium text-fg">Migration Summary:</span>
            <span className="text-fg-muted">
              {`${summary.statementCount} ${summary.statementCount === 1 ? "statement" : "statements"}`}
            </span>
          </div>
          <div className="text-fg-muted">{`Creates: ${summary.createdTables.length === 0 ? "none" : summary.createdTables.join(", ")}`}</div>
          <div className="text-fg-muted">{`Alters: ${summary.alteredTables.length === 0 ? "none" : summary.alteredTables.join(", ")}`}</div>
          <div className="text-fg-muted">{`Drops: ${summary.droppedTables.length === 0 ? "none" : summary.droppedTables.join(", ")}`}</div>
          {summary.warnings.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-warning">
              {summary.warnings.map((w, idx) => (
                // oxlint-disable-next-line react/no-array-index-key -- fixed summary snapshot order for confirmation view.
                <li key={idx} className="flex items-start gap-1.5">
                  <TriangleAlert strokeWidth={1.5} className="w-3 h-3 mt-0.5 shrink-0" />
                  <span>{migrationWarningText(w)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {summaryUnavailable && (
        <div className="flex items-start gap-2 rounded-lg border border-warning-tint/20 bg-warning-tint/10 p-2.5 text-warning">
          <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>Migration statement summary is unavailable for this engine; review SQL carefully before applying.</span>
        </div>
      )}

      <div
        className={cn(
          "rounded-lg border p-3 space-y-1",
          confirmation.transactionalDdl
            ? "border-hairline bg-surface text-fg-secondary"
            : "border-warning-tint/20 bg-warning-tint/10 text-warning",
        )}
      >
        <div className="font-medium">{confirmation.strategyDescription}</div>
        <div className="text-fg-muted">{confirmation.partialApplicationRisk}</div>
      </div>
    </div>
  );
}
