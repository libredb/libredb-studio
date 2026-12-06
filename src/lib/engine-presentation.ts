/**
 * How a browser surface draws a served engine: the command palette, the sidebar, the admin overview and the pickers'
 * type label each decide availability with the catalog's gate (`engineRefusal`, src/lib/catalog/client-catalog.ts),
 * then draw the engine `engineOf` answers through `enginePresentation`.
 *
 * The label is always the engine declaration's display name (`client.displayName`). A served engine draws the icon and
 * colour its declaration's presentation states (docs/providers/CONTRACT.md, clauses M-92 and C-119), each part on its
 * own: the declared shapes drawn by Studio (`declaredIconComponent` in src/components/icons/declared-icon.tsx) and the
 * declared identity colour's class (`IDENTITY_COLOR_CLASSES`), else the one neutral icon and colour below.
 * `presentationOf` holds the rule for a surface that draws an engine from its parts, the login showcase.
 * tests/unit/lib/engine-presentation.test.ts holds the rule.
 */
import { Database, Unplug } from "lucide-react";
import type { IdentityColor, Presentation } from "@libredb/provider-sdk/manifest";
import { declaredIconComponent } from "@/components/icons/declared-icon";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { DBIcon } from "@/lib/db-ui-config";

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

/** The icon of a served engine whose package declares none. */
export const PACKAGE_ENGINE_ICON: DBIcon = Database;

/**
 * The colour of a served engine whose package declares none: a foreground token of Studio's theme
 * (src/styles/theme.css), no identity colour.
 */
export const PACKAGE_ENGINE_COLOR = "text-fg-secondary";

/**
 * The class that draws each identity colour a package may declare (`identityColor` in
 * packages/provider-sdk/src/manifest/manifest.schema.json), written out whole: Tailwind generates a rule only for a
 * class name that appears complete in source, so a class built at run time from a declared token, `text-$token`, would
 * draw nothing. tests/unit/lib/engine-presentation.test.ts holds its keys equal to the schema's colours and to the
 * identity tokens src/styles/theme.css declares, and each value written here as `text-` and its key.
 */
export const IDENTITY_COLOR_CLASSES: Readonly<Record<IdentityColor, string>> = Object.freeze({
  "hue-amber": "text-hue-amber",
  "hue-amber-alt": "text-hue-amber-alt",
  "hue-blue": "text-hue-blue",
  "hue-blue-alt": "text-hue-blue-alt",
  "hue-cyan": "text-hue-cyan",
  "hue-cyan-alt": "text-hue-cyan-alt",
  "hue-emerald": "text-hue-emerald",
  "hue-emerald-alt": "text-hue-emerald-alt",
  "hue-fuchsia": "text-hue-fuchsia",
  "hue-fuchsia-alt": "text-hue-fuchsia-alt",
  "hue-green": "text-hue-green",
  "hue-green-alt": "text-hue-green-alt",
  "hue-indigo": "text-hue-indigo",
  "hue-indigo-alt": "text-hue-indigo-alt",
  "hue-lime": "text-hue-lime",
  "hue-lime-alt": "text-hue-lime-alt",
  "hue-mauve": "text-hue-mauve",
  "hue-mist": "text-hue-mist",
  "hue-neutral": "text-hue-neutral",
  "hue-olive": "text-hue-olive",
  "hue-orange": "text-hue-orange",
  "hue-orange-alt": "text-hue-orange-alt",
  "hue-pink": "text-hue-pink",
  "hue-pink-alt": "text-hue-pink-alt",
  "hue-purple": "text-hue-purple",
  "hue-purple-alt": "text-hue-purple-alt",
  "hue-red": "text-hue-red",
  "hue-red-alt": "text-hue-red-alt",
  "hue-rose": "text-hue-rose",
  "hue-rose-alt": "text-hue-rose-alt",
  "hue-sky": "text-hue-sky",
  "hue-sky-alt": "text-hue-sky-alt",
  "hue-slate": "text-hue-slate",
  "hue-slate-alt": "text-hue-slate-alt",
  "hue-stone": "text-hue-stone",
  "hue-taupe": "text-hue-taupe",
  "hue-teal": "text-hue-teal",
  "hue-teal-alt": "text-hue-teal-alt",
  "hue-violet": "text-hue-violet",
  "hue-violet-alt": "text-hue-violet-alt",
  "hue-yellow": "text-hue-yellow",
  "hue-yellow-alt": "text-hue-yellow-alt",
  "hue-zinc": "text-hue-zinc",
});

/**
 * The presentation of an engine labelled `label`: the icon and colour `declared` states, each part on its own, else the
 * neutral icon or colour. Pure.
 */
export function presentationOf(label: string, declared: Presentation | null): EnginePresentation {
  return {
    label,
    icon: declared?.icon === undefined ? PACKAGE_ENGINE_ICON : declaredIconComponent(declared.icon),
    color: declared?.color === undefined ? PACKAGE_ENGINE_COLOR : IDENTITY_COLOR_CLASSES[declared.color],
  };
}

/** `engine`'s presentation: its declared display name, and the icon and colour `presentationOf` answers for it. Pure. */
export function enginePresentation(engine: ClientEngine): EnginePresentation {
  return presentationOf(engine.client.displayName, engine.presentation);
}
