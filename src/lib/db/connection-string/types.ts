import type { SSLMode } from "@/lib/types";

/**
 * One query parameter kept in the spelling it was pasted in. The lookup is
 * case-insensitive, but a TLS reading hands an unmapped parameter back as written (`TLSIntent`),
 * so what a caution names is the person's text and not a normalised form of it.
 */
export interface RawParam {
  readonly name: string;
  readonly value: string;
}

/**
 * What a TLS parameter resolved to: a mode the form can hold, or the parameter itself when
 * it has no representation. Never both, and never a fallback to "disable".
 */
export interface TLSIntent {
  sslMode?: SSLMode;
  unmappedTLSParam?: string;
}

/**
 * What a pasted connection string parses to: the engine it names, the fields it fills, and the sentences the form shows
 * beside it. Declared here, beside the rows that produce it, so an engine's paste reader and the parser that walks the
 * rows import one shape and neither imports the other.
 */
export interface ParsedConnection {
  type: string;
  host?: string;
  port?: string;
  user?: string;
  password?: string;
  database?: string;
  connectionString?: string;
  /**
   * TLS the scheme asked for, when the fields alone could not express it.
   *
   * Set by every scheme that IS the transport - an `https://` URL for an HTTP engine, a
   * TLS-suffixed scheme - and by their plaintext twins, because a paste
   * overwrites rather than merges. Dropping it leaves the form on its "disable"
   * default and the provider then speaks plaintext to a TLS port, which fails with a
   * bare "fetch failed" / "Connection is closed." and nothing pointing at the scheme.
   *
   * A DNS seed list scheme is set too, to `verify-system`: the driver gets the URI verbatim and
   * turns TLS on itself WITH chain verification, so that mode is a description of what
   * happens rather than an instruction. It was deliberately left UNSET while `require`
   * (rejectUnauthorized:false) was the only alternative, because the provider also sends
   * an options object the driver prefers over the URI, and that would have stopped a
   * hosted service's certificate being verified. Another engine used to be excused on the same
   * "the provider re-reads the scheme" grounds, which was simply untrue: its transport
   * is HTTP-only and derives http vs https from `config.ssl` alone.
   */
  sslMode?: SSLMode;
  /**
   * The warehouse statements run on, for the form's Warehouse box, where the pasted text names one.
   */
  warehouse?: string;
  /**
   * Why the paste was refused as a whole, in the sentence the form shows. When set, nothing but `type` and
   * `discardPaste` is, and the form applies nothing, its type included unless `discardPaste` is set.
   */
  refusal?: string;
  /**
   * Set with a refusal whose text may hold a secret, a session token among them: the form clears the paste
   * box rather than keep the text there to be corrected, and switches to `type`, filling nothing, so the box the
   * sentence names is in view.
   */
  discardPaste?: true;
  /**
   * A sentence the form shows beside a successful paste, for a parameter that was applied with a meaning the field
   * alone does not show. A paste a provider package's reader read on the server carries its notices here, joined.
   */
  notice?: string;
  /**
   * The connection fields a provider package's paste reader filled beyond the members above, by connection field name:
   * its connection fields and the fields its engine declares for itself, each one Studio's server held to the engine's
   * declaration before answering.
   */
  fields?: Readonly<Record<string, string>>;
  /**
   * Sentences a provider package's paste reader wrote about what it did not apply and why, which the form shows as a
   * warning beside the fields it filled.
   */
  cautions?: readonly string[];
}

/**
 * How one engine reads a pasted connection string. The parser walks the rows that have one in the order
 * `servedPasteRows` keeps for a served catalog's rows and hands the text to the first row that claims it, so a row claims only its own engine's spellings, and a test holds every fixture
 * text to exactly one claimant or a declared overlap. Its three operations are those of Studio's reader over a declared
 * URL form (./url-form).
 */
export interface ConnectionStringPaste {
  /**
   * Whether this row claims generic transport schemes (`http://`, `https://`) that other rows can claim on their own
   * hosts: such a row sits after every other row in the order, and each row that shares a text with it is declared
   * in `CONNECTION_STRING_PASTE_OVERLAPS`.
   */
  readonly catchAll: boolean;
  /**
   * Whether this row reads `text`, the trimmed paste with its scheme lower-cased and everything after `://` as typed:
   * a spelling it connects with, or one it recognises and refuses by name.
   */
  readonly claims: (text: string) => boolean;
  /**
   * Whether `detectConnectionStringType` names this engine for `text`, the trimmed paste lower-cased whole: the
   * spellings it connects with, which can be fewer than it claims.
   */
  readonly names: (text: string) => boolean;
  /** The text this row claims, as the form's fields, or null when it is no URL the row can read. */
  readonly parse: (text: string) => ParsedConnection | null;
  /**
   * The forms the connection dialog's Paste URL box names for this row, in the words its hint and its refusal both
   * use: only forms `parse` connects with, so the box never promises a paste the form cannot honour.
   */
  readonly formats: readonly string[];
}

/**
 * How a provider package's engine whose paste names a reader claims a pasted text, in the browser and in the VS Code
 * extension's backend: by the prefixes its paste declares (`claims`), data with no package code. A text it claims is
 * read on Studio's server by the package's reader (src/app/api/connections/paste/route.ts), never where it is claimed.
 */
export interface ServerReadPaste {
  /** As `ConnectionStringPaste.catchAll`: the row sits after every other row in the order. */
  readonly catchAll: boolean;
  /**
   * Whether this row claims `text`, the trimmed paste with its scheme lower-cased: whether it starts with one of the
   * declared claims, its first characters compared without letter case (`claimsText`).
   */
  readonly claims: (text: string) => boolean;
  /** As `ConnectionStringPaste.formats`, as the paste declares them. */
  readonly formats: readonly string[];
}

/**
 * Studio's reader over the URL form a declaration's `connection.connectionString.paste` states (./url-form): the three
 * operations of a paste, which its row's paste holds beside the declared catch-all flag and formats. A reader a
 * provider package exports is no such reader: it runs on Studio's server (`ServerReadPaste`).
 */
export type ConnectionStringPasteReader = Pick<ConnectionStringPaste, "claims" | "names" | "parse">;
