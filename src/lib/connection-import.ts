/**
 * The connection import an engine's connection form may hold (`connectionImport` in src/lib/db/connection-form.ts),
 * where its declaration states one: the label of the connection dialog's import action and where the pasted text is
 * read. An import whose importer Studio's own function table binds is read in the browser, by a parser the dialog loads
 * (`load`) only when the import opens, so the parser and what it imports reach the browser only then. Any other
 * import, a provider package's engine's, is read on the server by the importer its package exports
 * (src/app/api/connections/import/route.ts), since no package function runs in a browser: the dialog sends the text
 * there and fills the form from the entries it answers.
 *
 * Types, and the sentences the dialog and the server route of an import read on the server share
 * (src/app/api/connections/import/route.ts), with no import of a value, so a parser module can name them without
 * importing the dialog, its icons or anything server-side. A parser runs in the browser: it imports no `node:` module
 * and no provider, sends nothing, logs nothing and stores nothing.
 */
import type { ConnectionField } from "@/lib/db/connection-fields";
import type { SSLConfig } from "@/lib/types";

/**
 * The connection fields an import may fill: every addressing field except the consent to send a password without TLS,
 * which only the person filling the form may give.
 */
export type ImportedField = Exclude<ConnectionField, "allowInsecureAuth">;

/** The SSL / TLS settings an import may fill: the ones the dialog draws a control for. */
export type ImportedSsl = Pick<SSLConfig, "mode" | "caCert" | "clientCert" | "clientKey">;

/** One entry of the pasted text, ready to fill the form for the type that declared the import. */
export interface ImportedContext {
  /** The entry's own name, shown in the picker and used as the connection name when the dialog has none. */
  readonly name: string;
  readonly fields: Readonly<Partial<Record<ImportedField, string>>>;
  readonly ssl?: Readonly<Partial<ImportedSsl>>;
  /** Sentences about this entry, such as a setting that was not imported and why; never a value from the text. */
  readonly notices: readonly string[];
}

export interface ConnectionImportResult {
  readonly contexts: readonly ImportedContext[];
  /** Sentences about the text as a whole or about an entry that could not be read; never a value from the text. */
  readonly refusals: readonly string[];
}

/**
 * Reads a pasted text. It never throws, and it keeps no reference to a parser's own error, whose message can quote
 * the text and so a credential in it.
 */
export type ConnectionImporter = (text: string) => ConnectionImportResult;

/** An import read in the browser by a parser Studio's own function table loads. */
export interface BrowserImportDeclaration {
  /** The import action's label, such as "Import from a client configuration file". */
  readonly label: string;
  readonly runs: "browser";
  /** Loads the parser; called when the import opens, never before. */
  readonly load: () => Promise<ConnectionImporter>;
}

/** An import read on the server by the importer the engine's provider package exports. */
export interface ServerImportDeclaration {
  /** The import action's label, as the engine's declaration states it. */
  readonly label: string;
  readonly runs: "server";
}

/** Where an engine's import is read, by its `runs` member. */
export type ConnectionImportDeclaration = BrowserImportDeclaration | ServerImportDeclaration;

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
