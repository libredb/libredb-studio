"use client";

import { EllipsisVertical } from "lucide-react";
import { cn } from "@/lib/utils";

export interface RowMenuTriggerProps {
  /** The row's own name: a screen reader reads a list of these, and "More" repeated forty times names nothing. */
  readonly label: string;
  readonly open: boolean;
  /**
   * Whether Tab reaches it. Only the row the reader is on offers its trigger: every mounted row offering one would add
   * a tab stop per row.
   */
  readonly tabbable: boolean;
  /** Handed the button, whose box the menu is placed against. */
  readonly onOpen: (element: HTMLElement) => void;
}

/**
 * The visible way into a row's menu (Task 33), drawn by the object tree's rows and the Keys panel's.
 *
 * Its row is `group relative` or positioned, and keeps a 28px gutter on the right for it.
 */
export function RowMenuTrigger({ label, open, tabbable, onOpen }: RowMenuTriggerProps) {
  return (
    <button
      type="button"
      data-testid="tree-row-menu-trigger"
      aria-label={`Actions for ${label}`}
      aria-haspopup="menu"
      aria-expanded={open}
      tabIndex={tabbable ? 0 : -1}
      onClick={(event) => {
        // The row under it answers click AND keydown. Without stopping here a press would also activate the row,
        // opening the object in a tab behind the menu it just opened, or collapsing the folder the menu belongs to.
        event.stopPropagation();
        onOpen(event.currentTarget);
      }}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(
        "absolute right-1 flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-brand",
        open
          ? "opacity-100"
          : // Shown on hover, on focus anywhere in the row, and always where there is no
            // hover to have: a touch reader cannot reveal anything by pointing at it.
            "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
      )}
    >
      <EllipsisVertical aria-hidden="true" strokeWidth={1.5} className="w-3.5 h-3.5" />
    </button>
  );
}
