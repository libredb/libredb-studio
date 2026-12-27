"use client";

import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { engineOf } from "@/lib/catalog/client-catalog";
import { cn } from "@/lib/utils";

interface WireCompatibilityHintProps {
  /** The chosen engine's id: any engine the page's catalog serves, a provider package's included. */
  type: string;
}

/**
 * Tells the user that the driver they just selected also serves other engines
 * (issue #424, Phase 0). It exists because the connection dialog offers one driver
 * button per engine, and a button names a wire-compatible relative only while a search
 * finds it by that name.
 *
 * One line counts the relatives and the rest waits behind it, closed at first: an engine
 * with many relatives has more to say than a screen holds, and the form's address fields
 * come under it. The caller keys it by the engine, so another engine's notes start closed.
 *
 * It names the relatives the chosen engine's provider package declares in its manifest, read
 * from the page's catalog (`ClientEngine.relatives`), each with its tested versions
 * and its notes, shown as declared once the line is pressed. Studio holds no relative of its own.
 *
 * A declared relative's notes are listed, since the package has no docs table of Studio's
 * to point at and the contract bounds them to eight short sentences. What the dialog must
 * not do is publish a bare name and imply parity we never measured, so the closed line
 * names no product, and this component draws a name only with its tested versions and its
 * notes. The engine search is the exception: a card it finds by a product names that product
 * alone, and its versions and limits are here once the engine is chosen.
 */
export function WireCompatibilityHint({ type }: WireCompatibilityHintProps) {
  const catalog = useEngineCatalog();
  const [open, setOpen] = useState(false);
  const declared = engineOf(catalog, type)?.relatives ?? [];
  if (declared.length === 0) return null;

  return (
    <div
      className="rounded-lg border border-hairline bg-panel px-3 py-2 text-xs text-fg-muted"
      data-testid="wire-compat-hint"
    >
      {/* Over the box's own padding, so the whole box is the button while the notes are closed. */}
      <div className="-mx-3 -my-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={open ? "wire-compat-details" : undefined}
          className="flex items-center gap-2 w-full px-3 py-2 rounded-lg text-left hover:text-fg transition-all"
        >
          <span>
            {`This driver also serves ${declared.length} other ${declared.length === 1 ? "product" : "products"}: tested versions and limits`}
          </span>
          <ChevronDown className={cn("w-3 h-3 ml-auto shrink-0 transition-transform", open && "rotate-180")} />
        </button>
      </div>
      {open && (
        <div id="wire-compat-details" className="mt-2">
          <p>
            This driver also serves{" "}
            {declared.map((relative, index) => (
              <span key={relative.product}>
                {index > 0 && ", "}
                <span className="text-fg">{relative.product}</span>{" "}
                <span className="text-fg-subtle">(tested on {relative.tested.join(", ")})</span>
              </span>
            ))}
            .
          </p>
          {declared
            .filter((relative) => relative.notes.length > 0)
            .map((relative) => (
              <ul
                key={relative.product}
                aria-label={`${relative.product} notes`}
                className="mt-1 list-disc pl-4 text-fg-subtle"
                data-testid={`wire-compat-notes-${relative.product}`}
              >
                {relative.notes.map((note, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- a manifest may state one note twice; the list is declared data, never reordered.
                  <li key={index}>{note}</li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </div>
  );
}
