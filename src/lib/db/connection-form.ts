/**
 * The connection dialog's form data for every engine: the label, the default host and port, the fields and their
 * labels, hints, placeholders, rules, options and conditions, the SSL, SSH and host-URI flags, the
 * credential warnings and the import, with the readers of them.
 *
 * Each engine's form is composed from its entry in the page's engine catalog:
 * its declaration's `displayName` and, of its `connection`, the `defaults`, `tls`, `dialog`, `hostUriSchemes`,
 * `fieldRules` and `import` (`connectionFormOf`, read through `engineConnectionForm` in src/lib/db-ui-config.ts), each
 * fact the entry may leave out composed once at its none (`composeFormEntry` in ./connection-compose). A declaration
 * names a function and never carries one, and the composition binds none, since no package function runs in a browser:
 * an import is read on the server.
 *
 * UI-free: nothing here imports `react`, `lucide-react` or a module under src/components/, so a bundle with no React
 * can load it. The VS Code extension's child reads nothing here: its `engines/list` and the label of its
 * `connection/parse` read each served engine record's client facts instead. tests/unit/lib/db/connection-form.test.ts
 * holds the run-time import graph.
 */
import type {
  DeclaredFieldDialog,
  DeclaredFieldName,
  DialogFieldName,
  EngineDeclaration,
  ServerLevel,
} from "@libredb/provider-sdk/manifest";
import type { HostUriScheme } from "@/lib/connection-host-uri";
import type { ConnectionImportDeclaration } from "@/lib/connection-import";
import {
  type BodyFieldDescriptor,
  CONNECTION_FIELD_DESCRIPTORS,
  type ConnectionFieldInput,
  savedValueBy,
  type ConnectionField,
} from "@/lib/db/connection-fields";
import { type ComposedFieldRule, type ComposedFormEntry, composeFormEntry } from "@/lib/db/connection-compose";
import type { CredentialWarning } from "@/lib/db/credential-warnings";
import { compileHostReading, type HostReading } from "@/lib/db/connection-field-rules";
import type { ClientDeclaredField, ClientFactsEntry } from "@/lib/db/engine-catalog/projection";
import type { SSLMode } from "@/lib/types";

/**
 * A field a form entry names: a field of Studio's closed vocabulary (`ConnectionField`), or a name an engine declares
 * for itself (`connection.declaredFields`), which the SDK's validator holds to a name no core field, seed-only field,
 * stored connection member or name of `Object.prototype` takes, so a record keyed by either never meets one key with
 * two meanings. A declared name is read only through the form that declares it (`dialogFieldDescriptor`).
 */
export type DialogField = ConnectionField | DeclaredFieldName;

/** The storage class Studio grants a field an engine declares for itself (`connectionFieldClasses` of its grants). */
export type DeclaredFieldClass = "secret" | "public" | "identity";

/** What the connection dialog reads for one engine. */
export interface ConnectionFormSpec {
  label: string;
  defaultPort: string;
  /**
   * What the Host box holds when this engine is chosen after another one, where the previous engine's host means
   * nothing here: an account name is not a host name, so a carried `localhost` would sign in to an account of
   * that name. Absent, the box keeps what it held, as it always has.
   */
  defaultHost?: string;
  showConnectionStringToggle: boolean;
  /**
   * The fields the dialog draws and `buildConnection` saves: the engine's catalog entry's, the fields it declares for
   * itself (`declaredFields`) among them.
   */
  connectionFields: readonly DialogField[];
  /**
   * How the dialog draws each field the engine declares for itself, by name in declaration order: the descriptor
   * composed from its declared dialog (`composeServedForm`), labelled by its `fieldLabels` entry, which its declaration
   * must state, never drawn in a group, drawn behind the Advanced accordion as the compact box where its declaration
   * states `dialog.advanced` and in the open otherwise, and its text box masked exactly where the class Studio grants it
   * (`fieldClasses`) is secret, whatever typing it declares. Absent for an engine that declares none. Read through
   * `dialogFieldDescriptor`.
   */
  declaredFields?: Readonly<Record<DeclaredFieldName, BodyFieldDescriptor>>;
  /**
   * The storage class Studio grants each field the engine declares for itself, by name: what the field rules read to
   * tell a declared secret, blank also when it is not text or holds only whitespace, from a readable field. Absent for
   * an engine that declares none.
   */
  fieldClasses?: Readonly<Record<DeclaredFieldName, DeclaredFieldClass>>;
  /**
   * The fields the engine declares for itself with no dialog, in declaration order (its catalog entry's
   * `operatorOnlyFields`): no box draws one and only the operator's seed file sets one, so an edit carries each the
   * edited connection holds as it was (`buildConnection` in src/hooks/use-connection-form.ts). Absent for an engine
   * that declares none.
   */
  operatorOnlyFields?: readonly string[];
  /**
   * The order the connection dialog draws this engine's fields in, where it differs from `connectionFields`, which
   * stays the order the VS Code extension prompts in. Each of the engine's fields once; a field left out is drawn
   * after the ones named. Read by src/lib/db/connection-field-layout.ts.
   */
  dialogOrder?: readonly DialogField[];
  /**
   * The connection dialog's label for a field, where this engine names the field differently from
   * the dialog's own word (#1085). Read through `connectionFieldLabel`, so an engine relabels a
   * field by declaring it here rather than by another per-type branch in `ConnectionModal.tsx`.
   */
  fieldLabels?: Partial<Record<DialogField, string>>;
  /**
   * A sentence the connection dialog draws under a field, where this engine needs one said before
   * the user reaches an error (#1085). Read through `connectionFieldHint`.
   */
  fieldHints?: Partial<Record<DialogField, string>>;
  /**
   * The connection dialog's placeholder for a field, where this engine's example differs from the dialog's own.
   * Read through `connectionFieldPlaceholder`; the `host`, `user`, `password`, `database`, `schema`, `privateKey` and
   * `connectionString` boxes and every box of a field the engine declares for itself read it. A declared `schema` example also stands in for the dialog's
   * own sentence under that box, so the engine's hint is the only one drawn there.
   */
  fieldPlaceholders?: Partial<Record<DialogField, string>>;
  /**
   * The checks the connection dialog runs on a field before Test Connection, Save and List send anything, each refusal a
   * sentence that names the field and never repeats its value. Read through `connectionFieldRefusal` in
   * ./connection-field-rules, the one module that evaluates them, in the dialog and again in the one-shot run
   * each of them posts to (`withOneShotSession` in src/lib/api/one-shot-session.ts), before a tunnel opens or a
   * provider is built. The provider runs the same checks again at connect, because a seed opened in the editor or an
   * API call never passes either; so each rule takes every value the provider takes.
   */
  fieldRules?: Partial<Record<DialogField, ConnectionFieldRule>>;
  /**
   * The choices of a field the connection dialog draws as a select rather than a text box, each a
   * stored value and its label, offered after an empty "None" choice that stores nothing (#1088).
   * The dialog draws the select where the engine takes the field, the same condition
   * `buildConnection` writes it on, so an entry that declares options names the field in
   * `connectionFields` too. Each list is the engine's declared `connection.dialog.options`, and a
   * seed entry is refused a value outside it, for every select of a provider package's engine
   * (`refuseUndeclaredChoices` in src/lib/seed/types.ts).
   */
  fieldOptions?: Partial<Record<DialogField, readonly { readonly value: string; readonly label: string }[]>>;
  /**
   * A field the connection dialog draws only while another field holds one value, such as a private key drawn only
   * while Sign-in is Key pair. Read through `connectionFieldShown` in ./connection-field-rules: the dialog
   * draws such a field only while the condition holds, `buildConnection` writes it only then, and
   * `connectionFieldRefusal` checks its rules only then, so a hidden field is neither saved nor required. A
   * controlling field the connection leaves absent reads as its `fieldDefaults` value. Absent means every field the
   * engine takes is drawn.
   */
  fieldShownWhen?: Partial<Record<DialogField, { readonly field: DialogField; readonly equals: string }>>;
  /**
   * The value the provider reads for a field a connection leaves absent (undefined or null), declared for a field a
   * `fieldShownWhen` condition reads, so the dialog and core decide which fields such a connection shows, and so
   * requires, as the provider does: an absent Sign-in may read as the key pair, the provider's own default. Where the
   * field has `fieldOptions`, the value is one of them; tests/unit/lib/db-ui-config.test.ts holds both. Absent, an
   * absent controlling field meets no condition.
   */
  fieldDefaults?: Partial<Record<DialogField, string>>;
  /**
   * The field whose value is a container at the top of the engine's object tree, such as its database, which the dialog
   * may offer to fill from the server's own list: the entry's `connection.dialog.containerField`. Absent for an engine
   * that declares none.
   */
  containerField?: DialogField;
  /**
   * `true` where the server's list is read without what `containerField` holds: the field is the engine's server
   * level's (`serverLevelAtCatalogChoice` of its grants), whose names are read on the server's own session (`listedOn`
   * in src/lib/api/connection-containers.ts). Absent otherwise.
   */
  containerFieldLeftOut?: true;
  /**
   * Where the server looks a login up: in the container `field` names, else in the one `containerField` names, else in
   * `unnamed`. A name chosen from the server's list would move the login while `field` is empty, so the dialog writes
   * into it where that list's login was looked up. The entry's `connection.dialog.loginContainer`, absent for an engine
   * that declares none.
   */
  loginContainer?: { readonly field: DialogField; readonly unnamed: string };
  /**
   * `false` where the engine's declaration lists no TLS mode (`connection.tls.modes` empty), since its endpoint fixes
   * its own TLS, so an SSL mode would be read by nothing. Absent means the dialog offers the panel. Read through
   * `sslPanelOffered` (or `offersSslPanel` by type), never directly.
   */
  showSslPanel?: false;
  /**
   * The TLS modes the engine's provider takes, in the order its declaration lists them (`connection.tls.modes`): the
   * modes the SSL panel offers, and none where the engine offers no panel.
   */
  tlsModes: readonly SSLMode[];
  /**
   * The schemes the connection dialog's Host box takes as a whole address, split into Host and Port on paste
   * and at save (src/lib/connection-host-uri.ts), absent meaning the box takes a host alone, as it always has.
   * Read through `hostUriSchemes`, never directly. The connection-string box is a different reader and keeps
   * `http://` and `https://` for an engine reached over HTTP.
   */
  hostAcceptsUri?: readonly HostUriScheme[];
  /**
   * That the Host box holds a name of the engine's own, such as an account identifier or its URL, which names the one
   * host Studio connects to: the entry's `connection.hostReading`, each pattern compiled once (`compileHostReading` in
   * ./connection-field-rules). The dialog refuses a text it does not read before anything is sent, draws the host it reads under
   * the box and compares that host, not the text, when a paste names a host. Absent means the box takes a bare host.
   */
  hostReading?: HostReading;
  /**
   * The credentials this engine warns about, present only where it declares at least one: the catalog entry's
   * `connection.credentialWarnings` (`connectionFormOf`), which the seed loader's refusal reads from the engine's record.
   */
  credentialWarnings?: readonly CredentialWarning[];
  /**
   * An import the connection dialog offers for this engine: the action's label, with the pasted text read into
   * entries, one of which fills the form, on the server by the importer the engine's provider package exports
   * (src/lib/connection-import.ts, `runs: "server"`). Absent means the dialog offers no import. The dialog reads it from the entry, never from a type
   * branch, and offers it only for a new connection.
   */
  connectionImport?: ConnectionImportDeclaration;
}

/**
 * The members of a form entry the field rule module reads (`connectionFieldRefusal` in ./connection-field-rules): the
 * fields in the order they are checked, their rules, the conditions and absent values that decide whether a field is
 * shown, and the granted class of each field the engine declares for itself. A served engine's form is one; an
 * admitted provider package's engine's record holds only this, composed by `packageFieldRules`.
 */
export type FieldRuleSpec = Pick<
  ConnectionFormSpec,
  "connectionFields" | "fieldRules" | "fieldShownWhen" | "fieldDefaults" | "fieldClasses"
>;

/** A check the connection dialog runs on one field before Test Connection, Save and List (`fieldRules`). */
export interface ConnectionFieldRule {
  /**
   * The refusal of a blank field; absent, a blank field passes. A field is blank when it holds no value, being absent
   * or null, or an empty one; a field the storage classification (`CONNECTION_FIELDS` in
   * src/lib/storage/secret-fields.ts) calls `secret`, or a declared field whose granted class (`fieldClasses`) is
   * `secret`, is blank, as its provider reads it, also when the value is not text or holds only whitespace. Such a required secret, while `connectionFieldShown` shows it, is also refused by
   * core, with this sentence, before the provider is built (`requiredSecretOf` in ./connection-field-rules, which the
   * open check reads over the engine's record), so the sentence names the field as the dialog labels it.
   */
  readonly required?: string;
  /** A field that is not blank must match `pattern` whole, or `sentence` is the refusal. */
  readonly format?: { readonly pattern: RegExp; readonly sentence: string };
  /** A field that is not blank and passes `format` must hold `min` to `max` characters, or `sentence` is the refusal. */
  readonly charRange?: { readonly min: number; readonly max: number; readonly sentence: string };
}

/**
 * `field` as a field of Studio's connection dialog: one of its own, or one of `declared`, the names the engine declares
 * for itself.
 *
 * @throws {Error} Naming the engine and the field, for a field the dialog does not draw, such as the read roots or a
 * field the engine declares with no dialog, which the SDK's validator already refuses among an admitted declaration's
 * fields, dialog entries and field rules.
 */
function dialogField(id: string, field: string, declared: ReadonlySet<string>): DialogField {
  if (!Object.hasOwn(CONNECTION_FIELD_DESCRIPTORS, field) && !declared.has(field)) {
    throw new Error(
      `${id} declares a connection form entry for ${field}, which Studio's connection dialog does not draw.`,
    );
  }
  return field;
}

/** The entries of `list` as a frozen record keyed by each entry's field in list order, or undefined where it is empty. */
function perField<Entry extends { readonly field: DialogFieldName }, Value>(
  id: string,
  list: readonly Entry[],
  read: (entry: Entry) => Value,
  declared: ReadonlySet<string>,
): Readonly<Partial<Record<DialogField, Value>>> | undefined {
  if (list.length === 0) return undefined;
  return Object.freeze(Object.fromEntries(list.map((entry) => [dialogField(id, entry.field, declared), read(entry)])));
}

/** One granted class of a field an engine declares for itself, as the engine's grants list it. */
interface GrantedFieldClass {
  readonly field: string;
  readonly class: DeclaredFieldClass;
}

/** A field an engine declares for itself that the connection dialog draws, with the class Studio grants it. */
interface DrawnDeclaredField {
  readonly field: ClientDeclaredField;
  readonly class: DeclaredFieldClass;
}

/**
 * The fields of `classes`, an engine's granted list, which lists every field it declares for itself in declaration
 * order, that `declared`, the declared fields the dialog draws, gives a dialog, each with its granted class, in
 * declaration order. A field declared with no dialog is no entry: the catalog leaves it out of `declared` and lists it
 * among the operator-only fields. So the class of a drawn field is carried with it, never looked up by its name. A drawn
 * field the list grants no class, which Studio's grant never leaves out (it grants `secret` to every field no register
 * row loosens), is no entry either, so every form entry naming it is refused by name (`dialogField`), its declared
 * label among them, which every drawn field has.
 */
function drawnDeclaredFields(
  declared: readonly ClientDeclaredField[],
  classes: readonly GrantedFieldClass[],
): readonly DrawnDeclaredField[] {
  const dialogs = new Map(declared.map((field) => [field.name, field]));
  return classes.flatMap(({ field, class: granted }) => {
    const drawn = dialogs.get(field);
    return drawn === undefined ? [] : [{ field: drawn, class: granted }];
  });
}

/** The class each entry of `classes` grants its field, as a frozen record keyed in the list's order. */
function classRecord(classes: readonly GrantedFieldClass[]): Readonly<Record<DeclaredFieldName, DeclaredFieldClass>> {
  return Object.freeze(Object.fromEntries(classes.map((entry) => [entry.field, entry.class])));
}

/**
 * The control a declared dialog names, as the renderer draws it: a text box masked where `masked`, else as declared, and
 * the compact box of the Advanced accordion where `advanced`, which the SDK's validator admits only on a text box.
 */
function declaredControl(
  control: DeclaredFieldDialog["control"],
  masked: boolean,
  advanced: boolean,
): ConnectionFieldInput {
  switch (control.kind) {
    case "select":
      return Object.freeze({ kind: "select", offerNone: control.offerNone });
    case "textarea":
      return Object.freeze({ kind: "textarea", rows: control.rows });
    case "text":
      return Object.freeze({
        kind: "text",
        typing: masked ? "secret" : control.typing,
        ...(control.monospace ? { monospace: true as const } : {}),
        ...(control.numeric ? { numeric: true as const } : {}),
        ...(advanced ? { compact: true as const } : {}),
      });
  }
}

/**
 * The descriptor of `field`, a field engine `id` declares for itself, as the renderer draws it: a body field saved by
 * its declared rule, labelled `label`, with the declared icon where it names one, an empty example of the dialog's own
 * (so the engine's declared placeholder is read), and its declared control, a text box masked where `granted` is
 * `secret` and drawn as the Advanced accordion's compact box where its dialog states `advanced`. Frozen.
 *
 * @throws {Error} Naming the engine and the field, where `label` is undefined: the SDK's validator requires a label for
 * every declared field, since the dialog has no word of its own for one.
 */
function declaredDescriptor(
  id: string,
  field: ClientDeclaredField,
  label: string | undefined,
  granted: DeclaredFieldClass,
): BodyFieldDescriptor {
  if (label === undefined) throw new Error(`${id} declares the connection field ${field.name} with no label.`);
  const { control, save, icon, advanced } = field.dialog;
  return Object.freeze({
    slot: "body",
    save,
    label,
    placeholder: "",
    ...(icon === null ? {} : { icon }),
    control: declaredControl(control, granted === "secret", advanced),
  });
}

/** One declared field rule, composed (`composeFormEntry`), as the dialog checks it: its pattern compiled once. */
function ruleOf(rule: ComposedFieldRule): ConnectionFieldRule {
  const { required, format, charRange } = rule;
  return Object.freeze({
    ...(required === null ? {} : { required }),
    ...(format === null
      ? {}
      : {
          format: Object.freeze({
            pattern: new RegExp(format.pattern.source, format.pattern.flags),
            sentence: format.sentence,
          }),
        }),
    ...(charRange === null
      ? {}
      : { charRange: Object.freeze({ min: charRange.min, max: charRange.max, sentence: charRange.sentence }) }),
  });
}

/**
 * What a form is composed from besides its composed connection form: its fields, its connection string toggle, the
 * fields it declares for itself with their dialogs, and the class Studio grants each of them.
 */
interface FormMembers {
  readonly entry: ComposedFormEntry;
  readonly fields: readonly DialogField[];
  readonly offersUri: boolean;
  /**
   * The fields the engine declares for itself that the dialog draws, with their classes: the only declared fields its
   * dialog entries and field rules may name.
   */
  readonly drawn: readonly DrawnDeclaredField[];
}

/**
 * Engine `id`'s form, composed from `members`, not yet frozen and with no credential warnings, which the caller adds:
 * the one composer of a served engine's form. A declared import is read on the server by the importer the engine's
 * package exports (src/app/api/connections/import/route.ts).
 */
function composedForm(id: string, { entry, fields, offersUri, drawn }: FormMembers): ConnectionFormSpec {
  const { dialog, defaults } = entry;
  const names = new Set(drawn.map(({ field }) => field.name));
  const fieldLabels = perField(id, dialog.labels, ({ text }) => text, names);
  const fieldHints = perField(id, dialog.hints, ({ text }) => text, names);
  const fieldPlaceholders = perField(id, dialog.placeholders, ({ text }) => text, names);
  const fieldRules = perField(id, entry.fieldRules, ruleOf, names);
  const fieldOptions = perField(id, dialog.options, ({ choices }) => choices, names);
  const fieldShownWhen = perField(
    id,
    dialog.shownWhen,
    ({ when }) => Object.freeze({ field: dialogField(id, when.field, names), equals: when.equals }),
    names,
  );
  const fieldDefaults = perField(id, dialog.absentValues, ({ value }) => value, names);
  const hostReading = compileHostReading(entry.hostReading);
  const fieldClasses =
    drawn.length === 0
      ? undefined
      : classRecord(drawn.map(({ field, class: granted }) => ({ field: field.name, class: granted })));
  const declaredFields =
    drawn.length === 0
      ? undefined
      : Object.freeze(
          Object.fromEntries(
            drawn.map(({ field, class: granted }) => [
              field.name,
              declaredDescriptor(id, field, fieldLabels?.[field.name], granted),
            ]),
          ),
        );
  return {
    label: entry.displayName,
    defaultPort: defaults.port === null ? "" : String(defaults.port),
    ...(defaults.host === null ? {} : { defaultHost: defaults.host }),
    showConnectionStringToggle: offersUri,
    connectionFields: fields,
    ...(declaredFields === undefined ? {} : { declaredFields }),
    ...(fieldClasses === undefined ? {} : { fieldClasses }),
    ...(dialog.order.length === 0
      ? {}
      : { dialogOrder: Object.freeze(dialog.order.map((field) => dialogField(id, field, names))) }),
    ...(fieldLabels === undefined ? {} : { fieldLabels }),
    ...(fieldHints === undefined ? {} : { fieldHints }),
    ...(fieldPlaceholders === undefined ? {} : { fieldPlaceholders }),
    ...(fieldRules === undefined ? {} : { fieldRules }),
    ...(fieldOptions === undefined ? {} : { fieldOptions }),
    ...(fieldShownWhen === undefined ? {} : { fieldShownWhen }),
    ...(fieldDefaults === undefined ? {} : { fieldDefaults }),
    ...(dialog.containerField === null ? {} : { containerField: dialogField(id, dialog.containerField, names) }),
    ...(dialog.loginContainer === null
      ? {}
      : {
          loginContainer: Object.freeze({
            field: dialogField(id, dialog.loginContainer.field, names),
            unnamed: dialog.loginContainer.unnamed,
          }),
        }),
    ...(entry.tls.modes.length === 0 ? { showSslPanel: false as const } : {}),
    tlsModes: entry.tls.modes,
    ...(entry.hostUriSchemes.length === 0 ? {} : { hostAcceptsUri: entry.hostUriSchemes }),
    ...(hostReading === null ? {} : { hostReading }),
    ...(entry.import === null
      ? {}
      : {
          connectionImport: Object.freeze({ label: entry.import.label, runs: "server" as const }),
        }),
  };
}

/**
 * What a served engine's form is composed from: its id, the connection facts of its client facts (`ClientFactsEntry`
 * in ./engine-catalog/projection), the class Studio grants each field it declares for itself and the server level it
 * grants, null where it grants none, as an engine of the page's engine catalog (`ClientEngine` in
 * src/lib/catalog/client-catalog.ts) holds them for every served engine. Stated here rather than imported from the
 * catalog module, whose type graph reaches the server catalog.
 */
interface FormSource {
  readonly id: string;
  readonly client: Pick<ClientFactsEntry, "connection">;
  readonly grants: {
    readonly connectionFieldClasses: readonly GrantedFieldClass[];
    readonly serverLevelAtCatalogChoice: ServerLevel | null;
  };
}

/**
 * `engine`'s connection form, composed from its catalog entry: the fields are its `connection.fields`, each a field Studio's dialog draws or one it declares
 * for itself in `connection.declaredFields`, whose descriptor (`declaredFields`) and granted class (`fieldClasses`,
 * from its grants' `connectionFieldClasses`) the form carries only where it declares any; `containerFieldLeftOut` its
 * grants' `serverLevelAtCatalogChoice`, only where that level's field is the container field; the connection string toggle
 * its `connection.dialogOffersUri`; the label, defaults, TLS modes, dialog entries, Host URI schemes and field rules
 * its `connection.form`; the credential warnings its `connection.credentialWarnings`, and the fields it declares with
 * no dialog its `connection.operatorOnlyFields`, each only where it declares any. No function the entry names is bound
 * (`composedForm`). Frozen.
 *
 * @throws {Error} Naming the engine and the field, for a field or a dialog entry of a field Studio's dialog does not
 * draw, a drawn declared field its grants give no class among them (`drawnDeclaredFields`), and for a declared field
 * with no label.
 */
export function composeServedForm(engine: FormSource): ConnectionFormSpec {
  const { id } = engine;
  const { connection } = engine.client;
  const drawn = drawnDeclaredFields(connection.declaredFields, engine.grants.connectionFieldClasses);
  const declared = new Set(drawn.map(({ field }) => field.name));
  const serverLevel = engine.grants.serverLevelAtCatalogChoice;
  const spec = composedForm(id, {
    entry: composeFormEntry(connection.form),
    fields: Object.freeze(connection.fields.map((field) => dialogField(id, field, declared))),
    offersUri: connection.dialogOffersUri,
    drawn,
  });
  return Object.freeze({
    ...spec,
    ...(serverLevel !== null && serverLevel.field === spec.containerField ? { containerFieldLeftOut: true } : {}),
    ...(connection.credentialWarnings.length === 0 ? {} : { credentialWarnings: connection.credentialWarnings }),
    ...(connection.operatorOnlyFields.length === 0 ? {} : { operatorOnlyFields: connection.operatorOnlyFields }),
  });
}

/** Each served engine's composed form, by the engine object the page's catalog holds. */
const SERVED_FORMS = new WeakMap<FormSource, ConnectionFormSpec>();

/**
 * `engine`'s connection form, composed from its catalog entry (`composeServedForm`): the form the connection dialog
 * draws for every served engine. Composed once per engine object: a catalog is fixed for the life of its value
 * (src/hooks/use-client-catalog.ts), so the dialog's many reads of one engine compose it once.
 *
 * @throws {Error} As `composeServedForm` throws.
 */
export function connectionFormOf(engine: FormSource): ConnectionFormSpec {
  const known = SERVED_FORMS.get(engine);
  if (known !== undefined) return known;
  const form = composeServedForm(engine);
  SERVED_FORMS.set(engine, form);
  return form;
}

/**
 * The field rules of engine `id`, an admitted provider package's engine, composed from `entry`, its composed
 * connection form (`composeFormEntry`), `fields`, its declared connection fields, and `classes`, the class Studio grants each field it
 * declares for itself, for the server's open check and its one-shot runs: each rule's pattern compiled once,
 * `fieldShownWhen` and `fieldDefaults` from its dialog's conditions and absent values, and `fieldClasses` from
 * `classes`, only where it declares a field of its own, so a declared secret is blank as a core secret is. `connectionFields` is the declared fields a rule names, in declared order, which is the order the rules are
 * checked in; a field no rule names is never checked, so it is not listed. The dialog's form reads the same rules
 * (`composedForm`), so the dialog and the server refuse the same connections with the same sentence. Nothing else of
 * the form is composed: the dialog composes the whole form from the engine's catalog entry (`connectionFormOf`).
 *
 * @throws {Error} Naming the engine and the field, for a field rule, condition or absent value of a field the connection
 * dialog does not draw, which the SDK's validator already refuses in an admitted declaration.
 */
export function packageFieldRules(
  id: string,
  entry: ComposedFormEntry,
  fields: EngineDeclaration["connection"]["fields"],
  classes: readonly GrantedFieldClass[],
): FieldRuleSpec {
  const names = new Set(classes.map(({ field }) => field));
  const ruled = new Set<string>(entry.fieldRules.map((rule) => rule.field));
  const fieldRules = perField(id, entry.fieldRules, ruleOf, names);
  const fieldShownWhen = perField(
    id,
    entry.dialog.shownWhen,
    ({ when }) => Object.freeze({ field: dialogField(id, when.field, names), equals: when.equals }),
    names,
  );
  const fieldDefaults = perField(id, entry.dialog.absentValues, ({ value }) => value, names);
  const fieldClasses = classes.length === 0 ? undefined : classRecord(classes);
  return Object.freeze({
    connectionFields: Object.freeze(
      fields.filter((field) => ruled.has(field)).map((field) => dialogField(id, field, names)),
    ),
    ...(fieldRules === undefined ? {} : { fieldRules }),
    ...(fieldShownWhen === undefined ? {} : { fieldShownWhen }),
    ...(fieldDefaults === undefined ? {} : { fieldDefaults }),
    ...(fieldClasses === undefined ? {} : { fieldClasses }),
  });
}

/**
 * The values a new form of `config` holds in the fields its engine declares for itself, keyed by name in declaration
 * order: the empty box for each, except a select whose control offers no None choice, which starts at its absent value
 * (`fieldDefaults`) where the engine declares one, else at its first choice (`fieldOptions`, which the manifest schema
 * holds to at least one). Such a select cannot draw the empty box, so the form holds the choice the select shows, and a
 * save writes the value the dialog draws. Empty for an engine that declares none. Every core field starts as the empty
 * box (`initialFieldValues`): a select is always a field an engine declares for itself.
 */
export function declaredFieldStarts(
  config: Pick<ConnectionFormSpec, "declaredFields" | "fieldOptions" | "fieldDefaults">,
): Readonly<Record<DeclaredFieldName, string>> {
  return Object.fromEntries(
    Object.entries(config.declaredFields ?? {}).map(([field, { control }]) => {
      const choices = config.fieldOptions?.[field];
      const starts = control.kind === "select" && !control.offerNone && choices !== undefined;
      return [field, starts ? (config.fieldDefaults?.[field] ?? choices[0].value) : ""];
    }),
  );
}

/**
 * The values `values` holds in the fields the engine of `config` declares for itself, as a save writes them: each by its
 * declared save rule (`savedValueBy`), a field a save leaves out absent, as `savedFieldValues` reads core's fields. What
 * `buildConnection` writes and the dialog's layout reads, so a declared field shown under a condition is drawn exactly
 * where the save writes it.
 */
export function savedDeclaredValues(
  config: Pick<ConnectionFormSpec, "declaredFields">,
  values: Readonly<Record<DeclaredFieldName, string>>,
): Readonly<Record<DeclaredFieldName, string>> {
  return Object.fromEntries(
    Object.entries(config.declaredFields ?? {}).flatMap(([field, { save }]) => {
      const saved = savedValueBy(save, values[field] ?? "");
      return saved === undefined ? [] : [[field, saved]];
    }),
  );
}

/** Whether `field` is a field the engine of `config` declares for itself. */
export function isDeclaredField(config: Pick<ConnectionFormSpec, "declaredFields">, field: string): boolean {
  return config.declaredFields !== undefined && Object.hasOwn(config.declaredFields, field);
}

/**
 * How the dialog draws `field` where the engine of `config` declares it for itself: the descriptor the form composed
 * for it (`declaredFields`), or undefined for any other field. The one reader of a declared field's descriptor, so a
 * declared name never indexes a core table; a core field's is its descriptor row (`bodyFieldDescriptor`).
 */
export function declaredFieldDescriptor(
  config: Pick<ConnectionFormSpec, "declaredFields">,
  field: string,
): BodyFieldDescriptor | undefined {
  return config.declaredFields !== undefined && Object.hasOwn(config.declaredFields, field)
    ? config.declaredFields[field]
    : undefined;
}

/** Whether the dialog offers the SSL / TLS panel for the form `config`: false only where it says `showSslPanel: false`. */
export function sslPanelOffered(config: Pick<ConnectionFormSpec, "showSslPanel">): boolean {
  return config.showSslPanel !== false;
}

/**
 * The connection dialog's label for one field: the engine's declared `fieldLabels` entry, or the
 * dialog's own word when the engine declares none (#1085).
 *
 * The fallback is the caller's because the dialog's own words are not one table: the `database`
 * field alone reads "Database Name", "Database File Path" or "Database Name (optional override)"
 * by the mode the form is in. `port` shares the
 * host row's label, so the dialog draws one for it only where one is declared: an engine that
 * declares none keeps the row it always had.
 */
export function connectionFieldLabel(config: ConnectionFormSpec, field: DialogField, fallback: string): string {
  return config.fieldLabels?.[field] ?? fallback;
}

/** The connection dialog's placeholder for one field: the engine's declared one, or the dialog's own example. */
export function connectionFieldPlaceholder(config: ConnectionFormSpec, field: DialogField, fallback: string): string {
  return config.fieldPlaceholders?.[field] ?? fallback;
}

/**
 * The sentence the connection dialog draws under one field, or `undefined` where the engine
 * declares none (#1085). There is no fallback: a field with no declared hint draws nothing.
 */
export function connectionFieldHint(config: ConnectionFormSpec, field: DialogField): string | undefined {
  return config.fieldHints?.[field];
}

/**
 * The sentence under the Read-only toggle, which the dialog draws where every write path of the engine is gated
 * (granted write reach `guarded`): there the mode changes what the connection may send, and it can be turned off.
 */
export const READ_ONLY_TOGGLE_HINT =
  "Writes, value edits and maintenance are refused on this connection. You can turn this off here, so on your own connection it is a safety rail, not a permission.";

/**
 * The sentence under the fixed Read-only label, one for every engine Studio has no write path on (granted write
 * reach `none`): there is no box, because no setting is what keeps such a connection read-only.
 */
export const READ_ONLY_FIXED_HINT = "Studio has no write path on this engine, so every connection to it is read-only.";
