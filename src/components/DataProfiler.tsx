"use client";

import { appFetch } from "@/lib/config/base-path";
import { readTextStream } from "@/lib/llm/utils/read-text-stream";
import { useState, useEffect, useMemo } from "react";
import { LoaderCircle, ChartColumn, X, CircleAlert, Sparkles, Lock, Download } from "lucide-react";
import { cn } from "@/lib/utils";
import { DatabaseConnection } from "@/lib/types";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import { machineColumns, schemaContextOf, type DetailedObject } from "@/lib/db/detailed-object";
import {
  detectSensitiveColumnsFromConfig,
  loadMaskingConfig,
  maskingInForce,
  maskValueByPattern,
  type MaskingConfig,
  type MaskingPattern,
} from "@/lib/data-masking";
import { buildConnectionPayload, catalogField } from "@/hooks/use-connection-payload";
import { useReadGeneration } from "@/hooks/use-read-generation";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { dataProfileText, type ColumnProfile, type ProfileData } from "@/lib/export/data-profile";
import { downloadText } from "@/lib/export/download";
import { MAX_SCHEMA_CONTEXT_CHARS } from "@/lib/llm/types";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SchemaReadFailure } from "@/components/SchemaReadFailure";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { renderProse } from "@/components/rich-text";

/**
 * The null share a card draws. Read only on a column without `error`, which the route
 * always answers with its null figures; the fallback exists for the type alone.
 */
const nullPercentOf = (column: ColumnProfile): number => column.nullPercent ?? 0;

/** "N distinct", or "distinct unknown" where the engine refused the count: never a 0 it did not measure. */
const distinctLabel = (column: ColumnProfile): string =>
  column.distinctCount === undefined ? "distinct unknown" : `${column.distinctCount.toLocaleString()} distinct`;

/**
 * The mean null share over the columns whose nulls were counted. A column the engine could
 * not count has no share, and averaging it in as 0 % is what made a table that failed to
 * profile read as one with no NULLs at all.
 */
function averageNullText(columns: readonly ColumnProfile[]): string {
  const counted = columns.flatMap((column) => (column.nullPercent === undefined ? [] : [column.nullPercent]));
  if (counted.length === 0) return "n/a";
  return `${Math.round(counted.reduce((sum, share) => sum + share, 0) / counted.length)}%`;
}

interface DataProfilerProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * The object's ADDRESS, one element per segment (#789, Task 35). Not a name: two
   * containers can hold one label, and the profiler used to be handed the label and
   * profile whichever object the schema list held first.
   */
  tablePath: readonly string[];
  tableSchema: DetailedObject | null;
  /** Why the open connection's schema could not be read (#3832), stated in place of the profile when no entry is held. */
  schemaError?: string | null;
  connection: DatabaseConnection | null;
  /** The object's database on a server-level connection (#1530), where its profile is read. */
  catalog?: string;
  databaseType?: string;
  /**
   * Optional API adapter: when provided, bypasses the built-in /api/db/profile fetch. It is handed the names of the
   * columns of the object's schema row, the list the built-in fetch sends.
   */
  onProfile?: (params: {
    connectionId: string;
    tablePath: readonly string[];
    columns: readonly string[];
  }) => Promise<ProfileData>;
  /** Optional API adapter: when provided, bypasses the built-in /api/ai/describe-schema fetch. */
  onDescribeSchema?: (params: { tableName: string; schemaContext: string }) => Promise<string>;
  /**
   * Whether a profile is followed by the AI summary, through `onDescribeSchema` or the built-in fetch; true when
   * absent. False asks no summary and draws no AI Analysis block: a shell that can ask no model says so here.
   */
  offersAiSummary?: boolean;
  /**
   * The three masking inputs the results grid takes, with the grid's defaults: the saved
   * configuration when none is given, an absent role read as `user`, and an absent switch
   * read as the configuration's own flag. A shell hands both surfaces the same values, so
   * a column the grid masks is masked here too (#1421).
   */
  maskingConfig?: MaskingConfig;
  maskingEnabled?: boolean;
  userRole?: string;
}

export function DataProfiler({
  isOpen,
  onClose,
  tablePath,
  tableSchema,
  schemaError = null,
  connection,
  catalog,
  databaseType,
  onProfile,
  onDescribeSchema,
  offersAiSummary = true,
  maskingConfig,
  maskingEnabled,
  userRole,
}: DataProfilerProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [aiSummary, setAiSummary] = useState("");
  const [aiError, setAiError] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * Which profile run is the CURRENT one. A run belongs to the object and the connection it was started for, and its
   * answer, a host's or the route's, can arrive after the reader moved on from either, so every write of a run and of
   * its AI summary asks first (`useReadGeneration`).
   */
  const runs = useReadGeneration();
  // The address as one string, for the header and for the AI prompt. `pathKey` is the
  // comparable spelling and is what the effect below depends on: an array prop is a new
  // identity on every render, so depending on it directly would re-fetch forever.
  const tableName = objectPathLabel(tablePath);
  const tableKey = pathKey(tablePath);

  /*
    The columns whose values this profile masks, decided exactly as the results grid decides:
    `maskingInForce` for whether masking applies at all, `detectSensitiveColumnsFromConfig`
    for which columns. It used to come from a fixed list of built-in names instead, so a
    column an admin masked showed its min, max and samples in clear here, and a pattern the
    admin disabled stayed masked (#1421). Every value this component prints or sends, on
    screen, in an export and in the AI summary request, goes through this one map.
  */
  const resolvedMaskingConfig = useMemo(() => maskingConfig ?? loadMaskingConfig(), [maskingConfig]);
  const maskingActive = maskingInForce(userRole, resolvedMaskingConfig, maskingEnabled);

  /**
   * The masking map over every column name this profile can print: the schema's AND the
   * profile's own. A host's `onProfile` answers whatever columns it likes, and a name the
   * schema does not hold must not be the one column that escapes the configuration.
   */
  const sensitiveColumnsOf = (data: ProfileData | null): Map<string, MaskingPattern> => {
    if (!maskingActive) return new Map();
    const names = new Set([
      ...(tableSchema?.columns ?? []).map((c) => c.name),
      ...(data?.columns ?? []).map((c) => c.name),
    ]);
    return detectSensitiveColumnsFromConfig([...names], resolvedMaskingConfig);
  };
  const sensitiveColumnNames = sensitiveColumnsOf(profile);

  const exportProfile = (format: "csv" | "json") => {
    if (!profile) return;

    const safeTableName = profile.tableName.replace(/[^a-zA-Z0-9_-]/g, "_") || "table";

    downloadText(
      dataProfileText(profile, sensitiveColumnNames, format),
      format === "csv" ? "text/csv" : "application/json",
      `data_profile_${safeTableName}_${Date.now()}.${format}`,
    );
  };

  const fetchAiSummary = async (data: ProfileData, isCurrent: () => boolean) => {
    setIsAiLoading(true);
    setAiError(null);
    try {
      // The profile table lists every column, but the summary goes to a model, which never sees a column the
      // engine only inferred from sampled data: `machineColumns` decides which, as it does in `schemaContextOf` below.
      const declared = new Set(machineColumns(tableSchema?.columns ?? []));
      const withheld = new Set(
        (tableSchema?.columns ?? []).filter((column) => !declared.has(column)).map((column) => column.name),
      );
      // Built from `data` itself: `profile` is set in the same tick and has not rendered yet.
      const sensitive = sensitiveColumnsOf(data);
      const shownValue = (column: string, value: string): string => {
        const pattern = sensitive.get(column);
        return pattern ? maskValueByPattern(value, pattern) : value;
      };
      const profileSummary = data.columns
        .filter((c) => !withheld.has(c.name))
        .map((c) =>
          c.nullPercent === undefined
            ? `${c.name}: could not be profiled`
            : // Masked as on screen: a model is one more reader the configuration hides the value from.
              `${c.name}: ${c.nullPercent}% null, ${distinctLabel(c)}, min=${c.minValue ? shownValue(c.name, c.minValue) : "N/A"}, max=${c.maxValue ? shownValue(c.name, c.maxValue) : "N/A"}`,
        )
        .join("\n");

      const tableSchemaSnippet = tableSchema ? schemaContextOf([tableSchema]) : "";
      let fullSchemaContext = `Table: ${tableName} (${data.totalRows} rows)\n\nColumn Profiles:\n${profileSummary}\n\nSchema:\n${tableSchemaSnippet}`;
      if (fullSchemaContext.length > MAX_SCHEMA_CONTEXT_CHARS) {
        fullSchemaContext = fullSchemaContext.slice(0, MAX_SCHEMA_CONTEXT_CHARS);
      }

      if (onDescribeSchema) {
        // Platform adapter: use callback instead of fetch
        const result = await onDescribeSchema({ tableName, schemaContext: fullSchemaContext });
        if (isCurrent()) setAiSummary(result);
      } else {
        // Default: existing fetch behavior
        const response = await appFetch("/api/ai/describe-schema", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            schemaContext: fullSchemaContext,
            databaseType,
            mode: "table",
          }),
        });

        if (!response.ok) {
          const err = await response.json().catch(() => ({ error: "AI summary failed" }));
          if (isCurrent()) setAiError(err.error || "AI summary failed");
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) return;

        // Nobody reads the rest of a summary the reader moved on from, so its stream is stopped.
        await readTextStream(reader, setAiSummary, isCurrent);
      }
    } catch (err) {
      if (isCurrent()) setAiError(err instanceof Error ? err.message : "AI summary failed");
    } finally {
      if (isCurrent()) setIsAiLoading(false);
    }
  };

  // Declared above the effect that calls it: react-compiler
  // (react-hooks/immutability) rejects reading a `const` binding from a position
  // earlier than its declaration. Stable, so the effect lists it and only the keys below start a run:
  // a new `onProfile`, column list or masking configuration reaches the next run and starts none.
  const fetchProfile = useStableCallback(async () => {
    if (!connection || !tableSchema || tablePath.length === 0) return;
    const isCurrent = runs.begin();
    setIsLoading(true);
    setError(null);

    try {
      let data: ProfileData;
      const columns = tableSchema.columns?.map((c) => c.name) || [];

      if (onProfile) {
        // Platform adapter: use callback instead of fetch
        data = await onProfile({ connectionId: connection.id, tablePath, columns });
      } else {
        // Default: existing fetch behavior
        const response = await appFetch("/api/db/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The seed id for a managed connection: the browser's copy has had its
          // password and connection string stripped, so the object cannot be
          // resolved to a database from a cold provider cache.
          body: JSON.stringify({ ...buildConnectionPayload(connection), ...catalogField(catalog), tablePath, columns }),
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error || "Profile failed");
        }

        data = await response.json();
      }

      if (!isCurrent()) return;
      setProfile(data);

      // Trigger AI summary, where the shell offers one.
      if (offersAiSummary) void fetchAiSummary(data, isCurrent);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  });

  // Keyed on whether the object has a schema entry as well: one that arrives while the profiler is open is read then,
  // and one that leaves clears the drawn profile, so the card never shows the sentence below beside a profile. Keyed on
  // the connection's id too, since two connections can hold one path. The cleanup supersedes the run it ends, whose
  // own writes no longer land, so it clears both loading flags for it.
  const hasSchemaEntry = tableSchema !== null;
  const connectionId = connection?.id;
  useEffect(() => {
    if (isOpen) void fetchProfile();
    return () => {
      runs.supersede();
      setIsLoading(false);
      setIsAiLoading(false);
      setProfile(null);
      setAiSummary("");
      setAiError(null);
      setError(null);
    };
  }, [isOpen, tableKey, hasSchemaEntry, connectionId, fetchProfile, runs]);

  /*
    Escape closes the modal.

    U4: `/api/db/profile` can fail for any provider (#427 measured it on a
    key-value engine, where the route answered 400 for every key-prefix row), and the card that
    failure renders was a dead end - this shell is hand-rolled rather than a
    `ui/dialog`, so nothing bound Escape for it and the header control was the only
    exit. Swapping the shell for the Radix primitive would bring Escape along, but
    it also portals the card out of the subtree `[data-studio-workspace]` styles by
    descendant selector, and re-homing the embedded surface's chrome is a larger
    change than a dismiss fix should make.

    Registered on `document`, following CommandPalette's shortcut effect
    (`CommandPalette` in src/components/CommandPalette.tsx): the card takes no focus of its own when
    it opens, so a handler on the card would never see the key. Bound only while
    open, so a closed profiler - of which the tree holds one per surface - is not a
    listener that swallows Escape from whatever else is on screen.
  */
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Radix's Dialog (the shortcuts dialog, #746) handles Escape in the capture
      // phase and only calls preventDefault(), never stopPropagation() - so with
      // both open, this bubble-phase listener still fires. Without this check, one
      // Escape closed the shortcuts dialog AND the profiler underneath it.
      if (event.defaultPrevented) return;
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const omitted = profile?.omittedColumns ?? [];

  return (
    <>
      {/*
        Mounted only while the profiler is open (#746) - it unmounts, listener and all, the
        same instant `isOpen` does, matching the Escape effect above. Mounted here as well as in
        the standalone shell because this component is published in `@libredb/studio/components`,
        so a caller other than `Studio.tsx` renders it too.
      */}
      <ShortcutsDialog />
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
        <div className="bg-overlay border border-hairline-strong rounded-xl shadow-2xl w-full max-w-2xl mx-4 max-h-[85vh] flex flex-col overflow-hidden">
          {/* Header */}
          {/*
          `shrink-0` and `relative z-10`, and the title row `min-w-0` with the table
          name truncating: the card is `overflow-hidden`, so a header that shrinks or
          overflows takes its close control out of reach along with it - and the names
          that overflow it are exactly the ones the profile route fails on (a key-value
          engine's key prefix is a whole glob, not an identifier).
        */}
          <div className="relative z-10 shrink-0 flex items-center justify-between gap-2 px-5 py-3 border-b border-hairline">
            <div className="flex min-w-0 items-center gap-2">
              <ChartColumn strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0 text-hue-cyan" />
              <span className="text-xs font-medium text-fg shrink-0">Data Profiler</span>
              <span className="text-xs text-fg-muted font-mono truncate">{tableName}</span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {profile && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs font-medium text-fg-tertiary hover:text-fg-bright gap-1.5"
                    >
                      <Download strokeWidth={1.5} className="w-3 h-3" />
                      Export
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="bg-raised border-hairline-strong text-fg-secondary">
                    <DropdownMenuItem onClick={() => exportProfile("csv")} className="text-xs cursor-pointer">
                      Export as CSV
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => exportProfile("json")} className="text-xs cursor-pointer">
                      Export as JSON
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              <button
                onClick={onClose}
                aria-label="Close data profiler"
                className="shrink-0 p-1 rounded hover:bg-fill text-fg-muted"
              >
                <X strokeWidth={1.5} className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-auto p-5 space-y-4">
            {/*
              The profile's columns come from the object's schema entry, so with none nothing is read; said here rather
              than leaving the card empty with no request and no reason. A read that failed states its own reason instead.
              A read still running is not told apart here: it draws the first sentence until it ends.
            */}
            {tableSchema === null &&
              (schemaError === null ? (
                <p className="text-xs text-fg-muted">
                  This object is not in the connection&apos;s schema reading, so Studio cannot profile it.
                </p>
              ) : (
                <div data-testid="data-profiler-schema-error" className="flex items-start gap-2 text-warning">
                  <SchemaReadFailure message={schemaError} />
                </div>
              ))}

            {isLoading && (
              <div className="flex items-center justify-center gap-2 py-12 text-fg-muted">
                <LoaderCircle strokeWidth={1.5} className="w-5 h-5 animate-spin" />
                <span className="text-xs">Profiling {tableName}...</span>
              </div>
            )}

            {error && (
              <div className="bg-danger-tint/10 border border-danger-tint/20 rounded-lg p-3 text-xs text-danger flex items-center gap-2">
                <CircleAlert strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0" />
                {error}
              </div>
            )}

            {profile && (
              <>
                {/* Summary Stats */}
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-surface rounded-lg p-3 border border-hairline">
                    <p className="text-xs font-medium text-fg-muted">Total Rows</p>
                    <p className="text-xs font-medium text-fg mt-1">{profile.totalRows.toLocaleString()}</p>
                  </div>
                  <div className="bg-surface rounded-lg p-3 border border-hairline">
                    <p className="text-xs font-medium text-fg-muted">Columns</p>
                    <p className="text-xs font-medium text-fg mt-1">
                      {omitted.length > 0
                        ? `${profile.columns.length} of ${profile.columns.length + omitted.length}`
                        : profile.columns.length}
                    </p>
                  </div>
                  <div className="bg-surface rounded-lg p-3 border border-hairline">
                    <p className="text-xs font-medium text-fg-muted">Avg Null %</p>
                    <p className="text-xs font-medium text-fg mt-1">{averageNullText(profile.columns)}</p>
                  </div>
                </div>

                {omitted.length > 0 && (
                  <p className="text-xs text-fg-muted">
                    {`Not profiled, past the first ${profile.columns.length} columns: ${omitted.join(", ")}`}
                  </p>
                )}

                {/* Column Profiles */}
                <div className="space-y-2">
                  <h3 className="text-xs font-medium text-fg-tertiary">Column Profiles</h3>
                  {profile.columns.map((col) => (
                    <div key={col.name} className="bg-surface rounded-lg p-3 border border-hairline">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-fg">{col.name}</span>
                          {col.type && <span className="text-xs text-fg-muted font-mono">{col.type}</span>}
                          {sensitiveColumnNames.has(col.name) && (
                            <span title="Sensitive column - values masked">
                              <Lock strokeWidth={1.5} className="w-3 h-3 text-hue-purple" />
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-fg-muted">{distinctLabel(col)}</span>
                      </div>

                      {col.error ? (
                        <p className="text-xs text-warning">{col.error}</p>
                      ) : (
                        <>
                          {/* Null bar */}
                          <div className="flex items-center gap-2 mb-1.5">
                            <div className="flex-1 h-1.5 bg-overlay rounded-full overflow-hidden">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-all",
                                  nullPercentOf(col) > 50
                                    ? "bg-danger-tint"
                                    : nullPercentOf(col) > 20
                                      ? "bg-warning-tint"
                                      : "bg-success-tint",
                                )}
                                style={{ width: `${100 - nullPercentOf(col)}%` }}
                              />
                            </div>
                            <span
                              className={cn(
                                "text-xs font-mono w-10 text-right",
                                nullPercentOf(col) > 50
                                  ? "text-danger"
                                  : nullPercentOf(col) > 20
                                    ? "text-warning"
                                    : "text-success",
                              )}
                            >
                              {nullPercentOf(col)}% null
                            </span>
                          </div>

                          {/* Min/Max */}
                          <div className="flex gap-4 text-xs">
                            {col.minValue &&
                              (() => {
                                const rule = sensitiveColumnNames.get(col.name);
                                const display = rule
                                  ? maskValueByPattern(col.minValue, rule)
                                  : col.minValue.substring(0, 30);
                                return (
                                  <span className="text-fg-muted">
                                    min:{" "}
                                    <span
                                      className={cn("font-mono", rule ? "text-fg-muted italic" : "text-fg-tertiary")}
                                    >
                                      {display}
                                    </span>
                                  </span>
                                );
                              })()}
                            {col.maxValue &&
                              (() => {
                                const rule = sensitiveColumnNames.get(col.name);
                                const display = rule
                                  ? maskValueByPattern(col.maxValue, rule)
                                  : col.maxValue.substring(0, 30);
                                return (
                                  <span className="text-fg-muted">
                                    max:{" "}
                                    <span
                                      className={cn("font-mono", rule ? "text-fg-muted italic" : "text-fg-tertiary")}
                                    >
                                      {display}
                                    </span>
                                  </span>
                                );
                              })()}
                          </div>

                          {/* Measures the engine refused for this column, each with its reason */}
                          {col.warnings?.map((warning) => (
                            <p key={warning} className="text-xs text-warning mt-1">
                              {warning}
                            </p>
                          ))}

                          {/* Sample Values */}
                          {col.sampleValues && col.sampleValues.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {col.sampleValues.map((val, i) => {
                                const rule = sensitiveColumnNames.get(col.name);
                                const display = rule ? maskValueByPattern(val, rule) : val.substring(0, 20);
                                return (
                                  <span
                                    key={i}
                                    className={cn(
                                      "text-xs px-1.5 py-0.5 bg-overlay rounded font-mono",
                                      rule ? "text-fg-muted italic" : "text-fg-tertiary",
                                    )}
                                  >
                                    {display}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>

                {/* AI Summary */}
                {(aiSummary || isAiLoading || aiError) && (
                  <div className="bg-hue-cyan-tint/5 border border-hue-cyan-tint/10 rounded-lg p-4">
                    <div className="flex items-center gap-2 mb-2">
                      <Sparkles strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-cyan" />
                      <span className="text-xs font-medium text-hue-cyan">AI Analysis</span>
                      {isAiLoading && <LoaderCircle strokeWidth={1.5} className="w-3 h-3 animate-spin text-hue-cyan" />}
                    </div>
                    {aiSummary && <div className="space-y-1 text-fg-tertiary">{renderProse(aiSummary)}</div>}
                    {aiError && <div className="text-xs text-danger leading-relaxed">{aiError}</div>}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
