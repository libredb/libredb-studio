/**
 * How a browser surface draws a served engine: the command palette, the sidebar, the admin overview and the pickers'
 * type label each decide availability with the catalog's gate (`engineRefusal`, src/lib/catalog/client-catalog.ts),
 * then draw the engine `engineOf` answers through `enginePresentation`.
 *
 * The rule is one plain lookup. The label is always the engine declaration's display name (`client.displayName`),
 * which equals the bundled label of every bundled engine. Studio's bundled engines keep their icon and identity colour
 * in `DB_UI_CONFIG` (src/lib/db-ui-config.ts), each row leaving with its engine; any other served engine, a provider
 * package's, draws the one neutral icon and colour below until the contract has a presentation chapter
 * (docs/providers/CONTRACT.md, "Not yet in this contract"). The only question asked is whether Studio bundles a
 * presentation row for the id: the catalog carries no source for an engine, and none is needed.
 * tests/unit/lib/engine-presentation.test.ts holds the rule.
 */
import { Database, Unplug } from "lucide-react";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { DB_UI_CONFIG, type DBIcon } from "@/lib/db-ui-config";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

/** How a surface draws one served engine: its declared display name, an icon and a colour class. */
export interface EnginePresentation {
  readonly label: string;
  readonly icon: DBIcon;
  readonly color: string;
}

/**
 * The icon of a connection whose type no served engine has (FND-1, or an engine only refused packages name): the
 * sidebar row, the command palette and the admin overview draw it in place of an engine's icon.
 */
export const UNAVAILABLE_CONNECTION_ICON: DBIcon = Unplug;

/** The icon of a served engine Studio bundles no icon for: a provider package's engine. */
export const PACKAGE_ENGINE_ICON: DBIcon = Database;

/**
 * The colour of that icon: a foreground token of Studio's theme (src/styles/theme.css), since every hue the theme
 * declares is a bundled engine's identity colour.
 */
export const PACKAGE_ENGINE_COLOR = "text-fg-secondary";

/**
 * `engine`'s presentation: its declared display name, and the icon and colour of its row of `DB_UI_CONFIG` where
 * Studio bundles one, else the neutral icon and colour. The row is read only for an own key of the table, so an id such
 * as `"constructor"` is never answered by `Object.prototype`. Pure.
 */
export function enginePresentation(engine: ClientEngine): EnginePresentation {
  const label = engine.client.displayName;
  if (!Object.hasOwn(DB_UI_CONFIG, engine.id)) {
    return { label, icon: PACKAGE_ENGINE_ICON, color: PACKAGE_ENGINE_COLOR };
  }
  // An own key of the table is a bundled engine's id: the table is keyed by exactly the bundled ids, `BundledEngineId`.
  const row = DB_UI_CONFIG[engine.id as BundledEngineId];
  return { label, icon: row.icon, color: row.color };
}
