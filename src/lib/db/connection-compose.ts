/**
 * The one composer of an engine's connection: each fact of its `connection` a declaration may leave out, composed once
 * at its none for each form the connection travels in, so a reader takes the composed form and never reads an authored
 * member a declaration may leave out:
 *
 * - `composeConnection`: the admitted declaration's connection, for the server's projections (the connection tables and
 *   the claim requests of ./engine-catalog/projection, and the server catalog's composition in
 *   ./server-catalog-compose, whose declared field roles take the composed fields).
 * - `composeFormEntry`: the projected connection form (`ConnectionFormEntry`), for the dialog's form, the server's
 *   field rules, the import route, the seed's check of declared choices and the VS Code extension's engine catalog.
 * - `composeStringEntry`: the connection string offer's scheme and paste, from the projected entry or the admitted
 *   declaration alike, for the paste rows the browser and the VS Code extension's backend walk (./connection-string),
 *   Studio's reader over a URL form (./connection-string/url-form), the server's paste route, the server catalog's
 *   check of overlapping claims and the login showcase.
 *
 * Each default is read from the SDK's table of absent readings (`absentReading`), never written here. Leaf module: it
 * imports the SDK's generated types, its leaf table of absent readings and the projection's entry type, a type only, so
 * the browser and the VS Code extension's backend may take it.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type {
  AgentCredential,
  ConnectionDialog,
  ConnectionStringUrlForm,
  ConnectionStringUrlScheme,
  DeclaredConnectionField,
  EngineDeclaration,
  SeedOnly,
  ServerLevel,
} from "@libredb/provider-sdk/manifest";
import type { ConnectionFormEntry } from "@/lib/db/engine-catalog/projection";

type Connection = EngineDeclaration["connection"];
type ConnectionStringOffer = Connection["connectionString"];
type DeclaredPaste = NonNullable<ConnectionStringOffer["paste"]>;

/** The members of an admitted declaration's connection `composeConnection` reads, each as the declaration states it. */
export interface ConnectionSource {
  readonly declaredFields?: Connection["declaredFields"];
  readonly seedOnly?: Connection["seedOnly"];
  readonly connectionString: Pick<ConnectionStringOffer, "dialogOffersUri">;
  readonly agentCredential?: Connection["agentCredential"];
  readonly readsTrustMaterial?: Connection["readsTrustMaterial"];
  readonly serverLevel?: Connection["serverLevel"];
}

/** A field an engine declares for itself, with whether a reference written in it is resolved composed: false where unstated. */
export interface ComposedDeclaredField extends Omit<DeclaredConnectionField, "resolvable"> {
  readonly resolvable: boolean;
}

/**
 * An admitted declaration's connection as the server's readers take it, each member required: the fields the engine
 * declares for itself, none where it declares none; its seed-only row, its agent credential and its server level, null
 * where it states none; whether its dialog offers a connection string box, false where it offers none; and whether its
 * provider is handed the operator's trust material, false where it is handed none.
 */
export interface ComposedConnection {
  readonly declaredFields: readonly ComposedDeclaredField[];
  readonly seedOnly: SeedOnly | null;
  readonly connectionString: { readonly dialogOffersUri: boolean };
  readonly agentCredential: AgentCredential | null;
  readonly readsTrustMaterial: boolean;
  readonly serverLevel: ServerLevel | null;
}

/** `connection`, an admitted declaration's, composed (`ComposedConnection`). Frozen at its top two levels and each field. */
export function composeConnection(connection: ConnectionSource): ComposedConnection {
  const declaredFields = connection.declaredFields ?? absentReading("engines[].connection.declaredFields");
  return Object.freeze({
    declaredFields: Object.freeze(
      declaredFields.map(({ resolvable, ...field }) =>
        Object.freeze({
          ...field,
          resolvable: resolvable ?? absentReading("engines[].connection.declaredFields[].resolvable"),
        }),
      ),
    ),
    seedOnly: connection.seedOnly ?? absentReading("engines[].connection.seedOnly"),
    connectionString: Object.freeze({
      dialogOffersUri:
        connection.connectionString.dialogOffersUri ??
        absentReading("engines[].connection.connectionString.dialogOffersUri"),
    }),
    agentCredential: connection.agentCredential ?? absentReading("engines[].connection.agentCredential"),
    readsTrustMaterial: connection.readsTrustMaterial ?? absentReading("engines[].connection.readsTrustMaterial"),
    serverLevel: connection.serverLevel ?? absentReading("engines[].connection.serverLevel"),
  });
}

/**
 * An engine's projected connection form with each fact the declaration may leave out composed at its none: the
 * dialog's labels, hints, placeholders, placements and choices, none where the dialog keeps its own word or the engine
 * takes no field that needs one; the dialog's field conditions (`shownWhen`) and absent values, none where the dialog
 * draws every field; the dialog's order, none where it keeps the engine's own; the Host URI schemes, none where the
 * Host box accepts no URI; and the import, null where the dialog offers none. A dialog the declaration leaves out
 * whole is composed as one that states none of its members.
 */
export interface ComposedFormEntry extends Omit<ConnectionFormEntry, "dialog" | "hostUriSchemes" | "import"> {
  readonly dialog: Required<ConnectionDialog>;
  readonly hostUriSchemes: NonNullable<ConnectionFormEntry["hostUriSchemes"]>;
  readonly import: NonNullable<ConnectionFormEntry["import"]> | null;
}

/** `entry` with each fact it may leave out composed at its none (`ComposedFormEntry`). Frozen. */
export function composeFormEntry(entry: ConnectionFormEntry): ComposedFormEntry {
  const { dialog } = entry;
  return Object.freeze({
    ...entry,
    dialog: Object.freeze({
      order: dialog?.order ?? absentReading("engines[].connection.dialog.order"),
      labels: dialog?.labels ?? absentReading("engines[].connection.dialog.labels"),
      hints: dialog?.hints ?? absentReading("engines[].connection.dialog.hints"),
      placeholders: dialog?.placeholders ?? absentReading("engines[].connection.dialog.placeholders"),
      placement: dialog?.placement ?? absentReading("engines[].connection.dialog.placement"),
      options: dialog?.options ?? absentReading("engines[].connection.dialog.options"),
      shownWhen: dialog?.shownWhen ?? absentReading("engines[].connection.dialog.shownWhen"),
      absentValues: dialog?.absentValues ?? absentReading("engines[].connection.dialog.absentValues"),
    }),
    hostUriSchemes: entry.hostUriSchemes ?? absentReading("engines[].connection.hostUriSchemes"),
    import: entry.import ?? absentReading("engines[].connection.import"),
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
export interface ComposedUrlForm
  extends Omit<ConnectionStringUrlForm, "schemes" | "user" | "database" | "queryParameter"> {
  readonly schemes: readonly ComposedUrlScheme[];
  readonly user: boolean;
  readonly database: boolean;
  readonly queryParameter: string | null;
}

/**
 * A declared paste with its reader, null where the paste states a URL form, its catch-all flag, false where the paste
 * claims no generic transport scheme, and its URL form composed (`ComposedUrlForm`).
 */
export interface ComposedPaste extends Omit<DeclaredPaste, "reader" | "catchAll" | "urlForm"> {
  readonly reader: NonNullable<DeclaredPaste["reader"]> | null;
  readonly catchAll: boolean;
  readonly urlForm?: ComposedUrlForm;
}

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
  const { reader, catchAll, urlForm, ...stated } = paste;
  return Object.freeze({
    ...stated,
    reader: reader ?? absentReading("engines[].connection.connectionString.paste.reader"),
    catchAll: catchAll ?? absentReading("engines[].connection.connectionString.paste.catchAll"),
    ...(urlForm === undefined ? {} : { urlForm: composeUrlForm(urlForm) }),
  });
}

/** An engine's connection string scheme and paste as their readers take them, each required and nullable. */
export interface ComposedStringEntry {
  readonly scheme: string | null;
  readonly paste: ComposedPaste | null;
}

/**
 * `entry`, the scheme and paste of an engine's connection string offer as its projected entry or its admitted
 * declaration states them, composed (`ComposedStringEntry`): the scheme null where the engine shows none, and the paste
 * null where the engine reads none. Frozen.
 */
export function composeStringEntry(entry: Pick<ConnectionStringOffer, "scheme" | "paste">): ComposedStringEntry {
  return Object.freeze({
    scheme: entry.scheme ?? absentReading("engines[].connection.connectionString.scheme"),
    paste:
      entry.paste === undefined
        ? absentReading("engines[].connection.connectionString.paste")
        : composePaste(entry.paste),
  });
}
