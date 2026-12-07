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
import type { ConnectionStringUrlForm, EngineDeclaration } from "@libredb/provider-sdk/manifest";
import type { ConnectionFormEntry } from "@/lib/db/engine-catalog/projection";

type Connection = EngineDeclaration["connection"];
type ConnectionStringOffer = Connection["connectionString"];
type DeclaredPaste = NonNullable<ConnectionStringOffer["paste"]>;

/** The members of an admitted declaration's connection `composeConnection` reads. */
export interface ConnectionSource {
  readonly declaredFields: Connection["declaredFields"];
  readonly seedOnly: Connection["seedOnly"];
  readonly connectionString: Pick<ConnectionStringOffer, "dialogOffersUri">;
  readonly agentCredential: Connection["agentCredential"];
}

/** An admitted declaration's connection as the server's readers take it, each member required. */
export interface ComposedConnection {
  readonly declaredFields: Connection["declaredFields"];
  readonly seedOnly: Connection["seedOnly"];
  readonly connectionString: { readonly dialogOffersUri: boolean };
  readonly agentCredential: Connection["agentCredential"];
}

/** `connection`, an admitted declaration's, composed (`ComposedConnection`). Frozen at its top two levels. */
export function composeConnection(connection: ConnectionSource): ComposedConnection {
  return Object.freeze({
    declaredFields: connection.declaredFields,
    seedOnly: connection.seedOnly,
    connectionString: Object.freeze({ dialogOffersUri: connection.connectionString.dialogOffersUri }),
    agentCredential: connection.agentCredential,
  });
}

/**
 * An engine's projected connection form with each fact the declaration may leave out composed at its none: the
 * dialog's field conditions (`shownWhen`), none where the dialog draws every field, and the import, null where the
 * dialog offers none.
 */
export interface ComposedFormEntry extends Omit<ConnectionFormEntry, "dialog" | "import"> {
  readonly dialog: Omit<ConnectionFormEntry["dialog"], "shownWhen"> & {
    readonly shownWhen: NonNullable<ConnectionFormEntry["dialog"]["shownWhen"]>;
  };
  readonly import: NonNullable<ConnectionFormEntry["import"]> | null;
}

/** `entry` with each fact it may leave out composed at its none (`ComposedFormEntry`). Frozen. */
export function composeFormEntry(entry: ConnectionFormEntry): ComposedFormEntry {
  return Object.freeze({
    ...entry,
    dialog: Object.freeze({
      ...entry.dialog,
      shownWhen: entry.dialog.shownWhen ?? absentReading("engines[].connection.dialog.shownWhen"),
    }),
    import: entry.import ?? absentReading("engines[].connection.import"),
  });
}

/** A declared URL form with its query parameter composed: null where the form names none. */
export interface ComposedUrlForm extends Omit<ConnectionStringUrlForm, "queryParameter"> {
  readonly queryParameter: string | null;
}

/**
 * A declared paste with its catch-all flag, false where the paste claims no generic transport scheme, and its URL
 * form's query parameter, null where only the URL's password carries the password, composed.
 */
export interface ComposedPaste extends Omit<DeclaredPaste, "catchAll" | "urlForm"> {
  readonly catchAll: boolean;
  readonly urlForm?: ComposedUrlForm;
}

/** `paste`, a paste an engine declares, with each fact it may leave out composed at its none. Frozen. */
function composePaste(paste: DeclaredPaste): ComposedPaste {
  const { catchAll, urlForm, ...stated } = paste;
  return Object.freeze({
    ...stated,
    catchAll: catchAll ?? absentReading("engines[].connection.connectionString.paste.catchAll"),
    ...(urlForm === undefined
      ? {}
      : {
          urlForm: Object.freeze({
            ...urlForm,
            queryParameter:
              urlForm.queryParameter ??
              absentReading("engines[].connection.connectionString.paste.urlForm.queryParameter"),
          }),
        }),
  });
}

/** An engine's connection string scheme and paste as their readers take them, each required and nullable. */
export interface ComposedStringEntry {
  readonly scheme: string | null;
  readonly paste: ComposedPaste | null;
}

/**
 * `entry`, the scheme and paste of an engine's connection string offer as its projected entry or its admitted
 * declaration states them, composed (`ComposedStringEntry`): the paste null where the engine reads none. Frozen.
 */
export function composeStringEntry(entry: Pick<ConnectionStringOffer, "scheme" | "paste">): ComposedStringEntry {
  return Object.freeze({
    scheme: entry.scheme,
    paste: entry.paste === null ? null : composePaste(entry.paste),
  });
}
