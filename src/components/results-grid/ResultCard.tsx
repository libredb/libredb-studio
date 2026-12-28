"use client";

import React, { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Hash, ChevronRight, Lock } from "lucide-react";
import { type MaskingPattern, maskValueByPattern } from "@/lib/data-masking";
import type { VectorColumn } from "@/lib/db/vector/types";
import { cellOf } from "@/lib/export/csv";
import { formatCellValue, renderContextFor } from "./utils";

export interface ResultCardProps {
  row: Record<string, unknown>;
  fields: string[];
  primaryColumn: string;
  idColumn: string | null;
  index: number;
  onSelect: () => void;
  maskingActive?: boolean;
  sensitiveColumns?: Map<string, MaskingPattern>;
  /** The result's vector columns (`QueryResult.vectorColumns`), so a preview field of one draws as a vector cell. */
  vectorColumns?: Readonly<Record<string, VectorColumn>>;
}

export function ResultCard({
  row,
  fields,
  primaryColumn,
  idColumn,
  index,
  onSelect,
  maskingActive,
  sensitiveColumns,
  vectorColumns,
}: ResultCardProps) {
  const primaryValue: unknown = cellOf(row, primaryColumn);
  const idValue: unknown = idColumn ? cellOf(row, idColumn) : null;
  const idMasked = maskingActive && idColumn != null && idValue != null && sensitiveColumns?.has(idColumn) === true;

  // Mask primary value if sensitive
  const displayPrimary = useMemo(() => {
    if (maskingActive && sensitiveColumns?.has(primaryColumn) && primaryValue != null) {
      return maskValueByPattern(primaryValue, sensitiveColumns.get(primaryColumn)!);
    }
    if (primaryValue == null) return `Row ${index + 1}`;
    // A declared vector column draws as the grid draws it, not as the comma-joined text of its elements.
    const context = renderContextFor(vectorColumns, primaryColumn);
    return context === undefined ? String(primaryValue) : formatCellValue(primaryValue, context).display;
  }, [maskingActive, sensitiveColumns, primaryColumn, primaryValue, index, vectorColumns]);

  const displayId = useMemo(() => {
    if (idValue == null || idColumn == null) return null;
    if (maskingActive && sensitiveColumns?.has(idColumn)) {
      return maskValueByPattern(idValue, sensitiveColumns.get(idColumn)!);
    }
    return String(idValue);
  }, [idValue, idColumn, maskingActive, sensitiveColumns]);

  // Show first 4 fields (excluding primary and id)
  const previewFields = fields.filter((f) => f !== primaryColumn && f !== idColumn).slice(0, 4);

  return (
    <button
      type="button"
      onClick={onSelect}
      className="w-full text-left bg-raised border border-hairline rounded-xl p-4 active:scale-[0.98] transition-all cursor-pointer hover:border-hairline-strong hover:bg-overlay"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-brand-tint/10 flex items-center justify-center shrink-0">
            <Hash strokeWidth={1.5} className="w-3.5 h-3.5 text-brand" />
          </div>
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                "text-xs font-medium truncate",
                maskingActive && sensitiveColumns?.has(primaryColumn) ? "text-fg-muted italic" : "text-fg",
              )}
            >
              {displayPrimary}
            </p>
            {displayId != null && (
              <p className={cn("text-xs font-mono", idMasked ? "text-fg-muted italic" : "text-fg-muted")}>
                #{displayId}
              </p>
            )}
          </div>
        </div>
        <ChevronRight strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-subtle" />
      </div>

      <div className="space-y-2">
        {previewFields.map((field) => {
          const value = cellOf(row, field);
          const pattern = sensitiveColumns?.get(field);
          const isMasked = maskingActive && pattern && value != null && value !== undefined;
          const formatted = formatCellValue(value, renderContextFor(vectorColumns, field));
          const displayValue = isMasked ? maskValueByPattern(value, pattern) : formatted.display;
          const className = isMasked ? "text-fg-muted italic" : formatted.className;

          return (
            <div key={field} className="flex items-center justify-between text-xs">
              <span className="text-fg-muted truncate mr-2">
                {field}
                {isMasked && <Lock strokeWidth={1.5} className="w-2.5 h-2.5 inline ml-1 text-hue-purple" />}
              </span>
              <span className={cn("truncate max-w-[60%] text-right font-mono", className)}>{displayValue}</span>
            </div>
          );
        })}
        {fields.length > previewFields.length + 2 && (
          <p className="text-xs text-fg-subtle text-center pt-1">
            +{fields.length - previewFields.length - 2} more fields
          </p>
        )}
      </div>
    </button>
  );
}
