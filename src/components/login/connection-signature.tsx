"use client";

import { useEffect, useState } from "react";
import type { ShowcaseEntry } from "@/lib/catalog/login-showcase";

/** How long one scheme holds before the next replaces it. */
const CYCLE_MS = 2600;

/** One URI of the signature: the engine's id, its scheme and the rest of the address. */
export interface SignatureUri {
  readonly type: string;
  readonly scheme: string;
  readonly rest: string;
}

/**
 * The URIs the signature cycles through, built from the showcase entries the page's server component composed from
 * the served records (`loginShowcaseOf` in src/lib/catalog/login-showcase.ts): each entry whose connection string
 * shows a scheme and whose connection form states a default port, with that port. Nothing here is typed by hand, so an
 * engine that gains a scheme joins the rotation and one whose default port moves follows it.
 *
 * An engine that states a scheme but no default port is left out: the line reads as a real connection string, and
 * without a port the engine states there is no address to show, so it is neither drawn with an empty port nor given
 * one the engine does not state.
 *
 * Order follows the showcase rather than any table, so the rotation opens on the engine the showcase leads with.
 */
export function signatureUris(showcase: readonly ShowcaseEntry[]): readonly SignatureUri[] {
  return showcase.flatMap((entry) =>
    entry.scheme === null || entry.port === null
      ? []
      : [{ type: entry.id, scheme: `${entry.scheme}://`, rest: `user@db.internal:${entry.port}/app` }],
  );
}

/**
 * The hero's one bold element: a line that reads as a real connection string and changes
 * its scheme on a slow cycle.
 *
 * It is the thesis of the product stated in the product's own vernacular - you point this
 * at a database you already run - and it replaces the wall of engine pills that made the
 * panel unreadable. The engine COUNT is claimed once, in the proof row; this line is the
 * evidence for it, and it can only show schemes the dialog's paste rows actually read (`servedPasteRows`).
 *
 * Accessibility: the animated line is `aria-hidden` because a string that rewrites itself
 * every 2.6s is hostile to a screen reader. The same information is served statically to
 * assistive technology by the visually hidden list below it, which names every scheme at
 * once. Under `prefers-reduced-motion: reduce` the cycle never starts and the first URI
 * stands, so the page has no motion at all rather than a faster or subtler motion.
 *
 * A showcase with no engine in the rotation (`signatureUris` is empty) renders nothing and starts no cycle: there is
 * no connection string to state, so the hero shows no signature line rather than an empty or invented one.
 */
export function ConnectionSignature({ showcase }: { readonly showcase: readonly ShowcaseEntry[] }) {
  const [index, setIndex] = useState(0);
  const uris = signatureUris(showcase);

  useEffect(() => {
    // Read the preference in an effect, not during render: the server has no matchMedia,
    // and branching on it during render would hydrate a different tree than it sent.
    if (uris.length === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const timer = setInterval(() => {
      setIndex((current) => (current + 1) % uris.length);
    }, CYCLE_MS);
    return () => clearInterval(timer);
  }, [uris.length]);

  if (uris.length === 0) return null;
  const current = uris[index];

  return (
    <div className="space-y-2">
      <div
        data-testid="connection-signature"
        aria-hidden="true"
        className="font-mono text-xl xl:text-2xl tracking-tight text-fg-tertiary select-none"
      >
        <span key={current.type} className="text-brand animate-in fade-in duration-500">
          {current.scheme}
        </span>
        {current.rest}
      </div>
      <ul className="sr-only">
        {uris.map((uri) => (
          <li key={uri.type}>{uri.scheme}</li>
        ))}
      </ul>
    </div>
  );
}
