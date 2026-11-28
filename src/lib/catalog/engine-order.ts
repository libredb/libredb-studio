/**
 * The order the connection dialog's engine picker lists a catalog's engines in (docs/providers/CONTRACT.md, clause
 * M-91): Studio's, decided from what every served engine declares, so no list names an engine and no manifest member
 * states a place. The web dialog's picker (src/hooks/use-connection-form.ts), its Paste URL formats
 * (src/lib/connection-paste-formats.ts) and the VS Code extension's Add Connection list
 * (vscode-extension/src/backend/engine-catalog.ts) all read it.
 *
 * Type imports only, so any bundle may load it. tests/unit/lib/catalog/engine-order.test.ts holds the rule.
 */
import type { EngineLocation } from "@libredb/provider-sdk/manifest";

/** What the picker's order reads of an engine: its id and its client facts' display name and location. */
export interface PickerOrdered {
  readonly id: string;
  readonly client: { readonly displayName: string; readonly location: EngineLocation };
}

/** Each location's rank: the external engines, a database the user already runs, before the embedded ones. */
const LOCATION_RANK: Readonly<Record<EngineLocation, number>> = { external: 0, embedded: 1 };

/** Display names compared as a reader sorts them: case and accents aside, so "alpha" and "Alpha" tie. */
const DISPLAY_NAMES = new Intl.Collator("en", { sensitivity: "base" });

/**
 * `engines` in the picker's order (M-91): the external engines, then the embedded ones, each by display name under
 * `Intl.Collator("en", { sensitivity: "base" })`, two names the collator holds equal by id in code-unit order.
 * A new array; `engines` is not changed. Pure.
 */
export function inPickerOrder<E extends PickerOrdered>(engines: Iterable<E>): E[] {
  return [...engines].sort(
    (a, b) =>
      LOCATION_RANK[a.client.location] - LOCATION_RANK[b.client.location] ||
      DISPLAY_NAMES.compare(a.client.displayName, b.client.displayName) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
