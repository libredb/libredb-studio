/**
 * The one composer of an engine's connection: each fact of its `connection` a declaration may leave out, composed once
 * at its none for each form the connection travels in, so a reader takes the composed form and never reads an authored
 * member a declaration may leave out:
 *
 * - `composeConnection`: the admitted declaration's connection, for the server's projections (the catalog, the
 *   connection tables and the claim requests of ./engine-catalog/projection, and the server catalog's composition in
 *   ./server-catalog-compose, whose declared field roles take the composed fields).
 * - `composeFormEntry`: the projected connection form (`ConnectionFormEntry`), for the dialog's form, the server's
 *   field rules, the import route, the seed's check of declared choices and the VS Code extension's engine catalog.
 * - `composeStringEntry`: the connection string offer's scheme, paste and seed check, from the projected entry or the
 *   admitted declaration alike, for the paste rows the browser and the VS Code extension's backend walk
 *   (./connection-string), Studio's reader over a URL form (./connection-string/url-form), the server's paste route,
 *   the server catalog's check of overlapping claims, the login showcase and the seed load's check.
 *
 * Each default is read from the SDK's table of absent readings (`absentReading`), never written here. Leaf module: it
 * imports the SDK's generated types, its leaf table of absent readings and the projection's entry type, a type only, so
 * the browser and the VS Code extension's backend may take it.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type {
  AgentCredential,
  ConnectionDialog,
  ConnectionStringReaderPaste,
  ConnectionStringUrlForm,
  ConnectionStringUrlFormPaste,
  ConnectionStringUrlScheme,
  CredentialWarning,
  DeclaredConnectionField,
  DeclaredFieldDialog,
  EngineDeclaration,
  FieldCharRange,
  FieldFormat,
  FieldRule,
  RefusedField,
  SeedOnly,
  ServerLevel,
} from "@libredb/provider-sdk/manifest";
import type { ConnectionFormEntry } from "@/lib/db/engine-catalog/projection";

type Connection = EngineDeclaration["connection"];
type ConnectionStringOffer = NonNullable<Connection["connectionString"]>;
type DeclaredPaste = NonNullable<ConnectionStringOffer["paste"]>;

/** The members of an admitted declaration's connection `composeConnection` reads, each as the declaration states it. */
export interface ConnectionSource {
  readonly declaredFields?: Connection["declaredFields"];
  readonly seedOnly?: Connection["seedOnly"];
  readonly connectionString?: Pick<ConnectionStringOffer, "accepted" | "dialogOffersUri">;
  readonly agentCredential?: Connection["agentCredential"];
  readonly readsTrustMaterial?: Connection["readsTrustMaterial"];
  readonly serverLevel?: Connection["serverLevel"];
  readonly refused?: Connection["refused"];
  readonly credentialWarnings?: Connection["credentialWarnings"];
  readonly connectBudgetMs?: Connection["connectBudgetMs"];
}

/**
 * A declared field's dialog with its icon composed, null where the dialog draws none, and whether it is drawn behind
 * the Advanced accordion composed, false where it is drawn in the open.
 */
export interface ComposedDeclaredFieldDialog extends Omit<DeclaredFieldDialog, "icon" | "advanced"> {
  readonly icon: NonNullable<DeclaredFieldDialog["icon"]> | null;
  readonly advanced: boolean;
}

/**
 * A field an engine declares for itself, with whether a reference written in it is resolved and whether it is cosmetic
 * composed, each false where unstated, and its dialog's icon composed (`ComposedDeclaredFieldDialog`).
 */
export interface ComposedDeclaredField extends Omit<DeclaredConnectionField, "resolvable" | "cosmetic" | "dialog"> {
  readonly resolvable: boolean;
  readonly cosmetic: boolean;
  readonly dialog: ComposedDeclaredFieldDialog | null;
}

/**
 * An admitted declaration's connection as the server's readers take it, each member required: the fields the engine
 * declares for itself, none where it declares none; its seed-only row, its seed agent credential as the declaration
 * states it, the fields that supersede it, with no form of its own (the claim requests take the form the agent
 * credential form claim names, `projectClaimRequests`), and its server level, null where it states none; whether a
 * connection string names its local file, false where the file is named by its database alone, and whether its dialog
 * offers a connection string box, false where it offers none; whether its provider is handed the operator's
 * trust material, false where it is handed none; the fields it refuses by name and the credentials it warns about,
 * none where it states none; and its connect budget, null where it takes the host's default.
 */
export interface ComposedConnection {
  readonly declaredFields: readonly ComposedDeclaredField[];
  readonly seedOnly: SeedOnly | null;
  readonly connectionString: { readonly accepted: boolean; readonly dialogOffersUri: boolean };
  readonly agentCredential: AgentCredential | null;
  readonly readsTrustMaterial: boolean;
  readonly serverLevel: ServerLevel | null;
  readonly refused: readonly RefusedField[];
  readonly credentialWarnings: readonly CredentialWarning[];
  readonly connectBudgetMs: number | null;
}

/** `connection`, an admitted declaration's, composed (`ComposedConnection`). Frozen at its top two levels and each field. */
export function composeConnection(connection: ConnectionSource): ComposedConnection {
  const declaredFields = connection.declaredFields ?? absentReading("engines[].connection.declaredFields");
  return Object.freeze({
    declaredFields: Object.freeze(
      declaredFields.map(({ resolvable, cosmetic, dialog, ...field }) =>
        Object.freeze({
          ...field,
          resolvable: resolvable ?? absentReading("engines[].connection.declaredFields[].resolvable"),
          cosmetic: cosmetic ?? absentReading("engines[].connection.declaredFields[].cosmetic"),
          dialog:
            dialog === null
              ? null
              : Object.freeze({
                  ...dialog,
                  icon: dialog.icon ?? absentReading("engines[].connection.declaredFields[].dialog.icon"),
                  advanced: dialog.advanced ?? absentReading("engines[].connection.declaredFields[].dialog.advanced"),
                }),
        }),
      ),
    ),
    seedOnly: connection.seedOnly ?? absentReading("engines[].connection.seedOnly"),
    connectionString: Object.freeze({
      accepted:
        connection.connectionString?.accepted ?? absentReading("engines[].connection.connectionString.accepted"),
      dialogOffersUri:
        connection.connectionString?.dialogOffersUri ??
        absentReading("engines[].connection.connectionString.dialogOffersUri"),
    }),
    agentCredential: connection.agentCredential ?? absentReading("engines[].connection.agentCredential"),
    readsTrustMaterial: connection.readsTrustMaterial ?? absentReading("engines[].connection.readsTrustMaterial"),
    serverLevel: connection.serverLevel ?? absentReading("engines[].connection.serverLevel"),
    refused: connection.refused ?? absentReading("engines[].connection.refused"),
    credentialWarnings: connection.credentialWarnings ?? absentReading("engines[].connection.credentialWarnings"),
    connectBudgetMs: connection.connectBudgetMs ?? absentReading("engines[].connection.connectBudgetMs"),
  });
}

/**
 * An engine's projected connection form with each fact the declaration may leave out composed at its none: the
 * dialog's labels, hints, placeholders and choices, none where the dialog keeps its own word or the engine
 * takes no field that needs one; the dialog's field conditions (`shownWhen`) and absent values, none where the dialog
 * draws every field; the dialog's order, none where it keeps the engine's own; the field the dialog offers to fill from
 * the server's own list (`containerField`), null where it offers no list; where the server looks a login up
 * (`loginContainer`), null where the container field decides nothing about a login; the Host URI schemes, none where the
 * Host box accepts no URI; the host reading, null where the host is a bare host name; the import, null where the
 * dialog offers none; the field rules, none where the dialog
 * checks no field, each with its required sentence, its format and its length range, null where a blank field passes
 * or the field has none; and the defaults, the port and the host each null where the dialog fills in none. A dialog or
 * a defaults record the declaration leaves out whole is composed as one that states none of its members.
 */
export interface ComposedFormEntry extends Omit<
  ConnectionFormEntry,
  "defaults" | "dialog" | "hostUriSchemes" | "hostReading" | "import" | "fieldRules"
> {
  readonly defaults: ComposedConnectionDefaults;
  readonly dialog: ComposedConnectionDialog;
  readonly hostUriSchemes: NonNullable<ConnectionFormEntry["hostUriSchemes"]>;
  readonly hostReading: NonNullable<ConnectionFormEntry["hostReading"]> | null;
  readonly import: NonNullable<ConnectionFormEntry["import"]> | null;
  readonly fieldRules: readonly ComposedFieldRule[];
}

/**
 * An engine's dialog composed: each of its lists, empty where it states none, and the field that names one container at
 * the top of the engine's object tree, which the dialog may offer to fill from the server's own list, null where the
 * engine offers none, and where the server looks a login up, null where that field decides nothing about it.
 */
export interface ComposedConnectionDialog extends Required<
  Omit<ConnectionDialog, "containerField" | "loginContainer">
> {
  readonly containerField: NonNullable<ConnectionDialog["containerField"]> | null;
  readonly loginContainer: NonNullable<ConnectionDialog["loginContainer"]> | null;
}

/** What the dialog fills in when the engine is chosen: the port and the host, each null where it fills in none. */
export interface ComposedConnectionDefaults {
  readonly port: number | null;
  readonly host: string | null;
}

/**
 * A field rule with its required sentence, its format and its length range composed: null where a blank field passes
 * or it has none.
 */
export interface ComposedFieldRule extends Omit<FieldRule, "required" | "format" | "charRange"> {
  readonly required: string | null;
  readonly format: FieldFormat | null;
  readonly charRange: FieldCharRange | null;
}

/** `entry` with each fact it may leave out composed at its none (`ComposedFormEntry`). Frozen. */
export function composeFormEntry(entry: ConnectionFormEntry): ComposedFormEntry {
  const { dialog, defaults } = entry;
  return Object.freeze({
    ...entry,
    defaults: Object.freeze({
      port: defaults?.port ?? absentReading("engines[].connection.defaults.port"),
      host: defaults?.host ?? absentReading("engines[].connection.defaults.host"),
    }),
    dialog: Object.freeze({
      order: dialog?.order ?? absentReading("engines[].connection.dialog.order"),
      labels: dialog?.labels ?? absentReading("engines[].connection.dialog.labels"),
      hints: dialog?.hints ?? absentReading("engines[].connection.dialog.hints"),
      placeholders: dialog?.placeholders ?? absentReading("engines[].connection.dialog.placeholders"),
      options: dialog?.options ?? absentReading("engines[].connection.dialog.options"),
      shownWhen: dialog?.shownWhen ?? absentReading("engines[].connection.dialog.shownWhen"),
      absentValues: dialog?.absentValues ?? absentReading("engines[].connection.dialog.absentValues"),
      containerField: dialog?.containerField ?? absentReading("engines[].connection.dialog.containerField"),
      loginContainer: dialog?.loginContainer ?? absentReading("engines[].connection.dialog.loginContainer"),
    }),
    hostUriSchemes: entry.hostUriSchemes ?? absentReading("engines[].connection.hostUriSchemes"),
    // An object member, as the host endpoint is: its absence is its one spelling of none, which no table row restates.
    hostReading: entry.hostReading ?? null,
    import: entry.import ?? absentReading("engines[].connection.import"),
    fieldRules: Object.freeze(
      (entry.fieldRules ?? absentReading("engines[].connection.fieldRules")).map(
        ({ required, format, charRange, ...rule }) =>
          Object.freeze({
            ...rule,
            required: required ?? absentReading("engines[].connection.fieldRules[].required"),
            format: format ?? absentReading("engines[].connection.fieldRules[].format"),
            charRange: charRange ?? absentReading("engines[].connection.fieldRules[].charRange"),
          }),
      ),
    ),
  });
}

/** A URL form's scheme with its TLS mode composed: null where a paste of it leaves the form's mode as it is. */
export interface ComposedUrlScheme extends Omit<ConnectionStringUrlScheme, "tls"> {
  readonly tls: NonNullable<ConnectionStringUrlScheme["tls"]> | null;
}

/**
 * A declared URL form with whether it fills the user and the database, false where it does not, each scheme's TLS mode
 * and its query parameter, null where only the URL's password carries the password, composed.
 */
export interface ComposedUrlForm extends Omit<
  ConnectionStringUrlForm,
  "schemes" | "user" | "database" | "queryParameter"
> {
  readonly schemes: readonly ComposedUrlScheme[];
  readonly user: boolean;
  readonly database: boolean;
  readonly queryParameter: string | null;
}

/** A declared paste a named reader reads, with its catch-all flag composed, false where it claims no generic transport scheme. */
export interface ComposedReaderPaste extends Omit<ConnectionStringReaderPaste, "catchAll"> {
  readonly catchAll: boolean;
}

/**
 * A declared paste Studio's own URL reader reads by its URL form, with its catch-all flag, false where it claims no
 * generic transport scheme, and its URL form composed (`ComposedUrlForm`).
 */
export interface ComposedUrlFormPaste extends Omit<ConnectionStringUrlFormPaste, "catchAll" | "urlForm"> {
  readonly catchAll: boolean;
  readonly urlForm: ComposedUrlForm;
}

/** A declared paste composed by its branch: a named reader's, or a URL form's (`"urlForm" in paste`). */
export type ComposedPaste = ComposedReaderPaste | ComposedUrlFormPaste;

/** `form`, a URL form a paste states, with each fact it may leave out composed at its none. Frozen. */
function composeUrlForm(form: ConnectionStringUrlForm): ComposedUrlForm {
  const URL_FORM = "engines[].connection.connectionString.paste.urlForm";
  return Object.freeze({
    ...form,
    schemes: Object.freeze(
      form.schemes.map((scheme) =>
        Object.freeze({ ...scheme, tls: scheme.tls ?? absentReading(`${URL_FORM}.schemes[].tls`) }),
      ),
    ),
    user: form.user ?? absentReading(`${URL_FORM}.user`),
    database: form.database ?? absentReading(`${URL_FORM}.database`),
    queryParameter: form.queryParameter ?? absentReading(`${URL_FORM}.queryParameter`),
  });
}

/** `paste`, a paste an engine declares, with each fact it may leave out composed at its none. Frozen. */
function composePaste(paste: DeclaredPaste): ComposedPaste {
  const catchAll = paste.catchAll ?? absentReading("engines[].connection.connectionString.paste.catchAll");
  if ("urlForm" in paste) return Object.freeze({ ...paste, catchAll, urlForm: composeUrlForm(paste.urlForm) });
  return Object.freeze({ ...paste, catchAll });
}

/**
 * An engine's connection string scheme, paste and seed check as their readers take them, each required and nullable.
 */
export interface ComposedStringEntry {
  readonly scheme: string | null;
  readonly paste: ComposedPaste | null;
  readonly seedCheck: string | null;
}

/**
 * `entry`, the scheme, paste and seed check of an engine's connection string offer as its projected entry or its
 * admitted declaration states them, undefined where a declaration leaves its offer out, composed
 * (`ComposedStringEntry`): the scheme null where the engine shows none, the paste null where the engine reads none, and
 * the seed check null where the engine is not checked at load. Frozen.
 */
export function composeStringEntry(
  entry: Pick<ConnectionStringOffer, "scheme" | "paste" | "seedCheck"> | undefined,
): ComposedStringEntry {
  return Object.freeze({
    scheme: entry?.scheme ?? absentReading("engines[].connection.connectionString.scheme"),
    paste:
      entry?.paste === undefined
        ? absentReading("engines[].connection.connectionString.paste")
        : composePaste(entry.paste),
    seedCheck: entry?.seedCheck ?? absentReading("engines[].connection.connectionString.seedCheck"),
  });
}
