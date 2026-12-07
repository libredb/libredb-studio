// The engine catalogue engines/list answers (part 2, "Where each per-engine fact comes from"): each external engine
// of the catalog the backend serves (`servedEngines()`, src/lib/db/server-catalog.ts), with the form facts its record's
// client facts hold. It reads only a record's id, its `client` and
// the classes its grants give the fields the engine declares for itself, constructs no provider and imports no engine
// table: the connection dialog's field vocabulary is the one Studio table it reads, to refuse a field that is neither
// one of Studio's own nor declared by the engine.
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import {
  CONNECTION_FIELD_DESCRIPTORS,
  type ConnectionField,
  PLACEABLE_FIELDS,
  type PlaceableField,
} from "@/lib/db/connection-fields";
import { type ComposedFormEntry, composeFormEntry, composeStringEntry } from "@/lib/db/connection-compose";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { DialogFieldName } from "@libredb/provider-sdk/manifest";
import type { DeclaredEngineField, EngineCatalog, EngineField, EngineForm } from "../protocol";

const PLACEABLE: ReadonlySet<ConnectionField> = new Set(PLACEABLE_FIELDS);

function isPlaceable(field: string): field is PlaceableField {
  return PLACEABLE.has(field as ConnectionField);
}

/**
 * How the flow asks and stores `field`, one of `record`'s fields: null for one of Studio's connection fields, else the
 * class the record's grants give the field the engine declares for itself and the input kind its declared control
 * reads as: a text box as text, a text area as none, and a select as a pick of the choices the `dialog.options` entry
 * of `form`, the record's composed form (`composeFormEntry`), lists, with whether it offers None.
 *
 * @throws {Error} Naming the engine and the field, for a field the dialog does not draw, neither one of Studio's own nor
 * declared by the engine: a name the engine does not declare, such as a member of the connection record, which the SDK's
 * validator refuses in an engine's `connection.fields` (`field-not-declared`), so only a record no admission composed
 * reaches this refusal. Naming the engine and the field too, for a declared field the record's grants give no class, which the
 * grant composition gives every declared field, and for a declared select its form lists no choices for, which the SDK's
 * validator refuses (`options-missing`).
 */
function declaredOf(record: EngineRecord, form: ComposedFormEntry, field: string): DeclaredEngineField | null {
  if (Object.hasOwn(CONNECTION_FIELD_DESCRIPTORS, field)) return null;
  const entry = record.client.connection.declaredFields.find(({ name }) => name === field);
  if (entry === undefined) {
    throw new Error(
      `${record.id} declares the connection field ${field}, which Studio's connection dialog does not draw.`,
    );
  }
  const granted = record.grants.connectionFieldClasses.find((each) => each.field === field);
  if (granted === undefined) {
    throw new Error(`${record.id} declares the connection field ${field}, to which Studio's grant gives no class.`);
  }
  const { control } = entry.dialog;
  if (control.kind !== "select") return { class: granted.class, input: control.kind === "textarea" ? "none" : "text" };
  const options = form.dialog.options.find((each) => each.field === field);
  if (options === undefined) {
    throw new Error(`${record.id} declares the connection field ${field} as a select with no choices.`);
  }
  return {
    class: granted.class,
    input: "select",
    choices: options.choices.map(({ value, label }) => ({ value, label })),
    offerNone: control.offerNone,
  };
}

/**
 * The text `list`, one of a composed form's dialog lists, declares for `field`: an empty or absent one as null, so the wire says
 * "none declared" one way.
 */
function declared(
  list: readonly { readonly field: DialogFieldName; readonly text: string }[],
  field: string,
): string | null {
  const text = list.find((entry) => entry.field === field)?.text;
  return text === undefined || text === "" ? null : text;
}

/**
 * Where the dialog draws `field`: its placement in `form`, the record's composed form, for a placeable field, "open" for
 * every other one.
 *
 * @throws {Error} Naming the engine's display name and the field, for a placeable field with no declared placement,
 * the sentence the web dialog refuses it with (`connectionFieldPlacement` in src/lib/db/connection-form.ts). The SDK's
 * validator refuses such a declaration (`placement-missing`), so only a record no admission composed reaches it.
 */
function placement(displayName: string, form: ComposedFormEntry, field: string): EngineField["placement"] {
  if (!isPlaceable(field)) return "open";
  const where = form.dialog.placement.find((entry) => entry.field === field)?.where;
  if (where === undefined) throw new Error(`${displayName} declares no placement for ${field}`);
  return where;
}

/**
 * One engine's form facts as engines/list carries them, read from its record's client facts, its connection form and
 * its connection string each composed once (`composeFormEntry`, `composeStringEntry`); constructs no provider.
 */
export function engineForm(record: EngineRecord): EngineForm {
  const { client } = record;
  const form = composeFormEntry(client.connection.form);
  return {
    type: record.id,
    label: client.displayName,
    // "" is a declaration of its own: the Host box opens empty rather than keeping what it held.
    defaultHost: form.defaults.host ?? null,
    defaultPort: form.defaults.port === undefined ? "" : String(form.defaults.port),
    pasteScheme: composeStringEntry(client.connectionString).scheme,
    keepsPastedString: client.connection.dialogOffersUri,
    offersSsl: form.tls.modes.length > 0,
    fields: client.connection.fields.map((name) => ({
      name,
      label: declared(form.dialog.labels, name),
      hint: declared(form.dialog.hints, name),
      placeholder: declared(form.dialog.placeholders, name),
      placement: placement(client.displayName, form, name),
      declared: declaredOf(record, form, name),
    })),
  };
}

/**
 * The records of `engines`, the catalog the backend serves, whose location is external and, when `enabled` is not
 * null, whose id it holds, in the connection picker's order (`inPickerOrder`, docs/providers/CONTRACT.md, clause M-91),
 * the order the web dialog lists them in: the enabled set the factory's refusal reads keeps an engine out here too. The
 * paste formats are the web box's own phrase over every served record (`pasteFormatsText`), whatever is enabled.
 */
export function engineCatalog(
  engines: ReadonlyMap<string, EngineRecord>,
  enabled: readonly string[] | null,
): EngineCatalog {
  const allowed = enabled === null ? null : new Set(enabled);
  return {
    engines: inPickerOrder(engines.values())
      .filter((record) => record.client.location === "external" && (allowed === null || allowed.has(record.id)))
      .map(engineForm),
    pasteFormats: pasteFormatsText(engines.values()),
  };
}
