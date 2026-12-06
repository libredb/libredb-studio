"use client";

import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { engineOf } from "@/lib/catalog/client-catalog";
import { compatibleEnginesFor, type WireCompatibleEngine } from "@/lib/db/compatibility";

interface WireCompatibilityHintProps {
  /** The chosen engine's id: any engine the page's catalog serves, a provider package's included. */
  type: string;
  /** Injectable for tests; defaults to Studio's own rows (`WIRE_COMPATIBLE_ENGINES`), none today. */
  engines?: readonly WireCompatibleEngine[];
}

/**
 * Tells the user that the driver they just selected also serves other engines
 * (issue #424, Phase 0). It exists because the connection dialog offers one driver
 * button per engine and none of them says "MariaDB", so a MariaDB user has no way to
 * know that MySQL is the right button.
 *
 * It names two kinds of product. Studio's own rows (`WIRE_COMPATIBLE_ENGINES`), none
 * today, each name the version it was verified on and its tier.
 * A provider package's engine's relatives are the ones its manifest declares, read
 * from the page's catalog (`ClientEngine.relatives`), each with its tested versions
 * and its notes, shown as declared and with no tier, since a package states none.
 *
 * One of Studio's rows has its caveats ANNOUNCED here, not listed. Every verified engine
 * diverges from its driver somewhere in the introspection surface, and printing every
 * caveat line would turn a hint into a wall; the per-engine detail lives in the docs
 * compatibility table, which is scannable and has room for it. What the dialog must
 * not do is publish a bare name and imply parity we never measured - hence the
 * notice. A declared relative's notes are listed, since the package has no docs
 * table of Studio's to point at and the contract bounds them to eight short sentences.
 */
export function WireCompatibilityHint({ type, engines }: WireCompatibilityHintProps) {
  const catalog = useEngineCatalog();
  const verified = engines ?? compatibleEnginesFor(type);
  const declared = engineOf(catalog, type)?.relatives ?? [];
  if (verified.length === 0 && declared.length === 0) return null;

  const hasCaveats = verified.some((engine) => engine.caveats.length > 0);

  return (
    <div
      className="rounded-lg border border-hairline bg-panel px-3 py-2 text-xs text-fg-muted"
      data-testid="wire-compat-hint"
    >
      <p>
        This driver also serves{" "}
        {verified.map((engine, index) => (
          <span key={engine.name}>
            {index > 0 && ", "}
            <span className="text-fg">{engine.name}</span>{" "}
            <span className="text-fg-subtle">(verified on {engine.probedVersion})</span>
            {engine.tier !== "full" && (
              <span className="text-fg-subtle" data-testid={`wire-compat-tier-${engine.name}`}>
                {engine.tier === "query-only" ? " - query editor only" : " - partial support"}
              </span>
            )}
          </span>
        ))}
        {declared.map((relative, index) => (
          <span key={relative.product}>
            {verified.length + index > 0 && ", "}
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
      {hasCaveats && (
        <p className="mt-1 text-fg-subtle" data-testid="wire-compat-caveat-notice">
          Some of these expose fewer monitoring and statistics views than the driver&apos;s own engine. The
          compatibility table in the docs lists what each one is missing.
        </p>
      )}
    </div>
  );
}
