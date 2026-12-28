/*
 * Whether a connection names its database, on an engine that reaches its whole server where it names none
 * (`connection.serverLevel` of the engine's manifest): the one rule the server (./catalog-scope), governance admission
 * (src/lib/governance/admission.ts), the open of a provider package (src/lib/provider-host/open-context.ts) and the
 * browser (src/components/agent/agent-target.ts) read. It reads no connection string: whether one names a database is
 * its caller's to say. The browser loads this module, so it imports nothing.
 */

/** The fields of a server level that name a database: its own, and the others the engine opens one from. */
interface NamingFields {
  readonly field: string;
  readonly alsoNamedBy?: readonly string[];
}

/** Whether `text` is no database name: empty, or only white space. */
export function isBlankName(text: string): boolean {
  return text.trim() === "";
}

/**
 * Whether the own property `field` of `fields` holds a name: any value but none and a blank text. A value that is no
 * text counts as one, so that whoever checks the field's type refuses it, and it is never read as a name left out.
 */
function holdsName(fields: object, field: string): boolean {
  if (!Object.hasOwn(fields, field)) return false;
  const value = (fields as Readonly<Record<string, unknown>>)[field];
  return typeof value === "string" ? !isBlankName(value) : value !== undefined && value !== null;
}

/** The fields that name a database at `level`, its own first. */
function namingFields(level: NamingFields): readonly string[] {
  return [level.field, ...(level.alsoNamedBy ?? [])];
}

/** Whether `fields`, a connection's or a governed definition's, name a database at `level`, in any field that can. */
export function namesDatabase(level: NamingFields, fields: object): boolean {
  return namingFields(level).some((field) => holdsName(fields, field));
}

/** Whether `field` is one that names a database at `level` and `fields` names none in it. */
export function leavesBlank(level: NamingFields, fields: object, field: string): boolean {
  return namingFields(level).includes(field) && !holdsName(fields, field);
}
