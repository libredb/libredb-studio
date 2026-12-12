/**
 * The body of the connection dialog for one engine, worked out from its form entry and the field descriptors rather
 * than by the dialog: which rows it draws, in which order, and which fields go behind the Advanced accordion.
 *
 * The order is the engine's own `connectionFields` order, or its `dialogOrder` where it declares one, with two rows
 * placed by rule: the address row where the engine lists its host, and the login row where it lists its first
 * credential (first of all where it takes no address, and right after the address row, empty, where it takes no
 * credential). A field the engine shows only under a condition (`fieldShownWhen`) leaves its row and is drawn at its own place while the
 * condition holds; Host and Port under a condition are drawn in the address row only while it holds, the row itself
 * only while one of them is. A field the engine declares for itself (`declaredFields` of its form) is drawn at its own place in
 * that order, never in a row of several fields, or behind the Advanced accordion where its declaration states
 * `dialog.advanced`, which its form composes as the accordion's compact box.
 *
 * UI-free, like the two tables it reads, so it is tested without a render.
 */
import { type ConnectionFormSpec, type DialogField, declaredFieldDescriptor } from "@/lib/db/connection-form";
import { connectionFieldShown, type DialogFieldValues } from "@/lib/db/connection-field-rules";
import type { DeclaredFieldName } from "@libredb/provider-sdk/manifest";
import {
  type BodyConnectionField,
  type BodyFieldDescriptor,
  bodyFieldDescriptor,
  CONNECTION_FIELD_DESCRIPTORS,
  CONNECTION_FIELD_GROUPS,
  type ConnectionField,
  type ConnectionFieldGroupName,
  isBodyConnectionField,
} from "@/lib/db/connection-fields";

/** A field the one renderer draws: a core field its descriptor row describes, or one its engine declares for itself. */
export type DrawnField = BodyConnectionField | DeclaredFieldName;

/** One row of the dialog's body. */
export type ConnectionFormSlot =
  /** The Host box, with the Port box beside it where the engine takes one. */
  | { readonly kind: "address" }
  /** Fields drawn side by side; may be empty for a group that is always drawn. */
  | {
      readonly kind: "group";
      readonly group: ConnectionFieldGroupName;
      readonly fields: readonly BodyConnectionField[];
    }
  /** One field alone, with the descriptor it is drawn by: its descriptor row, or the one its form composed. */
  | { readonly kind: "field"; readonly field: DrawnField; readonly descriptor: BodyFieldDescriptor };

/** A field its engine declares behind the Advanced accordion, with the descriptor its form composed for it. */
export interface AdvancedField {
  readonly field: DeclaredFieldName;
  readonly descriptor: BodyFieldDescriptor;
}

export interface ConnectionFormLayout {
  /**
   * Whether the address row has a Port box: an engine whose whole address is one URL takes none, and an engine whose
   * condition hides Port under the form's values draws none.
   */
  readonly takesPort: boolean;
  /** Whether the SSL / TLS panel offers the consent to send a password without TLS. */
  readonly takesInsecureAuthConsent: boolean;
  readonly body: readonly ConnectionFormSlot[];
  /**
   * The fields the engine declares behind the Advanced accordion, in its order, each while its condition holds, where
   * it states one.
   */
  readonly advanced: readonly AdvancedField[];
}

/**
 * Whether a field the engine declares for itself, drawn by `descriptor`, is drawn behind the Advanced accordion: its
 * form composes a field declared there (`dialog.advanced`) as the accordion's compact box, and no other field as one.
 */
function behindAdvanced({ control }: BodyFieldDescriptor): boolean {
  return control.kind === "text" && control.compact === true;
}

/** The row a field is drawn in, or undefined where it stands alone: no group, or shown only under a condition. */
function groupOf(config: ConnectionFormSpec, field: BodyConnectionField): ConnectionFieldGroupName | undefined {
  return config.fieldShownWhen?.[field] === undefined ? bodyFieldDescriptor(field).group : undefined;
}

/**
 * The dialog's body for one engine, given the form's current values, which decide the fields `fieldShownWhen` draws.
 */
export function connectionFormLayout(config: ConnectionFormSpec, values: DialogFieldValues): ConnectionFormLayout {
  const fields = drawnOrder(config);
  const body: ConnectionFormSlot[] = [];
  const advanced: AdvancedField[] = [];
  const drawnGroups = new Set<ConnectionFieldGroupName>();
  for (const field of fields) {
    const declared = declaredFieldDescriptor(config, field);
    if (declared !== undefined) {
      if (!connectionFieldShown(config, field, values)) continue;
      if (behindAdvanced(declared)) advanced.push({ field, descriptor: declared });
      else body.push({ kind: "field", field, descriptor: declared });
      continue;
    }
    if (!isBodyConnectionField(field)) {
      // Neither declared nor drawn by the renderer: a field of the dialog's own layout, which the form's composer
      // admitted as one of core's fields (`dialogField` in ./connection-form).
      // A field of the address row a condition hides draws no row; the row stands for the first one shown.
      if (
        CONNECTION_FIELD_DESCRIPTORS[field as ConnectionField].slot === "address" &&
        connectionFieldShown(config, field, values) &&
        !body.some((slot) => slot.kind === "address")
      ) {
        body.push({ kind: "address" });
      }
      continue;
    }
    if (!connectionFieldShown(config, field, values)) continue;
    const group = groupOf(config, field);
    if (group === undefined) {
      body.push({ kind: "field", field, descriptor: bodyFieldDescriptor(field) });
      continue;
    }
    if (drawnGroups.has(group)) continue;
    drawnGroups.add(group);
    const members = fields.filter((member): member is BodyConnectionField => {
      return isBodyConnectionField(member) && groupOf(config, member) === group;
    });
    body.push({ kind: "group", group, fields: members });
  }
  for (const group of Object.keys(CONNECTION_FIELD_GROUPS) as ConnectionFieldGroupName[]) {
    if (CONNECTION_FIELD_GROUPS[group].alwaysDrawn) placeAlwaysDrawn(body, group);
  }
  return {
    takesPort: config.connectionFields.includes("port") && connectionFieldShown(config, "port", values),
    takesInsecureAuthConsent: config.connectionFields.includes("allowInsecureAuth"),
    body,
    advanced,
  };
}

/** The engine's fields in the order the dialog draws them: its `dialogOrder`, then any field that leaves out. */
function drawnOrder(config: ConnectionFormSpec): readonly DialogField[] {
  const order = config.dialogOrder;
  if (order === undefined) return config.connectionFields;
  const named = order.filter((field) => config.connectionFields.includes(field));
  return [...named, ...config.connectionFields.filter((field) => !named.includes(field))];
}

/** Moves an always-drawn group to its place: first where there is no address row, else its own place or after it. */
function placeAlwaysDrawn(body: ConnectionFormSlot[], group: ConnectionFieldGroupName): void {
  const at = body.findIndex((slot) => slot.kind === "group" && slot.group === group);
  const slot: ConnectionFormSlot =
    at === -1 ? { kind: "group", group, fields: [] } : (body.splice(at, 1)[0] as ConnectionFormSlot);
  const address = body.findIndex((entry) => entry.kind === "address");
  if (address === -1) body.unshift(slot);
  else body.splice(at === -1 ? address + 1 : at, 0, slot);
}
