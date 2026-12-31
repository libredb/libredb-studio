import type { ShowcaseEntry } from "@/lib/catalog/login-showcase";
import { presentationOf } from "@/lib/engine-presentation";

interface DatabaseShowcaseProps {
  variant: "desktop" | "mobile";
  /** The served engines in the showcase's order, composed by the page's server component (`loginCatalogFacts`). */
  showcase: readonly ShowcaseEntry[];
}

/**
 * The login hero's engine list, on both surfaces.
 *
 * The engines and their order come from the showcase the page's server component composes from the served records
 * (`loginShowcaseOf` in src/lib/catalog/login-showcase.ts, in the order distribution/showcase-order.json states), and
 * each name, icon and accent colour from `presentationOf` (src/lib/engine-presentation.ts): the icon and colour a
 * provider package declares, or the neutral icon where it declares none. Nothing here types an engine name: the
 * defect issue #425 closes was two hand-written five-item arrays in `login-form.tsx` that stopped tracking
 * the engine list three providers ago, so serving an engine must be enough to publish it.
 *
 * The two variants need two different token families and this is one of the two easiest
 * places in the page to ship invisible text (`community-section.tsx` records the other):
 * the desktop block sits inside the hero's left column, which is pinned dark by a nested
 * `dark` class and therefore re-declares fill/hairline/fg for that subtree only, while the
 * mobile block lives in the right panel and follows the viewer's theme through
 * muted/foreground. Swapping either set into the other surface renders the pills the same
 * colour as their background.
 *
 * `pointer-events-none select-none` matches the decorative feature cards above it: this is
 * showcase content on an unauthenticated page, not navigation.
 *
 * The desktop text sits at `fg-tertiary` rather than further down the ramp because the ramp
 * runs out of contrast before it runs out of steps on this ground: `fg-subtle` over
 * `surface` measures 2.6:1 and `fg-muted` over a `fill` pill 3.9:1, both under the 4.5:1
 * WCAG AA floor for 12px type. `fg-tertiary` is 7.7:1 and is already the hero's own body
 * colour, so the block reads as one family rather than as an exception.
 */
export function DatabaseShowcase({ variant, showcase }: DatabaseShowcaseProps) {
  if (variant === "desktop") {
    return <DesktopDatabases showcase={showcase} />;
  }
  return <MobileDatabases showcase={showcase} />;
}

/**
 * The list's height is bounded to whole rows, so the hero fits its viewport whatever the number of served engines
 * (#541, held by e2e/login.spec.ts for the served list and for one of 100 engines). `--rows` is that number: a row is
 * one 1rem line of `text-xs` and the 0.125rem of `gap-y-0.5` follows each but the last, so the bound never cuts a name
 * through. A short viewport leaves out the tail, the least recognised engines; they stay in the markup for a screen
 * reader and the tests, and the proof row below counts every external one.
 *
 * It clips rather than scrolls: a scroll container would be a tab stop before the sign-in form.
 *
 * The numbers were measured in a browser with 100 engines and 60 relatives. Without this list and the relatives line the
 * hero needs 554px at a width of 1280 and 537px at 1366. Beside the line's bound (wire-compatible-line.tsx) that leaves
 * 8 rows at 1366x768, 9 at 1280x800, 14 from a height of 900 and 16, all of the 100, from 1000. The ranges do not
 * overlap, so no rule depends on the order the stylesheet puts them in.
 *
 * The gaps are at their floor: a narrower column gap crowds a label against the next one's icon. When the hero needs
 * room, change the rows here and not the gaps.
 */
function DesktopDatabases({ showcase }: { showcase: readonly ShowcaseEntry[] }) {
  return (
    <ul
      aria-label="Supported databases"
      data-testid="database-showcase-desktop"
      className="flex flex-wrap gap-x-1.5 gap-y-0.5 max-h-[calc(var(--rows)*1.125rem-0.125rem)] overflow-hidden [--rows:8] [@media(800px<=height<900px)]:[--rows:9] [@media(900px<=height<1000px)]:[--rows:14] [@media(height>=1000px)]:[--rows:16] pointer-events-none select-none"
    >
      {showcase.map((db) => {
        const { icon: Icon, color } = presentationOf(db.label, db.presentation);
        return (
          <li key={db.id} className="flex items-center gap-1.5 text-xs text-fg-tertiary">
            <Icon className={`h-3.5 w-3.5 ${color}`} aria-hidden="true" />
            {/*
              Label and marker share ONE span rather than sitting as two flex children. As
              flex children the gap between them was visual only - the item's text read
              "LibreDB(embedded)" with no separator at all, which is what a screen reader and
              a copy-paste get. Inside one span the space is a real text node.

              No colour class on the marker: it inherits the item's own `fg-tertiary`.
              Stepping it down the ramp is what the eye wants and what the ramp cannot give
              on this ground - the measurements in this file's header put `fg-muted` at 3.9:1
              and `fg-subtle` at 2.6:1, both under the 4.5:1 AA floor for type this small.
              The parentheses carry the demotion instead.
            */}
            <span>
              <span data-engine-label>{db.label}</span>
              {db.embedded && <span> (embedded)</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function MobileDatabases({ showcase }: { showcase: readonly ShowcaseEntry[] }) {
  return (
    <ul
      aria-label="Supported databases"
      data-testid="database-showcase-mobile"
      className="flex flex-wrap justify-center gap-2 pointer-events-none select-none"
    >
      {showcase.map((db) => (
        <li key={db.id} className="text-[10px] px-2.5 py-1 rounded-full bg-muted text-muted-foreground font-medium">
          <span data-engine-label>{db.label}</span>
          {db.embedded && <span> (embedded)</span>}
        </li>
      ))}
    </ul>
  );
}
