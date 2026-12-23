import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/utils";

/** A line that opens what stands under it. What is closed is not on the page, so nobody tabs into it. */
export function Fold({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        className="flex w-full items-start gap-1 rounded py-1 text-left text-xs text-fg-tertiary hover:text-fg"
      >
        <ChevronRight
          aria-hidden
          strokeWidth={1.5}
          className={cn(
            "mt-px size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span className="min-w-0 break-words">{label}</span>
      </button>
      {open && (
        <div id={id} className="pl-[1.125rem]">
          {children}
        </div>
      )}
    </div>
  );
}
