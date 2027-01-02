import { Fragment } from "react";

interface WireCompatibleLineProps {
  variant: "desktop" | "mobile";
  /** The wire-compatible products' names, from the login page's engine facts, composed on the server. */
  names: readonly string[];
}

/**
 * The engines that connect through a driver of their own name's making.
 *
 * The login page named its own providers and stopped there, while the product connects to
 * more named products than that: the others speak a wire protocol we already ship and
 * were published in README.md and the docs compatibility table, but nowhere a visitor to
 * the front door could see them. This line closes that gap and nothing else - the count and
 * every name come from its `names` prop, which the login page's server component reads from
 * the login facts (`loginCatalogFacts` in src/lib/catalog/served-client-catalog.ts): each
 * served engine's relatives its package's manifest declares, so the next probed engine joins
 * the page by being added to its package's manifest.
 *
 * What it deliberately does NOT carry is a relative's tested versions or its notes.
 * `WireCompatibilityHint` shows them in the connection dialog, where there is room to say that a relative is
 * query-editor only or reports row counts you should not trust. A hero
 * line has no room for one qualification per relative, and the alternative to qualifying them is
 * not to imply parity: the wording claims a measurement, which is the one thing every entry
 * here really has (issue #424's claim discipline - "connects is not supported"), and the
 * docs table is where a reader finds out how much of the product each one gives them.
 *
 * The two variants exist for the same reason `database-showcase.tsx` has two: the desktop
 * block sits in the hero's left column, pinned dark by a nested `dark` class, so it needs
 * that subtree's own `fg-*` tokens, while the mobile block follows the viewer's theme
 * through `muted-foreground`. Swapping either set into the other surface renders the text
 * the same colour as its background.
 *
 * `pointer-events-none select-none` and no anchor: this is decorative showcase content on
 * an unauthenticated page, which is the rule the rest of the hero already follows.
 *
 * `leading-snug` rather than the hero's usual `leading-relaxed`, and the lead sentence is as
 * short as it can be while still claiming a measurement rather than parity: both are height
 * budget. The desktop line is clamped for the same reason the engine list above it is bounded
 * (database-showcase.tsx, where the measurement is): 60 relatives take nine lines at a width of
 * 1280, which only a viewport of 1000px and more has room for. Below that it ends in an ellipsis
 * after five, and the sentence's own count still states them all.
 *
 * Nothing is drawn without a name: a server whose engines in use declare no relative has nothing to add to its list.
 */
export function WireCompatibleLine({ variant, names }: WireCompatibleLineProps) {
  if (names.length === 0) return null;
  const isDesktop = variant === "desktop";
  return (
    <p
      data-testid={`wire-compatible-${variant}`}
      className={
        isDesktop
          ? "text-xs text-fg-tertiary leading-snug line-clamp-5 [@media(height>=1000px)]:line-clamp-9 pointer-events-none select-none"
          : "text-[10px] text-center text-muted-foreground leading-snug pointer-events-none select-none"
      }
    >
      Plus {names.length} wire-compatible {names.length === 1 ? "engine," : "engines, each"} measured on a live
      instance:{" "}
      {names.map((name, index) => (
        <Fragment key={name}>
          {index > 0 && ", "}
          <span data-relative-name className={isDesktop ? "text-fg-secondary" : "text-foreground"}>
            {name}
          </span>
        </Fragment>
      ))}
      .
    </p>
  );
}
