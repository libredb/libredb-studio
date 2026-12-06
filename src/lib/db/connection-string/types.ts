import type { DatabaseType, SSLMode } from "@/lib/types";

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

/** A URL's query parameters, keyed by the lower-cased name, each kept in the spelling it was pasted in. */
export type QueryParams = ReadonlyMap<string, RawParam>;

/** One field a type's load check refuses, and the sentence it is refused with. */
export interface SeedFieldRefusal {
  readonly field: string;
  readonly sentence: string;
}

/**
 * The fields a load check reads, as the file writes them: every text one may be absent or a `${...}` reference, and
 * `mcp` is the connection's MCP opt-in. `agentUser` and `agentPassword` are the seed's agent credential, the principal
 * its agent profiles and MCP sign in as when it carries one. `agentReadRoots` is the seed's read roots as the file
 * writes them, not yet known to be a list of strings, which the engine's check decides.
 */
export type SeedCheckedFields = Readonly<
  Partial<
    Record<"host" | "user" | "authMethod" | "privateKey" | "password" | "role" | "agentUser" | "agentPassword", string>
  > & {
    readonly mcp?: boolean;
    readonly agentReadRoots?: unknown;
  }
>;

/**
 * What a pasted connection string parses to: the engine it names, the fields it fills, and the sentences the form shows
 * beside it. Declared here, beside the rows that produce it, so an engine's paste reader and the parser that walks the
 * rows import one shape and neither imports the other.
 */
export interface ParsedConnection {
  type: DatabaseType;
  host?: string;
  port?: string;
  user?: string;
  password?: string;
  database?: string;
  connectionString?: string;
  /**
   * TLS the scheme asked for, when the fields alone could not express it.
   *
   * Set by every scheme that IS the transport - `https://` for ClickHouse,
   * `couchbases://` - and by their plaintext twins, because a paste
   * overwrites rather than merges. Dropping it leaves the form on its "disable"
   * default and the provider then speaks plaintext to a TLS port, which fails with a
   * bare "fetch failed" / "Connection is closed." and nothing pointing at the scheme.
   *
   * `mongodb+srv://` is set too, to `verify-system`: the driver gets the URI verbatim and
   * turns TLS on itself WITH chain verification, so that mode is a description of what
   * happens rather than an instruction. It was deliberately left UNSET while `require`
   * (rejectUnauthorized:false) was the only alternative, because the provider also sends
   * an options object the driver prefers over the URI, and that would have stopped an
   * Atlas certificate being verified. Couchbase used to be excused on the same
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
   * Set with a refusal whose text may hold a secret, a Spark Connect token among them: the form clears the paste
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
 * How one engine reads a pasted connection string. The parser walks the rows that have one in the order the registry
 * keeps (`CONNECTION_STRING_PASTE_ORDER` for the bundled rows, `servedPasteRows` for a served catalog's) and hands the
 * text to the first row that claims it, so a row claims only its own engine's spellings, and a test holds every fixture
 * text to exactly one claimant or a declared overlap. Its three operations are a named reader's, or those of Studio's
 * own reader over a declared URL form (./url-form).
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
 * What one engine's connection string is: the scheme shown for it, the TLS its URL query carries, its seed checks. Each
 * row is composed from the engine's declaration, `connection.connectionString`, and the functions Studio's connection
 * string function table binds to the names the declaration gives (src/lib/db/connection-string/index.ts).
 */
export interface ConnectionStringSpec {
  /**
   * The canonical URI scheme the engine is reachable by, for the engines that HAVE one, otherwise `null`.
   *
   * Deliberately partial, and the gaps are the point: SQLite is a file path, LibreDB is
   * embedded in the process, and Druid is reached over plain HTTP through the form. Inventing
   * `sqlite://` or `druid://` to make every row carry one would put a scheme on the login
   * page that no row's `paste` reads - a claim the product does not honour,
   * which is the class of defect issue #425 exists to remove.
   *
   * Aliases the parser also accepts (`postgresql://`, `mongodb+srv://`,
   * `sqlserver://`, `couchbases://`, and ClickHouse's `http(s)://`) are not listed: this field
   * answers "what is the one scheme to show a reader for this engine", not "what will parse".
   *
   * The SDK's manifest rules keep it beside the paste: a scheme on an engine whose connection
   * string reads no paste is refused (`scheme-without-paste`), and so is one the engine's URL
   * form does not list (`scheme-outside-url-form`, both in packages/provider-sdk/src/manifest/validate.ts).
   */
  readonly scheme: string | null;
  /** The TLS a URL carries in its QUERY STRING, for the engines that put it there, otherwise `null`. */
  readonly readTls: ((params: QueryParams) => TLSIntent) | null;
  /** How the engine reads a pasted connection string, or `null` for an engine the paste box never names. */
  readonly paste: ConnectionStringPaste | null;
  /**
   * The checks the engine's provider makes before any socket, run at load on the fields the seed file writes (SF-038),
   * each skipped for a field `isReference` says holds a reference; `null` for an engine not checked at load.
   */
  readonly validateSeed:
    | ((conn: SeedCheckedFields, isReference: (value: string | undefined) => boolean) => readonly SeedFieldRefusal[])
    | null;
}

/**
 * An engine's URL TLS reader, the function a declaration's `connection.connectionString.urlTls` names: the TLS a URL
 * carries in its query string.
 */
export type UrlTlsReader = NonNullable<ConnectionStringSpec["readTls"]>;

/**
 * An engine's paste reader held in Studio's own connection string function table, by the name a declaration's
 * `connection.connectionString.paste.reader` gives, or Studio's own reader over the URL form a paste states in its
 * place (./url-form): the three operations of a paste under one name, which its row's paste holds beside the declared
 * catch-all flag and formats. A provider package's reader is no such reader: it runs on Studio's server
 * (`ServerReadPaste`).
 */
export type ConnectionStringPasteReader = Pick<ConnectionStringPaste, "claims" | "names" | "parse">;

/**
 * An engine's seed load check, the function a declaration's `connection.connectionString.seedCheck` names: the checks
 * its provider makes before any socket, run on the fields a seed file writes.
 */
export type SeedCheck = NonNullable<ConnectionStringSpec["validateSeed"]>;
