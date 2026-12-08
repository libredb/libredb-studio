/**
 * The connection import an engine's connection form may hold (`connectionImport` in src/lib/db/connection-form.ts),
 * where its declaration states one: the label of the connection dialog's import action. The pasted text is read on the
 * server by the importer the engine's provider package exports (src/app/api/connections/import/route.ts), since no
 * package function runs in a browser: the dialog sends the text there and fills the form from the entries it answers.
 *
 * Types, and the sentences the dialog and the server route of an import share, with no import of a value, so the
 * route can name them without importing the dialog, its icons or anything else of the browser.
 */
import type { DeclaredFieldName } from "@libredb/provider-sdk/manifest";
import type { ConnectionField } from "@/lib/db/connection-fields";
import type { SSLConfig } from "@/lib/types";

/**
 * The core connection fields an import may fill: every addressing field except the consent to send a password without
 * TLS, which only the person filling the form may give.
 */
export type ImportedField = Exclude<ConnectionField, "allowInsecureAuth">;

/**
 * A field an imported entry may name: a core field an import may fill (`ImportedField`), or a field the engine declares
 * for itself with a dialog, which the form holds with the engine's other declared values. The form refuses an entry
 * naming a field its engine does not take.
 */
export type ImportedFieldName = ImportedField | DeclaredFieldName;

/** The SSL / TLS settings an import may fill: the ones the dialog draws a control for. */
export type ImportedSsl = Pick<SSLConfig, "mode" | "caCert" | "clientCert" | "clientKey">;

/** One entry of the pasted text, ready to fill the form for the type that declared the import. */
export interface ImportedContext {
  /** The entry's own name, shown in the picker and used as the connection name when the dialog has none. */
  readonly name: string;
  readonly fields: Readonly<Partial<Record<ImportedFieldName, string>>>;
  readonly ssl?: Readonly<Partial<ImportedSsl>>;
  /** Sentences about this entry, such as a setting that was not imported and why; never a value from the text. */
  readonly notices: readonly string[];
}

export interface ConnectionImportResult {
  readonly contexts: readonly ImportedContext[];
  /** Sentences about the text as a whole or about an entry that could not be read; never a value from the text. */
  readonly refusals: readonly string[];
}

/** An import read on the server by the importer the engine's provider package exports. */
export interface ServerImportDeclaration {
  /** The import action's label, as the engine's declaration states it. */
  readonly label: string;
  readonly runs: "server";
}

/** An engine's import: read on the server, the one place an import runs. */
export type ConnectionImportDeclaration = ServerImportDeclaration;

/**
 * What the server answers for a text an import read on the server was handed, and what a host's import adapter answers
 * in its place (`onReadConnectionImport` of the connection dialog): the entries and refusals the package's importer
 * read, the failure of its code, or, from the route, a refusal of the request in Studio's own sentence. Each entry is
 * read as data again by the form that fills from it.
 */
export type ServerImportAnswer =
  | {
      readonly outcome: "read";
      readonly entries: readonly ImportedContext[];
      readonly refusals: readonly string[];
    }
  | { readonly outcome: "failed" }
  | { readonly error: string };

/**
 * What the dialog draws for a text an import read on the server was handed: the entries read, a refusal in Studio's
 * sentence, or a failure the dialog says in its own fixed sentence.
 */
export type ServerImportReading =
  | { readonly kind: "read"; readonly result: ConnectionImportResult }
  | { readonly kind: "refused"; readonly sentence: string }
  | { readonly kind: "failed" };

/** Sends a pasted text to be read on the server, for the engine the dialog holds, and answers what to draw. */
export type ServerImportReader = (text: string) => Promise<ServerImportReading>;

/** The refusal of a pasted text over the 1 MiB an import reads, in the dialog before a send and on the server. */
export const CONNECTION_IMPORT_TEXT_TOO_LARGE = "The pasted text is larger than 1 MiB, the most Studio reads.";

/** The server's refusal of an import for an engine whose import its provider package does not read on the server. */
export const NO_SERVER_IMPORT = "This engine has no import that is read on the server.";
