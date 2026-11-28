// The engine catalogue engines/list answers (part 2, "Where each per-engine fact comes from"): each external engine
// of the catalog the backend serves (`servedEngines()`, src/lib/db/server-catalog.ts), with the form facts its record's
// client facts hold, a legacy engine's and an admitted package's alike. It reads only a record's id and its `client`,
// constructs no provider and imports no engine table: the connection dialog's field vocabulary is the one Studio
// table it reads, to refuse a field the dialog does not draw.
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import {
  CONNECTION_FIELD_DESCRIPTORS,
  type ConnectionField,
  PLACEABLE_FIELDS,
  type PlaceableField,
} from "@/lib/db/connection-fields";
import type { ConnectionFormEntry } from "@/lib/db/engine-catalog/projection";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { FieldName } from "@libredb/provider-sdk/manifest";
import type { EngineCatalog, EngineField, EngineForm } from "../protocol";

const PLACEABLE: ReadonlySet<ConnectionField> = new Set(PLACEABLE_FIELDS);

function isPlaceable(field: ConnectionField): field is PlaceableField {
  return PLACEABLE.has(field);
}

/**
 * `field` as a field of Studio's connection dialog.
 *
 * @throws {Error} Naming the engine and the field, for a field the dialog does not draw: a seed-only field, which the
 * SDK's validator admits in an engine's `connection.fields` (measured on the minimal manifest with `agentReadRoots`), so
 * a served package can reach this refusal; no legacy engine does.
 */
function dialogField(id: string, field: FieldName): ConnectionField {
  if (!Object.hasOwn(CONNECTION_FIELD_DESCRIPTORS, field)) {
    throw new Error(`${id} declares the connection field ${field}, which Studio's connection dialog does not draw.`);
  }
  return field as ConnectionField;
}

/**
 * The text `list`, one of a form's dialog lists, declares for `field`: an empty or absent one as null, so the wire says
 * "none declared" one way.
 */
function declared(
  list: readonly { readonly field: FieldName; readonly text: string }[],
  field: ConnectionField,
): string | null {
  const text = list.find((entry) => entry.field === field)?.text;
  return text === undefined || text === "" ? null : text;
}

/**
 * Where the dialog draws `field`: its declared placement for a placeable field, "open" for every other one.
 *
 * @throws {Error} Naming the engine's display name and the field, for a placeable field with no declared placement,
 * the sentence the web dialog refuses it with (`connectionFieldPlacement` in src/lib/db/connection-form.ts). The SDK's
 * validator refuses such a declaration (`placement-missing`), so only a record no admission composed reaches it.
 */
function placement(displayName: string, form: ConnectionFormEntry, field: ConnectionField): EngineField["placement"] {
  if (!isPlaceable(field)) return "open";
  const where = form.dialog.placement.find((entry) => entry.field === field)?.where;
  if (where === undefined) throw new Error(`${displayName} declares no placement for ${field}`);
  return where;
}

/** One engine's form facts as engines/list carries them, read from its record's client facts; constructs no provider. */
export function engineForm(record: EngineRecord): EngineForm {
  const { client } = record;
  const { form } = client.connection;
  return {
    type: record.id,
    label: client.displayName,
    // "" is a declaration of its own: the Host box opens empty rather than keeping what it held.
    defaultHost: form.defaults.host ?? null,
    defaultPort: form.defaults.port === undefined ? "" : String(form.defaults.port),
    pasteScheme: client.connectionString.scheme,
    keepsPastedString: client.connection.dialogOffersUri,
    offersSsl: form.tls.modes.length > 0,
    fields: client.connection.fields.map((name) => {
      const field = dialogField(record.id, name);
      return {
        name: field,
        label: declared(form.dialog.labels, field),
        hint: declared(form.dialog.hints, field),
        placeholder: declared(form.dialog.placeholders, field),
        placement: placement(client.displayName, form, field),
      };
    }),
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
