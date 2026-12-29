"use client";

import React, { useState, useCallback } from "react";
import { cn } from "@/lib/utils";
import { Copy, FileBraces, Check, Eye, Lock, TriangleAlert } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { type MaskingPattern, maskValueByPattern } from "@/lib/data-masking";
import { writeToClipboard } from "@/components/copy-button";
import { cellOf } from "@/lib/export/csv";
import { binaryCellsAsHex, jsonText } from "@/lib/export/json";
import type { VectorColumn } from "@/lib/db/vector/types";
import { classifyValue } from "./renderers/classify";
import { getRenderer } from "./renderers/registry";
import { renderContextFor } from "./utils";

export interface RowDetailSheetProps {
  row: Record<string, unknown>;
  fields: string[];
  isOpen: boolean;
  onClose: () => void;
  rowIndex: number;
  maskingActive?: boolean;
  sensitiveColumns?: Map<string, MaskingPattern>;
  allowReveal?: boolean;
  /** The result's vector columns (`QueryResult.vectorColumns`), so a field of one shows its header and whole value. */
  vectorColumns?: Readonly<Record<string, VectorColumn>>;
}

export function RowDetailSheet({
  row,
  fields,
  isOpen,
  onClose,
  rowIndex,
  maskingActive,
  sensitiveColumns,
  allowReveal,
  vectorColumns,
}: RowDetailSheetProps) {
  /**
   * Which copy just ran, and whether it actually happened (B43). A bare field name
   * could only say "copied", and the write it stood for might never have run: over
   * plain HTTP off loopback `navigator.clipboard` is undefined, and this product ships
   * that way on several distribution channels.
   */
  const [copyOutcome, setCopyOutcome] = useState<{ key: string; copied: boolean } | null>(null);
  const [revealedFields, setRevealedFields] = useState<Set<string>>(new Set());

  // Auto-hide revealed fields after 10s
  const revealField = useCallback((field: string) => {
    setRevealedFields((prev) => new Set(prev).add(field));
    setTimeout(() => {
      setRevealedFields((prev) => {
        const next = new Set(prev);
        next.delete(field);
        return next;
      });
    }, 10000);
  }, []);

  const getDisplayValue = useCallback(
    (
      field: string,
      value: unknown,
    ): { text: string; className: string; preserveWhitespace: boolean; isMasked: boolean } => {
      const pattern = sensitiveColumns?.get(field);
      // Masking short-circuits before renderer selection — renderers never see
      // sensitive values.
      if (maskingActive && pattern && value != null && value !== undefined && !revealedFields.has(field)) {
        return {
          text: maskValueByPattern(value, pattern),
          className: "text-fg-muted italic",
          preserveWhitespace: false,
          isMasked: true,
        };
      }
      const context = renderContextFor(vectorColumns, field);
      const detail = getRenderer(classifyValue(value, context)).renderDetail(value, context);
      return { ...detail, isMasked: false };
    },
    [maskingActive, sensitiveColumns, revealedFields, vectorColumns],
  );

  /** The outcome is reported only once the write has one, never alongside starting it. */
  const copyAndReport = (key: string, text: string) => {
    void writeToClipboard(text).then((copied) => {
      setCopyOutcome({ key, copied });
      setTimeout(() => setCopyOutcome(null), 1500);
    });
  };

  /**
   * What a copy of one field writes: the mask when the field is masked, otherwise the renderer's copy form where it
   * has one, because a vector's detail is a header line over the value and only the value is search data. Every
   * other kind copies the detail text, as it always did.
   */
  const copyTextOf = (field: string, value: unknown): string => {
    const shown = getDisplayValue(field, value);
    if (shown.isMasked) return shown.text;
    const context = renderContextFor(vectorColumns, field);
    return getRenderer(classifyValue(value, context)).renderCopy?.(value, context) ?? shown.text;
  };

  const copyValue = (field: string, value: unknown) => {
    copyAndReport(field, copyTextOf(field, value));
  };

  const copyAllAsJson = () => {
    // Keep raw JSON values for unmasked fields; display text would stringify their types.
    const copiedRow = { ...row };
    for (const field of fields) {
      if (!Object.hasOwn(row, field)) continue;
      const value = row[field];
      const pattern = sensitiveColumns?.get(field);
      if (maskingActive && pattern && value != null && !revealedFields.has(field)) {
        copiedRow[field] = maskValueByPattern(value, pattern);
      } else if (maskingActive && sensitiveColumns && sensitiveColumns.size > 0 && vectorColumns?.[field]) {
        // Declared vectors keep their established renderer copy form under masking.
        const context = renderContextFor(vectorColumns, field);
        copiedRow[field] = getRenderer(classifyValue(value, context)).renderCopy?.(value, context) ?? value;
      }
    }
    copyAndReport("__all__", jsonText(binaryCellsAsHex(copiedRow), 2));
  };

  return (
    <Sheet open={isOpen} onOpenChange={onClose}>
      {/*
        Capped rather than fixed: a six field row took 85% of the screen to show six
        lines, and a 200 field row still needs every pixel of the cap (#800).
      */}
      <SheetContent side="bottom" className="max-h-[85vh] bg-surface border-t border-hairline-strong rounded-t-3xl">
        <SheetHeader className="pb-4 border-b border-hairline">
          <div className="flex items-center justify-between">
            <SheetTitle className="text-fg flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-brand-tint/10 flex items-center justify-center">
                <FileBraces strokeWidth={1.5} className="w-3.5 h-3.5 text-brand" />
              </div>
              Row #{rowIndex + 1}
            </SheetTitle>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill"
              onClick={copyAllAsJson}
            >
              {copyOutcome?.key === "__all__" && copyOutcome.copied && (
                <>
                  <Check strokeWidth={1.5} className="w-3 h-3 mr-1 text-success" /> Copied
                </>
              )}
              {copyOutcome?.key === "__all__" && !copyOutcome.copied && (
                <>
                  <TriangleAlert strokeWidth={1.5} className="w-3 h-3 mr-1 text-warning" /> Copy failed
                </>
              )}
              {copyOutcome?.key !== "__all__" && (
                <>
                  <Copy strokeWidth={1.5} className="w-3 h-3 mr-1" /> Copy JSON
                </>
              )}
            </Button>
          </div>
        </SheetHeader>

        <ScrollArea className="max-h-[calc(85vh-100px)] mt-4">
          {/*
            One field per line is the readable shape on a phone and a waste of a desktop
            window: a 40 column row left most of a 1440px screen empty and scrolled for
            no reason (#800). The list flows into as many columns as the window fits,
            asked for by column WIDTH rather than by a breakpoint, so there is no width
            at which a field is dropped or a column count is wrong for the window - one
            column on a phone, three on a 1440px screen, and every step between.

            Column flow rather than a grid: a grid row is as tall as its tallest cell, so
            one long value left the two fields beside it sitting over a screenful of
            empty space.
          */}
          <div className="columns-sm gap-x-6 px-4 pb-4">
            {fields.map((field) => {
              const value = cellOf(row, field);
              const { text, className, preserveWhitespace, isMasked } = getDisplayValue(field, value);
              const isLongValue = text.length > 50;

              return (
                <div
                  key={field}
                  className="group flex items-start gap-3 break-inside-avoid px-2 py-1.5 rounded-lg border-b border-hairline hover:bg-fill transition-colors"
                >
                  {/*
                    Name beside the value rather than above it. Stacked, one field cost two
                    lines and the window's whole width for a value a few characters long, so
                    a wide row scrolled far past what it needed. The name column is fixed so
                    the names line up and the eye can run down them (#800).
                  */}
                  <p
                    className="w-32 shrink-0 text-xs text-fg-muted font-mono flex items-center gap-1 leading-5"
                    title={field}
                  >
                    <span className="truncate">{field}</span>
                    {isMasked && <Lock strokeWidth={1.5} className="w-2.5 h-2.5 text-hue-purple shrink-0" />}
                  </p>
                  <p
                    className={cn(
                      "flex-1 min-w-0 font-mono text-xs break-all leading-5",
                      className,
                      preserveWhitespace && "whitespace-pre-wrap",
                      isLongValue && "text-xs",
                    )}
                  >
                    {text}
                  </p>
                  <div className="flex items-center gap-1 shrink-0">
                    {isMasked && allowReveal && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 p-0 opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={() => revealField(field)}
                        title="Reveal value (10s)"
                      >
                        <Eye className="w-3.5 h-3.5 text-hue-purple" />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 opacity-0 group-hover:opacity-100 transition-opacity"
                      onClick={() => copyValue(field, value)}
                    >
                      {copyOutcome?.key === field && copyOutcome.copied && (
                        <Check strokeWidth={1.5} className="w-3.5 h-3.5 text-success" />
                      )}
                      {copyOutcome?.key === field && !copyOutcome.copied && (
                        <TriangleAlert strokeWidth={1.5} className="w-3.5 h-3.5 text-warning" />
                      )}
                      {copyOutcome?.key !== field && <Copy strokeWidth={1.5} className="w-3.5 h-3.5 text-fg-muted" />}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
