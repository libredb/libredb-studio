/**
 * A planted provider package engine that declares connection fields of its own (`connection.declaredFields`), one of
 * each control and class, served to a browser's copy of a client catalog whose register row grants three of them a
 * class looser than secret. The tests of the connection dialog, its field rules and the payload's resolution key read
 * it, so each holds the same engine.
 *
 * - `tenantRegion`: a select with no None choice, identity, granted identity, framed in the provider cache key; a
 *   condition reads it, so it declares its absent value, `eu`, which is also where a new form starts it.
 * - `tenantPhrase`: a verbatim monospace text box, secret, required by a field rule.
 * - `routeMap`: a text area, public, granted public, drawn only while `tenantRegion` is `eu`.
 * - `viewNote`: a free text box, public, granted public.
 * - `planNote`: a free text box, identity, not granted, so Studio stores it, and the dialog masks it, as secret, and
 *   the provider cache key frames it as secret although its declaration states the key does not.
 */
import type { RegisterGrants } from "@libredb/grant-register";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { type EditableEngine, withDeclaredFields } from "./package-catalog";
import { plantedClientCatalog, publishedPlantedClientCatalog } from "./planted-client-catalog";

/** The planted engine's id. */
export const DECLARING_ENGINE = "acmedeclared";

/** The planted engine's display name, which the dialog's engine picker draws. */
export const DECLARING_ENGINE_NAME = "Acme Declared";

/** The sentence the planted engine's field rule refuses a blank `tenantPhrase` with. */
export const PHRASE_REQUIRED = "Enter the tenant phrase.";

/** The planted engine's declared fields, in declaration order. */
export const DECLARED_FIELD_NAMES = ["tenantRegion", "tenantPhrase", "routeMap", "viewNote", "planNote"] as const;

/** The planted engine's declared fields, their dialogs and labels, and the dialog entries naming them. */
export function withPlantedDeclaredFields(engine: EditableEngine): void {
  (engine as Record<string, unknown>).displayName = DECLARING_ENGINE_NAME;
  withDeclaredFields([
    {
      name: "tenantRegion",
      class: "identity",
      cacheKey: true,
      label: "Region",
      dialog: { control: { kind: "select", offerNone: false }, save: "always", icon: "globe" },
    },
    {
      name: "tenantPhrase",
      class: "secret",
      cacheKey: true,
      label: "Tenant phrase",
      dialog: {
        control: { kind: "text", typing: "verbatim", monospace: true },
        save: "nonEmpty",
        icon: "key",
      },
    },
    {
      name: "routeMap",
      class: "public",
      cacheKey: false,
      label: "Route map",
      dialog: { control: { kind: "textarea", rows: 7 }, save: "nonEmpty", icon: null },
    },
    {
      name: "viewNote",
      class: "public",
      cacheKey: false,
      label: "View note",
      dialog: {
        control: { kind: "text", typing: "free", monospace: false },
        save: "trimmed",
        icon: null,
      },
    },
    {
      name: "planNote",
      class: "identity",
      cacheKey: false,
      label: "Plan note",
      dialog: {
        control: { kind: "text", typing: "free", monospace: false },
        save: "typed",
        icon: null,
      },
    },
  ])(engine);
  const dialog = engine.connection.dialog as Partial<Record<string, unknown[]>> | undefined;
  engine.connection.dialog = {
    ...dialog,
    hints: [...(dialog?.hints ?? []), { field: "routeMap", text: "One route per line." }],
    placeholders: [...(dialog?.placeholders ?? []), { field: "viewNote", text: "a note for this view" }],
    options: [
      ...(dialog?.options ?? []),
      {
        field: "tenantRegion",
        choices: [
          { value: "eu", label: "Europe" },
          { value: "us", label: "United States" },
        ],
      },
    ],
    shownWhen: [...(dialog?.shownWhen ?? []), { field: "routeMap", when: { field: "tenantRegion", equals: "eu" } }],
    absentValues: [...(dialog?.absentValues ?? []), { field: "tenantRegion", value: "eu" }],
  };
  engine.connection.fieldRules = [
    ...(engine.connection.fieldRules as unknown[]),
    { field: "tenantPhrase", required: PHRASE_REQUIRED, format: null, charRange: null },
  ];
}

/** The register row's grants of the planted engine: three of its declared fields granted the class they ask for. */
export const DECLARED_FIELD_GRANTS: Partial<RegisterGrants> = {
  connectionFieldClasses: [
    { field: "tenantRegion", class: "identity" },
    { field: "routeMap", class: "public" },
    { field: "viewNote", class: "public" },
  ],
};

/** The browser's copy of a client catalog serving the bundled engines and the planted engine, its row granted. */
export function declaredFieldsCatalog(): ClientCatalog {
  return plantedClientCatalog(
    [DECLARING_ENGINE],
    [],
    { [DECLARING_ENGINE]: withPlantedDeclaredFields },
    {},
    { [DECLARING_ENGINE]: DECLARED_FIELD_GRANTS },
  ).client;
}

/**
 * {@link declaredFieldsCatalog} over the published catalog: the planted engine beside the bundled engines and every
 * package the distribution lists, such as PostgreSQL's, for a case that switches the form to a package's engine.
 */
export function publishedDeclaredFieldsCatalog(): ClientCatalog {
  return publishedPlantedClientCatalog(
    [DECLARING_ENGINE],
    [],
    { [DECLARING_ENGINE]: withPlantedDeclaredFields },
    {},
    { [DECLARING_ENGINE]: DECLARED_FIELD_GRANTS },
  ).client;
}
