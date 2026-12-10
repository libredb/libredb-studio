"use client";

import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { engineOf } from "@/lib/catalog/client-catalog";

interface WireCompatibilityHintProps {
  /** The chosen engine's id: any engine the page's catalog serves, a provider package's included. */
  type: string;
}

/**
 * Tells the user that the driver they just selected also serves other engines
 * (issue #424, Phase 0). It exists because the connection dialog offers one driver
 * button per engine and none of them names a wire-compatible relative, so that
 * relative's user has no way to know which button is the right one.
 *
 * It names the relatives the chosen engine's provider package declares in its manifest, read
 * from the page's catalog (`ClientEngine.relatives`), each with its tested versions
 * and its notes, shown as declared. Studio holds no relative of its own.
 *
 * A declared relative's notes are listed, since the package has no docs table of Studio's
 * to point at and the contract bounds them to eight short sentences. What the dialog must
 * not do is publish a bare name and imply parity we never measured.
 */
export function WireCompatibilityHint({ type }: WireCompatibilityHintProps) {
  const catalog = useEngineCatalog();
  const declared = engineOf(catalog, type)?.relatives ?? [];
  if (declared.length === 0) return null;

  return (
    <div
      className="rounded-lg border border-hairline bg-panel px-3 py-2 text-xs text-fg-muted"
      data-testid="wire-compat-hint"
    >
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
  );
}
